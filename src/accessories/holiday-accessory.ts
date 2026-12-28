import type { PlatformAccessory, Service } from "homebridge";
import type { SiteState } from "../api/types.js";
import type { FrisquetConnectPlatform } from "../platform.js";
import { HOLIDAY_DEVICE_ID } from "../util/identity.js";
import { setAccessoryInformation } from "./information.js";

/**
 * Holiday mode as an occupancy sensor: "occupied" while it is active.
 *
 * Read-only, because the order that switches it on is not known. A sensor
 * rather than a switch so that HomeKit never offers a control that does nothing.
 */
export class HolidayAccessory {
  readonly #service: Service;
  #onHoliday: boolean;

  constructor(
    private readonly platform: FrisquetConnectPlatform,
    accessory: PlatformAccessory,
    site: SiteState,
  ) {
    this.#onHoliday = site.onHoliday;
    const { Service, Characteristic } = this.platform;
    setAccessoryInformation(this.platform, accessory, site, HOLIDAY_DEVICE_ID);
    this.#service =
      accessory.getService(Service.OccupancySensor) ??
      accessory.addService(Service.OccupancySensor, accessory.displayName);
    this.#service
      .getCharacteristic(Characteristic.OccupancyDetected)
      .onGet(() => Number(this.#onHoliday));
    this.update(site);
  }

  update(site: SiteState): void {
    this.#onHoliday = site.onHoliday;
    this.#service.updateCharacteristic(
      this.platform.Characteristic.OccupancyDetected,
      Number(this.#onHoliday),
    );
  }
}
