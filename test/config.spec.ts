import type { PlatformConfig } from "homebridge";
import { afterEach, describe, expect, it } from "vitest";
import { MIN_POLL_INTERVAL_MS } from "../src/api/const.js";
import { ConfigError, collectDeprecations, parseConfig } from "../src/config.js";

const base = (extra: Record<string, unknown> = {}): PlatformConfig =>
  ({
    platform: "FrisquetConnect",
    email: "user@example.com",
    password: "secret",
    ...extra,
  }) as PlatformConfig;

afterEach(() => {
  delete process.env["HOMEBRIDGE_FRISQUET_CONNECT_PASSWORD"];
});

describe("parseConfig", () => {
  it("normalises a minimal config", () => {
    const config = parseConfig(base());
    expect(config.email).toBe("user@example.com");
    expect(config.password).toBe("secret");
    expect(config.siteId).toBeUndefined();
    expect(config.exposeOutsideTemperature).toBe(true);
    expect(config.debug).toBe(false);
    expect(config.exposeBoost).toBe(false);
    expect(config.exposeHotWater).toBe(false);
    expect(config.hotWaterModes).toEqual([]);
    expect(config.exposeHoliday).toBe(false);
  });

  it("still accepts the 0.x 'username' key", () => {
    // Renamed to 'email', but an existing install must not break on upgrade.
    const config = parseConfig({
      platform: "FrisquetConnect",
      username: "legacy@example.com",
      password: "secret",
    } as PlatformConfig);
    expect(config.email).toBe("legacy@example.com");
  });

  it("prefers 'email' when both keys are present", () => {
    const config = parseConfig(base({ username: "old@example.com" }));
    expect(config.email).toBe("user@example.com");
  });

  it("trims whitespace around credentials-adjacent fields", () => {
    expect(parseConfig(base({ email: "  user@example.com  " })).email).toBe("user@example.com");
  });

  it("rejects a config with no credentials, naming what to fix", () => {
    expect(() => parseConfig({ platform: "FrisquetConnect" } as PlatformConfig)).toThrow(
      ConfigError,
    );
    expect(() => parseConfig(base({ password: "" }))).toThrow(/password/);
    expect(() => parseConfig(base({ email: "   " }))).toThrow(/email/);
  });

  it("lets the environment override the password", () => {
    process.env["HOMEBRIDGE_FRISQUET_CONNECT_PASSWORD"] = "from-env";
    expect(parseConfig(base()).password).toBe("from-env");
  });

  it("reads the environment password verbatim", () => {
    // 0.x base64-decoded it, which protected nothing and mangled accented
    // characters through `.toString("ascii")`.
    process.env["HOMEBRIDGE_FRISQUET_CONNECT_PASSWORD"] = "mot-de-passé";
    expect(parseConfig(base()).password).toBe("mot-de-passé");
  });

  it("converts the poll interval from seconds to milliseconds", () => {
    expect(parseConfig(base({ pollInterval: 300 })).pollIntervalMs).toBe(300_000);
  });

  it("clamps an over-eager poll interval", () => {
    // The boiler only uplinks every few minutes; polling faster returns
    // identical data and risks a 429.
    expect(parseConfig(base({ pollInterval: 5 })).pollIntervalMs).toBe(MIN_POLL_INTERVAL_MS);
  });

  it("falls back to the default when the interval is not a number", () => {
    expect(parseConfig(base({ pollInterval: "soon" })).pollIntervalMs).toBeGreaterThanOrEqual(
      MIN_POLL_INTERVAL_MS,
    );
  });

  it("carries an explicit siteId through", () => {
    expect(parseConfig(base({ siteId: "12345678901234" })).siteId).toBe("12345678901234");
  });

  it("honours the accessory and debug toggles", () => {
    const config = parseConfig(base({ exposeOutsideTemperature: false, debug: true }));
    expect(config.exposeOutsideTemperature).toBe(false);
    expect(config.debug).toBe(true);
  });
});

describe("collectDeprecations", () => {
  it("says nothing about a clean config", () => {
    expect(collectDeprecations(base())).toEqual([]);
  });

  it("names every setting that no longer does anything", () => {
    // Silently ignoring a setting the user deliberately typed is worse than one
    // line of noise at startup.
    const warnings = collectDeprecations(
      base({ hostname: "https://example.com", historyInterval: 900, settings: {} }),
    );
    expect(warnings.join(" ")).toMatch(/hostname/);
    expect(warnings.join(" ")).toMatch(/history/i);
    expect(warnings.join(" ")).toMatch(/settings/);
  });

  it("mentions the username rename", () => {
    expect(collectDeprecations(base({ username: "old@example.com" })).join(" ")).toMatch(
      /username/,
    );
  });
});
