# The Frisquet Connect API

Notes on the private API behind the Frisquet Connect mobile app, reconstructed
from a Charles capture of the iOS app plus the write keys documented by other
community clients. Nothing here is official and none of it is guaranteed stable.

Base URL: `https://fcutappli.frisquet.com/api/v1`

## Authentication

One form POST. There is no OAuth, no refresh token, and no advertised lifetime
for the token that comes back.

```http
POST /authentifications?app_id=fsmFOoGzGEz0q6MPLtvA_z
Content-Type: application/x-www-form-urlencoded

locale=fr&email=<email>&password=<password>&type_client=IOS
```

```jsonc
{
  "token": "<32 hex characters>",
  "maintenance_en_cours": false,
  "utilisateur": {
    "email": "…",
    "sites": [{ "identifiant_chaudiere": "<14 digits>", "nom": "…", "alarmes": [] }]
  }
}
```

**The token is a query parameter on every subsequent request** — there is no
header form. That is why `src/api/auth.ts` exports `redact()` and why the client
builds URLs in exactly one place: a token that reaches a log file is a token
that has leaked.

Since expiry is never announced, the plugin discovers it: a 401 drops the
cached session, signs in again, and retries once. A second 401 is a real
credential failure and is surfaced rather than retried.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/authentifications?app_id=` | Sign in; returns the token and the account's boilers |
| `GET` | `/utilisateurs/:email?token=` | Profile. Redundant — the login response already carries `sites` |
| `GET` | `/sites/:siteId?token=` | Full boiler state. The only read that matters |
| `GET` | `/sites/:siteId/conso?token=&types[]=CHF&types[]=SAN` | Monthly kWh for heating and hot water |
| `POST` | `/ordres/:siteId?token=` | Apply changes |
| `PUT` | `/authentification/fcm?token=` | Push notification registration. Irrelevant here |

The plugin implements `/authentifications`, `/sites/:siteId` and `/ordres/:siteId`.
The other three are documented here and deliberately not coded — a client method
nobody calls is just a maintenance liability.

## Reading state

`GET /sites/:siteId` returns roughly twenty top-level keys. The ones that matter:

```jsonc
{
  "identifiant_chaudiere": "…",
  "produit": { "gamme": "Condensation", "chaudiere": "Hydromotrix", "puissance": "25 kW" },
  "carac_site": {
    "DATE_HEURE_CHAUDIERE": "1766407889",   // epoch seconds, as a string
    "CHAUDIERE_EN_VEILLE": false,           // boiler in standby
    "AUTO_MANU": true
  },
  "date_derniere_remontee": "1766407098",   // last uplink; lags the boiler clock
  "environnement": { "T_EXT": 105, "T_EXT_GE": null },
  "vacances": { "MODE_VACANCES": false },
  "zones": [ /* see below */ ],
  "alarmes": [],
  "alarmes_pro": [{ "nom": "ABAISSEMENT TEMPERATURE PLANCHER CHAUFFANT" }]
}
```

### Temperatures are decidegrees

Every temperature is tenths of a degree: `TAMB: 189` is 18.9 °C, `T_EXT: 105` is
10.5 °C, `CONS_HG: 120` is 12.0 °C.

`0` is a real reading. Treating it as absence hides the outdoor probe on a frosty
morning — a bug the plugin shipped with for several versions, in two places.

### Zones

```jsonc
{
  "identifiant": "Z1",     // identity key; accessory UUIDs derive from this
  "numero": 1,             // order-key suffix: CONS_CONF_Z1
  "nom": "Salon",
  "boost_disponible": false,
  "carac_zone": {
    "MODE": 6,             // mode in effect — DERIVED, read-only
    "SELECTEUR": 5,        // mode the user chose — this is what writes target
    "TAMB": 189,           // measured room temperature
    "CAMB": 190,           // applied setpoint — DERIVED, read-only
    "DERO": false,         // a temporary override is active
    "CONS_CONF": 190,      // comfort setpoint
    "CONS_RED": 190,       // reduced setpoint
    "CONS_HG": 120,        // frost-protection setpoint
    "ACTIVITE_BOOST": false
  },
  "programmation": [{ "jour": 0, "plages": [ /* 48 slots of 0 or 1 */ ] }]
}
```

### `MODE` versus `SELECTEUR` — the one thing to get right

They share an enum:

| Value | Meaning |
| --- | --- |
| 5 | auto — follow the weekly schedule |
| 6 | confort |
| 7 | réduit |
| 8 | hors-gel (frost protection) |

`SELECTEUR` is what the user picked. `MODE` is what the boiler is doing right
now: when the selector is auto, the boiler computes `MODE` from `programmation`
(seven days of forty-eight half-hour slots, each 0 for réduit or 1 for confort).

The reference capture shows `SELECTEUR: 5` alongside `MODE: 6` — a zone set to
auto, currently in a comfort period. Reading `MODE` as the HomeKit target state
therefore displays "heat" for a zone the user set to auto, and writing to `MODE`
achieves nothing: the boiler recomputes it on the next uplink.

`CAMB` is derived the same way — it mirrors whichever `CONS_*` the active `MODE`
selects. To change the applied setpoint you write the underlying `CONS_*`, never
`CAMB`.

### Freshness

`date_derniere_remontee` was thirteen minutes behind `DATE_HEURE_CHAUDIERE` in
the capture. The boiler uplinks every few minutes, so a poll interval below that
returns byte-identical data and only risks a 429. The plugin defaults to 180 s
with a 60 s floor.

### `alarmes` versus `alarmes_pro`

`alarmes` is user-facing faults. `alarmes_pro` carries standing installer notes —
the capture has a permanent "ABAISSEMENT TEMPERATURE PLANCHER CHAUFFANT" — so
folding it into a HomeKit fault state would pin the sensor to "faulty" forever.
Only `alarmes` drives `StatusFault`.

## Writing state

```http
POST /ordres/:siteId?token=<token>
Content-Type: application/json

