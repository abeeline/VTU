import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CodeOutlined,
  EyeOutlined,
  FileTextOutlined,
  HomeOutlined,
  LoadingOutlined,
  RollbackOutlined,
  SaveOutlined,
  SendOutlined,
  StopOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Collapse,
  Input,
  Modal,
  Select,
  Space,
  Tag,
  Tooltip,
  message,
} from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './AgentDeviceConsole.less';

interface AgentDeviceConsoleProps {
  serverUrl: string;
  onCaseSaved?: () => void;
}

interface TaskEvent {
  id: string;
  at: number;
  kind: 'status' | 'observation' | 'reasoning' | 'action' | 'result' | 'error';
  message: string;
  data?: unknown;
}

interface TaskView {
  id: string;
  prompt: string;
  status: 'running' | 'success' | 'failed' | 'cancelled';
  startedAt?: number;
  finishedAt?: number;
  summary?: string;
  error?: string;
  events: TaskEvent[];
  artifacts?: {
    reportUrl?: string;
    videoUrls: string[];
    screenshotUrls: string[];
    warnings: string[];
  };
  canSaveCase?: boolean;
}

const commandOptions = [
  'devices',
  'capabilities',
  'doctor',
  'snapshot',
  'screenshot',
  'click',
  'press',
  'longpress',
  'fill',
  'type',
  'swipe',
  'scroll',
  'visual-inspect',
  'network-status',
  'back',
  'home',
  'app-switcher',
  'orientation',
  'wait',
  'find',
  'get',
  'is',
  'open',
  'close-app',
  'apps',
  'install',
  'reinstall',
  'push',
  'trigger-event',
  'batch',
  'record',
  'trace',
  'logs',
  'events',
  'network',
  'audio',
  'perf',
  'keyboard',
  'clipboard',
].map((value) => ({ label: value, value }));

function formatData(value: unknown): string {
  if (value === undefined) return '';
  if (
    value &&
    typeof value === 'object' &&
    'text' in value &&
    typeof (value as { text?: unknown }).text === 'string'
  ) {
    return (value as { text: string }).text;
  }
  return JSON.stringify(value, null, 2);
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload?.error || `Request failed (${response.status})`);
  }
  return payload as T;
}

async function pollJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 5_000);
  try {
    return await requestJson<T>(url, { signal: controller.signal });
  } finally {
    window.clearTimeout(timeout);
  }
}

