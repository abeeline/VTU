import {
  DeleteOutlined,
  ExperimentOutlined,
  FileTextOutlined,
  LoadingOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  StopOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import {
  Button,
  Checkbox,
  Input,
  InputNumber,
  Popconfirm,
  Segmented,
  Space,
  Switch,
  Tag,
  Tooltip,
  message,
} from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';

interface PlannerCase {
  id: string;
  name: string;
  prompt: string;
  createdAt: number;
  updatedAt: number;
}

interface ExplorationPlan {
  title: string;
  summary: string;
  cases: Array<{
    name: string;
    prompt: string;
    milestones?: Array<{ title: string; acceptance: string }>;
  }>;
}

interface SuiteTest {
  file: string;
  title: string;
  status: 'passed' | 'failed' | 'skipped';
  durationMs: number;
  attempts: number;
  attemptFailures: Array<{ attempt: number; message: string }>;
  error?: { code?: string; message?: string };
  reportUrl?: string;
  artifactUrls: string[];
}

interface PlannerRun {
  id: string;
  status: 'running' | 'passed' | 'failed' | 'cancelled';
  startedAt: number;
  finishedAt?: number;
  error?: string;
  result?: {
    total: number;
    executed: number;
    passed: number;
    failed: number;
    skipped: number;
    notRun: number;
    durationMs: number;
    tests: SuiteTest[];
  };
  reportUrl?: string;
  junitUrl?: string;
  artifactUrls: string[];
}

interface AgentDevicePlannerProps {
  serverUrl: string;
  taskActive: boolean;
  refreshToken?: number;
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

const CASE_TEMPLATE = `前置条件：
- 测试可以从手机当前任意页面开始。

测试步骤：
1. 描述需要完成的操作目标。
2. 描述遇到弹窗或页面状态不一致时允许的恢复方式。

预期结果：
- 描述必须在界面上观察到的结果。

结束状态：
- 描述完成验证后手机应停留的位置。`;

export function AgentDevicePlanner({
  serverUrl,
  taskActive,
  refreshToken,
}: AgentDevicePlannerProps) {
  const [view, setView] = useState<'cases' | 'explore'>('cases');
  const [cases, setCases] = useState<PlannerCase[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [timeoutSeconds, setTimeoutSeconds] = useState(180);
  const [retries, setRetries] = useState(1);
  const [failFast, setFailFast] = useState(false);
  const [run, setRun] = useState<PlannerRun>();
  const [stopping, setStopping] = useState(false);
  const [explorationGoal, setExplorationGoal] = useState('');
  const [explorationPlan, setExplorationPlan] = useState<ExplorationPlan>();
  const [planning, setPlanning] = useState(false);

  const api = useCallback(
    (path: string) => `${serverUrl.replace(/\/$/, '')}/agent-device${path}`,
    [serverUrl],
  );
  const artifactHref = useCallback(
    (artifactPath: string) => `${serverUrl.replace(/\/$/, '')}${artifactPath}`,
    [serverUrl],
  );
  const runActive = run?.status === 'running';

  const selectCase = useCallback((item: PlannerCase) => {
    setSelectedId(item.id);
    setName(item.name);
    setPrompt(item.prompt);
  }, []);

  const loadCases = useCallback(async () => {
    setLoading(true);
    try {
      const result = await requestJson<{ cases: PlannerCase[] }>(
        api('/planner/cases'),
      );
      setCases(result.cases);
      setCheckedIds((ids) =>
        ids.filter((id) => result.cases.some((item) => item.id === id)),
      );
      const current = result.cases.find((item) => item.id === selectedId);
      if (current) selectCase(current);
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [api, selectCase, selectedId]);

  useEffect(() => {
    void loadCases();
  }, [loadCases, refreshToken]);

  useEffect(() => {
    if (!runActive || !run) return;
    let consecutiveFailures = 0;
    let polling = false;
    const poll = async () => {
      if (polling) return;
      polling = true;
      try {
        setRun(await pollJson<PlannerRun>(api(`/planner/runs/${run.id}`)));
        if (consecutiveFailures >= 5) {
          message.success('Planner status connection restored');
        }
        consecutiveFailures = 0;
      } catch (error) {
        consecutiveFailures += 1;
        if (consecutiveFailures === 1) {
          message.warning('Planner status is temporarily unavailable');
        }
        if (consecutiveFailures === 5) {
          message.warning(
            'Planner status connection is interrupted; recovery continues automatically',
          );
        }
      } finally {
        polling = false;
      }
    };
    const timer = window.setInterval(poll, 1_200);
    void poll();
    return () => window.clearInterval(timer);
  }, [api, run?.id, runActive]);

  const newCase = useCallback(() => {
    setSelectedId(undefined);
    setName('New Android test');
    setPrompt(CASE_TEMPLATE);
  }, []);

  const saveCase = useCallback(async () => {
    if (!name.trim() || !prompt.trim()) return;
    setSaving(true);
    try {
      const saved = await requestJson<PlannerCase>(
        api(
          `/planner/cases${selectedId ? `/${encodeURIComponent(selectedId)}` : ''}`,
        ),
        {
          method: selectedId ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, prompt }),
        },
      );
      await loadCases();
      selectCase(saved);
      message.success('Agent Run case saved');
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }, [api, loadCases, name, prompt, selectCase, selectedId]);

  const deleteCase = useCallback(
    async (caseId?: string) => {
      const id = caseId || selectedId;
      if (!id) return;
      try {
        await requestJson(api(`/planner/cases/${encodeURIComponent(id)}`), {
          method: 'DELETE',
        });
        setCheckedIds((values) => values.filter((value) => value !== id));
        if (selectedId === id) {
          setSelectedId(undefined);
          setName('');
          setPrompt('');
        }
        await loadCases();
        message.success('Case deleted');
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error));
      }
    },
    [api, loadCases, selectedId],
  );

  const startRun = useCallback(
    async (options: { singleId?: string; plan?: ExplorationPlan } = {}) => {
      try {
        const result = await requestJson<{ runId: string }>(
          api('/planner/runs'),
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              caseIds: options.singleId ? [options.singleId] : checkedIds,
              cases: options.plan?.cases,
              explorationGoal: options.plan ? explorationGoal : undefined,
              timeoutMs: timeoutSeconds * 1000,
              retries,
              failFast,
            }),
          },
        );
        setRun({
          id: result.runId,
          status: 'running',
          startedAt: Date.now(),
          artifactUrls: [],
        });
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error));
      }
    },
    [api, checkedIds, explorationGoal, failFast, retries, timeoutSeconds],
  );

  const generatePlan = useCallback(async () => {
    if (!explorationGoal.trim()) return;
    setPlanning(true);
    try {
      const plan = await requestJson<ExplorationPlan>(
        api('/planner/explorations/plan'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ goal: explorationGoal }),
        },
      );
      setExplorationPlan(plan);
      setTimeoutSeconds((current) => Math.max(current, 300));
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setPlanning(false);
    }
  }, [api, explorationGoal]);

  const stopRun = useCallback(async () => {
    if (!run || stopping) return;
    setStopping(true);
    try {
      await requestJson(api(`/planner/runs/${run.id}/cancel`), {
        method: 'POST',
      });
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setStopping(false);
    }
  }, [api, run, stopping]);

  const selectedCase = useMemo(
    () => cases.find((item) => item.id === selectedId),
    [cases, selectedId],
  );

  return (
    <div className="agent-device-planner">
      <Segmented
        block
        value={view}
        disabled={runActive}
        options={[
          { label: 'Saved Cases', value: 'cases' },
          { label: 'Exploratory Test', value: 'explore' },
        ]}
        onChange={(value) => setView(value as 'cases' | 'explore')}
      />

      {view === 'cases' ? (
        <div className="agent-device-case-workspace">
          <aside className="agent-device-case-list">
            <div className="agent-device-section-head">
              <strong>Agent Run cases</strong>
              <Space size={4}>
                <Tooltip title="Refresh">
                  <Button
                    size="small"
                    icon={<ReloadOutlined spin={loading} />}
                    onClick={() => void loadCases()}
                  />
                </Tooltip>
                <Tooltip title="New case">
                  <Button
                    size="small"
                    icon={<PlusOutlined />}
                    onClick={newCase}
                  />
                </Tooltip>
              </Space>
            </div>
            <Checkbox
              indeterminate={
                checkedIds.length > 0 && checkedIds.length < cases.length
              }
              checked={cases.length > 0 && checkedIds.length === cases.length}
              onChange={(event) =>
                setCheckedIds(
                  event.target.checked ? cases.map((item) => item.id) : [],
                )
              }
            >
              Select all
            </Checkbox>
            <div className="agent-device-case-items">
              {cases.map((item) => (
                <div
                  className={`agent-device-case-item${item.id === selectedId ? ' selected' : ''}`}
                  key={item.id}
                  onClick={() => selectCase(item)}
                >
                  <Checkbox
                    checked={checkedIds.includes(item.id)}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) =>
                      setCheckedIds((values) =>
                        event.target.checked
                          ? [...new Set([...values, item.id])]
                          : values.filter((id) => id !== item.id),
                      )
                    }
                  />
                  <span title={item.name}>{item.name}</span>
                  <Tooltip title="Run case">
                    <Button
                      type="text"
                      size="small"
                      icon={<PlayCircleOutlined />}
                      disabled={taskActive || runActive}
                      onClick={(event) => {
                        event.stopPropagation();
                        void startRun({ singleId: item.id });
                      }}
                    />
                  </Tooltip>
                  <Popconfirm
                    title="Delete this case?"
                    onConfirm={() => void deleteCase(item.id)}
                  >
                    <Tooltip title="Delete case">
                      <Button
                        danger
                        type="text"
                        size="small"
                        icon={<DeleteOutlined />}
                        disabled={runActive}
                        onClick={(event) => event.stopPropagation()}
                      />
                    </Tooltip>
                  </Popconfirm>
                </div>
              ))}
            </div>
          </aside>

          <section className="agent-device-case-editor">
            <div className="agent-device-section-head">
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Case name"
                variant="borderless"
              />
              <Space size={4}>
                {selectedCase && (
                  <Popconfirm
                    title="Delete this case?"
                    onConfirm={() => void deleteCase()}
                  >
                    <Button danger size="small" icon={<DeleteOutlined />} />
                  </Popconfirm>
                )}
                <Button
                  type="primary"
                  size="small"
                  icon={<SaveOutlined />}
                  loading={saving}
                  disabled={!name.trim() || !prompt.trim()}
                  onClick={() => void saveCase()}
                >
                  Save
                </Button>
              </Space>
            </div>
            <Input.TextArea
              className="agent-device-prompt-editor"
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="Describe steps, recovery rules, and expected results"
            />
          </section>
        </div>
      ) : (
        <div className="agent-device-exploration">
          <div className="agent-device-section-head">
            <strong>Exploration goal</strong>
            <Button
              icon={<ExperimentOutlined />}
              loading={planning}
              disabled={!explorationGoal.trim() || runActive}
              onClick={() => void generatePlan()}
            >
              Generate plan
            </Button>
          </div>
          <Input.TextArea
            value={explorationGoal}
            onChange={(event) => setExplorationGoal(event.target.value)}
            autoSize={{ minRows: 3, maxRows: 7 }}
            placeholder="Describe the version changes, risk areas, and testing focus"
            disabled={runActive}
          />
          {explorationPlan && (
            <div className="agent-device-exploration-plan">
              <div>
                <strong>{explorationPlan.title}</strong>
                <span>{explorationPlan.summary}</span>
              </div>
              {explorationPlan.cases.map((item, index) => (
                <div
                  className="agent-device-exploration-case"
                  key={`${index}-${item.name}`}
                >
                  <Input
                    value={item.name}
                    onChange={(event) =>
                      setExplorationPlan((current) =>
                        current
                          ? {
                              ...current,
                              cases: current.cases.map((value, itemIndex) =>
                                itemIndex === index
                                  ? { ...value, name: event.target.value }
                                  : value,
                              ),
                            }
                          : current,
                      )
                    }
                  />
                  <Input.TextArea
                    value={item.prompt}
                    autoSize={{ minRows: 3, maxRows: 8 }}
                    onChange={(event) =>
                      setExplorationPlan((current) =>
                        current
                          ? {
                              ...current,
                              cases: current.cases.map((value, itemIndex) =>
                                itemIndex === index
                                  ? { ...value, prompt: event.target.value }
                                  : value,
                              ),
                            }
                          : current,
                      )
                    }
                  />
                  {item.milestones && item.milestones.length > 0 && (
                    <ol className="agent-device-exploration-milestones">
                      {item.milestones.map((milestone, milestoneIndex) => (
                        <li key={`${milestoneIndex}-${milestone.title}`}>
                          <strong>{milestone.title}</strong>
                          <span>{milestone.acceptance}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="agent-device-suite-controls">
        <InputNumber
          min={30}
          max={3600}
          value={timeoutSeconds}
          onChange={(value) => setTimeoutSeconds(value || 180)}
          addonBefore="Timeout"
          addonAfter="s"
          disabled={runActive}
        />
        <InputNumber
          min={0}
          max={2}
          value={retries}
          onChange={(value) => setRetries(value || 0)}
          addonBefore="Retries"
          disabled={runActive}
        />
        <span className="agent-device-switch-label">
          <Switch size="small" checked={failFast} onChange={setFailFast} /> Fail
          fast
        </span>
        {runActive ? (
          <Button
            danger
            icon={<StopOutlined />}
            loading={stopping}
            onClick={() => void stopRun()}
          >
            Stop
          </Button>
        ) : (
          <Button
            type="primary"
            icon={<PlayCircleOutlined />}
            disabled={
              taskActive ||
              (view === 'cases'
                ? checkedIds.length === 0
                : !explorationPlan?.cases.length)
            }
            onClick={() =>
              void startRun(
                view === 'explore' && explorationPlan
                  ? { plan: explorationPlan }
                  : undefined,
              )
            }
          >
            {view === 'explore' ? 'Run plan' : 'Run selected'}
          </Button>
        )}
      </div>

      <div className="agent-device-suite-results">
        {!run ? null : runActive ? (
          <div className="agent-device-suite-running">
            <LoadingOutlined spin /> Running adaptive test plan
            {run.result && (
              <span>
                {run.result.executed}/{run.result.total}
              </span>
            )}
          </div>
        ) : (
          <>
            <div className="agent-device-suite-summary">
              <Tag color={run.status === 'passed' ? 'success' : 'error'}>
                {run.status}
              </Tag>
              <span>{run.result?.passed || 0} passed</span>
              <span>{run.result?.failed || 0} failed</span>
              <span>{run.result?.notRun || 0} not run</span>
              <span>{run.result?.durationMs || 0} ms</span>
              {run.reportUrl && (
                <Button
                  size="small"
                  icon={<FileTextOutlined />}
                  href={artifactHref(run.reportUrl)}
                  target="_blank"
                >
                  Report
                </Button>
              )}
              {run.junitUrl && (
                <Button
                  size="small"
                  href={artifactHref(run.junitUrl)}
                  target="_blank"
                >
                  JUnit
                </Button>
              )}
            </div>
            {run.error && <pre>{run.error}</pre>}
            {(run.result?.tests || []).map((test) => (
              <div
                className="agent-device-suite-result"
                key={`${test.file}-${test.title}`}
              >
                <div>
                  <Tag
                    color={
                      test.status === 'passed'
                        ? 'success'
                        : test.status === 'failed'
                          ? 'error'
                          : 'default'
                    }
                  >
                    {test.status}
                  </Tag>
                  <strong>{test.title}</strong>
                  <span>{test.durationMs} ms</span>
                  <span>{test.attempts} attempt(s)</span>
                  {test.reportUrl && (
                    <Button
                      size="small"
                      icon={<FileTextOutlined />}
                      href={artifactHref(test.reportUrl)}
                      target="_blank"
                    />
                  )}
                  {test.artifactUrls
                    .filter((url) => url.toLowerCase().endsWith('.mp4'))
                    .slice(0, 1)
                    .map((url) => (
                      <Button
                        size="small"
                        icon={<VideoCameraOutlined />}
                        href={artifactHref(url)}
                        target="_blank"
                        key={url}
                      />
                    ))}
                </div>
                {test.error && (
                  <div className="agent-device-recovery">
                    <strong>{test.error.code || 'Failure'}</strong>
                    <span>{test.error.message}</span>
                    {test.attemptFailures.map((failure) => (
                      <span key={failure.attempt}>
                        Attempt {failure.attempt}: {failure.message}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
