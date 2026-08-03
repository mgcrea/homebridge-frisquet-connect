/**
 * Wire constants for the Frisquet Connect BFF.
 *
 * Everything here was derived from a Charles capture of the official iOS app;
 * see docs/protocol.md for the annotated protocol.
 */

// ---------------------------------------------------------------------------
// Hosts and paths
// ---------------------------------------------------------------------------

export const BASE_URL = "https://fcutappli.frisquet.com/api/v1";

/** Sent as a query parameter on the login call. Not a secret — it identifies the app build. */
export const APP_ID = "fsmFOoGzGEz0q6MPLtvA_z";

export const USER_AGENT =
  "Frisquet Connect/2.6.1 (com.frisquetsa.connect; build:54; iOS 26.1.0) Alamofire/5.9.1";
export const ACCEPT_LANGUAGE = "FR";

export const LOGIN_PATH = "/authentifications";
export const SITE_PATH = (siteId: string): string => `/sites/${siteId}`;
/** Monthly kWh for heating (CHF) and hot water (SAN). Documented; not consumed yet. */
export const CONSUMPTION_PATH = (siteId: string): string => `/sites/${siteId}/conso`;
export const ORDER_PATH = (siteId: string): string => `/ordres/${siteId}`;

// ---------------------------------------------------------------------------
// Zone enums
// ---------------------------------------------------------------------------

/**
 * Shared by `carac_zone.SELECTEUR` and `carac_zone.MODE`.
 *
 * `SELECTEUR` is what the user picked and what a write targets. `MODE` is the
 * mode currently in effect, which the boiler computes from `programmation` when
 * the selector is AUTO — it is derived output and writing to it does nothing.
 */
export const ZONE_MODE = {
  AUTO: 5,
  CONFORT: 6,
  REDUIT: 7,
  HORS_GEL: 8,
} as const;

export type ZoneModeValue = (typeof ZONE_MODE)[keyof typeof ZONE_MODE];

// ---------------------------------------------------------------------------
// Temperatures
//
// The API speaks decidegrees throughout: TAMB 189 is 18.9 °C.
// ---------------------------------------------------------------------------

export const DECIDEGREES_PER_DEGREE = 10;

/** HomeKit setpoint bounds. Narrower than HAP's default 10–38 °C, which a boiler cannot honour. */
export const MIN_TARGET_TEMPERATURE_C = 5;
export const MAX_TARGET_TEMPERATURE_C = 30;
export const TARGET_TEMPERATURE_STEP_C = 0.5;

/**
 * How far the setpoint must exceed the measured temperature before we report
 * the zone as actively heating, in decidegrees. Preserved from 0.x's
 * DEFAULT_HEATING_DELTA, where the comment `= 10; // 1°C` was correct.
 */
export const HEATING_HYSTERESIS_DDEG = 10;

// ---------------------------------------------------------------------------
// Timings
// ---------------------------------------------------------------------------

export const MIN_REQUEST_INTERVAL_MS = 500;
export const REQUEST_TIMEOUT_MS = 30_000;

/**
 * The boiler uplinks its state every few minutes — `date_derniere_remontee` was
 * 13 minutes behind the boiler clock in the reference capture. Polling faster
 * than this returns byte-identical data and only risks a 429.
 */
export const DEFAULT_POLL_INTERVAL_MS = 180_000;
export const MIN_POLL_INTERVAL_MS = 60_000;

/** Window over which HomeKit writes are merged into a single order. */
export const DEFAULT_WRITE_DEBOUNCE_MS = 400;

/** How long to let an order settle at the boiler before re-reading to confirm it. */
export const ORDER_SETTLE_MS = 15_000;

/** Beyond this, the outside probe reading is stale enough to mark the sensor inactive. */
export const STALE_READING_MS = 2 * 60 * 60 * 1000;