export function AgentDeviceConsole({
  serverUrl,
  onCaseSaved,
}: AgentDeviceConsoleProps) {
  const [prompt, setPrompt] = useState('');
  const [task, setTask] = useState<TaskView | null>(null);
  const [command, setCommand] = useState('snapshot');
  const [argsText, setArgsText] = useState('{}');
  const [commandRunning, setCommandRunning] = useState(false);
  const [commandOutput, setCommandOutput] = useState('');
  const [saveCaseOpen, setSaveCaseOpen] = useState(false);
  const [saveCaseName, setSaveCaseName] = useState('');
  const [savingCase, setSavingCase] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [statusError, setStatusError] = useState<string>();
  const eventListRef = useRef<HTMLDivElement>(null);
  const followEventsRef = useRef(true);
  const taskRunning = task?.status === 'running';
  const taskFinalizing = Boolean(task && !task.finishedAt && !taskRunning);
  const taskActive = taskRunning || taskFinalizing;

  const api = useCallback(
    (path: string) => `${serverUrl.replace(/\/$/, '')}/agent-device${path}`,
    [serverUrl],
  );
  const artifactHref = useCallback(
    (artifactPath: string) => `${serverUrl.replace(/\/$/, '')}${artifactPath}`,
    [serverUrl],
  );

  useEffect(() => {
    if (task) return;
    void requestJson<TaskView>(api('/task/latest'))
      .then(setTask)
      .catch(() => undefined);
  }, [api, task]);

  useEffect(() => {
    if (!task || task.finishedAt) return;
    let consecutiveFailures = 0;
    let polling = false;
    const poll = async () => {
      if (polling) return;
      polling = true;
      try {
        const next = await pollJson<TaskView>(api(`/task/${task.id}`));
        if (consecutiveFailures >= 5) {
          message.success('Agent Run status connection restored');
        }
        consecutiveFailures = 0;
        setStatusError(undefined);
        setTask(next);
      } catch (error) {
        consecutiveFailures += 1;
        const detail = error instanceof Error ? error.message : String(error);
        setStatusError(
          `Agent Run status update failed (${consecutiveFailures} attempt${consecutiveFailures === 1 ? '' : 's'}): ${detail}. The console will keep retrying automatically.`,
        );
        if (consecutiveFailures === 1) {
          message.warning('Agent Run status is temporarily unavailable');
        }
        if (consecutiveFailures === 5) {
          message.warning(
            'Agent Run status connection is interrupted; recovery continues automatically',
          );
        }
      } finally {
        polling = false;
      }
    };
    const timer = window.setInterval(poll, 1_200);
    void poll();
    return () => {
      window.clearInterval(timer);
    };
  }, [api, task?.finishedAt, task?.id]);

  useEffect(() => {
    if (!followEventsRef.current) return;
    eventListRef.current?.scrollTo({
      top: eventListRef.current.scrollHeight,
      behavior: 'auto',
    });
  }, [task?.events.length]);

  const runTask = useCallback(async () => {
    const goal = prompt.trim();
    if (!goal || taskActive) return;
    try {
      const result = await requestJson<{ taskId: string }>(api('/task'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: goal }),
      });
      setTask({
        id: result.taskId,
        prompt: goal,
        status: 'running',
        events: [],
      });
      setStatusError(undefined);
      followEventsRef.current = true;
      setPrompt('');
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    }
  }, [api, prompt, taskActive]);

  const cancelTask = useCallback(async () => {
    if (!task || cancelling) return;
    setCancelling(true);
    try {
      setTask(
        await requestJson<TaskView>(api(`/task/${task.id}/cancel`), {
          method: 'POST',
        }),
      );
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setCancelling(false);
    }
  }, [api, cancelling, task]);

  const saveTaskAsCase = useCallback(async () => {
    if (!task || !saveCaseName.trim()) return;
    setSavingCase(true);
    try {
      await requestJson(api(`/task/${task.id}/save-case`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: saveCaseName }),
      });
      setSaveCaseOpen(false);
      onCaseSaved?.();
      message.success('Saved to Test Planner');
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingCase(false);
    }
  }, [api, onCaseSaved, saveCaseName, task]);

  const runCommand = useCallback(
    async (nextCommand = command, nextArgsText = argsText) => {
      if (commandRunning) return;
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(nextArgsText || '{}');
      } catch {
        message.error('Arguments must be valid JSON');
        return;
      }
      setCommandRunning(true);
      setCommandOutput('');
      try {
        const result = await requestJson<{ result: unknown }>(api('/command'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: nextCommand, args }),
        });
        setCommandOutput(formatData(result.result) || '(no output)');
      } catch (error) {
        setCommandOutput(
          `Error: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        setCommandRunning(false);
      }
    },
    [api, argsText, command, commandRunning],
  );

  const statusIcon = useMemo(() => {
    if (!task || task.status === 'running') return <LoadingOutlined spin />;
    if (task.status === 'success') return <CheckCircleOutlined />;
    return <CloseCircleOutlined />;
  }, [task]);

  return (
    <div className="agent-device-console">
      <div className="agent-device-run-title">Agent Run</div>
      <div className="agent-device-run-view">
        <div
          className="agent-device-task-log"
          ref={eventListRef}
          onScroll={(event) => {
            const element = event.currentTarget;
            followEventsRef.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              48;
          }}
        >
          {!task ? (
            <div className="agent-device-empty">
              <CodeOutlined />
              <span>Agent Device</span>
            </div>
          ) : (
            <>
              <div className="agent-device-goal">
                <span>{task.prompt}</span>
                <Tag
                  icon={statusIcon}
                  color={
                    task.status === 'running'
                      ? 'processing'
                      : task.status === 'success'
                        ? 'success'
                        : 'error'
                  }
                >
                  {task.status}
                </Tag>
              </div>
              {task.events.map((event) => (
                <div
                  className={`agent-device-event agent-device-event-${event.kind}`}
                  key={event.id}
                >
                  <div className="agent-device-event-head">
                    <span>{event.kind}</span>
                    <time>{new Date(event.at).toLocaleTimeString()}</time>
                  </div>
                  <div className="agent-device-event-message">
                    {event.message}
                  </div>
                  {event.data !== undefined && (
                    <pre>{formatData(event.data)}</pre>
                  )}
                </div>
              ))}
              {(task.summary || task.error) && (
                <Alert
                  type={task.status === 'success' ? 'success' : 'error'}
                  showIcon
                  message={task.summary || task.error}
                />
              )}
              {statusError && (
                <Alert type="error" showIcon message={statusError} />
              )}
            </>
          )}
        </div>

        <Collapse
          ghost
          size="small"
          items={[
            {
              key: 'commands',
              label: 'Agent Device Commands',
              children: (
                <div className="agent-device-command-panel">
                  <Space.Compact block>
                    <Select
                      showSearch
                      value={command}
                      options={commandOptions}
                      onChange={setCommand}
                      style={{ width: 150 }}
                    />
                    <Button
                      icon={
                        commandRunning ? <LoadingOutlined /> : <SendOutlined />
                      }
                      disabled={commandRunning}
                      onClick={() => void runCommand()}
                    />
                  </Space.Compact>
                  <Input.TextArea
                    value={argsText}
                    onChange={(event) => setArgsText(event.target.value)}
                    rows={3}
                    spellCheck={false}
                  />
                  <div className="agent-device-quick-actions">
                    <Tooltip title="Snapshot">
                      <Button
                        icon={<EyeOutlined />}
                        onClick={() => void runCommand('snapshot', '{}')}
                      />
                    </Tooltip>
                    <Tooltip title="Back">
                      <Button
                        icon={<RollbackOutlined />}
                        onClick={() => void runCommand('back', '{}')}
                      />
                    </Tooltip>
                    <Tooltip title="Home">
                      <Button
                        icon={<HomeOutlined />}
                        onClick={() => void runCommand('home', '{}')}
                      />
                    </Tooltip>
                  </div>
                  {commandOutput && <pre>{commandOutput}</pre>}
                </div>
              ),
            },
          ]}
        />

        {task?.finishedAt && task.artifacts && (
          <div className="agent-device-artifacts">
            {task.canSaveCase && (
              <Button
                type="primary"
                icon={<SaveOutlined />}
                onClick={() => {
                  setSaveCaseName(task.prompt.slice(0, 80));
                  setSaveCaseOpen(true);
                }}
              >
                Save as Test Case
              </Button>
            )}
            {task.artifacts.reportUrl && (
              <Button
                icon={<FileTextOutlined />}
                href={artifactHref(task.artifacts.reportUrl)}
                target="_blank"
              >
                Report
              </Button>
            )}
            {task.artifacts.videoUrls.map((url, index) => (
              <Button
                icon={<VideoCameraOutlined />}
                href={artifactHref(url)}
                target="_blank"
                key={url}
              >
                Video
                {task.artifacts!.videoUrls.length > 1 ? ` ${index + 1}` : ''}
              </Button>
            ))}
            {task.artifacts.screenshotUrls.map((url, index) => (
              <Button
                icon={<EyeOutlined />}
                href={artifactHref(url)}
                target="_blank"
                key={url}
              >
                {index === 0 ? 'Before' : 'After'}
              </Button>
            ))}
          </div>
        )}

        <div className="agent-device-prompt">
          <Input.TextArea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onPressEnter={(event) => {
              if (!event.shiftKey) {
                event.preventDefault();
                void runTask();
              }
            }}
            autoSize={{ minRows: 2, maxRows: 5 }}
            placeholder="Describe the Android task"
            disabled={taskActive}
          />
          {taskRunning ? (
            <Button
              danger
              icon={<StopOutlined />}
              disabled={cancelling}
              loading={cancelling}
              onClick={() => void cancelTask()}
            />
          ) : taskFinalizing ? (
            <Tooltip title="Finalizing Agent Run artifacts">
              <Button disabled icon={<LoadingOutlined spin />} />
            </Tooltip>
          ) : (
            <Button
              type="primary"
              icon={<SendOutlined />}
              disabled={!prompt.trim()}
              onClick={() => void runTask()}
            />
          )}
        </div>
      </div>
      <Modal
        title="Save as Test Case"
        open={saveCaseOpen}
        okText="Save"
        confirmLoading={savingCase}
        okButtonProps={{ disabled: !saveCaseName.trim() }}
        onOk={() => void saveTaskAsCase()}
        onCancel={() => setSaveCaseOpen(false)}
      >
        <Input
          value={saveCaseName}
          onChange={(event) => setSaveCaseName(event.target.value)}
          placeholder="Case name"
          onPressEnter={() => void saveTaskAsCase()}
        />
      </Modal>
    </div>
  );
}
