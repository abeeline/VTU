import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeConfiguredAdbPath, readAdbPathFile } from './adb-path-config';

const temporaryDirs: string[] = [];

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'midscene-adb-path-'));
  temporaryDirs.push(dir);
  return dir;
}

describe('readAdbPathFile', () => {
  it('reads the first non-comment path and resolves it from the config file', () => {
    const dir = tempDir();
    const configPath = path.join(dir, 'adb-path.txt');
    fs.writeFileSync(configPath, '# approved adb\n"tools/adb.exe"\n', 'utf8');

    expect(readAdbPathFile([configPath])).toEqual({
      adbPath: path.join(dir, 'tools', 'adb.exe'),
      configPath,
    });
  });

  it('ignores an empty template and checks the next candidate', () => {
    const dir = tempDir();
    const emptyPath = path.join(dir, 'empty.txt');
    const configuredPath = path.join(dir, 'configured.txt');
    fs.writeFileSync(emptyPath, '# no override\n', 'utf8');
    fs.writeFileSync(configuredPath, './adb.exe\n', 'utf8');

    expect(readAdbPathFile([emptyPath, configuredPath])?.configPath).toBe(
      configuredPath,
    );
  });
});

describe('normalizeConfiguredAdbPath', () => {
  it('accepts a quoted environment value', () => {
    const configured = normalizeConfiguredAdbPath('"./approved/adb"');
    expect(configured).toBe(path.resolve('approved/adb'));
  });
});
