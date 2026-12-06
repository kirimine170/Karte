import { object, trim } from "./shared";
import { memberPattern } from "./policy-schema.mjs";
import { maxCaption, maxImageDataLength, maxTags, postPreviewPath, postPreviewToolName } from "./post-preview";

const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export const writeRules = [
  "本文には今の状態を書き、全体を更新するときは全文を書き直してください。",
  "小さな直しには karte_edit を使ってください。",
  "「決まったこと」と「まだ決まっていないこと」は見出しで分け、短く平易な言葉で書いてください。",
  "古い内容は消し、日付つきの節を末尾に足さないでください。",
  "古くなったノートは消さず、karte_supersede で印を付けてください。",
  "変更の理由や経緯は本文に足さず、change_summary に書いてください。更新には現在の base_sha256 と change_summary が必要です。",
].join("\n");

export const bodyLimit = 256 * 1024;
const dateField = { type: "string", format: "date" } as const;
export const slugPattern = "^[a-z0-9][a-z0-9-]{0,63}$";
export const editToolName = "karte_edit";
export const historyToolName = "karte_history";
export const supersedeToolName = "karte_supersede";
const editOptions = ["replace_section", "replace_text"] as const;

const writeFields: Record<string, Field> = {
  member_id: { type: "string", pattern: memberPattern, description: "Member ID. Must match the token if it is linked to a member." },
  title: { type: "string" },
  content: { type: "string", minLength: 1, maxLength: bodyLimit, description: "Markdown without frontmatter, at most 256 KiB in UTF-8." },
  sensitivity: { type: "string", enum: ["public", "internal"], default: "internal" },
  tags: { type: "array", maxItems: 16, items: { type: "string", minLength: 1, maxLength: 128 } },
  base_sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
  change_summary: {
    type: "string", minLength: 1, maxLength: 500,
    // Allow tabs and line breaks, but require visible text and reject other control characters.
    pattern: /^(?=[\s\S]*[^\s\u0000-\u001f\u007f-\u009f])[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]*$/.source,
    description: "何をなぜ変えたかを、本文ではなくここに書いてください。更新では必須です。",
  },
};

const docIDField = { type: "string", minLength: 1, maxLength: 256 } as const;
const changeFields = {
  member_id: writeFields.member_id,
  doc_id: docIDField,
  base_sha256: writeFields.base_sha256,
  change_summary: writeFields.change_summary,
};
const requiredChange = ["member_id", "doc_id", "base_sha256", "change_summary"];

export const tools: { name: string; annotations: typeof annotations; description: string; inputSchema: InputSchema }[] = [
  {
    name: postPreviewToolName,
    annotations,
    description: `Make a PNG Instagram draft card from the user's photo, caption and hashtags. Display the returned PNG to the user. ` +
      `Use the photo's actual binary data encoded as a data URL. If the connector can send files directly, POST multipart/form-data to ${postPreviewPath} ` +
      `on this server with the same Bearer authentication, image as a file, caption as text and tags as a JSON array. The response is a downloadable PNG.`,
    inputSchema: {
      type: "object", additionalProperties: false, required: ["image_data", "caption"],
      properties: {
        image_data: { type: "string", minLength: 1, maxLength: maxImageDataLength, description: "JPEG, PNG or WebP data URL with base64-encoded photo bytes up to 704 KiB." },
        caption: { type: "string", maxLength: maxCaption, description: "Post caption." },
        tags: { type: "array", maxItems: maxTags, items: { type: "string", minLength: 1, maxLength: 65 }, description: "Hashtags, with or without a leading #." },
      },
    },
  },
  {
    name: "karte_search",
    annotations,
    description: "Search policy-authorized Workspace Markdown and decisions visible to this agent. Results include doc_id, source SHA-256 and provenance.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to search for in title, body, and frontmatter fields.", minLength: 1, maxLength: 2048 },
        include_superseded: { type: "boolean", default: false },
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
        doc_id: { ...docIDField, description: "Stable document identifier from frontmatter (doc_id field)." },
      },
      required: ["doc_id"],
      additionalProperties: false,
    },
  },
  {
    name: "karte_write_report",
    annotations: { ...annotations, readOnlyHint: false, destructiveHint: true },
    description: "指定したメンバーの日報を書きます。\n" + writeRules,
    inputSchema: {
      type: "object", additionalProperties: false, required: ["date", "content", "member_id"],
      properties: {
        ...writeFields,
        date: dateField,
      },
    },
  },
  {
    name: "karte_write_note",
    annotations: { ...annotations, readOnlyHint: false, destructiveHint: true },
    description: "指定したメンバーのノートを書きます。\n" + writeRules,
    inputSchema: {
      type: "object", additionalProperties: false, required: ["slug", "content", "member_id"],
      properties: { ...writeFields, slug: { type: "string", pattern: slugPattern } },
    },
  },
  {
    name: editToolName,
    annotations: { ...annotations, readOnlyHint: false, destructiveHint: true },
    description: "ノートや日報の一部だけを直し、本文を今の状態に保ちます。変更の経緯は change_summary に書いてください。",
    inputSchema: {
      type: "object", additionalProperties: false,
      required: requiredChange,
      oneOf: editOptions.map(name => ({ required: [name] })),
      properties: {
        ...changeFields,
        replace_section: {
          type: "object", additionalProperties: false, required: ["heading", "content"],
          properties: {
            heading: { type: "string", pattern: "^ {0,3}#{1,6}(?:[ \t][^\r\n]*|)$", maxLength: bodyLimit },
            content: { type: "string", maxLength: bodyLimit },
          },
        },
        replace_text: {
          type: "object", additionalProperties: false, required: ["old", "new"],
          properties: {
            old: { type: "string", pattern: "^[\\s\\S]+$" },
            new: { type: "string", maxLength: bodyLimit },
          },
        },
      },
    },
  },
  {
    name: historyToolName,
    annotations,
    description: "文書の変更履歴を新しい順に読みます。version を指定すると、その版の全文を返します。",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["doc_id"],
      properties: {
        doc_id: docIDField,
        version: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
    },
  },
  {
    name: supersedeToolName,
    annotations: { ...annotations, readOnlyHint: false, destructiveHint: true },
    description: "自分のノートや日報に、置き換える文書を指定して古くなった印を付けます。undo を true にすると印を外します。",
    inputSchema: {
      type: "object", additionalProperties: false, required: requiredChange,
      properties: {
        ...changeFields,
        superseded_by: { ...docIDField, description: "置き換え先の文書 ID。undo が true のときは省きます。" },
        undo: { type: "boolean", default: false },
      },
    },
  },
];

