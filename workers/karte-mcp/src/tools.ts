import { object, trim } from "./shared";

const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export const tools: { name: string; annotations: typeof annotations; description: string; inputSchema: InputSchema }[] = [
  {
    name: "karte_search",
    annotations,
    description: "Search policy-authorized Workspace Markdown and decisions visible to this agent. Results include doc_id, source SHA-256 and provenance.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to search for in title, body, and frontmatter fields.", minLength: 1, maxLength: 2048 },
        top_k: { type: "integer", minimum: 1, maximum: 20, default: 10 },
        projects: { type: "array", minItems: 1, maxItems: 64, items: { type: "string", maxLength: 64, pattern: "^(\\*|[a-z0-9][a-z0-9._-]{0,63})$" }, description: "Restrict the search to these projects. Omit for all projects allowed by policy." },
        tags: { type: "array", minItems: 1, maxItems: 64, items: { type: "string", minLength: 1, maxLength: 128 }, description: "Restrict the search to documents carrying every requested tag." },
        sensitivity: { type: "string", enum: ["public", "internal", "confidential", "restricted"], description: "Maximum sensitivity level to include. Defaults to the policy ceiling for the configured actor." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "karte_read",
    annotations,
    description: "Read an authorized Workspace Markdown document or visible decision by stable doc_id. Source and policy are checked on every call.",
    inputSchema: {
      type: "object",
      properties: {
        doc_id: { type: "string", description: "Stable document identifier from frontmatter (doc_id field).", minLength: 1, maxLength: 256 },
      },
      required: ["doc_id"],
      additionalProperties: false,
    },
  },
];

type Field =
  | { type: "string"; description?: string; minLength?: number; maxLength?: number; pattern?: string; enum?: readonly string[] }
  | { type: "integer"; default?: number; minimum: number; maximum: number }
  | { type: "array"; description?: string; minItems: number; maxItems: number; items: Field };

type InputSchema = {
  type: "object";
  properties: Record<string, Field>;
  required: readonly string[];
  additionalProperties: boolean;
};

export function validateArguments(schema: InputSchema, args: unknown) {
  if (args === undefined) return "arguments: required";
  if (!object(args)) return "arguments: must be an object";

  for (const name of [...new Set([...Object.keys(args), ...schema.required])].sort()) {
    if (!Object.hasOwn(args, name)) return `${name}: required`;
    if (!Object.hasOwn(schema.properties, name)) {
      if (schema.additionalProperties) continue;
      const label = /^[a-zA-Z_][a-zA-Z_0-9]{0,63}$/.test(name) ? name : "arguments";
      return `${label}: unknown field`;
    }
    const issue = fieldIssue(schema.properties[name], args[name], name);
    if (issue) return issue;
  }
}

function fieldIssue(field: Field, value: unknown, name: string): string | undefined {
  switch (field.type) {
    case "string": {
      if (typeof value !== "string") return `${name}: must be a string`;
      const length = [...value].length;
      if (field.minLength !== undefined && length < field.minLength) {
        return `${name}: must have at least ${field.minLength} characters`;
      }
      if (field.minLength && !trim(value)) return `${name}: must not be blank`;
      if (field.maxLength !== undefined && length > field.maxLength) {
        return `${name}: must have at most ${field.maxLength} characters`;
      }
      if (field.pattern && !new RegExp(field.pattern).test(value)) return `${name}: invalid format`;
      if (field.enum && !field.enum.includes(value)) return `${name}: unsupported value`;
      return;
    }
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) return `${name}: must be an integer`;
      if (value < field.minimum) return `${name}: must be >= ${field.minimum}`;
      if (value > field.maximum) return `${name}: must be <= ${field.maximum}`;
      return;
    case "array":
      if (!Array.isArray(value)) return `${name}: must be an array`;
      if (value.length < field.minItems) return `${name}: must have at least ${field.minItems} items`;
      if (value.length > field.maxItems) return `${name}: must have at most ${field.maxItems} items`;
      for (const [index, item] of value.entries()) {
        const issue = fieldIssue(field.items, item, `${name}[${index}]`);
        if (issue) return issue;
      }
  }
}
