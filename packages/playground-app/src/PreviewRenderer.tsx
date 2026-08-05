import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CloseOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  LoadingOutlined,
  PauseOutlined,
  PlayCircleOutlined,
  PlaySquareOutlined,
  PlusOutlined,
  SaveOutlined,
  SendOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import type {
  PlaygroundRuntimeInfo,
  PlaygroundSDK,
} from '@midscene/playground';
import {
  ScreenshotViewer,
  type ScreenshotViewerMode,
  generateYAML,
  useEnvConfig,
  useTheme,
} from '@midscene/visualizer';
import { WebCodecsVideoDecoder } from '@yume-chan/scrcpy-decoder-webcodecs';
import {
  Alert,
  Button,
  Checkbox,
  Divider,
  Input,
  Popover,
  Select,
  Tooltip,
  message,
} from 'antd';
import React, {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

// Esbuild leaves `.tsx` on the classic JSX transform here (tsconfig sets
// `jsx: preserve`), so JSX in this file compiles to `React.createElement`.
// Keep a runtime reference to React or biome will strip the import as
// type-only, breaking SSR/test renders.
void React;
import { AgentDevicePlanner } from './AgentDevicePlanner';
import {
  DeviceInteractionLayer,
  type DeviceSize,
} from './DeviceInteractionLayer';
import { type ScrcpyErrorOverlayRenderer, ScrcpyPanel } from './ScrcpyPanel';
import {
  type ManualDragActionType,
  buildManualDragInteractPayload,
} from './manual-interaction';
import {
  normalizePlannerSteps,
  parseImportedPlannerScripts,
} from './planner-import';
import {
  normalizeRuntimeDeviceType,
  resolvePreviewConnectionInfo,
} from './runtime-info';
import type { ScrcpyPreviewStatus } from './scrcpy-preview';

interface PreviewRendererProps {
  connectingOverlay?: ReactNode;
  onDeviceSizeChange?: (size: { width: number; height: number } | null) => void;
  onScrcpyStatusChange?: (
    status: ScrcpyPreviewStatus,
    statusText: string,
  ) => void;
  renderErrorOverlay?: ScrcpyErrorOverlayRenderer;
  scrcpyViewportStyle?: CSSProperties;
  screenshotViewerMode?: ScreenshotViewerMode;
  playgroundSDK: PlaygroundSDK;
  runtimeInfo: PlaygroundRuntimeInfo | null;
  serverUrl: string;
  serverOnline: boolean;
  isUserOperating: boolean;
  automationMode?: 'midscene' | 'agent-device';
  agentDeviceBusy?: boolean;
  agentPlannerRefreshToken?: number;
}

function isNonLocalhostHttp(): boolean {
  try {
    const { protocol, hostname } = window.location;
    if (protocol !== 'http:') return false;
    return (
      hostname !== 'localhost' && hostname !== '127.0.0.1' && hostname !== '::1'
    );
  } catch {
    return false;
  }
}

type PlannerReport = {
  html: string;
  stepIndex: number;
  updatedAt: number;
  steps: PlannerStepReport[];
};

type PlannerStepReport = {
  html: string;
  stepIndex: number;
  title: string;
  status: 'success' | 'failed';
  updatedAt: number;
};

type AdbConsoleEntry = {
  id: string;
  command: string;
  rawCommand?: string;
  status: 'running' | 'success' | 'failed';
  startedAt: number;
  finishedAt?: number;
  output?: string;
  error?: string;
};

function escapeScriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildCombinedPlannerReport(script: any, reports: PlannerStepReport[]) {
  const safeTitle = escapeHtmlText(
    String(script.name || 'Midscene planner report'),
  );
  const reportPayload = reports.map((report) => ({
    title: report.title,
    status: report.status,
    stepIndex: report.stepIndex,
    updatedAt: report.updatedAt,
    html: report.html,
  }));

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    body { margin: 0; font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8fafc; color: #0f172a; }
    header { padding: 16px 20px; background: #0f172a; color: #fff; }
    h1 { margin: 0; font-size: 18px; line-height: 1.35; }
    .summary { margin-top: 6px; color: #cbd5e1; font-size: 13px; }
    .tabs { display: flex; gap: 8px; padding: 12px 16px; overflow-x: auto; background: #e2e8f0; border-bottom: 1px solid #cbd5e1; }
    button { border: 1px solid #cbd5e1; background: #fff; color: #334155; border-radius: 6px; padding: 7px 10px; cursor: pointer; white-space: nowrap; font-size: 13px; }
    button.active { border-color: #0ea5e9; color: #0369a1; background: #e0f2fe; }
    button.failed { border-color: #fecaca; color: #b91c1c; }
    main { height: calc(100vh - 105px); }
    iframe { width: 100%; height: 100%; border: 0; background: #fff; }
  </style>
</head>
<body>
  <header>
    <h1>${safeTitle}</h1>
    <div class="summary">${reports.length} report${reports.length === 1 ? '' : 's'} captured from the planner run</div>
  </header>
  <div class="tabs" id="tabs"></div>
  <main><iframe id="report-frame" title="Planner step report"></iframe></main>
  <script id="report-data" type="application/json">${escapeScriptJson(reportPayload)}</script>
  <script>
    const reports = JSON.parse(document.getElementById('report-data').textContent || '[]');
    const tabs = document.getElementById('tabs');
    const frame = document.getElementById('report-frame');
    function selectReport(index) {
      const report = reports[index];
      if (!report) return;
      frame.srcdoc = report.html;
      [...tabs.children].forEach((tab, tabIndex) => {
        tab.classList.toggle('active', tabIndex === index);
      });
    }
    reports.forEach((report, index) => {
      const button = document.createElement('button');
      button.textContent = report.title;
      if (report.status === 'failed') button.classList.add('failed');
      button.addEventListener('click', () => selectReport(index));
      tabs.appendChild(button);
    });
    selectReport(0);
  </script>
</body>
</html>`;
}

const createDefaultPlannerConfig = () => ({
  clearCache: false,
  packageName: '',
  terminateApp: false,
  preAdbCommand: '',
  toggleWifiBefore: 'keep',
  toggleMobileDataBefore: 'keep',
  airplaneModeBefore: 'keep',
  retryCount: 0,
  delayAfterMs: 1000,
  captureLogcat: true,
  stopOnFailure: true,
});

type PlannerScriptDraft = {
  name: string;
  stepsText: string;
};

function plannerStepsToText(steps: any[]): string {
  return (steps || [])
    .map((step) => {
      const type = String(step?.type || 'aiAct');
      const prompt =
        typeof step?.prompt === 'string'
          ? step.prompt
          : step?.params
            ? JSON.stringify(step.params)
            : '';
      return `${type}: ${prompt}`;
    })
    .join('\n');
}

function parsePlannerStepsText(text: string, scriptName: string): any[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  const scripts = parseImportedPlannerScripts(trimmed, `${scriptName}.yaml`);
  return normalizePlannerSteps(scripts.flatMap((script) => script.steps || []));
}

function getExecutionReportHTML(result: unknown): string | null {
  if (!result || typeof result !== 'object' || !('reportHTML' in result)) {
    return null;
  }

  const reportHTML = (result as { reportHTML?: unknown }).reportHTML;
  return typeof reportHTML === 'string' && reportHTML ? reportHTML : null;
}

function getExecutionErrorMessage(result: unknown): string | null {
  if (!result || typeof result !== 'object') {
    return null;
  }

  if ('pass' in result && (result as { pass?: unknown }).pass === false) {
    const thought = (result as { thought?: unknown }).thought;
    return typeof thought === 'string' && thought
      ? `Assertion failed: ${thought}`
      : 'Assertion failed';
  }

  if (!('error' in result)) return null;

  const error = (result as { error?: unknown }).error;
  if (!error) return null;
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && 'message' in error) {
    const messageValue = (error as { message?: unknown }).message;
    if (typeof messageValue === 'string') return messageValue;
  }
  return JSON.stringify(error) || String(error);
}

function formatAdbError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) {
    const messageValue = (error as { message?: unknown }).message;
    if (typeof messageValue === 'string') return messageValue;
  }
  return JSON.stringify(error) || String(error);
}

function formatAdbResult(value: unknown): { output: string; error?: string } {
  if (
    value &&
    typeof value === 'object' &&
    'error' in value &&
    typeof (value as { error?: unknown }).error === 'string' &&
    (value as { error?: string }).error
  ) {
    return {
      output: formatAdbError((value as { error: string }).error),
      error: (value as { error: string }).error,
    };
  }

  const result =
    value && typeof value === 'object' && 'result' in value
      ? (value as { result?: unknown }).result
      : value;

  if (typeof result === 'string') {
    return { output: result || '(no output)' };
  }

  if (result === undefined || result === null || result === '') {
    return { output: '(no output)' };
  }

  return { output: JSON.stringify(result, null, 2) };
}

function normalizeAdbShellCommand(command: string): string {
  return command
    .trim()
    .replace(/^adb(?:\.exe)?(?:\s+-s\s+\S+)?\s+shell\s+/i, '')
    .trim();
}

export function PreviewRenderer({
  connectingOverlay,
  onDeviceSizeChange,
  onScrcpyStatusChange,
  renderErrorOverlay,
  scrcpyViewportStyle,
  screenshotViewerMode,
  playgroundSDK,
  runtimeInfo,
  serverUrl,
  serverOnline,
  isUserOperating,
  automationMode = 'midscene',
  agentDeviceBusy = false,
  agentPlannerRefreshToken,
}: PreviewRendererProps) {
  const previewConnection = resolvePreviewConnectionInfo(
    runtimeInfo,
    serverUrl,
  );

  const { isDarkMode } = useTheme();

  const [deviceSize, setDeviceSize] = useState<DeviceSize | null>(null);

  // Test Planner States
  const [showTestPlanner, setShowTestPlanner] = useState(true);
  const [plannerScripts, setPlannerScripts] = useState<any[]>([]);
  const [plannerRunning, setPlannerRunning] = useState(false);
  const [activeScriptId, setActiveScriptId] = useState<string | null>(null);
  const [activeStepIndex, setActiveStepIndex] = useState<number>(-1);
  const [plannerLogs, setPlannerLogs] = useState<Record<string, string[]>>({});
  const [plannerLogcats, setPlannerLogcats] = useState<Record<string, string>>(
    {},
  );
  const [plannerReports, setPlannerReports] = useState<
    Record<string, PlannerReport>
  >({});
  const [expandedScriptId, setExpandedScriptId] = useState<string | null>(null);
  const [editingScriptId, setEditingScriptId] = useState<string | null>(null);
  const [scriptDrafts, setScriptDrafts] = useState<
    Record<string, PlannerScriptDraft>
  >({});
  const [adbCommand, setAdbCommand] = useState('ping -c 4 8.8.8.8');
  const [adbConsoleEntries, setAdbConsoleEntries] = useState<AdbConsoleEntry[]>(
    [],
  );
  const [adbConsoleRunning, setAdbConsoleRunning] = useState(false);

  const envConfig = useEnvConfig();

  const fileInputRefYml = useRef<HTMLInputElement>(null);
  const fileInputRefPlan = useRef<HTMLInputElement>(null);

  const triggerYmlUpload = () => {
    fileInputRefYml.current?.click();
  };
  const triggerPlanUpload = () => {
    fileInputRefPlan.current?.click();
  };

  const runAdbConsoleCommand = useCallback(
    async (nextCommand?: string) => {
      const rawCommand = (nextCommand ?? adbCommand).trim();
      const command = normalizeAdbShellCommand(rawCommand);
      if (!command || adbConsoleRunning) return;

      setAdbCommand(rawCommand);
      setAdbConsoleRunning(true);
      const entryId = `adb-${Date.now()}-${Math.random()}`;
      const startedAt = Date.now();
      const pendingEntry: AdbConsoleEntry = {
        id: entryId,
        command,
        rawCommand: rawCommand === command ? undefined : rawCommand,
        status: 'running',
        startedAt,
      };

      setAdbConsoleEntries((prev) => [pendingEntry, ...prev].slice(0, 20));

      try {
        const response = await playgroundSDK.executeAction(
          'RunAdbShell',
          {
            type: 'RunAdbShell',
            params: { command },
          },
          {},
        );
        const { output, error } = formatAdbResult(response);
        const finishedAt = Date.now();
        setAdbConsoleEntries((prev) =>
          prev.map((entry) =>
            entry.id === entryId
              ? {
                  ...entry,
                  status: error ? 'failed' : 'success',
                  output,
                  error,
                  finishedAt,
                }
              : entry,
          ),
        );
      } catch (error) {
        const finishedAt = Date.now();
        setAdbConsoleEntries((prev) =>
          prev.map((entry) =>
            entry.id === entryId
              ? {
                  ...entry,
                  status: 'failed',
                  output: formatAdbError(error),
                  error: formatAdbError(error),
                  finishedAt,
                }
              : entry,
          ),
        );
      } finally {
        setAdbConsoleRunning(false);
      }
    },
    [adbCommand, adbConsoleRunning, playgroundSDK],
  );

  const moveScript = useCallback(
    (index: number, direction: 'up' | 'down') => {
      if (direction === 'up' && index === 0) return;
      if (direction === 'down' && index === plannerScripts.length - 1) return;

      const targetIdx = direction === 'up' ? index - 1 : index + 1;
      const next = [...plannerScripts];
      const temp = next[index];
      next[index] = next[targetIdx];
      next[targetIdx] = temp;

      setPlannerScripts(next);
    },
    [plannerScripts],
  );

  const startEditScript = useCallback((script: any) => {
    setScriptDrafts((prev) => ({
      ...prev,
      [script.id]: {
        name: script.name || '',
        stepsText: plannerStepsToText(script.steps || []),
      },
    }));
    setExpandedScriptId(script.id);
    setEditingScriptId(script.id);
  }, []);

  const addNewScript = useCallback(() => {
    const id = `script-${Date.now()}-${Math.random()}`;
    const script = {
      id,
      name: 'New Script',
      steps: [],
      status: 'pending' as const,
      config: createDefaultPlannerConfig(),
      isDraftNew: true,
    };
    setPlannerScripts((prev) => [...prev, script]);
    setScriptDrafts((prev) => ({
      ...prev,
      [id]: {
        name: '',
        stepsText: 'aiTap: ',
      },
    }));
    setShowTestPlanner(true);
    setExpandedScriptId(id);
    setEditingScriptId(id);
  }, []);

  const updateScriptDraft = useCallback(
    (id: string, patch: Partial<PlannerScriptDraft>) => {
      setScriptDrafts((prev) => ({
        ...prev,
        [id]: {
          name: prev[id]?.name || '',
          stepsText: prev[id]?.stepsText || '',
          ...patch,
        },
      }));
    },
    [],
  );

  const cancelEditScript = useCallback((script: any) => {
    setEditingScriptId((current) => (current === script.id ? null : current));
    setScriptDrafts((prev) => {
      const next = { ...prev };
      delete next[script.id];
      return next;
    });
    if (script.isDraftNew && (script.steps || []).length === 0) {
      setPlannerScripts((prev) => prev.filter((s) => s.id !== script.id));
      setExpandedScriptId((current) =>
        current === script.id ? null : current,
      );
    }
  }, []);

  const saveScriptEdit = useCallback(
    (script: any) => {
      const draft = scriptDrafts[script.id];
      if (!draft) return;

      const name = draft.name.trim() || 'Untitled Script';
      const steps = parsePlannerStepsText(draft.stepsText, name);
      if (steps.length === 0) {
        message.warning('Please add at least one valid test step.');
        return;
      }

      setPlannerScripts((prev) =>
        prev.map((s) =>
          s.id === script.id
            ? {
                ...s,
                name,
                steps,
                status: 'pending' as const,
                error: undefined,
                isDraftNew: false,
              }
            : s,
        ),
      );
      setScriptDrafts((prev) => {
        const next = { ...prev };
        delete next[script.id];
        return next;
      });
      setEditingScriptId(null);
      message.success('Script saved.');
    },
    [scriptDrafts],
  );

  const deleteScript = useCallback((id: string) => {
    setPlannerScripts((prev) => prev.filter((s) => s.id !== id));
    setScriptDrafts((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setEditingScriptId((current) => (current === id ? null : current));
  }, []);

  const clearPlanner = useCallback(() => {
    setPlannerScripts([]);
    setScriptDrafts({});
    setEditingScriptId(null);
    setPlannerLogs({});
    setPlannerLogcats({});
    setPlannerReports({});
    setActiveScriptId(null);
    setActiveStepIndex(-1);
  }, []);

  const downloadPlannerReport = useCallback(
    (script: any) => {
      const report = plannerReports[script.id];
      if (!report?.html) {
        message.warning('No report available for this script yet.');
        return;
      }

      const blob = new Blob([report.html], { type: 'text/html' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const safeName = (script.name || 'midscene-report')
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '-');
      link.href = url;
      link.download = `${safeName}-combined-report.html`;
      link.click();
      URL.revokeObjectURL(url);
    },
    [plannerReports],
  );

  const exportPlan = useCallback(() => {
    if (plannerScripts.length === 0) {
      message.warning('No scripts to export.');
      return;
    }
    const data = JSON.stringify(
      {
        version: '1.0.0',
        scripts: plannerScripts.map((s) => ({
          name: s.name,
          steps: s.steps,
          config: s.config,
        })),
      },
      null,
      2,
    );
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `midscene-test-plan-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    message.success('Test plan exported successfully!');
  }, [plannerScripts]);

  const exportSingleScript = useCallback(
    (script: any) => {
      if (!script.steps || script.steps.length === 0) {
        message.warning('No steps in this script to export.');
        return;
      }

      // Generate standard Midscene YAML for this single script
      const yamlContent = generateYAML({
        successfulSteps: script.steps,
        deviceType: 'android',
        deviceId: playgroundSDK?.id || 'default',
        targetDeviceName: script.name || 'Android Device',
      });

      const blob = new Blob([yamlContent], {
        type: 'text/yaml;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;

      // Clean filename
      const safeName = (script.name || 'midscene-case')
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '-');
      link.download = `${safeName}.yaml`;
      link.click();
      URL.revokeObjectURL(url);
      message.success(`Script "${script.name}" exported as YAML successfully!`);
    },
    [playgroundSDK],
  );

  const importPlan = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = Array.from(event.target.files || [])[0];
      if (!file) return;
      event.target.value = '';

      try {
        const text = await file.text();
        const importedScripts = parseImportedPlannerScripts(text, file.name);
        if (importedScripts.length === 0) {
          message.error('Invalid test plan format.');
          return;
        }

        const loaded = importedScripts.map((script: any, idx: number) => ({
          id: `script-${Date.now()}-${idx}-${Math.random()}`,
          name: script.name || `Script ${idx + 1}`,
          steps: normalizePlannerSteps(script.steps || []),
          status: 'pending' as const,
          config: {
            ...createDefaultPlannerConfig(),
            ...(script.config || {}),
          },
        }));

        setPlannerScripts((prev) => [...prev, ...loaded]);
        message.success(
          `Successfully imported ${loaded.length} test script(s)!`,
        );
      } catch (err) {
        console.error('Failed to parse plan file:', file.name, err);
        message.error('Failed to parse plan file.');
      }
    },
    [],
  );

  const importMultipleScripts = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files || []);
      if (files.length === 0) return;
      event.target.value = '';

      let loadedCount = 0;
      const newScripts: any[] = [];
      const parseErrors: string[] = [];

      await Promise.all(
        files.map(async (file, idx) => {
          try {
            const fileContent = await file.text();
            if (!fileContent.trim()) {
              parseErrors.push(`${file.name}: file is empty`);
              return;
            }

            let importedScripts = parseImportedPlannerScripts(
              fileContent,
              file.name,
            );
            if (importedScripts.length === 0) {
              importedScripts = [
                {
                  name: file.name,
                  steps: [
                    {
                      type: 'aiAct',
                      prompt: fileContent.trim(),
                    },
                  ],
                },
              ];
            }

            importedScripts.forEach((script, scriptIdx) => {
              newScripts.push({
                id: `script-imported-${Date.now()}-${idx}-${scriptIdx}-${Math.random()}`,
                name: script.name,
                steps: script.steps,
                status: 'pending' as const,
                config: {
                  ...createDefaultPlannerConfig(),
                  ...(script.config || {}),
                },
              });
              loadedCount++;
            });
          } catch (err) {
            console.error('Failed to parse script file:', file.name, err);
            parseErrors.push(
              `${file.name}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }),
      );

      if (newScripts.length > 0) {
        setPlannerScripts((prev) => [...prev, ...newScripts]);
        message.success(`Successfully imported ${loadedCount} script(s)!`);
      } else {
        message.error(parseErrors[0] || 'Selected files are empty.');
      }
    },
    [],
  );

  const runSequentialScripts = useCallback(async () => {
    if (plannerRunning || plannerScripts.length === 0) return;
    setPlannerRunning(true);

    // Clear all status to pending
    setPlannerScripts((prev) =>
      prev.map((s) => ({ ...s, status: 'pending', error: undefined })),
    );
    setPlannerLogs({});
    setPlannerLogcats({});
    setPlannerReports({});

    const config = (envConfig?.config || {}) as any;
    const executionOptions: any = {
      deepLocate:
        config.deepLocate === 'true' ||
        config.deepLocate === true ||
        config.deepLocate === undefined,
      deepThink:
        config.deepThink === 'true' ||
        config.deepThink === true ||
        config.deepThink === undefined,
      screenshotIncluded:
        config.screenshotIncluded === 'true' ||
        config.screenshotIncluded === true ||
        config.screenshotIncluded === undefined,
      domIncluded:
        config.domIncluded === 'true' ||
        config.domIncluded === true ||
        config.domIncluded === undefined,
      deviceOptions: {
        imeStrategy: config.imeStrategy ?? 'adb',
        autoDismissKeyboard:
          config.autoDismissKeyboard === 'true' ||
          config.autoDismissKeyboard === true ||
          config.autoDismissKeyboard === undefined,
        keyboardDismissStrategy: config.keyboardDismissStrategy ?? 'back',
        alwaysRefreshScreenInfo:
          config.alwaysRefreshScreenInfo === 'true' ||
          config.alwaysRefreshScreenInfo === true ||
          config.alwaysRefreshScreenInfo === undefined,
      },
    };

    let stopExecution = false;

    for (let sIdx = 0; sIdx < plannerScripts.length; sIdx++) {
      if (stopExecution) break;
      const script = plannerScripts[sIdx];
      setActiveScriptId(script.id);

      // Update status to running
      setPlannerScripts((prev) =>
        prev.map((s) => (s.id === script.id ? { ...s, status: 'running' } : s)),
      );

      const log = (msg: string) => {
        setPlannerLogs((prev) => ({
          ...prev,
          [script.id]: [
            ...(prev[script.id] || []),
            `[${new Date().toLocaleTimeString()}] ${msg}`,
          ],
        }));
      };

      const appendStepReport = (
        reportHTML: string,
        stepIdx: number,
        status: 'success' | 'failed',
      ) => {
        const step = script.steps[stepIdx];
        const title = `Step ${stepIdx + 1}: ${step.type}`;
        const stepReport: PlannerStepReport = {
          html: reportHTML,
          stepIndex: stepIdx,
          title,
          status,
          updatedAt: Date.now(),
        };
        setPlannerReports((prev) => {
          const nextSteps = [...(prev[script.id]?.steps || []), stepReport];
          return {
            ...prev,
            [script.id]: {
              html: buildCombinedPlannerReport(script, nextSteps),
              stepIndex: stepIdx,
              updatedAt: stepReport.updatedAt,
              steps: nextSteps,
            },
          };
        });
      };

      log(`Starting test script: ${script.name}`);

      // 1. Setup - WiFi, cellular, airplane mode
      try {
        if (script.config.toggleWifiBefore !== 'keep') {
          log(`Configuring Wi-Fi: ${script.config.toggleWifiBefore}`);
          await playgroundSDK.executeAction(
            'RunAdbShell',
            {
              type: 'RunAdbShell',
              params: {
                command: `svc wifi ${script.config.toggleWifiBefore === 'enable' ? 'enable' : 'disable'}`,
              },
            },
            {},
          );
        }
        if (script.config.toggleMobileDataBefore !== 'keep') {
          log(
            `Configuring Mobile Data: ${script.config.toggleMobileDataBefore}`,
          );
          await playgroundSDK.executeAction(
            'RunAdbShell',
            {
              type: 'RunAdbShell',
              params: {
                command: `svc data ${script.config.toggleMobileDataBefore === 'enable' ? 'enable' : 'disable'}`,
              },
            },
            {},
          );
        }
        if (script.config.airplaneModeBefore !== 'keep') {
          log(`Configuring Airplane Mode: ${script.config.airplaneModeBefore}`);
          const onVal =
            script.config.airplaneModeBefore === 'enable' ? '1' : '0';
          const ezVal =
            script.config.airplaneModeBefore === 'enable' ? 'true' : 'false';
          await playgroundSDK.executeAction(
            'RunAdbShell',
            {
              type: 'RunAdbShell',
              params: {
                command: `settings put global airplane_mode_on ${onVal} && am broadcast -a android.intent.action.AIRPLANE_MODE --ez state ${ezVal}`,
              },
            },
            {},
          );
        }
      } catch (e: any) {
        log(`Pre-execution network configuration failed: ${e.message || e}`);
      }

      // 2. Setup - App actions (clear cache / stop)
      if (script.config.packageName) {
        try {
          if (script.config.terminateApp) {
            log(`Force stopping package: ${script.config.packageName}`);
            await playgroundSDK.executeAction(
              'RunAdbShell',
              {
                type: 'RunAdbShell',
                params: {
                  command: `am force-stop ${script.config.packageName}`,
                },
              },
              {},
            );
          }
          if (script.config.clearCache) {
            log(`Clearing cache for package: ${script.config.packageName}`);
            await playgroundSDK.executeAction(
              'RunAdbShell',
              {
                type: 'RunAdbShell',
                params: { command: `pm clear ${script.config.packageName}` },
              },
              {},
            );
          }
        } catch (e: any) {
          log(`Pre-execution package actions failed: ${e.message || e}`);
        }
      }

      // 3. Custom ADB command
      if (script.config.preAdbCommand) {
        try {
          log(`Executing custom ADB command: ${script.config.preAdbCommand}`);
          await playgroundSDK.executeAction(
            'RunAdbShell',
            {
              type: 'RunAdbShell',
              params: { command: script.config.preAdbCommand },
            },
            {},
          );
        } catch (e: any) {
          log(`Custom pre-ADB command failed: ${e.message || e}`);
        }
      }

      // Clear logcat if capturing is enabled
      if (script.config.captureLogcat) {
        try {
          await playgroundSDK.executeAction(
            'RunAdbShell',
            {
              type: 'RunAdbShell',
              params: { command: 'logcat -c' },
            },
            {},
          );
          log('Cleared logcat buffer for dynamic capturing.');
        } catch (e) {}
      }

      // 4. Step Execution
      let scriptSuccess = false;
      const retries = script.config.retryCount || 0;

      for (let attempt = 0; attempt <= retries; attempt++) {
        if (attempt > 0) {
          log(`Retrying execution (Attempt ${attempt}/${retries})...`);
        }

        let allStepsPassed = true;
        for (let stepIdx = 0; stepIdx < script.steps.length; stepIdx++) {
          const step = script.steps[stepIdx];
          setActiveStepIndex(stepIdx);
          log(
            `Executing Step ${stepIdx + 1}/${script.steps.length}: ${step.type} (${step.prompt})`,
          );

          try {
            const stepResult = await playgroundSDK.executeAction(
              step.type,
              {
                type: step.type,
                prompt: step.prompt,
                params: step.params,
              },
              executionOptions,
            );
            const reportHTML = getExecutionReportHTML(stepResult);
            const responseError = getExecutionErrorMessage(stepResult);
            if (responseError) {
              if (reportHTML) {
                appendStepReport(reportHTML, stepIdx, 'failed');
              }
              throw new Error(responseError);
            }
            if (reportHTML) {
              appendStepReport(reportHTML, stepIdx, 'success');
            }
            log(`Step ${stepIdx + 1} Succeeded`);
          } catch (err: any) {
            const reportHTML = getExecutionReportHTML(err);
            if (reportHTML) {
              appendStepReport(reportHTML, stepIdx, 'failed');
            }
            const errMsg = err.message || String(err);
            log(`Step ${stepIdx + 1} Failed: ${errMsg}`);
            allStepsPassed = false;
            break;
          }
        }

        if (allStepsPassed) {
          scriptSuccess = true;
          break;
        }
      }

      // Capture Logcat if requested
      if (script.config.captureLogcat) {
        try {
          log('Fetching ADB logcat buffer...');
          const res = await playgroundSDK.executeAction(
            'RunAdbShell',
            {
              type: 'RunAdbShell',
              params: { command: 'logcat -d -t 120' },
            },
            {},
          );
          const output =
            res && typeof res === 'object' && 'result' in res
              ? (res as any).result
              : res;
          if (typeof output === 'string') {
            setPlannerLogcats((prev) => ({
              ...prev,
              [script.id]: output,
            }));
          }
        } catch (e: any) {
          log(`Logcat fetch failed: ${e.message || e}`);
        }
      }

      if (scriptSuccess) {
        log(`Script "${script.name}" completed successfully!`);
        setPlannerScripts((prev) =>
          prev.map((s) =>
            s.id === script.id ? { ...s, status: 'success' } : s,
          ),
        );
      } else {
        log(`Script "${script.name}" failed.`);
        setPlannerScripts((prev) =>
          prev.map((s) =>
            s.id === script.id
              ? { ...s, status: 'failed', error: 'One or more steps failed.' }
              : s,
          ),
        );
        if (script.config.stopOnFailure !== false) {
          log('Halting suite execution due to script failure.');
          stopExecution = true;
        }
      }

      // Delay between scripts
      if (
        !stopExecution &&
        sIdx < plannerScripts.length - 1 &&
        script.config.delayAfterMs > 0
      ) {
        log(
          `Waiting for ${script.config.delayAfterMs}ms before starting next script...`,
        );
        await new Promise((resolve) =>
          setTimeout(resolve, script.config.delayAfterMs),
        );
      }
    }

    setPlannerRunning(false);
    setActiveScriptId(null);
    setActiveStepIndex(-1);
  }, [plannerScripts, plannerRunning, playgroundSDK, envConfig, serverUrl]);

  useEffect(() => {
    const handleAdd = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.steps) {
        const steps = normalizePlannerSteps(detail.steps);
        if (steps.length === 0) {
          message.warning('No valid steps to add to Test Planner.');
          return;
        }
        const newScript = {
          id: `script-${Date.now()}-${Math.random()}`,
          name:
            detail.name ||
            (steps.length === 1
              ? `Recorded Step ${new Date().toLocaleTimeString()}`
              : `Recorded Suite ${new Date().toLocaleTimeString()}`),
          steps,
          status: 'pending' as const,
          config: createDefaultPlannerConfig(),
        };
        setPlannerScripts((prev) => [...prev, newScript]);
        setShowTestPlanner(true);
        message.success(
          steps.length === 1
            ? 'Recorded step imported to Test Planner!'
            : 'Recorded steps imported to Test Planner!',
        );
      }
    };
    window.addEventListener('midscene-add-to-planner', handleAdd);
    return () =>
      window.removeEventListener('midscene-add-to-planner', handleAdd);
  }, []);

  const isAndroid =
    normalizeRuntimeDeviceType(runtimeInfo, 'web') === 'android';
  // Pixel dimensions reported by the scrcpy video-metadata event. This is
  // the canvas's actual pixel buffer size — the authoritative source for
  // any aspect-ratio calculation, since `/interface-info` can drift from
  // the real stream resolution by a few pixels.
  const [streamSize, setStreamSize] = useState<DeviceSize | null>(null);
  const [actionTypes, setActionTypes] = useState<string[] | null>(null);
  const manualControlQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  // Shared with the active preview component (ScrcpyPanel / ScreenshotViewer)
  // and the interaction layer so pointer coords always project against the
  // real screen-mirror box, not the outer panel that may include chrome.
  const previewContentRef = useRef<HTMLDivElement>(null);
  // Default to `screen-only` so the playground does not render chrome
  // (header / Refresh / timestamp) inside the same relative-positioned panel
  // that DeviceInteractionLayer overlays — embedding hosts (Studio) can opt
  // back into the full viewer by passing 'default'.
  const resolvedScreenshotViewerMode: ScreenshotViewerMode =
    screenshotViewerMode ?? 'screen-only';

  // Self-derive interaction capabilities from the connected device's
  // actionSpace. Tap is the gate for any pointer interaction; the drag
  // flavor follows whichever name the device exposes (mobile devices ship
  // both, Computer/Web only ship DragAndDrop). Keyboard injection rides on
  // KeyboardPress / Input. If any device omits Tap, the interaction layer
  // stays disabled — defense in depth, since /interact would 404 anyway.
  const manualControlEnabled = actionTypes?.includes('Tap') ?? false;
  const manualDragActionType: ManualDragActionType = actionTypes?.includes(
    'Swipe',
  )
    ? 'Swipe'
    : 'DragAndDrop';
  const manualKeyboardEnabled =
    actionTypes?.includes('KeyboardPress') ||
    actionTypes?.includes('Input') ||
    false;

  const enqueueManualControl = useCallback(
    <TResult,>(task: () => Promise<TResult>): Promise<TResult> => {
      const nextTask = manualControlQueueRef.current.then(task, task);
      manualControlQueueRef.current = nextTask.catch(() => undefined);
      return nextTask;
    },
    [],
  );

  // Pull device size and actionSpace from /interface-info so the interaction
  // layer can map display coords to device pixels and decide which
  // pointer/keyboard actions to forward. Refresh periodically (orientation
  // changes, hot-swapped devices, dynamically reconfigured action sets).
  useEffect(() => {
    if (!serverOnline) {
      setDeviceSize(null);
      setActionTypes(null);
      return;
    }
    let cancelled = false;
    const fetchInterfaceInfo = async () => {
      let result: Awaited<ReturnType<typeof playgroundSDK.getInterfaceInfo>>;
      try {
        result = await playgroundSDK.getInterfaceInfo();
      } catch {
        return;
      }
      if (cancelled) return;
      if (result?.size?.width && result.size.height) {
        const { size } = result;
        setDeviceSize((current) => {
          if (
            current &&
            current.width === size.width &&
            current.height === size.height
          ) {
            return current;
          }
          return { width: size.width, height: size.height };
        });
      }
      const nextActionTypes = Array.isArray(result?.actionTypes)
        ? result.actionTypes
        : null;
      setActionTypes((current) => {
        if (current === null && nextActionTypes === null) return current;
        if (
          current &&
          nextActionTypes &&
          current.length === nextActionTypes.length &&
          current.every((name, idx) => name === nextActionTypes[idx])
        ) {
          return current;
        }
        return nextActionTypes;
      });
    };
    fetchInterfaceInfo();
    const timer = setInterval(fetchInterfaceInfo, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [playgroundSDK, serverOnline]);

  // Notify consumers when the connected device's intrinsic size changes —
  // they can use it to size the surrounding chrome to the actual screen
  // aspect (instead of a hardcoded 9:19.5 assumption that leaves
  // letterboxing on most modern phones).
  //
  // Prefer the scrcpy stream's own pixel buffer dimensions over
  // `/interface-info.size` when both are available. The canvas inside
  // ScrcpyPanel sizes itself to the stream buffer, so any aspect-ratio
  // derived from `/interface-info` can be off by a handful of pixels
  // (the visible "white edge" inside the rounded device border).
  useEffect(() => {
    onDeviceSizeChange?.(streamSize ?? deviceSize);
  }, [deviceSize, onDeviceSizeChange, streamSize]);

  const showManualControlError = useCallback(
    (fallback: string, error?: string) => {
      message.open({
        type: 'error',
        content: error || fallback,
        key: 'manual-control-error',
      });
    },
    [],
  );

  const handleTap = useCallback(
    async (point: { x: number; y: number }) => {
      const res = await enqueueManualControl(() =>
        playgroundSDK.interact({
          actionType: 'Tap',
          x: point.x,
          y: point.y,
        }),
      );
      if (!res.ok) {
        showManualControlError('Tap failed', res.error);
      }
    },
    [enqueueManualControl, playgroundSDK, showManualControlError],
  );

  const handleSwipe = useCallback(
    async (
      start: { x: number; y: number },
      end: { x: number; y: number },
      duration: number,
    ) => {
      const res = await enqueueManualControl(() =>
        playgroundSDK.interact(
          buildManualDragInteractPayload(
            manualDragActionType,
            start,
            end,
            duration,
          ),
        ),
      );
      if (!res.ok) {
        showManualControlError(`${manualDragActionType} failed`, res.error);
      }
    },
    [
      enqueueManualControl,
      manualDragActionType,
      playgroundSDK,
      showManualControlError,
    ],
  );

  const handleTextInput = useCallback(
    async (text: string) => {
      if (!text) return;
      const res = await enqueueManualControl(() =>
        playgroundSDK.interact({
          actionType: 'Input',
          value: text,
          mode: 'typeOnly',
        }),
      );
      if (!res.ok) {
        showManualControlError('Input failed', res.error);
      }
    },
    [enqueueManualControl, playgroundSDK, showManualControlError],
  );

  const handleKeyboardPress = useCallback(
    async (keyName: string) => {
      if (!keyName) return;
      const res = await enqueueManualControl(() =>
        playgroundSDK.interact({
          actionType: 'KeyboardPress',
          keyName,
        }),
      );
      if (!res.ok) {
        showManualControlError('Keyboard press failed', res.error);
      }
    },
    [enqueueManualControl, playgroundSDK, showManualControlError],
  );

  // Fall back to screenshot polling when WebCodecs is unavailable
  // (e.g. non-secure context over HTTP with a LAN IP)
  const scrcpyAvailable =
    previewConnection.type === 'scrcpy' && WebCodecsVideoDecoder.isSupported;
  const useScreenshot =
    previewConnection.type === 'screenshot' ||
    (previewConnection.type === 'scrcpy' && !scrcpyAvailable);

  // Show a hint when scrcpy is expected but WebCodecs is unavailable due to insecure context
  const showInsecureContextHint =
    previewConnection.type === 'scrcpy' &&
    !WebCodecsVideoDecoder.isSupported &&
    isNonLocalhostHttp();

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'row',
        width: '100%',
        height: '100%',
        minHeight: 0,
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Device preview container */}
      <div
        className="preview-renderer-layout"
        style={{
          flex: 1,
          minHeight: 0,
          height: '100%',
          position: 'relative',
          minWidth: 0,
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'stretch',
        }}
      >
        {isAndroid && automationMode === 'agent-device' && (
          <aside className="agent-device-console agent-device-planner-sidebar">
            <div className="agent-device-planner-title">
              Agent Device Test Planner
            </div>
            <AgentDevicePlanner
              serverUrl={serverUrl}
              taskActive={agentDeviceBusy}
              refreshToken={agentPlannerRefreshToken}
            />
          </aside>
        )}
        {showTestPlanner && isAndroid && automationMode === 'midscene' && (
          <div
            className="test-planner-sidebar"
            style={{
              width: 320,
              flexShrink: 0,
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              background: isDarkMode ? 'rgba(15, 23, 42, 0.96)' : '#fafafa',
              backdropFilter: 'blur(16px)',
              WebkitBackdropFilter: 'blur(16px)',
              borderRight: isDarkMode
                ? '1px solid rgba(255, 255, 255, 0.08)'
                : '1px solid #e8e8e8',
              boxShadow: isDarkMode
                ? '4px 0 20px rgba(0, 0, 0, 0.3)'
                : '4px 0 20px rgba(0, 0, 0, 0.05)',
              overflow: 'hidden',
              color: isDarkMode ? '#f8fafc' : '#333333',
              fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
            }}
          >
            {/* Header */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '12px 14px',
                background: isDarkMode ? 'rgba(30, 41, 59, 0.8)' : '#f1f5f9',
                borderBottom: isDarkMode
                  ? '1px solid rgba(255, 255, 255, 0.06)'
                  : '1px solid #e2e8f0',
              }}
            >
              <span
                style={{
                  fontWeight: 600,
                  fontSize: '14px',
                  letterSpacing: '0.3px',
                  color: isDarkMode ? '#38bdf8' : '#0ea5e9',
                }}
              >
                OS Test Planner
              </span>
              <div style={{ display: 'flex', gap: '4px' }}>
                <Tooltip title="Export Plan (JSON)">
                  <Button
                    size="small"
                    type="text"
                    style={{ color: isDarkMode ? '#94a3b8' : '#64748b' }}
                    icon={<DownloadOutlined />}
                    onClick={exportPlan}
                  />
                </Tooltip>
                <Tooltip title="Clear Planner">
                  <Button
                    size="small"
                    type="text"
                    style={{ color: '#ef4444' }}
                    icon={<ClearOutlined />}
                    onClick={clearPlanner}
                  />
                </Tooltip>
              </div>
            </div>

            {/* Quick Actions Panel */}
            <div
              style={{
                display: 'flex',
                gap: '8px',
                padding: '10px 14px',
                background: isDarkMode ? 'rgba(30, 41, 59, 0.4)' : '#fafafa',
                borderBottom: isDarkMode
                  ? '1px solid rgba(255, 255, 255, 0.05)'
                  : '1px solid #e2e8f0',
                flexWrap: 'wrap',
              }}
            >
              <Button
                size="small"
                type="dashed"
                style={{
                  flex: '1 1 90px',
                  color: isDarkMode ? '#34d399' : '#059669',
                  borderColor: isDarkMode
                    ? 'rgba(52, 211, 153, 0.3)'
                    : '#cbd5e1',
                  background: 'transparent',
                }}
                icon={<PlusOutlined />}
                onClick={addNewScript}
                title="Create a new editable planner script"
                disabled={plannerRunning}
              >
                New Script
              </Button>
              <Button
                size="small"
                type="dashed"
                style={{
                  flex: '1 1 90px',
                  color: isDarkMode ? '#38bdf8' : '#0ea5e9',
                  borderColor: isDarkMode
                    ? 'rgba(56, 189, 248, 0.3)'
                    : '#cbd5e1',
                  background: 'transparent',
                }}
                icon={<UploadOutlined />}
                onClick={triggerYmlUpload}
                title="Import multiple YAML or JSON scripts"
              >
                Import Script
              </Button>
              <Button
                size="small"
                type="dashed"
                style={{
                  flex: '1 1 90px',
                  color: isDarkMode ? '#a78bfa' : '#8b5cf6',
                  borderColor: isDarkMode
                    ? 'rgba(167, 139, 250, 0.3)'
                    : '#cbd5e1',
                  background: 'transparent',
                }}
                icon={<FolderOpenOutlined />}
                onClick={triggerPlanUpload}
                title="Load full test plan from JSON"
              >
                Load Plan
              </Button>
            </div>

            {/* Main Execution Control */}
            <div
              style={{
                padding: '10px 14px',
                borderBottom: isDarkMode
                  ? '1px solid rgba(255, 255, 255, 0.05)'
                  : '1px solid #e2e8f0',
              }}
            >
              {plannerRunning ? (
                <Button
                  type="primary"
                  danger
                  style={{
                    width: '100%',
                    borderRadius: '6px',
                    fontWeight: 600,
                  }}
                  icon={<PauseOutlined />}
                  onClick={() => {
                    setPlannerRunning(false);
                    message.info('Stopping after current script completes...');
                  }}
                >
                  Stop Execution
                </Button>
              ) : (
                <Button
                  type="primary"
                  style={{
                    width: '100%',
                    borderRadius: '6px',
                    fontWeight: 600,
                    background: 'linear-gradient(135deg, #0ea5e9, #2563eb)',
                    border: 'none',
                    boxShadow: '0 4px 12px rgba(14, 165, 233, 0.3)',
                  }}
                  icon={<PlayCircleOutlined />}
                  onClick={runSequentialScripts}
                  disabled={plannerScripts.length === 0 || !!editingScriptId}
                >
                  Run Continuous Plan
                </Button>
              )}
            </div>

            {/* ADB Console */}
            <div
              style={{
                order: 4,
                padding: '10px 14px',
                borderBottom: isDarkMode
                  ? '1px solid rgba(255, 255, 255, 0.05)'
                  : '1px solid #e2e8f0',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                }}
              >
                <span
                  style={{
                    fontWeight: 600,
                    color: isDarkMode ? '#38bdf8' : '#0f172a',
                    fontSize: '12px',
                    textTransform: 'uppercase',
                  }}
                >
                  ADB Console
                </span>
                <Tooltip title="Clear output">
                  <Button
                    size="small"
                    type="text"
                    icon={<ClearOutlined />}
                    onClick={() => setAdbConsoleEntries([])}
                    disabled={adbConsoleEntries.length === 0}
                    style={{ color: isDarkMode ? '#94a3b8' : '#64748b' }}
                  />
                </Tooltip>
              </div>

              <Input.TextArea
                value={adbCommand}
                onChange={(event) => setAdbCommand(event.target.value)}
                onPressEnter={(event) => {
                  if (!event.shiftKey) {
                    event.preventDefault();
                    runAdbConsoleCommand();
                  }
                }}
                disabled={adbConsoleRunning}
                autoSize={{ minRows: 2, maxRows: 4 }}
                placeholder="ping -c 4 8.8.8.8"
                style={{
                  fontFamily:
                    'SFMono-Regular, Consolas, "Liberation Mono", Menlo, Courier, monospace',
                  fontSize: '11px',
                  borderRadius: '6px',
                  resize: 'none',
                }}
              />

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '6px',
                }}
              >
                {[
                  {
                    label: 'wake',
                    command:
                      'input keyevent 224 && wm dismiss-keyguard && input swipe 200 700 200 200 300',
                  },
                  {
                    label: 'airplane on',
                    command: 'cmd connectivity airplane-mode enable',
                  },
                  {
                    label: 'airplane off',
                    command: 'cmd connectivity airplane-mode disable',
                  },
                  { label: 'ping', command: 'ping -c 4 8.8.8.8' },
                  {
                    label: 'iperf3',
                    command: 'iperf3 -c 192.168.1.10 -t 10',
                  },
                ].map((preset) => (
                  <Button
                    key={preset.label}
                    size="small"
                    type="dashed"
                    onClick={() => setAdbCommand(preset.command)}
                    disabled={adbConsoleRunning}
                    style={{
                      fontSize: '10px',
                      fontFamily:
                        'SFMono-Regular, Consolas, "Liberation Mono", Menlo, Courier, monospace',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                    title={preset.command}
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>

              <Button
                type="primary"
                size="small"
                icon={
                  adbConsoleRunning ? <LoadingOutlined /> : <SendOutlined />
                }
                onClick={() => runAdbConsoleCommand()}
                disabled={!adbCommand.trim() || adbConsoleRunning}
                style={{
                  width: '100%',
                  borderRadius: '6px',
                  fontWeight: 600,
                  background: adbConsoleRunning
                    ? undefined
                    : 'linear-gradient(135deg, #14b8a6, #0f766e)',
                  border: 'none',
                }}
              >
                {adbConsoleRunning ? 'Running' : 'Run Shell Command'}
              </Button>

              <div
                style={{
                  minHeight: 96,
                  maxHeight: 220,
                  overflowY: 'auto',
                  borderRadius: '6px',
                  border: isDarkMode
                    ? '1px solid rgba(255, 255, 255, 0.06)'
                    : '1px solid #e5e7eb',
                  background: isDarkMode ? '#020617' : '#ffffff',
                }}
              >
                {adbConsoleEntries.length === 0 ? (
                  <div
                    style={{
                      padding: '24px 10px',
                      textAlign: 'center',
                      color: isDarkMode ? '#64748b' : '#94a3b8',
                      fontSize: '11px',
                    }}
                  >
                    No ADB output yet
                  </div>
                ) : (
                  adbConsoleEntries.map((entry) => {
                    const duration = entry.finishedAt
                      ? `${((entry.finishedAt - entry.startedAt) / 1000).toFixed(1)}s`
                      : 'running';
                    const statusColor =
                      entry.status === 'success'
                        ? '#10b981'
                        : entry.status === 'failed'
                          ? '#ef4444'
                          : '#38bdf8';
                    return (
                      <div
                        key={entry.id}
                        style={{
                          padding: '8px',
                          borderBottom: isDarkMode
                            ? '1px solid rgba(255,255,255,0.05)'
                            : '1px solid #f1f5f9',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '8px',
                            marginBottom: '6px',
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              color: statusColor,
                              fontSize: '10px',
                              fontWeight: 700,
                              textTransform: 'uppercase',
                            }}
                          >
                            {entry.status === 'running' ? (
                              <LoadingOutlined />
                            ) : entry.status === 'success' ? (
                              <CheckCircleOutlined />
                            ) : (
                              <CloseCircleOutlined />
                            )}
                            {entry.status}
                          </span>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              color: isDarkMode ? '#64748b' : '#94a3b8',
                              fontSize: '10px',
                              flexShrink: 0,
                            }}
                          >
                            <ClockCircleOutlined />
                            {duration}
                          </span>
                        </div>
                        <div
                          style={{
                            color: isDarkMode ? '#e2e8f0' : '#334155',
                            fontFamily:
                              'SFMono-Regular, Consolas, "Liberation Mono", Menlo, Courier, monospace',
                            fontSize: '10px',
                            marginBottom: '6px',
                            wordBreak: 'break-all',
                          }}
                        >
                          $ {entry.command}
                        </div>
                        {entry.rawCommand && (
                          <div
                            style={{
                              color: isDarkMode ? '#64748b' : '#94a3b8',
                              fontFamily:
                                'SFMono-Regular, Consolas, "Liberation Mono", Menlo, Courier, monospace',
                              fontSize: '10px',
                              marginTop: '-4px',
                              marginBottom: '6px',
                              wordBreak: 'break-all',
                            }}
                          >
                            normalized from: {entry.rawCommand}
                          </div>
                        )}
                        <pre
                          style={{
                            margin: 0,
                            color:
                              entry.status === 'failed'
                                ? '#ef4444'
                                : isDarkMode
                                  ? '#cbd5e1'
                                  : '#475569',
                            fontFamily:
                              'SFMono-Regular, Consolas, "Liberation Mono", Menlo, Courier, monospace',
                            fontSize: '10px',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                          }}
                        >
                          {entry.output || 'Waiting for output...'}
                        </pre>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Script List */}
            <div
              style={{
                order: 3,
                flex: 1,
                overflowY: 'auto',
                padding: '10px 14px',
              }}
            >
              {plannerScripts.length === 0 ? (
                <div
                  style={{
                    padding: '40px 0',
                    textAlign: 'center',
                    color: '#64748b',
                  }}
                >
                  <PlaySquareOutlined
                    style={{
                      fontSize: '32px',
                      marginBottom: '8px',
                      opacity: 0.6,
                    }}
                  />
                  <p style={{ margin: 0, fontSize: '12px' }}>
                    No scripts loaded yet.
                  </p>
                  <p style={{ margin: 0, fontSize: '11px', opacity: 0.8 }}>
                    Import scripts, load a plan, or click "Add to Planner" in
                    the LLM chat!
                  </p>
                </div>
              ) : (
                plannerScripts.map((script, index) => {
                  const isExpanded = expandedScriptId === script.id;
                  const isScriptRunning = activeScriptId === script.id;
                  const plannerReport = plannerReports[script.id];
                  const isEditing = editingScriptId === script.id;
                  const draft = scriptDrafts[script.id];

                  // Color codes for script statuses
                  let statusIcon = (
                    <div
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        border: '1.5px solid #94a3b8',
                      }}
                    />
                  );

                  if (script.status === 'running') {
                    statusIcon = (
                      <LoadingOutlined spin style={{ color: '#38bdf8' }} />
                    );
                  } else if (script.status === 'success') {
                    statusIcon = (
                      <CheckCircleOutlined style={{ color: '#10b981' }} />
                    );
                  } else if (script.status === 'failed') {
                    statusIcon = (
                      <CloseCircleOutlined style={{ color: '#ef4444' }} />
                    );
                  }

                  return (
                    <div
                      key={script.id}
                      style={{
                        background: isScriptRunning
                          ? isDarkMode
                            ? 'rgba(30, 41, 59, 0.6)'
                            : '#e6f7ff'
                          : isDarkMode
                            ? 'rgba(30, 41, 59, 0.3)'
                            : '#ffffff',
                        border: isScriptRunning
                          ? isDarkMode
                            ? '1px solid rgba(56, 189, 248, 0.3)'
                            : '1px solid #91d5ff'
                          : isDarkMode
                            ? '1px solid rgba(255, 255, 255, 0.04)'
                            : '1px solid #e8e8e8',
                        borderRadius: '8px',
                        marginBottom: '8px',
                        overflow: 'hidden',
                        transition: 'all 0.25s ease',
                      }}
                    >
                      {/* Script Header */}
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          padding: '10px 12px',
                          cursor: 'pointer',
                          userSelect: 'none',
                        }}
                        onClick={() =>
                          setExpandedScriptId(isExpanded ? null : script.id)
                        }
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            marginRight: '8px',
                          }}
                        >
                          {statusIcon}
                        </div>
                        <div
                          style={{
                            flex: 1,
                            fontSize: '12px',
                            fontWeight: isScriptRunning ? 600 : 500,
                            color: isScriptRunning
                              ? isDarkMode
                                ? '#38bdf8'
                                : '#1890ff'
                              : isDarkMode
                                ? '#e2e8f0'
                                : '#333333',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            marginRight: '6px',
                          }}
                          title={script.name}
                        >
                          {script.name}
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            gap: '2px',
                            alignItems: 'center',
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isEditing ? (
                            <>
                              <Tooltip title="Save Script">
                                <Button
                                  size="small"
                                  type="text"
                                  icon={
                                    <SaveOutlined
                                      style={{ fontSize: '10px' }}
                                    />
                                  }
                                  onClick={() => saveScriptEdit(script)}
                                  disabled={plannerRunning}
                                  style={{
                                    width: '18px',
                                    height: '18px',
                                    padding: 0,
                                    color: '#10b981',
                                  }}
                                />
                              </Tooltip>
                              <Tooltip title="Cancel Edit">
                                <Button
                                  size="small"
                                  type="text"
                                  icon={
                                    <CloseOutlined
                                      style={{ fontSize: '10px' }}
                                    />
                                  }
                                  onClick={() => cancelEditScript(script)}
                                  disabled={plannerRunning}
                                  style={{
                                    width: '18px',
                                    height: '18px',
                                    padding: 0,
                                    color: '#94a3b8',
                                  }}
                                />
                              </Tooltip>
                            </>
                          ) : (
                            <Tooltip title="Edit Script">
                              <Button
                                size="small"
                                type="text"
                                icon={
                                  <EditOutlined style={{ fontSize: '10px' }} />
                                }
                                onClick={() => startEditScript(script)}
                                disabled={plannerRunning}
                                style={{
                                  width: '18px',
                                  height: '18px',
                                  padding: 0,
                                  color: '#f59e0b',
                                }}
                              />
                            </Tooltip>
                          )}
                          <Button
                            size="small"
                            type="text"
                            icon={
                              <ArrowUpOutlined style={{ fontSize: '10px' }} />
                            }
                            onClick={() => moveScript(index, 'up')}
                            disabled={index === 0 || plannerRunning}
                            style={{
                              width: '18px',
                              height: '18px',
                              padding: 0,
                              color: '#94a3b8',
                            }}
                          />
                          <Button
                            size="small"
                            type="text"
                            icon={
                              <ArrowDownOutlined style={{ fontSize: '10px' }} />
                            }
                            onClick={() => moveScript(index, 'down')}
                            disabled={
                              index === plannerScripts.length - 1 ||
                              plannerRunning
                            }
                            style={{
                              width: '18px',
                              height: '18px',
                              padding: 0,
                              color: '#94a3b8',
                            }}
                          />
                          <Tooltip title="Export Script (YAML)">
                            <Button
                              size="small"
                              type="text"
                              icon={
                                <DownloadOutlined
                                  style={{ fontSize: '10px' }}
                                />
                              }
                              onClick={() => exportSingleScript(script)}
                              style={{
                                width: '18px',
                                height: '18px',
                                padding: 0,
                                color: '#38bdf8',
                              }}
                            />
                          </Tooltip>
                          {plannerReport && (
                            <Tooltip title="Download Last Run Report">
                              <Button
                                size="small"
                                type="text"
                                icon={
                                  <FileTextOutlined
                                    style={{ fontSize: '10px' }}
                                  />
                                }
                                onClick={() => downloadPlannerReport(script)}
                                style={{
                                  width: '18px',
                                  height: '18px',
                                  padding: 0,
                                  color:
                                    script.status === 'failed'
                                      ? '#ef4444'
                                      : '#10b981',
                                }}
                              />
                            </Tooltip>
                          )}
                          <Button
                            size="small"
                            type="text"
                            icon={
                              <DeleteOutlined style={{ fontSize: '10px' }} />
                            }
                            onClick={() => deleteScript(script.id)}
                            disabled={plannerRunning}
                            style={{
                              width: '18px',
                              height: '18px',
                              padding: 0,
                              color: '#ef4444',
                            }}
                          />
                        </div>
                      </div>

                      {/* Script Details Expanded */}
                      {isExpanded && (
                        <div
                          style={{
                            padding: '10px 12px',
                            background: isDarkMode
                              ? 'rgba(15, 23, 42, 0.4)'
                              : '#fcfcfc',
                            borderTop: isDarkMode
                              ? '1px solid rgba(255, 255, 255, 0.04)'
                              : '1px solid #e8e8e8',
                            fontSize: '11px',
                          }}
                        >
                          {isEditing && draft && (
                            <div style={{ marginBottom: '10px' }}>
                              <div
                                style={{
                                  fontWeight: 600,
                                  color: isDarkMode ? '#94a3b8' : '#64748b',
                                  marginBottom: '6px',
                                  fontSize: '10px',
                                  textTransform: 'uppercase',
                                }}
                              >
                                Edit Script
                              </div>
                              <Input
                                size="small"
                                placeholder="Script name"
                                value={draft.name}
                                onChange={(e) =>
                                  updateScriptDraft(script.id, {
                                    name: e.target.value,
                                  })
                                }
                                disabled={plannerRunning}
                                style={{
                                  background: isDarkMode
                                    ? 'rgba(15,23,42,0.5)'
                                    : '#ffffff',
                                  border: isDarkMode
                                    ? '1px solid rgba(255,255,255,0.1)'
                                    : '1px solid #cbd5e1',
                                  color: isDarkMode ? '#fff' : '#333333',
                                  fontSize: '11px',
                                  borderRadius: '4px',
                                  marginBottom: '8px',
                                }}
                              />
                              <Input.TextArea
                                rows={6}
                                placeholder={
                                  'One step per line, for example:\nLaunch: com.android.settings\naiTap: Network & internet\naiAssert: 5G is shown'
                                }
                                value={draft.stepsText}
                                onChange={(e) =>
                                  updateScriptDraft(script.id, {
                                    stepsText: e.target.value,
                                  })
                                }
                                disabled={plannerRunning}
                                style={{
                                  background: isDarkMode
                                    ? 'rgba(15,23,42,0.5)'
                                    : '#ffffff',
                                  border: isDarkMode
                                    ? '1px solid rgba(255,255,255,0.1)'
                                    : '1px solid #cbd5e1',
                                  color: isDarkMode ? '#fff' : '#333333',
                                  fontSize: '11px',
                                  borderRadius: '4px',
                                  fontFamily:
                                    'SFMono-Regular, Consolas, monospace',
                                  resize: 'vertical',
                                }}
                              />
                              <div
                                style={{
                                  display: 'flex',
                                  gap: '8px',
                                  marginTop: '8px',
                                }}
                              >
                                <Button
                                  size="small"
                                  type="primary"
                                  icon={<SaveOutlined />}
                                  onClick={() => saveScriptEdit(script)}
                                  disabled={plannerRunning}
                                  style={{
                                    flex: 1,
                                    borderRadius: '6px',
                                    fontSize: '11px',
                                  }}
                                >
                                  Save
                                </Button>
                                <Button
                                  size="small"
                                  icon={<CloseOutlined />}
                                  onClick={() => cancelEditScript(script)}
                                  disabled={plannerRunning}
                                  style={{
                                    flex: 1,
                                    borderRadius: '6px',
                                    fontSize: '11px',
                                  }}
                                >
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          )}

                          {/* Config: Network State */}
                          <div style={{ marginBottom: '10px' }}>
                            <div
                              style={{
                                fontWeight: 600,
                                color: isDarkMode ? '#94a3b8' : '#64748b',
                                marginBottom: '6px',
                                fontSize: '10px',
                                textTransform: 'uppercase',
                              }}
                            >
                              OS Preconditions (ADB Control)
                            </div>
                            <div
                              style={{
                                display: 'flex',
                                flexWrap: 'wrap',
                                gap: '8px',
                                marginBottom: '8px',
                              }}
                            >
                              <div style={{ flex: 1, minWidth: '70px' }}>
                                <span
                                  style={{
                                    display: 'block',
                                    color: '#64748b',
                                    marginBottom: '2px',
                                    fontSize: '9px',
                                  }}
                                >
                                  WiFi
                                </span>
                                <Select
                                  size="small"
                                  value={script.config.toggleWifiBefore}
                                  onChange={(v) => {
                                    setPlannerScripts((prev) =>
                                      prev.map((s) =>
                                        s.id === script.id
                                          ? {
                                              ...s,
                                              config: {
                                                ...s.config,
                                                toggleWifiBefore: v,
                                              },
                                            }
                                          : s,
                                      ),
                                    );
                                  }}
                                  dropdownStyle={{
                                    background: isDarkMode
                                      ? '#1e293b'
                                      : '#ffffff',
                                    border: isDarkMode
                                      ? '1px solid #334155'
                                      : '1px solid #cbd5e1',
                                  }}
                                  style={{ width: '100%', fontSize: '10px' }}
                                  disabled={plannerRunning}
                                >
                                  <Select.Option value="keep">
                                    Keep
                                  </Select.Option>
                                  <Select.Option value="enable">
                                    Enable
                                  </Select.Option>
                                  <Select.Option value="disable">
                                    Disable
                                  </Select.Option>
                                </Select>
                              </div>
                              <div style={{ flex: 1, minWidth: '70px' }}>
                                <span
                                  style={{
                                    display: 'block',
                                    color: '#64748b',
                                    marginBottom: '2px',
                                    fontSize: '9px',
                                  }}
                                >
                                  Mobile Data
                                </span>
                                <Select
                                  size="small"
                                  value={script.config.toggleMobileDataBefore}
                                  onChange={(v) => {
                                    setPlannerScripts((prev) =>
                                      prev.map((s) =>
                                        s.id === script.id
                                          ? {
                                              ...s,
                                              config: {
                                                ...s.config,
                                                toggleMobileDataBefore: v,
                                              },
                                            }
                                          : s,
                                      ),
                                    );
                                  }}
                                  dropdownStyle={{
                                    background: isDarkMode
                                      ? '#1e293b'
                                      : '#ffffff',
                                    border: isDarkMode
                                      ? '1px solid #334155'
                                      : '1px solid #cbd5e1',
                                  }}
                                  style={{ width: '100%', fontSize: '10px' }}
                                  disabled={plannerRunning}
                                >
                                  <Select.Option value="keep">
                                    Keep
                                  </Select.Option>
                                  <Select.Option value="enable">
                                    Enable
                                  </Select.Option>
                                  <Select.Option value="disable">
                                    Disable
                                  </Select.Option>
                                </Select>
                              </div>
                              <div style={{ flex: 1, minWidth: '70px' }}>
                                <span
                                  style={{
                                    display: 'block',
                                    color: '#64748b',
                                    marginBottom: '2px',
                                    fontSize: '9px',
                                  }}
                                >
                                  Flight Mode
                                </span>
                                <Select
                                  size="small"
                                  value={script.config.airplaneModeBefore}
                                  onChange={(v) => {
                                    setPlannerScripts((prev) =>
                                      prev.map((s) =>
                                        s.id === script.id
                                          ? {
                                              ...s,
                                              config: {
                                                ...s.config,
                                                airplaneModeBefore: v,
                                              },
                                            }
                                          : s,
                                      ),
                                    );
                                  }}
                                  dropdownStyle={{
                                    background: isDarkMode
                                      ? '#1e293b'
                                      : '#ffffff',
                                    border: isDarkMode
                                      ? '1px solid #334155'
                                      : '1px solid #cbd5e1',
                                  }}
                                  style={{ width: '100%', fontSize: '10px' }}
                                  disabled={plannerRunning}
                                >
                                  <Select.Option value="keep">
                                    Keep
                                  </Select.Option>
                                  <Select.Option value="enable">
                                    Enable
                                  </Select.Option>
                                  <Select.Option value="disable">
                                    Disable
                                  </Select.Option>
                                </Select>
                              </div>
                            </div>

                            {/* Config: Package Reset */}
                            <div style={{ marginBottom: '8px' }}>
                              <span
                                style={{
                                  display: 'block',
                                  color: '#64748b',
                                  marginBottom: '4px',
                                  fontSize: '9px',
                                }}
                              >
                                Target Package Name
                              </span>
                              <Input
                                size="small"
                                placeholder="com.example.app"
                                value={script.config.packageName}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setPlannerScripts((prev) =>
                                    prev.map((s) =>
                                      s.id === script.id
                                        ? {
                                            ...s,
                                            config: {
                                              ...s.config,
                                              packageName: val,
                                            },
                                          }
                                        : s,
                                    ),
                                  );
                                }}
                                style={{
                                  background: 'transparent',
                                  border: isDarkMode
                                    ? '1px solid rgba(255,255,255,0.1)'
                                    : '1px solid #cbd5e1',
                                  color: isDarkMode ? '#fff' : '#333333',
                                  fontSize: '10px',
                                  borderRadius: '4px',
                                }}
                                disabled={plannerRunning}
                              />
                            </div>
                            <div
                              style={{
                                display: 'flex',
                                gap: '12px',
                                marginBottom: '8px',
                              }}
                            >
                              <Checkbox
                                checked={script.config.clearCache}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setPlannerScripts((prev) =>
                                    prev.map((s) =>
                                      s.id === script.id
                                        ? {
                                            ...s,
                                            config: {
                                              ...s.config,
                                              clearCache: checked,
                                            },
                                          }
                                        : s,
                                    ),
                                  );
                                }}
                                style={{
                                  color: isDarkMode ? '#94a3b8' : '#475569',
                                  fontSize: '10px',
                                }}
                                disabled={plannerRunning}
                              >
                                Clear App Cache (pm clear)
                              </Checkbox>
                              <Checkbox
                                checked={script.config.terminateApp}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setPlannerScripts((prev) =>
                                    prev.map((s) =>
                                      s.id === script.id
                                        ? {
                                            ...s,
                                            config: {
                                              ...s.config,
                                              terminateApp: checked,
                                            },
                                          }
                                        : s,
                                    ),
                                  );
                                }}
                                style={{
                                  color: isDarkMode ? '#94a3b8' : '#475569',
                                  fontSize: '10px',
                                }}
                                disabled={plannerRunning}
                              >
                                Force Stop (am force-stop)
                              </Checkbox>
                            </div>

                            {/* Config: PreADB command */}
                            <div style={{ marginBottom: '8px' }}>
                              <span
                                style={{
                                  display: 'block',
                                  color: '#64748b',
                                  marginBottom: '4px',
                                  fontSize: '9px',
                                }}
                              >
                                Pre-run ADB Shell Command
                              </span>
                              <Input
                                size="small"
                                placeholder="input keyevent 3"
                                value={script.config.preAdbCommand}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setPlannerScripts((prev) =>
                                    prev.map((s) =>
                                      s.id === script.id
                                        ? {
                                            ...s,
                                            config: {
                                              ...s.config,
                                              preAdbCommand: val,
                                            },
                                          }
                                        : s,
                                    ),
                                  );
                                }}
                                style={{
                                  background: 'transparent',
                                  border: isDarkMode
                                    ? '1px solid rgba(255,255,255,0.1)'
                                    : '1px solid #cbd5e1',
                                  color: isDarkMode ? '#fff' : '#333333',
                                  fontSize: '10px',
                                  borderRadius: '4px',
                                }}
                                disabled={plannerRunning}
                              />
                            </div>

                            {/* Robustness options */}
                            <div
                              style={{
                                display: 'flex',
                                gap: '8px',
                                marginBottom: '8px',
                              }}
                            >
                              <div style={{ flex: 1 }}>
                                <span
                                  style={{
                                    display: 'block',
                                    color: '#64748b',
                                    marginBottom: '2px',
                                    fontSize: '9px',
                                  }}
                                >
                                  Retry Count
                                </span>
                                <Select
                                  size="small"
                                  value={script.config.retryCount}
                                  onChange={(v) => {
                                    setPlannerScripts((prev) =>
                                      prev.map((s) =>
                                        s.id === script.id
                                          ? {
                                              ...s,
                                              config: {
                                                ...s.config,
                                                retryCount: v,
                                              },
                                            }
                                          : s,
                                      ),
                                    );
                                  }}
                                  dropdownStyle={{
                                    background: isDarkMode
                                      ? '#1e293b'
                                      : '#ffffff',
                                    border: isDarkMode
                                      ? '1px solid #334155'
                                      : '1px solid #cbd5e1',
                                  }}
                                  style={{ width: '100%', fontSize: '10px' }}
                                  disabled={plannerRunning}
                                >
                                  <Select.Option value={0}>
                                    0 Retries
                                  </Select.Option>
                                  <Select.Option value={1}>
                                    1 Retry
                                  </Select.Option>
                                  <Select.Option value={2}>
                                    2 Retries
                                  </Select.Option>
                                  <Select.Option value={3}>
                                    3 Retries
                                  </Select.Option>
                                </Select>
                              </div>
                              <div style={{ flex: 1 }}>
                                <span
                                  style={{
                                    display: 'block',
                                    color: '#64748b',
                                    marginBottom: '2px',
                                    fontSize: '9px',
                                  }}
                                >
                                  Post Delay (ms)
                                </span>
                                <Input
                                  size="small"
                                  type="number"
                                  value={script.config.delayAfterMs}
                                  onChange={(e) => {
                                    const val =
                                      Number.parseInt(e.target.value) || 0;
                                    setPlannerScripts((prev) =>
                                      prev.map((s) =>
                                        s.id === script.id
                                          ? {
                                              ...s,
                                              config: {
                                                ...s.config,
                                                delayAfterMs: val,
                                              },
                                            }
                                          : s,
                                      ),
                                    );
                                  }}
                                  style={{
                                    background: 'transparent',
                                    border: isDarkMode
                                      ? '1px solid rgba(255,255,255,0.1)'
                                      : '1px solid #cbd5e1',
                                    color: isDarkMode ? '#fff' : '#333333',
                                    fontSize: '10px',
                                    borderRadius: '4px',
                                    width: '100%',
                                  }}
                                  disabled={plannerRunning}
                                />
                              </div>
                            </div>

                            <div
                              style={{
                                display: 'flex',
                                flexWrap: 'wrap',
                                gap: '8px',
                                marginBottom: '10px',
                              }}
                            >
                              <Checkbox
                                checked={script.config.captureLogcat}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setPlannerScripts((prev) =>
                                    prev.map((s) =>
                                      s.id === script.id
                                        ? {
                                            ...s,
                                            config: {
                                              ...s.config,
                                              captureLogcat: checked,
                                            },
                                          }
                                        : s,
                                    ),
                                  );
                                }}
                                style={{
                                  color: isDarkMode ? '#94a3b8' : '#475569',
                                  fontSize: '10px',
                                }}
                                disabled={plannerRunning}
                              >
                                Capture ADB Logcat
                              </Checkbox>
                              <Checkbox
                                checked={script.config.stopOnFailure}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setPlannerScripts((prev) =>
                                    prev.map((s) =>
                                      s.id === script.id
                                        ? {
                                            ...s,
                                            config: {
                                              ...s.config,
                                              stopOnFailure: checked,
                                            },
                                          }
                                        : s,
                                    ),
                                  );
                                }}
                                style={{
                                  color: isDarkMode ? '#94a3b8' : '#475569',
                                  fontSize: '10px',
                                }}
                                disabled={plannerRunning}
                              >
                                Stop Suite on Fail
                              </Checkbox>
                            </div>
                          </div>

                          <Divider
                            style={{
                              margin: '8px 0',
                              borderBlockStart: isDarkMode
                                ? '1px solid rgba(255,255,255,0.05)'
                                : '1px solid #e8e8e8',
                            }}
                          />

                          {/* Parsed Steps list */}
                          <div style={{ marginBottom: '10px' }}>
                            <div
                              style={{
                                fontWeight: 600,
                                color: isDarkMode ? '#94a3b8' : '#64748b',
                                marginBottom: '6px',
                                fontSize: '10px',
                                textTransform: 'uppercase',
                              }}
                            >
                              Test Steps ({script.steps.length})
                            </div>
                            <div
                              style={{
                                maxHeight: '150px',
                                overflowY: 'auto',
                                background: isDarkMode
                                  ? 'rgba(0,0,0,0.15)'
                                  : '#f3f4f6',
                                padding: '6px 8px',
                                borderRadius: '6px',
                                border: isDarkMode
                                  ? '1px solid rgba(255,255,255,0.03)'
                                  : '1px solid #e5e7eb',
                              }}
                            >
                              {script.steps.map((step: any, sIdx: number) => {
                                const isStepRunning =
                                  isScriptRunning && activeStepIndex === sIdx;
                                return (
                                  <div
                                    key={sIdx}
                                    style={{
                                      padding: '3px 0',
                                      color: isStepRunning
                                        ? '#38bdf8'
                                        : isDarkMode
                                          ? '#94a3b8'
                                          : '#4b5563',
                                      display: 'flex',
                                      alignItems: 'flex-start',
                                      fontWeight: isStepRunning ? 600 : 400,
                                      transition: 'all 0.15s ease',
                                    }}
                                  >
                                    <span
                                      style={{
                                        marginRight: '6px',
                                        color: isStepRunning
                                          ? '#38bdf8'
                                          : isDarkMode
                                            ? '#475569'
                                            : '#9ca3af',
                                      }}
                                    >
                                      {sIdx + 1}.
                                    </span>
                                    <span
                                      style={{
                                        flex: 1,
                                        wordBreak: 'break-all',
                                      }}
                                    >
                                      <span
                                        style={{
                                          color: isStepRunning
                                            ? '#38bdf8'
                                            : isDarkMode
                                              ? '#e2e8f0'
                                              : '#111827',
                                          textTransform: 'capitalize',
                                          fontWeight: 600,
                                          marginRight: '4px',
                                        }}
                                      >
                                        {step.type}:
                                      </span>
                                      {step.prompt}
                                    </span>
                                    {isStepRunning && (
                                      <LoadingOutlined
                                        spin
                                        style={{
                                          fontSize: '10px',
                                          marginLeft: '4px',
                                          alignSelf: 'center',
                                        }}
                                      />
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>

                          {plannerReport && (
                            <div style={{ marginBottom: '10px' }}>
                              <Button
                                size="small"
                                type="default"
                                icon={<FileTextOutlined />}
                                onClick={() => downloadPlannerReport(script)}
                                style={{
                                  width: '100%',
                                  borderRadius: '6px',
                                  color:
                                    script.status === 'failed'
                                      ? '#ef4444'
                                      : isDarkMode
                                        ? '#10b981'
                                        : '#047857',
                                  borderColor:
                                    script.status === 'failed'
                                      ? '#ef4444'
                                      : isDarkMode
                                        ? 'rgba(16,185,129,0.45)'
                                        : '#a7f3d0',
                                  background: isDarkMode
                                    ? 'rgba(15,23,42,0.3)'
                                    : '#ffffff',
                                  fontSize: '11px',
                                }}
                              >
                                Download Report
                              </Button>
                              <div
                                style={{
                                  marginTop: '4px',
                                  color: isDarkMode ? '#64748b' : '#94a3b8',
                                  fontSize: '9px',
                                  textAlign: 'center',
                                }}
                              >
                                Last captured at step{' '}
                                {plannerReport.stepIndex + 1}
                              </div>
                            </div>
                          )}

                          {/* Dynamic Logs & Diagnostics Output */}
                          {((plannerLogs[script.id] &&
                            plannerLogs[script.id].length > 0) ||
                            plannerLogcats[script.id]) && (
                            <div style={{ marginTop: '10px' }}>
                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  marginBottom: '4px',
                                }}
                              >
                                <span
                                  style={{
                                    fontWeight: 600,
                                    color: isDarkMode ? '#94a3b8' : '#64748b',
                                    fontSize: '10px',
                                    textTransform: 'uppercase',
                                  }}
                                >
                                  Diagnostics Log
                                </span>
                              </div>
                              <div
                                style={{
                                  background: isDarkMode
                                    ? '#090d16'
                                    : '#f9fafb',
                                  color: isDarkMode ? '#38bdf8' : '#0f766e',
                                  fontFamily:
                                    'SFMono-Regular, Consolas, monospace',
                                  fontSize: '9px',
                                  padding: '8px',
                                  borderRadius: '6px',
                                  maxHeight: '120px',
                                  overflowY: 'auto',
                                  border: isDarkMode
                                    ? '1px solid rgba(255,255,255,0.05)'
                                    : '1px solid #e5e7eb',
                                  textAlign: 'left',
                                  whiteSpace: 'pre-wrap',
                                }}
                              >
                                {plannerLogs[script.id]?.map(
                                  (logLine, lIdx) => (
                                    <div
                                      key={lIdx}
                                      style={{
                                        marginBottom: '2px',
                                        color: logLine.includes('Failed')
                                          ? '#ef4444'
                                          : logLine.includes('Succeeded')
                                            ? '#10b981'
                                            : isDarkMode
                                              ? '#e2e8f0'
                                              : '#374151',
                                      }}
                                    >
                                      {logLine}
                                    </div>
                                  ),
                                )}
                                {plannerLogcats[script.id] && (
                                  <>
                                    <div
                                      style={{
                                        color: isDarkMode
                                          ? '#a78bfa'
                                          : '#6d28d9',
                                        fontWeight: 600,
                                        marginTop: '8px',
                                        marginBottom: '4px',
                                        borderTop: isDarkMode
                                          ? '1px dashed rgba(255,255,255,0.1)'
                                          : '1px dashed #e5e7eb',
                                        paddingTop: '4px',
                                      }}
                                    >
                                      --- ADB LOGCAT DUMP ---
                                    </div>
                                    <div
                                      style={{
                                        color: isDarkMode
                                          ? '#39ff14'
                                          : '#16a34a',
                                        opacity: 0.9,
                                      }}
                                    >
                                      {plannerLogcats[script.id]}
                                    </div>
                                  </>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Center: Device Screen and Canvas Viewport */}
        <div
          style={{
            flex: 1,
            height: '100%',
            position: 'relative',
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'stretch',
            justifyContent: 'stretch',
          }}
        >
          {isAndroid && (
            <>
              <input
                id="midscene-import-script-input"
                name="midscene-import-script-input"
                type="file"
                ref={fileInputRefYml}
                style={{ display: 'none' }}
                multiple
                accept=".yaml,.yml,.json"
                onChange={importMultipleScripts}
              />
              <input
                id="midscene-import-plan-input"
                name="midscene-import-plan-input"
                type="file"
                ref={fileInputRefPlan}
                style={{ display: 'none' }}
                accept=".json"
                onChange={importPlan}
              />
            </>
          )}

          {showInsecureContextHint && (
            <Popover
              content={
                <div style={{ maxWidth: 360 }}>
                  <p style={{ margin: '0 0 8px' }}>
                    Live scrcpy streaming is unavailable because WebCodecs API
                    is disabled in non-secure (HTTP) contexts with non-localhost
                    addresses.
                  </p>
                  <p style={{ margin: '0 0 8px' }}>
                    Currently using screenshot polling as fallback. To enable
                    scrcpy streaming:
                  </p>
                  <ol style={{ margin: 0, paddingLeft: 18 }}>
                    <li>
                      Open{' '}
                      <code>
                        chrome://flags/#unsafely-treat-insecure-origin-as-secure
                      </code>
                    </li>
                    <li>
                      Add <code>{window.location.origin}</code>
                    </li>
                    <li>
                      Set to <b>Enabled</b> and relaunch Chrome
                    </li>
                  </ol>
                </div>
              }
              title="Screenshot polling mode"
              trigger="click"
              placement="bottomRight"
            >
              <button
                type="button"
                style={{
                  position: 'absolute',
                  top: 14,
                  right: 8,
                  zIndex: 10,
                  background: '#faad14',
                  border: 'none',
                  borderRadius: '50%',
                  width: 28,
                  height: 28,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  boxShadow: '0 2px 6px rgba(0,0,0,0.2)',
                }}
              >
                <span
                  style={{
                    color: '#fff',
                    fontSize: 14,
                    fontWeight: 'bold',
                    lineHeight: 1,
                  }}
                >
                  !
                </span>
              </button>
            </Popover>
          )}
          {previewConnection.type === 'none' ? (
            <Alert
              type="warning"
              showIcon
              message="Preview unavailable"
              description="This session did not expose a preview capability in runtime metadata."
            />
          ) : scrcpyAvailable ? (
            <ScrcpyPanel
              connectingOverlay={connectingOverlay}
              deviceId={previewConnection.deviceId}
              onIntrinsicSize={setStreamSize}
              onStatusChange={onScrcpyStatusChange}
              renderErrorOverlay={renderErrorOverlay}
              serverUrl={previewConnection.scrcpyUrl}
              viewportStyle={scrcpyViewportStyle}
              contentRef={previewContentRef}
            />
          ) : (
            <ScreenshotViewer
              getScreenshot={() =>
                useScreenshot
                  ? playgroundSDK.getScreenshot()
                  : Promise.resolve(null)
              }
              getInterfaceInfo={() => playgroundSDK.getInterfaceInfo()}
              serverOnline={serverOnline}
              isUserOperating={isUserOperating}
              mjpegUrl={previewConnection.mjpegUrl}
              mode={resolvedScreenshotViewerMode}
              contentRef={previewContentRef}
            />
          )}
          <DeviceInteractionLayer
            enabled={
              manualControlEnabled &&
              serverOnline &&
              previewConnection.type !== 'none'
            }
            deviceSize={deviceSize}
            contentRef={previewContentRef}
            onTap={handleTap}
            onSwipe={handleSwipe}
            keyboardEnabled={manualKeyboardEnabled}
            onTextInput={handleTextInput}
            onKeyboardPress={handleKeyboardPress}
          />
          {/* Resolution Badge */}
          {(streamSize || deviceSize) && (
            <div
              style={{
                position: 'absolute',
                bottom: 12,
                left: 12,
                zIndex: 9,
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '4px 10px',
                borderRadius: '6px',
                background: 'rgba(28, 28, 30, 0.75)',
                backdropFilter: 'blur(8px)',
                WebkitBackdropFilter: 'blur(8px)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                color: 'rgba(255, 255, 255, 0.85)',
                fontSize: '11px',
                fontFamily:
                  'SFMono-Regular, Consolas, "Liberation Mono", Menlo, Courier, monospace',
                fontWeight: 500,
                boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)',
                userSelect: 'none',
                pointerEvents: 'none',
                transition: 'all 0.2s ease',
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: scrcpyAvailable
                    ? '#52c41a'
                    : previewConnection.mjpegUrl
                      ? '#1890ff'
                      : '#faad14',
                  boxShadow: scrcpyAvailable
                    ? '0 0 8px rgba(82, 196, 26, 0.6)'
                    : previewConnection.mjpegUrl
                      ? '0 0 8px rgba(24, 144, 255, 0.6)'
                      : '0 0 8px rgba(250, 173, 20, 0.6)',
                  display: 'inline-block',
                }}
              />
              <span>
                {streamSize
                  ? `${streamSize.width} × ${streamSize.height} (${scrcpyAvailable ? 'Live Stream' : 'Fallback'})`
                  : `${deviceSize?.width} × ${deviceSize?.height} (${previewConnection.mjpegUrl ? 'MJPEG Stream' : 'Screenshot Polling'})`}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
