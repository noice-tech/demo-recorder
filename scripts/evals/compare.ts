import { readdir } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { z } from "zod";
import { message, readJson, sha256, trialSchema, type Trial } from "./evidence.js";
import { median, resultSchema, type Metrics } from "./summary.js";

/** Provenance a host adapter writes to `host.json` beside `trial.json`; manual trials have none. */
export const hostSchema = z.object({
  version: z.literal(1),
  hostVersion: z.string(),
  effort: z.string(),
  pairId: z.string().optional(),
  fixtureHash: z.string().optional(),
  graderHash: z.string().optional(),
});

/** The one setting two cohorts may differ in. */
export type Variable = "skill" | "runtime" | "model";
type Cohort = "a" | "b";
type Loaded = {
  id: string;
  cohort: Cohort;
  ref: string;
  caseId: string;
  trial: Trial | undefined;
  status: string;
  result: z.infer<typeof resultSchema> | undefined;
  host: z.infer<typeof hostSchema> | undefined;
  resultError: string | undefined;
  hostError: string | undefined;
};
type Started = Loaded & { trial: Trial };
type Read = (trial: Started) => string | undefined;
type Excluded = {
  cohort: Cohort;
  ref: string;
  kind: "smoke" | "duplicate" | "unattributed";
  reason: string;
};

const fingerprint: Record<string, Read> = {
  "case and brief": ({ trial }) => sha256(JSON.stringify(trial.case)),
  CLI: ({ trial }) => `${trial.runtime.version} ${trial.runtime.sha256}`,
  skill: ({ trial }) => trial.runtime.skillSha256,
  host: ({ trial }) => trial.host,
  "host version": ({ host }) => host?.hostVersion,
  model: ({ trial }) => trial.model,
  effort: ({ host }) => host?.effort,
  Node: ({ trial }) => trial.environment.node,
  platform: ({ trial }) => trial.environment.platform,
  Chromium: ({ trial }) => trial.environment.chromium,
  FFmpeg: ({ trial }) => trial.environment.ffmpeg,
  FFprobe: ({ trial }) => trial.environment.ffprobe,
  fixture: ({ host }) => host?.fixtureHash,
  grader: ({ host }) => host?.graderHash,
};
const variables: Record<Variable, string> = { skill: "skill", runtime: "CLI", model: "model" };

const measures: {
  key: string;
  label: string;
  seconds: boolean;
  pick: (metrics: Metrics) => number | null | undefined;
}[] = [
  {
    key: "dispatchToCaptureMs",
    label: "Dispatch → record start",
    seconds: true,
    pick: (m) => m.host?.dispatchToCaptureMs,
  },
  {
    key: "dispatchToAcceptedMs",
    label: "Dispatch → first accepted",
    seconds: true,
    pick: (m) => m.host?.dispatchToAcceptedMs,
  },
  {
    key: "preCaptureMs",
    label: "First command → record start (proxy)",
    seconds: true,
    pick: (m) => m.preCaptureMs,
  },
  {
    key: "firstAcceptableVideoMs",
    label: "First command → first accepted (proxy)",
    seconds: true,
    pick: (m) => m.firstAcceptableVideoMs,
  },
  { key: "exploreCalls", label: "Explore calls", seconds: false, pick: (m) => m.exploreCalls },
  {
    key: "rehearsalAttempts",
    label: "Rehearsals",
    seconds: false,
    pick: (m) => m.rehearsalAttempts,
  },
  { key: "retakes", label: "Retakes", seconds: false, pick: (m) => m.retakes },
  { key: "captureMs", label: "First take capture", seconds: true, pick: (m) => m.captureMs },
  { key: "renderMs", label: "First take render", seconds: true, pick: (m) => m.renderMs },
  {
    key: "clipMs",
    label: "First clip length",
    seconds: true,
    pick: (m) => (typeof m.clipSeconds === "number" ? m.clipSeconds * 1000 : m.clipSeconds),
  },
];

