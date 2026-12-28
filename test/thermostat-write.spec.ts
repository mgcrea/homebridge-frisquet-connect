import type { PlatformAccessory } from "homebridge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThermostatAccessory } from "../src/accessories/thermostat-accessory.js";
import { zoneSchema, siteSchema } from "../src/api/types.js";
import type { FrisquetConnectPlatform } from "../src/platform.js";

/**
 * Regression: handlers move local state before the order is flushed, so the
 * no-op check must compare against what the boiler reported, not local state.
 */
const setup = () => {
  const setters = new Map<string, (value: number) => void>();
  const shown = new Map<string, number>();
  const names = new Proxy({}, { get: (_, key) => key });
  const service: Record<string, unknown> = {
    setCharacteristic: () => service,
    setPrimaryService: () => service,
    updateCharacteristic: (name: string, value: number) => {
      shown.set(name, value);
      return service;
    },
    getCharacteristic: (name: string) => {
      const characteristic = {
        setProps: () => characteristic,
        onGet: () => characteristic,
        onSet: (handler: (value: number) => void) => {
          setters.set(name, handler);
          return characteristic;
        },
      };
      return characteristic;
    },
  };
  const sendZoneOrder = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
  const platform = {
    Service: names,
    Characteristic: names,
    siteId: "12345678901234",
    options: { writeDebounceMs: 400 },
    log: { info: vi.fn<() => void>(), debug: vi.fn<() => void>(), error: vi.fn<() => void>() },
    client: { sendZoneOrder },
    scheduleRefresh: vi.fn<() => void>(),
  } as unknown as FrisquetConnectPlatform;
  const accessory = { getService: () => service } as unknown as PlatformAccessory;
  const zone = zoneSchema.parse({
    identifiant: "Z1",
    numero: 1,
    carac_zone: { MODE: 6, SELECTEUR: 5, TAMB: 189, CAMB: 190, CONS_CONF: 190, CONS_RED: 170 },
  });
  const thermostat = new ThermostatAccessory(platform, accessory, siteSchema.parse({}), zone);
  const set = async (name: string, value: number) => {
    setters.get(name)?.(value);
    await vi.advanceTimersByTimeAsync(500);
  };
  const orders = () => sendZoneOrder.mock.calls.map((call) => call[2]);
  return { set, orders, sendZoneOrder, thermostat, shown };
};

const poll = (carac: Record<string, unknown>) =>
  [
    siteSchema.parse({}),
    zoneSchema.parse({ identifiant: "Z1", numero: 1, carac_zone: carac }),
  ] as const;

describe("ThermostatAccessory writes", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("sends a target temperature change", async () => {
    const { set, orders } = setup();
    await set("TargetTemperature", 21);
    expect(orders()).toEqual([{ comfortSetpoint: 210 }]);
  });

  it("sends a mode change", async () => {
    const { set, orders } = setup();
    await set("TargetHeatingCoolingState", 0);
    expect(orders()).toEqual([{ selector: 8 }]);
  });

  it("skips a value the boiler already holds", async () => {
    const { set, orders } = setup();
    await set("TargetTemperature", 19);
    expect(orders()).toEqual([]);
  });

  it("sends a change that is reverted before the next poll", async () => {
    const { set, orders } = setup();
    await set("TargetTemperature", 21);
    await set("TargetTemperature", 19);
    expect(orders()).toEqual([{ comfortSetpoint: 210 }, { comfortSetpoint: 190 }]);
  });

  it("retries the same value after a failed send", async () => {
    const { set, orders, sendZoneOrder } = setup();
    sendZoneOrder.mockRejectedValueOnce(new Error("429"));
    await set("TargetTemperature", 21);
    await set("TargetTemperature", 21);
    expect(orders()).toHaveLength(2);
  });

  it("keeps showing a new setpoint while CAMB still lags", async () => {
    const { set, thermostat, shown } = setup();
    await set("TargetTemperature", 19.5);
    thermostat.update(...poll({ MODE: 6, SELECTEUR: 5, CAMB: 185, CONS_CONF: 195, CONS_RED: 170 }));
    expect(shown.get("TargetTemperature")).toBe(19.5);
  });

  it("edits the setpoint of a mode MODE has not caught up with", async () => {
    const { set, orders, thermostat } = setup();
    thermostat.update(...poll({ MODE: 7, SELECTEUR: 6, CONS_CONF: 190, CONS_RED: 170 }));
    await set("TargetTemperature", 20);
    expect(orders()).toEqual([{ comfortSetpoint: 200 }]);
  });

  it("does not edit the frost setpoint just after leaving hors-gel", async () => {
    const { set, orders, thermostat } = setup();
    thermostat.update(...poll({ MODE: 8, SELECTEUR: 8, CONS_CONF: 190, CONS_HG: 80 }));
    await set("TargetHeatingCoolingState", 3);
    await set("TargetTemperature", 20);
    expect(orders()).toEqual([{ selector: 5 }, { comfortSetpoint: 200 }]);
  });
});
