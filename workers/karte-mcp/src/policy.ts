import { normalize, object, trim } from "./shared";
import { levels, list, projectPattern, validGrant } from "./policy-schema.mjs";

export { agentPattern, levels, projectPattern } from "./policy-schema.mjs";

export const baseAgent = (agent: string) => agent.split(":").slice(0, 2).join(":");

export interface Grant {
  sensitivity_ceiling: string;
  projects: string[];
  allowed_tags?: string[];
  denied_tags?: string[];
  provenance_types?: string[];
  capabilities?: string[];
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
