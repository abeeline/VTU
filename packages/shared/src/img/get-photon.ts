import { getDebug } from '../logger';
import { ifInBrowser, ifInNode, ifInWorker } from '../utils';

const debug = getDebug('img');
const warn = getDebug('img', { console: true });

let photonModule: any = null;
let isInitialized = false;
let usingCanvasFallback = false;

const photonNodePackage = '@silvia-odwyer/photon-node';

function normalizePhotonModule(module: any) {
  return module?.PhotonImage ? module : (module?.default ?? module);
}

async function loadPortablePhotonNode() {
  const [moduleBuiltin, fs, path] = await Promise.all([
    import('node:module'),
    import('node:fs'),
    import('node:path'),
  ]);
  const createRequire =
    (moduleBuiltin as any).createRequire ??
    (moduleBuiltin.default as any).createRequire;

  const requireFromCwd = createRequire(
    path.join(process.cwd(), '__midscene_photon_loader__.js'),
  );

  const execDir =
    typeof process.execPath === 'string'
      ? path.dirname(process.execPath)
      : process.cwd();
  const searchRoots = [
    process.env.MIDSCENE_PHOTON_NODE_ROOT,
    process.cwd(),
    path.join(process.cwd(), 'app'),
    execDir,
    path.join(execDir, 'app'),
    path.dirname(process.cwd()),
  ].filter(Boolean) as string[];

  const tried: string[] = [];
  for (const root of new Set(searchRoots)) {
    const moduleEntry = path.join(
      root,
      'node_modules',
      '@silvia-odwyer',
      'photon-node',
      'photon_rs.js',
    );
    const wasmFile = path.join(
      root,
      'node_modules',
      '@silvia-odwyer',
      'photon-node',
      'photon_rs_bg.wasm',
    );
    tried.push(moduleEntry);

    if (!fs.existsSync(moduleEntry) || !fs.existsSync(wasmFile)) {
      continue;
    }

    return normalizePhotonModule(requireFromCwd(moduleEntry));
  }

  try {
    return normalizePhotonModule(requireFromCwd(photonNodePackage));
  } catch (error) {
    throw new Error(
      `Portable photon-node load failed. Tried: ${tried.join(', ')}. Last error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export default async function getPhoton(): Promise<{
  PhotonImage: typeof import('@silvia-odwyer/photon-node').PhotonImage;
  SamplingFilter: typeof import('@silvia-odwyer/photon-node').SamplingFilter;
  resize: typeof import('@silvia-odwyer/photon-node').resize;
  crop: typeof import('@silvia-odwyer/photon-node').crop;
  open_image: typeof import('@silvia-odwyer/photon-node').open_image;
  base64_to_image: typeof import('@silvia-odwyer/photon-node').base64_to_image;
  padding_uniform: typeof import('@silvia-odwyer/photon-node').padding_uniform;
  padding_left: typeof import('@silvia-odwyer/photon-node').padding_left;
  padding_right: typeof import('@silvia-odwyer/photon-node').padding_right;
  padding_top: typeof import('@silvia-odwyer/photon-node').padding_top;
  padding_bottom: typeof import('@silvia-odwyer/photon-node').padding_bottom;
  watermark: typeof import('@silvia-odwyer/photon-node').watermark;
  Rgba: typeof import('@silvia-odwyer/photon-node').Rgba;
}> {
  if (photonModule && isInitialized) {
    return photonModule;
  }

  const env = ifInBrowser
    ? 'browser'
    : ifInWorker
      ? 'worker'
      : ifInNode
        ? 'node'
        : 'unknown';
  debug(`Loading photon module in ${env} environment`);

  // Try to load Photon first
  try {
    if (ifInBrowser || ifInWorker) {
      // Regular browser environment: use @silvia-odwyer/photon
      const photon = await import('@silvia-odwyer/photon');
      if (typeof photon.default === 'function') {
        // for browser environment, ensure WASM module is correctly initialized
        await photon.default();
      }
      debug('Photon loaded: @silvia-odwyer/photon (browser/worker)');
      photonModule = photon;
    } else if (ifInNode) {
      // Node.js environment: use @silvia-odwyer/photon-node
      if ((process as any).pkg) {
        debug('Detected pkg runtime, loading photon-node from portable files');
        photonModule = await loadPortablePhotonNode();
      } else {
        try {
          const photonNode = await import(photonNodePackage);
          photonModule = normalizePhotonModule(photonNode);
        } catch (error) {
          debug(
            `Default photon-node import failed, trying portable loader: ${error instanceof Error ? error.message : String(error)}`,
          );
          photonModule = await loadPortablePhotonNode();
        }
      }
      debug('Photon loaded: @silvia-odwyer/photon-node (node)');
    }

    // verify that the critical functions exist (only for Photon, not Canvas fallback)
    if (!photonModule?.PhotonImage) {
      throw new Error('PhotonImage is not available');
    }
    // new_from_byteslice may be sync (Photon) or async (Canvas), both are acceptable
    if (
      !photonModule.PhotonImage.new_from_byteslice &&
      !photonModule.PhotonImage.new_from_base64
    ) {
      throw new Error(
        'PhotonImage.new_from_byteslice or new_from_base64 is not available',
      );
    }

    isInitialized = true;
    return photonModule;
  } catch (error) {
    debug(
      `Photon load failed: ${error instanceof Error ? error.message : String(error)}`,
    );

    // In browser environment, fall back to Canvas API
    if (ifInBrowser) {
      warn(
        `[midscene:img] Photon WASM failed to load, falling back to Canvas API. Error: ${error instanceof Error ? error.message : String(error)}`,
      );

      try {
        const { createCanvasFallbackModule } = await import(
          './canvas-fallback'
        );
        photonModule = createCanvasFallbackModule();
        usingCanvasFallback = true;
        isInitialized = true;
        return photonModule;
      } catch (fallbackError) {
        debug(
          `Canvas fallback also failed: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`,
        );
      }
    }

    throw new Error(
      `Failed to load photon module: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Check if we're using the Canvas fallback instead of Photon
 */
export function isUsingCanvasFallback(): boolean {
  return usingCanvasFallback;
}
