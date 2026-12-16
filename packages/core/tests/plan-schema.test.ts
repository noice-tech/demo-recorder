import { describe, expect, it } from "vitest";
import { parsePlan, planSchema, planStepSchema } from "../src/index.js";

const valid = {
  version: 1 as const,
  name: "signup-flow",
  goal: "Show a new user signing up",
  target: { baseUrl: "https://app.example.com/" },
  viewport: { width: 1440, height: 900 },
  steps: [
    {
      type: "click" as const,
      target: { role: "link", name: "Sign up" },
      purpose: "open signup",
      expect: {
        url: "/signup",
        visible: { role: "heading", name: "Create account" },
        timeoutMs: 5000,
      },
    },
    { type: "hold" as const, durationMs: 1200 },
  ],
};

/** The plan's problems, or "" when it parses. */
function problemsWith(change: object): string {
  try {
    parsePlan({ ...valid, ...change });
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

const click = (target: object, check?: object) => ({
  steps: [{ type: "click", target, ...(check ? { expect: check } : {}) }],
});

describe("planSchema", () => {
  it("accepts a plan whose steps use durable targets", () => {
    expect(planSchema.parse(valid)).toEqual(valid);
  });

  it("rejects a plan step that carries an observation ref", () => {
    expect(
      planSchema.safeParse({
        ...valid,
        steps: [{ type: "click", observationId: "obs-0001", ref: "e12" }],
      }).success,
    ).toBe(false);
  });

  it("rejects an empty step list", () => {
    expect(planSchema.safeParse({ ...valid, steps: [] }).success).toBe(false);
  });

  it("requires a goal, an entry target, and a viewport", () => {
    const { goal: _goal, ...withoutGoal } = valid;
    expect(planSchema.safeParse(withoutGoal).success).toBe(false);
    expect(planSchema.safeParse({ ...valid, target: {} }).success).toBe(false);
    expect(planSchema.safeParse({ ...valid, viewport: { width: 0, height: 900 } }).success).toBe(
      false,
    );
  });

  it("rejects an unknown step type", () => {
    expect(planSchema.safeParse({ ...valid, steps: [{ type: "assert-visible" }] }).success).toBe(
      false,
    );
  });

  it("requires fill and select steps to carry a value", () => {
    expect(planStepSchema.safeParse({ type: "fill", target: { role: "textbox" } }).success).toBe(
      false,
    );
    expect(
      planStepSchema.safeParse({
        type: "select",
        target: { role: "combobox" },
        value: "pro",
      }).success,
    ).toBe(true);
  });

  it("accepts each target form the runner honors, and checks of url, visible, or both", () => {
    const heading = { role: "heading", name: "Specs" };
    for (const change of [
      click({ name: "Saved" }, { url: "/saved" }),
      click({ role: "dialog" }, { visible: heading }),
      click({ selector: "button.more" }, { url: "/more", visible: heading, timeoutMs: 500 }),
      click({ ...heading, level: 2 }, { visible: { role: "heading", level: 1 } }),
      click({ role: "link", name: "Plans", within: { role: "banner" } }),
      click({ name: "Choose plan", within: { role: "region", name: "Pro plan" } }),
    ]) {
      expect(problemsWith(change)).toBe("");
    }
  });

  it("rejects what the runner would ignore, naming each problem by its path", () => {
    const save = { role: "button", name: "Save" };
    for (const [change, path] of [
      [click(save, { url: "/saved", visble: save }), "steps[0].expect"],
      [click(save, {}), "steps[0].expect"],
      [click(save, { timeoutMs: 2000 }), "steps[0].expect"],
      [click({ ...save, lvl: 2 }), "steps[0].target"],
      [click({ ...save, selector: "button.save" }), "steps[0].target"],
      [click({ selector: "nav a", within: { role: "banner" } }), "steps[0].target"],
      [click({ ...save, level: 2 }), "steps[0].target.level"],
      [click({ role: "heading", level: 0 }), "steps[0].target.level"],
      [click({ role: "heading", level: "2" }), "steps[0].target.level"],
      [click({ ...save, within: { role: "dialog", label: "Settings" } }), "steps[0].target.within"],
      [{ target: { baseUrl: valid.target.baseUrl, allowedOrigin: [] } }, "target"],
      [
        {
          steps: [
            { type: "fill", target: { role: "textbox", nmae: "Password" }, value: "hunter2" },
          ],
        },
        "steps[0].target",
      ],
    ] as const) {
      const problems = problemsWith(change);
      expect(problems, JSON.stringify(change)).toContain(`\n  - ${path}: `);
      expect(problems).not.toContain("hunter2");
    }
  });

  it("tells old plans to drop constraints, which nothing enforced", () => {
    const problems = problemsWith({ constraints: { submitForms: false, modifyData: false } });
    expect(problems).toContain("\n  - constraints: ");
    expect(problems).toContain("remove it");
  });
});
