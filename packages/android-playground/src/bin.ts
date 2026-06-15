import fs from 'node:fs';
import path from 'node:path';
import { launchPreparedPlaygroundPlatform } from '@midscene/playground';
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

function configurePortableAdb() {
  const binName = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const execDir = path.dirname(process.execPath);
  const adbDir = resolveFirstExistingDir(
    [
      // midscene-playground.exe layout: dist-windows/platform-tools
      path.join(execDir, 'platform-tools'),
      // start.bat layout: dist-windows/runtime/node.exe
      path.join(execDir, '../platform-tools'),
      // package runtime layout: dist-windows/app/dist/bundle.cjs
      path.resolve(__dirname, '../../platform-tools'),
      path.resolve(__dirname, '../../../platform-tools'),
      // Monorepo development fallback.
      path.resolve(__dirname, '../../../../dist-windows/platform-tools'),
    ],
    binName,
  );

  if (!adbDir) {
    return;
  }

  console.log(`[Portable] Found local ADB suite at: ${adbDir}`);
  process.env.ANDROID_HOME = adbDir;
  process.env.ANDROID_SDK_ROOT = adbDir;
  process.env.PATH =
    adbDir + (process.platform === 'win32' ? ';' : ':') + process.env.PATH;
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

configurePortableAdb();

// Prevent background promise rejections or exceptions from crashing the server
process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [Warning] Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (error) => {
  console.error('⚠️ [Warning] Uncaught Exception:', error);
});

const staticDir = resolveStaticDir();

const main = async () => {
  const { default: open } = await import('open');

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
    console.log('✨ Midscene Android Playground is ready!');
    console.log(`🎮 Playground: http://localhost:${playgroundServer.port}`);
    console.log(`🔑 Generated Server ID: ${playgroundServer.id}`);
    console.log('');

    open(`http://localhost:${playgroundServer.port}`);
  } catch (error) {
    console.error('Failed to start servers:', error);
    process.exit(1);
  }
};

main();
