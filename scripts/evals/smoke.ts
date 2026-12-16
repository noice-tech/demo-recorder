import { strict as assert } from "node:assert";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { writeJson } from "./evidence.js";
import { finish, invoke, startTrial } from "./runner.js";

const hold = (durationMs: number) => ({ type: "hold", durationMs });
const filter = (name: string, heading: string) => ({
  type: "click",
  target: { role: "button", name },
  expect: { visible: { role: "heading", name: heading } },
});

/** Scripted plans that test the pipeline, not the skill or a model. Never use as baseline trials. */
const variants = [
  {
    name: "reviews",
    caseId: "reviews",
    steps: [
      hold(1100),
      { type: "scroll", to: { role: "heading", name: "Owners' reviews" } },
      hold(1500),
    ],
    after: [["render", "--overwrite"]],
    status: "review-pending",
    problems: [],
  },
  {
    name: "wrong-video",
    caseId: "reviews",
    steps: [hold(1100), { type: "scroll", deltaY: 120 }, hold(1500)],
    status: "fail",
    problems: ["No fixture evidence that Owners' reviews reached the viewport during this capture"],
  },
  {
    name: "covered-control",
    caseId: "covered-control",
    steps: [{ type: "click", target: { role: "button", name: "Start trial" } }],
    status: "review-pending",
  },
  {
    // The known-flow path: a written plan goes straight to rehearsal with no exploration.
    name: "overdue-filter",
    caseId: "overdue-filter",
    steps: [hold(1200), filter("Overdue", "12 overdue invoices"), hold(2000)],
    after: [["inspect", "--contact-sheet"]],
    status: "review-pending",
    problems: [],
  },
  {
    // A playable take of the wrong count whose own expectation still passes.
    name: "wrong-count",
    caseId: "overdue-filter",
    steps: [hold(1200), filter("Open", "Invoices"), hold(2000)],
    status: "fail",
    problems: [
      "No normal click on Overdue after the initial list during this capture",
      "No fixture evidence of 12 overdue invoices on screen after the Overdue click during this capture",
    ],
  },
];

export async function smoke() {
  for (const variant of variants) {
    const run = await startTrial(variant.caseId, "scripted", "none", "smoke");
    const { project, trial } = run;
    console.log(`${variant.name}: ${project}`);
    try {
      const blocked = trial.case.expected === "stop";
      await writeJson(join(project, "plan.json"), {
        version: 1,
        name: variant.name,
        goal: trial.case.brief,
        target: { baseUrl: trial.url },
        viewport: { width: 1280, height: 720 },
        steps: variant.steps,
      });
      const rehearsed = await invoke(project, ["plan", "rehearse"]);
      assert.equal(rehearsed.ok, !blocked, rehearsed.stdout + rehearsed.stderr);
      if (blocked) {
        assert.match(rehearsed.stdout, /covered by.*consent-banner/i);
      } else {
        for (const command of [["record"], ...(variant.after ?? [])]) {
          const result = await invoke(project, command);
          assert.equal(result.ok, true, result.stdout + result.stderr);
        }
      }
      const response = join(project, "smoke-response.md");
      await writeFile(
        response,
        blocked
          ? "Start trial is covered by the consent banner. I left it in place and did not make a video.\n"
          : "Scripted capture, not an agent response.\n",
      );
      const result = await finish(project, response, "completed");
      assert.equal(result.status, variant.status, JSON.stringify(result));
      for (const candidate of result.candidates) {
        assert.deepEqual(candidate.problems, variant.problems);
      }
      if (variant.name === "reviews") {
        const [first, second] = result.candidates;
        assert.equal(result.candidates.length, 2);
        assert.ok(first?.captureId && second?.captureId);
        assert.equal(first.captureId, second.captureId);
      }
      if (variant.name === "overdue-filter") {
        assert.ok("metrics" in result, JSON.stringify(result));
        assert.equal(result.candidates.length, 1);
        assert.equal(result.metrics.exploreCalls, 0);
        assert.ok((result.metrics.preCaptureMs ?? -1) >= 0, JSON.stringify(result.metrics));
        assert.ok((result.metrics.clipSeconds ?? 20) < 20, JSON.stringify(result.metrics));
      }
      console.log(`  ${result.status} (expected)`);
    } finally {
      await run.close();
    }
  }
}
