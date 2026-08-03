/**
 * Live smoke test against a real Frisquet Connect account.
 *
 *   FRISQUET_EMAIL=you@example.com FRISQUET_PASSWORD='…' pnpm probe
 *
 * Read-only by default. Add PROBE_WRITE to verify the order endpoint:
 *
 *   … PROBE_WRITE=Z1 pnpm probe                    # no-op write, fully safe
 *   … PROBE_WRITE=Z1 PROBE_SETPOINT=19.5 pnpm probe  # real change, then restored
 *
 * Why this exists: no write request appears in any capture we hold, so the
 * shape in src/api/orders.ts is reconstructed rather than observed. A wrong
 * `cle` is accepted with a 200 and then silently ignored — so this diffs the
 * whole carac_zone before and after instead of trusting the status code.
 */

import { FrisquetConnectAuth, maskEmail } from "../src/api/auth.js";
import { FrisquetConnectClient } from "../src/api/client.js";
import { ORDER_SETTLE_MS } from "../src/api/const.js";
import { buildZoneOrderRequest, type ZoneOrder } from "../src/api/orders.js";
import { RequestPacer, sleep } from "../src/api/pacer.js";
import { parseSiteState, parseZoneState, type CaracZone, type Site } from "../src/api/types.js";
import { describeZoneMode, toDecidegrees } from "../src/util/mapping.js";

