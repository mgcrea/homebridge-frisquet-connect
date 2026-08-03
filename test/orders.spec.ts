import { describe, expect, it } from "vitest";
import { ZONE_MODE } from "../src/api/const.js";
import { buildOrderPairs, buildZoneOrderRequest, isNoopOrder } from "../src/api/orders.js";
import { makeZoneState } from "./helpers.js";

const SITE = "12345678901234";

describe("buildOrderPairs", () => {
  it("suffixes keys with the zone number, not its identifier", () => {
    // `identifiant` is "Z1" but `numero` is what the wire wants; on a boiler
    // where the two diverge, using the identifier would target the wrong zone.
    const zone = makeZoneState({ identifier: "Z2", number: 2 });
    expect(buildOrderPairs(zone, { comfortSetpoint: 195 })).toEqual([
      { cle: "CONS_CONF_Z2", valeur: "195" },
    ]);
  });

  it("maps every field to its documented key", () => {
    const zone = makeZoneState();
    expect(buildOrderPairs(zone, { selector: ZONE_MODE.CONFORT })).toEqual([
      { cle: "SELECTEUR_Z1", valeur: "6" },
    ]);
    expect(buildOrderPairs(zone, { reducedSetpoint: 170 })).toEqual([
      { cle: "CONS_RED_Z1", valeur: "170" },
    ]);
    expect(buildOrderPairs(zone, { frostSetpoint: 120 })).toEqual([
      { cle: "CONS_HG_Z1", valeur: "120" },
    ]);
  });

  it("sends booleans as 1 and 0", () => {
    const zone = makeZoneState();
    expect(buildOrderPairs(zone, { boost: true })).toEqual([
      { cle: "ACTIVITE_BOOST_Z1", valeur: "1" },
    ]);
    expect(buildOrderPairs(zone, { boost: false })).toEqual([
      { cle: "ACTIVITE_BOOST_Z1", valeur: "0" },
    ]);
  });

  it("carries a merged order as several pairs in one array", () => {
    const pairs = buildOrderPairs(makeZoneState(), {
      selector: ZONE_MODE.CONFORT,
      comfortSetpoint: 205,
    });
    expect(pairs).toHaveLength(2);
  });

  it("emits nothing for an empty order", () => {
    expect(buildOrderPairs(makeZoneState(), {})).toEqual([]);
  });
});

describe("buildZoneOrderRequest", () => {
  it("produces the documented method, path and body", () => {
    const request = buildZoneOrderRequest(SITE, makeZoneState(), { comfortSetpoint: 195 });

    expect(request.method).toBe("POST");
    expect(request.path).toBe(`/ordres/${SITE}`);
    expect(request.contentType).toBe("application/json");
    expect(JSON.parse(request.body)).toEqual([{ cle: "CONS_CONF_Z1", valeur: "195" }]);
  });

  it("sends values as strings", () => {
    // The API takes `valeur` as a string; sending a number is the kind of thing
    // that gets accepted with a 200 and then quietly ignored.
    const request = buildZoneOrderRequest(SITE, makeZoneState(), { selector: 5 });
    const [pair] = JSON.parse(request.body) as { cle: string; valeur: unknown }[];
    expect(typeof pair?.valeur).toBe("string");
  });
});

describe("isNoopOrder", () => {
  it("skips a write that matches what the boiler already has", () => {
    // HomeKit re-sends values it already holds on plenty of interactions, and
    // every avoided write is one fewer chance of a 429.
    const zone = makeZoneState({ comfortSetpoint: 19, selector: ZONE_MODE.AUTO });
    expect(isNoopOrder(zone, { comfortSetpoint: 190 })).toBe(true);
    expect(isNoopOrder(zone, { selector: ZONE_MODE.AUTO })).toBe(true);
  });

  it("lets a real change through", () => {
    const zone = makeZoneState({ comfortSetpoint: 19, selector: ZONE_MODE.AUTO });
    expect(isNoopOrder(zone, { comfortSetpoint: 205 })).toBe(false);
    expect(isNoopOrder(zone, { selector: ZONE_MODE.HORS_GEL })).toBe(false);
  });

  it("treats an empty order as a no-op", () => {
    expect(isNoopOrder(makeZoneState(), {})).toBe(true);
  });

  it("lets a write through when the current value is unknown", () => {
    // Better one redundant request than silently dropping a user's change.
    const zone = makeZoneState({ comfortSetpoint: undefined });
    expect(isNoopOrder(zone, { comfortSetpoint: 190 })).toBe(false);
  });

  it("blocks a merged order only when every field is unchanged", () => {
    const zone = makeZoneState({ comfortSetpoint: 19, selector: ZONE_MODE.AUTO });
    expect(isNoopOrder(zone, { comfortSetpoint: 190, selector: ZONE_MODE.AUTO })).toBe(true);
    expect(isNoopOrder(zone, { comfortSetpoint: 190, selector: ZONE_MODE.CONFORT })).toBe(false);
  });

  it("compares boost as a boolean", () => {
    const zone = makeZoneState({ isBoosting: false });
    expect(isNoopOrder(zone, { boost: false })).toBe(true);
    expect(isNoopOrder(zone, { boost: true })).toBe(false);
  });
});
