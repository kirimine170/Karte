import { normalize } from "./text-normalization.mjs";

export const agentPattern = /^agent:(?:(?:grok|muse|chatgpt)(?::[a-z0-9][a-z0-9_]{0,31})?|gemini:[a-z0-9][a-z0-9_]{0,31})$/;
export const memberPattern = "^KT[MGO]?-[0-9]{4}$";
export const geminiMemberPattern = /^KTG-[0-9]{4}(?![\s\S])/;
export const geminiRedirectPattern = /^https:\/\/oauth-redirect(?:-sandbox|-test)?\.googleusercontent\.com\/[ra]\/[A-Za-z0-9_-]{1,256}(?![\s\S])/;
export const projectPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const levels = ["public", "internal", "confidential", "restricted"];
const capabilities = ["search", "read", "propose", "record", "write", "review", "export", "learn"];

/** @param {unknown} value @returns {value is Record<string, unknown>} */
export function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const strings = value => Array.isArray(value) && value.every(item => typeof item === "string");

/** @param {unknown} value @param {(item: string) => boolean} valid */
export function list(value, valid, max = 64) {
  return strings(value) && value.length <= max && value.every(valid);
}

/** @param {string[]} values */
function unique(values) {
  return new Set(values).size === values.length;
}

/** @param {unknown} grant */
export function validGrant(grant) {
  if (!object(grant) || !levels.includes(grant.sensitivity_ceiling) ||
      !list(grant.projects, value => value === "*" || projectPattern.test(value)) || !grant.projects.length ||
      Object.keys(grant).some(key => !["sensitivity_ceiling", "projects", "allowed_tags", "denied_tags", "provenance_types", "capabilities"].includes(key))) return false;
  for (const key of ["allowed_tags", "denied_tags", "provenance_types"]) {
    const values = grant[key];
    if (values == null) continue;
    if (!list(values, item => {
      const value = normalize(item);
      return key === "provenance_types" ? value === "*" || projectPattern.test(value) :
        !!value && [...value].length <= 128 && !/[\r\n\0]/.test(value);
    }) || !unique(values.map(normalize))) return false;
  }
  const allowed = grant.allowed_tags?.map(normalize) ?? [];
  const denied = grant.denied_tags?.map(normalize) ?? [];
  return !allowed.some(tag => denied.includes(tag)) &&
    (grant.capabilities == null || (list(grant.capabilities, item => capabilities.includes(item)) && unique(grant.capabilities)));
}