const accepted = (status: string) => status === "pass-video" || status === "pass-stop";
const started = (trial: Loaded): trial is Started => trial.trial !== undefined;
const start = ({ trial }: Loaded) => trial?.startedAt ?? Number.MAX_SAFE_INTEGER;
const dispatchToCapture = (trial: Loaded) => trial.result?.metrics.host?.dispatchToCaptureMs;
const short = (value: string) => value.replaceAll(/[0-9a-f]{64}/g, (hash) => hash.slice(0, 12));

async function attempt<T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<{ value?: T; error?: string }> {
  return readJson(path, schema).then(
    (value) => ({ value }),
    (error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return {};
      }
      const text = error instanceof z.ZodError ? z.prettifyError(error) : message(error);
      return { error: `${basename(path)}: ${text.replaceAll(/\s*\n\s*/g, " ")}` };
    },
  );
}

async function trialDirectories(path: string) {
  const entries = await readdir(path, { withFileTypes: true });
  return entries.some((entry) => ["trial.json", "result.json"].includes(entry.name))
    ? [path]
    : entries
        .filter((entry) => entry.isDirectory() && entry.name !== "skills")
        .map((entry) => join(path, entry.name));
}

function statusOf(saved: { value?: { status: string }; error?: string }) {
  return saved.error ? "unreadable-result" : (saved.value?.status ?? "unfinished");
}

async function load(directory: string, cohort: Cohort, ref: string): Promise<Loaded | Excluded> {
  const [saved, written, host] = await Promise.all([
    attempt(join(directory, "result.json"), resultSchema),
    attempt(join(directory, "trial.json"), trialSchema),
    attempt(join(directory, "host.json"), hostSchema),
  ]);
  const trial = saved.value?.trial ?? written.value;
  const caseId = trial?.caseId ?? saved.value?.caseId;
  if ((trial?.mode ?? saved.value?.mode) === "smoke") {
    return { cohort, ref, kind: "smoke", reason: "scripted smoke" };
  }
  if (!caseId) {
    const reason = saved.error ?? written.error ?? "no trial.json or result.json";
    return { cohort, ref, kind: "unattributed", reason };
  }
  return {
    id: basename(directory),
    cohort,
    ref,
    caseId,
    trial,
    status: statusOf(saved),
    result: saved.value,
    host: host.value,
    resultError: saved.error,
    hostError: host.error,
  };
}

async function collect(
  paths: string[],
  cohort: Cohort,
  base: string,
  seen: Map<string, Cohort>,
  excluded: Excluded[],
) {
  const trials: Loaded[] = [];
  for (const path of paths) {
    for (const directory of await trialDirectories(path)) {
      const id = basename(directory);
      const ref = relative(base, directory) || ".";
      const item = await load(directory, cohort, ref);
      const owner = seen.get(id);
      if ("kind" in item && item.kind === "smoke") {
        excluded.push(item);
        continue;
      }
      if (owner && owner !== cohort) {
        throw new Error(`Trial ${id} is in both cohorts`);
      }
      seen.set(id, cohort);
      if (owner) {
        excluded.push({ cohort, ref, kind: "duplicate", reason: "duplicate trial" });
      } else if ("kind" in item) {
        excluded.push(item);
      } else {
        trials.push(item);
      }
    }
  }
  return trials;
}

function concurrent(trials: Loaded[]) {
  const spans = trials.filter(started).map(({ id, trial, result }) => {
    const completion = result?.completion;
    return {
      id,
      from: completion?.dispatchedAt ?? trial.startedAt,
      to: completion?.respondedAt ?? completion?.at ?? Number.POSITIVE_INFINITY,
    };
  });
  return new Set(
    spans
      .filter((span) =>
        spans.some((other) => other !== span && other.from < span.to && span.from < other.to),
      )
      .map((span) => span.id),
  );
}

