import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentDevicePlannerStore } from './agent-device-planner-store';

const roots: string[] = [];

function store(): AgentDevicePlannerStore {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-run-cases-'));
  roots.push(root);
  return new AgentDevicePlannerStore(root);
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true });
});

describe('AgentDevicePlannerStore', () => {
  it('persists natural-language Agent Run cases as JSON', () => {
    const subject = store();
    const created = subject.save({
      name: 'Settings smoke',
      prompt: 'Open Settings and verify Wi-Fi is visible.',
    });

    expect(created.id).toBe('Settings-smoke.json');
    expect(created.prompt).toContain('verify Wi-Fi');
    expect(subject.list()).toEqual([created]);

    const renamed = subject.save({
      id: created.id,
      name: 'Settings adaptive test',
      prompt: 'From the current screen, open Settings and verify Wi-Fi.',
    });
    expect(renamed.id).toBe('Settings-adaptive-test.json');
    expect(renamed.createdAt).toBe(created.createdAt);
    expect(fs.existsSync(path.join(subject.root, created.id))).toBe(false);
  });

  it('selects explicit cases or all cases and rejects invalid ids', () => {
    const subject = store();
    const first = subject.save({ name: 'First', prompt: 'Run first test' });
    const second = subject.save({ name: 'Second', prompt: 'Run second test' });

    expect(subject.selected([first.id])).toEqual([first]);
    expect(
      subject
        .selected([])
        .map((item) => item.id)
        .sort(),
    ).toEqual([second.id, first.id].sort());
    expect(() => subject.selected(['../outside.json'])).toThrow(
      'Invalid Agent Run case id',
    );
  });

  it('requires a non-empty prompt', () => {
    expect(() => store().save({ name: 'Empty', prompt: '  ' })).toThrow(
      'Test prompt is required',
    );
  });
});
