import type { PlatformAccessory, Service } from "homebridge";
import { STALE_READING_MS } from "../api/const.js";
import { parseSiteState, type Site, type SiteState } from "../api/types.js";
import type { FrisquetConnectPlatform } from "../platform.js";
import { MANUFACTURER } from "../settings.js";
import { OUTSIDE_DEVICE_ID, OUTSIDE_DISPLAY_NAME, serialNumberFor } from "../util/identity.js";

/**
 * The boiler's outside probe as a HomeKit temperature sensor.
 *
 * Registered only when the boiler actually reports one — plenty of
 * installations have no probe fitted, and T_EXT is absent on those.
 */
export class OutsideTemperatureAccessory {
  readonly #service: Service;
  #site: SiteState;

  constructor(
    private readonly platform: FrisquetConnectPlatform,
    private readonly accessory: PlatformAccessory,
    site: Site,
  ) {
    this.#site = parseSiteState(site);

    const { Service, Characteristic } = this.platform;

    const information =
      this.accessory.getService(Service.AccessoryInformation) ??
      this.accessory.addService(Service.AccessoryInformation);
    information
      .setCharacteristic(Characteristic.Manufacturer, MANUFACTURER)
      .setCharacteristic(Characteristic.Model, this.#site.model)
      .setCharacteristic(
        Characteristic.SerialNumber,
        serialNumberFor(this.platform.siteId, OUTSIDE_DEVICE_ID),
      );

    this.#service =
      this.accessory.getService(Service.TemperatureSensor) ??
      this.accessory.addService(Service.TemperatureSensor, OUTSIDE_DISPLAY_NAME);

    this.#service
      .getCharacteristic(Characteristic.CurrentTemperature)
      // HAP's default floor is -270, but its default step is 0.1 and the probe
      // reports whole decidegrees, so widen the range and keep the step honest.
      .setProps({ minValue: -50, maxValue: 100, minStep: 0.1 })
      .onGet(() => this.#site.outsideTemperature ?? 0);

    this.#service.getCharacteristic(Characteristic.StatusActive).onGet(() => this.#isFresh());

    this.#service
      .getCharacteristic(Characteristic.StatusFault)
      .onGet(() =>
        this.#site.alarms.length > 0
          ? Characteristic.StatusFault.GENERAL_FAULT
          : Characteristic.StatusFault.NO_FAULT,
      );

    this.#pushToHomeKit();
  }

  update(site: Site): void {
    this.#site = parseSiteState(site);
    this.#pushToHomeKit();
  }

  dispose(): void {
    // Nothing to tear down: this accessory owns no timer and never writes.
  }

  /**
   * The boiler uplinks every few minutes; beyond a couple of hours of silence
   * the reading is stale enough that HomeKit should say so rather than keep
   * showing a number that has quietly stopped moving.
   */
  #isFresh(): boolean {
    const lastSeen = this.#site.lastSeenAt;
    if (!lastSeen) {
      return true;
    }
    return Date.now() - lastSeen.getTime() < STALE_READING_MS;
  }

  #pushToHomeKit(): void {
    const { Characteristic } = this.platform;

    if (this.#site.outsideTemperature !== undefined) {
      this.#service.updateCharacteristic(
        Characteristic.CurrentTemperature,
        this.#site.outsideTemperature,
      );
    }
    this.#service.updateCharacteristic(Characteristic.StatusActive, this.#isFresh());
    this.#service.updateCharacteristic(
      Characteristic.StatusFault,
      this.#site.alarms.length > 0
        ? Characteristic.StatusFault.GENERAL_FAULT
        : Characteristic.StatusFault.NO_FAULT,
    );

    if (this.#site.alarms.length > 0) {
      this.platform.log.warn(`Boiler alarm: ${this.#site.alarms.join(", ")}`);
    }
  }
}
