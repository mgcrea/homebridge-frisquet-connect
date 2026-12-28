import type { PlatformAccessory } from "homebridge";
import type { SiteState } from "../api/types.js";
import type { FrisquetConnectPlatform } from "../platform.js";
import { MANUFACTURER } from "../settings.js";
import { serialNumberFor } from "../util/identity.js";

/** Fill in the information service every accessory carries. */
export const setAccessoryInformation = (
  platform: FrisquetConnectPlatform,
  accessory: PlatformAccessory,
  site: SiteState,
  deviceId: string,
): void => {
  const { Service, Characteristic } = platform;
  const information =
    accessory.getService(Service.AccessoryInformation) ??
    accessory.addService(Service.AccessoryInformation);
  information
    .setCharacteristic(Characteristic.Manufacturer, MANUFACTURER)
    .setCharacteristic(Characteristic.Model, site.model)
    .setCharacteristic(Characteristic.SerialNumber, serialNumberFor(platform.siteId, deviceId));
};
