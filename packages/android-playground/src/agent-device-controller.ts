import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { callAIWithObjectResponse } from '@midscene/core/ai-model';
import { globalModelConfigManager } from '@midscene/shared/env';
import { getDebug } from '@midscene/shared/logger';
import type { Application, Request, Response } from 'express';
import express from 'express';
import { AgentDevicePlannerStore } from './agent-device-planner-store';
import {
  type AgentMilestone,
  type AgentMilestoneUpdate,
  applyMilestoneUpdates,
  buildAgentPlanningContext,
  hasPendingMilestones,
  interactionTargetError,
  normalizeAgentDecision,
  shouldCancelPlannerTaskOnTimeout,
} from './agent-device-runtime-policy';
import {
  type ScrollViewport,
  buildFallbackSwipe,
  normalizeAgentScrollAmount,
} from './agent-device-scroll-policy';

export type AndroidAutomationMode = 'midscene' | 'agent-device';
type AgentDeviceClient = ReturnType<
  typeof import('agent-device')['createAgentDeviceClient']
>;

type AgentTaskStatus = 'running' | 'success' | 'failed' | 'cancelled';

interface AgentTaskEvent {
  id: string;
  at: number;
  kind: 'status' | 'observation' | 'reasoning' | 'action' | 'result' | 'error';
  message: string;
  data?: unknown;
}

interface AgentTask {
  id: string;
  prompt: string;
  status: AgentTaskStatus;
  startedAt: number;
  finishedAt?: number;
  summary?: string;
  error?: string;
  cancelRequested: boolean;
  cancelController: AbortController;
  eventSequence: number;
  sessionInterrupted?: boolean;
  events: AgentTaskEvent[];
  artifacts?: AgentTaskArtifacts;
  milestones?: AgentMilestone[];
}

interface AgentTaskArtifacts {
  reportUrl?: string;
  videoUrls: string[];
  screenshotUrls: string[];
  warnings: string[];
}

type PlannerRunStatus = 'running' | 'passed' | 'failed' | 'cancelled';

interface PlannerRun {
  id: string;
  status: PlannerRunStatus;
  startedAt: number;
  finishedAt?: number;
  cancelRequested: boolean;
  options: {
    caseIds: string[];
    timeoutMs: number;
    retries: number;
    failFast: boolean;
    explorationGoal?: string;
  };
  cases: PlannerExecutableCase[];
  result?: PlannerRunResult;
  error?: string;
  reportUrl?: string;
  junitUrl?: string;
  artifactUrls: string[];
}

interface PlannerExecutableCase {
  id: string;
  name: string;
  prompt: string;
  milestones?: ExplorationMilestone[];
}

interface PlannerTestResult {
  file: string;
  title: string;
  prompt: string;
  status: 'passed' | 'failed' | 'skipped';
  durationMs: number;
  attempts: number;
  attemptFailures: Array<{ attempt: number; message: string }>;
  error?: { code: string; message: string };
  reportUrl?: string;
  artifactUrls: string[];
}

interface PlannerRunResult {
  total: number;
  executed: number;
  passed: number;
  failed: number;
  skipped: number;
  notRun: number;
  durationMs: number;
  tests: PlannerTestResult[];
}

interface ExplorationPlan {
  title: string;
  summary: string;
  cases: Array<{
    name: string;
    prompt: string;
    milestones?: ExplorationMilestone[];
  }>;
}

interface ExplorationMilestone {
  title: string;
  acceptance: string;
}

interface AgentDecision {
  thought?: string;
  command:
    | 'click'
    | 'press'
    | 'longpress'
    | 'fill'
    | 'type'
    | 'scroll'
    | 'visual-inspect'
    | 'network-status'
    | 'alert'
    | 'keyboard'
    | 'back'
    | 'home'
    | 'wait'
    | 'done'
    | 'fail';
  args?: Record<string, unknown>;
  summary?: string;
  progressUpdates?: AgentMilestoneUpdate[];
}

interface SnapshotNode extends Record<string, unknown> {
  index?: number;
  parentIndex?: number;
  ref?: string;
  label?: string;
  value?: string;
  hittable?: boolean;
  depth?: number;
  rect?: { x: number; y: number; width: number; height: number };
}

interface VisualInspection {
  verdict: 'yes' | 'no' | 'uncertain';
  answer: string;
  evidence: string[];
  visibleText: string[];
  confidence: number;
}

interface TaskSnapshot {
  text: string;
  accessibilityAvailable: boolean;
}

interface AgentHistoryEntry {
  command: string;
  args?: unknown;
  result?: unknown;
  reasoning?: string;
}

type ControllerOptions = {
  getDeviceId(): string | undefined;
  isMidsceneBusy(): boolean;
};

const MAX_AGENT_STEPS = 30;
const MAX_EVENT_COUNT = 200;
const MAX_UNCHANGED_ACTIONS = 6;
const STALL_RECOVERY_AFTER = 2;
const TASK_OPERATION_TIMEOUT_MS = 60_000;
const warnAgentDevice = getDebug('android:agent-device', { console: true });
const execFileAsync = promisify(execFile);

class TaskCancelledError extends Error {
  constructor() {
    super('Cancelled by user');
    this.name = 'TaskCancelledError';
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function claimedSessionFromError(error: unknown): string | undefined {
  return errorMessage(error).match(
    /Device is already in use by session "([^"]+)"/,
  )?.[1];
}

function safeSessionName(deviceId: string): string {
  return `vtu-${deviceId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function numberArg(args: Record<string, unknown>, key: string): number {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${key} must be a finite number`);
  }
  return value;
}