const logger = {
  debug: (message: string) => {
    if (process.env["PROBE_DEBUG"]) {
      console.log(`  · ${message}`);
    }
  },
  info: (message: string) => console.log(`  · ${message}`),
  warn: (message: string) => console.warn(`  ! ${message}`),
};

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing ${name}. See the comment at the top of scripts/probe.ts.`);
    process.exit(1);
  }
  return value;
};

const caracOf = (site: Site, identifier: string): CaracZone | undefined =>
  site.zones.find((zone) => zone.identifiant === identifier)?.carac_zone;

/** Print every field of carac_zone that moved between two reads. */
const diffCarac = (before: CaracZone, after: CaracZone): string[] => {
  const changes: string[] = [];
  for (const key of Object.keys(before) as (keyof CaracZone)[]) {
    if (before[key] !== after[key]) {
      changes.push(`${key}: ${JSON.stringify(before[key])} → ${JSON.stringify(after[key])}`);
    }
  }
  return changes;
};

const main = async (): Promise<void> => {
  const email = required("FRISQUET_EMAIL");
  const password = required("FRISQUET_PASSWORD");

  const pacer = new RequestPacer();
  const auth = new FrisquetConnectAuth({ email, password, pacer, logger });
  const client = new FrisquetConnectClient({ auth, pacer, logger });

  console.log(`\nSigning in as ${maskEmail(email)}`);
  const session = await auth.getSession();
  console.log(`✓ Signed in. ${session.sites.length} boiler(s) on the account:`);
  for (const site of session.sites) {
    console.log(`    ${site.identifiant_chaudiere}  ${site.nom ?? "(unnamed)"}`);
  }

  const siteId = process.env["PROBE_SITE_ID"] ?? session.sites[0]?.identifiant_chaudiere;
  if (!siteId) {
    console.error("No boiler on this account, and no PROBE_SITE_ID given.");
    process.exit(1);
  }

  console.log(`\nReading site ${siteId}`);
  const site = await client.getSite(siteId);
  const state = parseSiteState(site);

  console.log(`✓ ${state.model}`);
  console.log(`    outside      ${state.outsideTemperature ?? "no probe fitted"} °C`);
  console.log(`    standby      ${state.boilerStandby}`);
  console.log(`    holiday      ${state.onHoliday}`);
  console.log(`    last uplink  ${state.lastSeenAt?.toISOString() ?? "unknown"}`);
  console.log(`    alarms       ${state.alarms.length > 0 ? state.alarms.join(", ") : "none"}`);

  console.log(`\n${site.zones.length} zone(s):`);
  for (const zone of site.zones) {
    const z = parseZoneState(zone);
    console.log(
      `    ${z.identifier} (#${z.number}) ${z.name}` +
        `\n        measured ${z.ambientTemperature} °C, setpoint ${z.targetTemperature} °C` +
        `\n        selector ${describeZoneMode(z.selector)}, active mode ${describeZoneMode(z.mode)}` +
        `\n        confort ${z.comfortSetpoint} / réduit ${z.reducedSetpoint} / hors-gel ${z.frostSetpoint} °C` +
        `\n        override ${z.isOverridden}, boost ${z.isBoosting} (available: ${z.boostAvailable})`,
    );
  }

  const target = process.env["PROBE_WRITE"];
  if (!target) {
    console.log("\nRead-only probe finished. Set PROBE_WRITE=Z1 to verify the order endpoint.\n");
    return;
  }

  // ---------------------------------------------------------------------
  // Write verification
  // ---------------------------------------------------------------------

  const zone = site.zones.find((candidate) => candidate.identifiant === target);
  if (!zone) {
    console.error(`\nNo zone "${target}" on this boiler.`);
    process.exit(1);
  }

  const zoneState = parseZoneState(zone);

  /**
   * Write one field, confirm the boiler echoed it, then put it back.
   *
   * The confirmation reads `carac_zone` and diffs the whole thing: an order
   * carrying a key the API does not recognise is accepted with a 200 and then
   * quietly dropped, so the status code proves nothing on its own.
   */
  const verify = async (
    label: string,
    field: keyof CaracZone,
    original: number,
    next: number,
    order: (value: number) => ZoneOrder,
  ): Promise<boolean> => {
    const request = buildZoneOrderRequest(siteId, zoneState, order(next));
    console.log(`\n── ${label} ──`);
    console.log(`    ${field} is currently ${original}`);
    console.log(`    ${request.method} ${request.path}`);
    console.log(`    ${request.body}`);
    if (original === next) {
      console.log("    (writing the current value back — this changes nothing)");
    }

    const before: CaracZone = { ...caracOf(site, target) };
    await client.sendZoneOrder(siteId, zoneState, order(next));
    console.log(`✓ Accepted. Waiting ${ORDER_SETTLE_MS / 1000}s for the boiler to settle…`);
    await sleep(ORDER_SETTLE_MS);

    const afterCarac = caracOf(await client.getSite(siteId), target);
    if (!afterCarac) {
      console.error("Zone disappeared between reads.");
      process.exit(1);
    }

    const changes = diffCarac(before, afterCarac);
    console.log("carac_zone diff:");
    console.log(
      changes.length === 0 ? "    (nothing changed)" : changes.map((c) => `    ${c}`).join("\n"),
    );

    if (original === next) {
      console.log(
        changes.length === 0
          ? "✓ A no-op write was accepted and changed nothing, as expected.\n" +
              "  The endpoint and body are well-formed, but this does not prove the key\n" +
              "  does anything. Re-run with a real value to confirm the round trip."
          : "! A no-op write changed something — inspect the diff before trusting this key.",
      );
      return changes.length === 0;
    }

    const landed = afterCarac[field] === next;
    console.log(
      landed
        ? `✓ ${field} is now ${String(afterCarac[field])}. The write round-tripped.`
        : `! ${field} is ${String(afterCarac[field])}, expected ${next}. The order was accepted\n` +
            "  but did not take effect — the key is probably wrong.",
    );

    console.log(`Restoring ${field} to ${original}…`);
    await client.sendZoneOrder(siteId, zoneState, order(original));
    await sleep(ORDER_SETTLE_MS);
    const restored = caracOf(await client.getSite(siteId), target);
    console.log(
      restored?.[field] === original
        ? "✓ Restored."
        : `! Restore did not take: ${field} is ${String(restored?.[field])}, expected ${original}.\n` +
            "  Set it back from the Frisquet app.",
    );

    return landed;
  };

  console.log(`\nWrite probe on ${target}`);

  const currentSetpoint = zone.carac_zone.CONS_CONF;
  if (currentSetpoint === null || currentSetpoint === undefined) {
    console.error("\nThis zone reports no CONS_CONF, so there is nothing safe to write back.");
    process.exit(1);
  }
  const requestedSetpoint = process.env["PROBE_SETPOINT"];
  await verify(
    "Setpoint (CONS_CONF_Z*)",
    "CONS_CONF",
    currentSetpoint,
    requestedSetpoint ? toDecidegrees(Number(requestedSetpoint)) : currentSetpoint,
    (comfortSetpoint) => ({ comfortSetpoint }),
  );

  // The mode write is the other half of the plugin's write path — it is what
  // TargetHeatingCoolingState calls — and it fails silently if the key is
  // wrong, so it is worth confirming separately.
  const requestedSelector = process.env["PROBE_SELECTOR"];
  if (requestedSelector) {
    const currentSelector = zone.carac_zone.SELECTEUR;
    if (currentSelector === null || currentSelector === undefined) {
      console.error("\nThis zone reports no SELECTEUR.");
      process.exit(1);
    }
    await verify(
      "Mode (SELECTEUR_Z*)",
      "SELECTEUR",
      currentSelector,
      Number(requestedSelector),
      (selector) => ({ selector }),
    );
  } else {
    console.log(
      "\nSet PROBE_SELECTOR=5 to also verify the mode write (5 auto, 6 confort,\n" +
        "7 réduit, 8 hors-gel). It is restored afterwards.",
    );
  }

  console.log("");
};

await main().catch((error: unknown) => {
  console.error(
    `\n✗ ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
  );
  process.exit(1);
});
