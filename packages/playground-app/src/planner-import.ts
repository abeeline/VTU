import yaml from 'js-yaml';

export interface ImportedPlannerScript {
  name: string;
  steps: any[];
  config?: Record<string, unknown>;
}

const FLOW_KEY_ALIASES: Record<string, string> = {
  ai: 'aiAct',
  aiAction: 'aiAct',
  runAdbShell: 'RunAdbShell',
  launch: 'Launch',
  terminate: 'Terminate',
  sleep: 'Sleep',
};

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

const normalizeFlowKey = (type: string) => FLOW_KEY_ALIASES[type] || type;

function stripScriptExtension(fileName: string): string {
  return fileName.replace(/\.(yaml|yml|json)$/i, '');
}

function normalizeScriptContent(content: string): string {
  return content
    .replace(/^\uFEFF/, '')
    .replace(/\r/g, '')
    .replace(/\0/g, '');
}

function stripYamlScalar(value: string): string {
  return value
    .trim()
    .replace(/,$/, '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'");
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

function parseFlowItemToPlannerStep(flowItem: unknown): any | null {
  if (!isRecord(flowItem)) return null;

  const rawType = pickFlowActionKey(flowItem);
  if (!rawType) return null;

  const type = normalizeFlowKey(rawType);
  const value = flowItem[rawType];
  const {
    [rawType]: _actionValue,
    name: _name,
    description: _description,
    ...extraParams
  } = flowItem;

  if (isRecord(value)) {
    const prompt =
      normalizePromptValue(value.prompt) ||
      normalizePromptValue(value.locate) ||
      normalizePromptValue(value.command) ||
      normalizePromptValue(value.uri) ||
      normalizePromptValue(value.text) ||
      normalizePromptValue(value.value);

    return {
      type,
      prompt,
      params: {
        ...value,
        ...extraParams,
      },
    };
  }

  const prompt = normalizePromptValue(value);
  if (!prompt && Object.keys(extraParams).length === 0) return null;

  return {
    type,
    prompt,
    ...(Object.keys(extraParams).length > 0 ? { params: extraParams } : {}),
  };
}

export function normalizePlannerStep(step: any) {
  const rawType = String(step?.type || '').trim();
  const type = normalizeFlowKey(rawType);

  const prompt =
    typeof step?.prompt === 'string'
      ? step.prompt
      : typeof step?.params === 'string'
        ? step.params
        : '';
  const params =
    step?.params && typeof step.params === 'object' ? step.params : undefined;

  if (type === 'RunAdbShell') {
    return {
      ...step,
      type,
      prompt: prompt || params?.command || '',
      params: { command: prompt || params?.command || '' },
    };
  }
  if (type === 'Launch' || type === 'Terminate') {
    return {
      ...step,
      type,
      prompt: prompt || params?.uri || '',
      params: { uri: prompt || params?.uri || '' },
    };
  }
  if (type === 'Sleep') {
    const timeMs =
      typeof params?.timeMs === 'number'
        ? params.timeMs
        : Number.parseInt(prompt, 10) || 1000;
    return {
      ...step,
      type,
      prompt: String(timeMs),
      params: { timeMs },
    };
  }

  if (params) {
    return {
      ...step,
      type,
      prompt,
      params,
    };
  }

  return {
    ...step,
    type,
    prompt,
  };
}

export function normalizePlannerSteps(steps: any[]): any[] {
  return steps
    .map(normalizePlannerStep)
    .filter((step) => step.type && (step.prompt || step.params));
}

function scriptFromFlow(
  name: string,
  flow: unknown,
  config?: Record<string, unknown>,
): ImportedPlannerScript | null {
  if (!Array.isArray(flow)) return null;

  const steps = normalizePlannerSteps(
    flow.map(parseFlowItemToPlannerStep).filter(Boolean),
  );
  if (steps.length === 0) return null;

  return {
    name,
    steps,
    config,
  };
}

function parseLooseFlowScripts(
  content: string,
  fallbackName: string,
): ImportedPlannerScript[] {
  const scripts: ImportedPlannerScript[] = [];
  const lines = content.split('\n');
  let currentName = fallbackName;
  let currentSteps: any[] = [];
  let inFlow = false;
  let flowIndent = 0;

  const flush = () => {
    const steps = normalizePlannerSteps(currentSteps);
    if (steps.length === 0) return;
    scripts.push({
      name: currentName,
      steps,
    });
    currentSteps = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = line.search(/\S/);
    const taskNameMatch = trimmed.match(/^-\s*name\s*[:：]\s*(.*)$/);
    if (taskNameMatch) {
      flush();
      currentName = stripYamlScalar(taskNameMatch[1]) || fallbackName;
      inFlow = false;
      continue;
    }

    if (/^flow\s*[:：]\s*$/.test(trimmed)) {
      inFlow = true;
      flowIndent = indent;
      continue;
    }

    if (inFlow && indent <= flowIndent && !trimmed.startsWith('-')) {
      inFlow = false;
    }
    const match = trimmed.match(/^-?\s*"?([A-Za-z][\w]*)"?\s*[:：]\s*(.*)$/);
    if (!match) continue;

    const [, rawType, rawPrompt] = match;
    if (!VALID_FLOW_KEYS.has(rawType)) continue;

    const prompt = stripYamlScalar(rawPrompt);
    if (!prompt && inFlow) continue;

    const step = parseFlowItemToPlannerStep({ [rawType]: prompt });
    if (step) currentSteps.push(step);
  }

  flush();
  return scripts;
}

function parseQuotedActionScripts(
  content: string,
  fallbackName: string,
): ImportedPlannerScript[] {
  const steps: any[] = [];
  const actionKeys = [...VALID_FLOW_KEYS].sort((a, b) => b.length - a.length);
  const actionPattern = actionKeys
    .map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const quotedPairPattern = new RegExp(
    `["']?(${actionPattern})["']?\\s*[:：]\\s*["']([^"']+)["']`,
    'g',
  );

  for (const match of content.matchAll(quotedPairPattern)) {
    const [, rawType, prompt] = match;
    const step = parseFlowItemToPlannerStep({ [rawType]: prompt });
    if (step) steps.push(step);
  }

  const normalizedSteps = normalizePlannerSteps(steps);
  return normalizedSteps.length > 0
    ? [
        {
          name: fallbackName,
          steps: normalizedSteps,
        },
      ]
    : [];
}

function scriptFromRawContent(
  content: string,
  fallbackName: string,
): ImportedPlannerScript[] {
  const prompt = content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .join('\n')
    .trim();

  if (!prompt) return [];

  return [
    {
      name: fallbackName,
      steps: [
        {
          type: 'aiAct',
          prompt,
        },
      ],
    },
  ];
}

function parseParsedScript(
  parsed: unknown,
  fallbackName: string,
): ImportedPlannerScript[] {
  if (Array.isArray(parsed)) {
    const script = scriptFromFlow(fallbackName, parsed);
    return script ? [script] : [];
  }

  if (!isRecord(parsed)) return [];

  if (Array.isArray(parsed.scripts)) {
    return parsed.scripts
      .map((script: unknown, index: number): ImportedPlannerScript | null => {
        if (!isRecord(script)) return null;
        return {
          name: String(script.name || `${fallbackName} ${index + 1}`),
          steps: normalizePlannerSteps(script.steps || script.flow || []),
          config: isRecord(script.config) ? script.config : undefined,
        };
      })
      .filter(
        (
          script: ImportedPlannerScript | null,
        ): script is ImportedPlannerScript =>
          !!script && script.steps.length > 0,
      );
  }

  if (Array.isArray(parsed.tasks)) {
    return parsed.tasks
      .map((task: unknown, index: number) => {
        if (!isRecord(task)) return null;
        return scriptFromFlow(
          String(task.name || `${fallbackName} ${index + 1}`),
          task.flow,
          isRecord(task.config) ? task.config : undefined,
        );
      })
      .filter(
        (
          script: ImportedPlannerScript | null,
        ): script is ImportedPlannerScript => !!script,
      );
  }

  if (Array.isArray(parsed.steps)) {
    const steps = normalizePlannerSteps(parsed.steps);
    return steps.length > 0
      ? [
          {
            name: String(parsed.name || fallbackName),
            steps,
            config: isRecord(parsed.config) ? parsed.config : undefined,
          },
        ]
      : [];
  }

  if (Array.isArray(parsed.flow)) {
    const script = scriptFromFlow(
      String(parsed.name || fallbackName),
      parsed.flow,
      isRecord(parsed.config) ? parsed.config : undefined,
    );
    return script ? [script] : [];
  }

  return [];
}

export function parseImportedPlannerScripts(
  content: string,
  fileName: string,
): ImportedPlannerScript[] {
  const fallbackName = stripScriptExtension(fileName);
  const normalizedContent = normalizeScriptContent(content);

  if (fileName.toLowerCase().endsWith('.json')) {
    try {
      const jsonScripts = parseParsedScript(
        JSON.parse(normalizedContent),
        fallbackName,
      );
      if (jsonScripts.length > 0) return jsonScripts;
    } catch (_err) {
      // Continue with text-based import below. Import Script should not reject
      // a useful script just because the selected file has an unexpected suffix.
    }
  }

  let yamlError: unknown;
  try {
    const parsedYaml = yaml.load(normalizedContent);
    const scripts = parseParsedScript(parsedYaml, fallbackName);
    if (scripts.length > 0) return scripts;
  } catch (err) {
    yamlError = err;
  }

  const looseScripts = parseLooseFlowScripts(normalizedContent, fallbackName);
  if (looseScripts.length > 0) return looseScripts;

  const quotedScripts = parseQuotedActionScripts(
    normalizedContent,
    fallbackName,
  );
  if (quotedScripts.length > 0) return quotedScripts;

  try {
    const jsonScripts = parseParsedScript(
      JSON.parse(normalizedContent),
      fallbackName,
    );
    if (jsonScripts.length > 0) return jsonScripts;
  } catch (_jsonError) {
    // Fall through to raw import.
  }

  if (yamlError) {
    console.debug('Failed to parse imported script as YAML:', yamlError);
  }

  return scriptFromRawContent(normalizedContent, fallbackName);
}