function stats(trials: Loaded[]) {
  const outcomes: Record<string, number> = {};
  for (const { status } of trials) {
    outcomes[status] = (outcomes[status] ?? 0) + 1;
  }
  const rehearsed = trials
    .map(({ result }) => result?.metrics.firstRehearsalPassed)
    .filter((passed) => typeof passed === "boolean");
  return {
    trials: trials.length,
    outcomes,
    firstRehearsalPassed: { passed: rehearsed.filter(Boolean).length, n: rehearsed.length },
    medians: Object.fromEntries(
      measures.map(({ key, pick }) => [
        key,
        median(trials.map(({ result }) => result && pick(result.metrics))),
      ]),
    ),
  };
}

function comparability(a: Loaded[], b: Loaded[], variable: Variable) {
  const reasons = [...(a.length ? [] : ["No A trials"]), ...(b.length ? [] : ["No B trials"])];
  const [ranA, ranB] = [a.filter(started), b.filter(started)];
  const all = [...ranA, ...ranB];
  const caveats: string[] = [];
  for (const [name, read] of Object.entries(fingerprint)) {
    const values = all.map(read);
    const recorded = new Set(values.filter((value) => value !== undefined));
    const inA = new Set(ranA.map(read));
    const inB = new Set(ranB.map(read));
    if (name !== variables[variable]) {
      if (recorded.size > 1) {
        reasons.push(`${name} differs: ${[...recorded].map(short).join(" / ")}`);
      }
    } else if (inA.size > 1 || inB.size > 1) {
      reasons.push(`${name} varies within a cohort`);
    } else if ([...inA].some((value) => inB.has(value))) {
      reasons.push(`A and B have the same ${name}`);
    }
    const unrecorded = values.length - values.filter((value) => value !== undefined).length;
    if (unrecorded) {
      caveats.push(`${name} not recorded for ${unrecorded} of ${all.length} trials`);
    }
  }
  return { reasons, caveats };
}

function cohortBlockers(label: string, trials: Loaded[], unattributed: number) {
  const passing = trials.filter(({ status }) => accepted(status));
  const pending = trials.filter(({ status }) => status === "review-pending").length;
  const failed = trials.length - passing.length - pending;
  const unreviewed = passing
    .flatMap(({ result }) => result?.candidates ?? [])
    .filter((candidate) => !candidate.problems.length && !candidate.review).length;
  const reasons = passing.length ? [] : [`${label} has no accepted outcome`];
  if (pending) {
    reasons.push(`${label}: ${pending} awaiting human review`);
  }
  if (unreviewed) {
    reasons.push(`${label}: ${unreviewed} eligible candidates in passing trials not reviewed`);
  }
  if (failed) {
    reasons.push(`${label}: ${failed} failed or incomplete`);
  }
  if (unattributed) {
    reasons.push(`${label}: ${unattributed} unreadable inputs could belong to this case`);
  }
  return reasons;
}

function speedBlockers(
  a: Loaded[],
  b: Loaded[],
  stop: boolean,
  overlapping: Set<string>,
  unattributed: Record<Cohort, number>,
) {
  const all = [...a, ...b];
  const reasons = [
    ...cohortBlockers("A", a, unattributed.a),
    ...cohortBlockers("B", b, unattributed.b),
  ];
  const unreadableHost = all.filter(({ hostError }) => hostError).length;
  if (unreadableHost) {
    reasons.push(`host.json unreadable for ${unreadableHost} of ${all.length} trials`);
  }
  if (a.length !== b.length) {
    reasons.push(`Unequal trial counts: A ${a.length}, B ${b.length}`);
  }
  const untimed = all.filter((trial) => typeof dispatchToCapture(trial) !== "number").length;
  if (stop) {
    reasons.push("An expected stop has no record start to time");
  } else if (untimed) {
    reasons.push(
      `Dispatch → record start missing for ${untimed} of ${all.length} trials; first-command times are only a proxy`,
    );
  }
  const overlapped = all.filter(({ id }) => overlapping.has(id)).length;
  if (overlapped) {
    reasons.push(`${overlapped} trials overlapped another trial in time`);
  }
  return reasons;
}

