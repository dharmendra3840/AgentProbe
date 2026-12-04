/**
 * The reliability gate (PRD FR-8.5).
 *
 * Runs the golden suite headlessly against the mock model and exits non-zero on
 * any REGRESSED case. This is the single artifact that most directly matches
 * the job title: it is the thing standing between a prompt edit that quietly
 * breaks tool ordering and a user who hits it.
 *
 *   npm run eval:ci                     # gate: fails the build on a regression
 *   npm run eval:ci -- --chaos brownout # resilience score under fault injection
 *   npm run eval:baseline               # record the current run as the baseline
 *   npm run eval:ci -- --suite my.json  # a suite exported from the app (own baseline)
 *   npm run eval:ci -- --chaos custom:http-500=0.3,slow-3g=40%   # any fault mix
 *   npm run eval:ci -- --live http://localhost:8787  # a real model via the proxy
 *
 * --live sends every case through a running proxy (PROXY_TOKEN from the
 * environment) and grades llmJudge assertions there too. It has its own
 * baseline (evals/baseline.live.json): a real model is not the mock, and
 * comparing one with the other would only ever report noise.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { DEFAULT_AGENT } from '../src/core/agent/config';
import {
  CHAOS_PROFILES,
  CUSTOM_PROFILE_ID,
  findProfile,
  parseCustomSpec,
  setCustomProbabilities,
} from '../src/core/chaos/engine';
import { IdempotencyStore } from '../src/core/reliability/idempotency';
import { fetchStreamer, HttpModelTransport } from '../src/core/agent/transport';
import { createProxyJudgeClient } from '../src/core/evals/judge-http';
import { registerUpstreamModel } from '../src/core/pricing';
import type { ModelId } from '../src/core/types';
import { describeUpstream, fallbackLadder, parseUpstream, type UpstreamModel } from '../src/core/upstream';
import { createCaseRunner } from '../src/core/evals/harness';
import { toBaselineJson, toConsoleSummary, toMarkdown } from '../src/core/evals/report';
import { runSuite } from '../src/core/evals/runner';
import { regressedCaseIds } from '../src/core/evals/baseline';
import { parseSuiteJson, SuiteFormatError } from '../src/core/evals/suite-io';
import { GOLDEN_SUITE } from '../src/core/evals/suites/golden';
import type { SuiteResult } from '../src/core/types';
import { createMockStreamer } from '../server/mock/streamer';
import { createJudge } from '../src/core/evals/judge';
import { scriptedJudge } from '../src/core/evals/scripted-judge';
import {
  FixtureWeatherProvider,
  InMemoryNoteStore,
  SEED_NOTES,
} from '../server/mock/fixtures';

const ROOT = resolve(import.meta.dirname, '..');
const REPORT_PATH = resolve(ROOT, 'evals/last-report.md');

interface Args {
  writeBaseline: boolean;
  chaos: string | null;
  repetitions: number | null;
  suitePath: string | null;
  /** Proxy base URL; null runs against the mock model. */
  live: string | null;
}

function parseArgs(argv: string[]): Args {
  const chaosIndex = argv.indexOf('--chaos');
  const repsIndex = argv.indexOf('--reps');
  const suiteIndex = argv.indexOf('--suite');
  const liveIndex = argv.indexOf('--live');
  return {
    writeBaseline: argv.includes('--write-baseline'),
    chaos: chaosIndex !== -1 ? (argv[chaosIndex + 1] ?? null) : null,
    repetitions: repsIndex !== -1 ? Number(argv[repsIndex + 1]) : null,
    suitePath: suiteIndex !== -1 ? (argv[suiteIndex + 1] ?? null) : null,
    live: liveIndex !== -1 ? (argv[liveIndex + 1] ?? null) : null,
  };
}

/**
 * The built-in golden suite keeps its historical path. A --suite file always
 * gets its own, even when its id is `golden`: an edited export of golden must
 * not read, or with --write-baseline overwrite, the real CI baseline.
 */
function baselinePathFor(suiteId: string, fromFile: boolean, live: boolean): string {
  const suffix = live ? '.live' : '';
  return resolve(
    ROOT,
    fromFile ? `evals/baseline-${suiteId}${suffix}.json` : `evals/baseline${suffix}.json`,
  );
}

function loadBaseline(path: string): SuiteResult | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as SuiteResult;
  } catch {
    return null;
  }
}

