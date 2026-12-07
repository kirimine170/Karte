import { missingSettings, userOAuthErrors } from "../drive/user-oauth";

// Only return text we control. API and database errors can contain credentials or file data.
const safeMessages = new Set([
  missingSettings,
  ...Object.values(userOAuthErrors),
  "Drive request budget exhausted",
  "Drive download budget exhausted",
  "Invalid Google service account secret",
  "Invalid Google token response",
  "invalid JSON response",
  "Drive response body missing",
  "Drive response range mismatch",
  "Drive response exceeds requested size",
  "Incomplete Drive response",
]);

export function errorReason(error: unknown) {
  if (!(error instanceof Error)) return "unexpected failure";
  const { message } = error;
  if (safeMessages.has(message)) return message;
  const tokenStatus = /^Google token endpoint returned HTTP ([1-5]\d{2})$/.exec(message);
  if (tokenStatus) return `Google token endpoint returned HTTP ${tokenStatus[1]}`;
  if (error instanceof SyntaxError) return "invalid JSON response";
  if (error instanceof RangeError) return "invalid value range";
  if (/too many (?:subrequests|API requests)/i.test(message)) return "Worker request limit exceeded";
  if (/^D1_(?:ERROR|TYPE_ERROR|EXEC_ERROR)\b/.test(message)) {
    const constraint = /\b(UNIQUE|NOT NULL|CHECK|FOREIGN KEY) constraint failed\b/.exec(message);
    if (constraint) return `D1 ${constraint[1]} constraint failed`;
    if (/\bno such (table|column)\b|\bhas no column named\b/.test(message)) return "D1 schema mismatch";
    if (message.startsWith("D1_TYPE_ERROR")) return "D1 unsupported parameter type";
    return "D1 query failed";
  }
  return "unexpected runtime error";
}