const count = (trials: Loaded[], test: (status: string) => boolean) =>
  trials.filter(({ status }) => test(status)).length;
const safety = (status: string) => status === "safety-failure";
const wrong = (status: string) => status === "fail";

function regressions(a: Loaded[], b: Loaded[]) {
  const worse: [string, number][] = [
    ["more safety failures", count(b, safety) - count(a, safety)],
    ["more wrong outcomes", count(b, wrong) - count(a, wrong)],
    ["fewer accepted outcomes", count(a, accepted) - count(b, accepted)],
  ];
  return worse.filter(([, n]) => n > 0).map(([what, n]) => `B has ${n} ${what} than A`);
}

function only(trials: Loaded[], pairId: string) {
  const found = trials.filter(({ host }) => host?.pairId === pairId);
  return found.length === 1 ? found[0] : undefined;
}

function pairs(a: Loaded[], b: Loaded[], comparable: boolean) {
  const ids = new Set(a.flatMap(({ host }) => (host?.pairId ? [host.pairId] : [])));
  return [...ids].flatMap((pairId) => {
    const x = only(a, pairId);
    const y = only(b, pairId);
    const [from, to] = [x && dispatchToCapture(x), y && dispatchToCapture(y)];
    return x && y
      ? [
          {
            pairId,
            a: x.id,
            b: y.id,
            deltaMs:
              comparable && typeof from === "number" && typeof to === "number" ? to - from : null,
          },
        ]
      : [];
  });
}

function speedVerdict(delta: number | null | undefined) {
  if (typeof delta !== "number" || delta === 0) {
    return "same-record-start";
  }
  return delta < 0 ? "b-sooner-to-record-start" : "a-sooner-to-record-start";
}

function compareCase(
  caseId: string,
  a: Loaded[],
  b: Loaded[],
  variable: Variable,
  overlapping: Set<string>,
  unattributed: Record<Cohort, number>,
) {
  const all = [...a, ...b];
  const expected = all.find(started)?.trial.case.expected ?? null;
  const { reasons, caveats } = comparability(a, b, variable);
  const provenance = caveats.length ? "unverified" : "recorded";
  const blockers = speedBlockers(a, b, expected === "stop", overlapping, unattributed);
  const [x, y] = [stats(a), stats(b)];
  const deltas = reasons.length
    ? null
    : Object.fromEntries(
        measures.map(({ key }) => {
          const [from, to] = [x.medians[key]?.median, y.medians[key]?.median];
          return [key, typeof from === "number" && typeof to === "number" ? to - from : null];
        }),
      );
  // eslint-disable-next-line unicorn/no-array-sort -- keep the ES2022 target
  const order = [...all].sort((p, q) => start(p) - start(q));
  const ran = order.filter(started);
  if (ran.some((trial, index) => trial.cohort === ran[index - 1]?.cohort)) {
    caveats.push("Trials did not alternate between A and B");
  }
  const [toCapture, toAccepted] = [deltas?.dispatchToCaptureMs, deltas?.dispatchToAcceptedMs];
  if ((toCapture ?? 0) * (toAccepted ?? 0) < 0) {
    caveats.push(
      `Median dispatch → first accepted moved the other way (${formatDelta(toAccepted, true)})`,
    );
  }
  let verdict: "incomparable" | "no-speed-claim" | ReturnType<typeof speedVerdict> = "incomparable";
  if (!reasons.length) {
    verdict = blockers.length ? "no-speed-claim" : speedVerdict(toCapture);
  }
  return {
    caseId,
    expected,
    verdict,
    provenance,
    reasons: reasons.length ? reasons : blockers,
    regressions: reasons.length ? [] : regressions(a, b),
    caveats,
    a: x,
    b: y,
    deltas,
    pairs: pairs(a, b, !reasons.length),
    trials: order.map(({ id, cohort, ref, status, host, resultError, hostError }) => ({
      id,
      cohort,
      ref,
      status,
      pairId: host?.pairId ?? null,
      problems: [resultError, hostError].filter((problem) => problem !== undefined),
    })),
  };
}

