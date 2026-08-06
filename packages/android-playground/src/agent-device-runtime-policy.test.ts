import { describe, expect, it } from 'vitest';
import {
  applyMilestoneUpdates,
  buildAgentPlanningContext,
  hasPendingMilestones,
  interactionResultChanged,
  interactionTargetError,
  normalizeAgentDecision,
  shouldCancelPlannerTaskOnTimeout,
} from './agent-device-runtime-policy';

describe('agent-device runtime policy', () => {
  it('keeps the full planning budget for recent actions and snapshots', () => {
    const context = buildAgentPlanningContext({
      goal: 'Complete every requested test step',
      step: 7,
      maxSteps: 30,
      unchangedSnapshots: 0,
      history: [{ command: 'click', result: 'h'.repeat(9000) }],
      snapshot: `snapshot-start-${'s'.repeat(29980)}-beyond-limit`,
    });

    const historyText = context.match(
      /Recent actions: ([\s\S]*?)\nCurrent accessibility snapshot:/,
    )?.[1];
    const snapshotText = context.split('Current accessibility snapshot:\n')[1];
    expect(historyText).toHaveLength(8000);
    expect(snapshotText).toHaveLength(30000);
    expect(context).toContain('Goal: Complete every requested test step');
  });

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

  it('keeps verified exploration milestones outside the rolling history', () => {
    const milestones = [
      {
        id: 'step-1',
        title: 'Open the target page',
        acceptance: 'The target page is visibly loaded',
        status: 'pending' as const,
      },
      {
        id: 'step-2',
        title: 'Verify the layout',
        acceptance: 'Visible content is aligned',
        status: 'pending' as const,
      },
    ];
    const updated = applyMilestoneUpdates(milestones, [
      { id: 'step-1', evidence: 'The URL and page title are visible' },
      { id: 'unknown', evidence: 'Must be ignored' },
      { id: 'step-2', evidence: '' },
    ]);

    expect(updated[0]).toMatchObject({
      status: 'completed',
      evidence: 'The URL and page title are visible',
    });
    expect(updated[1].status).toBe('pending');
    expect(hasPendingMilestones(updated)).toBe(true);
    expect(
      buildAgentPlanningContext({
        goal: 'Test a page',
        step: 2,
        maxSteps: 30,
        unchangedSnapshots: 0,
        history: [],
        snapshot: 'page snapshot',
        milestones: updated,
      }),
    ).toContain('Persistent test progress');
  });

  it('does not let a planner timeout overwrite a terminal task result', () => {
    expect(shouldCancelPlannerTaskOnTimeout('running')).toBe(true);
    expect(shouldCancelPlannerTaskOnTimeout('success')).toBe(false);
    expect(shouldCancelPlannerTaskOnTimeout('failed')).toBe(false);
    expect(shouldCancelPlannerTaskOnTimeout('cancelled')).toBe(false);
  });
});
