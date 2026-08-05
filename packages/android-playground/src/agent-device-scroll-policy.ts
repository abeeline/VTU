const DEFAULT_AGENT_SCROLL_AMOUNT = 0.25;
const MAX_AGENT_SCROLL_AMOUNT = 0.4;

export function normalizeAgentScrollAmount(requestedAmount: unknown): number {
  if (
    typeof requestedAmount !== 'number' ||
    !Number.isFinite(requestedAmount) ||
    requestedAmount <= 0
  ) {
    return DEFAULT_AGENT_SCROLL_AMOUNT;
  }
  return Math.min(requestedAmount, MAX_AGENT_SCROLL_AMOUNT);
}
