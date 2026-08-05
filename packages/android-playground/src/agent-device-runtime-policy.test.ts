import { describe, expect, it } from 'vitest';
import {
  interactionResultChanged,
  interactionTargetError,
  normalizeAgentDecision,
} from './agent-device-runtime-policy';

describe('agent-device runtime policy', () => {
  it('reads interaction verification and settled diff evidence', () => {
    expect(
      interactionResultChanged({ evidence: { changedFromBefore: true } }),
    ).toBe(true);
    expect(
      interactionResultChanged({
        settle: { diff: { summary: { additions: 0, removals: 2 } } },
      }),
    ).toBe(true);
    expect(
      interactionResultChanged({
        settle: { diff: { summary: { additions: 0, removals: 0 } } },
      }),
    ).toBe(false);
    expect(interactionResultChanged({})).toBeUndefined();
  });

  it('normalizes model key presses to device navigation commands', () => {
    expect(
      normalizeAgentDecision({ command: 'press', args: { key: 'HOME' } }),
    ).toEqual({ command: 'home', args: {} });
    expect(
      normalizeAgentDecision({ command: 'press', args: { key: 'back' } }),
    ).toEqual({ command: 'back', args: {} });
    expect(
      normalizeAgentDecision({ command: 'press', args: { key: 'return' } }),
    ).toEqual({ command: 'keyboard', args: { action: 'enter' } });
  });

  it('rejects malformed element interactions before execution', () => {
    expect(interactionTargetError('press', { key: 'home' })).toContain(
      'requires a current ref',
    );
    expect(interactionTargetError('click', { ref: '@e2' })).toBeUndefined();
    expect(interactionTargetError('fill', { x: 10, y: 20 })).toBeUndefined();
    expect(interactionTargetError('home', {})).toBeUndefined();
  });
});
