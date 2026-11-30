const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export const tools = [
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
