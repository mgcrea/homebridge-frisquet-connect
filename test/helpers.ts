import type { AuthLogger } from "../src/api/auth.js";
import type { ZoneState } from "../src/api/types.js";

/** A logger that records instead of printing, so tests can assert on it. */
export const createTestLogger = (): AuthLogger & { messages: string[] } => {
  const messages: string[] = [];
  return {
    messages,
    debug: (message) => messages.push(`debug: ${message}`),
    info: (message) => messages.push(`info: ${message}`),
    warn: (message) => messages.push(`warn: ${message}`),
  };
};

/** A zone in a known-good state, so each test only states what it cares about. */
export const makeZoneState = (overrides: Partial<ZoneState> = {}): ZoneState => ({
  identifier: "Z1",
  number: 1,
  name: "Living room",
  ambientTemperature: 18.9,
  targetTemperature: 19,
  comfortSetpoint: 19,
  reducedSetpoint: 17,
  frostSetpoint: 12,
  mode: 6,
  selector: 5,
  isOverridden: false,
  isBoosting: false,
  boostAvailable: false,
  ...overrides,
});
