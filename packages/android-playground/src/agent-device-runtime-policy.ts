type UnknownRecord = Record<string, unknown>;

interface DecisionLike {
  command: string;
  args?: UnknownRecord;
}

interface PlanningContextOptions {
  goal: string;
  step: number;
  maxSteps: number;
  unchangedSnapshots: number;
  history: unknown[];
  snapshot: string;
  milestones?: AgentMilestone[];
}

export interface AgentMilestone {
  id: string;
  title: string;
  acceptance: string;
  status: 'pending' | 'completed';
  evidence?: string;
}

export interface AgentMilestoneUpdate {
  id: string;
  evidence: string;
}

export function buildAgentPlanningContext({
  goal,
  step,
  maxSteps,
  unchangedSnapshots,
  history,
  snapshot,
  milestones,
}: PlanningContextOptions): string {
  const progress = milestones?.length
    ? `\nPersistent test progress:\n${JSON.stringify(milestones)}`
    : '';
  return `Goal: ${goal}\nStep: ${step}/${maxSteps}\nConsecutive actions with no tree change: ${unchangedSnapshots}${progress}\nRecent actions: ${JSON.stringify(history).slice(-8000)}\nCurrent accessibility snapshot:\n${snapshot.slice(0, 30000)}`;
}

export function applyMilestoneUpdates(
  milestones: AgentMilestone[],
  updates: unknown,
): AgentMilestone[] {
  if (!Array.isArray(updates) || milestones.length === 0) return milestones;
  const evidenceById = new Map<string, string>();
  for (const update of updates) {
    const record = asRecord(update);
    const id = typeof record?.id === 'string' ? record.id.trim() : '';
    const evidence =
      typeof record?.evidence === 'string' ? record.evidence.trim() : '';
    if (id && evidence) evidenceById.set(id, evidence);
  }
  if (evidenceById.size === 0) return milestones;
  return milestones.map((milestone) => {
    const evidence = evidenceById.get(milestone.id);
    return evidence
      ? { ...milestone, status: 'completed' as const, evidence }
      : milestone;
  });
}

export function hasPendingMilestones(milestones?: AgentMilestone[]): boolean {
  return Boolean(
    milestones?.some((milestone) => milestone.status !== 'completed'),
  );
}

export function shouldCancelPlannerTaskOnTimeout(status: string): boolean {
  return status === 'running';
}

function asRecord(value: unknown): UnknownRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

export function interactionResultChanged(result: unknown): boolean | undefined {
  const record = asRecord(result);
  const evidence = asRecord(record?.evidence);
  if (typeof evidence?.changedFromBefore === 'boolean') {
    return evidence.changedFromBefore;
  }

  const settle = asRecord(record?.settle);
  const diff = asRecord(settle?.diff);
  const summary = asRecord(diff?.summary);
  if (!summary) return undefined;

  const additions = summary.additions;
  const removals = summary.removals;
  if (typeof additions !== 'number' || typeof removals !== 'number') {
    return undefined;
  }
  return additions > 0 || removals > 0;
}

export function normalizeAgentDecision<T extends DecisionLike>(decision: T): T {
  if (decision.command !== 'press') return decision;
  const key =
    typeof decision.args?.key === 'string'
      ? decision.args.key.trim().toLowerCase()
      : undefined;
  if (key === 'home' || key === 'back') {
    return { ...decision, command: key, args: {} };
  }
  if (key === 'enter' || key === 'return') {
    return {
      ...decision,
      command: 'keyboard',
      args: { action: 'enter' },
    };
  }
  return decision;
}

export function interactionTargetError(
  command: string,
  args: UnknownRecord,
): string | undefined {
  if (!['click', 'press', 'longpress', 'fill'].includes(command)) {
    return undefined;
  }
  const hasSemanticTarget =
    (typeof args.ref === 'string' && args.ref.trim().length > 0) ||
    (typeof args.selector === 'string' && args.selector.trim().length > 0);
  const hasCoordinates =
    typeof args.x === 'number' &&
    Number.isFinite(args.x) &&
    typeof args.y === 'number' &&
    Number.isFinite(args.y);
  return hasSemanticTarget || hasCoordinates
    ? undefined
    : `${command} requires a current ref, semantic selector, or finite x/y coordinates`;
}
