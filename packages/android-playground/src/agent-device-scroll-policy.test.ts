import { describe, expect, it } from 'vitest';
import { normalizeAgentScrollAmount } from './agent-device-scroll-policy';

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
});
