import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const cases: Record<string, { source: string; rules: string[] }> = {
  "vi-mock": {
    source: 'import { vi } from "vitest";\nvi.mock("x");',
    rules: ["no-module-mocking"],
  },
  "vi-computed": {
    source: 'import { vi } from "vitest";\nvi["doMock"]("x");',
    rules: ["no-module-mocking"],
  },
  "vi-alias": {
    source: 'import { vi as v } from "vitest";\nv.mock("x");',
    rules: ["no-module-mocking"],
  },
  "vitest-namespace": {
    source: 'import * as vitest from "vitest";\nvitest.vi.mock("x");',
    rules: ["no-module-mocking"],
  },
  "jest-set-mock": {
    source: 'import { jest } from "@jest/globals";\njest.setMock("x", {});',
    rules: ["no-module-mocking"],
  },
  "jest-global": { source: 'jest.mock("x");', rules: ["no-module-mocking"] },
  "vi-fn": { source: 'import { vi } from "vitest";\nvi.fn();', rules: [] },
  "local-vi": { source: 'const vi = { mock(_: string) {} };\nvi.mock("x");', rules: [] },
  "cast-unexplained": {
    source: "export const n = JSON.parse('1') as number;",
    rules: ["require-safety-comment-for-type-assertion"],
  },
  "cast-explained": {
    source: "// SAFETY: the literal is a number.\nexport const n = JSON.parse('1') as number;",
    rules: [],
  },
  "cast-widening": { source: "export const v = JSON.parse('1') as unknown;", rules: [] },
  "cast-chained": {
    source: "// SAFETY: test.\nexport const n = (1 as unknown) as string;",
    rules: ["no-chained-type-assertions"],
  },
  "comment-restating": {
    source: "// Two seconds.\nexport const hold = 2;",
    rules: ["no-comments"],
  },
  "comment-local-jsdoc": {
    source: "/** Two seconds. */\nconst hold = 2;\nexport default hold;",
    rules: ["no-comments"],
  },
  "comment-long-external": {
    source: `// EXTERNAL: ${"a trap explained at length ".repeat(4)}\nexport const hold = 2;`,
    rules: ["no-comments"],
  },
  "comment-kept": {
    source: [
      "#!/usr/bin/env node",
      "// Copyright 2026 Example",
      "// oxlint-disable-next-line no-debugger",
      "// EXTERNAL: Chrome drops the first frame after a context loss.",
      "// Based on: https://example.com/article",
      "/** JSDoc on an export stays. */",
      "export const size = 4;",
      "export type Props = {",
      "  /** JSDoc on a member of an exported type stays. */",
      "  level: number;",
      "};",
    ].join("\n"),
    rules: [],
  },
  "comment-slop": {
    source: "/** A seamless loop — see `showcase` in showcase.ts. */\nexport const loop = 1;",
    rules: ["unslop", "unslop"],
  },
};

describe("custom lint rules", () => {
  it("flag module mocking, unexplained casts, comments, and slop, and nothing else", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lint-rules-"));
    for (const [name, { source }] of Object.entries(cases)) {
      await writeFile(join(directory, `${name}.ts`), source);
    }

    const { stdout } = await promisify(execFile)(resolve("node_modules/.bin/oxlint"), [
      "-c",
      resolve(".oxlintrc.json"),
      "-f",
      "json",
      directory,
    ]).catch((error: { stdout: string }) => error);
    // SAFETY: oxlint's JSON reporter prints this shape.
    const { diagnostics } = JSON.parse(stdout) as {
      diagnostics: Array<{ filename: string; code: string }>;
    };

    const found = new Map(Object.keys(cases).map((name): [string, string[]] => [name, []]));
    for (const { filename, code } of diagnostics) {
      const rule = /^(?:anti-slop|comments)\((.*)\)$/.exec(code)?.[1];
      if (rule) {
        found.get(basename(filename, ".ts"))?.push(rule);
      }
    }
    expect(Object.fromEntries(found)).toEqual(
      Object.fromEntries(Object.entries(cases).map(([name, { rules }]) => [name, rules])),
    );
  });
});
