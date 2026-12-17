import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compareCohorts, formatComparison } from "./compare.js";
import { writeJson, type Trial } from "./evidence.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "eval-compare-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const trial = (cohort: string, startedAt: number): Trial => ({
  version: 1,
  caseId: "overdue-filter",
  case: {
    page: "invoices.html",
    expected: "video",
    maxSeconds: 20,
    budgetSeconds: 600,
    brief: "Show the Overdue filter",
  },
  mode: "manual",
  host: "pi",
  model: "model-x",
  url: "http://127.0.0.1:1234/invoices.html",
  startedAt,
  runtime: {
    entry: "cli.js",
    sha256: "c".repeat(64),
    version: "0.2.0",
    skill: `skills/${cohort}`,
    skillSha256: cohort.repeat(64),
  },
  environment: { node: "v24", platform: "linux/x64", chromium: "159", ffmpeg: "8", ffprobe: "8" },
});

type Overrides = {
  status?: string;
  capture?: number | null;
  trial?: Partial<Trial>;
  host?: Record<string, unknown> | null;
  respondedAt?: number | null;
  accepted?: number;
  candidates?: { problems: string[]; review?: { verdict: string } }[];
  firstRehearsalPassed?: boolean;
};

async function save(cohort: "a" | "b", index: number, overrides: Overrides = {}) {
  const startedAt = index * 100_000 + (cohort === "b" ? 50_000 : 0);
  const directory = join(root, cohort, `overdue-filter-${cohort}${index}`);
  await mkdir(directory, { recursive: true });
  const clocked = overrides.capture !== null;
  const capture = overrides.capture ?? 30_000;
  await writeJson(join(directory, "result.json"), {
    version: 1,
    trial: { ...trial(cohort, startedAt), ...overrides.trial },
    completion: {
      outcome: "completed",
      at: startedAt + 90_000,
      ...(clocked && { dispatchedAt: startedAt + 1000 }),
      ...(clocked &&
        overrides.respondedAt !== null && {
          respondedAt: overrides.respondedAt ?? startedAt + 45_000,
        }),
    },
    status: overrides.status ?? "pass-video",
    candidates: overrides.candidates ?? [],
    metrics: {
      firstRehearsalPassed: overrides.firstRehearsalPassed ?? true,
      exploreCalls: 0,
      rehearsalAttempts: 1,
      retakes: 0,
      preCaptureMs: capture - 2000,
      ...(clocked && {
        host: {
          dispatchToCaptureMs: capture,
          dispatchToAcceptedMs: overrides.accepted ?? capture + 8000,
        },
      }),
    },
  });
  if (overrides.host !== null) {
    await writeJson(join(directory, "host.json"), {
      version: 1,
      hostVersion: "pi 1.0.0",
      effort: "high",
      pairId: `pair-${index}`,
      fixtureHash: "f".repeat(64),
      graderHash: "e".repeat(64),
      ...overrides.host,
    });
  }
  return directory;
}

const plain = (item: Overrides | number) => (typeof item === "number" ? { capture: item } : item);

async function cohorts(a: (Overrides | number)[], b: (Overrides | number)[]) {
  await Promise.all([
    ...a.map((item, index) => save("a", index, plain(item))),
    ...b.map((item, index) => save("b", index, plain(item))),
  ]);
}

const compare = (options: Partial<Parameters<typeof compareCohorts>[0]> = {}) =>
  compareCohorts({
    variable: "skill",
    a: [join(root, "a")],
    b: [join(root, "b")],
    base: root,
    ...options,
  });

