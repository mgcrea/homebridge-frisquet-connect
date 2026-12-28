/** One hot-water mode the boiler offers, e.g. `{ id: 1, name: "Eco" }`. */
export type HotWaterMode = { id: number; name: string };

const STOP_NAME = "Stop";

/**
 * API label to something HomeKit accepts.
 *
 * The timer variants end in U+E809, a glyph from the app's own icon font that
 * renders as nothing elsewhere: "Eco" and "Eco \uE809" look identical. HomeKit
 * also rejects names ending in "+".
 */
export const hotWaterModeName = (label: string): string => {
  const timer = /[\uE000-\uF8FF]/u.test(label);
  const base = label
    .replaceAll(/[\uE000-\uF8FF]/gu, "")
    .replaceAll("+", "Plus")
    .replaceAll(/\s+/gu, " ")
    .trim();
  const name = base === "MAX" ? "Max" : base;
  return timer ? `${name} temporisé` : name;
};

const isAllowed = (id: number, allowed: number[]): boolean =>
  allowed.length === 0 || allowed.includes(id);

/** Modes that get a switch. Stop has none: it is every switch being off. */
export const selectableHotWaterModes = (modes: HotWaterMode[], allowed: number[]): HotWaterMode[] =>
  modes.filter((mode) => mode.name !== STOP_NAME && isAllowed(mode.id, allowed));

/** The mode to send when the active switch is turned off, if there is one. */
export const stopModeFor = (modes: HotWaterMode[], allowed: number[]): number | undefined =>
  modes.find((mode) => mode.name === STOP_NAME && isAllowed(mode.id, allowed))?.id;
