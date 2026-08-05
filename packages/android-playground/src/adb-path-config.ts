import fs from 'node:fs';
import path from 'node:path';

export interface AdbPathFileConfig {
  adbPath: string;
  configPath: string;
}

function unquote(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1).trim();
  }
  return value;
}

export function readAdbPathFile(
  candidates: string[],
): AdbPathFileConfig | undefined {
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const configuredLine = fs
      .readFileSync(candidate, 'utf8')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith('#') && !line.startsWith(';'));
    if (!configuredLine) continue;

    const configuredPath = unquote(configuredLine);
    return {
      adbPath: path.isAbsolute(configuredPath)
        ? path.normalize(configuredPath)
        : path.resolve(path.dirname(candidate), configuredPath),
      configPath: candidate,
    };
  }
  return undefined;
}

export function normalizeConfiguredAdbPath(value: string): string {
  const configuredPath = unquote(value.trim());
  return path.isAbsolute(configuredPath)
    ? path.normalize(configuredPath)
    : path.resolve(configuredPath);
}
