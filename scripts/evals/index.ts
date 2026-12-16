import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { message } from "./evidence.js";
import { finish, invoke, review, startTrial } from "./runner.js";
import { smoke } from "./smoke.js";
import { summarize } from "./summary.js";

const usage = `pnpm eval:demo start <case> <host> <model> [skill-dir]
pnpm eval:demo cli <trial-dir> <demo-recorder command and flags>
pnpm eval:demo finish <trial-dir> <response-file> [completed|agent-error|timeout|environment-error] [--dispatched-at <ISO time>] [--responded-at <ISO time>]
pnpm eval:demo review <trial-dir> <candidate-id|stop> <pass|fail> <note>
pnpm eval:demo summary [evals-dir]
pnpm eval:demo smoke`;

async function start([caseId, host, model, skill, ...rest]: string[]) {
  if (!caseId || !host || !model || rest.length) {
    throw new Error(usage);
  }
  const run = await startTrial(caseId, host, model, "manual", skill && resolve(skill));
  console.log(
    `Trial: ${run.project}\nAgent handoff: ${run.project}/brief.md\nLeave this terminal running until the agent is done. Ctrl+C stops the fixture.`,
  );
  const stop = () => {
    void run.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

/** Host transcript times, never estimates: omit a flag when the host did not record it. */
function hostTime(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const time = Date.parse(value);
  if (Number.isNaN(time) || !/(Z|[+-]\d\d:?\d\d)$/.test(value)) {
    throw new Error(`Not an ISO time with a time zone: ${value}`);
  }
  return time;
}

async function finishTrial(project: string, args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { "dispatched-at": { type: "string" }, "responded-at": { type: "string" } },
  });
  const [response, outcome = "completed", ...rest] = positionals;
  if (!response || rest.length) {
    throw new Error(usage);
  }
  const dispatchedAt = hostTime(values["dispatched-at"]);
  const respondedAt = hostTime(values["responded-at"]);
  return finish(project, response, outcome, {
    ...(dispatchedAt === undefined ? {} : { dispatchedAt }),
    ...(respondedAt === undefined ? {} : { respondedAt }),
  });
}

async function summary(dir: string | undefined) {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  console.log(await summarize(dir ? resolve(dir) : join(root, "recordings/evals")));
}

async function main([command, dir, ...args]: string[]) {
  if (command === "smoke" && !dir) {
    return smoke();
  }
  if (command === "summary" && args.length === 0) {
    return summary(dir);
  }
  if (!dir) {
    throw new Error(usage);
  }
  if (command === "start") {
    return start([dir, ...args]);
  }
  const project = resolve(dir);
  const [first, second, third] = args;
  if (!first) {
    throw new Error(usage);
  }
  if (command === "cli") {
    const result = await invoke(project, args);
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (command === "finish") {
    console.log(JSON.stringify(await finishTrial(project, args), null, 2));
    return;
  }
  if (command === "review" && second && third && args.length === 3) {
    console.log(JSON.stringify(await review(project, first, second, third), null, 2));
    return;
  }
  throw new Error(usage);
}

await main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(message(error));
  process.exitCode = 1;
});
