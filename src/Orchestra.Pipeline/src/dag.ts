import { PipelineError } from "./errors.ts";
import type { ResolvedStep } from "./schema.ts";

export function orderSteps(steps: ResolvedStep[]): ResolvedStep[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const stepIds = new Set(byId.keys());
  const incoming = new Map<string, Set<string>>();
  const outgoing = new Map<string, Set<string>>();

  for (const step of steps) {
    incoming.set(step.id, new Set());
    outgoing.set(step.id, new Set());
  }

  for (const step of steps) {
    for (const need of step.needs) {
      if (!stepIds.has(need)) continue;
      incoming.get(step.id)!.add(need);
      outgoing.get(need)!.add(step.id);
    }
  }

  const ready = steps
    .filter((step) => incoming.get(step.id)!.size === 0)
    .map((step) => step.id);
  const ordered: ResolvedStep[] = [];

  while (ready.length > 0) {
    const id = ready.shift()!;
    const step = byId.get(id);
    if (!step) continue;
    ordered.push(step);

    for (const dependentId of outgoing.get(id) ?? []) {
      const deps = incoming.get(dependentId)!;
      deps.delete(id);
      if (deps.size === 0) ready.push(dependentId);
    }
  }

  if (ordered.length !== steps.length) {
    throw new PipelineError("Workflow step graph contains a cycle or unresolved step dependency");
  }

  return ordered;
}

export function stepDependencyIds(step: ResolvedStep, stepIds: Set<string>): string[] {
  return step.needs.filter((need) => stepIds.has(need));
}

export function stepCapabilityNeeds(step: ResolvedStep, stepIds: Set<string>): string[] {
  return step.needs.filter((need) => !stepIds.has(need));
}
