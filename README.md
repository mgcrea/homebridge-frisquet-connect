<!-- markdownlint-disable MD033 MD041 -->

# homebridge-frisquet-connect

<p align="center">
  <a href="https://www.npmjs.com/package/homebridge-frisquet-connect">
    <img src="https://img.shields.io/npm/v/homebridge-frisquet-connect.svg?style=for-the-badge" alt="npm version" />
  </a>
  <a href="https://www.npmjs.com/package/homebridge-frisquet-connect">
    <img src="https://img.shields.io/npm/dt/homebridge-frisquet-connect.svg?style=for-the-badge" alt="npm total downloads" />
  </a>
  <a href="https://www.npmjs.com/package/homebridge-frisquet-connect">
    <img src="https://img.shields.io/npm/dm/homebridge-frisquet-connect.svg?style=for-the-badge" alt="npm monthly downloads" />
  </a>
  <a href="https://github.com/mgcrea/homebridge-frisquet-connect/blob/master/LICENSE">
    <img src="https://img.shields.io/npm/l/homebridge-frisquet-connect.svg?style=for-the-badge" alt="license" />
  </a>
  <a href="https://github.com/mgcrea/homebridge-frisquet-connect/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/mgcrea/homebridge-frisquet-connect/ci.yml?branch=master&style=for-the-badge" alt="build status" />
  </a>
</p>

---

