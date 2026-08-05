import fs from 'node:fs';
import path from 'node:path';

export interface AgentDevicePlannerCase {
  id: string;
  name: string;
  prompt: string;
  createdAt: number;
  updatedAt: number;
}

interface StoredPlannerCase {
  version: 1;
  name: string;
  prompt: string;
  createdAt: number;
  updatedAt: number;
}

function requiredText(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${label} is required`);
  return normalized;
}

function fileStem(name: string): string {
  const stem = name
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return stem || `case-${Date.now()}`;
}

function assertCaseId(id: string): void {
  if (!/^[^/\\]+\.json$/i.test(id) || id === '.json') {
    throw new Error('Invalid Agent Run case id');
  }
}

export class AgentDevicePlannerStore {
  constructor(readonly root: string) {}

  list(): AgentDevicePlannerCase[] {
    fs.mkdirSync(this.root, { recursive: true });
    return fs
      .readdirSync(this.root, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => this.read(entry.name))
      .sort((left, right) => right.updatedAt - left.updatedAt);
  }

  read(id: string): AgentDevicePlannerCase {
    assertCaseId(id);
    const filePath = path.join(this.root, id);
    const value = JSON.parse(
      fs.readFileSync(filePath, 'utf8'),
    ) as Partial<StoredPlannerCase>;
    if (
      value.version !== 1 ||
      typeof value.name !== 'string' ||
      typeof value.prompt !== 'string' ||
      typeof value.createdAt !== 'number' ||
      typeof value.updatedAt !== 'number'
    ) {
      throw new Error(`Invalid Agent Run case: ${id}`);
    }
    return { id, ...value } as AgentDevicePlannerCase;
  }

  save(input: {
    id?: string;
    name: string;
    prompt: string;
  }): AgentDevicePlannerCase {
    fs.mkdirSync(this.root, { recursive: true });
    const name = requiredText(input.name.replace(/[\r\n]+/g, ' '), 'Case name');
    const prompt = requiredText(input.prompt, 'Test prompt');
    if (input.id) assertCaseId(input.id);

    const preferredId = `${fileStem(name)}.json`;
    let id = input.id || preferredId;
    if (!input.id && fs.existsSync(path.join(this.root, id))) {
      id = `${fileStem(name)}-${Date.now()}.json`;
    } else if (input.id && preferredId !== input.id) {
      id = preferredId;
      if (fs.existsSync(path.join(this.root, id))) {
        throw new Error(`A case named "${name}" already exists`);
      }
    }

    const now = Date.now();
    const previous = input.id ? this.read(input.id) : undefined;
    const stored: StoredPlannerCase = {
      version: 1,
      name,
      prompt,
      createdAt: previous?.createdAt || now,
      updatedAt: now,
    };
    const target = path.join(this.root, id);
    const temporary = `${target}.tmp-${process.pid}`;
    fs.writeFileSync(temporary, `${JSON.stringify(stored, null, 2)}\n`, 'utf8');
    fs.renameSync(temporary, target);
    if (input.id && input.id !== id) {
      fs.rmSync(path.join(this.root, input.id), { force: true });
    }
    return this.read(id);
  }

  delete(id: string): void {
    assertCaseId(id);
    const filePath = path.join(this.root, id);
    if (!fs.existsSync(filePath)) throw new Error('Case not found');
    fs.rmSync(filePath);
  }

  selected(caseIds: string[]): AgentDevicePlannerCase[] {
    const ids =
      caseIds.length > 0 ? caseIds : this.list().map((item) => item.id);
    return ids.map((id) => this.read(id));
  }
}
