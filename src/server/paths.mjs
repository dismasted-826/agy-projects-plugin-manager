import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_SELF_PLUGIN_ID = 'agy-projects-plugin-manager';

/**
 * Parse CLI arguments like --data-dir=...
 */
export function parseCliArgs(argv = process.argv.slice(2)) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      result.dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      result.dataDir = argv[++i];
    } else if (arg.startsWith('--pool-dir=')) {
      result.poolDir = arg.slice('--pool-dir='.length);
    } else if (arg.startsWith('--plugins-dir=')) {
      result.pluginsDir = arg.slice('--plugins-dir='.length);
    }
  }
  return result;
}

/**
 * Resolve cross-platform default Antigravity directories without hardcoding any username or OS path.
 */
export function resolveBasePaths(options = {}) {
  const env = options.env || process.env;
  const home = options.homeDir || os.homedir();
  const geminiDir = options.geminiDir || env.AGY_GEMINI_DIR || path.join(home, '.gemini');
  const configDir = path.join(geminiDir, 'config');
  const configFile = path.join(configDir, 'config.json');
  const globalPluginsDir =
    options.globalPluginsDir ||
    env.AGY_PLUGINS_DIR ||
    path.join(configDir, 'plugins');
  const agyProjectsDir =
    options.agyProjectsDir ||
    env.AGY_PROJECTS_DIR ||
    path.join(configDir, 'projects');
  const scratchDir =
    options.scratchDir ||
    env.AGY_SCRATCH_DIR ||
    path.join(geminiDir, 'antigravity', 'scratch');
  const builtInPoolDir = path.join(geminiDir, 'plugin-pool');
  const defaultPoolDir =
    options.defaultPoolDir ||
    env.AGY_PLUGIN_POOL_DIR ||
    builtInPoolDir;
  const dataDir =
    options.dataDir ||
    env.AGY_PM_DATA_DIR ||
    path.join(geminiDir, 'antigravity', 'plugin_data', DEFAULT_SELF_PLUGIN_ID);

  return {
    home,
    geminiDir,
    configDir,
    configFile,
    globalPluginsDir,
    agyProjectsDir,
    scratchDir,
    builtInPoolDir,
    defaultPoolDir,
    dataDir,
  };
}

/**
 * Expand ~ or ~/ to the user's home directory.
 */
export function expandHome(inputPath, homeDir = os.homedir()) {
  if (!inputPath || typeof inputPath !== 'string') return '';
  const trimmed = inputPath.trim();
  if (trimmed === '~') return homeDir;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

/**
 * Convert a file:// URI (including Windows encoded colons like file:///d%3A/Project/notion)
 * into a local filesystem path.
 */
export function fileUriToPath(uri, platform = process.platform) {
  if (!uri || typeof uri !== 'string') return null;
  if (!uri.startsWith('file://')) {
    return path.resolve(uri);
  }

  try {
    const normalizedUri = uri.replace(/^file:\/\/\/([a-zA-Z])%3[aA]/, 'file:///$1:');
    if (platform === 'win32') {
      try {
        return fileURLToPath(normalizedUri);
      } catch {
        // Fallback manual parse
      }
    }
    if (platform === 'win32' || /^file:\/\/\/[a-zA-Z]:/.test(normalizedUri)) {
      const stripped = decodeURIComponent(normalizedUri.replace(/^file:\/\/\//, ''));
      return stripped.replace(/\//g, platform === 'win32' ? '\\' : '/');
    }
    return fileURLToPath(normalizedUri);
  } catch {
    try {
      let raw = decodeURIComponent(uri.replace(/^file:\/\//, ''));
      if (/^\/[a-zA-Z]:/.test(raw)) {
        raw = raw.slice(1);
      }
      return platform === 'win32' ? raw.replace(/\//g, '\\') : raw;
    } catch {
      return null;
    }
  }
}

/**
 * Normalize a path into a canonical comparison key for deduplication across OSes.
 */
export function normalizePathKey(p, platform = process.platform) {
  if (!p) return '';
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSameOrInside(candidateKey, parentKey) {
  if (!candidateKey || !parentKey) return false;
  return candidateKey === parentKey || candidateKey.startsWith(`${parentKey}${path.sep}`);
}

/**
 * Validate that a custom plugin pool directory is not a dangerous system, home,
 * or Antigravity core directory (prevents accidental misuse or overlap).
 */
export function assertSafePoolDir(candidatePath, basePaths) {
  const resolved = path.resolve(expandHome(candidatePath, basePaths.home));
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) {
    throw new Error(`Unsafe pool directory (filesystem root): ${resolved}`);
  }

  const key = normalizePathKey(resolved);
  const forbidden = [
    basePaths.home,
    basePaths.geminiDir,
    basePaths.configDir,
    basePaths.globalPluginsDir,
    basePaths.agyProjectsDir,
    basePaths.dataDir,
  ].filter(Boolean);

  for (const dir of forbidden) {
    if (key === normalizePathKey(dir)) {
      throw new Error(`Unsafe pool directory (conflicts with system/Antigravity path): ${resolved}`);
    }
  }

  // Reject placing pool inside globalPluginsDir (Antigravity would scan pool!) or inside dataDir
  const globalKey = normalizePathKey(basePaths.globalPluginsDir);
  if (isSameOrInside(key, globalKey)) {
    throw new Error(`Pool directory cannot be inside global plugins directory: ${resolved}`);
  }
  const dataKey = normalizePathKey(basePaths.dataDir);
  if (isSameOrInside(key, dataKey)) {
    throw new Error(`Pool directory cannot be inside plugin data directory: ${resolved}`);
  }

  // Reject placing pool as a parent directory of globalPluginsDir or dataDir (overlap risk)
  if (isSameOrInside(globalKey, key) || isSameOrInside(dataKey, key)) {
    throw new Error(`Pool directory cannot contain Antigravity plugins or data directory: ${resolved}`);
  }

  return resolved;
}

/**
 * Detect this plugin's own directory name if installed under ~/.gemini/config/plugins/<dir>.
 */
export function detectSelfPluginId(pluginRoot, globalPluginsDir) {
  if (!pluginRoot || !globalPluginsDir) return DEFAULT_SELF_PLUGIN_ID;
  try {
    const rel = path.relative(globalPluginsDir, pluginRoot);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const firstSegment = rel.split(path.sep)[0];
      if (firstSegment) return firstSegment;
    }
  } catch {
    // ignore
  }
  return DEFAULT_SELF_PLUGIN_ID;
}
