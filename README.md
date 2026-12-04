# AgentProbe

**An on-device reliability console for mobile AI agents.**

A React Native app that runs a real tool-calling AI agent on your phone — and then deliberately attacks it. It traces every step, injects faults, replays a golden eval suite, detects flaky runs, and blocks regressions in CI.

It is a chat app and a test harness for chat apps at the same time.

<p align="center">
  <img src="docs/demo.gif" width="320" alt="AgentProbe demo: an agent run with a live trace, a span opened to its raw request and response, the Brownout chaos profile switched on, the same agent recovering from injected faults with retries, the golden eval suite running under chaos, and the reliability dashboard.">
</p>
<p align="center"><sub>Run → inspect a span → turn on chaos → watch it retry and recover → eval suite under fire → dashboard. Recorded from the web build; the suite step is sped up.</sub></p>

<p>
  <img alt="tests" src="https://img.shields.io/badge/tests-267%20passing-2ea44f">
  <img alt="coverage" src="https://img.shields.io/badge/core%20coverage-91%25-2ea44f">
  <img alt="resilience" src="https://img.shields.io/badge/resilience%20under%20chaos-77--100%25-blue">
  <img alt="platforms" src="https://img.shields.io/badge/platform-Android%20%7C%20iOS-lightgrey">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-blue">
</p>

---

## Try it in 60 seconds

**No API key. No network. Nothing to configure.** The app ships a scripted model that runs on the device, so the full agent loop — tool calls, retries, traces — works offline out of the box.

```bash
git clone https://github.com/dharmendra3840/AgentProbe.git
cd AgentProbe
npm install
npm start          # then press 'a' for Android, 'i' for iOS
```

Then, in the app:

1. **Agent tab** → tap the example **Weather + note** (*"What's the weather in Delhi, save it as a note…"*) → **Run**. The answer streams in and the timeline builds live as it happens.
2. Tap any row in the timeline to see what the model said, the raw request and response, token counts, and cost.
3. **Chaos tab** → pick **Brownout** (40% HTTP 500s, 20% stream truncation) → run the same prompt again. The trace now marks each injected fault with a red dot, shows the retries that absorbed it, and — on a bad roll — a fallback to a cheaper model. The answer is still correct.
4. **Evals tab** → **Run suite**. The golden suite's 20 cases × 3 repetitions, with any flaky case called out in amber. Duplicate it, or create a suite of your own, to add and edit cases in the app.
5. **Dashboard tab** → pass-rate and resilience trends, latency percentiles, a ranked chart of error classes, and the crash log.

