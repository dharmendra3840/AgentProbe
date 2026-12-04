# Reliability design

Every mechanism in AgentProbe exists because of a specific way agents break on phones. This document records the failure first, then the mechanism, then the evidence that it works.

Nothing here is speculative — each entry maps to a passing test and a visible span.

---

## The failure taxonomy

Every failure in the system is forced into one of nine classes. This is not tidiness: an error that cannot be classified cannot be given a recovery policy. So `unknown` is treated as a **defect in the taxonomy**, and the dashboard flags an unknown rate above 5%.

| Class | Trigger | Policy | Retried? |
|---|---|---|---|
| `network` | Connection error, DNS, offline | Retry ×3, then fall back down the model ladder | ✅ |
| `timeout` | Tool > 10s, or stream idle > 60s | Abort that span, return `is_error` result, let the model recover | ✅ |
| `rate_limit` | HTTP 429 | Honour `retry-after`, back off, then fall back | ✅ |
| `schema_violation` | Tool args fail Zod validation | Return the validation message; model self-repairs | ❌ |
| `tool_error` | Tool threw | `is_error` result; breaker counter increments | ❌ |
| `loop_limit` | `maxIterations` or wall clock hit | Run `aborted`; partial answer surfaced | ❌ |
| `budget_exceeded` | Projected cost over cap | Run `aborted` before the call | ❌ |
| `refusal` | `stop_reason == "refusal"` | Surface `stop_details.category` | ❌ |
| `unknown` | Anything unmatched | Logged verbatim; > 5% flags the taxonomy | ❌ |

The four non-retryable classes share one property: **a retry would fail identically**. Retrying a schema violation or a refusal spends money and latency to reach the same outcome.

`src/core/taxonomy.ts` · 12 tests

---

## FR-3.1 — Schema-guarded tool arguments

**The failure.** The model emits `{"city": "Delhi"}` when the tool wants `{"location": "Delhi", "unit": "c"}`. The app reads `args.location`, gets `undefined`, and crashes — or worse, passes `undefined` through and reports the weather for nowhere.

**The mechanism.** One Zod schema drives *both* the tool definition sent to the model (`strict: true`) and the runtime validation of what comes back. Two hand-maintained copies of a schema drift, and the drift shows up as a crash on `undefined`.

When validation fails, the tool runner does **not** throw. It returns a `tool_result` with `is_error: true` carrying the field name and the expectation:

```
Invalid arguments — fix these and call the tool again: location: Required
```

That string is chosen for a reason: "Invalid input" produces another invalid call; naming the field produces a correct one. The repair attempt is its own `validation` span.

**The strict subset.** `strict: true` accepts only part of JSON Schema: no length or range limits (`minLength`, `maximum`, …) and no `default`. Zod emits those for every `.min()`, `.max()` and `.default()`, and a request carrying one is rejected with a 400 before the model runs — so the wire schema is rewritten into the accepted subset (`toStrictJsonSchema`). Each removed constraint moves into the property's description, so the model is still told the rule, and the original Zod schema still enforces it on the way back in. The wire schema guarantees shape; Zod guarantees the limits.

**Evidence.** `EC-15` feeds a note with an empty title and asserts the run still ends `ok`. `tools.test.ts` asserts no built-in tool sends an unsupported keyword and that the stripped limits are still enforced at runtime. `tool-runner.test.ts` asserts the returned error mentions the field and that a `validation` span carries `schema_violation`.

> **The contract of `executeToolCall` is that it never throws for a tool failure.** An exception ends the run; a returned error is a conversation. Cancellation is the one exception, because the user asked for it.

---

## FR-3.2 — Retry with exponential backoff and full jitter

**The failure.** A tower hands 503s to every device in range at once. Equal-delay retries stampede the recovery.

**The mechanism.** `delay = random(0, min(cap, base × 2^attempt))` — *full* jitter, not "exponential plus a little randomness". A `random()` of 0 yields a delay of 0; the distribution decorrelates clients instead of merely perturbing them.

A `retry-after` header wins over our own backoff — it is a server instruction, not a suggestion — and is honoured in full up to `maxRetryAfterMs` (60s). A longer request ends the retries at once, as does one that would outlast the run's deadline: retrying sooner than told is a guaranteed 429 that also spends the limit. (It used to be clamped to the 8s backoff cap. Against a gateway asking for 33s that turned every retry into another 429; the fake fallback ladder hid it by spending nine attempts, and removing the ladder exposed it.)

