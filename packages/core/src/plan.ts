import { z } from "zod";
import { viewportSchema } from "./recording.js";

/** A container that narrows a target, such as a dialog, a named region, or the banner. */
export const scopeSchema = z.strictObject({
  role: z.string().min(1),
  name: z.string().min(1).optional(),
});

/**
 * A durable, replayable way to find one element. Never contains a temporary `ref`.
 * `role` plus `name` matches the exact accessible name, `level` a heading's
 * level, and `name` alone matches text. `within` scopes the match to a
 * container. A `selector` stands alone.
 */
export const targetSchema = z
  .strictObject({
    role: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    level: z.number().int().positive().optional(),
    selector: z.string().min(1).optional(),
    within: scopeSchema.optional(),
  })
  .refine((target) => target.role ?? target.name ?? target.selector, {
    message: "A target must include role, name, or selector",
  })
  .refine((target) => target.level === undefined || target.role === "heading", {
    message: "level applies only to role heading",
    path: ["level"],
  })
  .refine((target) => !target.selector || Object.keys(target).length === 1, {
    message: "selector cannot be combined with role, name, level, or within",
  });

export type Target = z.infer<typeof targetSchema>;

/** A short human description such as `button "Save" in dialog "Settings"`. */
export function describeTarget(target: Target): string {
  const self =
    target.selector ??
    [target.role, target.name && `"${target.name}"`, target.level && `[level=${target.level}]`]
      .filter(Boolean)
      .join(" ");
  return target.within ? `${self} in ${describeTarget(target.within)}` : self;
}

/** Conditions that must all hold after a step runs. */
export const expectSchema = z
  .strictObject({
    url: z.string().min(1).optional(),
    visible: targetSchema.optional(),
    timeoutMs: z.number().int().positive().optional(),
  })
  .refine((expect) => expect.url !== undefined || expect.visible !== undefined, {
    message: "expect must check url or visible",
  });

export type Expect = z.infer<typeof expectSchema>;

const planActionVariants = [
  z.strictObject({ type: z.literal("navigate"), url: z.string().min(1) }),
  z.strictObject({ type: z.literal("click"), target: targetSchema }),
  z.strictObject({ type: z.literal("fill"), target: targetSchema, value: z.string() }),
  z.strictObject({
    type: z.literal("press"),
    key: z.string().min(1),
    target: targetSchema.optional(),
  }),
  z.strictObject({ type: z.literal("select"), target: targetSchema, value: z.string() }),
  z
    .strictObject({
      type: z.literal("scroll"),
      deltaY: z.number().finite().optional(),
      deltaX: z.number().finite().optional(),
      /** Scroll until this target is near the top of the viewport. */
      to: targetSchema.optional(),
    })
    .refine(
      (step) =>
        (step.to === undefined) !== (step.deltaY === undefined && step.deltaX === undefined),
      {
        message: "A scroll takes either deltaY (and deltaX) or to",
      },
    ),
  z.strictObject({ type: z.literal("hold"), durationMs: z.number().finite().nonnegative() }),
] as const;

/** A target-based action, used by plans and verification. */
export const planActionSchema = z.discriminatedUnion("type", planActionVariants);
export type PlanAction = z.infer<typeof planActionSchema>;

const stepMeta = {
  purpose: z.string().min(1).optional(),
  expect: expectSchema.optional(),
};

export const planStepSchema = z.discriminatedUnion("type", [
  planActionVariants[0].extend(stepMeta),
  planActionVariants[1].extend(stepMeta),
  planActionVariants[2].extend(stepMeta),
  planActionVariants[3].extend(stepMeta),
  planActionVariants[4].extend(stepMeta),
  planActionVariants[5].extend(stepMeta),
  planActionVariants[6].extend(stepMeta),
] as const);
export type PlanStep = z.infer<typeof planStepSchema>;

/** A ref-based action, valid only against the current observation. */
export const explorationActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("navigate"), url: z.string().min(1) }),
  z.object({
    type: z.literal("click"),
    observationId: z.string().min(1),
    ref: z.string().min(1),
  }),
  z.object({
    type: z.literal("fill"),
    observationId: z.string().min(1),
    ref: z.string().min(1),
    value: z.string(),
  }),
  z.object({
    type: z.literal("press"),
    key: z.string().min(1),
    observationId: z.string().min(1).optional(),
    ref: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("select"),
    observationId: z.string().min(1),
    ref: z.string().min(1),
    value: z.string(),
  }),
  z.object({
    type: z.literal("scroll"),
    deltaY: z.number().finite(),
    deltaX: z.number().finite().optional(),
  }),
  z.object({ type: z.literal("hold"), durationMs: z.number().finite().nonnegative() }),
] as const);

export type ExplorationAction = z.infer<typeof explorationActionSchema>;

export const actionSchema = z.union([planActionSchema, explorationActionSchema]);
export type Action = z.infer<typeof actionSchema>;

export const planSchema = z.strictObject({
  version: z.literal(1),
  name: z.string().min(1),
  goal: z.string().min(1),
  target: z.strictObject({
    baseUrl: z.url(),
    /** Origins besides the base URL's that top-level navigation may reach. */
    allowedOrigins: z.array(z.url()).optional(),
  }),
  viewport: viewportSchema,
  constraints: z
    .never({
      error:
        "never enforced, so no longer accepted; remove it. Redirects can leave allowed origins and background requests can change data. Use demo data.",
    })
    .optional(),
  steps: z.array(planStepSchema).min(1),
});

export type Plan = z.infer<typeof planSchema>;

/** Parses a plan, naming each problem by its path, such as `steps[2].expect`. */
export function parsePlan(input: unknown): Plan {
  const parsed = planSchema.safeParse(input);
  if (parsed.success) {
    return parsed.data;
  }
  const problems = parsed.error.issues.map((issue) =>
    issue.path.length > 0 ? `${z.core.toDotPath(issue.path)}: ${issue.message}` : issue.message,
  );
  throw new Error(`Invalid plan:\n  - ${problems.join("\n  - ")}`);
}

export function planOrigins(plan: Plan): string[] {
  const urls = [plan.target.baseUrl, ...(plan.target.allowedOrigins ?? [])];
  return [...new Set(urls.map((url) => new URL(url).origin))];
}
