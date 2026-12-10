export const PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["allowedFiles", "stages", "summary", "questions"],
  properties: {
    allowedFiles: { type: "array", items: { type: "string" } },
    stages: { type: ["integer", "null"] },
    summary: { type: "string" },
    questions: { type: "array", items: { type: "string" } },
  },
} as const;

export const REPRODUCE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["check", "file", "name", "summary"],
  properties: {
    check: { type: "string" },
    file: { type: "string" },
    name: { type: "string" },
    summary: { type: "string" },
  },
} as const;

export const COMMIT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary"],
  properties: {
    summary: { type: "string" },
  },
} as const;

export const VERDICT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["sha", "verdict", "blocking", "nonBlocking"],
  properties: {
    sha: { type: "string" },
    verdict: { type: "string", enum: ["approve", "request-changes"] },
    blocking: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["summary", "file"],
        properties: {
          summary: { type: "string" },
          file: { type: ["string", "null"] },
        },
      },
    },
    nonBlocking: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["summary", "file"],
        properties: {
          summary: { type: "string" },
          file: { type: ["string", "null"] },
        },
      },
    },
  },
} as const;
