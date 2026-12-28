import type { PlatformConfig } from "homebridge";
import {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_WRITE_DEBOUNCE_MS,
  MIN_POLL_INTERVAL_MS,
} from "./api/const.js";

export type FrisquetConnectConfig = {
  email: string;
  password: string;
  /** Optional; discovered from the login response when the account has one boiler. */
  siteId: string | undefined;
  pollIntervalMs: number;
  writeDebounceMs: number;
  exposeOutsideTemperature: boolean;
  exposeBoost: boolean;
  exposeHotWater: boolean;
  /** Hot-water mode ids to expose; empty means every one the API lists. */
  hotWaterModes: number[];
  exposeHoliday: boolean;
  debug: boolean;
};

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

const boolean = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

const string = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const integers = (value: unknown): number[] =>
  Array.isArray(value) ? value.map(Number).filter((entry) => Number.isInteger(entry)) : [];

/**
 * Validate and normalise the raw config.json block.
 *
 * Homebridge hands plugins whatever the user typed, so anything that would
 * later surface as a confusing runtime failure is rejected here with a message
 * that says what to fix.
 */
export const parseConfig = (config: PlatformConfig): FrisquetConnectConfig => {
  // `username` was the key through 0.x. Still accepted so no existing install
  // breaks on upgrade, but absent from config.schema.json so the UI moves on.
  const email = string(config["email"]) ?? string(config["username"]);

  // The env var is still honoured, but its value is now read as-is. 0.x
  // base64-decoded it, which protected nothing and mangled any accented
  // character on the way through `.toString("ascii")`.
  const password =
    string(process.env["HOMEBRIDGE_FRISQUET_CONNECT_PASSWORD"]) ?? string(config["password"]);

  if (!email || !password) {
    throw new ConfigError(
      "Both 'email' and 'password' are required — use your Frisquet Connect account credentials.",
    );
  }

  const pollSeconds = Number(config["pollInterval"] ?? DEFAULT_POLL_INTERVAL_MS / 1000);
  const pollIntervalMs = Number.isFinite(pollSeconds)
    ? Math.max(MIN_POLL_INTERVAL_MS, pollSeconds * 1000)
    : DEFAULT_POLL_INTERVAL_MS;

  return {
    email,
    password,
    siteId: string(config["siteId"]),
    pollIntervalMs,
    writeDebounceMs: DEFAULT_WRITE_DEBOUNCE_MS,
    // On by default, but only registered when the boiler actually reports an
    // outside probe — plenty of installations have none.
    exposeOutsideTemperature: boolean(config["exposeOutsideTemperature"], true),
    exposeBoost: boolean(config["exposeBoost"], false),
    exposeHotWater: boolean(config["exposeHotWater"], false),
    hotWaterModes: integers(config["hotWaterModes"]),
    exposeHoliday: boolean(config["exposeHoliday"], false),
    debug: boolean(config["debug"], false),
  };
};

/**
 * Config keys that no longer do anything.
 *
 * Returned rather than logged so this stays testable without a logger stub; the
 * platform prints them once at startup. Silently ignoring a setting the user
 * deliberately typed is worse than one line of noise.
 */
export const collectDeprecations = (config: PlatformConfig): string[] => {
  const warnings: string[] = [];

  if (config["hostname"] !== undefined) {
    warnings.push("'hostname' is no longer configurable and is ignored.");
  }
  if (config["username"] !== undefined) {
    warnings.push("'username' has been renamed to 'email'; the old key still works for now.");
  }
  if (config["historyInterval"] !== undefined || config["historyDisabled"] !== undefined) {
    warnings.push(
      "'historyInterval' and 'historyDisabled' are ignored — Eve history (fakegato) has been removed.",
    );
  }
  if (config["settings"] !== undefined) {
    warnings.push("'settings' was never implemented and is ignored.");
  }

  return warnings;
};
