// Based on: https://github.com/noice-tech/banger-elements/tree/main/tools/oxlint/comments
import { defineRule, eslintCompatPlugin } from "@oxlint/plugins";

import type { Comment, ESTree, SourceCode } from "@oxlint/plugins";

const ALLOWED = [
  /^\s*(?:eslint-disable|eslint-enable|oxlint-disable|oxlint-enable|@ts-expect-error|@ts-ignore|@ts-nocheck|prettier-ignore|oxfmt-ignore|[#@]__PURE__|\/\s*<reference\s)/u,
  /^\s*(?:EXTERNAL|SAFETY):[^\n]{1,100}$/u,
  /\bCopyright\b|SPDX-License-Identifier|@license\b|^\s*(?:Auto-)?[Gg]enerated by\b/u,
  /^\s*(?:[A-Za-z][\w ]{0,30}:\s*)?https?:\/\/\S+\s*$/u,
];

const EXPORTS = new Set(["ExportDefaultDeclaration", "ExportNamedDeclaration"]);
const MEMBERS = new Set([
  "MethodDefinition",
  "Property",
  "PropertyDefinition",
  "TSEnumMember",
  "TSMethodSignature",
  "TSPropertySignature",
]);
const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionDeclaration", "FunctionExpression"]);

function insideExport(member: ESTree.Node): boolean {
  for (let node: ESTree.Node | null = member.parent; node; node = node.parent) {
    if (EXPORTS.has(node.type)) {
      return true;
    }
    if (FUNCTIONS.has(node.type)) {
      return false;
    }
  }
  return false;
}

function documentsExport(sourceCode: SourceCode, comment: Comment): boolean {
  if (comment.type !== "Block" || !comment.value.startsWith("*")) {
    return false;
  }
  const index = sourceCode.text.slice(comment.end).search(/\S/u) + comment.end;
  for (
    let node = sourceCode.getNodeByRangeIndex(index);
    node?.start === index;
    node = node.parent
  ) {
    if (EXPORTS.has(node.type)) {
      return true;
    }
    if (MEMBERS.has(node.type)) {
      return insideExport(node);
    }
  }
  return false;
}

const noComments = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Ban comments except tool directives, JSDoc on exports, one-line EXTERNAL and SAFETY notes, source links, and license headers.",
    },
    messages: {
      noComment:
        "Delete this comment. Make the code say it through names, types, or structure. JSDoc belongs only on exports. A trap forced by a dependency, platform, or protocol may stay as a one-line `EXTERNAL:` note of at most 100 characters.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        const { sourceCode } = context;
        for (const comment of sourceCode.getAllComments()) {
          const allowed =
            comment.type === "Shebang" ||
            ALLOWED.some((pattern) => pattern.test(comment.value.trimEnd())) ||
            documentsExport(sourceCode, comment);
          if (!allowed) {
            context.report({ node: comment, messageId: "noComment" });
          }
        }
      },
    };
  },
});

const SLOP: Array<[RegExp, string]> = [
  [/—/gu, "use a period or a comma instead of an em dash"],
  [/–/gu, 'use a period, a comma, or "to" instead of an en dash'],
  [/[→←⇒↔]/gu, "spell the arrow out as a verb"],
  [/[“”‘’]/gu, "use straight quotes"],
  [
    /\b(?:additionally|crucial(?:ly)?|delv(?:e|es|ed|ing)|enduring|enhanc(?:e|es|ed|ing|ement)|foster(?:s|ed|ing)?|garner(?:s|ed)?|interplay|intricate|pivotal|showcas(?:e|es|ed|ing)|tapestry|testament|vibrant|seamless(?:ly)?)\b/giu,
    "replace it with a plain word",
  ],
  [
    /\b(?:utili[sz](?:e|es|ed|ing|ation)|leverag(?:e|es|ed|ing)|facilitat(?:e|es|ed|ing)|numerous)\b/giu,
    'use the plain word ("use", "help", "many")',
  ],
  [/\b(?:serves as|stands as|boasts)\b/giu, 'say "is" or "has"'],
  [
    /\b(?:in order to|due to the fact that|in the event that)\b/giu,
    'shorten it to "to", "because", or "if"',
  ],
  [
    /\b(?:it is (?:important|worth) (?:to note|noting)|please note|I hope this helps|let me know)\b/giu,
    "delete the filler",
  ],
  [
    /\b(?:substrate|nexus|locus|paradigm|north star|flywheel|bedrock|modality)\b/giu,
    "name the concrete thing",
  ],
];

const CODE = /`[^`\n]*`|[\w./-]*\.(?:css|html|js|json|md|mjs|mp4|png|ts|tsx|yaml)\b/gu;

const unslop = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Flag unslop patterns in comments and JSDoc." },
    messages: { slop: 'Rewrite "{{match}}": {{fix}}.' },
  },
  createOnce(context) {
    return {
      Program() {
        const { sourceCode } = context;
        for (const comment of sourceCode.getAllComments()) {
          const prose = comment.value.replace(CODE, (code) => " ".repeat(code.length));
          for (const [pattern, fix] of SLOP) {
            for (const match of prose.matchAll(pattern)) {
              const start = comment.start + 2 + match.index;
              context.report({
                messageId: "slop",
                data: { match: match[0], fix },
                loc: {
                  start: sourceCode.getLocFromIndex(start),
                  end: sourceCode.getLocFromIndex(start + match[0].length),
                },
              });
            }
          }
        }
      },
    };
  },
});

export default eslintCompatPlugin({
  meta: { name: "comments" },
  rules: { "no-comments": noComments, unslop },
});