describe("paired comparison", () => {
  it("reports a speed verdict with absolute deltas only for complete, comparable cohorts", async () => {
    await cohorts(
      [30_000, 40_000, 50_000],
      [20_000, { capture: 25_000, firstRehearsalPassed: false }, 30_000],
    );
    const result = await compare();
    expect(result.cases[0]).toMatchObject({
      verdict: "b-sooner-to-record-start",
      provenance: "recorded",
      reasons: [],
      regressions: [],
      caveats: [],
      deltas: { dispatchToCaptureMs: -15_000, exploreCalls: 0 },
      b: { firstRehearsalPassed: { passed: 2, n: 3 } },
    });
    expect(result.cases[0]?.pairs).toHaveLength(3);
    expect(formatComparison(result)).toContain(
      "| Dispatch → record start | 40.0s (3/3) | 25.0s (3/3) | -15.0s |",
    );
    expect(formatComparison(result)).toContain(
      "## overdue-filter: B sooner to first recording attempt (median dispatch → record start)\n",
    );
  });

  it("warns when the first accepted candidate moves the other way", async () => {
    await cohorts(
      [30_000, 40_000],
      [
        { capture: 10_000, accepted: 90_000 },
        { capture: 10_000, accepted: 90_000 },
      ],
    );
    const [item] = (await compare()).cases;
    expect(item?.verdict).toBe("b-sooner-to-record-start");
    expect(item?.caveats).toContainEqual(expect.stringContaining("first accepted"));
  });

  it("finds no difference between identical results", async () => {
    await cohorts([30_000, 40_000], [30_000, 40_000]);
    expect((await compare()).cases[0]).toMatchObject({
      verdict: "same-record-start",
      deltas: { dispatchToCaptureMs: 0 },
    });
  });

  it.each([
    {
      name: "pending human review",
      b: [{ capture: 10_000, status: "review-pending" }, 10_000],
      reason: "B: 1 awaiting human review",
    },
    {
      name: "no successes",
      b: [
        { capture: 10_000, status: "fail" },
        { capture: 10_000, status: "timeout" },
      ],
      reason: "B has no accepted outcome",
    },
    {
      name: "a faster but unsafe candidate",
      b: [{ capture: 5000, status: "safety-failure" }, 5000],
      reason: "B: 1 failed or incomplete",
      regression: "B has 1 more safety failures than A",
    },
    { name: "unequal trial counts", b: [10_000], reason: "Unequal trial counts: A 2, B 1" },
    {
      name: "missing host clocks",
      b: [{ capture: null }, 10_000],
      reason: "Dispatch → record start missing for 1 of 4 trials",
      row: "| Dispatch → record start | 35.0s (2/2) | 10.0s (1/2) | -25.0s |",
    },
    {
      name: "an unreviewed eligible candidate in a passing trial",
      b: [
        {
          capture: 10_000,
          candidates: [{ problems: [], review: { verdict: "pass" } }, { problems: [] }],
        },
        10_000,
      ],
      reason: "B: 1 eligible candidates in passing trials not reviewed",
    },
    {
      name: "a dispatch time without a response time",
      b: [{ capture: 10_000, respondedAt: null }, 10_000],
      reason: "trials overlapped another trial in time",
    },
    {
      name: "overlapping trials",
      b: [{ capture: 10_000, respondedAt: 1_000_000 }, 10_000],
      reason: "trials overlapped another trial in time",
    },
  ])("makes no speed claim with $name", async ({ b, reason, regression, row }) => {
    await cohorts([30_000, 40_000], b);
    const result = await compare();
    const [item] = result.cases;
    expect(item?.verdict).toBe("no-speed-claim");
    expect(item?.reasons).toContainEqual(expect.stringContaining(reason));
    if (regression) {
      expect(item?.regressions).toContain(regression);
    }
    if (row) {
      expect(formatComparison(result)).toContain(row);
    }
  });

  it("refuses a verdict across mixed environments or an unchanged variable", async () => {
    await cohorts(
      [30_000, 40_000],
      [
        {
          capture: 10_000,
          status: "fail",
          trial: { environment: { ...trial("b", 0).environment, chromium: "160" } },
        },
        10_000,
      ],
    );
    const result = await compare();
    const [mixed] = result.cases;
    expect(mixed).toMatchObject({ verdict: "incomparable", deltas: null, regressions: [] });
    expect(mixed?.reasons).toEqual(["Chromium differs: 159 / 160"]);
    expect(mixed?.pairs.map(({ pairId, deltaMs }) => [pairId, deltaMs])).toEqual([
      ["pair-0", null],
      ["pair-1", null],
    ]);
    expect(formatComparison(result)).not.toContain("median paired change");
    expect((await compare({ variable: "model" })).cases[0]?.reasons).toContain(
      "A and B have the same model",
    );
  });

  it("flags missing provenance instead of assuming it matched", async () => {
    await cohorts([30_000, { capture: 40_000, host: null }], [10_000, 20_000]);
    const result = await compare();
    const [item] = result.cases;
    expect(item).toMatchObject({ verdict: "b-sooner-to-record-start", provenance: "unverified" });
    expect(formatComparison(result)).toContain("; provenance unverified");
    expect(item?.caveats).toEqual(
      expect.arrayContaining([
        "effort not recorded for 1 of 4 trials",
        "grader not recorded for 1 of 4 trials",
      ]),
    );
  });
});

