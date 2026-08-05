import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const distDir = path.join(rootDir, 'dist-windows');
const appDir = path.join(distDir, 'app');
const runtimeNode = path.join(distDir, 'runtime', 'node.exe');
const windowsNodeVersion = 'v22.23.2';
const windowsNodeSha256 =
  '0d0f5e39f9f3d9587bc19f73eab3c2c9c4903fd02d6dbf9c853dd81b3d95fad4';
// The mirror is faster from the current build network. Integrity is pinned to
// the checksum published in nodejs.org/dist/v22.23.2/SHASUMS256.txt.
const windowsNodeUrl = `https://cdn.npmmirror.com/binaries/node/${windowsNodeVersion}/win-x64/node.exe`;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    env: process.env,
    stdio: 'inherit',
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed with code ${result.status}`,
    );
  }
}

function copy(source, destination) {
  fs.cpSync(source, destination, { recursive: true, force: true });
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

async function ensureWindowsNodeRuntime() {
  const versionFile = path.join(path.dirname(runtimeNode), 'node.version');
  const current = fs.existsSync(runtimeNode)
    ? sha256(fs.readFileSync(runtimeNode))
    : null;
  if (current === windowsNodeSha256) {
    fs.writeFileSync(versionFile, `${windowsNodeVersion}\n`, 'utf8');
    console.log(`Windows Node.js runtime is current: ${windowsNodeVersion}`);
    return;
  }

  console.log(`Downloading Windows Node.js runtime ${windowsNodeVersion}...`);
  fs.mkdirSync(path.dirname(runtimeNode), { recursive: true });
  const downloadPath = `${runtimeNode}.download`;
  run('curl', [
    '-fL',
    '--retry',
    '3',
    '--output',
    downloadPath,
    windowsNodeUrl,
  ]);
  const executable = fs.readFileSync(downloadPath);
  const downloadedSha256 = sha256(executable);
  if (downloadedSha256 !== windowsNodeSha256) {
    fs.rmSync(downloadPath, { force: true });
    throw new Error(
      `Windows Node.js checksum mismatch: expected ${windowsNodeSha256}, received ${downloadedSha256}`,
    );
  }

  fs.renameSync(downloadPath, runtimeNode);
  fs.writeFileSync(versionFile, `${windowsNodeVersion}\n`, 'utf8');
}

await ensureWindowsNodeRuntime();
run('pnpm', ['run', 'build']);

fs.rmSync(path.join(distDir, 'node_modules'), { recursive: true, force: true });
fs.rmSync(path.join(appDir, 'dist'), { recursive: true, force: true });
fs.rmSync(path.join(appDir, 'node_modules'), { recursive: true, force: true });
fs.rmSync(path.join(appDir, 'bin'), { recursive: true, force: true });
fs.rmSync(path.join(distDir, 'static'), { recursive: true, force: true });
for (const fileName of ['.DS_Store', 'midscene-playground.exe']) {
  fs.rmSync(path.join(distDir, fileName), { force: true });
}

fs.mkdirSync(path.join(appDir, 'dist'), { recursive: true });
fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true });

await build({
  entryPoints: [
    path.join(rootDir, 'packages/android-playground/dist/lib/bin.js'),
  ],
  outfile: path.join(appDir, 'dist', 'bundle.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['agent-device', 'open', 'sharp', '@silvia-odwyer/photon-node'],
  logLevel: 'info',
});

copy(
  path.join(rootDir, 'packages/android-playground/static'),
  path.join(distDir, 'static'),
);
copy(
  path.join(rootDir, 'packages/android-playground/bin/scrcpy-server'),
  path.join(appDir, 'bin', 'scrcpy-server'),
);
copy(
  path.join(rootDir, 'packages/android-playground/bin/scrcpy-server.version'),
  path.join(appDir, 'bin', 'scrcpy-server.version'),
);

const runtimePackage = {
  name: 'midscene-android-playground-runtime',
  private: true,
  version: '1.8.7',
  description: 'Portable runtime payload for VTU Android Agent Console.',
  main: './dist/bundle.cjs',
  dependencies: {
    '@silvia-odwyer/photon-node': '0.3.3',
    'agent-device': '0.20.5',
    open: '10.1.0',
    sharp: '0.34.5',
  },
  pnpm: {
    supportedArchitectures: {
      os: ['win32'],
      cpu: ['x64'],
    },
  },
};
fs.writeFileSync(
  path.join(appDir, 'package.json'),
  `${JSON.stringify(runtimePackage, null, 2)
    .replace('"os": [\n        "win32"\n      ]', '"os": ["win32"]')
    .replace('"cpu": [\n        "x64"\n      ]', '"cpu": ["x64"]')}\n`,
  'utf8',
);

run(
  'pnpm',
  [
    'install',
    '--ignore-workspace',
    '--prod',
    '--force',
    '--lockfile=false',
    '--node-linker=hoisted',
  ],
  { cwd: appDir },
);

const sharpPlatformDir = path.join(appDir, 'node_modules', '@img');
for (const packageName of fs.readdirSync(sharpPlatformDir)) {
  if (!['colour', 'sharp-win32-x64'].includes(packageName)) {
    fs.rmSync(path.join(sharpPlatformDir, packageName), {
      recursive: true,
      force: true,
    });
  }
}
for (const binDir of [
  path.join(appDir, 'node_modules', '.bin'),
  path.join(appDir, 'node_modules', 'sharp', 'node_modules', '.bin'),
]) {
  fs.rmSync(binDir, { recursive: true, force: true });
}

const startBat = fs
  .readFileSync(path.join(rootDir, 'scripts/windows/start.bat'), 'utf8')
  .replace(/\r?\n/g, '\r\n');
fs.writeFileSync(path.join(distDir, 'start.bat'), startBat, 'utf8');
copy(
  path.join(rootDir, 'scripts/windows/adb-path.txt'),
  path.join(distDir, 'adb-path.txt'),
);

for (const directory of [distDir, appDir]) {
  for (const fileName of fs.readdirSync(directory)) {
    if (fileName === '.DS_Store') {
      fs.rmSync(path.join(directory, fileName), { force: true });
    }
  }
}

console.log(`Windows package updated: ${distDir}`);

const zipPath = path.join(rootDir, 'dist-windows.zip');
fs.rmSync(zipPath, { force: true });
run('zip', ['-qry', zipPath, 'dist-windows', '-x', '*/.DS_Store']);
console.log(`Windows package archive updated: ${zipPath}`);
