/**
 * Must match the `platform` key used in Homebridge's config.json.
 *
 * FROZEN. Changing it orphans every existing installation's accessories.
 */
export const PLATFORM_NAME = "FrisquetConnect";

/**
 * Must match the package name exactly.
 *
 * FROZEN, for the same reason — it is half of the pair passed to
 * `registerPlatformAccessories` / `unregisterPlatformAccessories`.
 */
export const PLUGIN_NAME = "homebridge-frisquet-connect";

export const MANUFACTURER = "Frisquet";