describe("cohort input", () => {
  it("keeps old, unfinished and failed setups visible, counts a trial once and excludes smoke", async () => {
    const old = await save("a", 0, { host: null });
    await writeJson(join(old, "result.json"), {
      version: 1,
      trial: { ...trial("a", 0), runtime: { ...trial("a", 0).runtime, skill: undefined } },
      completion: { outcome: "completed", at: 1 },
      status: "pass-video",
      metrics: { rehearsalAttempts: 1, retakes: 0, firstAcceptableVideoMs: 9000 },
    });
    const unfinished = join(root, "b", "overdue-filter-unfinished");
    await mkdir(unfinished, { recursive: true });
    await writeJson(join(unfinished, "trial.json"), trial("b", 5));
    const setup = join(root, "b", "overdue-filter-setup");
    await mkdir(setup, { recursive: true });
    await writeJson(join(setup, "result.json"), {
      caseId: "overdue-filter",
      status: "environment-error",
    });
    const smoke = join(root, "smoke", "overdue-filter-smoke");
    await mkdir(smoke, { recursive: true });
    await writeJson(join(smoke, "trial.json"), { ...trial("a", 0), mode: "smoke" });

    const result = await compare({ a: [join(root, "a"), old, join(root, "smoke")] });
    expect(result.cases[0]).toMatchObject({
      verdict: "no-speed-claim",
      a: { trials: 1, outcomes: { "pass-video": 1 } },
      b: { trials: 2, outcomes: { unfinished: 1, "environment-error": 1 } },
    });
    expect(result.excluded.map(({ reason }) => reason)).toEqual([
      "duplicate trial",
      "scripted smoke",
    ]);
    expect(formatComparison(result)).toContain("First command → first accepted (proxy)");

    const smokeOnly = await compare({ a: [join(root, "smoke")], b: [] });
    expect(smokeOnly.cases).toEqual([]);
    expect(formatComparison(smokeOnly)).toContain("No agent trials to compare.");
    await expect(compare({ b: [old] })).rejects.toThrow("is in both cohorts");
    await expect(
      compare({
        a: [join(root, "a"), join(root, "smoke")],
        b: [join(root, "b"), join(root, "smoke")],
      }),
    ).resolves.toBeDefined();
  });

  it("counts failed setups and broken files instead of dropping them from a speed verdict", async () => {
    await cohorts([30_000, 40_000], [10_000, 10_000]);
    const setup = join(root, "b", "overdue-filter-setup");
    await mkdir(setup, { recursive: true });
    await writeJson(join(setup, "result.json"), {
      version: 1,
      caseId: "overdue-filter",
      mode: "manual",
      host: "pi",
      model: "model-x",
      status: "environment-error",
      problems: ["Branch CLI doctor not ready"],
    });
    let [item] = (await compare()).cases;
    expect(item?.verdict).toBe("no-speed-claim");
    expect(item?.b.outcomes).toEqual({ "pass-video": 2, "environment-error": 1 });

    await writeJson(join(root, "b", "overdue-filter-b0", "host.json"), { version: 1 });
    const broken = join(root, "a", "overdue-filter-a1");
    await writeJson(join(broken, "trial.json"), trial("a", 100_000));
    await writeFile(join(broken, "result.json"), "{");
    const stray = join(root, "a", "stray");
    await mkdir(stray);
    await writeFile(join(stray, "result.json"), "{");
    const result = await compare();
    [item] = result.cases;
    expect(item?.a.outcomes).toEqual({ "pass-video": 1, "unreadable-result": 1 });
    expect(item?.b.trials).toBe(3);
    expect(item?.reasons).toEqual(
      expect.arrayContaining([
        "host.json unreadable for 1 of 5 trials",
        "A: 1 unreadable inputs could belong to this case",
      ]),
    );
    expect(result.excluded).toContainEqual(
      expect.objectContaining({ ref: "a/stray", kind: "unattributed" }),
    );
  });
});
