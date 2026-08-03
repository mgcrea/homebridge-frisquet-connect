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
  const before = { ...zone.carac_zone };
  const original = before.CONS_CONF;
  if (original === null || original === undefined) {
    console.error("\nThis zone reports no CONS_CONF, so there is nothing safe to write back.");
    process.exit(1);
  }

  // Default to writing the value the zone already has. If the endpoint or the
  // body shape is wrong, nothing is lost; if it is right, carac_zone is
  // unchanged and the 200 is confirmed to mean something.
  const requested = process.env["PROBE_SETPOINT"];
  const nextDdeg = requested ? toDecidegrees(Number(requested)) : original;
  const order: ZoneOrder = { comfortSetpoint: nextDdeg };

  const request = buildZoneOrderRequest(siteId, zoneState, order);
  console.log(`\nWrite probe on ${target}`);
  console.log(`    CONS_CONF is currently ${original} (${original / 10} °C)`);
  console.log(`    ${request.method} ${request.path}`);
  console.log(`    ${request.body}`);
  if (!requested) {
    console.log("    (writing the current value back — this changes nothing)");
  }

  await client.sendZoneOrder(siteId, zoneState, order);
  console.log(`✓ Accepted. Waiting ${ORDER_SETTLE_MS / 1000}s for the boiler to settle…`);
  await sleep(ORDER_SETTLE_MS);

  const after = await client.getSite(siteId);
  const afterCarac = caracOf(after, target);
  if (!afterCarac) {
    console.error("Zone disappeared between reads.");
    process.exit(1);
  }

  const changes = diffCarac(before, afterCarac);
  console.log("\ncarac_zone diff after the write:");
  if (changes.length === 0) {
    console.log("    (nothing changed)");
  } else {
    for (const change of changes) {
      console.log(`    ${change}`);
    }
  }

  if (!requested) {
    console.log(
      changes.length === 0
        ? "\n✓ A no-op write was accepted and changed nothing, as expected.\n" +
            "  That confirms the endpoint and body are well-formed, but NOT that the\n" +
            "  key does anything. Re-run with PROBE_SETPOINT to prove the round trip.\n"
        : "\n! A no-op write changed something. Inspect the diff above before trusting\n" +
            "  the order keys in src/api/orders.ts.\n",
    );
    return;
  }

  const landed = afterCarac.CONS_CONF === nextDdeg;
  console.log(
    landed
      ? `\n✓ CONS_CONF is now ${String(afterCarac.CONS_CONF)}. The write round-tripped.`
      : `\n! CONS_CONF is ${String(afterCarac.CONS_CONF)}, expected ${nextDdeg}.\n` +
          "  The order was accepted but did not take effect — the key is probably wrong,\n" +
          "  or this boiler wants a dérogation (MODE_DERO) rather than a setpoint edit.",
  );

  console.log(`\nRestoring CONS_CONF to ${original}…`);
  await client.sendZoneOrder(siteId, zoneState, { comfortSetpoint: original });
  await sleep(ORDER_SETTLE_MS);

  const restored = caracOf(await client.getSite(siteId), target);
  console.log(
    restored?.CONS_CONF === original
      ? "✓ Restored.\n"
      : `! Restore did not take: CONS_CONF is ${String(restored?.CONS_CONF)}, expected ${original}.\n` +
          "  Set it back from the Frisquet app.\n",
  );
};

await main().catch((error: unknown) => {
  console.error(
    `\n✗ ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
  );
  process.exit(1);
});
