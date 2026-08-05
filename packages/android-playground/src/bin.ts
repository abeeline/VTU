import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { launchPreparedPlaygroundPlatform } from '@midscene/playground';
import { normalizeConfiguredAdbPath, readAdbPathFile } from './adb-path-config';
import { androidPlaygroundPlatform } from './platform';
import ScrcpyServer from './scrcpy-server';

function uniquePaths(paths: string[]): string[] {
  return Array.from(new Set(paths.map((item) => path.resolve(item))));
}

function hasFile(dir: string, fileName: string): boolean {
  return fs.existsSync(path.join(dir, fileName));
}

function resolveFirstExistingDir(
  dirs: string[],
  requiredFileName: string,
): string | null {
  return (
    uniquePaths(dirs).find((dir) => hasFile(dir, requiredFileName)) || null
  );
}

function normalizeComparablePath(item: string): string {
  const normalized = path.resolve(item);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function findExecutableOnPath(
  binName: string,
  ignoredDirs: string[] = [],
): string | null {
  const ignored = new Set(ignoredDirs.map(normalizeComparablePath));
  const pathValue = process.env.PATH || '';
  const pathDirs = pathValue.split(path.delimiter).filter(Boolean);

  for (const dir of pathDirs) {
    if (ignored.has(normalizeComparablePath(dir))) {
      continue;
    }

    const binPath = path.join(dir, binName);
    if (fs.existsSync(binPath)) {
      return binPath;
    }
  }

  return null;
}

function configureAdbEnv(
  adbPath: string,
  source: 'config-file' | 'environment' | 'system' | 'portable',
) {
  const adbDir = path.dirname(adbPath);
  const sdkRoot =
    path.basename(adbDir).toLowerCase() === 'platform-tools'
      ? path.dirname(adbDir)
      : adbDir;

  const sourceLabels = {
    'config-file': 'configured in adb-path.txt',
    environment: 'configured by MIDSCENE_ADB_PATH',
    system: 'found in the system PATH',
    portable: 'installed with the portable package',
  };
  console.log(`[ADB] Using ADB ${sourceLabels[source]}: ${adbPath}`);

  process.env.MIDSCENE_ADB_PATH = adbPath;
  process.env.ANDROID_HOME = process.env.ANDROID_HOME || sdkRoot;
  process.env.ANDROID_SDK_ROOT = process.env.ANDROID_SDK_ROOT || sdkRoot;
  process.env.PATH =
    adbDir + (process.platform === 'win32' ? ';' : ':') + process.env.PATH;
}

function downloadPortableAdb(installDir: string) {
  if (process.platform !== 'win32') {
    throw new Error(
      'ADB was not found in PATH and automatic platform-tools installation is only implemented for the Windows portable launcher.',
    );
  }

  const installRoot = path.dirname(installDir);
  const cacheDir = path.join(installRoot, '.cache');
  const zipPath = path.join(cacheDir, 'platform-tools-latest-windows.zip');
  const downloadUrl =
    'https://dl.google.com/android/repository/platform-tools-latest-windows.zip';
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12',
    `New-Item -ItemType Directory -Force -Path ${JSON.stringify(cacheDir)} | Out-Null`,
    `Invoke-WebRequest -Uri ${JSON.stringify(downloadUrl)} -OutFile ${JSON.stringify(zipPath)}`,
    `if (Test-Path ${JSON.stringify(installDir)}) { Remove-Item -Recurse -Force ${JSON.stringify(installDir)} }`,
    `Expand-Archive -Force ${JSON.stringify(zipPath)} -DestinationPath ${JSON.stringify(installRoot)}`,
  ].join('; ');

  console.log('[ADB] System ADB was not found in PATH.');
  console.log(`[ADB] Installing Android platform-tools to: ${installDir}`);
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      stdio: 'inherit',
    },
  );
}

