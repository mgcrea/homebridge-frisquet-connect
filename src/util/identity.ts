/**
 * Accessory identity.
 *
 * ---------------------------------------------------------------------------
 * FROZEN. HomeKit accessory UUIDs are derived from `accessoryIdFor`, so the
 * format is part of the plugin's public contract with every existing install.
 * Change it and every zone is re-created as a brand new accessory: users lose
 * their names, room assignments, scenes and automations, with no way back.
 *
 * The `slice(6)` is not meaningful — it is simply what shipped in 0.x, and it
 * has to stay. `test/identity.spec.ts` pins the exact output string.
 * ---------------------------------------------------------------------------
 */

/** Stable per-device key that `api.hap.uuid.generate` is called with. */
export const accessoryIdFor = (siteId: string, deviceId: string): string =>
  `FrisquetConnect:${siteId.slice(6)}:accessories:${deviceId}`;

/** Shown on the accessory's information service. Not identity-critical. */
export const serialNumberFor = (siteId: string, deviceId: string): string =>
  `${siteId}.${deviceId}`;

/** The outside probe is not a zone, so it needs a device id of its own. */
export const OUTSIDE_DEVICE_ID = "T_EXT";

/** Kept in French to match what 0.x registered, so the accessory is recognised. */
export const OUTSIDE_DISPLAY_NAME = "Sonde extérieure";

export const boostDeviceId = (zoneIdentifier: string): string => `${zoneIdentifier}:boost`;
export const HOT_WATER_DEVICE_ID = "ECS";
export const HOLIDAY_DEVICE_ID = "VACANCES";
