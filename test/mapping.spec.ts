import { describe, expect, it } from "vitest";
import { ZONE_MODE } from "../src/api/const.js";
import type { SiteState } from "../src/api/types.js";
import {
  CurrentHeatingCoolingState,
  TargetHeatingCoolingState,
  describeZoneMode,
  quantizeTargetTemperature,
  selectorForTargetState,
  setpointFieldForMode,
  toCurrentHeatingCoolingState,
  toDecidegrees,
  toTargetHeatingCoolingState,
} from "../src/util/mapping.js";
import { makeZoneState } from "./helpers.js";

const site = (overrides: Partial<SiteState> = {}): SiteState => ({
  outsideTemperature: 10.5,
  boilerStandby: false,
  onHoliday: false,
  hotWaterMode: undefined,
  hotWaterModes: [],
  lastSeenAt: undefined,
  alarms: [],
  model: "Condensation Hydromotrix",
  firmware: undefined,
  ...overrides,
});

describe("toDecidegrees", () => {
  it("converts whole and half degrees", () => {
    expect(toDecidegrees(19)).toBe(190);
    expect(toDecidegrees(19.5)).toBe(195);
  });

  it("snaps to the half degree HomeKit offers", () => {
    // Sending 19.3 would be rounded by the boiler anyway, and the echo coming
    // back at 19.5 would read as the plugin ignoring the write.
    expect(toDecidegrees(19.3)).toBe(195);
    expect(toDecidegrees(19.2)).toBe(190);
  });
});

describe("quantizeTargetTemperature", () => {
  it("clamps to what a boiler will accept", () => {
    expect(quantizeTargetTemperature(2)).toBe(5);
    expect(quantizeTargetTemperature(40)).toBe(30);
  });

  it("leaves an in-range half degree alone", () => {
    expect(quantizeTargetTemperature(19.5)).toBe(19.5);
  });
});

describe("toCurrentHeatingCoolingState", () => {
  it("reports HEAT when the setpoint leads the room by more than the hysteresis", () => {
    const zone = makeZoneState({ ambientTemperature: 18, targetTemperature: 20 });
    expect(toCurrentHeatingCoolingState(zone, site())).toBe(CurrentHeatingCoolingState.HEAT);
  });

  it("stays OFF inside the hysteresis band", () => {
    // 1 °C exactly is not "more than", which is what 0.x did and what the
    // Frisquet app shows.
    const zone = makeZoneState({ ambientTemperature: 18, targetTemperature: 19 });
    expect(toCurrentHeatingCoolingState(zone, site())).toBe(CurrentHeatingCoolingState.OFF);
  });

  it("reports OFF while the boiler is in standby, whatever the setpoints say", () => {
    const zone = makeZoneState({ ambientTemperature: 15, targetTemperature: 22 });
    expect(toCurrentHeatingCoolingState(zone, site({ boilerStandby: true }))).toBe(
      CurrentHeatingCoolingState.OFF,
    );
  });

  it("reports OFF rather than guessing when a reading is missing", () => {
    const zone = makeZoneState({ ambientTemperature: undefined });
    expect(toCurrentHeatingCoolingState(zone, site())).toBe(CurrentHeatingCoolingState.OFF);
  });

  it("treats 0 °C as a reading, not as absence", () => {
    const zone = makeZoneState({ ambientTemperature: 0, targetTemperature: 19 });
    expect(toCurrentHeatingCoolingState(zone, site())).toBe(CurrentHeatingCoolingState.HEAT);
  });
});

describe("toTargetHeatingCoolingState", () => {
  it("maps the selector, not the mode the boiler computed", () => {
    // The regression 0.x had: a zone on AUTO whose schedule currently says
    // confort must still show as AUTO, because AUTO is what the user chose.
    const zone = makeZoneState({ selector: ZONE_MODE.AUTO, mode: ZONE_MODE.CONFORT });
    expect(toTargetHeatingCoolingState(zone)).toBe(TargetHeatingCoolingState.AUTO);
  });

  it("maps hors-gel to OFF", () => {
    expect(toTargetHeatingCoolingState(makeZoneState({ selector: ZONE_MODE.HORS_GEL }))).toBe(
      TargetHeatingCoolingState.OFF,
    );
  });

  it("maps both permanent heating selectors to HEAT", () => {
    expect(toTargetHeatingCoolingState(makeZoneState({ selector: ZONE_MODE.CONFORT }))).toBe(
      TargetHeatingCoolingState.HEAT,
    );
    expect(toTargetHeatingCoolingState(makeZoneState({ selector: ZONE_MODE.REDUIT }))).toBe(
      TargetHeatingCoolingState.HEAT,
    );
  });

  it("falls back to AUTO on a selector it does not recognise", () => {
    expect(toTargetHeatingCoolingState(makeZoneState({ selector: 99 }))).toBe(
      TargetHeatingCoolingState.AUTO,
    );
    expect(toTargetHeatingCoolingState(makeZoneState({ selector: undefined }))).toBe(
      TargetHeatingCoolingState.AUTO,
    );
  });
});

describe("selectorForTargetState", () => {
  it("round-trips the states a boiler can represent", () => {
    expect(selectorForTargetState(TargetHeatingCoolingState.AUTO)).toBe(ZONE_MODE.AUTO);
    expect(selectorForTargetState(TargetHeatingCoolingState.HEAT)).toBe(ZONE_MODE.CONFORT);
  });

  it("maps OFF to frost protection", () => {
    // A boiler zone has no off that is safe in winter; hors-gel is what the
    // Frisquet app's own off position does.
    expect(selectorForTargetState(TargetHeatingCoolingState.OFF)).toBe(ZONE_MODE.HORS_GEL);
  });

  it("refuses states the boiler cannot represent", () => {
    expect(selectorForTargetState(TargetHeatingCoolingState.COOL)).toBeUndefined();
  });
});

describe("setpointFieldForMode", () => {
  it("edits the setpoint that is actually in effect", () => {
    // Nudging the dial while the schedule has the zone in réduit must edit the
    // réduit setpoint; writing the comfort one would appear to do nothing until
    // the next scheduled change.
    expect(setpointFieldForMode(ZONE_MODE.REDUIT)).toBe("reducedSetpoint");
    expect(setpointFieldForMode(ZONE_MODE.CONFORT)).toBe("comfortSetpoint");
    expect(setpointFieldForMode(ZONE_MODE.HORS_GEL)).toBe("frostSetpoint");
  });

  it("defaults to comfort when the mode is unknown", () => {
    expect(setpointFieldForMode(undefined)).toBe("comfortSetpoint");
  });
});

describe("describeZoneMode", () => {
  it("names every known mode", () => {
    expect(describeZoneMode(ZONE_MODE.AUTO)).toBe("auto");
    expect(describeZoneMode(ZONE_MODE.CONFORT)).toBe("confort");
    expect(describeZoneMode(ZONE_MODE.REDUIT)).toBe("réduit");
    expect(describeZoneMode(ZONE_MODE.HORS_GEL)).toBe("hors-gel");
  });

  it("says so when it does not recognise one", () => {
    expect(describeZoneMode(42)).toContain("42");
  });
});
