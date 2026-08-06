import { describe, expect, it } from 'vitest';
import {
  buildFallbackSwipe,
  normalizeAgentScrollAmount,
} from './agent-device-scroll-policy';

describe('normalizeAgentScrollAmount', () => {
  it('uses a small default for missing or invalid model input', () => {
    expect(normalizeAgentScrollAmount(undefined)).toBe(0.25);
    expect(normalizeAgentScrollAmount(Number.NaN)).toBe(0.25);
    expect(normalizeAgentScrollAmount(0)).toBe(0.25);
  });

  it('preserves small increments and caps oversized scrolls', () => {
    expect(normalizeAgentScrollAmount(0.2)).toBe(0.2);
    expect(normalizeAgentScrollAmount(0.3)).toBe(0.3);
    expect(normalizeAgentScrollAmount(0.8)).toBe(0.4);
  });

  it('builds a small swipe opposite to the requested content direction', () => {
    expect(
      buildFallbackSwipe('down', 0.25, {
        x: 0,
        y: 100,
        width: 1080,
        height: 1600,
      }),
    ).toEqual({ fromX: 540, fromY: 1100, toX: 540, toY: 700 });
    expect(
      buildFallbackSwipe('right', 0.2, {
        x: 100,
        y: 0,
        width: 500,
        height: 1000,
      }),
    ).toEqual({ fromX: 400, fromY: 500, toX: 300, toY: 500 });
  });

  it('rejects directions that Android cannot scroll', () => {
    expect(() =>
      buildFallbackSwipe('diagonal', 0.25, {
        x: 0,
        y: 0,
        width: 100,
        height: 100,
      }),
    ).toThrow('Unsupported scroll direction');
  });
});