function stringArg(
  args: Record<string, unknown>,
  key: string,
  optional = false,
): string | undefined {
  const value = args[key];
  if (value === undefined && optional) return undefined;
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${key} must be a non-empty string`);
  }
  return value.trim();
}

export class AgentDeviceController {
  private mode: AndroidAutomationMode = 'midscene';
  private clientPromise?: Promise<AgentDeviceClient>;
  private sessionDeviceId?: string;
  private sessionReady = false;
  private helperReady = false;
  private sessionEpoch = 0;
  private latestRefsGeneration?: number;
  private latestSnapshotNodes = new Map<string, SnapshotNode>();
  private operationQueue: Promise<unknown> = Promise.resolve();
  private activeTask?: AgentTask;
  private readonly tasks = new Map<string, AgentTask>();
  private activePlannerRun?: PlannerRun;
  private activePlannerTask?: AgentTask;
  private readonly plannerRuns = new Map<string, PlannerRun>();
  private readonly plannerStore = new AgentDevicePlannerStore(
    path.resolve(process.cwd(), 'agent-run-cases'),
  );

  constructor(private readonly options: ControllerOptions) {}

  getMode(): AndroidAutomationMode {
    return this.mode;
  }

  midsceneBlockReason(): string | undefined {
    return this.mode === 'agent-device'
      ? 'Agent Device mode owns this Android device. Switch to Midscene mode before using Midscene or manual controls.'
      : undefined;
  }

  manualControlBlockReason(): string | undefined {
    return this.mode === 'agent-device' &&
      (this.activeTask || this.activePlannerRun)
      ? 'Agent Device is running a task. Stop or wait for it to finish before controlling the live screen.'
      : undefined;
  }

  registerRoutes(app: Application): void {
    fs.mkdirSync(this.artifactRoot(), { recursive: true });
    app.use(
      '/agent-device/artifacts',
      express.static(this.artifactRoot(), {
        fallthrough: false,
        index: false,
      }),
    );
    app.use('/agent-device', express.json({ limit: '10mb' }));

    app.get('/agent-device/status', async (_req: Request, res: Response) => {
      res.json(await this.status());
    });

    app.post('/agent-device/mode', async (req: Request, res: Response) => {
      try {
        const mode = req.body?.mode;
        if (mode !== 'midscene' && mode !== 'agent-device') {
          throw new Error('mode must be midscene or agent-device');
        }
        await this.setMode(mode);
        res.json(await this.status());
      } catch (error) {
        res.status(409).json({ error: errorMessage(error) });
      }
    });

    app.post('/agent-device/command', async (req: Request, res: Response) => {
      try {
        this.assertAgentDeviceMode();
        const command = stringArg(req.body || {}, 'command');
        const args =
          req.body?.args && typeof req.body.args === 'object'
            ? (req.body.args as Record<string, unknown>)
            : {};
        const result = await this.serialized(() =>
          this.executeCommand(command!, args),
        );
        res.json({ ok: true, result });
      } catch (error) {
        res.status(400).json({ error: errorMessage(error) });
      }
    });

    app.post('/agent-device/task', async (req: Request, res: Response) => {
      try {
        this.assertAgentDeviceMode();
        const prompt = stringArg(req.body || {}, 'prompt');
        const task = this.startTask(prompt!);
        res.status(202).json({ taskId: task.id });
      } catch (error) {
        res.status(409).json({ error: errorMessage(error) });
      }
    });

    app.get('/agent-device/task/latest', (_req: Request, res: Response) => {
      const latest = this.latestTaskView();
      if (!latest) return res.status(404).json({ error: 'No Agent Run found' });
      res.json(latest);
    });

    app.get('/agent-device/task/:id', (req: Request, res: Response) => {
      const task = this.tasks.get(req.params.id);
      if (!task) return res.status(404).json({ error: 'Task not found' });
      res.json(this.taskView(task));
    });

    app.post(
      '/agent-device/task/:id/cancel',
      async (req: Request, res: Response) => {
        const task = this.tasks.get(req.params.id);
        if (!task) return res.status(404).json({ error: 'Task not found' });
        await this.requestTaskCancellation(task);
        res.json(this.taskView(task));
      },
    );

    app.post(
      '/agent-device/task/:id/save-case',
      (req: Request, res: Response) => {
        try {
          const task = this.tasks.get(req.params.id);
          if (!task) throw new Error('Task not found');
          if (task.status !== 'success') {
            throw new Error(
              'Only a successful Agent Run can be saved as a case',
            );
          }
          const name = stringArg(req.body || {}, 'name')!;
          res
            .status(201)
            .json(this.plannerStore.save({ name, prompt: task.prompt }));
        } catch (error) {
          res.status(400).json({ error: errorMessage(error) });
        }
      },
    );

    app.get('/agent-device/planner/cases', (_req: Request, res: Response) => {
      try {
        res.json({ cases: this.plannerStore.list() });
      } catch (error) {
        res.status(500).json({ error: errorMessage(error) });
      }
    });

    app.post('/agent-device/planner/cases', (req: Request, res: Response) => {
      try {
        const name = stringArg(req.body || {}, 'name')!;
        const prompt = stringArg(req.body || {}, 'prompt')!;
        res.status(201).json(this.plannerStore.save({ name, prompt }));
      } catch (error) {
        res.status(400).json({ error: errorMessage(error) });
      }
    });

    app.put(
      '/agent-device/planner/cases/:id',
      (req: Request, res: Response) => {
        try {
          const name = stringArg(req.body || {}, 'name')!;
          const prompt = stringArg(req.body || {}, 'prompt')!;
          res.json(this.plannerStore.save({ id: req.params.id, name, prompt }));
        } catch (error) {
          res.status(400).json({ error: errorMessage(error) });
        }
      },
    );

    app.post(
      '/agent-device/planner/explorations/plan',
      async (req: Request, res: Response) => {
        try {
          this.assertAgentDeviceMode();
          const goal = stringArg(req.body || {}, 'goal')!;
          res.json(await this.createExplorationPlan(goal));
        } catch (error) {
          res.status(400).json({ error: errorMessage(error) });
        }
      },
    );

    app.delete(
      '/agent-device/planner/cases/:id',
      (req: Request, res: Response) => {
        try {
          this.plannerStore.delete(req.params.id);
          res.json({ ok: true });
        } catch (error) {
          res.status(400).json({ error: errorMessage(error) });
        }
      },
    );

    app.post('/agent-device/planner/runs', (req: Request, res: Response) => {
      try {
        this.assertAgentDeviceMode();
        const run = this.startPlannerRun(req.body || {});
        res.status(202).json({ runId: run.id });
      } catch (error) {
        res.status(409).json({ error: errorMessage(error) });
      }
    });

    app.get('/agent-device/planner/runs/:id', (req: Request, res: Response) => {
      const run = this.plannerRuns.get(req.params.id);
      if (!run) return res.status(404).json({ error: 'Planner run not found' });
      res.json(run);
    });

    app.post(
      '/agent-device/planner/runs/:id/cancel',
      async (req: Request, res: Response) => {
        const run = this.plannerRuns.get(req.params.id);
        if (!run) {
          return res.status(404).json({ error: 'Planner run not found' });
        }
        if (run.status !== 'running') return res.json({ ok: true });
        run.cancelRequested = true;
        if (this.activePlannerTask) {
          await this.requestTaskCancellation(this.activePlannerTask);
        }
        res.json({ ok: true });
      },
    );
  }

  async close(): Promise<void> {
    if (this.activeTask) await this.requestTaskCancellation(this.activeTask);
    if (this.activePlannerRun) this.activePlannerRun.cancelRequested = true;
    if (this.activePlannerTask) {
      await this.requestTaskCancellation(this.activePlannerTask);
    }
    await this.closeSession();
    this.mode = 'midscene';
  }

  private async client(): Promise<AgentDeviceClient> {
    const [major = 0, minor = 0] = process.versions.node
      .split('.')
      .map((part) => Number.parseInt(part, 10));
    if (major < 22 || (major === 22 && minor < 12)) {
      throw new Error(
        `Agent Device mode requires Node.js 22.12 or newer (current: ${process.version})`,
      );
    }
    this.clientPromise ??= import('agent-device').then(
      ({ createAgentDeviceClient }) =>
        createAgentDeviceClient({ cwd: process.cwd() }),
    );
    return this.clientPromise;
  }

  private async status() {
    const deviceId = this.options.getDeviceId();
    let sessions: unknown[] = [];
    try {
      sessions = await (await this.client()).sessions.list();
    } catch {
      // Keep status usable while the daemon is starting or unavailable.
    }
    return {
      mode: this.mode,
      deviceId,
      session: this.sessionDeviceId
        ? safeSessionName(this.sessionDeviceId)
        : undefined,
      sessionReady: this.sessionReady,
      helperReady: this.helperReady,
      busy: Boolean(this.activeTask || this.activePlannerRun),
      activeTaskId: this.activeTask?.id,
      activePlannerRunId: this.activePlannerRun?.id,
      sessions,
      capabilities: [
        'accessibility-snapshot',
        'semantic-interaction',
        'app-lifecycle',
        'adaptive-agent-runs',
        'exploratory-test-planning',
        'screenshots',
        'screenshot-vision-verification',
        'logs-events-network-performance',
      ],
    };
  }

  private async setMode(mode: AndroidAutomationMode): Promise<void> {
    if (mode === this.mode) return;
    if (this.activeTask || this.activePlannerRun) {
      throw new Error('An Agent Device task or test suite is running');
    }
    if (this.options.isMidsceneBusy()) {
      throw new Error('A Midscene task is running');
    }

    if (mode === 'agent-device') {
      this.mode = mode;
      try {
        await this.ensureSession();
      } catch (error) {
        await this.closeSession();
        this.mode = 'midscene';
        throw error;
      }
      return;
    }

    await this.closeSession();
    this.mode = mode;
  }

  private assertAgentDeviceMode(): void {
    if (this.mode !== 'agent-device') {
      throw new Error('Switch to Agent Device mode first');
    }
  }

  private deviceId(): string {
    const deviceId = this.options.getDeviceId();
    if (!deviceId) throw new Error('No connected Android device');
    return deviceId;
  }

  private baseOptions(): Record<string, unknown> {
    const serial = this.deviceId();
    return {
      platform: 'android',
      serial,
      session: safeSessionName(serial),
    };
  }

  private async ensureSession(): Promise<void> {
    const deviceId = this.deviceId();
    if (this.sessionReady && this.sessionDeviceId === deviceId) return;
    if (this.sessionReady) await this.closeSession();

    const client = await this.client();
    const session = safeSessionName(deviceId);
    const sessionEpoch = this.sessionEpoch;
    try {
      await this.openSession(client, deviceId);
      if (sessionEpoch !== this.sessionEpoch) {
        await client.sessions.close({ session }).catch(() => undefined);
        throw new Error('Agent Device session initialization was interrupted');
      }
      this.sessionDeviceId = deviceId;
      this.sessionReady = true;
      try {
        const snapshot = await client.capture.snapshot({
          ...this.baseOptions(),
          interactiveOnly: true,
          forceFull: true,
        });
        this.latestRefsGeneration = snapshot.refsGeneration;
        this.rememberSnapshotNodes(snapshot.nodes);
        this.helperReady = true;
      } catch (error) {
        if (!this.isNonApplicationWindowError(error)) throw error;
        this.latestRefsGeneration = undefined;
        this.latestSnapshotNodes.clear();
        this.helperReady = false;
        warnAgentDevice(
          'Agent Device session opened on a system-only window; continuing with screenshot vision until the application tree returns',
        );
      }
    } catch (error) {
      await client.sessions.close({ session }).catch(() => undefined);
      this.sessionDeviceId = undefined;
      throw error;
    }
  }

  private async openSession(
    client: AgentDeviceClient,
    deviceId: string,
    saveScriptPath?: string,
  ): Promise<void> {
    const open = () =>
      client.apps.open({
        ...this.baseOptions(),
        testIme: true,
        saveScript: saveScriptPath,
        force: Boolean(saveScriptPath),
      });

    try {
      await open();
    } catch (error) {
      const ownSession = safeSessionName(deviceId);
      if (errorMessage(error).includes('Session already active')) {
        warnAgentDevice(
          `Reopening existing agent-device session ${ownSession}`,
        );
        await client.sessions.close({ session: ownSession });
        await open();
        return;
      }

      const claimedSession = claimedSessionFromError(error);
      const legacyPrefix = `midscene-${deviceId.replace(/[^a-zA-Z0-9_-]/g, '-')}-`;
      if (
        !claimedSession ||
        (claimedSession !== ownSession &&
          !claimedSession.startsWith(legacyPrefix))
      ) {
        throw error;
      }

      const sessions = await client.sessions.list();
      const claimIsActive = sessions.some(
        (entry) => entry.name === claimedSession,
      );
      if (claimIsActive) throw error;

      warnAgentDevice(
        `Releasing stale agent-device claim from session ${claimedSession}`,
      );
      await client.sessions.close({ session: claimedSession });
      await open();
    }
  }

  private async closeSession(): Promise<void> {
    this.sessionEpoch += 1;
    if (!this.sessionDeviceId) {
      this.sessionReady = false;
      this.helperReady = false;
      return;
    }
    const sessionDeviceId = this.sessionDeviceId;
    const session = safeSessionName(sessionDeviceId);
    this.sessionDeviceId = undefined;
    this.sessionReady = false;
    this.helperReady = false;
    this.latestRefsGeneration = undefined;
    this.latestSnapshotNodes.clear();
    try {
      await (await this.client()).sessions.close({ session });
    } catch (error) {
      warnAgentDevice(
        `Failed to close agent-device session ${session}:`,
        error,
      );
    }
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation, operation);
    this.operationQueue = result.catch(() => undefined);
    return result;
  }

  private interactionTarget(args: Record<string, unknown>) {
    const ref = stringArg(args, 'ref', true);
    if (ref) {
      const normalized = ref.startsWith('@') ? ref : `@${ref}`;
      const pinned =
        this.latestRefsGeneration && !normalized.includes('~s')
          ? `${normalized}~s${this.latestRefsGeneration}`
          : normalized;
      return { ref: pinned };
    }
    const selector = stringArg(args, 'selector', true);
    if (selector) return { selector };
    return { x: numberArg(args, 'x'), y: numberArg(args, 'y') };
  }

  private optionalInteractionTarget(args: Record<string, unknown>) {
    if (
      stringArg(args, 'ref', true) ||
      stringArg(args, 'selector', true) ||
      (typeof args.x === 'number' && typeof args.y === 'number')
    ) {
      return this.interactionTarget(args);
    }
    return {};
  }

  private async executeCommand(
    command: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    await this.ensureSession();
    const client = await this.client();
    const base = this.baseOptions();

    switch (command) {
      case 'devices':
        return client.devices.list({ platform: 'android' });
      case 'capabilities':
        return client.devices.capabilities(base);
      case 'doctor':
        return client.command.doctor(base);
      case 'snapshot': {
        const result = await client.capture.snapshot({
          ...base,
          interactiveOnly: args.interactiveOnly !== false,
          forceFull: true,
        });
        this.latestRefsGeneration = result.refsGeneration;
        this.rememberSnapshotNodes(result.nodes);
        return { ...result, text: this.snapshotText(result) };
      }
      case 'screenshot':
        return client.capture.screenshot({
          ...base,
          path: stringArg(args, 'path', true),
          overlayRefs: args.overlayRefs === true,
        });
      case 'click':
        return client.interactions.click({
          ...base,
          ...this.interactionTarget(args),
          settle: true,
          verify: true,
        } as never);
      case 'press':
        return client.interactions.press({
          ...base,
          ...this.interactionTarget(args),
          settle: true,
          verify: true,
        } as never);
      case 'longpress':
        return client.interactions.longPress({
          ...base,
          ...this.interactionTarget(args),
          durationMs:
            typeof args.durationMs === 'number' ? args.durationMs : undefined,
          settle: true,
        } as never);
      case 'fill':
        return client.interactions.fill({
          ...base,
          ...this.interactionTarget(args),
          text: stringArg(args, 'text')!,
          settle: true,
          verify: true,
        } as never);
      case 'type':
        return client.interactions.type({
          ...base,
          text: stringArg(args, 'text')!,
        } as never);
      case 'swipe':
        return client.interactions.swipe({
          ...base,
          from: { x: numberArg(args, 'fromX'), y: numberArg(args, 'fromY') },
          to: { x: numberArg(args, 'toX'), y: numberArg(args, 'toY') },
        } as never);
      case 'scroll': {
        const direction = stringArg(args, 'direction')!;
        const amount = normalizeAgentScrollAmount(args.amount);
        return client.interactions.scroll({
          ...base,
          ...this.optionalInteractionTarget(args),
          direction,
          amount,
        } as never);
      }
      case 'network-status':
        return this.androidNetworkStatus();
      case 'alert':
        return client.command.alert({
          ...base,
          action: (stringArg(args, 'action', true) || 'get') as
            | 'get'
            | 'wait'
            | 'accept'
            | 'dismiss',
          timeoutMs:
            typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
        });
      case 'visual-inspect':
        return this.visualInspect(
          stringArg(args, 'question', true) ||
            'Describe the visible screen and determine whether the requested result is shown.',
        );
      case 'back':
        return client.command.back(base);
      case 'home':
        return client.command.home(base);
      case 'app-switcher':
        return client.command.appSwitcher(base);
      case 'orientation':
        return client.command.orientation({
          ...base,
          orientation: stringArg(args, 'orientation')!,
        } as never);
      case 'wait':
        return client.command.wait({
          ...base,
          ...(typeof args.selector === 'string'
            ? {
                selector: args.selector,
                timeoutMs:
                  typeof args.timeoutMs === 'number' ? args.timeoutMs : 5000,
              }
            : {
                durationMs:
                  typeof args.durationMs === 'number' ? args.durationMs : 1000,
              }),
        } as never);
      case 'find':
        return client.interactions.find({
          ...base,
          query: stringArg(args, 'query')!,
          action: stringArg(args, 'action', true) as never,
          value: stringArg(args, 'value', true),
          first: args.first === true,
          last: args.last === true,
        } as never);
      case 'get':
        return client.interactions.get({
          ...base,
          ...this.interactionTarget(args),
          format: args.format === 'attrs' ? 'attrs' : 'text',
        } as never);
      case 'is':
        return client.interactions.is({
          ...base,
          selector: stringArg(args, 'selector')!,
          predicate: stringArg(args, 'predicate')!,
          value: stringArg(args, 'value', true),
        } as never);
      case 'open':
        return client.apps.open({
          ...base,
          app: stringArg(args, 'app', true),
          url: stringArg(args, 'url', true),
          relaunch: args.relaunch === true,
          testIme: true,
        });
      case 'close-app':
        return client.apps.close({
          ...base,
          app: stringArg(args, 'app', true),
        });
      case 'apps':
        return client.apps.list(base);
      case 'install':
        return client.apps.install({
          ...base,
          appPath: stringArg(args, 'appPath')!,
        });
      case 'reinstall':
        return client.apps.reinstall({
          ...base,
          app: stringArg(args, 'app')!,
          appPath: stringArg(args, 'appPath')!,
        });
      case 'push':
        return client.apps.push({
          ...base,
          app: stringArg(args, 'app')!,
          payload: args.payload as never,
        });
      case 'trigger-event':
        return client.apps.triggerEvent({
          ...base,
          event: stringArg(args, 'event')!,
          payload: args.payload as never,
        });
      case 'save-script':
        return client.sessions.saveScript({
          ...base,
          path:
            stringArg(args, 'path', true) ||
            path.resolve(process.cwd(), `agent-device-${Date.now()}.ad`),
          force: args.force === true,
        });
      case 'replay':
        return client.replay.run({
          ...base,
          path: stringArg(args, 'path')!,
        });
      case 'replay-test': {
        const paths = args.paths;
        if (
          !Array.isArray(paths) ||
          paths.some((item) => typeof item !== 'string')
        ) {
          throw new Error('paths must be an array of script paths');
        }
        return client.replay.test({
          ...base,
          paths,
          failFast: args.failFast === true,
        });
      }
      case 'batch': {
        if (!Array.isArray(args.steps)) {
          throw new Error('steps must be an array of agent-device batch steps');
        }
        return client.batch.run({
          ...base,
          steps: args.steps as never,
          onError: 'stop',
        });
      }
      case 'record':
        return client.recording.record({
          ...base,
          action: args.action === 'stop' ? 'stop' : 'start',
          path: stringArg(args, 'path', true),
          fps: typeof args.fps === 'number' ? args.fps : undefined,
          maxSize: typeof args.maxSize === 'number' ? args.maxSize : undefined,
          quality: stringArg(args, 'quality', true) as
            | 'medium'
            | 'high'
            | undefined,
          hideTouches:
            typeof args.hideTouches === 'boolean'
              ? args.hideTouches
              : undefined,
          recordingScope: stringArg(args, 'recordingScope', true) as
            | 'app'
            | 'device'
            | 'system'
            | undefined,
          noRecord: args.noRecord === true,
        } as never);
      case 'trace':
        return client.recording.trace({
          ...base,
          action: args.action === 'stop' ? 'stop' : 'start',
          path: stringArg(args, 'path', true),
        });
      case 'logs':
        return client.observability.logs({
          ...base,
          action: stringArg(args, 'action', true) as never,
        });
      case 'events':
        return client.observability.events({
          ...base,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
        });
      case 'network':
        return client.observability.network({
          ...base,
          action: stringArg(args, 'action', true) as never,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
        });
      case 'audio':
        return client.observability.audio({
          ...base,
          action: stringArg(args, 'action', true) as never,
          probeAction: stringArg(args, 'probeAction', true) as never,
          durationMs:
            typeof args.durationMs === 'number' ? args.durationMs : undefined,
        });
      case 'perf':
        return client.observability.perf({
          ...base,
          action: stringArg(args, 'action', true) as never,
          area: stringArg(args, 'area', true) as never,
        });
      case 'keyboard':
        return client.command.keyboard({
          ...base,
          action: stringArg(args, 'action', true) as never,
        });
      case 'clipboard':
        return client.command.clipboard({
          ...base,
          action: args.action === 'write' ? 'write' : 'read',
          ...(args.action === 'write'
            ? { text: stringArg(args, 'text')! }
            : {}),
        } as never);
      default:
        throw new Error(`Unsupported agent-device command: ${command}`);
    }
  }

  private snapshotText(snapshot: {
    nodes: SnapshotNode[];
    refsGeneration?: number;
    appName?: string;
    appBundleId?: string;
  }): string {
    const generation = snapshot.refsGeneration;
    const nodesByIndex = new Map(
      snapshot.nodes
        .filter((node) => typeof node.index === 'number')
        .map((node) => [node.index!, node]),
    );
    const childLabels = new Map<number, string[]>();
    for (const node of snapshot.nodes) {
      if (
        typeof node.parentIndex !== 'number' ||
        (!node.label && !node.value)
      ) {
        continue;
      }
      const labels = childLabels.get(node.parentIndex) || [];
      const text = node.label || node.value;
      if (text && !labels.includes(text)) labels.push(text);
      childLabels.set(node.parentIndex, labels);
    }
    const lines = snapshot.nodes.slice(0, 250).map((node) => {
      const rawRef = String(node.ref || '');
      const ref = rawRef
        ? `@${rawRef.replace(/^@/, '')}${generation ? `~s${generation}` : ''}`
        : '-';
      const parts = [
        ref,
        node.role || node.type,
        node.hittable === true ? 'clickable' : undefined,
        node.label ? `label=${JSON.stringify(node.label)}` : undefined,
        node.value ? `value=${JSON.stringify(node.value)}` : undefined,
        typeof node.parentIndex === 'number'
          ? `parent=@${nodesByIndex.get(node.parentIndex)?.ref || '?'}`
          : undefined,
        typeof node.index === 'number' && childLabels.get(node.index)?.length
          ? `childText=${JSON.stringify(childLabels.get(node.index))}`
          : undefined,
        node.identifier ? `id=${JSON.stringify(node.identifier)}` : undefined,
        node.hiddenContentAbove === true ? 'moreAbove' : undefined,
        node.hiddenContentBelow === true ? 'moreBelow' : undefined,
        node.enabled === false ? 'disabled' : undefined,
        node.selected === true ? 'selected' : undefined,
      ].filter(Boolean);
      return parts.join(' ');
    });
    return [
      `app=${snapshot.appName || snapshot.appBundleId || 'unknown'}`,
      ...lines,
      snapshot.nodes.length > 250
        ? `... ${snapshot.nodes.length - 250} more nodes omitted`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private rememberSnapshotNodes(nodes: SnapshotNode[]): void {
    this.latestSnapshotNodes.clear();
    for (const node of nodes) {
      if (node.ref) this.latestSnapshotNodes.set(node.ref, node);
    }
  }

  private isNonApplicationWindowError(error: unknown): boolean {
    return errorMessage(error).includes(
      'Android snapshot helper returned only non-application windows',
    );
  }

  private async androidNetworkStatus(): Promise<Record<string, unknown>> {
    const [networkTypeResult, operatorResult, registryResult] =
      await Promise.all([
        this.adb(['shell', 'getprop', 'gsm.network.type']),
        this.adb(['shell', 'getprop', 'gsm.operator.alpha']),
        this.adb(['shell', 'dumpsys', 'telephony.registry']),
      ]);
    const propertyTypes = networkTypeResult.stdout
      .trim()
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const serviceStates = Array.from(
      registryResult.stdout.matchAll(
        /mDataRegState=([^,}]+).*?mRilDataRadioTechnology=([^,}]+)/g,
      ),
    );
    const latestState = serviceStates.at(-1);
    const registryNetworkType = latestState?.[2]
      ?.replace(/^\d+\(([^)]+)\).*$/, '$1')
      .trim();
    const actualNetworkType =
      registryNetworkType && registryNetworkType !== 'Unknown'
        ? registryNetworkType
        : propertyTypes.find((value) => value.toLowerCase() !== 'unknown') ||
          'Unknown';
    const displayGeneration = this.networkGeneration(actualNetworkType);
    const dataRegistration = latestState?.[1]?.trim() || 'Unknown';
    const operators = operatorResult.stdout
      .trim()
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);

    return {
      source: 'adb-telephony',
      actualNetworkType,
      displayGeneration,
      dataRegistration,
      inService: dataRegistration.startsWith('0('),
      operator: operators[0],
      propertyNetworkTypes: propertyTypes,
      statusBarIconInspectable: false,
      note:
        displayGeneration === '4G'
          ? 'The active data radio is LTE, which corresponds to 4G. The rendered status-bar icon itself is not exposed by Android accessibility.'
          : 'The rendered status-bar icon itself is not exposed by Android accessibility.',
    };
  }

  private networkGeneration(networkType: string): string {
    const normalized = networkType.toUpperCase();
    if (normalized.includes('NR')) return '5G';
    if (normalized.includes('LTE')) return '4G';
    if (/(HSPA|HSDPA|HSUPA|UMTS|EVDO|EHRPD|TD-SCDMA)/.test(normalized)) {
      return '3G';
    }
    if (/(EDGE|GPRS|GSM|CDMA|1XRTT|IDEN)/.test(normalized)) return '2G';
    return 'Unknown';
  }

  private async adbScreenshotBase64(): Promise<string> {
    const adbPath = process.env.MIDSCENE_ADB_PATH || 'adb';
    const stdout = await new Promise<Buffer>((resolve, reject) => {
      execFile(
        adbPath,
        ['-s', this.deviceId(), 'exec-out', 'screencap', '-p'],
        {
          encoding: 'buffer',
          maxBuffer: 20 * 1024 * 1024,
          timeout: 15_000,
        },
        (error, output) => {
          if (error) {
            reject(error);
            return;
          }
          resolve(Buffer.isBuffer(output) ? output : Buffer.from(output));
        },
      );
    });
    const pngSignature = '89504e470d0a1a0a';
    if (
      stdout.length < 1024 ||
      stdout.subarray(0, 8).toString('hex') !== pngSignature
    ) {
      throw new Error('ADB returned an invalid or empty Android screenshot');
    }
    return `data:image/png;base64,${stdout.toString('base64')}`;
  }

  private async adbScreenshotFile(filePath: string): Promise<void> {
    const dataUrl = await this.adbScreenshotBase64();
    fs.writeFileSync(filePath, Buffer.from(dataUrl.split(',')[1]!, 'base64'));
  }

  private async visualInspect(question: string): Promise<VisualInspection> {
    const screenshot = await this.adbScreenshotBase64();
    const modelConfig = globalModelConfigManager.getModelConfig('insight');
    const response = await callAIWithObjectResponse<VisualInspection>(
      [
        {
          role: 'system',
          content: `Inspect the Android screenshot using only visible pixels. Answer the user's verification question about displayed text, numbers, icons, colors, values, charts, or state. Do not infer a successful result from what an app would normally do. If the relevant area is hidden, clipped, blank, protected, too small, or ambiguous, use verdict "uncertain". Preserve important displayed values exactly.

Return one JSON object only:
{"verdict":"yes|no|uncertain","answer":"concise conclusion","evidence":["specific visible evidence"],"visibleText":["relevant exact text"],"confidence":0.0}`,
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `Verification question: ${question}`,
            },
            {
              type: 'image_url',
              image_url: { url: screenshot, detail: 'high' },
            },
          ],
        },
      ],
      modelConfig,
    );
    if (!response.content?.verdict || !response.content.answer) {
      throw new Error('The vision model returned no usable screen inspection');
    }
    return response.content;
  }

  private adb(args: string[]) {
    const adbPath = process.env.MIDSCENE_ADB_PATH || 'adb';
    return execFileAsync(adbPath, ['-s', this.deviceId(), ...args], {
      maxBuffer: 1024 * 1024,
      timeout: 15_000,
    });
  }

  private startTask(prompt: string): AgentTask {
    if (this.activeTask || this.activePlannerRun) {
      throw new Error('Another Agent Device task or test suite is running');
    }
    const task = this.createTask(prompt);
    this.tasks.set(task.id, task);
    this.activeTask = task;
    void this.serialized(() => this.runTask(task)).catch((error) => {
      this.finishUnexpectedTaskFailure(task, error);
    });
    return task;
  }

  private createTask(
    prompt: string,
    milestoneDefinitions?: ExplorationMilestone[],
  ): AgentTask {
    const milestones = milestoneDefinitions?.map((milestone, index) => ({
      id: `goal-${index + 1}`,
      title: milestone.title,
      acceptance: milestone.acceptance,
      status: 'pending' as const,
    }));
    return {
      id: `ad-task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      prompt,
      status: 'running',
      startedAt: Date.now(),
      cancelRequested: false,
      cancelController: new AbortController(),
      eventSequence: 0,
      events: [],
      milestones: milestones?.length ? milestones : undefined,
      artifacts: {
        videoUrls: [],
        screenshotUrls: [],
        warnings: [],
      },
    };
  }

  private addEvent(
    task: AgentTask,
    kind: AgentTaskEvent['kind'],
    message: string,
    data?: unknown,
  ): void {
    const previous = task.events.at(-1);
    if (
      previous &&
      previous.kind === kind &&
      previous.message === message &&
      (kind === 'error' || kind === 'status')
    ) {
      previous.at = Date.now();
      previous.data = data;
      return;
    }
    task.events.push({
      id: `${task.id}-${++task.eventSequence}`,
      at: Date.now(),
      kind,
      message,
      data,
    });
    if (task.events.length > MAX_EVENT_COUNT) task.events.shift();
  }

  private async requestTaskCancellation(task: AgentTask): Promise<void> {
    if (task.finishedAt || task.cancelRequested) return;
    task.cancelRequested = true;
    task.status = 'cancelled';
    task.summary = 'Cancelling and releasing the Agent Device session...';
    task.sessionInterrupted = true;
    task.cancelController.abort();
    this.addEvent(task, 'status', 'Cancellation requested');
    await Promise.race([
      this.closeSession(),
      new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
    ]);
  }

  private async taskOperation<T>(
    task: AgentTask,
    label: string,
    operation: () => Promise<T>,
    timeoutMs = TASK_OPERATION_TIMEOUT_MS,
  ): Promise<T> {
    if (task.cancelRequested || task.cancelController.signal.aborted) {
      throw new TaskCancelledError();
    }

    const operationPromise = Promise.resolve().then(operation);
    operationPromise.catch(() => undefined);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let onCancel: (() => void) | undefined;
    const cancelled = new Promise<never>((_resolve, reject) => {
      onCancel = () => reject(new TaskCancelledError());
      task.cancelController.signal.addEventListener('abort', onCancel, {
        once: true,
      });
    });
    const timedOut = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        task.sessionInterrupted = true;
        void this.closeSession();
        reject(new Error(`${label} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
    });

    try {
      return await Promise.race([operationPromise, cancelled, timedOut]);
    } finally {
      if (timeout) clearTimeout(timeout);
      if (onCancel) {
        task.cancelController.signal.removeEventListener('abort', onCancel);
      }
    }
  }

  private async runTask(task: AgentTask): Promise<void> {
    const history: AgentHistoryEntry[] = [];
    let previousSnapshot = '';
    let unchangedSnapshots = 0;
    const attemptedStateActions = new Map<string, number>();
    let compareAfterMutation = false;
    let recoveryContext = '';
    let recordingStarted = false;
    let invalidDecisions = 0;

    try {
      await this.taskOperation(task, 'Agent Device session startup', () =>
        this.beginTaskSession(task),
      );
      recordingStarted = await this.taskOperation(
        task,
        'Screen recording startup',
        () => this.startTaskEvidence(task),
        30_000,
      );
      for (let step = 1; step <= MAX_AGENT_STEPS; step++) {
        if (task.cancelRequested) {
          task.status = 'cancelled';
          task.summary = 'Cancelled by user';
          return;
        }

        const snapshot = await this.captureTaskSnapshot(task);
        const snapshotFingerprint = snapshot.text.replace(/~s\d+/g, '~s#');
        if (
          compareAfterMutation &&
          snapshotFingerprint === previousSnapshot &&
          snapshot.accessibilityAvailable
        ) {
          unchangedSnapshots += 1;
        } else if (compareAfterMutation) {
          unchangedSnapshots = 0;
          recoveryContext = '';
        }
        compareAfterMutation = false;
        previousSnapshot = snapshotFingerprint;

        if (
          unchangedSnapshots === STALL_RECOVERY_AFTER ||
          unchangedSnapshots === MAX_UNCHANGED_ACTIONS - 1
        ) {
          const lastAction = history.at(-1);
          const visualResult = await this.taskOperation(
            task,
            'Stalled UI visual recovery',
            () =>
              this.visualInspect(
                `The Android accessibility tree has not changed after ${unchangedSnapshots} actions. Goal: ${task.prompt}. Last attempted action: ${lastAction ? this.actionDescription(lastAction.command, (lastAction.args || {}) as Record<string, unknown>) : 'unknown'}. Determine whether the goal or last action visibly succeeded, and identify a different visible next control or recovery action if it did not.`,
              ),
          );
          recoveryContext = `Screenshot recovery after an unchanged accessibility tree:\n${JSON.stringify(visualResult, null, 2)}`;
          this.addEvent(
            task,
            'observation',
            'Accessibility tree stayed unchanged; used screenshot vision before deciding the next action',
            visualResult,
          );
        }
        this.addEvent(
          task,
          'observation',
          `Step ${step}: accessibility snapshot`,
          {
            text: snapshot.text,
          },
        );
        this.addEvent(
          task,
          'status',
          `Step ${step}: waiting for the planning model`,
        );

        const decision = normalizeAgentDecision(
          await this.taskOperation(task, 'Agent planning', () =>
            this.decide(
              task.prompt,
              [snapshot.text, recoveryContext].filter(Boolean).join('\n\n'),
              history,
              step,
              unchangedSnapshots,
              task.milestones,
            ),
          ),
        );
        if (decision.thought) {
          this.addEvent(task, 'reasoning', decision.thought);
        }

        if (task.milestones?.length && decision.progressUpdates) {
          const previousMilestones = task.milestones;
          task.milestones = applyMilestoneUpdates(
            previousMilestones,
            decision.progressUpdates,
          );
          const newlyCompleted = task.milestones.filter(
            (milestone, index) =>
              milestone.status === 'completed' &&
              previousMilestones[index]?.status !== 'completed',
          );
          for (const milestone of newlyCompleted) {
            this.addEvent(
              task,
              'status',
              `Verified subgoal: ${milestone.title}`,
              { id: milestone.id, evidence: milestone.evidence },
            );
          }
        }

        if (decision.command === 'done') {
          if (hasPendingMilestones(task.milestones)) {
            const pending = task
              .milestones!.filter((milestone) => milestone.status === 'pending')
              .map((milestone) => `${milestone.id}: ${milestone.title}`)
              .join('; ');
            recoveryContext = `The task cannot finish yet because these planned verification subgoals remain pending: ${pending}. Continue with the first pending subgoal. Do not repeat completed subgoals.`;
            history.push({
              command: 'blocked-premature-done',
              result: recoveryContext,
              reasoning: decision.thought,
            });
            if (history.length > 8) history.shift();
            this.addEvent(
              task,
              'observation',
              'Blocked completion until the remaining exploratory subgoals are verified',
              { pending },
            );
            continue;
          }
          task.status = 'success';
          task.summary = decision.summary || 'Task completed';
          this.addEvent(task, 'status', task.summary);
          return;
        }
        if (decision.command === 'fail') {
          throw new Error(
            decision.summary || 'The agent could not complete the task',
          );
        }

        if (unchangedSnapshots >= MAX_UNCHANGED_ACTIONS) {
          throw new Error(
            `The visible UI did not respond after ${unchangedSnapshots} different recovery attempts. The task was stopped cleanly to prevent an action loop.`,
          );
        }

        const args = decision.args || {};
        const targetError = interactionTargetError(decision.command, args);
        if (targetError) {
          invalidDecisions += 1;
          recoveryContext = `The previous proposed action was not executed: ${targetError}. Choose a valid current @ref or semantic selector, or use the dedicated home/back/keyboard command.`;
          history.push({
            command: 'invalid-action',
            args: { proposedCommand: decision.command, ...args },
            result: targetError,
          });
          if (history.length > 8) history.shift();
          this.addEvent(
            task,
            'observation',
            'Blocked a malformed action and asked the agent to replan',
            { command: decision.command, args, reason: targetError },
          );
          if (invalidDecisions >= 3) {
            throw new Error(
              'The agent produced three malformed actions and the run was stopped cleanly',
            );
          }
          continue;
        }
        invalidDecisions = 0;
        const stateActionKey = this.stateActionKey(
          snapshotFingerprint,
          decision.command,
          args,
        );
        const previousAttempts = stateActionKey
          ? attemptedStateActions.get(stateActionKey) || 0
          : 0;
        if (stateActionKey && previousAttempts > 0) {
          const visualResult = await this.taskOperation(
            task,
            'Repeated action visual recovery',
            () =>
              this.visualInspect(
                `The agent wants to repeat ${this.actionDescription(decision.command, args)} on an unchanged Android screen while pursuing: ${task.prompt}. Check whether the previous action actually succeeded visually. If not, identify a different visible target or recovery action.`,
              ),
          );
          attemptedStateActions.set(stateActionKey, previousAttempts + 1);
          recoveryContext = `The repeated action was blocked. Screenshot inspection:\n${JSON.stringify(visualResult, null, 2)}\nChoose a different action, or finish if the visible evidence proves the goal.`;
          this.addEvent(
            task,
            'observation',
            'Blocked a repeated action on the same accessibility state and inspected the screen visually',
            visualResult,
          );
          history.push({
            command: 'blocked-repeat',
            args: { attemptedCommand: decision.command, ...args },
            result: visualResult,
          });
          if (history.length > 8) history.shift();
          if (previousAttempts >= 2) {
            throw new Error(
              'The agent selected the same ineffective action three times. The task was stopped cleanly after visual recovery could not find progress.',
            );
          }
          continue;
        }
        if (stateActionKey) attemptedStateActions.set(stateActionKey, 1);
        this.addEvent(task, 'action', decision.command, args);
        const result = await this.taskOperation(
          task,
          `${decision.command} action`,
          () => this.executeTaskAction(task, decision.command, args),
        );
        history.push({
          command: decision.command,
          args,
          result,
          reasoning: decision.thought,
        });
        if (history.length > 8) history.shift();
        compareAfterMutation = this.actionMayMutate(decision.command, args);
        this.addEvent(task, 'result', `${decision.command} completed`, result);
      }
      throw new Error(`Maximum step count (${MAX_AGENT_STEPS}) reached`);
    } catch (error) {
      const cancelled =
        task.cancelRequested || error instanceof TaskCancelledError;
      const completionMessage = cancelled
        ? 'Cancelled by user'
        : errorMessage(error);
      task.status = cancelled ? 'cancelled' : 'failed';
      task.summary = cancelled ? completionMessage : task.summary;
      task.error = cancelled ? undefined : completionMessage;
      this.addEvent(task, cancelled ? 'status' : 'error', completionMessage);
    } finally {
      if (task.status === 'running') {
        task.status = 'failed';
        task.error = 'Agent Run stopped without a terminal result';
        this.addEvent(task, 'error', task.error);
      }
      if (task.status === 'failed') {
        this.addEvent(
          task,
          'status',
          'The failed run is being isolated so the next run can start with a fresh Agent Device session',
        );
      }
      try {
        await this.finishTaskEvidence(task, recordingStarted);
      } catch (error) {
        this.addArtifactWarning(
          task,
          `Test evidence finalization failed: ${errorMessage(error)}`,
        );
      }
      try {
        if (task.status === 'failed') await this.closeSession();
      } catch (error) {
        this.addArtifactWarning(
          task,
          `Agent Device session cleanup failed: ${errorMessage(error)}`,
        );
      } finally {
        task.finishedAt = Date.now();
        if (this.activeTask?.id === task.id) this.activeTask = undefined;
      }
    }
  }

  private finishUnexpectedTaskFailure(task: AgentTask, error: unknown): void {
    if (task.finishedAt) return;
    const message = `Agent Run stopped unexpectedly: ${errorMessage(error)}`;
    task.status = task.cancelRequested ? 'cancelled' : 'failed';
    task.summary = task.cancelRequested ? 'Cancelled by user' : task.summary;
    task.error = task.cancelRequested ? undefined : message;
    this.addEvent(task, task.cancelRequested ? 'status' : 'error', message);
    task.finishedAt = Date.now();
    if (this.activeTask?.id === task.id) this.activeTask = undefined;
    task.sessionInterrupted = true;
    void this.closeSession();
  }

  private async captureTaskSnapshot(task: AgentTask): Promise<TaskSnapshot> {
    try {
      const snapshot = (await this.taskOperation(
        task,
        'Accessibility snapshot',
        () => this.executeCommand('snapshot', { interactiveOnly: true }),
      )) as { text: string };
      return { text: snapshot.text, accessibilityAvailable: true };
    } catch (error) {
      if (!this.isNonApplicationWindowError(error)) throw error;
      const visualResult = await this.taskOperation(
        task,
        'Screenshot vision inspection',
        () =>
          this.executeCommand('visual-inspect', {
            question: task.prompt,
          }),
      );
      this.addEvent(
        task,
        'observation',
        'System UI is not accessibility-readable; inspected the visible screen with vision',
        visualResult,
      );
      return {
        text: `The Android accessibility helper cannot inspect this system-only window. A screenshot vision inspection returned:\n${JSON.stringify(visualResult, null, 2)}`,
        accessibilityAvailable: false,
      };
    }
  }

  private actionMayMutate(
    command: AgentDecision['command'],
    args: Record<string, unknown>,
  ): boolean {
    if (['visual-inspect', 'network-status', 'wait'].includes(command)) {
      return false;
    }
    if (
      command === 'alert' &&
      (!args.action || args.action === 'get' || args.action === 'wait')
    ) {
      return false;
    }
    return true;
  }

  private async beginTaskSession(task: AgentTask): Promise<void> {
    fs.mkdirSync(this.taskArtifactDir(task), { recursive: true });
    await this.ensureSession();
    if (!this.helperReady) {
      this.addEvent(
        task,
        'observation',
        'Task started on a system-only window; screenshot vision will be used until the application accessibility tree returns',
      );
    }
  }

  private async executeTaskAction(
    task: AgentTask,
    command: AgentDecision['command'],
    args: Record<string, unknown>,
  ): Promise<unknown> {
    try {
      return await this.executeCommand(command, args);
    } catch (error) {
      if (
        command === 'scroll' &&
        errorMessage(error).includes(
          'Active application interaction viewport is unavailable',
        )
      ) {
        const result = await this.adbFallbackScroll(args);
        this.addEvent(
          task,
          'observation',
          'Agent Device viewport was unavailable; completed a small local ADB scroll and will verify it with a fresh snapshot',
          result,
        );
        return result;
      }
      if (!this.isNonApplicationWindowError(error)) throw error;

      this.helperReady = false;
      const warning = `The ${command} action may have completed, but Android accessibility could not verify its post-action state because a system or keyboard window was foreground.`;
      this.addArtifactWarning(task, warning);

      const visualResult = await this.visualInspect(
        `Inspect the current Android screen immediately after this attempted action: ${this.actionDescription(command, args)}. Report whether the intended action appears to have taken effect, whether the keyboard is visible, and the exact visible controls or text needed for the next step.`,
      );
      this.addEvent(
        task,
        'observation',
        'Post-action accessibility verification was unavailable; inspected the screen with vision',
        visualResult,
      );
      return {
        actionOutcome: 'visually-inspected-after-accessibility-failure',
        accessibilityError: errorMessage(error),
        visualResult,
      };
    }
  }

  private async adbFallbackScroll(
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const direction = stringArg(args, 'direction')!;
    const amount = normalizeAgentScrollAmount(args.amount);
    const ref = stringArg(args, 'ref', true)
      ?.replace(/^@/, '')
      .replace(/~s\d+$/, '');
    const targetRect = ref
      ? this.latestSnapshotNodes.get(ref)?.rect
      : undefined;
    const viewport = targetRect || (await this.androidScreenViewport());
    const swipe = buildFallbackSwipe(direction, amount, viewport);
    await this.adb([
      'shell',
      'input',
      'swipe',
      String(swipe.fromX),
      String(swipe.fromY),
      String(swipe.toX),
      String(swipe.toY),
      '300',
    ]);
    return {
      message: `Scrolled ${direction} with local ADB viewport fallback`,
      backend: 'local-adb-viewport-fallback',
      direction,
      amount,
      viewport,
      ...swipe,
    };
  }

  private async androidScreenViewport(): Promise<ScrollViewport> {
    const { stdout } = await this.adb(['shell', 'wm', 'size']);
    const matches = Array.from(stdout.matchAll(/(\d+)x(\d+)/g));
    const match = matches.at(-1);
    const width = Number(match?.[1]);
    const height = Number(match?.[2]);
    if (!(width > 0 && height > 0)) {
      throw new Error(`Unable to parse Android screen size: ${stdout.trim()}`);
    }
    return { x: 0, y: 0, width, height };
  }

  private async createExplorationPlan(goal: string): Promise<ExplorationPlan> {
    const modelConfig = globalModelConfigManager.getModelConfig('planning');
    const response = await callAIWithObjectResponse<ExplorationPlan>(
      [
        {
          role: 'system',
          content: `You are a senior Android system-test planner. Turn the user's test focus into a concise ordered exploratory plan of 2 to 8 independently executable Agent Run cases. Each case will start from an arbitrary current device screen and will be executed by an adaptive UI agent using accessibility plus screenshot vision.

Every case prompt must include its own navigation/recovery expectations, concrete actions, observable expected results, and a safe stopping condition. Prefer behavior and user-visible outcomes over fixed coordinates or exact menu paths. Include negative, boundary, recovery, or cross-app coverage only when relevant. Do not output .ad commands, selectors, code, or implementation commentary.

Each case must use exactly one concrete representative app, website, setting, or path. Examples introduced with "such as" are alternatives: select one of them and do not expand the case by trying another alternative after the selected target works. Keep each case achievable within five minutes, including visual verification.

For each case, return 2 to 5 ordered milestones. A milestone is a durable subgoal with an observable acceptance condition. The last milestone must describe the final visible verification and safe stopping point.

Return JSON only:
{"title":"short plan title","summary":"coverage summary","cases":[{"name":"case name","prompt":"complete natural-language test specification for one selected target","milestones":[{"title":"short subgoal","acceptance":"observable completion evidence"}]}]}`,
        },
        { role: 'user', content: goal },
      ],
      modelConfig,
    );
    const plan = response.content;
    if (!plan || !Array.isArray(plan.cases)) {
      throw new Error('The model returned no exploratory test plan');
    }
    const cases = plan.cases
      .filter(
        (item) =>
          item &&
          typeof item.name === 'string' &&
          item.name.trim() &&
          typeof item.prompt === 'string' &&
          item.prompt.trim(),
      )
      .slice(0, 8)
      .map((item) => {
        const milestones = Array.isArray(item.milestones)
          ? item.milestones
              .filter(
                (milestone) =>
                  milestone &&
                  typeof milestone.title === 'string' &&
                  milestone.title.trim() &&
                  typeof milestone.acceptance === 'string' &&
                  milestone.acceptance.trim(),
              )
              .slice(0, 5)
              .map((milestone) => ({
                title: milestone.title.trim(),
                acceptance: milestone.acceptance.trim(),
              }))
          : [];
        return {
          name: item.name.trim(),
          prompt: item.prompt.trim(),
          milestones: milestones.length >= 2 ? milestones : undefined,
        };
      });
    if (cases.length === 0) {
      throw new Error('The model returned an empty exploratory test plan');
    }
    return {
      title: plan.title?.trim() || 'Exploratory Android test',
      summary: plan.summary?.trim() || `${cases.length} exploratory cases`,
      cases,
    };
  }

  private startPlannerRun(body: Record<string, unknown>): PlannerRun {
    if (this.activeTask || this.activePlannerRun) {
      throw new Error('Another Agent Device task or test suite is running');
    }
    const caseIds = Array.isArray(body.caseIds)
      ? body.caseIds.filter(
          (value): value is string => typeof value === 'string',
        )
      : [];
    const inlineCases = Array.isArray(body.cases)
      ? body.cases
          .filter((value): value is { name: string; prompt: string } =>
            Boolean(
              value &&
                typeof value === 'object' &&
                typeof (value as { name?: unknown }).name === 'string' &&
                typeof (value as { prompt?: unknown }).prompt === 'string',
            ),
          )
          .slice(0, 20)
          .map((value, index) => {
            const rawMilestones = (value as { milestones?: unknown })
              .milestones;
            const milestones = Array.isArray(rawMilestones)
              ? rawMilestones
                  .filter((milestone): milestone is ExplorationMilestone =>
                    Boolean(
                      milestone &&
                        typeof milestone === 'object' &&
                        typeof (milestone as ExplorationMilestone).title ===
                          'string' &&
                        typeof (milestone as ExplorationMilestone)
                          .acceptance === 'string',
                    ),
                  )
                  .slice(0, 5)
                  .map((milestone) => ({
                    title: milestone.title.trim(),
                    acceptance: milestone.acceptance.trim(),
                  }))
                  .filter(
                    (milestone) => milestone.title && milestone.acceptance,
                  )
              : [];
            return {
              id: `exploration-${index + 1}`,
              name: value.name.trim(),
              prompt: value.prompt.trim(),
              milestones: milestones.length >= 2 ? milestones : undefined,
            };
          })
          .filter((value) => value.name && value.prompt)
      : [];
    const timeoutMs = this.boundedInteger(
      body.timeoutMs,
      120_000,
      1_000,
      3_600_000,
    );
    const retries = this.boundedInteger(body.retries, 1, 0, 3);
    const cases: PlannerExecutableCase[] =
      inlineCases.length > 0
        ? inlineCases
        : this.plannerStore.selected(caseIds).map((item) => ({
            id: item.id,
            name: item.name,
            prompt: item.prompt,
          }));
    if (cases.length === 0)
      throw new Error('Select at least one Agent Run case');

    const explorationGoal =
      typeof body.explorationGoal === 'string' && body.explorationGoal.trim()
        ? body.explorationGoal.trim()
        : undefined;

    const run: PlannerRun = {
      id: `ad-suite-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      status: 'running',
      startedAt: Date.now(),
      cancelRequested: false,
      options: {
        caseIds,
        timeoutMs,
        retries,
        failFast: body.failFast === true,
        explorationGoal,
      },
      cases,
      artifactUrls: [],
    };
    this.plannerRuns.set(run.id, run);
    this.activePlannerRun = run;
    void this.serialized(() => this.runPlannerSuite(run));
    return run;
  }

  private boundedInteger(
    value: unknown,
    fallback: number,
    minimum: number,
    maximum: number,
  ): number {
    if (value === undefined) return fallback;
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      throw new Error('Planner numeric options must be integers');
    }
    if (value < minimum || value > maximum) {
      throw new Error(
        `Planner value must be between ${minimum} and ${maximum}`,
      );
    }
    return value;
  }

  private async runPlannerSuite(run: PlannerRun): Promise<void> {
    const dir = path.join(this.artifactRoot(), 'planner', run.id);
    const junitPath = path.join(dir, 'junit.xml');
    fs.mkdirSync(dir, { recursive: true });
    const result: PlannerRunResult = {
      total: run.cases.length,
      executed: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      notRun: run.cases.length,
      durationMs: 0,
      tests: [],
    };
    run.result = result;
    try {
      for (const testCase of run.cases) {
        if (run.cancelRequested) break;
        if (run.options.failFast && result.failed > 0) break;
        const test = await this.runPlannerCase(run, testCase);
        result.tests.push(test);
        result.executed += 1;
        result.notRun = result.total - result.executed;
        result.durationMs = Date.now() - run.startedAt;
        if (test.status === 'passed') result.passed += 1;
        else if (test.status === 'failed') result.failed += 1;
        else result.skipped += 1;
        run.artifactUrls.push(...test.artifactUrls);
      }
      run.status = run.cancelRequested
        ? 'cancelled'
        : result.failed > 0
          ? 'failed'
          : 'passed';
    } catch (error) {
      run.status = run.cancelRequested ? 'cancelled' : 'failed';
      run.error = errorMessage(error);
    } finally {
      run.finishedAt = Date.now();
      result.durationMs = run.finishedAt - run.startedAt;
      try {
        fs.writeFileSync(junitPath, this.plannerJunitXml(run), 'utf8');
        fs.writeFileSync(
          path.join(dir, 'result.json'),
          JSON.stringify(
            {
              id: run.id,
              status: run.status,
              startedAt: run.startedAt,
              finishedAt: run.finishedAt,
              options: run.options,
              result: run.result,
              error: run.error,
            },
            null,
            2,
          ),
          'utf8',
        );
        fs.writeFileSync(
          path.join(dir, 'report.html'),
          this.plannerReportHtml(run),
          'utf8',
        );
        run.reportUrl = this.artifactUrl(path.join(dir, 'report.html'));
        if (fs.existsSync(junitPath)) {
          run.junitUrl = this.artifactUrl(junitPath);
        }
        run.artifactUrls.push(
          ...this.listArtifactFiles(dir)
            .filter((filePath) => !filePath.endsWith('report.html'))
            .map((filePath) => this.artifactUrl(filePath)),
        );
        run.artifactUrls = [...new Set(run.artifactUrls)];
      } catch (error) {
        warnAgentDevice(
          `Could not finalize planner report: ${errorMessage(error)}`,
        );
      }
      if (this.activePlannerRun?.id === run.id) {
        this.activePlannerRun = undefined;
      }
    }
  }

  private async runPlannerCase(
    run: PlannerRun,
    testCase: PlannerExecutableCase,
  ): Promise<PlannerTestResult> {
    const startedAt = Date.now();
    const attemptFailures: Array<{ attempt: number; message: string }> = [];
    let finalTask: AgentTask | undefined;

    for (let attempt = 1; attempt <= run.options.retries + 1; attempt++) {
      if (run.cancelRequested) break;
      const task = this.createTask(testCase.prompt, testCase.milestones);
      this.tasks.set(task.id, task);
      this.activePlannerTask = task;
      let timedOut = false;
      const timeout = setTimeout(() => {
        if (!shouldCancelPlannerTaskOnTimeout(task.status)) return;
        timedOut = true;
        this.addEvent(
          task,
          'error',
          `Case exceeded its ${run.options.timeoutMs} ms timeout`,
        );
        void this.requestTaskCancellation(task);
      }, run.options.timeoutMs);
      try {
        await this.runTask(task);
      } finally {
        clearTimeout(timeout);
        if (this.activePlannerTask?.id === task.id) {
          this.activePlannerTask = undefined;
        }
      }
      if (timedOut) {
        task.status = 'failed';
        task.error = `Agent Run timed out after ${run.options.timeoutMs} ms`;
      }
      finalTask = task;
      if (task.status === 'success') break;
      attemptFailures.push({
        attempt,
        message: task.error || task.summary || task.status,
      });
      if (attempt <= run.options.retries && !run.cancelRequested) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }

    if (!finalTask) {
      return {
        file: testCase.id,
        title: testCase.name,
        prompt: testCase.prompt,
        status: 'skipped',
        durationMs: Date.now() - startedAt,
        attempts: 0,
        attemptFailures,
        artifactUrls: [],
      };
    }
    const artifactUrls = [
      ...(finalTask.artifacts?.videoUrls || []),
      ...(finalTask.artifacts?.screenshotUrls || []),
    ];
    if (finalTask.artifacts?.reportUrl) {
      artifactUrls.push(finalTask.artifacts.reportUrl);
    }
    return {
      file: testCase.id,
      title: testCase.name,
      prompt: testCase.prompt,
      status: finalTask.status === 'success' ? 'passed' : 'failed',
      durationMs: Date.now() - startedAt,
      attempts:
        attemptFailures.length + (finalTask.status === 'success' ? 1 : 0),
      attemptFailures,
      error:
        finalTask.status === 'success'
          ? undefined
          : {
              code:
                finalTask.status === 'cancelled'
                  ? 'CANCELLED'
                  : 'AGENT_RUN_FAILED',
              message:
                finalTask.error || finalTask.summary || 'Agent Run failed',
            },
      reportUrl: finalTask.artifacts?.reportUrl,
      artifactUrls,
    };
  }

  private listArtifactFiles(root: string): string[] {
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
      const filePath = path.join(root, entry.name);
      return entry.isDirectory()
        ? this.listArtifactFiles(filePath)
        : [filePath];
    });
  }

  private artifactUrl(filePath: string): string {
    const relative = path.relative(this.artifactRoot(), filePath);
    return `/agent-device/artifacts/${relative
      .split(path.sep)
      .map(encodeURIComponent)
      .join('/')}`;
  }

  private plannerReportHtml(run: PlannerRun): string {
    const result = run.result;
    const rows = (result?.tests || [])
      .map(
        (test) =>
          `<tr><td><strong>${escapeHtml(test.title)}</strong><pre>${escapeHtml(test.prompt)}</pre></td><td>${escapeHtml(test.status)}</td><td>${escapeHtml(test.attempts)}</td><td>${escapeHtml(test.durationMs)} ms</td><td>${test.reportUrl ? `<a href="${escapeHtml(test.reportUrl)}">Evidence report</a>` : ''}${test.error ? `<pre>${escapeHtml(JSON.stringify({ error: test.error, attempts: test.attemptFailures }, null, 2))}</pre>` : ''}</td></tr>`,
      )
      .join('');
    const statusColor = run.status === 'passed' ? '#15803d' : '#b91c1c';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Adaptive Agent Run Report</title><style>body{margin:0;background:#f5f6f8;color:#1f2937;font:14px Arial,sans-serif}header,main{max-width:1100px;margin:auto;padding:24px}header{background:#fff;border-bottom:1px solid #dfe3e8}h1{margin:0 0 12px;font-size:24px}.status{color:${statusColor};font-weight:700}.metrics{display:flex;gap:20px;margin:18px 0}.metrics strong{display:block;font-size:22px}table{width:100%;border-collapse:collapse;background:#fff}th,td{padding:9px;border:1px solid #dfe3e8;text-align:left;vertical-align:top}a{color:#1677ff}pre{max-width:520px;margin:6px 0 0;overflow:auto;white-space:pre-wrap;word-break:break-word;font-size:11px}@media(max-width:720px){header,main{padding:14px}table{display:block;overflow:auto}}</style></head><body><header><h1>Adaptive Agent Run Report</h1><div class="status">${escapeHtml(run.status.toUpperCase())}</div>${run.options.explorationGoal ? `<p>${escapeHtml(run.options.explorationGoal)}</p>` : ''}<div class="metrics"><span><strong>${result?.total || 0}</strong>Total</span><span><strong>${result?.passed || 0}</strong>Passed</span><span><strong>${result?.failed || 0}</strong>Failed</span><span><strong>${result?.notRun || 0}</strong>Not run</span><span><strong>${result?.durationMs || 0}</strong>ms</span></div>${run.error ? `<p>${escapeHtml(run.error)}</p>` : ''}</header><main><table><thead><tr><th>Case and intent</th><th>Status</th><th>Attempts</th><th>Duration</th><th>Evidence</th></tr></thead><tbody>${rows}</tbody></table></main></body></html>`;
  }

  private plannerJunitXml(run: PlannerRun): string {
    const result = run.result;
    const testCases = (result?.tests || [])
      .map((test) => {
        const name = test.title;
        const time = test.durationMs / 1000;
        const error = test.error;
        const body =
          test.status === 'skipped'
            ? '<skipped/>'
            : error
              ? `<failure type="${escapeHtml(error.code || 'failure')}" message="${escapeHtml(error.message || 'Test failed')}">${escapeHtml(JSON.stringify(test.attemptFailures, null, 2))}</failure>`
              : '';
        return `<testcase classname="agent-device" name="${escapeHtml(name)}" time="${time.toFixed(3)}">${body}</testcase>`;
      })
      .join('');
    return `<?xml version="1.0" encoding="UTF-8"?><testsuite name="Agent Device Planner" tests="${result?.total || 0}" failures="${result?.failed || 0}" skipped="${result?.skipped || 0}" time="${((result?.durationMs || 0) / 1000).toFixed(3)}">${testCases}</testsuite>\n`;
  }

  private artifactRoot(): string {
    return path.resolve(process.cwd(), 'midscene_run', 'agent-device');
  }

  private taskArtifactDir(task: AgentTask): string {
    return path.join(this.artifactRoot(), task.id);
  }

  private taskArtifactUrl(task: AgentTask, fileName: string): string {
    return `/agent-device/artifacts/${encodeURIComponent(task.id)}/${encodeURIComponent(fileName)}`;
  }

  private addArtifactWarning(task: AgentTask, warning: string): void {
    task.artifacts?.warnings.push(warning);
    this.addEvent(task, 'status', warning);
  }

  private async startTaskEvidence(task: AgentTask): Promise<boolean> {
    const dir = this.taskArtifactDir(task);
    fs.mkdirSync(dir, { recursive: true });
    let recordingStarted = false;
    try {
      await this.executeCommand('record', {
        action: 'start',
        path: path.join(dir, 'run.mp4'),
        recordingScope: 'device',
        fps: 15,
        maxSize: 1080,
        quality: 'medium',
        hideTouches: false,
        noRecord: true,
      });
      if (task.cancelRequested) return false;
      recordingStarted = true;
      this.addEvent(task, 'status', 'Screen recording started');
    } catch (error) {
      if (task.cancelRequested) return false;
      this.addArtifactWarning(
        task,
        `Screen recording unavailable: ${errorMessage(error)}`,
      );
    }

    if (task.cancelRequested) return recordingStarted;
    try {
      const fileName = 'start.png';
      await this.adbScreenshotFile(path.join(dir, fileName));
      if (task.cancelRequested) return recordingStarted;
      task.artifacts?.screenshotUrls.push(this.taskArtifactUrl(task, fileName));
    } catch (error) {
      if (task.cancelRequested) return recordingStarted;
      this.addArtifactWarning(
        task,
        `Start screenshot unavailable: ${errorMessage(error)}`,
      );
    }
    return recordingStarted;
  }

  private async finishTaskEvidence(
    task: AgentTask,
    recordingStarted: boolean,
  ): Promise<void> {
    const dir = this.taskArtifactDir(task);
    try {
      const fileName = 'final.png';
      await this.adbScreenshotFile(path.join(dir, fileName));
      task.artifacts?.screenshotUrls.push(this.taskArtifactUrl(task, fileName));
    } catch (error) {
      this.addArtifactWarning(
        task,
        `Final screenshot unavailable: ${errorMessage(error)}`,
      );
    }

    if (recordingStarted && task.sessionInterrupted) {
      this.addArtifactWarning(
        task,
        'Screen recording was interrupted when the Agent Device session was released.',
      );
    } else if (recordingStarted) {
      try {
        await this.taskOperation(
          task,
          'Screen recording finalization',
          () =>
            this.executeCommand('record', { action: 'stop', noRecord: true }),
          15_000,
        );
      } catch (error) {
        this.addArtifactWarning(
          task,
          `Screen recording could not be finalized: ${errorMessage(error)}`,
        );
      }
    }

    if (fs.existsSync(dir)) {
      const videoFiles = fs
        .readdirSync(dir)
        .filter((fileName) => fileName.toLowerCase().endsWith('.mp4'))
        .sort();
      task.artifacts!.videoUrls = videoFiles.map((fileName) =>
        this.taskArtifactUrl(task, fileName),
      );
    }

    try {
      const reportName = 'report.html';
      fs.writeFileSync(
        path.join(dir, reportName),
        this.taskReportHtml(task),
        'utf8',
      );
      task.artifacts!.reportUrl = this.taskArtifactUrl(task, reportName);
      this.addEvent(task, 'status', 'Test evidence report is ready');
    } catch (error) {
      this.addArtifactWarning(
        task,
        `Test report unavailable: ${errorMessage(error)}`,
      );
    }
  }

  private taskReportHtml(task: AgentTask): string {
    const statusColor = task.status === 'success' ? '#15803d' : '#b91c1c';
    const videos = (task.artifacts?.videoUrls || [])
      .map((url, index) => {
        const source = `./${escapeHtml(decodeURIComponent(url.split('/').at(-1) || 'run.mp4'))}`;
        return `<section><h2>Recording ${index + 1}</h2><video controls preload="metadata" src="${source}"></video><p><a href="${source}" download>Download video</a></p></section>`;
      })
      .join('');
    const screenshots = (task.artifacts?.screenshotUrls || [])
      .map((url, index) => {
        const source = `./${escapeHtml(decodeURIComponent(url.split('/').at(-1) || 'screen.png'))}`;
        return `<figure><img src="${source}" alt="Task screenshot ${index + 1}"><figcaption>${index === 0 ? 'Before task' : 'After task'}</figcaption></figure>`;
      })
      .join('');
    const events = task.events
      .map(
        (event) =>
          `<tr><td>${escapeHtml(new Date(event.at).toLocaleString())}</td><td>${escapeHtml(event.kind)}</td><td>${escapeHtml(event.message)}</td><td><pre>${escapeHtml(event.data === undefined ? '' : JSON.stringify(event.data, null, 2))}</pre></td></tr>`,
      )
      .join('');
    const warnings = (task.artifacts?.warnings || [])
      .map((warning) => `<li>${escapeHtml(warning)}</li>`)
      .join('');
    const milestones = task.milestones?.length
      ? `<section><h2>Verification progress</h2><ol>${task.milestones.map((milestone) => `<li><strong>${escapeHtml(milestone.status.toUpperCase())}: ${escapeHtml(milestone.title)}</strong><div>${escapeHtml(milestone.acceptance)}</div>${milestone.evidence ? `<div>${escapeHtml(milestone.evidence)}</div>` : ''}</li>`).join('')}</ol></section>`
      : '';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agent Device Test Report</title><style>body{margin:0;background:#f5f6f8;color:#1f2937;font:14px Arial,sans-serif}header,main{max-width:1100px;margin:auto;padding:24px}header{background:#fff;border-bottom:1px solid #dfe3e8}h1{margin:0 0 12px;font-size:24px}h2{font-size:16px}.status{color:${statusColor};font-weight:700}.summary{white-space:pre-wrap}.media{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px}section,figure{margin:0 0 16px;padding:16px;background:#fff;border:1px solid #dfe3e8;border-radius:6px}video,img{display:block;width:100%;max-height:680px;object-fit:contain;background:#111}figcaption{margin-top:8px;color:#64748b}table{width:100%;border-collapse:collapse;background:#fff}th,td{padding:9px;border:1px solid #dfe3e8;text-align:left;vertical-align:top}pre{max-width:460px;margin:0;overflow:auto;white-space:pre-wrap;word-break:break-word;font-size:11px}@media(max-width:720px){header,main{padding:14px}table{display:block;overflow:auto}}</style></head><body><header><h1>Agent Device Test Report</h1><div class="status">${escapeHtml(task.status.toUpperCase())}</div><p>${escapeHtml(task.prompt)}</p><p class="summary">${escapeHtml(task.summary || task.error || '')}</p></header><main>${warnings ? `<section><h2>Evidence warnings</h2><ul>${warnings}</ul></section>` : ''}${milestones}<h2>Evidence</h2><div class="media">${videos}${screenshots}</div><h2>Execution timeline</h2><table><thead><tr><th>Time</th><th>Type</th><th>Message</th><th>Data</th></tr></thead><tbody>${events}</tbody></table></main></body></html>`;
  }

  private stateActionKey(
    snapshotFingerprint: string,
    command: string,
    args: Record<string, unknown>,
  ): string | undefined {
    if (!['click', 'press', 'longpress', 'fill'].includes(command)) {
      return undefined;
    }
    return `${snapshotFingerprint}\n${this.actionDescription(command, args)}`;
  }

  private actionDescription(
    command: string,
    args: Record<string, unknown>,
  ): string {
    const ref = typeof args.ref === 'string' ? args.ref : undefined;
    if (ref) {
      const refName = ref.replace(/^@/, '').replace(/~s\d+$/, '');
      const node = this.latestSnapshotNodes.get(refName);
      const semanticTarget =
        node?.label || node?.value || node?.identifier || refName;
      return `${command} ${JSON.stringify(semanticTarget)}`;
    }
    if (typeof args.selector === 'string') {
      return `${command} selector=${JSON.stringify(args.selector)}`;
    }
    return `${command} ${JSON.stringify(args)}`;
  }

  private async decide(
    goal: string,
    snapshot: string,
    history: AgentHistoryEntry[],
    step: number,
    unchangedSnapshots: number,
    milestones?: AgentMilestone[],
  ): Promise<AgentDecision> {
    const modelConfig = globalModelConfigManager.getModelConfig('planning');
    const response = await callAIWithObjectResponse<AgentDecision>(
      [
        {
          role: 'system',
          content: `You control one Android device through agent-device accessibility snapshots, with screenshot vision available as a verification fallback. Choose exactly one next action. Prefer current @refs or semantic selectors over coordinates. Never invent a ref. Nodes marked clickable are action targets. When visible text has a clickable parent, click the parent's @ref. After each action the UI will be inspected again. Never repeat an action when the accessibility tree did not change. Use scroll for off-screen content; coordinate swipe is not available.

Treat requested state changes as idempotent: when the current snapshot or visual evidence shows that a requested state is already satisfied, do not toggle it away and do not fail. Mark that subgoal complete in your thought, remember confirmed completed subgoals from recent action reasoning after navigating away, and continue with the remaining parts of the goal. Do not revisit a completed subgoal unless fresh evidence shows it is no longer satisfied.

When persistent test progress is provided, work on the first pending subgoal and preserve completed ones. Report newly proven subgoals in progressUpdates as [{"id":"goal-1","evidence":"specific current snapshot or visual evidence"}]. Never report completion from intention or an action result alone. Do not use done while a planned subgoal remains pending.

Use visual-inspect when the goal requires verifying what is visibly rendered, including text, numbers, measurements, icons, colors, charts, images, status-bar content, or values missing from the accessibility snapshot. It inspects the current screenshot and must receive args.question containing the exact fact to verify. Do not use ADB state as proof of a visible UI result. network-status is optional diagnostic data about the radio, not visual proof. Do not repeatedly call visual-inspect after it already returned a conclusive verdict.

Scroll in small increments so nearby controls are not skipped. Use amount 0.2 to 0.3 and include the scrollable container ref when one is available. Inspect the new snapshot before deciding whether another scroll is needed; do not immediately reverse direction after one scroll merely because the target is still not visible.

For Android runtime permission prompts and native blocking dialogs, use alert with action get, wait, accept, or dismiss instead of guessing a coordinate. After any UI mutation, use only refs from the newest snapshot.

Return one JSON object only:
{"thought":"short reason","command":"click|press|longpress|fill|type|scroll|visual-inspect|network-status|alert|keyboard|back|home|wait|done|fail","args":{},"progressUpdates":[],"summary":"only for done/fail"}

Target args: {"ref":"@e1~s2"} or {"selector":"role=button label=Settings"}; coordinates only when accessibility has no target. Use the dedicated home and back commands for system navigation; never express them as press with a key. fill also needs text. type needs text. scroll needs direction (up/down/left/right), the scrollable ref when available, and optional amount between 0.2 and 0.3. visual-inspect needs question. network-status takes no args. alert needs action and optional timeoutMs. keyboard needs action such as enter, hide, or dismiss. wait uses durationMs. Use done only when the accessibility snapshot or visual-inspect result proves the goal is complete. Treat a visual verdict of uncertain as unproven.`,
        },
        {
          role: 'user',
          content: buildAgentPlanningContext({
            goal,
            step,
            maxSteps: MAX_AGENT_STEPS,
            unchangedSnapshots,
            history,
            snapshot,
            milestones,
          }),
        },
      ],
      modelConfig,
    );
    if (!response.content?.command) {
      throw new Error('The model returned no agent-device command');
    }
    return response.content;
  }

  private taskView(task: AgentTask) {
    return {
      id: task.id,
      prompt: task.prompt,
      status: task.status,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      summary: task.summary,
      error: task.error,
      events: task.events,
      artifacts: task.artifacts,
      milestones: task.milestones,
      canSaveCase: task.status === 'success',
    };
  }

  private latestTaskView():
    | ReturnType<AgentDeviceController['taskView']>
    | Record<string, unknown>
    | undefined {
    const latestTask = Array.from(this.tasks.values()).sort(
      (left, right) => right.startedAt - left.startedAt,
    )[0];
    if (latestTask) return this.taskView(latestTask);

    const root = this.artifactRoot();
    if (!fs.existsSync(root)) return undefined;
    const recovered = fs
      .readdirSync(root, { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && entry.name.startsWith('ad-task-'),
      )
      .map((entry) => {
        const dir = path.join(root, entry.name);
        return { id: entry.name, dir, modifiedAt: fs.statSync(dir).mtimeMs };
      })
      .filter(({ dir }) => fs.existsSync(path.join(dir, 'report.html')))
      .sort((left, right) => right.modifiedAt - left.modifiedAt)[0];
    if (!recovered) return undefined;

    const files = fs.readdirSync(recovered.dir);
    const artifactUrl = (fileName: string) =>
      `/agent-device/artifacts/${encodeURIComponent(recovered.id)}/${encodeURIComponent(fileName)}`;
    return {
      id: recovered.id,
      prompt: 'Recovered Agent Run',
      status: 'success',
      finishedAt: recovered.modifiedAt,
      summary:
        'The latest completed Agent Run was restored from its artifacts.',
      events: [],
      artifacts: {
        reportUrl: files.includes('report.html')
          ? artifactUrl('report.html')
          : undefined,
        videoUrls: files
          .filter((fileName) => fileName.toLowerCase().endsWith('.mp4'))
          .map(artifactUrl),
        screenshotUrls: ['start.png', 'final.png']
          .filter((fileName) => files.includes(fileName))
          .map(artifactUrl),
        warnings: [],
      },
      canSaveCase: false,
    };
  }
}
