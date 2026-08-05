type UnknownRecord = Record<string, unknown>;

interface DecisionLike {
  command: string;
  args?: UnknownRecord;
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
