import { describe, expect, it } from "vitest";
import { buildHotWaterModeRequest } from "../src/api/orders.js";
import { parseSiteState, siteSchema } from "../src/api/types.js";
import { hotWaterModeName, selectableHotWaterModes, stopModeFor } from "../src/util/hot-water.js";
import siteFixture from "./fixtures/site.json" with { type: "json" };

const site = () => parseSiteState(siteSchema.parse(siteFixture));

describe("hot water modes", () => {
  it("tells the timer variants apart and yields HomeKit-safe names", () => {
    expect(site().hotWaterModes).toEqual([
      { id: 0, name: "Max" },
      { id: 1, name: "Eco" },
      { id: 2, name: "Eco temporisé" },
      { id: 3, name: "Eco Plus" },
      { id: 4, name: "Eco Plus temporisé" },
      { id: 5, name: "Stop" },
    ]);
    expect(hotWaterModeName("Eco + \uE809")).toBe("Eco Plus temporisé");
  });

  it("filters modes, and only stops when stop is allowed", () => {
    const { hotWaterModes } = site();
    expect(selectableHotWaterModes(hotWaterModes, [])).toHaveLength(5);
    expect(selectableHotWaterModes(hotWaterModes, [0, 1, 2]).map(({ id }) => id)).toEqual([
      0, 1, 2,
    ]);
    expect(stopModeFor(hotWaterModes, [])).toBe(5);
    expect(stopModeFor(hotWaterModes, [0, 1, 2])).toBeUndefined();
  });

  it("sends an unsuffixed key", () => {
    expect(JSON.parse(buildHotWaterModeRequest("1", 2).body)).toEqual([
      { cle: "MODE_ECS", valeur: "2" },
    ]);
  });
});
