import yaml from 'js-yaml';
import type { InfoListItem } from '../types';

export interface RecordedStep {
  type: string;
  prompt: string;
}

/**
 * Filter the playground conversation history for successful steps.
 * A step is successful if it has a corresponding result item without any error.
 */
export function extractSuccessfulSteps(
  infoList: InfoListItem[],
): RecordedStep[] {
  const steps: RecordedStep[] = [];
  const userItems = infoList.filter((item) => item.type === 'user');
  for (const userItem of userItems) {
    const userIndex = infoList.indexOf(userItem);
    let isSuccess = true;
    let hasResult = false;
    let stepAddedFromResult = false;
    for (let i = userIndex + 1; i < infoList.length; i++) {
      const nextItem = infoList[i];
      if (nextItem.type === 'user') {
        break;
      }
      if (nextItem.type === 'result') {
        hasResult = true;
        if (nextItem.result?.error) {
          isSuccess = false;
        }
        if (isSuccess && nextItem.plannerSteps?.length) {
          steps.push(...nextItem.plannerSteps);
          stepAddedFromResult = true;
        } else if (
          isSuccess &&
          !nextItem.hideAddToPlanner &&
          nextItem.plannerStep
        ) {
          steps.push(nextItem.plannerStep);
          stepAddedFromResult = true;
        }
        break;
      }
    }
    if (hasResult && isSuccess && !stepAddedFromResult) {
      const content = userItem.content || '';
      const colonIndex = content.indexOf(':');
      if (colonIndex !== -1) {
        const type = content.substring(0, colonIndex).trim();
        const prompt = content.substring(colonIndex + 1).trim();
        steps.push({ type, prompt });
      } else {
        steps.push({ type: 'aiAct', prompt: content });
      }
    }
  }
  return steps;
}

// Action types that typically change UI state and benefit from assertion hints
const ACTION_TYPES_FOR_ASSERT_HINT = new Set([
  'aiAct',
  'aiAction',
  'ai',
  'aiTap',
  'aiInput',
  'aiScroll',
  'aiKeyboardPress',
]);

/**
 * Generate standard Midscene YAML test script content based on extracted steps.
 * When the recorded session contains only action steps (no aiAssert),
 * commented-out aiAssert hints are appended after each action to guide users
 * toward adding verification to their tests.
 */
export function generateYAML({
  successfulSteps,
  deviceType = 'android',
  deviceId = 'default',
  targetDeviceName = 'Device',
}: {
  successfulSteps: RecordedStep[];
  deviceType?: string;
  deviceId?: string;
  targetDeviceName?: string;
}): string {
  const yamlHeader = [
    '# Midscene Auto-Generated Test Script',
    '# Run this using: npx midscene <filename>.yaml',
    '',
  ];

  if (deviceType === 'android') {
    yamlHeader.push('android:');
    yamlHeader.push(`  deviceId: ${deviceId}`);
  } else if (deviceType === 'ios') {
    yamlHeader.push('ios:');
    yamlHeader.push(`  deviceId: ${deviceId}`);
  } else if (deviceType === 'web') {
    yamlHeader.push('web:');
    yamlHeader.push('  url: https://example.com # replace with your URL');
  } else if (deviceType === 'computer') {
    yamlHeader.push('computer: {}');
  } else {
    yamlHeader.push('target: {}');
  }

  yamlHeader.push('');
  yamlHeader.push('tasks:');
  yamlHeader.push(`  - name: Recorded Playground Test on ${targetDeviceName}`);
  yamlHeader.push('    flow:');

  // Check if the user already included any assertions in their session
  const hasExplicitAsserts = successfulSteps.some(
    (step) => step.type === 'aiAssert' || step.type === 'aiWaitFor',
  );

  const stepsYaml: string[] = [];

  for (const step of successfulSteps) {
    stepsYaml.push(`      - ${step.type}: ${JSON.stringify(step.prompt)}`);

    // Add a commented-out aiAssert hint after action steps when the user
    // hasn't already written any assertions, so the exported YAML serves
    // as a better starting point for real test scripts.
    if (!hasExplicitAsserts && ACTION_TYPES_FOR_ASSERT_HINT.has(step.type)) {
      stepsYaml.push(
        `      # - aiAssert: "verify the expected result after: ${step.prompt.replace(/"/g, '\\"')}"`,
      );
    }
  }

  // If hints were added, include a short explanation at the top
  if (
    !hasExplicitAsserts &&
    stepsYaml.some((l) => l.includes('# - aiAssert'))
  ) {
    yamlHeader.splice(
      2,
      0,
      '# TIP: Uncomment the aiAssert lines below and describe the expected',
      '# result to turn this recording into a real test with assertions.',
    );
  }

  return [...yamlHeader, ...stepsYaml].join('\n');
}