type Field =
  | InputSchema
  | { type: "string"; description?: string; minLength?: number; maxLength?: number; pattern?: string; format?: "date"; default?: string; enum?: readonly string[] }
  | { type: "boolean"; default?: boolean }
  | { type: "integer"; default?: number; minimum: number; maximum: number }
  | { type: "array"; description?: string; minItems?: number; maxItems: number; items: Field };

type InputSchema = {
  type: "object";
  properties: Record<string, Field>;
  required: readonly string[];
  additionalProperties: boolean;
  oneOf?: readonly { required: readonly string[] }[];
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
  if (schema.oneOf && schema.oneOf.filter(option => option.required.every(name => Object.hasOwn(args, name))).length !== 1) {
    return "arguments: choose exactly one edit";
  }
}

function fieldIssue(field: Field, value: unknown, name: string): string | undefined {
  switch (field.type) {
    case "object":
      return validateArguments(field, value);
    case "string": {
      if (typeof value !== "string") return `${name}: must be a string`;
      const length = value.length > (field.maxLength ?? Infinity) ? Array.from(value).length : value.length;
      if (field.minLength !== undefined && length < field.minLength) {
        return `${name}: must have at least ${field.minLength} characters`;
      }
      if (field.minLength && !trim(value)) return `${name}: must not be blank`;
      if (field.maxLength !== undefined && length > field.maxLength) {
        return `${name}: must have at most ${field.maxLength} characters`;
      }
      if (field.pattern && !new RegExp(field.pattern + "(?![\\s\\S])").test(value)) return `${name}: invalid format`;
      if (field.format === "date" && !validDate(value)) return `${name}: invalid date`;
      if (field.enum && !field.enum.includes(value)) return `${name}: unsupported value`;
      return;
    }
    case "boolean":
      return typeof value === "boolean" ? undefined : `${name}: must be a boolean`;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) return `${name}: must be an integer`;
      if (value < field.minimum) return `${name}: must be >= ${field.minimum}`;
      if (value > field.maximum) return `${name}: must be <= ${field.maximum}`;
      return;
    case "array":
      if (!Array.isArray(value)) return `${name}: must be an array`;
      if (field.minItems !== undefined && value.length < field.minItems) return `${name}: must have at least ${field.minItems} items`;
      if (value.length > field.maxItems) return `${name}: must have at most ${field.maxItems} items`;
      for (const [index, item] of value.entries()) {
        const issue = fieldIssue(field.items, item, `${name}[${index}]`);
        if (issue) return issue;
      }
  }
}

export function validDate(value: string) {
  const timestamp = Date.parse(value);
  return /^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) &&
    Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}