**Evidence.** `retry.test.ts` asserts full jitter explicitly:

```ts
// With "exponential + small jitter" this would be ~800ms, and every device
// on the same tower would retry at the same instant.
expect(computeBackoffMs(2, { ...policy, random: () => 0 })).toBe(0);
```

Also asserted: a 33s `retry-after` is waited in full, an 86,400s one is clamped to `maxRetryAfterMs` and ends the retries without a second attempt, and non-retryable taxonomies are attempted exactly once.

---

## FR-3.3 — Per-tool circuit breaker

**The failure.** Retries alone make a sick dependency *worse*. Three attempts against a tool that is down turns one failure into three, and the run still fails — just 30 seconds later.

**The mechanism.** Three consecutive failures open the breaker for 30s, then one HALF_OPEN probe decides. Two details are deliberate:

- **Any success resets the counter.** Five failures that are never three-in-a-row leave the breaker CLOSED. A flaky dependency is not a dead one.
- **A failed HALF_OPEN probe reopens immediately** rather than counting to three again. The dependency just told us it is still down; sending two more doomed calls is not new information.

Breakers are per tool name, so one sick tool cannot disable the others.

**Shared across runs, not across eval cases.** The Agent tab keeps one registry for the whole session. A per-run breaker could never matter: a model rarely calls a failing tool three times in one run, and a 30s cooldown outlasts most runs. Eval cases each get fresh breakers, so one case's failures cannot fail the next. A cancelled call is not counted (pressing Stop says nothing about the tool), and a parallel call that fails after the breaker already opened does not restart the cooldown.

**Visible.** Every tool_call span carries the breaker state it left behind, plus the event when there was one: *tripped*, *blocked* (refused without running) or *recovered*. The trace screen summarises each tool's breaker for that run. The Agent screen shows the live breakers with a cooldown countdown and a Reset button once any has failures. To see one open, choose Chaos → Custom → Tool timeout 100% and run "Compare cities" two or three times. The next run fails in about 0s instead of waiting 10s for the timeout.

**Evidence.** 14 tests in `circuit-breaker.test.ts` covering every transition, plus registry isolation. Trace stamping and cross-run sharing are covered in `tool-runner.test.ts`, `loop.test.ts` and `breaker-summary.test.ts`. The breaker converts a slow repeated failure into a fast explicit one — the difference between an agent that reports "weather is unavailable" and an agent that hangs.

---

## FR-4.3 — LLM judge

**The failure.** Some answers cannot be checked with a string match: "explains it cannot know tomorrow's weather" passes with a hundred wordings. Two easy mistakes make a judge worse than none: letting it see the agent's reasoning (it grades the argument, not the answer), and folding its cost into the agent's (a cost assertion then changes meaning when a judge is added).

**The mechanism.** `llmJudge` sends the rubric and a transcript (question, tool calls with results or errors, final answer) to the proxy's `/v1/judge`. The proxy builds the request: a fixed grading prompt that treats the transcript as data, Claude Haiku 5.5, and structured outputs for `{ pass, score, reason }`. It checks `stop_reason` before reading the verdict, so a refusal or a cut-off answer is reported as "judge unavailable", never guessed. The score is clamped to 0–1 and compared with the assertion's threshold (default 0.7). An unreachable judge fails that one assertion, not the suite.

Each call becomes a `judge` span on the run it graded, with its own cost. Suite results carry `judgeCostUsd` separately and the report shows it as its own row. With the scripted model the judge is a deterministic keyword match, so CI stays free and stable; golden case EC-01 carries a judge assertion so the path runs on every gate.