function configureAdb() {
  const binName = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const execDir = path.dirname(process.execPath);
  const pathFileConfig = readAdbPathFile(
    uniquePaths([
      path.join(execDir, 'adb-path.txt'),
      path.join(execDir, '../adb-path.txt'),
      path.resolve(__dirname, '../../adb-path.txt'),
      path.resolve(__dirname, '../../../adb-path.txt'),
      path.resolve(process.cwd(), 'adb-path.txt'),
    ]),
  );
  const environmentAdbPath = process.env.MIDSCENE_ADB_PATH?.trim();
  const explicitlyConfiguredAdb = pathFileConfig
    ? {
        adbPath: pathFileConfig.adbPath,
        source: 'config-file' as const,
        detail: pathFileConfig.configPath,
      }
    : environmentAdbPath
      ? {
          adbPath: normalizeConfiguredAdbPath(environmentAdbPath),
          source: 'environment' as const,
          detail: 'MIDSCENE_ADB_PATH',
        }
      : undefined;

  if (explicitlyConfiguredAdb) {
    if (!fs.existsSync(explicitlyConfiguredAdb.adbPath)) {
      throw new Error(
        `Configured ADB executable does not exist: ${explicitlyConfiguredAdb.adbPath} (source: ${explicitlyConfiguredAdb.detail})`,
      );
    }
    configureAdbEnv(
      explicitlyConfiguredAdb.adbPath,
      explicitlyConfiguredAdb.source,
    );
    return;
  }

  const portableAdbDirs = [
    // midscene-playground.exe layout: dist-windows/platform-tools
    path.join(execDir, 'platform-tools'),
    // start.bat layout: dist-windows/runtime/node.exe
    path.join(execDir, '../platform-tools'),
    // package runtime layout: dist-windows/app/dist/bundle.cjs
    path.resolve(__dirname, '../../platform-tools'),
    path.resolve(__dirname, '../../../platform-tools'),
    // Monorepo development fallback.
    path.resolve(__dirname, '../../../../dist-windows/platform-tools'),
  ];

  const portableAdbDir = resolveFirstExistingDir(portableAdbDirs, binName);
  const systemAdbPath = findExecutableOnPath(
    binName,
    portableAdbDir ? [portableAdbDir] : portableAdbDirs,
  );

  if (systemAdbPath) {
    configureAdbEnv(systemAdbPath, 'system');
    return;
  }

  const installDir =
    portableAdbDir ||
    uniquePaths(portableAdbDirs).find((dir) =>
      fs.existsSync(path.dirname(dir)),
    ) ||
    path.join(execDir, '../platform-tools');

  if (!portableAdbDir) {
    downloadPortableAdb(installDir);
  }

  const adbPath = path.join(installDir, binName);
  if (!fs.existsSync(adbPath)) {
    throw new Error(`ADB installation failed. Expected executable: ${adbPath}`);
  }

  configureAdbEnv(adbPath, 'portable');
}

function resolveStaticDir(): string {
  const execDir = path.dirname(process.execPath);
  const staticDir = resolveFirstExistingDir(
    [
      // midscene-playground.exe layout: dist-windows/static
      path.join(execDir, 'static'),
      // start.bat layout: dist-windows/runtime/node.exe
      path.join(execDir, '../static'),
      // package runtime layout: dist-windows/app/static
      path.resolve(__dirname, '../../static'),
      // Monorepo package layout.
      path.resolve(__dirname, '../static'),
    ],
    'index.html',
  );

  if (!staticDir) {
    throw new Error(
      'Cannot find Android playground static assets. Expected a static/index.html folder next to the launcher, runtime folder, or app package.',
    );
  }

  return staticDir;
}

configureAdb();

// Prevent background promise rejections or exceptions from crashing the server
process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [Warning] Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (error) => {
  console.error('⚠️ [Warning] Uncaught Exception:', error);
});

const staticDir = resolveStaticDir();

const main = async () => {
  try {
    const scrcpyServer = new ScrcpyServer();
    const prepared = await androidPlaygroundPlatform.prepare({
      staticDir,
      scrcpyServer,
    });

    console.log('🚀 Starting servers...');

    const playgroundResult = await launchPreparedPlaygroundPlatform(prepared);

    const playgroundServer = playgroundResult.server;

    console.log('');
    console.log('✨ Android Agent Console is ready!');
    console.log(`🎮 Console: http://localhost:${playgroundServer.port}`);
    console.log(`🔑 Generated Server ID: ${playgroundServer.id}`);
    console.log('');

    const consoleUrl = `http://localhost:${playgroundServer.port}`;
    try {
      const { default: open } = await import('open');
      await open(consoleUrl);
    } catch (error) {
      console.error(
        '[Browser] Could not open the default browser automatically.',
      );
      console.error(`[Browser] Open this address manually: ${consoleUrl}`);
      console.error('[Browser] Details:', error);
    }
  } catch (error) {
    console.error('Failed to start servers:', error);
    process.exit(1);
  }
};

main();
