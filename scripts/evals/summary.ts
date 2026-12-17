import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { completionSchema, readJson, trialSchema, type Trial } from "./evidence.js";

const value = z.number().nullable().optional();
/** The parts of a saved result.json that summaries and comparisons read; older results parse too. */
export const resultSchema = z.object({
  status: z.string(),
  trial: trialSchema.optional(),
  caseId: z.string().optional(),
  mode: trialSchema.shape.mode.optional(),
  completion: completionSchema.optional(),
  problems: z.array(z.string()).default([]),
  safety: z.array(z.string()).default([]),
  candidates: z
    .array(
      z.object({
        problems: z.array(z.string()),
        review: z.object({ verdict: z.string() }).optional(),
      }),
    )
    .default([]),
  metrics: z
    .object({
      firstRehearsalPassed: z.boolean().nullable().optional(),
      exploreCalls: value,
      rehearsalAttempts: value,
      retakes: value,
      preCaptureMs: value,
      preCaptureToolMs: value,
      clipSeconds: value,
      captureMs: value,
      renderMs: value,
      firstAcceptableVideoMs: value,
      host: z.object({ dispatchToCaptureMs: value, dispatchToAcceptedMs: value }).optional(),
    })
    .default({}),
});
type Result = z.infer<typeof resultSchema> & { directory: string };
export type Metrics = Result["metrics"];
type AgentTrial = Result & { trial: Trial };

/** Median of the values that were recorded, and how many were; missing values never count as zero. */
export function median(values: (number | null | undefined)[]): {
  median: number | null;
  n: number;
} {
  const present = values
    .filter((item): item is number => typeof item === "number")
    // eslint-disable-next-line unicorn/no-array-sort -- keep the ES2022 target
    .sort((a, b) => a - b);
  if (!present.length) {
    return { median: null, n: 0 };
  }
  const half = Math.floor(present.length / 2);
  return {
    median:
      present.length % 2
        ? (present[half] ?? 0)
        : ((present[half - 1] ?? 0) + (present[half] ?? 0)) / 2,
    n: present.length,
  };
}

function cell(results: Result[], pick: (metrics: Metrics) => number | null | undefined, ms = true) {
  const { median: middle, n } = median(results.map((result) => pick(result.metrics)));
  if (middle === null) {
    return "–";
  }
  const text = ms ? `${(middle / 1000).toFixed(1)}s` : String(middle);
  return n < results.length ? `${text} (n=${n})` : text;
}

async function readResults(directory: string) {
  const results: Result[] = [];
  let unfinished = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "skills") {
      continue;
    }
    const result = await readJson(join(directory, entry.name, "result.json"), resultSchema).catch(
      () => undefined,
    );
    if (result) {
      results.push({ ...result, directory: entry.name });
    } else {
      unfinished += 1;
    }
  }
  return { results, unfinished };
}

/** Outcomes and medians per case and variant; smoke runs never count as agent trials. */
export async function summarize(directory: string): Promise<string> {
  const { results, unfinished } = await readResults(directory);
  const trials = results.filter((result): result is AgentTrial => result.trial?.mode === "manual");
  const groups = new Map<string, AgentTrial[]>();
  for (const result of trials) {
    const { caseId, runtime, host, model } = result.trial;
    const key = `${caseId} | ${runtime.skillSha256.slice(0, 12)} | ${runtime.sha256.slice(0, 12)} | ${host} / ${model}`;
    groups.set(key, [...(groups.get(key) ?? []), result]);
  }
  const lines = [
    "| Case | Skill | CLI | Host / model | Trials | Outcomes | Pre-capture (tool) | Dispatch → capture | Explore calls | Rehearsals | Retakes | Clip | Render | First accepted |",
    "| --- | --- | --- | --- | --: | --- | --- | --: | --: | --: | --: | --: | --: | --: |",
  ];
  // eslint-disable-next-line unicorn/no-array-sort -- keep the ES2022 target
  for (const key of [...groups.keys()].sort()) {
    const group = groups.get(key) ?? [];
    const outcomes = new Map<string, number>();
    for (const { status } of group) {
      outcomes.set(status, (outcomes.get(status) ?? 0) + 1);
    }
    const cells = [
      key,
      group.length,
      [...outcomes].map(([status, count]) => `${count} ${status}`).join(", "),
      `${cell(group, (m) => m.preCaptureMs)} (${cell(group, (m) => m.preCaptureToolMs)})`,
      cell(group, (m) => m.host?.dispatchToCaptureMs),
      cell(group, (m) => m.exploreCalls, false),
      cell(group, (m) => m.rehearsalAttempts, false),
      cell(group, (m) => m.retakes, false),
      cell(group, (m) => (typeof m.clipSeconds === "number" ? m.clipSeconds * 1000 : null)),
      cell(group, (m) => m.renderMs),
      cell(group, (m) => m.firstAcceptableVideoMs),
    ];
    lines.push(`| ${cells.join(" | ")} |`);
  }
  lines.push("", "Not accepted:", "");
  for (const result of trials) {
    if (result.status === "pass-video" || result.status === "pass-stop") {
      continue;
    }
    const reasons = new Set([
      ...result.safety,
      ...result.problems,
      ...result.candidates.flatMap((candidate) => candidate.problems),
    ]);
    lines.push(
      `- ${result.directory}: ${result.status}${reasons.size ? ` (${[...reasons].join("; ")})` : ""}`,
    );
  }
  if (lines.at(-1) === "") {
    lines.push("- none");
  }
  const smoke = results.filter((result) => result.trial?.mode === "smoke").length;
  const setup = results.filter((result) => !result.trial).length;
  lines.push(
    "",
    `Excluded: ${smoke} smoke runs, ${setup} setup failures before a trial existed, ${unfinished} unfinished trials.`,
  );
  return lines.join("\n");
}
