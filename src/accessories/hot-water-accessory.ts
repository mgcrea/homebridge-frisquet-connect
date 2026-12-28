import type { CharacteristicValue, PlatformAccessory, Service } from "homebridge";
import { parseSiteState, type Site, type SiteState } from "../api/types.js";
import type { FrisquetConnectPlatform } from "../platform.js";
import { WriteCoalescer } from "../util/coalesce.js";
import { selectableHotWaterModes, stopModeFor, type HotWaterMode } from "../util/hot-water.js";
import { HOT_WATER_DEVICE_ID } from "../util/identity.js";
import { setAccessoryInformation } from "./information.js";

/** Long enough for HomeKit to finish the write it is about to see undone. */
const REVERT_DELAY_MS = 200;

/**
 * Hot-water modes as a group of switches, exactly one of which is on.
 *
 * Not a thermostat or heater: the API reports a mode and no temperature, so
 * either would have to display an invented number.
 */
export class HotWaterAccessory {
  readonly #switches = new Map<number, Service>();
  readonly #modes: HotWaterMode[];
  readonly #stopMode: number | undefined;
  readonly #writer: WriteCoalescer<{ mode: number }>;

  /** Last mode read from the boiler, or accepted by it. */
  #reported: number | undefined;
  /** What HomeKit shows. */
  #selected: number | undefined;
  #revertTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly platform: FrisquetConnectPlatform,
    accessory: PlatformAccessory,
    site: Site,
  ) {
    const state = parseSiteState(site);
    const allowed = this.platform.options.hotWaterModes;
    this.#modes = selectableHotWaterModes(state.hotWaterModes, allowed);
    this.#stopMode = stopModeFor(state.hotWaterModes, allowed);
    this.#reported = state.hotWaterMode;
    this.#selected = this.#reported;

    const { Service, Characteristic } = this.platform;
    setAccessoryInformation(this.platform, accessory, state, HOT_WATER_DEVICE_ID);

    // Drop switches for modes no longer offered, or removed from the config.
    const subtypes = new Set(this.#modes.map((mode) => subtypeFor(mode.id)));
    const stale = accessory.services.filter(
      (service) => service.UUID === Service.Switch.UUID && !subtypes.has(service.subtype ?? ""),
    );
    for (const service of stale) {
      accessory.removeService(service);
    }

    this.#writer = new WriteCoalescer<{ mode: number }>(
      this.platform.options.writeDebounceMs,
      ({ mode }) => this.#send(mode),
      (error) => {
        this.platform.log.error(`Failed to set the hot water mode: ${String(error)}`);
        this.#selected = this.#reported;
        this.#pushToHomeKit();
      },
    );

    for (const mode of this.#modes) {
      const subtype = subtypeFor(mode.id);
      let service = accessory.getServiceById(Service.Switch, subtype);
      if (!service) {
        service = accessory.addService(Service.Switch, mode.name, subtype);
        // Without ConfiguredName the Home app labels every switch in a group
        // alike. Set only on creation, so a rename in the Home app sticks.
        service.addOptionalCharacteristic(Characteristic.ConfiguredName);
        service.setCharacteristic(Characteristic.ConfiguredName, mode.name);
      }
      service
        .getCharacteristic(Characteristic.On)
        .onGet(() => this.#selected === mode.id)
        .onSet((value: CharacteristicValue) => {
          this.#onSet(mode, Boolean(value));
        });
      this.#switches.set(mode.id, service);
    }

    this.#pushToHomeKit();
  }

  update(site: SiteState): void {
    this.#reported = site.hotWaterMode;
    this.#selected = this.#reported;
    this.#pushToHomeKit();
  }

  dispose(): void {
    this.#writer.dispose();
    clearTimeout(this.#revertTimer);
  }

  #onSet(mode: HotWaterMode, on: boolean): void {
    if (on) {
      this.#select(mode.id, mode.name);
      return;
    }
    // A scene moving from one mode to another also turns the old one off, and
    // may do so last. Only the selected mode going off means "stop".
    if (this.#selected !== mode.id) {
      return;
    }
    if (this.#stopMode === undefined) {
      this.platform.log.info("Hot water has no stop mode here; pick another mode instead");
      clearTimeout(this.#revertTimer);
      this.#revertTimer = setTimeout(() => {
        this.#pushToHomeKit();
      }, REVERT_DELAY_MS);
      return;
    }
    this.#select(this.#stopMode, "Stop");
  }

  #select(id: number, name: string): void {
    this.#selected = id;
    this.platform.log.info(`Setting hot water to ${name}`);
    this.#pushToHomeKit();
    this.#writer.submit({ mode: id });
  }

  #pushToHomeKit(): void {
    for (const [id, service] of this.#switches) {
      service.updateCharacteristic(this.platform.Characteristic.On, this.#selected === id);
    }
  }

  async #send(mode: number): Promise<void> {
    if (mode === this.#reported) {
      return;
    }
    await this.platform.client.sendHotWaterMode(this.platform.siteId, mode);
    this.#reported = mode;
    this.platform.scheduleRefresh();
  }
}

const subtypeFor = (id: number): string => `ecs-${id}`;
