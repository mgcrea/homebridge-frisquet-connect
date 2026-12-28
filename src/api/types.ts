import { z } from "zod";
import { hotWaterModeName, type HotWaterMode } from "../util/hot-water.js";
import { DECIDEGREES_PER_DEGREE } from "./const.js";

/**
 * Wire schemas for the Frisquet Connect BFF.
 *
 * Everything optional is `.nullish()` and everything collection-shaped carries a
 * `.default()`, so a field appearing or disappearing upstream degrades one
 * reading rather than failing the whole poll. Objects are non-strict on purpose:
 * unknown keys are dropped, not rejected.
 */

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

export const siteRefSchema = z.object({
  identifiant_chaudiere: z.string(),
  nom: z.string().nullish(),
});
export type SiteRef = z.infer<typeof siteRefSchema>;

export const loginResponseSchema = z.object({
  token: z.string().min(1),
  maintenance_en_cours: z.boolean().default(false),
  utilisateur: z
    .object({
      sites: z.array(siteRefSchema).default([]),
    })
    .default({ sites: [] }),
});
export type LoginResponse = z.infer<typeof loginResponseSchema>;

// ---------------------------------------------------------------------------
// Site
// ---------------------------------------------------------------------------

/** All temperatures are decidegrees. `CAMB` is derived — see `parseZoneState`. */
export const caracZoneSchema = z.object({
  MODE: z.number().nullish(),
  SELECTEUR: z.number().nullish(),
  TAMB: z.number().nullish(),
  CAMB: z.number().nullish(),
  DERO: z.boolean().nullish(),
  CONS_RED: z.number().nullish(),
  CONS_CONF: z.number().nullish(),
  CONS_HG: z.number().nullish(),
  ACTIVITE_BOOST: z.boolean().nullish(),
});
export type CaracZone = z.infer<typeof caracZoneSchema>;

export const zoneSchema = z.object({
  id: z.number().nullish(),
  /** "Z1", "Z2" — the user-facing key, and what accessory ids are derived from. */
  identifiant: z.string(),
  /** 1, 2, 3 — what order keys are suffixed with (`CONS_CONF_Z1`). */
  numero: z.number(),
  nom: z.string().nullish(),
  boost_disponible: z.boolean().default(false),
  carac_zone: caracZoneSchema.default({}),
  /**
   * Seven days of 48 half-hour slots, each 0 (réduit) or 1 (confort). Parsed as
   * opaque: the plugin never edits the schedule, and modelling it would only
   * create a shape that has to track upstream.
   */
  programmation: z.array(z.unknown()).default([]),
});
export type Zone = z.infer<typeof zoneSchema>;

export const produitSchema = z.object({
  gamme: z.string().nullish(),
  chaudiere: z.string().nullish(),
  version1: z.string().nullish(),
  version2: z.string().nullish(),
  puissance: z.string().nullish(),
});

export const caracSiteSchema = z.object({
  /** Epoch seconds, as a string. */
  DATE_HEURE_CHAUDIERE: z.string().nullish(),
  CHAUDIERE_EN_VEILLE: z.boolean().default(false),
  AUTO_MANU: z.boolean().nullish(),
});

const modeEcsSchema = z.object({
  nom: z.string().nullish(),
  id: z.number().nullish(),
  code: z.string().nullish(),
});

export const ecsSchema = z.object({
  TYPE_ECS: z.number().nullish(),
  solaire: z.boolean().nullish(),
  AVEC_ECS: z.boolean().nullish(),
  MODE_ECS: modeEcsSchema.nullish(),
  MODE_ECS_SOLAIRE: modeEcsSchema.nullish(),
  MODE_ECS_PAC: modeEcsSchema.nullish(),
});

export const environnementSchema = z.object({
  /** Outside probe, decidegrees. Absent on boilers without one; 0 is a real reading. */
  T_EXT: z.number().nullish(),
  T_EXT_GE: z.number().nullish(),
});

export const vacancesSchema = z.object({
  DATE_DEP_VACANCES: z.string().nullish(),
  DATE_RET_VACANCES: z.string().nullish(),
  MODE_VACANCES: z.boolean().default(false),
});

const alarmSchema = z.object({ nom: z.string().nullish() });

export const siteSchema = z.object({
  identifiant_chaudiere: z.string().nullish(),
  nom: z.string().nullish(),
  sigmacom: z.string().nullish(),
  agi: z.string().nullish(),
  timezone: z.string().nullish(),
  /** Epoch seconds, as a string. Lags the boiler clock by several minutes. */
  date_derniere_remontee: z.string().nullish(),
  produit: produitSchema.default({}),
  carac_site: caracSiteSchema.default({ CHAUDIERE_EN_VEILLE: false }),
  ecs: ecsSchema.default({}),
  modes_ecs: z.array(modeEcsSchema).default([]),
  environnement: environnementSchema.default({}),
  vacances: vacancesSchema.default({ MODE_VACANCES: false }),
  zones: z.array(zoneSchema).default([]),
  alarmes: z.array(alarmSchema).default([]),
  alarmes_pro: z.array(alarmSchema).default([]),
});
export type Site = z.infer<typeof siteSchema>;