function writeFile(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, 'utf8');
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  // An unknown profile id resolves to "no chaos" further down, while the report
  // would still be labelled with the name that was typed — so a typo prints a
  // perfect resilience score for a fault profile that never ran. Refuse it.
  // `custom:<injector>=<probability>,...` sets the custom profile, then runs it
  // under the id `custom` exactly as the app does.
  if (args.chaos?.startsWith(`${CUSTOM_PROFILE_ID}:`)) {
    try {
      const custom = parseCustomSpec(args.chaos);
      setCustomProbabilities(
        Object.fromEntries(custom.injectors.map((entry) => [entry.id, entry.probability])),
      );
    } catch (err) {
      console.error(`Bad --chaos value: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
    args.chaos = CUSTOM_PROFILE_ID;
  }
  if (args.chaos !== null && args.chaos !== 'none' && !findProfile(args.chaos)) {
    const known = [...CHAOS_PROFILES.map((profile) => profile.id), `${CUSTOM_PROFILE_ID}:<injector>=<p>,...`].join(', ');
    console.error(`Unknown chaos profile "${args.chaos}". Known profiles: ${known}`);
    return 2;
  }
  if (args.chaos === 'none') args.chaos = null;
  if (args.live !== null && !/^https?:\/\//.test(args.live)) {
    console.error('--live needs the proxy URL, e.g. --live http://localhost:8787');
    return 2;
  }

  // Pin the planted flake unless we are explicitly measuring flakiness, so the
  // gate itself does not flap. `--reps 5` with MOCK_DETERMINISTIC unset is how
  // you go looking for flakes on purpose.
  if (!process.env.MOCK_DETERMINISTIC) process.env.MOCK_DETERMINISTIC = '1';

  let base = GOLDEN_SUITE;
  if (args.suitePath) {
    try {
      base = parseSuiteJson(readFileSync(resolve(process.cwd(), args.suitePath), 'utf8'));
    } catch (err) {
      if (err instanceof SuiteFormatError) {
        console.error(`${args.suitePath} is not a valid suite:`);
        for (const problem of err.problems) console.error(`  - ${problem}`);
        return 2;
      }
      console.error(`Could not read ${args.suitePath}: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
  }
  const BASELINE_PATH = baselinePathFor(base.id, Boolean(args.suitePath), args.live !== null);
  const suite = args.repetitions ? { ...base, repetitions: args.repetitions } : base;

  const proxyToken = process.env.PROXY_TOKEN?.trim() ?? '';
  const transport = args.live
    ? new HttpModelTransport(
        args.live,
        fetchStreamer,
        proxyToken ? { authorization: `Bearer ${proxyToken}` } : {},
      )
    : new HttpModelTransport('http://mock.local', createMockStreamer());

  // A live run asks the proxy what it really runs, as the app does, so costs,
  // the budget cap and the fallback ladder describe that model.
  let upstream: UpstreamModel | null = null;
  if (args.live) {
    try {
      const health = await fetch(`${args.live.replace(/\/+$/, '')}/health`, {
        headers: proxyToken ? { authorization: `Bearer ${proxyToken}` } : {},
      });
      const body: unknown = await health.json();
      if ((body as { authorized?: boolean }).authorized === false) {
        console.error('The proxy rejected PROXY_TOKEN. Set the same value it was started with.');
        return 2;
      }
      upstream = parseUpstream(body);
    } catch (err) {
      console.error(`Could not reach the proxy at ${args.live}: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
    registerUpstreamModel(upstream);
    if (upstream) console.log(describeUpstream(upstream));
  }

  const runCase = createCaseRunner({
    config: {
      ...DEFAULT_AGENT,
      fallbackModels: fallbackLadder(DEFAULT_AGENT.fallbackModels, upstream) as ModelId[],
    },
    transport,
    defaultChaosProfileId: args.chaos,
    // Retry backoff is real time; in CI it is dead time. The reliability logic
    // is what is under test, not the wall clock. A live run keeps the real
    // wait: skipping a rate limit's retry-after only earns another 429.
    ...(args.live ? {} : { sleep: async () => {} }),
    createToolContext: () => ({
      notes: new InMemoryNoteStore(SEED_NOTES),
      weather: new FixtureWeatherProvider(),
      idempotency: new IdempotencyStore(),
    }),
  });

  const startedAt = Date.now();
  console.log(
    `Running ${suite.name}: ${suite.cases.length} cases × ${suite.repetitions} reps` +
      (args.chaos ? ` under chaos "${args.chaos}"` : '') +
      (args.live ? ` against ${args.live}` : ''),
  );

  const baseline = args.writeBaseline ? null : loadBaseline(BASELINE_PATH);
  const result = await runSuite({
    // The mock model gets the scripted judge: deterministic and free, like the
    // gate. A live run asks the proxy's judge, like the app does.
    judge: createJudge(args.live ? createProxyJudgeClient(args.live, proxyToken) : scriptedJudge),
    suite,
    runCase,
    baseline,
    chaosProfileId: args.chaos,
    chaosProfile: findProfile(args.chaos),
  });

  console.log('');
  console.log(toConsoleSummary(result));
  console.log('');
  console.log(`Completed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);

  writeFile(REPORT_PATH, toMarkdown(result));
  console.log(`Markdown report → ${REPORT_PATH}`);

  if (args.writeBaseline) {
    writeFile(BASELINE_PATH, toBaselineJson(result));
    console.log(`Baseline written → ${BASELINE_PATH}`);
    return 0;
  }

  if (!baseline) {
    console.log('');
    console.log(
      `No baseline found. Record one with: npm run eval:baseline${args.suitePath || args.live ? ' --' : ''}${args.suitePath ? ` --suite ${args.suitePath}` : ''}${args.live ? ` --live ${args.live}` : ''}`,
    );
    return 0;
  }

  const regressions = regressedCaseIds(result);
  if (regressions.length > 0) {
    console.error('');
    console.error(
      `FAILED: ${regressions.length} regression(s) vs. baseline — ${regressions.join(', ')}`,
    );
    return 1;
  }

  console.log('');
  console.log('No regressions vs. baseline.');
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error('eval:ci crashed:', err);
    process.exit(1);
  });
