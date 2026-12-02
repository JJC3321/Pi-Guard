# PiGuard

An AI network privacy watchdog for a stock Raspberry Pi 3. PiGuard watches the DNS queries flowing through
[Pi-hole](https://pi-hole.net/), asks Meta's `muse-ember-1.0` model whether each new domain is a tracker or
telemetry endpoint, and automatically blocks the ones it flags. The Pi's activity LED blinks on every block, and a
live dashboard shows the traffic feed, verdicts and spend.

Built for the Meta Muse Ember Hackathon.

## How it works

1. **Poll Pi-hole.** Every few seconds PiGuard reads recent queries from the Pi-hole v6 API, skipping ones it has
   already seen and local names (`.lan`, `.local`, `.arpa`, raw IPs, ...).
2. **Judge new domains with Ember.** For each first-seen domain it asks a single-token multiple-choice question:
   allow (`A`) or block (`B`). Blocked domains also get a risk score (low / medium / high).
3. **Block.** Domains judged `B` are added to Pi-hole's exact deny list (`POST /api/domains/deny/exact`) and the LED
   blinks twice.
4. **Cache and log.** Verdicts are stored in SQLite, so repeat queries cost nothing. Every hit is still logged to the
   live feed.

Ember always reasons and rejects `logprobs`, so the decision engine detects that once and falls back to
self-consistency voting (5 samples, majority wins). A live run cost about $0.0001 per domain.

### Budget safety

The hackathon budget is $10 in credits, and going over means disqualification. Every model call goes through
`EmberClient`, which reserves the estimated cost against `PIGUARD_BUDGET_CAP` (default `$9.00`) before sending the
request and records the actual cost afterwards. Spend is persisted to a `ledger` table, so the cap holds across
restarts. During quiet hours (`PIGUARD_QUIET_HOURS`, default `0-6`) traffic is logged but not sent to the model.

## Stack

TypeScript on Node.js >= 22.13 with **zero runtime dependencies**:

- `node:http` for the dashboard server
- `node:sqlite` for storage
- built-in `fetch` for the Ember and Pi-hole APIs
- `node:test` for tests

The only dev dependencies are `typescript` and `@types/node`. Node 24+ has no 32-bit ARM builds, so the Pi runs the
Node 22 LTS line.

```
src/
  cli.ts          CLI entry point (serve | watch | probe | status)
  watchdog.ts     poll -> judge -> block loop
  ember/          EmberClient (budgeted API client) and DecisionEngine
  budget.ts       pricing and the spend ledger
  pihole.ts       Pi-hole v6 API client
  store.ts        SQLite storage (events, verdicts, ledger, state)
  led.ts          activity LED via sysfs (no-op off the Pi)
  web.ts          dashboard server and /api/status
public/index.html dashboard UI
scripts/install.sh  Pi installer
systemd/          systemd unit template
test/             node:test suite with offline fakes
```

## Quick start (dev machine)

```sh
npm ci
cp .env.example .env   # then fill in MODEL_API_KEY, PIHOLE_URL, PIHOLE_PASSWORD (see Configuration)
npm test               # offline, never spends credits
npm run dev            # build + serve the dashboard on http://localhost:8000
```

When running off the Pi, `PIHOLE_URL` must point at the Pi's LAN address (e.g. `http://192.168.0.x:8081`).
`127.0.0.1` only works when PiGuard runs on the Pi itself.

## Configuration

Settings come from environment variables or a `.env` file in the working directory. On the Pi they live in
`/etc/piguard.env`.

| Variable                | Default                  | Description                                    |
| ----------------------- | ------------------------ | ---------------------------------------------- |
| `MODEL_API_KEY`         | _(required)_             | Meta Model API key                             |
| `MODEL_API_BASE`        | `https://api.meta.ai/v1` | API base URL                                   |
| `MODEL_NAME`            | `muse-ember-1.0`         | Model name                                     |
| `PIGUARD_BUDGET_CAP`    | `9.00`                   | Hard spend cap in USD                          |
| `PIHOLE_URL`            | `http://127.0.0.1:8081`  | Pi-hole web/API address                        |
| `PIHOLE_PASSWORD`       | _(empty)_                | Pi-hole web password                           |
| `PIGUARD_QUIET_HOURS`   | `0-6`                    | Hours to skip model calls (`none` to disable)  |
| `PIGUARD_DB`            | `data/piguard.db`        | SQLite database path                           |
| `PORT`                  | `8000`                   | Dashboard port                                 |
| `PIGUARD_TICK_INTERVAL` | `5`                      | Dashboard poll interval in seconds             |

Never commit `.env`; it is already in `.gitignore`.

## CLI

Build once with `npm run build`, then:

```sh
npm run piguard -- serve          # dashboard + background watchdog
npm run piguard -- watch          # watchdog loop only (--interval SECONDS, default 30)
npm run piguard -- --once         # a single tick, then exit
npm run piguard -- status         # print stored summary
npm run piguard -- probe          # one tiny real Ember call (~$0.0001), writes out/probe.json
```

## Deploy to the Raspberry Pi

From a shell on the Pi (e.g. Raspberry Pi Connect) with Pi-hole v6 installed:

```sh
git clone https://github.com/JJC3321/Pi-Guard.git
cd Pi-Guard
./scripts/install.sh
sudoedit /etc/piguard.env    # add MODEL_API_KEY and PIHOLE_PASSWORD
sudo systemctl start piguard
journalctl -u piguard -f
```

The installer installs Node 22 LTS into `/opt/node` if needed (checksum-verified from nodejs.org), builds the
project, prunes dev dependencies, writes `/etc/piguard.env` (mode 600) and enables the `piguard.service` systemd
unit. The unit hands control of the activity LED (`ACT`, `act` or `led0`, depending on the kernel) to PiGuard.

The dashboard is then available at `http://<pi-address>:8000`.

## Testing

```sh
npm test         # build + run node:test
npm run check    # typecheck only
```

Tests use the offline `FakeEmber` and `FakePiHole` in `test/fakes.ts` and never spend credits.
