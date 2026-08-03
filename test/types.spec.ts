import { describe, expect, it } from "vitest";
import {
  fromDecidegrees,
  loginResponseSchema,
  parseSiteState,
  parseZoneState,
  siteSchema,
} from "../src/api/types.js";
import loginFixture from "./fixtures/login.json" with { type: "json" };
import siteFixture from "./fixtures/site.json" with { type: "json" };

describe("fromDecidegrees", () => {
  it("converts a reading", () => {
    expect(fromDecidegrees(189)).toBe(18.9);
    expect(fromDecidegrees(105)).toBe(10.5);
  });

  it("treats 0 as a temperature, not as a missing probe", () => {
    // 0.x had this wrong twice — `if (externalTemp)` hid the outside sensor at
    // exactly 0.0 °C, and `assert(temperature)` threw on it.
    expect(fromDecidegrees(0)).toBe(0);
  });

  it("handles negatives", () => {
    expect(fromDecidegrees(-45)).toBe(-4.5);
  });

  it("returns undefined only for genuine absence", () => {
    expect(fromDecidegrees(null)).toBeUndefined();
    expect(fromDecidegrees(undefined)).toBeUndefined();
    expect(fromDecidegrees(Number.NaN)).toBeUndefined();
  });
});

describe("siteSchema", () => {
  it("parses a real capture", () => {
    const site = siteSchema.parse(siteFixture);
    expect(site.zones).toHaveLength(2);
    expect(site.zones[0]?.identifiant).toBe("Z1");
    expect(site.environnement.T_EXT).toBe(105);
  });

  it("ignores keys it does not know about", () => {
    // Forward compatibility: an addition upstream must not fail the poll.
    const site = siteSchema.parse({ ...siteFixture, une_nouvelle_cle: { anything: true } });
    expect(site.zones).toHaveLength(2);
  });

  it("survives a payload with almost nothing in it", () => {
    const site = siteSchema.parse({});
    expect(site.zones).toEqual([]);
    expect(site.carac_site.CHAUDIERE_EN_VEILLE).toBe(false);
    expect(site.vacances.MODE_VACANCES).toBe(false);
  });

  it("keeps the schedule opaque but intact", () => {
    const site = siteSchema.parse(siteFixture);
    expect(site.zones[0]?.programmation).toHaveLength(7);
  });

  it("rejects a zone with no identifier rather than inventing one", () => {
    // Identity is derived from `identifiant`; a missing one must fail loudly,
    // not silently produce an accessory nobody can match to a room.
    const broken = { ...siteFixture, zones: [{ numero: 1 }] };
    expect(siteSchema.safeParse(broken).success).toBe(false);
  });
});

describe("parseZoneState", () => {
  it("converts every temperature out of decidegrees", () => {
    const site = siteSchema.parse(siteFixture);
    const zone = parseZoneState(site.zones[0]!);

    expect(zone.identifier).toBe("Z1");
    expect(zone.number).toBe(1);
    expect(zone.ambientTemperature).toBe(18.9);
    expect(zone.targetTemperature).toBe(19);
    expect(zone.comfortSetpoint).toBe(19);
    expect(zone.frostSetpoint).toBe(12);
  });

  it("keeps MODE and SELECTEUR apart", () => {
    // The capture has a zone on AUTO (5) whose schedule currently says confort
    // (6). Collapsing the two is the bug this whole refactor exists to fix.
    const site = siteSchema.parse(siteFixture);
    const zone = parseZoneState(site.zones[0]!);

    expect(zone.selector).toBe(5);
    expect(zone.mode).toBe(6);
  });

  it("falls back to the identifier when a zone has no name", () => {
    const site = siteSchema.parse({ ...siteFixture, zones: [{ identifiant: "Z9", numero: 9 }] });
    expect(parseZoneState(site.zones[0]!).name).toBe("Z9");
  });
});

describe("parseSiteState", () => {
  it("derives the display state from a real capture", () => {
    const state = parseSiteState(siteSchema.parse(siteFixture));

    expect(state.outsideTemperature).toBe(10.5);
    expect(state.boilerStandby).toBe(false);
    expect(state.model).toBe("Condensation Hydromotrix");
    expect(state.lastSeenAt?.getTime()).toBe(1_766_407_098_000);
  });

  it("excludes installer notes from the alarm list", () => {
    // `alarmes_pro` carries standing notes — the capture has a permanent
    // "ABAISSEMENT TEMPERATURE PLANCHER CHAUFFANT" — so folding it in would
    // pin StatusFault to true forever.
    const state = parseSiteState(siteSchema.parse(siteFixture));
    expect(state.alarms).toEqual([]);
  });

  it("surfaces real alarms", () => {
    const state = parseSiteState(
      siteSchema.parse({ ...siteFixture, alarmes: [{ nom: "PRESSION EAU BASSE" }] }),
    );
    expect(state.alarms).toEqual(["PRESSION EAU BASSE"]);
  });

  it("names the boiler even when the product block is empty", () => {
    const state = parseSiteState(siteSchema.parse({ ...siteFixture, produit: {} }));
    expect(state.model).toBe("Frisquet Connect");
  });
});

describe("loginResponseSchema", () => {
  it("extracts the token and the account's boilers", () => {
    const login = loginResponseSchema.parse(loginFixture);
    expect(login.token).toHaveLength(32);
    expect(login.utilisateur.sites).toHaveLength(1);
    expect(login.utilisateur.sites[0]?.identifiant_chaudiere).toBeTruthy();
  });

  it("defaults maintenance to off when the field is absent", () => {
    const login = loginResponseSchema.parse({ token: "x", utilisateur: { sites: [] } });
    expect(login.maintenance_en_cours).toBe(false);
  });

  it("rejects a response with no token", () => {
    expect(loginResponseSchema.safeParse({ utilisateur: { sites: [] } }).success).toBe(false);
    expect(loginResponseSchema.safeParse({ token: "" }).success).toBe(false);
  });
});