A [Homebridge](https://homebridge.io/) plugin for
[Frisquet Connect](https://connect.frisquet.com/) boilers. Every heating zone
becomes a HomeKit thermostat you can read and control, and the outdoor probe —
if your boiler has one — becomes a temperature sensor.

## Features

- **Each zone is a thermostat.** Read the room temperature and the applied
  setpoint, change the target temperature, and switch between the boiler's
  schedule, permanent heating, and frost protection.
- **Auto is a first-class mode.** A zone following its weekly schedule shows as
  _auto_ in the Home app rather than pretending to be on or off.
- **Instant reads.** State is refreshed on a poll loop, so opening the Home app
  never waits on the network.
- **Writes are merged.** A scene that changes mode and temperature together
  sends one command to the boiler, not several.
- **Alarms surface.** A real boiler fault shows up on the outdoor sensor and in
  the Homebridge log.

## Requirements

- Node.js 22, 24 or 26
- Homebridge 2.0 or newer
- A Frisquet Connect account — the same one the mobile app uses

## Installation

Search for **Frisquet Connect** in the Homebridge UI, or:

```sh
npm install -g homebridge-frisquet-connect
```

## Configuration

```json
{
  "platforms": [
    {
      "platform": "FrisquetConnect",
      "email": "you@example.com",
      "password": "your-password"
    }
  ]
}
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `email` | string | — | **Required.** The address you sign in to the Frisquet Connect app with. |
| `password` | string | — | **Required.** Your Frisquet Connect password. |
| `siteId` | string | first boiler | Only needed when the account has more than one boiler. The plugin logs the available IDs at startup when it finds several. |
| `pollInterval` | number | `180` | Seconds between reads. Minimum 60. |
| `exposeOutsideTemperature` | boolean | `true` | Expose the outdoor probe as a temperature sensor, when the boiler reports one. |
| `exposeBoost` | boolean | `false` | Add a boost switch for each zone that offers one. |
| `exposeHotWater` | boolean | `false` | Add one switch per hot water mode. |
| `hotWaterModes` | number[] | all | Hot water modes to show, by ID. The plugin logs the IDs at startup. Include Stop (`5`) to let turning off the active mode stop hot water. |
| `exposeHoliday` | boolean | `false` | Add a read-only occupancy sensor, triggered while holiday mode is active. |
| `debug` | boolean | `false` | Promote debug messages to the normal log. |

### Credentials

The password sits in `config.json` in plain text, as it does for every Homebridge
plugin. If you would rather keep it out of the file, set
`HOMEBRIDGE_FRISQUET_CONNECT_PASSWORD` in the environment and it takes
precedence.

The Frisquet API has no header authentication — the session token travels as a
URL query parameter. Every URL the plugin logs is redacted first, so no token or
password reaches your log files, including with `debug` on.

## How it maps to HomeKit

| Frisquet | HomeKit |
| --- | --- |
| `SELECTEUR` = auto (5) | Target state **Auto** — follow the weekly schedule |
| `SELECTEUR` = confort (6) / réduit (7) | Target state **Heat** |
| `SELECTEUR` = hors-gel (8) | Target state **Off** — frost protection, not truly off |
| `TAMB` | Current temperature |
| `CONS_CONF` / `CONS_RED` / `CONS_HG`, whichever is active | Target temperature |
| Setpoint leads the room by more than 1 °C | Current state **Heating** |
| `CHAUDIERE_EN_VEILLE` | Current state **Off** |
| `T_EXT` | Outdoor temperature sensor |
| `alarmes` | Status fault on the outdoor sensor |

Setting **Off** in the Home app puts the zone into frost protection rather than
shutting it down, because a boiler zone has no off position that is safe in
winter. That is what the selector's own off position does in the Frisquet app.

Changing the target temperature edits whichever setpoint is currently in effect:
comfort during a comfort period, reduced during a reduced one. The applied
setpoint (`CAMB`) is computed by the boiler and cannot be written directly.

## Verifying your account

`scripts/probe.ts` signs in and prints everything the plugin can see, without
touching Homebridge:

```sh
FRISQUET_EMAIL=you@example.com FRISQUET_PASSWORD='…' pnpm probe
```

It can also verify the write path. This first form writes a zone's current
setpoint back to itself, so it changes nothing even if the command is wrong:

```sh
FRISQUET_EMAIL=… FRISQUET_PASSWORD='…' PROBE_WRITE=Z1 pnpm probe
```

Adding `PROBE_SETPOINT=19.5` or `PROBE_SELECTOR=5` makes a real change, confirms
the boiler echoed it back, and restores the original value. Both diff the whole
of `carac_zone` rather than trusting the status code, because an unrecognised
command is accepted with a 200 and then quietly dropped.

## Development

```sh
pnpm install
pnpm test              # lint, typecheck, tests, format check
pnpm dev:homebridge    # run against ./.homebridge
```

The code is layered so that `src/api/` and `src/util/` never import
`homebridge`. HAP's numeric constants are re-declared in `src/util/mapping.ts`,
which is what lets the conversion logic, the schemas, the client and the write
path be tested exhaustively without a HAP bridge.

`src/platform.ts` and `src/accessories/` are deliberately not unit tested. They
are kept thin, and testing them would mean mocking `Service`/`Characteristic`
fluent chains — tests that assert the mock rather than the behaviour. Everything
they call is covered in pure form.

`docs/protocol.md` documents the wire protocol.

## Limitations

- **Changing a setpoint is permanent, not a temporary boost.** It edits the
  scheduled setpoint rather than creating a dérogation, so the change persists
  until you change it back.
- **Some write keys are inferred.** Setting a temperature and setting a mode are
  both verified against a real boiler; the reduced, frost-protection and boost
  keys follow the same confirmed pattern but have not been individually tested.
  They are all isolated in `src/api/orders.ts`, and `scripts/probe.ts` will tell
  you in one run if any of them is wrong.
- **The boiler is slow.** It uplinks its state every few minutes, so a change
  made at the physical panel can take a poll interval to appear. Changes made
  from HomeKit are confirmed within seconds.
- **One boiler at a time.** An account with several is supported via `siteId`,
  but only the selected boiler is exposed.
- **Holiday mode is read-only.** The order that switches it on is not known.
- **Not exposed:** the weekly schedule and energy consumption.
- **No Eve history.** The `fakegato-history` integration was removed in 0.12
  along with the `historyInterval` and `historyDisabled` settings.

## License

MIT — see [LICENSE](./LICENSE).