// ---------------------------------------------------------------------------
// Derived state
//
// Pure transforms from the wire shape into something the accessories can use
// without knowing any French field names or the decidegree convention.
// ---------------------------------------------------------------------------

/**
 * Decidegrees to °C.
 *
 * Only null/undefined/NaN become `undefined`. A reading of exactly 0 is a real
 * temperature — 0.0 °C outside is a January morning, not a missing probe. Both
 * of 0.x's truthiness bugs (`if (externalTemp)` and `assert(temperature)`) came
 * from conflating the two.
 */
export const fromDecidegrees = (value: number | null | undefined): number | undefined => {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return undefined;
  }
  return value / DECIDEGREES_PER_DEGREE;
};

export type ZoneState = {
  /** "Z1" — identity key. */
  identifier: string;
  /** 1 — order-key suffix. */
  number: number;
  name: string;
  /** Measured room temperature, °C. */
  ambientTemperature: number | undefined;
  /** Applied setpoint, °C. Derived by the boiler from whichever CONS_* `mode` selects. */
  targetTemperature: number | undefined;
  comfortSetpoint: number | undefined;
  reducedSetpoint: number | undefined;
  frostSetpoint: number | undefined;
  /** Raw MODE — the mode in effect right now. Read-only. */
  mode: number | undefined;
  /** Raw SELECTEUR — what the user picked. This is what writes target. */
  selector: number | undefined;
  /** A temporary override (dérogation) is active. */
  isOverridden: boolean;
  isBoosting: boolean;
  boostAvailable: boolean;
};

export const parseZoneState = (zone: Zone): ZoneState => {
  const carac = zone.carac_zone;
  return {
    identifier: zone.identifiant,
    number: zone.numero,
    name: zone.nom ?? zone.identifiant,
    ambientTemperature: fromDecidegrees(carac.TAMB),
    targetTemperature: fromDecidegrees(carac.CAMB),
    comfortSetpoint: fromDecidegrees(carac.CONS_CONF),
    reducedSetpoint: fromDecidegrees(carac.CONS_RED),
    frostSetpoint: fromDecidegrees(carac.CONS_HG),
    mode: carac.MODE ?? undefined,
    selector: carac.SELECTEUR ?? undefined,
    isOverridden: carac.DERO ?? false,
    isBoosting: carac.ACTIVITE_BOOST ?? false,
    boostAvailable: zone.boost_disponible,
  };
};

export type SiteState = {
  outsideTemperature: number | undefined;
  boilerStandby: boolean;
  onHoliday: boolean;
  /** Active hot-water mode id; absent when the boiler makes no hot water. */
  hotWaterMode: number | undefined;
  /** Every mode the API lists, which can be more than the app offers. */
  hotWaterModes: HotWaterMode[];
  /** When the boiler last uplinked. Lags real time by several minutes. */
  lastSeenAt: Date | undefined;
  /**
   * User-facing alarms only.
   *
   * `alarmes_pro` is deliberately excluded: it carries standing installer notes
   * (the reference capture has a permanent "ABAISSEMENT TEMPERATURE PLANCHER
   * CHAUFFANT"), so folding it in would pin StatusFault to true forever.
   */
  alarms: string[];
  model: string;
  firmware: string | undefined;
};

/** Epoch seconds as a string — the API's format for both timestamps. */
const parseEpochSeconds = (value: string | null | undefined): Date | undefined => {
  if (!value) {
    return undefined;
  }
  const seconds = Number(value);
  return Number.isFinite(seconds) ? new Date(seconds * 1000) : undefined;
};

export const parseSiteState = (site: Site): SiteState => {
  const model = [site.produit.gamme, site.produit.chaudiere].filter(Boolean).join(" ");
  return {
    outsideTemperature: fromDecidegrees(site.environnement.T_EXT),
    boilerStandby: site.carac_site.CHAUDIERE_EN_VEILLE,
    onHoliday: site.vacances.MODE_VACANCES,
    hotWaterMode: site.ecs.MODE_ECS?.id ?? undefined,
    hotWaterModes: site.modes_ecs.flatMap(({ id, nom }) =>
      typeof id === "number" && nom ? [{ id, name: hotWaterModeName(nom) }] : [],
    ),
    lastSeenAt: parseEpochSeconds(site.date_derniere_remontee),
    alarms: site.alarmes.map((alarm) => alarm.nom).filter((nom): nom is string => Boolean(nom)),
    model: model || "Frisquet Connect",
    firmware: site.produit.version1 ?? undefined,
  };
};