**Evidence.** `judge.test.ts` (transcript, prompt, span and cost, threshold, failure path, scripted judge, the HTTP client's errors and timeout) and the `/v1/judge` tests in `proxy-app.test.ts` (request built server-side, clamped score, refusal reported, oversized or empty rubric rejected without an upstream call, token required).

---

## FR-3.4 — Two-level timeouts

**The failure.** A total-duration cap is correct for tool calls and *wrong* for streaming model calls. A legitimate turn with adaptive thinking can run for minutes; a total-duration cap kills good runs.

**The mechanism.** Two different guards:

| Guard | Applies to | Limit | Why |
|---|---|---|---|
| `withTimeout` | Tool calls | 10s total | Tools should be fast; slow is broken |
| `IdleWatchdog` | Model streams | 60s **between chunks** | Distinguishes a dead socket from a slow-but-alive one |

What separates a healthy long stream from a dead one is the *gap between chunks*, not the total duration.

**Cancellation settles the race.** Pressing Stop rejects a pending tool call immediately instead of only forwarding an abort signal, because plenty of work cannot observe one (a SQLite write, a stalled tool) and would otherwise hold Stop for the full ten seconds. The same applies to retry backoff and to injected latency: every wait in the loop is interruptible.

**A timed-out tool never runs late.** The `tool-timeout` injector used to sleep past the timeout and then fall through to the real tool — so a `saveNote` reported to the model as timed out would wake up seconds later and write the note anyway. A stall now only ever ends by rejecting.

`Deadline` clamps every per-operation timeout so it can never outlive the run — a 10s tool timeout inside 100ms of remaining budget becomes 100ms — and never clamps to zero, which would make every call insta-timeout.

**Evidence.** `timeout.test.ts` runs a stream for 160ms with a 50ms idle window and asserts the watchdog never fires:

```ts
// A total-duration cap would have killed this healthy stream.
```

---

## FR-3.5 — Model fallback ladder

**The failure.** The primary model is overloaded. Retrying it three times just fails three times more slowly.

**The mechanism.** After retries are exhausted, retry the same request on the next model down: `claude-opus-5-5` → `claude-sonnet-5-5` → `claude-haiku-5-5`. A `fallback` span records both models and the reason; cost recomputes at the fallback model's rate.

Two guards:

- **Only infrastructure failures earn a fallback** (`network`, `timeout`, `rate_limit`). A refusal or a schema violation would fail identically on a cheaper model, so spending three models on it is pure waste.
- **The ladder only ever walks *down*.** If the user selected Haiku, an outage must not silently escalate them onto Opus pricing — a reliability mechanism quietly becoming a billing surprise.

**Each rung gets the request it accepts.** The current ladder all takes adaptive thinking and `output_config.effort`, but Haiku 4.5 — an earlier default, still accepted — rejects both with a 400. One fixed request body would make the last rung — the one that only runs during an outage — fail every time, for a reason unrelated to the outage. `buildRequestBody` leaves both out for Haiku, and drops earlier models' thinking blocks from the history it sends there.

**Thinking blocks go back intact.** On the models that think, each thinking block arrives with a signature and must be returned unchanged on the next request. The stream accumulator keeps it (`signature_delta`); dropping it would 400 the second turn of every tool loop.

**Evidence.** `transport.test.ts` asserts the body per model. `loop.test.ts` asserts the call sequence is `[opus, opus, opus, sonnet]`, that a `schema_violation` produces exactly one call and no ladder walk, and that a total outage produces exactly 9 calls (3 models × 3 attempts) before failing.

---

## FR-3.6 — Offline queue

**The failure.** With no connectivity, a run burns three retries and a full fallback ladder to arrive at a certain failure. The user watches a spinner for 20 seconds to be told what was knowable immediately.

**The mechanism.** When the device is offline, record the intent, mark it `queued`, and dispatch on reconnect via `Network.addNetworkStateListener`. Anything queued while the app was closed goes out on next launch.

Draining the queue is single-flight. Connectivity listeners fire more than once per reconnect and launch triggers a drain too; without a lock each caller reads the same queue and dispatches every entry again — repeating the user's request and its side effects. An entry is also removed *before* it runs: if the app dies mid-run, a run that is lost can be re-sent by the user, while a run that executes twice cannot be taken back.

Only `isInternetReachable === false` counts as offline — the field is `undefined` on some platforms, and treating that as offline would queue everything on a good link.

**Evidence.** `EC-16` runs under the `offline` profile and asserts the run fails *fast* (< 30s), *classified* (`errorTaxonomyIs: network`), and without crashing — the properties the queue depends on.

---

## FR-3.7 — Idempotency for side-effecting tools

**The failure.** This is the bug that FR-3.2 *creates*. Once you retry a failed tool call, a write that succeeded server-side but failed on the way back gets replayed — and the user has two notes.

**The mechanism.** `saveNote` takes a client-generated `idempotencyKey`. A replay with the same key returns the stored result without invoking the write, and reports `replayed: true` so the trace shows a duplicate was *prevented* rather than performed.

Failures are deliberately **not** cached: a write that failed must stay retryable.

Overlapping calls share one write. Tool calls from a single model turn run concurrently, so two `saveNote` blocks with the same key both start before either finishes. A store that only remembers *completed* writes lets both through; this one tracks writes in flight, and the second call waits for the first.

**Evidence.** `idempotency.test.ts` asserts one write for two identical calls, one write for two *overlapping* calls, `replays` counting, and that a rejected call followed by a successful one performs the write exactly once. `tools.test.ts` asserts the note count does not increase on replay.

---

## FR-3.8 — Cost ceiling

**The failure.** A looping agent is a billing incident, not just a bug.

**The mechanism.** Check *before* dispatching the next call, projecting from the largest call observed so far. Checking only after the fact would let the very call that blows the budget through.

The first call is always allowed — before it there is nothing to extrapolate from, and a cap below the price of a single call would make the agent unable to do anything at all.

**Evidence.** `budget.test.ts` asserts the guard trips at $5 spent against a $7 cap (projected $10), and that the run's recorded cost never exceeds the cap. `loop.test.ts` asserts the run ends `aborted`, not `failed` — see below.

---

## `aborted` vs `failed`

A distinction worth naming, because conflating them hides real breakage:

- **`failed`** — something broke. Network died, tool threw, model refused.
- **`aborted`** — we hit a limit *we set*. Iteration cap, wall clock, budget ceiling.
- **`cancelled`** — the user pressed Stop.

Merging `aborted` into `failed` would let our own caps mask genuine bugs on the dashboard. The Traces screen filters on them separately for the same reason.

---

## Stream truncation

**The failure.** A stream ends without `message_stop`. The partial content looks like a complete turn — and a truncated tool call becomes a confidently wrong answer.

**The mechanism.** `MessageAccumulator.finish()` throws if it never saw `message_stop`, classified as `network` and therefore retryable. The partial content is available via `partial()` for diagnostics only.

Related: tool arguments arrive as `input_json_delta` fragments that are invalid JSON until the last one lands. They are always assembled then `JSON.parse`d — never string-matched, because escaping of unicode and forward slashes varies between models. An unparsable result becomes `{__unparsed: "..."}` and is handed to the schema guard rather than thrown, so a recoverable mistake stays recoverable.

**Evidence.** `sse.test.ts` splits a frame mid-JSON across two chunks and asserts nothing is dropped; asserts `finish()` throws on a missing `message_stop`; asserts fragment reassembly.

---

## A bug this project found in itself

The chaos engine originally rolled the truncation dice on **every chunk**. With a 20% injector across ~30 chunks, that truncates 99.9% of streams — so the "brownout" profile was silently a total outage, and the resilience score read **8.3%**.

The fix is one decision per stream instead of one per chunk:

```ts
// Rolling the dice on every chunk compounds: a "20%" injector across ~30
// chunks truncates 99.9% of streams, which silently turns a mild fault
// profile into a total outage and makes the resilience score meaningless.
const truncateAfterChunks = chaos.shouldTruncateStream()
  ? 1 + chaos.randomInt(4)
  : Number.POSITIVE_INFINITY;
```

Resilience went from 8.3% to the high nineties on `brownout`. The reliability layer had been working the whole time; the *measurement* was wrong.

That figure is a distribution, not a constant: the injectors are random, so eighty consecutive runs of the same code average 98% and range from 93% to 100%. A single run printing 100% is one sample.

This is the failure mode the whole project is about. A number that looks authoritative and is quietly meaningless is more dangerous than no number, and the only reason it got caught is that 8.3% was implausible enough to investigate.

---

## What is deliberately not solved

Honest limits, so nobody has to discover them:

- **The `everything` chaos profile averages 77%, not 100%** (65–85% across 80 runs). It corrupts tool *semantics* — malformed arguments, null payloads, stalled calls. No retry policy recovers from a tool that returns the wrong answer, and claiming otherwise would require weakening the injectors until the number looked good.
- **The offline judge is a keyword match, not a model.** It makes `llmJudge` assertions runnable in CI and with the scripted model, and says so on every verdict, but it only checks that the rubric's words appear. Judgement needs live mode.
- **Sentry is not wired** (FR-7.3). Crashes are written to a local log with the active run ID, persisted across restarts, and listed on the Dashboard — enough on a device with no debugger attached, but there is no remote sink.
- **A stopped suite is not a result.** Stopping a suite part-way shows the cases that finished, marked partial; it is not saved to history and cannot become the baseline. The interrupted repetition is discarded rather than scored, so pressing Stop cannot manufacture a regression.
- **The offline queue is app-layer, not harness-layer.** `EC-16` therefore asserts a fast classified failure rather than a `queued` status, which is a documented deviation from the PRD's Appendix A.
