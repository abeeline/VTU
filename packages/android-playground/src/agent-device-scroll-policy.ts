const DEFAULT_AGENT_SCROLL_AMOUNT = 0.25;
const MAX_AGENT_SCROLL_AMOUNT = 0.4;

export interface ScrollViewport {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FallbackSwipe {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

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

export function buildFallbackSwipe(
  direction: string,
  amount: number,
  viewport: ScrollViewport,
): FallbackSwipe {
  const horizontal = direction === 'left' || direction === 'right';
  if (!horizontal && direction !== 'up' && direction !== 'down') {
    throw new Error(`Unsupported scroll direction: ${direction}`);
  }

  const centerX = viewport.x + viewport.width / 2;
  const centerY = viewport.y + viewport.height / 2;
  const distance = Math.max(
    1,
    (horizontal ? viewport.width : viewport.height) *
      normalizeAgentScrollAmount(amount),
  );
  const halfDistance = distance / 2;
  const axisSign = direction === 'down' || direction === 'right' ? -1 : 1;

  return {
    fromX: Math.round(centerX - (horizontal ? axisSign * halfDistance : 0)),
    fromY: Math.round(centerY - (horizontal ? 0 : axisSign * halfDistance)),
    toX: Math.round(centerX + (horizontal ? axisSign * halfDistance : 0)),
    toY: Math.round(centerY + (horizontal ? 0 : axisSign * halfDistance)),
  };
}