[{"cle": "CONS_CONF_Z1", "valeur": "195"}]
```

An array of key/value pairs. **`valeur` is a string**, including for numbers and
booleans. Several pairs can travel in one request, which is what the plugin's
write coalescer exists to exploit.

| Key | Value |
| --- | --- |
| `CONS_CONF_Z{n}` | comfort setpoint, decidegrees |
| `CONS_RED_Z{n}` | reduced setpoint, decidegrees |
| `CONS_HG_Z{n}` | frost-protection setpoint, decidegrees |
| `SELECTEUR_Z{n}` | permanent mode change (5/6/7/8) |
| `MODE_DERO` | mode change until the next scheduled change |
| `ACTIVITE_BOOST_Z{n}` | `"1"` or `"0"` |
| `MODE_ECS` | hot-water mode |

`{n}` is the zone's `numero`, not its `identifiant`.

### What has actually been verified

No write appears in the capture this documentation is based on — that session
was read-only — so the table above was reconstructed from an independent client
and then checked against a real boiler (Hydromotrix Condensation, two zones)
with `scripts/probe.ts`:

| Key | Result |
| --- | --- |
| `CONS_CONF_Z1` | `190 → 195 → 190`, echoed back on the next read ✓ |
| `SELECTEUR_Z1` | `8 → 5 → 8`, echoed back on the next read ✓ |

That confirms the endpoint, the `[{cle, valeur}]` body, string-valued fields,
and the `numero` suffix — for both a setpoint and an enum. `CONS_RED_Z{n}`,
`CONS_HG_Z{n}` and `ACTIVITE_BOOST_Z{n}` follow the same pattern from the same
source but have not been individually exercised.

A wrong `cle` is accepted with a 200 and then silently dropped, which is why the
probe diffs the whole `carac_zone` rather than trusting the status code. If a
write ever appears to do nothing, `src/api/orders.ts` is the only file involved.

Worth knowing: after `SELECTEUR` changed, only `SELECTEUR` moved in the diff.
`MODE` and `CAMB` are recomputed on the boiler's own uplink cycle rather than
immediately, so a mode change takes a few minutes to be reflected in the derived
fields even though the write itself lands instantly.

### Setpoint versus dérogation

Writing `CONS_CONF_Z{n}` changes the *scheduled* comfort setpoint permanently,
whereas a HomeKit user nudging the dial usually means "warmer until I say
otherwise" — closer to a dérogation (`MODE_DERO`, reflected back as
`DERO: true`). The plugin currently does the former. Which one the official app
sends has not been captured, and is the open question here.

## Rate limiting

The backend throttles, and community reports mention 429s. The plugin serialises
every request through a pacer with a 500 ms floor, and treats 429 as transient
rather than as a hard failure.

## Regenerating fixtures

`test/fixtures/*.json` are scrubbed captures. To refresh them:

```sh
python3 scripts/build-fixtures.py path/to/capture.chlsj
```

The scrubber rewrites the token, email, name, address, phone and every boiler
identifier, and refuses to write a file that still matches its own token or email
patterns. Temperatures, modes, selectors, schedules and enum tables are preserved
verbatim — they are what the schema tests assert against.

Raw captures are gitignored (`.idea/`, `*.chlsj`, `*.chls`) and must stay that
way: they contain the account password, a live session token, the boiler id and
the postal address.
