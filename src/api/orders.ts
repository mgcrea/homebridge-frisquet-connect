import { DECIDEGREES_PER_DEGREE, ORDER_PATH } from "./const.js";
import type { ZoneState } from "./types.js";

/**
 * Zone control orders — the write path.
 *
 * ---------------------------------------------------------------------------
 * This file contains every decision about the wire shape of a write, so that
 * correcting the protocol after probing touches one module. The accessory, the
 * coalescer, the client and the platform are all written against `ZoneOrder`
 * and stay correct regardless of what the endpoint turns out to want.
 *
 * PROVENANCE: no write appears in the capture this plugin was built from — the
 * recorded session is read-only — so the shape was reconstructed from an
 * independent client (markkvdb/frisquet-api) and then verified against a real
 * boiler with `scripts/probe.ts`.
 *
 * Confirmed on a Hydromotrix Condensation, two zones:
 *   - POST /ordres/{siteId} with a JSON array of {cle, valeur}, values as
 *     strings, keys suffixed with the zone's `numero`.
 *   - CONS_CONF_Z1  190 → 195 → 190, echoed back on the next read.
 *   - SELECTEUR_Z1  8 → 5 → 8, echoed back on the next read.
 *
 * Following the same pattern but not individually exercised: CONS_RED_Z*,
 * CONS_HG_Z*, ACTIVITE_BOOST_Z*, MODE_ECS. A wrong `cle` is accepted with a 200 and then
 * silently dropped, which is why the probe diffs the whole `carac_zone` instead
 * of trusting the status code — re-run it if a write ever appears to do nothing.
 * ---------------------------------------------------------------------------
 */

/**
 * A change to one zone. Setpoints are in decidegrees, matching the wire.
 *
 * `selector` targets `SELECTEUR` — the user-chosen mode. Writing `MODE` would
 * be meaningless: the boiler recomputes it from the schedule on every uplink.
 */
export type ZoneOrder = {
  selector?: number;
  comfortSetpoint?: number;
  reducedSetpoint?: number;
  frostSetpoint?: number;
  boost?: boolean;
};

/** One `{cle, valeur}` pair. The API takes an array of these; values are strings. */
export type OrderPair = { cle: string; valeur: string };

export type OrderRequest = {
  method: "POST";
  path: string;
  body: string;
  contentType: string;
};

/** Order keys are suffixed with the zone's `numero`, not its `identifiant`. */
const ORDER_KEYS = {
  selector: (n: number) => `SELECTEUR_Z${n}`,
  comfortSetpoint: (n: number) => `CONS_CONF_Z${n}`,
  reducedSetpoint: (n: number) => `CONS_RED_Z${n}`,
  frostSetpoint: (n: number) => `CONS_HG_Z${n}`,
  boost: (n: number) => `ACTIVITE_BOOST_Z${n}`,
} as const;

/** Flatten a `ZoneOrder` into the wire's key/value pairs. */
export const buildOrderPairs = (zone: ZoneState, order: ZoneOrder): OrderPair[] => {
  const pairs: OrderPair[] = [];
  const n = zone.number;

  if (order.selector !== undefined) {
    pairs.push({ cle: ORDER_KEYS.selector(n), valeur: String(order.selector) });
  }
  if (order.comfortSetpoint !== undefined) {
    pairs.push({ cle: ORDER_KEYS.comfortSetpoint(n), valeur: String(order.comfortSetpoint) });
  }
  if (order.reducedSetpoint !== undefined) {
    pairs.push({ cle: ORDER_KEYS.reducedSetpoint(n), valeur: String(order.reducedSetpoint) });
  }
  if (order.frostSetpoint !== undefined) {
    pairs.push({ cle: ORDER_KEYS.frostSetpoint(n), valeur: String(order.frostSetpoint) });
  }
  if (order.boost !== undefined) {
    pairs.push({ cle: ORDER_KEYS.boost(n), valeur: order.boost ? "1" : "0" });
  }

  return pairs;
};

/** The single place the wire shape of a write is decided. */
const buildRequest = (siteId: string, pairs: OrderPair[]): OrderRequest => ({
  method: "POST",
  path: ORDER_PATH(siteId),
  body: JSON.stringify(pairs),
  contentType: "application/json",
});

export const buildZoneOrderRequest = (
  siteId: string,
  zone: ZoneState,
  order: ZoneOrder,
): OrderRequest => buildRequest(siteId, buildOrderPairs(zone, order));

/** Hot water belongs to the boiler, not a zone, so its key carries no suffix. */
export const buildHotWaterModeRequest = (siteId: string, mode: number): OrderRequest =>
  buildRequest(siteId, [{ cle: "MODE_ECS", valeur: String(mode) }]);

/**
 * True when the order would change nothing the boiler is not already doing.
 *
 * Worth checking: HomeKit re-sends the value it already holds on plenty of
 * interactions, and every avoided write is one fewer chance of a 429.
 */
export const isNoopOrder = (zone: ZoneState, order: ZoneOrder): boolean => {
  const pairs = buildOrderPairs(zone, order);
  if (pairs.length === 0) {
    return true;
  }

  return (
    unchanged(order.selector, zone.selector) &&
    unchanged(order.comfortSetpoint, toDdeg(zone.comfortSetpoint)) &&
    unchanged(order.reducedSetpoint, toDdeg(zone.reducedSetpoint)) &&
    unchanged(order.frostSetpoint, toDdeg(zone.frostSetpoint)) &&
    (order.boost === undefined || order.boost === zone.isBoosting)
  );
};

/** The zone as it stands once the boiler has accepted `order`. */
export const applyZoneOrder = (zone: ZoneState, order: ZoneOrder): ZoneState => ({
  ...zone,
  ...(order.selector !== undefined && { selector: order.selector }),
  ...(order.comfortSetpoint !== undefined && {
    comfortSetpoint: order.comfortSetpoint / DECIDEGREES_PER_DEGREE,
  }),
  ...(order.reducedSetpoint !== undefined && {
    reducedSetpoint: order.reducedSetpoint / DECIDEGREES_PER_DEGREE,
  }),
  ...(order.frostSetpoint !== undefined && {
    frostSetpoint: order.frostSetpoint / DECIDEGREES_PER_DEGREE,
  }),
  ...(order.boost !== undefined && { isBoosting: order.boost }),
});

/** An unset field changes nothing; a set one only counts if it differs. */
const unchanged = (next: number | undefined, current: number | undefined): boolean =>
  next === undefined || (current !== undefined && next === current);

/** `ZoneState` carries °C; orders carry decidegrees. Local so no cycle with util/mapping. */
const toDdeg = (celsius: number | undefined): number | undefined =>
  celsius === undefined ? undefined : Math.round(celsius * 10);
