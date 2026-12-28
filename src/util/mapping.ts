import {
  DECIDEGREES_PER_DEGREE,
  HEATING_HYSTERESIS_DDEG,
  MAX_TARGET_TEMPERATURE_C,
  MIN_TARGET_TEMPERATURE_C,
  TARGET_TEMPERATURE_STEP_C,
  ZONE_MODE,
} from "../api/const.js";
import type { SiteState, ZoneState } from "../api/types.js";

/**
 * HomeKit ↔ Frisquet conversion. Pure, and deliberately free of any `homebridge`
 * import so it can be tested without a HAP bridge — which is the whole reason
 * the numeric enums below are re-declared here rather than read off
 * `Characteristic`. The values match HAP exactly.
 */

/** `Characteristic.CurrentHeatingCoolingState` */
export const CurrentHeatingCoolingState = { OFF: 0, HEAT: 1, COOL: 2 } as const;

/** `Characteristic.TargetHeatingCoolingState` */
export const TargetHeatingCoolingState = { OFF: 0, HEAT: 1, COOL: 2, AUTO: 3 } as const;

/** `Characteristic.TemperatureDisplayUnits` */
export const TemperatureDisplayUnits = { CELSIUS: 0, FAHRENHEIT: 1 } as const;

/** `Categories`, passed to `new PlatformAccessory` for the Home-app tile icon. */
export const AccessoryCategory = { SWITCH: 8, THERMOSTAT: 9, SENSOR: 10 } as const;

// ---------------------------------------------------------------------------
// Temperatures
// ---------------------------------------------------------------------------

/** °C to the decidegrees the wire wants, snapped to the step HomeKit offers. */
export const toDecidegrees = (celsius: number): number =>
  Math.round(quantizeTargetTemperature(celsius) * DECIDEGREES_PER_DEGREE);

/**
 * Clamp to what a boiler will accept and snap to the 0.5 °C step.
 *
 * HomeKit lets a user drag to any value its props allow; sending 19.37 °C would
 * be rounded by the boiler anyway, and the echo coming back at 19.5 would read
 * as the plugin ignoring the write.
 */
export const quantizeTargetTemperature = (celsius: number): number => {
  const clamped = Math.min(MAX_TARGET_TEMPERATURE_C, Math.max(MIN_TARGET_TEMPERATURE_C, celsius));
  return Math.round(clamped / TARGET_TEMPERATURE_STEP_C) * TARGET_TEMPERATURE_STEP_C;
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/**
 * Is the zone calling for heat?
 *
 * The API exposes no burner flag per zone, so this infers it from the setpoint
 * sitting above the measured temperature by more than the hysteresis — the rule
 * 0.x used, kept because it matches what the Frisquet app displays.
 */
export const toCurrentHeatingCoolingState = (zone: ZoneState, site: SiteState): number => {
  if (site.boilerStandby) {
    return CurrentHeatingCoolingState.OFF;
  }
  const { targetTemperature, ambientTemperature } = zone;
  if (targetTemperature === undefined || ambientTemperature === undefined) {
    return CurrentHeatingCoolingState.OFF;
  }
  const deltaC = HEATING_HYSTERESIS_DDEG / DECIDEGREES_PER_DEGREE;
  return targetTemperature > ambientTemperature + deltaC
    ? CurrentHeatingCoolingState.HEAT
    : CurrentHeatingCoolingState.OFF;
};

/**
 * What the user selected, not what the boiler is doing right now.
 *
 * 0.x read `MODE` here, which is the mode the boiler *computed* from the
 * schedule — so a zone on AUTO showed as HEAT and toggling it did nothing
 * coherent. `SELECTEUR` is the field the user owns and the field writes target.
 */
export const toTargetHeatingCoolingState = (zone: ZoneState): number => {
  switch (zone.selector) {
    case ZONE_MODE.HORS_GEL:
      return TargetHeatingCoolingState.OFF;
    case ZONE_MODE.AUTO:
      return TargetHeatingCoolingState.AUTO;
    case ZONE_MODE.CONFORT:
    case ZONE_MODE.REDUIT:
      return TargetHeatingCoolingState.HEAT;
    default:
      // An unknown selector is more likely a new mode than a fault; AUTO is the
      // least surprising thing to show and the least destructive to write back.
      return TargetHeatingCoolingState.AUTO;
  }
};

/**
 * HomeKit target state to a `SELECTEUR` value.
 *
 * OFF maps to hors-gel rather than a true off: a boiler zone has no "off" that
 * is safe in winter, and frost protection is what the Frisquet app's own off
 * position does. Returns undefined for states the boiler cannot represent.
 */
export const selectorForTargetState = (state: number): number | undefined => {
  switch (state) {
    case TargetHeatingCoolingState.OFF:
      return ZONE_MODE.HORS_GEL;
    case TargetHeatingCoolingState.AUTO:
      return ZONE_MODE.AUTO;
    case TargetHeatingCoolingState.HEAT:
      return ZONE_MODE.CONFORT;
    default:
      return undefined;
  }
};

/**
 * Which setpoint a target-temperature write should land on.
 *
 * Keyed off `MODE` — the mode in effect — not `SELECTEUR`. Nudging the dial
 * while the schedule has the zone in réduit should edit the réduit setpoint;
 * writing the comfort one would appear to do nothing until the next scheduled
 * change. `CAMB` itself is derived and cannot be written.
 */
export const setpointFieldForMode = (
  mode: number | undefined,
): "comfortSetpoint" | "reducedSetpoint" | "frostSetpoint" => {
  switch (mode) {
    case ZONE_MODE.REDUIT:
      return "reducedSetpoint";
    case ZONE_MODE.HORS_GEL:
      return "frostSetpoint";
    default:
      return "comfortSetpoint";
  }
};

/**
 * The mode in effect, without waiting for the boiler to recompute `MODE`.
 *
 * `MODE` lags a selector change by minutes. A permanent selector says what it
 * will become; on auto the schedule only knows confort and réduit, so a
 * lingering hors-gel is stale — and trusting it would edit the frost setpoint.
 */
export const activeMode = (zone: ZoneState, onHoliday: boolean): number | undefined => {
  if (onHoliday || zone.isOverridden) {
    return zone.mode;
  }
  if (zone.selector !== undefined && zone.selector !== ZONE_MODE.AUTO) {
    return zone.selector;
  }
  return zone.mode === ZONE_MODE.HORS_GEL ? ZONE_MODE.CONFORT : zone.mode;
};

/**
 * Show the setpoint a temperature write edits, rather than `CAMB`.
 *
 * `CAMB` is only recomputed on the boiler's uplink, so reading it back after a
 * write returns the old value and HomeKit appears to undo the change.
 */
export const withActiveSetpoint = (zone: ZoneState, onHoliday: boolean): ZoneState => ({
  ...zone,
  targetTemperature:
    zone[setpointFieldForMode(activeMode(zone, onHoliday))] ?? zone.targetTemperature,
});

/** For log lines. */
export const describeZoneMode = (mode: number | undefined): string => {
  switch (mode) {
    case ZONE_MODE.AUTO:
      return "auto";
    case ZONE_MODE.CONFORT:
      return "confort";
    case ZONE_MODE.REDUIT:
      return "réduit";
    case ZONE_MODE.HORS_GEL:
      return "hors-gel";
    default:
      return `unknown (${String(mode)})`;
  }
};
