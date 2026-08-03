import { describe, expect, it } from "vitest";
import { accessoryIdFor, serialNumberFor } from "../src/util/identity.js";

describe("accessoryIdFor", () => {
  // This is the single most important assertion in the suite. HomeKit accessory
  // UUIDs are generated from this string, so any change to the format silently
  // re-creates every user's zones as new accessories and drops their names,
  // rooms, scenes and automations. If this test fails, the fix is the code.
  it("produces the exact format 0.x shipped", () => {
    expect(accessoryIdFor("12345678901234", "Z1")).toBe("FrisquetConnect:78901234:accessories:Z1");
  });

  it("keeps the odd slice(6) that 0.x used", () => {
    // Not meaningful, just load-bearing: the first six characters are dropped.
    expect(accessoryIdFor("ABCDEFGH", "Z2")).toBe("FrisquetConnect:GH:accessories:Z2");
  });

  it("distinguishes zones on the same site", () => {
    const site = "12345678901234";
    expect(accessoryIdFor(site, "Z1")).not.toBe(accessoryIdFor(site, "Z2"));
  });

  it("distinguishes the outside probe from a zone", () => {
    const site = "12345678901234";
    expect(accessoryIdFor(site, "T_EXT")).toBe("FrisquetConnect:78901234:accessories:T_EXT");
  });
});

describe("serialNumberFor", () => {
  it("joins the site and device ids", () => {
    expect(serialNumberFor("12345678901234", "Z1")).toBe("12345678901234.Z1");
  });
});