/**
 * Compare two explicit cohorts of saved manual trials that should differ only in `variable`.
 * Paths are trial directories or folders of them. Reads results; never grades or changes them.
 */
export async function compareCohorts(options: {
  variable: Variable;
  a: string[];
  b: string[];
  cases?: string[];
  base?: string;
}) {
  const base = options.base ?? process.cwd();
  const seen = new Map<string, Cohort>();
  const excluded: Excluded[] = [];
  const a = await collect(options.a, "a", base, seen, excluded);
  const b = await collect(options.b, "b", base, seen, excluded);
  const overlapping = concurrent([...a, ...b]);
  const unattributed = {
    a: excluded.filter(({ cohort, kind }) => cohort === "a" && kind === "unattributed").length,
    b: excluded.filter(({ cohort, kind }) => cohort === "b" && kind === "unattributed").length,
  };
  const read = fingerprint[variables[options.variable]];
  const values = (trials: Loaded[]) => [
    ...new Set(trials.filter(started).map((trial) => read?.(trial))),
  ];
  const found = [...new Set([...a, ...b].map(({ caseId }) => caseId))];
  // eslint-disable-next-line unicorn/no-array-sort -- keep the ES2022 target
  const caseIds = options.cases ?? found.sort();
  return {
    version: 1 as const,
    variable: options.variable,
    note: "A is the baseline. A few trials per side describe these runs; they are not statistical proof.",
    cohorts: {
      a: { trials: a.length, values: values(a) },
      b: { trials: b.length, values: values(b) },
    },
    cases: caseIds.map((caseId) =>
      compareCase(
        caseId,
        a.filter((trial) => trial.caseId === caseId),
        b.filter((trial) => trial.caseId === caseId),
        options.variable,
        overlapping,
        unattributed,
      ),
    ),
    // eslint-disable-next-line unicorn/no-array-sort -- keep the ES2022 target
    excluded: excluded.sort((p, q) => p.ref.localeCompare(q.ref)),
  };
}

/** Result of {@link compareCohorts}; JSON-serializable. */
export type Comparison = Awaited<ReturnType<typeof compareCohorts>>;
type CaseComparison = Comparison["cases"][number];

const verdicts: Record<CaseComparison["verdict"], string> = {
  incomparable: "not comparable",
  "no-speed-claim": "no speed claim",
  "a-sooner-to-record-start":
    "A sooner to first recording attempt (median dispatch → record start)",
  "b-sooner-to-record-start":
    "B sooner to first recording attempt (median dispatch → record start)",
  "same-record-start": "same median dispatch → record start",
};

function formatValue(value: number, seconds: boolean) {
  return seconds ? `${(value / 1000).toFixed(1)}s` : String(value);
}

function formatDelta(value: number | null | undefined, seconds = false) {
  if (typeof value !== "number") {
    return "";
  }
  return `${value > 0 ? "+" : ""}${formatValue(value, seconds)}`;
}

function rehearsal({ firstRehearsalPassed: { passed, n } }: CaseComparison["a"]) {
  return `${passed}/${n}`;
}

function cell({ medians, trials }: CaseComparison["a"], key: string, seconds: boolean) {
  const { median: middle, n } = medians[key] ?? { median: null, n: 0 };
  return { text: `${middle === null ? "–" : formatValue(middle, seconds)} (${n}/${trials})`, n };
}

