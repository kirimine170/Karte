import { normalize, object, strings, trim } from "./shared";

export const agentPattern = /^agent:(?:grok|muse|chatgpt)(?::[a-z0-9][a-z0-9_]{0,31})?$/;
export const projectPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const levels = ["public", "internal", "confidential", "restricted"];
const capabilities = ["search", "read", "propose", "record", "write", "review", "export", "learn"];

export const baseAgent = (agent: string) => agent.split(":").slice(0, 2).join(":");

export interface Grant {
  sensitivity_ceiling: string;
  projects: string[];
  allowed_tags?: string[];
  denied_tags?: string[];
  provenance_types?: string[];
  capabilities?: string[];
}

function list(value: unknown, valid: (item: string) => boolean, max = 64): value is string[] {
  return strings(value) && value.length <= max && value.every(valid);
}

function unique(values: string[]) {
  return new Set(values).size === values.length;
}

export function actorGrant(value: unknown, agent: string): Grant | undefined {
  if (!object(value) || value.protocol_version !== "1.0" ||
      Object.keys(value).some(key => !["protocol_version", "master_projects", "actors"].includes(key)) ||
      (value.master_projects != null && !list(value.master_projects, item => projectPattern.test(item), Infinity)) ||
      !object(value.actors)) return;

  for (const [key, grant] of Object.entries(value.actors)) {
    if (!trim(key) || !validGrant(grant)) return;
  }
  return (value.actors[agent] ?? value.actors[baseAgent(agent)]) as Grant | undefined;
}

function validGrant(grant: unknown): grant is Grant {
  if (!object(grant) || !levels.includes(grant.sensitivity_ceiling as string) ||
      !list(grant.projects, value => value === "*" || projectPattern.test(value)) || !grant.projects.length ||
      Object.keys(grant).some(key => !["sensitivity_ceiling", "projects", "allowed_tags", "denied_tags", "provenance_types", "capabilities"].includes(key))) return false;
  for (const key of ["allowed_tags", "denied_tags", "provenance_types"] as const) {
    const values = grant[key];
    if (values == null) continue;
    if (!list(values, item => {
      const value = normalize(item);
      return key === "provenance_types" ? value === "*" || projectPattern.test(value) :
        !!value && [...value].length <= 128 && !/[\r\n\0]/.test(value);
    }) || !unique(values.map(normalize))) return false;
  }
  const allowed = (grant.allowed_tags as string[] | null)?.map(normalize) ?? [];
  const denied = (grant.denied_tags as string[] | null)?.map(normalize) ?? [];
  return !allowed.some(tag => denied.includes(tag)) &&
    (grant.capabilities == null || (list(grant.capabilities, item => capabilities.includes(item)) && unique(grant.capabilities)));
}

export function resolve(grant: Grant, operation: string, projects: string[], tags: string[], sensitivity: string) {
  if (!grant.capabilities?.includes(operation)) return;
  const allowedProjects = grant.projects.includes("*") ? null : grant.projects;
  const selected = !projects.length || projects.includes("*") ? null : projects;
  const provenance = grant.provenance_types?.map(normalize);
  return {
    levels: levels.slice(0, Math.min(levels.indexOf(grant.sensitivity_ceiling), levels.indexOf(sensitivity)) + 1),
    projects: selected && allowedProjects ? selected.filter(project => allowedProjects.includes(project)) : selected ?? allowedProjects,
    requested: tags.map(normalize),
    allowed: (grant.allowed_tags ?? []).map(normalize).filter(tag => tag !== "*"),
    denied: (grant.denied_tags ?? []).map(normalize).filter(tag => tag !== "*"),
    canonical: !provenance || provenance.includes("*") || provenance.includes("canonical"),
  };
}

const webGrant: Grant = { sensitivity_ceiling: "internal", projects: ["*"], capabilities: ["search", "read"] };

export function webScope(operation: "search" | "read") {
  return resolve(webGrant, operation, [], [], webGrant.sensitivity_ceiling);
}