> Prefer not to build it? Download the latest APK from [**Releases**](https://github.com/dharmendra3840/AgentProbe/releases/latest) and open it on any Android phone. Each release is built by CI from a version tag (`.github/workflows/release.yml`), with a SHA-256 checksum beside it.

To drive a **live** model instead of the scripted one, see [Using a real model](#using-a-real-model) below.

---

## Why this exists

Mobile AI agents fail in ways ordinary tests never catch.

| The failure | What it looks like |
|---|---|
| **Non-determinism** | The same prompt takes a different route next run. A bug that appears 1 time in 5 looks like "it works" when you test it by hand. |
| **The network is hostile** | Phones move through tunnels, lifts and 3G. A 40-second streaming call is not a safe assumption — and the faults that reach users are *intermittent*, not total. |
| **Tool contracts drift** | The model sends `{"city": "Delhi"}` when the schema says `location`. Your code reads `undefined` and either crashes or reports the weather for nowhere, confidently. |
| **Wrong answers leave no artifact** | A user says "it gave me the wrong answer." No trace, no span timings, no record of what each tool returned. You cannot reproduce it, so you guess. |
| **Cost and latency regress silently** | A prompt edit adds a round trip or doubles token spend. Nothing fails. Nobody notices until the invoice. |

Web teams have tracing and eval tooling for this. On mobile you mostly have a console log and hope.

**Why "just write tests" isn't enough:** a normal test asserts on output text, which is a weak signal for an agent. It can reach the right answer by the wrong route — three retries, a duplicate write, a tool it shouldn't have touched — and *that route* is what breaks next week. So AgentProbe's assertions read the **trace**, not the prose: which tools ran, in what order, how many turns, at what cost. And every case runs N times, because one run of a non-deterministic system is an anecdote.

---

## What makes it different

**1. The agent runs on the device — and so does the harness.**
Most agent-eval tooling is server-side Python. Here the agent loop, the reliability layer, and the eval harness all run on the phone, and the *same modules* run headlessly in CI. Not a reimplementation — the same code with different adapters.

**2. Chaos engineering applied to an agent's tool layer.**
Eight injectors that can drop the network, return 500s and 429s, cut an SSE stream mid-message, corrupt the arguments the model produced, stall a tool, or return a null payload. Each fired injector is **stamped onto the span it hit**, which turns "the agent recovered" from a claim into a fact you can point at.

**3. Flakiness is a first-class verdict.**
Every case reports `PASS`, `FAIL`, or **`FLAKY`**. And a case that was green and is now flaky counts as a **regression** — because a 2-of-3 pass rate is a bug that ships two thirds of the time.

**4. Suites you can edit on the phone.**
The golden suite is built in and read-only; duplicate it, or start a new suite, and add cases in the app with any of the 14 assertion types. A suite is plain JSON: **Copy JSON** in the app produces a file that `npm run eval:ci -- --suite <file>` gates in CI, with its own baseline.

**5. Assertions about behaviour, not wording.**
14 assertion types, most of them structural: `toolCallOrder([getWeather, saveNote])`, `maxIterations(3)`, `maxCostUsd(0.02)`, `errorTaxonomyIs(network)`. You can assert an agent *didn't* call a tool — which is how you test that it asks instead of guessing.

**6. A CI gate that actually gates.**
`npm run eval:ci` runs 60 agent turns in under a second at **zero API cost** and exits non-zero if a previously passing case degrades.

---

## Measured results

Every number below came from running the code, not from an estimate. Resilience is reported as a mean and a range over 80 suite runs, because the fault injectors are random: one run of `brownout` can print anything from 93% to 100%, and quoting a single run would be quoting the dice.

| Metric | Result |
|---|---|
| Golden suite pass rate, no chaos | **100%** (20/20) |
| Resilience — `flaky-network` (30% 500s, 40% slow-3G) | **100%** (every run) |
| Resilience — `brownout` (40% 500s, 20% 429s, 20% truncation) | **98%** mean · 93–100% |
| Resilience — `hostile-tools` (bad args, null results, stalls) | **80%** mean · 73–87% |
| Resilience — `everything` (30% of all 7 injectors) | **77%** mean · 65–85% |
| Unit tests | **267 passing** |
| Coverage — `src/core/reliability/**` | 91.2% stmts · 90.0% branches |
| Coverage — `src/core/evals/**` | 95.8% stmts · 83.4% branches |
| Android production bundle | 1,553 modules |

The 80-run figures use a shortened tool timeout and leave out the latency-only `slow-3g` injector, so that 80 suites take a minute instead of four hours. Spot checks with the real 10-second timeout fall inside the same ranges.

**The 77% is the honest number and the most informative one.** The `everything` profile corrupts tool *semantics* — malformed arguments, null payloads, stalled calls — and no retry policy recovers from a tool that returns the wrong answer. Network faults are almost fully recoverable; corrupted tool contracts are not — which is why `hostile-tools` alone lands at the same 80% while the two network-only profiles sit at 98–100%. Making that number 100% would have meant weakening the injectors until it looked good.

---

## The reliability gate

```bash
npm run eval:baseline   # record current behaviour as the baseline
npm run eval:ci         # exits non-zero on any REGRESSED case
```

Runs 20 cases × 3 repetitions against an in-process scripted model: no API spend, no non-determinism, ~0.3s. That combination is what makes it a *gate* rather than a report — a suite that costs money gets run rarely, and a suite whose failures might be the model's mood gets ignored.

```bash
npm run eval:ci -- --chaos brownout                # resilience under fault injection
npm run eval:ci -- --chaos custom:http-500=0.3,slow-3g=10%   # your own mix (also editable in the Chaos tab)
npm run eval:ci -- --suite evals/my-suite.json     # a suite built in the app (Copy JSON)
MOCK_DETERMINISTIC=0 npm run eval:ci -- --reps 5   # go looking for flakes on purpose
```

To measure a real model instead, start the proxy (see below) and add `--live http://localhost:8787` with `PROXY_TOKEN` set. Live runs keep real retry waits, grade `llmJudge` through the proxy, and have their own baseline, `evals/baseline.live.json`: a real model compared with the scripted one would only ever report noise. Expect some golden cases to fail on a real model; the baseline records which, so the gate catches the next change.

That last command is the interesting one:

```
🔴 REGRESSED EC-09  1/5
pass 95.0% · flake 5.0% · p95 6ms · $0.3995
FAILED: 1 regression(s) vs. baseline — EC-09
```

`EC-09` passed 1 time in 5. Run it once and there's a good chance you ship it believing it works.

---

## Using a real model

The API key **never touches the device**. A React Native bundle is readable on any rooted phone, so anything inlined at build time is published. Instead, a small proxy holds the key server-side:

```bash
export ANTHROPIC_API_KEY=sk-ant-...   # your key, on your machine only
export PROXY_TOKEN=pick-a-long-random-string   # who may use the proxy
npm run proxy                          # http://localhost:8787
```

Then open **Settings** (the gear on the Agent tab), switch the model to **Live · via proxy**, enter the proxy address and the same `PROXY_TOKEN`, and tap **Test** — it checks that the proxy is reachable and holds a key before you spend a run finding out. On a physical device use your machine's LAN address, not `localhost`.

There is no field for the key in the app, on purpose. The address is plain `http://` because it is a proxy on your own machine; the build allows cleartext for that reason (see [`plugins/with-cleartext-traffic.js`](plugins/with-cleartext-traffic.js)). Anything deployed beyond your own network should be HTTPS.

The app offers the current models — Opus 5.5, Sonnet 5.5 and Haiku 5.5 — and falls back down that list during an outage. Older model ids still price and label correctly in stored or imported traces. Not every model takes the same request (Haiku 4.5 has no adaptive thinking or effort setting), so the transport builds the body per model.

The proxy is also where the key's limits are enforced, because a client cannot be trusted with them: a **shared token** (without one, anyone on your network can spend the key — the proxy warns at startup), a **model allowlist**, an **output-token cap**, a body-size limit, and a request **rebuilt from an allowlist of fields** rather than forwarded — so a modified client cannot add server tools that bill per use, or ask for a 128K completion on a model nobody approved.

The proxy also serves `POST /v1/judge` for `llmJudge` assertions (FR-4.3). The app sends only a rubric and the run's transcript; the proxy builds the request itself (fixed prompt, Claude Haiku 5.5, structured outputs returning `{ pass, score, reason }`), so the route can grade and do nothing else. Judge spend is reported beside the agent's cost, never inside it.

### Through an Anthropic-compatible gateway

The proxy can call a gateway that speaks the Messages API instead of api.anthropic.com, and run every request on a model of your choice:

```bash
export ANTHROPIC_BASE_URL=https://gateway.example/api   # the gateway's Anthropic-compatible base URL
export ANTHROPIC_AUTH_TOKEN=...                          # sent as Authorization: Bearer
export PROXY_MODEL=some-model-id                         # optional: replaces the model the app asked for
export PROXY_MODEL_PRICE=0.14,0.28                       # optional: its USD per million input,output tokens
export PROXY_JUDGE_MODEL=another-model-id                # optional: grade llmJudge with a different model
export PROXY_TOKEN=pick-a-long-random-string
npm run proxy
```

The app still asks for a Claude model, so the allowlist and every other limit apply unchanged; only the upstream model is swapped. The proxy tells the app what it really runs (in `/health`, to token holders only), and the app refreshes that before every live run, so nothing it reports describes a model that did not run:

- **Label.** The Agent screen and Settings name the swapped-in model, and Settings says the Claude choice does not apply.
- **Cost.** With `PROXY_MODEL_PRICE`, costs are real. Without it they read **unpriced**, never $0: a partial sum is not a cost.
- **Budget cap.** An unpriced model is charged against the cap at Claude Opus 5 rates, the dearest known. The cap trips early instead of never; set a price to make it exact.
- **Fallback ladder.** Off. Every rung would be the same model, so "falling back" would retry an outage on the model that is down and record a switch that never happened. Retries still run.
- **Request shape.** `thinking`, `output_config` and `strict` on tools are dropped, since another model may reject them. The app's Zod check on every tool input still applies. The judge asks for its JSON verdict in the prompt and validates it against the same schema.
- **Judge.** Without `PROXY_JUDGE_MODEL` the model grades its own answers, and the proxy says so at startup.

A gateway sees every prompt and answer: send it test data only. Per-minute rate limits are common on gateways; the app waits out a `retry-after` of up to 60s and stops at once if asked to wait longer.

---

## How it works

```
┌──────────────────────── React Native (Expo) ────────────────────────┐
│  UI          Agent │ Traces │ Evals │ Chaos │ Dashboard            │
│  ───────────────────────────────────────────────────────────────────│
│  State       Zustand stores  ·  SQLite persistence                 │
│  ───────────────────────────────────────────────────────────────────│
│  Agent core  agentLoop() → streamClient() → toolRegistry()         │
│              ↑ emits spans to the Tracer on every state change     │
│  ───────────────────────────────────────────────────────────────────│
│  Reliability retry · circuitBreaker · timeout · fallback           │
│              idempotency · offlineQueue · budgetGuard              │
│  ───────────────────────────────────────────────────────────────────│
│  Chaos       transport interceptor (fault injection)               │
│  ───────────────────────────────────────────────────────────────────│
│  Evals       suiteRunner · assertions · flakeDetector · baselineDiff│
└──────────────────────────────┬──────────────────────────────────────┘
                               │ SSE
                ┌──────────────▼──────────────┐
                │  Proxy (Hono, ~150 LOC)     │
                │  holds ANTHROPIC_API_KEY    │
                │  → Anthropic Messages API   │
                └─────────────────────────────┘
```

### The one constraint everything hangs off

**Everything under [`src/core/`](src/core/) is free of React Native imports.**

That single rule is why the agent loop, the reliability layer, and the eval harness all run headlessly in CI against *the same code paths the phone executes* — no stubbed transport, no mocked loop, no parallel implementation to drift. The only platform seam is [`src/runtime/`](src/runtime/), which supplies SQLite, a live weather API, and streaming `fetch`.

That last one matters more than it looks: React Native's global `fetch` **buffers** the whole response. Point the transport at it and a streaming API silently becomes a blocking one — no live timeline, and an idle watchdog that never sees a chunk. So the app injects an [`expo/fetch`-based streamer](src/runtime/streamer.ts) instead.

### The four tools, and why these four

| Tool | Kind | Why it's in the set |
|---|---|---|
| `getWeather` | Network | Can be slow, can 500, can go offline |
| `searchNotes` | Local read | Fast, fails only on a corrupt DB |
| `saveNote` | Local **write** | Side-effecting — the one place a retry can do real damage, which is what forces idempotency |
| `calculate` | Pure | Deterministic; any failure here is our bug |

Four chat toys would prove nothing. Network / read / write / pure covers every failure class, which is what makes each reliability mechanism observable in a three-minute demo.

---

## Repository map

| Path | What's there |
|---|---|
| [`src/core/`](src/core/) | The RN-free core: agent loop, reliability, chaos, evals, tracer |
| [`src/core/reliability/`](src/core/reliability/) | Retry, circuit breaker, timeouts, budget, idempotency |
| [`src/core/evals/`](src/core/evals/) | Suite runner, 14 assertion types, baseline diff, golden suite |
| [`src/core/chaos/`](src/core/chaos/) | 8 fault injectors, 6 profiles |
| [`src/runtime/`](src/runtime/) | The four platform adapters (SQLite, weather, streamer, composition root) |
| [`src/app/`](src/app/) | Five tabs, plus the trace detail and Settings screens pushed on a stack (Expo Router) |
| [`server/proxy.ts`](server/proxy.ts) | The key-holding proxy |
| [`server/mock/`](server/mock/) | The scripted model that makes CI free and deterministic |
| [`scripts/eval-ci.ts`](scripts/eval-ci.ts) | The regression gate |
| [`.maestro/`](.maestro/) | Four E2E flows |
| **[`RELIABILITY.md`](RELIABILITY.md)** | **Design rationale for every mechanism: failure → mechanism → evidence** |
| [`PRD.md`](PRD.md) | The spec this was built against, unchanged |

---

## Scripts

| Command | Purpose |
|---|---|
| `npm start` | Expo dev server |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm test` | 267 unit tests (Vitest) |
| `npm run test:coverage` | Coverage with enforced thresholds |
| `npm run eval:ci` | Regression gate |
| `npm run eval:baseline` | Record a baseline |
| `npm run proxy` | Key-holding proxy for live models |
| `npm run mock:server` | Standalone mock model server |
| `git tag vX.Y.Z && git push origin vX.Y.Z` | Build and publish the APK as a GitHub release (the tag must match `app.json`'s version) |
| `npm run web` | Run in a browser (SQLite via WebAssembly) — handy for a quick look without a device |

---

## Known limits

Stated plainly rather than left to be discovered. Full detail in [RELIABILITY.md](RELIABILITY.md).

- **The `everything` chaos profile averages 77%, not 100%** — it corrupts tool semantics, which no retry policy can recover from.
- **The mock model cannot measure model quality.** It tests everything *around* the model — the SSE parser, turn-taking, retry sequencing, schema validation, idempotency, budgets. Live-model evaluation belongs in a nightly job, which isn't built.
- **The offline judge is a keyword match.** With the scripted model, `llmJudge` assertions are graded by a free, deterministic keyword judge (labelled "scripted" on every verdict). Real grading needs live mode, where the proxy's `/v1/judge` calls Haiku 5.5.
- **No remote crash sink.** Crashes are written to a local log with the active run ID, kept across restarts, and listed on the Dashboard; Sentry is not connected.
- **On-device evals use fixture tools.** The golden suite runs against the same in-memory notes and fixture weather as CI, rebuilt for every repetition — so it works offline, never writes test notes into your real ones, and measures the agent rather than the weather. Ad-hoc runs on the Agent tab use the real tools.
- **History is bounded.** The newest 500 runs and 50 suite results are kept on the device; older ones are dropped.
- **The Maestro flows are not run locally by `npm test`** — they need an emulator, and run in the CI `e2e` job.

## Brand

AgentProbe is styled as a flight recorder for AI agents: recorder orange with ink on top, warm graphite neutrals, IBM Plex Mono for figures and labels. The mark is the app's own span timeline with a probe cursor through it. Its single source is [`assets/brand/mark.mjs`](assets/brand/mark.mjs); `node assets/brand/render.mjs` regenerates every icon size. Colour and type tokens live in [`src/constants/design.ts`](src/constants/design.ts).

## Tech

Expo SDK 57 · React Native 0.86 · React 19.2 · TypeScript 6 (strict) · Expo Router · Zustand · Zod · expo-sqlite · react-native-svg · Vitest · Maestro · Hono

## Licence

MIT — see [LICENSE](LICENSE).