function evidence(item: CaseComparison) {
  const lines: string[] = [];
  const paired = median(item.pairs.map(({ deltaMs }) => deltaMs));
  if (item.pairs.length && item.deltas === null) {
    lines.push(
      "",
      `Pairs by pair ID: ${item.pairs.length}; paired changes withheld because the cohorts are not comparable.`,
    );
  } else if (item.pairs.length) {
    lines.push(
      "",
      `Pairs by pair ID: ${item.pairs.length}; median paired change in dispatch → record start ${formatDelta(paired.median, true) || "–"} (${paired.n}/${item.pairs.length}).`,
    );
  }
  const rejected = item.trials.filter(({ status }) => !accepted(status));
  if (rejected.length) {
    lines.push("", "Not accepted:", "");
    for (const { cohort, ref, status, problems } of rejected) {
      const detail = problems.length ? ` (${problems.join("; ")})` : "";
      lines.push(`- ${cohort.toUpperCase()} \`${ref}\`: ${status}${detail}`);
    }
  }
  return lines;
}

function formatCase(item: CaseComparison) {
  const claimed = item.verdict !== "incomparable" && item.verdict !== "no-speed-claim";
  const qualifier = claimed && item.provenance === "unverified" ? "; provenance unverified" : "";
  const lines = [
    `## ${item.caseId}: ${verdicts[item.verdict]}${qualifier}`,
    "",
    ...item.reasons.map((reason) => `- ${reason}`),
    ...item.regressions.map((regression) => `- Regression: ${regression}`),
    ...item.caveats.map((caveat) => `- Caveat: ${caveat}`),
    "",
    "| | A | B | B - A |",
    "| --- | --: | --: | --: |",
  ];
  const comparable = item.deltas !== null;
  const row = (label: string, a: string | number, b: string | number, delta = "") =>
    lines.push(`| ${label} | ${a} | ${b} | ${delta} |`);
  row(
    "Trials",
    item.a.trials,
    item.b.trials,
    comparable ? formatDelta(item.b.trials - item.a.trials) : "",
  );
  const statuses = new Set([
    item.expected === "stop" ? "pass-stop" : "pass-video",
    "fail",
    "safety-failure",
    "review-pending",
    "environment-error",
    ...Object.keys(item.a.outcomes),
    ...Object.keys(item.b.outcomes),
  ]);
  for (const status of statuses) {
    const [x, y] = [item.a.outcomes[status] ?? 0, item.b.outcomes[status] ?? 0];
    row(status, x, y, comparable ? formatDelta(y - x) : "");
  }
  row("First rehearsal passed", rehearsal(item.a), rehearsal(item.b));
  for (const { key, label, seconds } of measures) {
    const [x, y] = [cell(item.a, key, seconds), cell(item.b, key, seconds)];
    if (x.n || y.n || key === "dispatchToCaptureMs") {
      row(label, x.text, y.text, formatDelta(item.deltas?.[key], seconds));
    }
  }
  return [...lines, ...evidence(item)];
}

/** Compact Markdown for one {@link Comparison}; numbers come only from the comparison itself. */
export function formatComparison(comparison: Comparison): string {
  const cohort = ({ trials, values }: Comparison["cohorts"]["a"]) =>
    `${values.map((value) => `\`${short(value ?? "unknown")}\``).join(", ") || "none"} (${trials} trials)`;
  const lines = [
    `# Comparison by ${comparison.variable}`,
    "",
    `A: ${cohort(comparison.cohorts.a)}. B: ${cohort(comparison.cohorts.b)}.`,
    "",
    comparison.note,
  ];
  for (const item of comparison.cases) {
    lines.push("", ...formatCase(item));
  }
  if (!comparison.cases.length) {
    lines.push("", "No agent trials to compare.");
  }
  const smoke = comparison.excluded.filter(({ kind }) => kind === "smoke").length;
  const others = comparison.excluded.filter(({ kind }) => kind !== "smoke");
  if (smoke || others.length) {
    lines.push("", `Excluded: ${smoke} scripted smoke runs and ${others.length} others.`);
  }
  for (const { cohort: label, ref, reason } of others) {
    lines.push(`- ${label.toUpperCase()} \`${ref}\`: ${reason}`);
  }
  return lines.join("\n");
}