const VALID_FLOW_KEYS = new Set([
  'aiAct',
  'aiAction',
  'ai',
  'aiAssert',
  'aiQuery',
  'aiTap',
  'aiDoubleClick',
  'aiHover',
  'aiInput',
  'aiRightClick',
  'aiKeyboardPress',
  'aiScroll',
  'aiLocate',
  'aiBoolean',
  'aiNumber',
  'aiString',
  'aiAsk',
  'aiWaitFor',
  'sleep',
  'Sleep',
  'javascript',
  'runAdbShell',
  'RunAdbShell',
  'launch',
  'Launch',
  'terminate',
  'Terminate',
]);

const FLOW_KEY_ALIASES: Record<string, string> = {
  ai: 'aiAct',
  aiAction: 'aiAct',
  runAdbShell: 'RunAdbShell',
  launch: 'Launch',
  terminate: 'Terminate',
  sleep: 'Sleep',
};

function normalizeFlowKey(type: string): string {
  return FLOW_KEY_ALIASES[type] || type;
}

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizePromptValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '';
}

function pickFlowActionKey(flowItem: Record<string, any>): string | null {
  for (const key of Object.keys(flowItem)) {
    if (VALID_FLOW_KEYS.has(key)) {
      return key;
    }
  }
  return null;
}

function parseFlowItem(flowItem: unknown): RecordedStep | null {
  if (!isRecord(flowItem)) return null;

  const rawType = pickFlowActionKey(flowItem);
  if (!rawType) return null;

  const value = flowItem[rawType];
  if (isRecord(value)) {
    const prompt =
      normalizePromptValue(value.prompt) ||
      normalizePromptValue(value.locate) ||
      normalizePromptValue(value.command) ||
      normalizePromptValue(value.uri) ||
      normalizePromptValue(value.text) ||
      normalizePromptValue(value.value);
    if (!prompt) return null;
    return { type: normalizeFlowKey(rawType), prompt };
  }

  const prompt = normalizePromptValue(value);
  return prompt ? { type: normalizeFlowKey(rawType), prompt } : null;
}

function parseYAMLFlowFromObject(parsed: unknown): RecordedStep[] {
  const steps: RecordedStep[] = [];
  const addFlow = (flow: unknown) => {
    if (!Array.isArray(flow)) return;
    for (const flowItem of flow) {
      const step = parseFlowItem(flowItem);
      if (step) steps.push(step);
    }
  };

  if (Array.isArray(parsed)) {
    addFlow(parsed);
    return steps;
  }

  if (!isRecord(parsed)) return steps;

  if (Array.isArray(parsed.tasks)) {
    for (const task of parsed.tasks) {
      if (isRecord(task)) addFlow(task.flow);
    }
    return steps;
  }

  addFlow(parsed.flow);
  return steps;
}

function parseYAMLFlowByLine(yamlContent: string): RecordedStep[] {
  const steps: RecordedStep[] = [];
  const lines = yamlContent.split('\n');
  for (const line of lines) {
    // Match lines starting with optional indentation, a hyphen, optional space, alphanumeric type/key, colon, optional space, and string value
    const match = line.match(/^\s*-\s*([a-zA-Z0-9]+):\s*(.*)$/);
    if (match) {
      const type = match[1].trim();
      if (!VALID_FLOW_KEYS.has(type)) {
        continue;
      }

      let prompt = match[2].trim();

      // Strip outer double or single quotes if present
      if (
        (prompt.startsWith('"') && prompt.endsWith('"')) ||
        (prompt.startsWith("'") && prompt.endsWith("'"))
      ) {
        prompt = prompt.substring(1, prompt.length - 1);
      }

      // Try to unescape standard JSON-escaped quotes if they were double-quoted
      try {
        if (match[2].trim().startsWith('"')) {
          prompt = JSON.parse(`{"val": ${match[2].trim()}}`).val;
        }
      } catch (e) {
        // Fallback to simple stripping if JSON parse fails
      }

      steps.push({ type: normalizeFlowKey(type), prompt });
    }
  }
  return steps;
}

/**
 * Parse a standard Midscene YAML script to extract executable steps.
 */
export function parseYAMLFlow(yamlContent: string): RecordedStep[] {
  try {
    const parsedSteps = parseYAMLFlowFromObject(
      yaml.load(yamlContent.replace(/\r/g, '')),
    );
    if (parsedSteps.length > 0) return parsedSteps;
  } catch (e) {
    // Fall through to the legacy line parser below for partial or malformed YAML.
  }
  return parseYAMLFlowByLine(yamlContent);
}
