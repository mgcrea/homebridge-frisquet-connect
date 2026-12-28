import type { CharacteristicValue, PlatformAccessory, Service } from "homebridge";
import { isNoopOrder, type ZoneOrder } from "../api/orders.js";
import {
  parseSiteState,
  parseZoneState,
  type Site,
  type Zone,
  type ZoneState,
} from "../api/types.js";
import type { FrisquetConnectPlatform } from "../platform.js";
import { WriteCoalescer } from "../util/coalesce.js";
import { boostDeviceId } from "../util/identity.js";
import { setAccessoryInformation } from "./information.js";

/**
 * One zone's boost as a switch.
 *
 * The boiler ends a boost by itself, so the switch goes back to off on the
 * first poll after that.
 */
export class BoostAccessory {
  readonly #service: Service;
  readonly #writer: WriteCoalescer<ZoneOrder>;

  /** Last state read from the boiler, or accepted by it. */
  #reported: ZoneState;
  /** What HomeKit shows. */
  #on: boolean;

  constructor(
    private readonly platform: FrisquetConnectPlatform,
    accessory: PlatformAccessory,
    site: Site,
    zone: Zone,
  ) {
    this.#reported = parseZoneState(zone);
    this.#on = this.#reported.isBoosting;

    const { Service, Characteristic } = this.platform;
    setAccessoryInformation(
      this.platform,
      accessory,
      parseSiteState(site),
      boostDeviceId(this.#reported.identifier),
    );

    this.#service =
      accessory.getService(Service.Switch) ??
      accessory.addService(Service.Switch, accessory.displayName);

    this.#writer = new WriteCoalescer<ZoneOrder>(
      this.platform.options.writeDebounceMs,
      (order) => this.#send(order),
      (error) => {
        this.platform.log.error(
          `Failed to control boost for ${this.#reported.name}: ${String(error)}`,
        );
        this.#on = this.#reported.isBoosting;
        this.#pushToHomeKit();
      },
    );

    this.#service
      .getCharacteristic(Characteristic.On)
      .onGet(() => this.#on)
      .onSet((value: CharacteristicValue) => {
        this.#on = Boolean(value);
        this.platform.log.info(
          `Turning boost ${this.#on ? "on" : "off"} for ${this.#reported.name}`,
        );
        this.#writer.submit({ boost: this.#on });
      });

    this.#pushToHomeKit();
  }

  update(zone: Zone): void {
    this.#reported = parseZoneState(zone);
    this.#on = this.#reported.isBoosting;
    this.#pushToHomeKit();
  }

  dispose(): void {
    this.#writer.dispose();
  }

  #pushToHomeKit(): void {
    this.#service.updateCharacteristic(this.platform.Characteristic.On, this.#on);
  }

  async #send(order: ZoneOrder): Promise<void> {
    if (isNoopOrder(this.#reported, order)) {
      return;
    }
    await this.platform.client.sendZoneOrder(this.platform.siteId, this.#reported, order);
    this.#reported = { ...this.#reported, isBoosting: order.boost ?? this.#reported.isBoosting };
    this.platform.scheduleRefresh();
  }
}
