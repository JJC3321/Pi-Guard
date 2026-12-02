# AGENTS.md: PiGuard

## Project
PiGuard is an AI network privacy watchdog for a stock Raspberry Pi 3, built for the Meta Muse Ember Hackathon
(submissions due Dec 2, 2026, 9 PM ET).
- **Model:** all AI runs on `muse-ember-1.0` via the Meta Model API (`https://api.meta.ai/v1`).
- **Budget:** $10 in credits is the whole budget, and going over means disqualification. Code enforces
  `PIGUARD_BUDGET_CAP` (default $9.00). Every charge is persisted to the `ledger` table, so the cap holds across
  restarts and includes `piguard probe`.

## Stack
TypeScript on Node.js >= 22.13, with zero runtime dependencies: `node:http` for the server, `node:sqlite` for
storage, built-in `fetch` for HTTP, and `node:test` for tests. The only dev dependencies are `typescript` (7.x,
which ships native `linux-arm`/`linux-arm64` binaries) and `@types/node@22`.
- Source is in `src/`, tests in `test/`, and the dashboard HTML in `public/index.html`. `tsc` compiles to `dist/`.
- Node 24+ has no 32-bit ARM builds, so the Pi runs the Node 22 LTS line. Stick to Node 22 APIs.

## Commands (Windows dev box)
- **Setup:** `npm ci`. When adding or upgrading a dependency, pass `--before=<date at least 7 days ago>` and
  `--save-exact`.
- **Tests:** `npm test` builds, then runs `node:test`. Tests always use the offline FakeEmber/FakePiHole in `test/fakes.ts` and
  never spend credits.
- **Typecheck:** `npm run check`
- **Live dashboard:** `npm run dev` (build + serve using `.env`). `npm start` serves without rebuilding.
- **Other CLI commands:** `npm run build` once, then `npm run piguard -- <args>`, e.g. `-- status` or `-- --once`.
- **Real Ember probe:** `npm run piguard -- probe`. Needs `MODEL_API_KEY` in the env or `.env`. Writes
  `out/probe.json`.
- **Live mode off the Pi:** `PIHOLE_URL` must be the Pi's LAN address (e.g. `http://192.168.0.x:8081`).
  `127.0.0.1` only works when PiGuard runs on the Pi itself.

## Pi deploy
- **Access:** Raspberry Pi Connect remote shell.
- **Install:** `./scripts/install.sh`. It installs Node 22 LTS into `/opt/node` if needed (checksum-verified from
  nodejs.org), runs `npm ci && npm run build && npm prune --omit=dev`, writes `/etc/piguard.env` (mode 600, user
  adds the keys) and installs the systemd unit `piguard.service`.
- **Logs:** `journalctl -u piguard -f`
- **LEDs:** the unit's `ExecStartPre=+` sets the LED trigger to `none` and makes `brightness` writable. It tries
  `ACT`, `act` and `led0`, since the name depends on the kernel.

## Conventions
- Keep dependencies Pi-friendly: no runtime npm dependencies, and no native addons (`better-sqlite3` etc.).
- Every Ember call goes through `EmberClient` (`src/ember/client.ts`), which reserves budget before the request
  and records the ledger trace after it. Never call the API directly.
- Decisions use the logprob primitives in `src/ember/decide.ts` (choice / noul / score). Keep option codes
  single-token.
- Pi-hole v6 API: auth with `POST /api/auth` and send the session as `X-FTL-SID`. Block with
  `POST /api/domains/deny/exact`.
- Files with shell scripts / systemd units must stay LF (`.gitattributes`).

## Ember API facts (from dev.meta.ai docs, Nov 2026)
- **Pricing:** $0.10/M input, $0.004/M cached input, $0.50/M output. Requests with more than 200K input tokens
  are billed in full at $0.30 / $0.012 / $1.50.
- **Chat Completions parameters:** `logprobs`, `top_logprobs` (0–20), `reasoning_effort` (`minimal`..`max`,
  default `max`), `max_completion_tokens` (which includes reasoning tokens), `prompt_cache_key`, and
  `response_format` json_schema (constrained decoding).
- **Web search:** Responses API only, with `tools=[{"type": "web_search"}]`. Citations arrive as `url_citation`
  annotations.
- **Logprobs are unavailable:** Ember always reasons (`reasoning_effort: "none"` returns 400), and reasoning models reject
  `logprobs` with a 400 (`param: "logprobs"`). `DecisionEngine` catches `LogprobsUnsupported` once and switches to
  self-consistency voting (k=5). A live run (Nov 29) cost about $0.0001 per domain.
- **Probe results:** _record `out/probe.json` findings here after the first real run._
