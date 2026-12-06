import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertSafePoolDir, expandHome, normalizePathKey } from './paths.mjs';
import { discoverAllProjects } from './project-discovery.mjs';
import { createTranslator } from '../shared/i18n.mjs';
import {
  GIT_EXCLUDE_MARKER,
  GIT_EXCLUDE_RULE,
  cleanupEmptyAgentsDirs,
  removeGitLocalExclude,
  resolveGitExcludeFile,
} from './cleanup.mjs';

export const POOL_MARKER_FILE = '.agy-pm-pool.json';
export const POOL_RESTORE_NOTE_FILE = 'README_RESTORE.txt';

const POOL_RESTORE_NOTE_CONTENT = `AGY Projects Plugin Manager — Local Plugin Pool
===============================================

[English]
This folder stores plugins parked (globally disabled) by AGY Projects Plugin Manager.
None of your plugins or credentials were lost.

To restore all plugins manually if you already uninstalled the manager:
  Move the plugin folders from here back into: ~/.gemini/config/plugins/

Or run the one-line clean uninstall script from:
  https://github.com/dismasted-826/agy-projects-plugin-manager#clean-uninstall

[简体中文]
此目录用于暂存被 AGY Projects Plugin Manager 关闭全局的插件副本。
你的插件文件与配置并未丢失。

如果你已经直接在 Antigravity 原生界面卸载了本管理器，随时可以手动还原：
  直接把此目录里的插件文件夹移回 ~/.gemini/config/plugins/ 即可。

或运行项目主页提供的一行无残留卸载脚本：
  https://github.com/dismasted-826/agy-projects-plugin-manager/blob/main/README.zh-CN.md
`;

export function writePoolRestoreNote(poolDir) {
  if (!poolDir) return;
  try {
    fs.mkdirSync(poolDir, { recursive: true });
    const notePath = path.join(poolDir, POOL_RESTORE_NOTE_FILE);
    if (!fs.existsSync(notePath)) {
      fs.writeFileSync(notePath, POOL_RESTORE_NOTE_CONTENT, 'utf8');
    }
  } catch {
    // non-fatal
  }
}

const MANIFEST_CANDIDATES = [
  'plugin.json',
  path.join('.antigravity-plugin', 'plugin.json'),
  path.join('.gemini-plugin', 'plugin.json'),
];

/**
 * Strip single-line // comments, block /* *\/ comments (outside strings), and trailing commas.
 */
export function parseJsonc(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  const cleaned = out.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(cleaned);
}

/**
 * Validate that a plugin directory name is a safe single path segment.
 */
export function assertSafePluginDir(pluginDir) {
  if (
    !pluginDir ||
    typeof pluginDir !== 'string' ||
    pluginDir === '.' ||
    pluginDir === '..' ||
    pluginDir.includes('/') ||
    pluginDir.includes('\\') ||
    pluginDir.includes('\0')
  ) {
    throw new Error(`Invalid plugin directory name: "${pluginDir}"`);
  }
}

/**
 * Locate plugin manifest inside a plugin directory, if it is a valid Antigravity plugin.
 */
export function findPluginManifest(pluginPath) {
  for (const rel of MANIFEST_CANDIDATES) {
    const full = path.join(pluginPath, rel);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

const HEAVY_VENDOR_DIRS = new Set([
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.git',
  '.cache',
  '.next',
  '.nuxt',
  'target',
]);

const DEFAULT_CHUNK_BYTES = 64 * 1024;
const PROCESS_LOCK_STALE_MS = 15_000;
const PROCESS_LOCK_TIMEOUT_MS = 4_000;

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * True if targetPath itself is a symlink or Windows directory junction (via lstat).
 */
export function isSymlinkPath(targetPath) {
  if (!targetPath) return false;
  try {
    return fs.lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * True if fullPath is a real directory OR a symlink/junction pointing to an existing directory.
 * Safely returns false for dangling symlinks and non-directory targets.
 */
export function isDirectoryEntry(fullPath, dirent = null) {
  if (dirent && dirent.isDirectory()) return true;
  if (!dirent || dirent.isSymbolicLink()) {
    try {
      return fs.statSync(fullPath).isDirectory();
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Read symlink metadata (raw link target + resolved real target) without throwing.
 */
export function readSymlinkInfo(linkPath) {
  try {
    if (!fs.lstatSync(linkPath).isSymbolicLink()) return null;
    const rawTarget = fs.readlinkSync(linkPath);
    let resolvedTarget = path.resolve(path.dirname(linkPath), rawTarget);
    try {
      resolvedTarget = fs.realpathSync(linkPath);
    } catch {
      // keep resolved path for dangling symlinks
    }
    return { target: rawTarget, resolvedTarget };
  } catch {
    return null;
  }
}

/**
 * Remove a symlink or Windows directory junction WITHOUT ever touching its target.
 */
export function unlinkSymlinkSafe(linkPath) {
  try {
    fs.unlinkSync(linkPath);
    return;
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    // Windows directory junctions may require rmdirSync on some environments
    if (
      process.platform === 'win32' &&
      (err?.code === 'EPERM' || err?.code === 'EISDIR' || err?.code === 'EACCES')
    ) {
      fs.rmdirSync(linkPath);
      return;
    }
    throw err;
  }
}

/**
 * Attempt to recreate a directory symlink (using 'junction' on Windows so elevated
 * privileges are not required). Returns true on success, false on failure.
 */
export function tryRestoreDirSymlink(targetPath, linkPath) {
  if (!targetPath || !linkPath) return false;
  try {
    const resolvedTarget = path.isAbsolute(targetPath)
      ? targetPath
      : path.resolve(path.dirname(linkPath), targetPath);
    if (!fs.existsSync(resolvedTarget) || !fs.statSync(resolvedTarget).isDirectory()) {
      return false;
    }
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    if (isSymlinkPath(linkPath)) {
      unlinkSymlinkSafe(linkPath);
    } else if (fs.existsSync(linkPath)) {
      return false;
    }
    if (process.platform === 'win32') {
      fs.symlinkSync(resolvedTarget, linkPath, 'junction');
    } else {
      fs.symlinkSync(targetPath, linkPath, 'dir');
    }
    return true;
  } catch {
    return false;
  }
}

function hashFileChunked(hash, fullPath, size, chunkBuf) {
  let fd = null;
  try {
    fd = fs.openSync(fullPath, 'r');
    let offset = 0;
    while (offset < size) {
      const toRead = Math.min(chunkBuf.length, size - offset);
      const bytesRead = fs.readSync(fd, chunkBuf, 0, toRead, offset);
      if (bytesRead <= 0) break;
      hash.update(chunkBuf.subarray(0, bytesRead));
      offset += bytesRead;
    }
  } catch {
    // ignore unreadable transient file
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Compute an exact, deterministic, bounded-memory SHA-256 fingerprint of a plugin
 * directory so no local edit at any depth or byte offset can ever be skipped before removal:
 * - Streams every file in fixed 64 KB chunks (constant memory even for giant binaries).
 * - Walks every directory recursively (including nested vendor subtrees) in code-unit order.
 * - Hashes symlinks by their readlink target without recursing (prevents symlink loops).
 */
export function computeDirFingerprint(rootDir, { chunkBytes = DEFAULT_CHUNK_BYTES } = {}) {
  if (!rootDir || !fs.existsSync(rootDir)) return '';
  let effectiveRoot = rootDir;
  if (isSymlinkPath(rootDir)) {
    try {
      effectiveRoot = fs.realpathSync(rootDir);
    } catch {
      return '';
    }
  }

  const hash = crypto.createHash('sha256');
  hash.update('v3\0');
  const chunkBuf = Buffer.allocUnsafe(Math.max(4096, chunkBytes));

  const walk = (current, relBase) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compareCodeUnits(a.name, b.name));
    for (const entry of entries) {
      if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
      const full = path.join(current, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;

      if (entry.isSymbolicLink()) {
        let linkTarget = '';
        try {
          linkTarget = fs.readlinkSync(full);
        } catch {
          // ignore
        }
        hash.update(`SYM\0${rel}\0${linkTarget}\0`);
      } else if (entry.isDirectory()) {
        hash.update(`DIR\0${rel}\0`);
        walk(full, rel);
      } else if (entry.isFile()) {
        let size = 0;
        try {
          size = fs.lstatSync(full).size;
        } catch {
          continue;
        }
        hash.update(`FILE\0${rel}\0${size}\0`);
        hashFileChunked(hash, full, size, chunkBuf);
        hash.update('\0');
      }
    }
  };

  walk(effectiveRoot, '');
  return hash.digest('hex');
}

/**
 * Read pool ownership marker (.agy-pm-pool.json) inside poolDir.
 */
export function readPoolMarker(poolDir) {
  if (!poolDir) return null;
  const markerPath = path.join(poolDir, POOL_MARKER_FILE);
  try {
    if (!fs.existsSync(markerPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    if (parsed && parsed.managedBy === 'agy-projects-plugin-manager') {
      return {
        managedBy: parsed.managedBy,
        version: parsed.version || 1,
        managedPlugins: Array.isArray(parsed.managedPlugins) ? parsed.managedPlugins : [],
      };
    }
  } catch {
    // ignore malformed marker
  }
  return null;
}

/**
 * Write or update pool ownership marker (.agy-pm-pool.json) atomically.
 */
export function writePoolMarker(poolDir, managedPluginDirs, { removeDirs = [] } = {}) {
  fs.mkdirSync(poolDir, { recursive: true });
  const markerPath = path.join(poolDir, POOL_MARKER_FILE);
  const existing = readPoolMarker(poolDir);
  const merged = new Set([...(existing?.managedPlugins || []), ...managedPluginDirs]);
  for (const r of removeDirs) {
    merged.delete(r);
  }
  const payload = {
    managedBy: 'agy-projects-plugin-manager',
    version: 1,
    managedPlugins: Array.from(merged).sort(),
  };
  const tmp = `${markerPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmp, markerPath);
  writePoolRestoreNote(poolDir);
}

/**
 * Compare two semver-like version strings (returns >0 if a > b, <0 if a < b, 0 if equal).
 */
export function compareSemver(a, b) {
  const parse = (v) => {
    const cleaned = String(v || '').trim().replace(/^v/i, '');
    const [core, ...preParts] = cleaned.split('-');
    const nums = core.split('.').map((n) => parseInt(n, 10) || 0);
    return { nums, pre: preParts.join('-') };
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.nums.length, pb.nums.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (pa.nums[i] || 0) - (pb.nums[i] || 0);
    if (diff !== 0) return diff;
  }
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  if (pa.pre && pb.pre && pa.pre !== pb.pre) {
    return pa.pre.localeCompare(pb.pre, undefined, { numeric: true });
  }
  return 0;
}

/**
 * Single version-selection policy shared by sync, migration, and uninstall restore:
 * - Never downgrade a higher semver target with a lower semver source.
 * - Upgrade when source has a strictly higher semver.
 * - For identical (or missing) semver, prefer source only if strictly newer by mtime.
 */
export function isSourceNewerThanTarget(srcMeta, dstMeta, { mtimeGraceMs = 0 } = {}) {
  if (!srcMeta) return false;
  if (!dstMeta) return true;
  if (srcMeta.version && dstMeta.version) {
    const verCmp = compareSemver(srcMeta.version, dstMeta.version);
    if (verCmp > 0) return true;
    if (verCmp < 0) return false;
  }
  return (srcMeta.latestMtimeMs || 0) > (dstMeta.latestMtimeMs || 0) + mtimeGraceMs;
}

/**
 * Check whether poolDir is the manager's dedicated default plugin pool.
 */
export function isDefaultPoolDir(poolDir, defaultPoolDir) {
  if (!poolDir || !defaultPoolDir) return false;
  return normalizePathKey(path.resolve(poolDir)) === normalizePathKey(path.resolve(defaultPoolDir));
}

/**
 * Single ownership policy shared by sync, global disable, delete, migration, and uninstall:
 * - In the dedicated default pool (~/.gemini/plugin-pool), all plugin folders are manager-owned.
 * - In any custom pool directory, ONLY folders explicitly listed in .agy-pm-pool.json
 *   (managedPlugins) are manager-owned. Unlisted folders (even before a marker exists)
 *   belong to the user and are never overwritten, claimed, migrated, or deleted.
 */
export function isManagedPoolEntry(
  poolDir,
  pluginDir,
  defaultPoolDir,
  marker = readPoolMarker(poolDir)
) {
  if (isDefaultPoolDir(poolDir, defaultPoolDir)) return true;
  if (!marker || !Array.isArray(marker.managedPlugins)) return false;
  return marker.managedPlugins.includes(pluginDir);
}

/**
 * Return the set of manager-owned plugin directory names inside poolDir.
 */
export function getManagedPoolDirs(
  poolDir,
  pluginDirNames,
  defaultPoolDir,
  marker = readPoolMarker(poolDir)
) {
  const owned = new Set();
  for (const dir of pluginDirNames) {
    if (isManagedPoolEntry(poolDir, dir, defaultPoolDir, marker)) {
      owned.add(dir);
    }
  }
  return owned;
}

/**
 * Strictly READ-ONLY reader for Antigravity's native plugin enabled overrides
 * in ~/.gemini/config/config.json ("plugins": { "<dir>": { "enabled": false } }).
 * NEVER writes to config.json and NEVER reads any credentials or other fields.
 */
export function readHostPluginEnabledMap(configFilePath) {
  const map = new Map();
  if (!configFilePath || !fs.existsSync(configFilePath)) return map;
  try {
    const raw = fs.readFileSync(configFilePath, 'utf8');
    const parsed = JSON.parse(raw);
    const plugins = parsed?.plugins;
    if (plugins && typeof plugins === 'object') {
      for (const [dir, cfg] of Object.entries(plugins)) {
        if (cfg && typeof cfg.enabled === 'boolean') {
          map.set(dir, cfg.enabled);
        }
      }
    }
  } catch {
    // ignore parse or permission errors gracefully
  }
  return map;
}

/**
 * Inspect a plugin directory and extract metadata + capability badges + shallow latest mtime.
 */
export function readPluginMeta(pluginPath, dirName) {
  const manifestPath = findPluginManifest(pluginPath);
  if (!manifestPath) return null;

  let manifest = {};
  try {
    manifest = parseJsonc(fs.readFileSync(manifestPath, 'utf8')) || {};
  } catch {
    manifest = {};
  }

  const hasDirItems = (sub) => {
    const p = path.join(pluginPath, sub);
    try {
      return fs.existsSync(p) && fs.readdirSync(p).length > 0;
    } catch {
      return false;
    }
  };

  let latestMtimeMs = 0;
  const statSafe = (p) => {
    try {
      const st = fs.statSync(p);
      if (st.mtimeMs > latestMtimeMs) latestMtimeMs = st.mtimeMs;
    } catch {
      // ignore
    }
  };
  statSafe(pluginPath);
  statSafe(manifestPath);
  const walkMtime = (dir, depth = 0) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          const lst = fs.lstatSync(full);
          if (lst.mtimeMs > latestMtimeMs) latestMtimeMs = lst.mtimeMs;
        } catch {
          // ignore
        }
        continue;
      }
      statSafe(full);
      if (entry.isDirectory() && !HEAVY_VENDOR_DIRS.has(entry.name)) {
        walkMtime(full, depth + 1);
      }
    }
  };
  walkMtime(pluginPath);

  const name = typeof manifest.name === 'string' && manifest.name.trim()
    ? manifest.name.trim()
    : dirName;
  const displayName = typeof manifest.displayName === 'string' && manifest.displayName.trim()
    ? manifest.displayName.trim()
    : name;
  const description = typeof manifest.description === 'string'
    ? manifest.description.trim()
    : '';
  const version = typeof manifest.version === 'string'
    ? manifest.version.trim()
    : '';
  const manifestDisabled = manifest.disabled === true;

  return {
    dir: dirName,
    name,
    displayName,
    description,
    version,
    manifestDisabled,
    latestMtimeMs,
    capabilities: {
      mcp: fs.existsSync(path.join(pluginPath, 'mcp_config.json')),
      skills: hasDirItems('skills'),
      rules: hasDirItems('rules'),
      hooks: fs.existsSync(path.join(pluginPath, 'hooks.json')),
      agents: hasDirItems('agents'),
      sidecars: hasDirItems('sidecars') || fs.existsSync(path.join(pluginPath, 'sidecars.json')),
    },
  };
}

function isLockError(err) {
  return Boolean(err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES'));
}

function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

function evacuateDirContents(dirPath) {
  const remainingFiles = [];
  const lockedDirs = [];

  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          unlinkSymlinkSafe(full);
        } catch (err) {
          if (err?.code !== 'ENOENT') {
            remainingFiles.push(full);
          }
        }
      } else if (entry.isDirectory()) {
        walk(full);
        try {
          fs.rmdirSync(full);
        } catch (err) {
          if (isLockError(err) || err?.code === 'ENOTEMPTY') {
            lockedDirs.push(full);
          }
        }
      } else {
        try {
          try {
            fs.chmodSync(full, 0o666);
          } catch {
            // ignore
          }
          fs.unlinkSync(full);
        } catch (err) {
          if (err?.code !== 'ENOENT') {
            remainingFiles.push(full);
          }
        }
      }
    }
  };

  walk(dirPath);
  return { remainingFiles, lockedDirs };
}

/**
 * Safely deactivate and remove a plugin directory (Windows directory-watcher lock safe).
 * Symlinks and Windows junctions are unlinked directly without ever touching their targets.
 */
export function removePluginDirSafe(targetDir, t = createTranslator('en')) {
  let lstat = null;
  try {
    lstat = fs.lstatSync(targetDir);
  } catch (err) {
    if (err?.code === 'ENOENT') return { fullyRemoved: true, skeletonLeft: false };
    throw err;
  }

  if (lstat.isSymbolicLink()) {
    unlinkSymlinkSafe(targetDir);
    return { fullyRemoved: true, skeletonLeft: false };
  }

  try {
    fs.rmSync(targetDir, {
      recursive: true,
      force: true,
      maxRetries: 2,
      retryDelay: 80,
    });
    return { fullyRemoved: true, skeletonLeft: false };
  } catch (err) {
    if (!isLockError(err)) throw err;
  }

  const { remainingFiles } = evacuateDirContents(targetDir);

  if (remainingFiles.length > 0) {
    const stillHasManifest = Boolean(findPluginManifest(targetDir));
    if (stillHasManifest) {
      const lockedNames = remainingFiles.slice(0, 3).map((f) => path.basename(f)).join(', ');
      throw new Error(t('errFileLocked', { dir: path.basename(targetDir), files: lockedNames }));
    }
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.rmSync(targetDir, { recursive: true, force: true });
      return { fullyRemoved: true, skeletonLeft: false };
    } catch {
      sleepSync(120);
    }
  }

  return { fullyRemoved: false, skeletonLeft: true };
}

/**
 * Copy a plugin directory safely:
 * - Always copies into a sibling staging directory FIRST so an error or disk-full
 *   never deletes or corrupts an existing destination copy.
 * - When destDir already exists, swaps atomically via a backup directory and rolls back
 *   if the swap fails.
 * - Falls back to Windows directory-watcher lock recovery only when OS locks block rename.
 */
export function copyPluginDirSafe(srcDir, destDir) {
  const parent = path.dirname(destDir);
  const baseName = path.basename(destDir);
  fs.mkdirSync(parent, { recursive: true });

  const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stageDir = path.join(parent, `.${baseName}.staging-${nonce}`);
  const backupDir = path.join(parent, `.${baseName}.backup-${nonce}`);

  const cleanupDirQuiet = (dir) => {
    try {
      if (isSymlinkPath(dir)) {
        unlinkSymlinkSafe(dir);
      } else if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 60 });
      }
    } catch {
      // ignore
    }
  };

  // Resolve top-level symlink/junction so the destination receives a real,
  // self-contained directory copy while nested symlinks (e.g. node_modules/.bin) stay links.
  const resolvedSrc = isSymlinkPath(srcDir) ? fs.realpathSync(srcDir) : srcDir;
  if (!isSymlinkPath(destDir) && normalizePathKey(resolvedSrc) === normalizePathKey(path.resolve(destDir))) {
    return;
  }

  // Step 1: Stage full copy first before touching destDir
  // verbatimSymlinks: true keeps internal relative symlinks (e.g. node_modules/.bin/*)
  // pointing inside the copied directory instead of back to the original global directory.
  try {
    fs.cpSync(resolvedSrc, stageDir, {
      recursive: true,
      force: true,
      dereference: false,
      verbatimSymlinks: true,
      preserveTimestamps: true,
    });
  } catch (err) {
    cleanupDirQuiet(stageDir);
    throw err;
  }

  let destExists = false;
  try {
    fs.lstatSync(destDir);
    destExists = true;
  } catch {
    destExists = false;
  }

  // Step 2: Destination does not exist -> atomic rename into place
  if (!destExists) {
    try {
      fs.renameSync(stageDir, destDir);
      return;
    } catch (err) {
      cleanupDirQuiet(stageDir);
      if (!isLockError(err)) throw err;
    }
  } else {
    // Step 3: Destination exists -> atomic swap with backup & rollback
    let movedToBackup = false;
    try {
      fs.renameSync(destDir, backupDir);
      movedToBackup = true;
      fs.renameSync(stageDir, destDir);
      cleanupDirQuiet(backupDir);
      return;
    } catch (err) {
      if (movedToBackup) {
        try {
          let destStillMissing = false;
          try {
            fs.lstatSync(destDir);
          } catch {
            destStillMissing = true;
          }
          if (destStillMissing) {
            fs.renameSync(backupDir, destDir);
          }
        } catch {
          // best-effort rollback
        }
        cleanupDirQuiet(stageDir);
        throw err;
      }
      if (!isLockError(err)) {
        cleanupDirQuiet(stageDir);
        throw err;
      }
    }
  }

  // Step 4: Windows directory-watcher lock fallback (stageDir is already complete).
  // NEVER pre-delete destDir files before writing from stageDir: overwrite in place
  // (writing plugin.json last) and prune stale extra entries ONLY after copy succeeds.
  const pruneExtraEntries = (targetRoot, refRoot) => {
    let entries;
    try {
      entries = fs.readdirSync(targetRoot, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const targetPath = path.join(targetRoot, entry.name);
      const refPath = path.join(refRoot, entry.name);
      let refExists = false;
      try {
        fs.lstatSync(refPath);
        refExists = true;
      } catch {
        refExists = false;
      }
      if (!refExists) {
        try {
          if (entry.isSymbolicLink()) {
            unlinkSymlinkSafe(targetPath);
          } else {
            fs.rmSync(targetPath, { recursive: true, force: true, maxRetries: 2, retryDelay: 60 });
          }
        } catch {
          // ignore locked empty dir skeleton
        }
      } else if (entry.isDirectory() && !entry.isSymbolicLink()) {
        pruneExtraEntries(targetPath, refPath);
      }
    }
  };

  try {
    const copySource = fs.existsSync(stageDir) ? stageDir : resolvedSrc;
    // Never write through a symlink at destDir into an external source repo
    if (isSymlinkPath(destDir)) {
      unlinkSymlinkSafe(destDir);
    }
    fs.mkdirSync(destDir, { recursive: true });
    const entries = fs.readdirSync(copySource, { withFileTypes: true });
    let manifestEntry = null;
    for (const entry of entries) {
      if (entry.name === 'plugin.json') {
        manifestEntry = entry;
        continue;
      }
      const srcEntry = path.join(copySource, entry.name);
      const dstEntry = path.join(destDir, entry.name);
      let dstStat = null;
      try {
        dstStat = fs.lstatSync(dstEntry);
      } catch {
        dstStat = null;
      }
      if (dstStat) {
        if (dstStat.isSymbolicLink()) {
          unlinkSymlinkSafe(dstEntry);
        } else if (entry.isDirectory() !== dstStat.isDirectory()) {
          fs.rmSync(dstEntry, { recursive: true, force: true });
        }
      }
      fs.cpSync(srcEntry, dstEntry, {
        recursive: true,
        force: true,
        dereference: false,
        verbatimSymlinks: true,
        preserveTimestamps: true,
      });
    }
    if (manifestEntry) {
      fs.cpSync(path.join(copySource, 'plugin.json'), path.join(destDir, 'plugin.json'), {
        force: true,
        preserveTimestamps: true,
      });
    }
    pruneExtraEntries(destDir, copySource);
  } finally {
    cleanupDirQuiet(stageDir);
  }
}

/**
 * Clean up any leftover empty plugin skeleton directories once Windows releases handles.
 */
export function sweepEmptySkeletons(parentDir, excludeDirName) {
  if (!parentDir || !fs.existsSync(parentDir)) return;
  let entries;
  try {
    entries = fs.readdirSync(parentDir, { withFileTypes: true });
  } catch {
    return;
  }

  const hasAnyFile = (dir) => {
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (hasAnyFile(full)) return true;
        } else {
          return true;
        }
      }
      return false;
    } catch {
      return true;
    }
  };

  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || entry.name === excludeDirName) continue;
    const full = path.join(parentDir, entry.name);
    if (!findPluginManifest(full) && !hasAnyFile(full)) {
      try {
        fs.rmSync(full, { recursive: true, force: true });
      } catch {
        // Still watched by OS; will be swept later
      }
    }
  }
}

/**
 * Add .agents/plugins/ to the repo's local info/exclude file (supports both normal .git
 * directories AND Git worktrees / submodules where .git is a file).
 */
export function ensureGitLocalExclude(projectPath) {
  const excludeFile = resolveGitExcludeFile(projectPath);
  if (!excludeFile) return false;
  try {
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    let content = '';
    if (fs.existsSync(excludeFile)) {
      content = fs.readFileSync(excludeFile, 'utf8');
    }
    const lines = content.split(/\r?\n/).map((l) => l.trim());
    if (lines.includes(GIT_EXCLUDE_RULE) || lines.includes('.agents/plugins')) {
      return false;
    }
    const prefix = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
    const addition = `${prefix}\n${GIT_EXCLUDE_MARKER}\n${GIT_EXCLUDE_RULE}\n`;
    fs.appendFileSync(excludeFile, addition, 'utf8');
    return true;
  } catch {
    return false;
  }
}

export class PluginManagerStore {
  constructor({ basePaths, stateStore, selfPluginId }) {
    this.basePaths = basePaths;
    this.stateStore = stateStore;
    this.selfPluginId = selfPluginId;
    this.revision = 1;
    this.lastSyncAt = new Date().toISOString();
    this._selfWriteDepth = 0;
    this._selfWriteCooldownUntil = 0;
    this._lockDepth = 0;
  }

  get poolDir() {
    return this.stateStore.getPoolDir();
  }

  get builtInPoolDir() {
    return this.basePaths.builtInPoolDir || this.basePaths.defaultPoolDir;
  }

  get globalPluginsDir() {
    return this.basePaths.globalPluginsDir;
  }

  isSelfWriting() {
    return this._selfWriteDepth > 0 || Date.now() < this._selfWriteCooldownUntil;
  }

  withSelfWrite(fn) {
    this._selfWriteDepth++;
    try {
      return fn();
    } finally {
      this._selfWriteDepth--;
      this._selfWriteCooldownUntil = Date.now() + 450;
    }
  }

  /**
   * Cross-process lock + fresh state.json reload so concurrent manager instances
   * never interleave writes or act on stale knownGlobalPlugins / parkedPlugins state.
   */
  withProcessLock(fn) {
    if (this._lockDepth > 0) {
      this._lockDepth++;
      try {
        return fn();
      } finally {
        this._lockDepth--;
      }
    }

    const dataDir = this.basePaths.dataDir;
    const lockPath = dataDir ? path.join(dataDir, '.agy-pm.lock') : null;
    let acquired = false;

    if (lockPath) {
      try {
        fs.mkdirSync(dataDir, { recursive: true });
      } catch {
        // ignore
      }
      const deadline = Date.now() + PROCESS_LOCK_TIMEOUT_MS;
      while (Date.now() <= deadline) {
        try {
          const fd = fs.openSync(lockPath, 'wx');
          try {
            fs.writeSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }));
          } finally {
            fs.closeSync(fd);
          }
          acquired = true;
          break;
        } catch (err) {
          if (err?.code !== 'EEXIST') break;
          try {
            const st = fs.statSync(lockPath);
            if (Date.now() - st.mtimeMs > PROCESS_LOCK_STALE_MS) {
              fs.unlinkSync(lockPath);
              continue;
            }
          } catch {
            continue;
          }
          sleepSync(25);
        }
      }
    }

    this._lockDepth++;
    try {
      this.stateStore.load();
      return fn();
    } finally {
      this._lockDepth--;
      if (acquired && lockPath) {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // ignore if dataDir was removed during clean uninstall
        }
      }
    }
  }

  bumpRevision() {
    this.revision++;
    this.lastSyncAt = new Date().toISOString();
    return this.revision;
  }

  _t() {
    return createTranslator(this.stateStore.getResolvedLanguage());
  }

  listPluginDirs(parentDir, { excludeSelf = false } = {}) {
    const map = new Map();
    if (!parentDir || !fs.existsSync(parentDir)) return map;
    let entries;
    try {
      entries = fs.readdirSync(parentDir, { withFileTypes: true });
    } catch {
      return map;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (excludeSelf && entry.name === this.selfPluginId) continue;
      const fullPath = path.join(parentDir, entry.name);
      if (!isDirectoryEntry(fullPath, entry)) continue;
      const symlinkInfo = entry.isSymbolicLink() ? readSymlinkInfo(fullPath) : null;
      const meta = readPluginMeta(fullPath, entry.name);
      if (meta) {
        map.set(entry.name, {
          ...meta,
          fullPath,
          isSymlink: Boolean(symlinkInfo),
          symlinkTarget: symlinkInfo?.target || null,
          symlinkResolvedTarget: symlinkInfo?.resolvedTarget || null,
        });
      }
    }
    return map;
  }

  /**
   * Determine whether Antigravity's native host settings disable a plugin directory.
   */
  isHostDisabled(pluginDir, manifestDisabled = false, hostEnabledMap = null) {
    const map = hostEnabledMap || readHostPluginEnabledMap(this.basePaths.configFile);
    if (map.has(pluginDir)) {
      return map.get(pluginDir) === false;
    }
    return Boolean(manifestDisabled);
  }

  /**
   * Back up a project's plugin copy if it differs from both the pool copy and the
   * digest recorded when our manager deployed it (prevents losing local configs or
   * project-specific plugin versions).
   */
  _backupProjectCopyIfDivergent(projectPath, pluginDir) {
    const projTarget = path.join(projectPath, '.agents', 'plugins', pluginDir);
    if (!fs.existsSync(projTarget)) return null;

    const currentHash = computeDirFingerprint(projTarget);
    const deployedHash = this.stateStore.getDeployedHash(projectPath, pluginDir);
    if (deployedHash && currentHash === deployedHash) return null;

    const poolSource = path.join(this.poolDir, pluginDir);
    if (fs.existsSync(poolSource)) {
      const poolHash = computeDirFingerprint(poolSource);
      if (currentHash === poolHash) return null;
    }

    // Divergent local copy detected -> preserve full backup under ${PLUGIN_DATA}/backups/
    const safeProjName = path.basename(projectPath).replace(/[^a-zA-Z0-9._-]/g, '_');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = path.join(
      this.basePaths.dataDir,
      'backups',
      `${safeProjName}__${pluginDir}__${stamp}`
    );
    copyPluginDirSafe(projTarget, backupDir);
    return backupDir;
  }

  /**
   * Copy all discovered global and project plugins into the unified plugin pool
   * and maintain .agy-pm-pool.json ownership marker.
   */
  syncToPool() {
    let changed = false;

    this.withProcessLock(() => {
      const poolDir = this.poolDir;
      const touchedManagedDirs = [];

      this.withSelfWrite(() => {
        fs.mkdirSync(poolDir, { recursive: true });
        sweepEmptySkeletons(this.globalPluginsDir, this.selfPluginId);

        const poolMap = this.listPluginDirs(poolDir, { excludeSelf: true });
        const globalMap = this.listPluginDirs(this.globalPluginsDir, { excludeSelf: true });
        const projects = discoverAllProjects({
          agyProjectsDir: this.basePaths.agyProjectsDir,
          stateStore: this.stateStore,
        });

        // Record initial pre-manager baseline once on very first sync
        if (!this.stateStore.state.initialBaseline) {
          const projectPluginsByPath = {};
          for (const proj of projects) {
            if (!proj.exists) continue;
            const pMap = this.listPluginDirs(path.join(proj.path, '.agents', 'plugins'), {
              excludeSelf: true,
            });
            if (pMap.size > 0) {
              projectPluginsByPath[proj.path] = Array.from(pMap.keys());
            }
          }
          this.stateStore.recordInitialBaselineIfMissing({
            globalPlugins: Array.from(globalMap.keys()),
            projectPluginsByPath,
          });
        }

        const baselineGlobalSet = new Set(this.stateStore.state.initialBaseline?.globalPlugins || []);
        const marker = readPoolMarker(poolDir);

        const removedManagedDirs = [];
        for (const [dir, gMeta] of globalMap.entries()) {
          this.stateStore.markKnownGlobal(dir, true);
          this.stateStore.markParked(dir, false);
          if (gMeta.isSymlink && gMeta.symlinkTarget) {
            this.stateStore.setSymlinkOrigin(dir, gMeta.symlinkTarget, gMeta.symlinkResolvedTarget);
          } else {
            this.stateStore.clearSymlinkOrigin(dir);
          }
          const pMeta = poolMap.get(dir);
          const poolTarget = path.join(poolDir, dir);
          if (!pMeta) {
            // Never overwrite an unlisted pre-existing folder inside a custom pool
            if (
              fs.existsSync(poolTarget) &&
              !isManagedPoolEntry(poolDir, dir, this.builtInPoolDir, marker)
            ) {
              continue;
            }
            copyPluginDirSafe(gMeta.fullPath, poolTarget);
            poolMap.set(dir, gMeta);
            touchedManagedDirs.push(dir);
            changed = true;
          } else {
            // Never overwrite an unmanaged user plugin folder inside a custom pool
            if (!isManagedPoolEntry(poolDir, dir, this.builtInPoolDir, marker)) {
              continue;
            }
            if (isSourceNewerThanTarget(gMeta, pMeta, { mtimeGraceMs: 2000 })) {
              copyPluginDirSafe(gMeta.fullPath, poolTarget);
              touchedManagedDirs.push(dir);
              changed = true;
            }
          }
        }

        const usedInProjects = new Set();
        for (const proj of projects) {
          if (!proj.exists) continue;
          const projPluginsDir = path.join(proj.path, '.agents', 'plugins');
          sweepEmptySkeletons(projPluginsDir, this.selfPluginId);
          const projMap = this.listPluginDirs(projPluginsDir, { excludeSelf: true });
          for (const [dir, projMeta] of projMap.entries()) {
            usedInProjects.add(dir);
            // Track provenance for project-private plugins added AFTER initialBaseline so
            // Clean Uninstall keeps them in their origin project instead of promoting to global.
            const wasExternallyAddedToProject =
              !globalMap.has(dir) &&
              !baselineGlobalSet.has(dir) &&
              !this.stateStore.isParked(dir) &&
              !this.stateStore.isKnownGlobal(dir) &&
              !this.stateStore.getDeployedHash(proj.path, dir);
            if (wasExternallyAddedToProject) {
              this.stateStore.addProjectOrigin(dir, proj.path);
            }

            if (!poolMap.has(dir)) {
              const poolTarget = path.join(poolDir, dir);
              if (
                fs.existsSync(poolTarget) &&
                !isManagedPoolEntry(poolDir, dir, this.builtInPoolDir, marker)
              ) {
                continue;
              }
              copyPluginDirSafe(projMeta.fullPath, poolTarget);
              poolMap.set(dir, projMeta);
              touchedManagedDirs.push(dir);
              changed = true;
            }
          }
        }

        // Auto-detect native uninstall with disconnect/unmount & multi-instance safety:
        // - State was freshly reloaded under the cross-process lock above.
        // - Never prune plugins explicitly marked as parked by any manager instance.
        // - Only auto-prune when globalPluginsDir exists and is readable, and do NOT prune
        //   if all known plugins vanished simultaneously (directory outage protection).
        let globalDirReadable = false;
        try {
          if (this.globalPluginsDir && fs.existsSync(this.globalPluginsDir)) {
            fs.readdirSync(this.globalPluginsDir);
            globalDirReadable = true;
          }
        } catch {
          globalDirReadable = false;
        }

        const knownList = [...(this.stateStore.state.knownGlobalPlugins || [])];
        const looksLikeDirectoryOutage =
          !globalDirReadable || (knownList.length >= 2 && globalMap.size === 0);

        if (!looksLikeDirectoryOutage) {
          for (const knownDir of knownList) {
            if (globalMap.has(knownDir)) continue;
            if (this.stateStore.isParked(knownDir)) {
              this.stateStore.markKnownGlobal(knownDir, false);
              continue;
            }
            this.stateStore.markKnownGlobal(knownDir, false);
            if (!usedInProjects.has(knownDir) && poolMap.has(knownDir)) {
              if (isManagedPoolEntry(poolDir, knownDir, this.builtInPoolDir, marker)) {
                const stalePoolPath = path.join(poolDir, knownDir);
                try {
                  removePluginDirSafe(stalePoolPath);
                  poolMap.delete(knownDir);
                  this.stateStore.clearSymlinkOrigin(knownDir);
                  this.stateStore.clearProjectOrigin(knownDir);
                  removedManagedDirs.push(knownDir);
                  changed = true;
                } catch {
                  // ignore transient lock
                }
              }
            }
          }
        }

        if (touchedManagedDirs.length > 0 || removedManagedDirs.length > 0 || !marker) {
          // Strictly record ONLY directories copied/created by this manager, never claiming
          // pre-existing user plugin source folders that happened to live in a custom poolDir.
          writePoolMarker(poolDir, touchedManagedDirs, { removeDirs: removedManagedDirs });
        }
      });
    });

    if (changed) {
      this.bumpRevision();
    }
    return { changed };
  }

  /**
   * True only when the plugin exists in ~/.gemini/config/plugins/<dir> AND is not
   * disabled in Antigravity's native config.json / manifest.
   */
  isGlobalEnabled(pluginDir) {
    assertSafePluginDir(pluginDir);
    const target = path.join(this.globalPluginsDir, pluginDir);
    const meta = fs.existsSync(target) ? readPluginMeta(target, pluginDir) : null;
    if (!meta) return false;
    return !this.isHostDisabled(pluginDir, meta.manifestDisabled);
  }

  /**
   * Toggle a plugin's global enabled state.
   * - Respects Antigravity native host disabled state (warns if disabled in native settings).
   * - Before clearing project copies on global enable, backs up any divergent/modified
   *   project copy into ${PLUGIN_DATA}/backups/ so local edits/versions are never lost.
   */
  setGlobalEnabled(pluginDir, enabled) {
    assertSafePluginDir(pluginDir);
    const backupsCreated = [];
    let t = this._t();

    this.withProcessLock(() => {
      t = this._t();
      if (pluginDir === this.selfPluginId) {
        throw new Error(t('errCannotDisableSelf'));
      }

      const poolSource = path.join(this.poolDir, pluginDir);
      const globalTarget = path.join(this.globalPluginsDir, pluginDir);
      const poolMeta = fs.existsSync(poolSource) ? readPluginMeta(poolSource, pluginDir) : null;

      if (enabled && this.isHostDisabled(pluginDir, Boolean(poolMeta?.manifestDisabled))) {
        throw new Error(t('errHostDisabled', { dir: pluginDir }));
      }

      this.withSelfWrite(() => {
        if (enabled) {
          if (!fs.existsSync(poolSource) || !findPluginManifest(poolSource)) {
            throw new Error(t('errPoolMissing', { dir: pluginDir }));
          }
          if (!findPluginManifest(globalTarget)) {
            const symOrigin = this.stateStore.getSymlinkOrigin(pluginDir);
            let restoredSymlink = false;
            if (symOrigin?.resolvedTarget && findPluginManifest(symOrigin.resolvedTarget)) {
              const targetMeta = readPluginMeta(symOrigin.resolvedTarget, pluginDir);
              const poolStrictlyNewerSemver = Boolean(
                poolMeta?.version &&
                  targetMeta?.version &&
                  compareSemver(poolMeta.version, targetMeta.version) > 0
              );
              if (!poolStrictlyNewerSemver) {
                restoredSymlink = tryRestoreDirSymlink(symOrigin.target, globalTarget);
              }
            }
            if (!restoredSymlink) {
              copyPluginDirSafe(poolSource, globalTarget);
              this.stateStore.clearSymlinkOrigin(pluginDir);
            }
          }
          this.stateStore.markKnownGlobal(pluginDir, true);
          this.stateStore.markParked(pluginDir, false);
          const projects = discoverAllProjects({
            agyProjectsDir: this.basePaths.agyProjectsDir,
            stateStore: this.stateStore,
          });
          for (const proj of projects) {
            if (!proj.exists) continue;
            const projPluginDir = path.join(proj.path, '.agents', 'plugins', pluginDir);
            if (fs.existsSync(projPluginDir)) {
              const backup = this._backupProjectCopyIfDivergent(proj.path, pluginDir);
              if (backup) backupsCreated.push(backup);
              removePluginDirSafe(projPluginDir, t);
              this.stateStore.clearDeployedHash(proj.path, pluginDir);
              this._cleanupProjectIfEmpty(proj.path);
            }
          }
        } else {
          const globalSymlink = readSymlinkInfo(globalTarget);
          if (globalSymlink?.target) {
            this.stateStore.setSymlinkOrigin(
              pluginDir,
              globalSymlink.target,
              globalSymlink.resolvedTarget
            );
          }
          if (findPluginManifest(globalTarget)) {
            fs.mkdirSync(this.poolDir, { recursive: true });
            const marker = readPoolMarker(this.poolDir);
            if (
              fs.existsSync(poolSource) &&
              !isManagedPoolEntry(this.poolDir, pluginDir, this.builtInPoolDir, marker)
            ) {
              throw new Error(
                `Custom pool already contains an unmanaged folder named "${pluginDir}"; refusing to overwrite.`
              );
            }
            const gMeta = readPluginMeta(globalTarget, pluginDir);
            const pMeta = fs.existsSync(poolSource) ? readPluginMeta(poolSource, pluginDir) : null;
            const poolStrictlyNewerSemver = Boolean(
              pMeta?.version &&
                gMeta?.version &&
                compareSemver(pMeta.version, gMeta.version) > 0
            );
            // Always preserve deep file modifications when global is not a lower semver than pool
            const shouldCopyToPool =
              !pMeta ||
              isSourceNewerThanTarget(gMeta, pMeta) ||
              (!poolStrictlyNewerSemver &&
                computeDirFingerprint(globalTarget) !== computeDirFingerprint(poolSource));
            if (shouldCopyToPool) {
              copyPluginDirSafe(globalTarget, poolSource);
            }
            writePoolMarker(this.poolDir, [pluginDir]);
          }
          // Mark as intentionally parked BEFORE removing globalTarget so concurrent
          // manager instances never mistake this parking for a native uninstall
          this.stateStore.markKnownGlobal(pluginDir, false);
          this.stateStore.markParked(pluginDir, true);
          if (fs.existsSync(globalTarget) || isSymlinkPath(globalTarget)) {
            removePluginDirSafe(globalTarget, t);
          }
        }
      });
    });

    this.bumpRevision();
    const snapshot = this.getSnapshot();
    if (backupsCreated.length > 0) {
      snapshot.lastNotice = t('noticeBackedUp', { count: backupsCreated.length });
      snapshot.backupsCreated = backupsCreated;
    }
    return snapshot;
  }

  /**
   * Toggle a plugin for a specific project via <project>/.agents/plugins/<pluginDir>.
   * - Disallowed when globally enabled or disabled in Antigravity native settings.
   * - Backs up any locally modified / divergent copy before removing.
   */
  setProjectPluginEnabled(projectPath, pluginDir, enabled) {
    assertSafePluginDir(pluginDir);
    const backupsCreated = [];
    let t = this._t();
    let shortCircuitSnapshot = null;

    this.withProcessLock(() => {
      t = this._t();
      if (pluginDir === this.selfPluginId) {
        throw new Error(t('errSelfGlobalOnly'));
      }
      const poolSource = path.join(this.poolDir, pluginDir);
      const poolMeta = fs.existsSync(poolSource) ? readPluginMeta(poolSource, pluginDir) : null;
      if (this.isHostDisabled(pluginDir, Boolean(poolMeta?.manifestDisabled))) {
        throw new Error(t('errHostDisabled', { dir: pluginDir }));
      }
      if (this.isGlobalEnabled(pluginDir)) {
        throw new Error(t('errLockedGlobal'));
      }

      const resolvedProject = path.resolve(expandHome(projectPath, this.basePaths.home));
      if (!fs.existsSync(resolvedProject) || !fs.statSync(resolvedProject).isDirectory()) {
        throw new Error(t('errProjectMissing', { path: resolvedProject }));
      }

      const projPluginsRoot = path.join(resolvedProject, '.agents', 'plugins');
      const projTarget = path.join(projPluginsRoot, pluginDir);

      // Idempotent guard: if already enabled in this project, do NOT overwrite local edits
      if (enabled && findPluginManifest(projTarget)) {
        shortCircuitSnapshot = this.getSnapshot();
        return;
      }

      this.withSelfWrite(() => {
        if (enabled) {
          if (!fs.existsSync(poolSource) || !findPluginManifest(poolSource)) {
            throw new Error(t('errPoolMissing', { dir: pluginDir }));
          }
          fs.mkdirSync(projPluginsRoot, { recursive: true });
          copyPluginDirSafe(poolSource, projTarget);
          const hash = computeDirFingerprint(projTarget);
          this.stateStore.setDeployedHash(resolvedProject, pluginDir, hash);
          if (this.stateStore.state.autoGitExclude) {
            ensureGitLocalExclude(resolvedProject);
          }
        } else {
          if (fs.existsSync(projTarget)) {
            const backup = this._backupProjectCopyIfDivergent(resolvedProject, pluginDir);
            if (backup) backupsCreated.push(backup);
            removePluginDirSafe(projTarget, t);
            this.stateStore.clearDeployedHash(resolvedProject, pluginDir);
            this._cleanupProjectIfEmpty(resolvedProject);
          }
        }
      });
    });

    if (shortCircuitSnapshot) return shortCircuitSnapshot;

    this.bumpRevision();
    const snapshot = this.getSnapshot();
    if (backupsCreated.length > 0) {
      snapshot.lastNotice = t('noticeBackedUp', { count: backupsCreated.length });
      snapshot.backupsCreated = backupsCreated;
    }
    return snapshot;
  }

  /**
   * Permanently remove a plugin from the plugin pool, global directory, and all projects.
   * Any locally modified project copy is backed up to plugin_data/backups/ before deletion.
   */
  deletePluginFromPool(pluginDir) {
    assertSafePluginDir(pluginDir);
    const backupsCreated = [];
    let t = this._t();

    this.withProcessLock(() => {
      t = this._t();
      if (pluginDir === this.selfPluginId) {
        throw new Error(t('errCannotDisableSelf'));
      }

      const poolTarget = path.join(this.poolDir, pluginDir);
      const globalTarget = path.join(this.globalPluginsDir, pluginDir);

      // Shared ownership rule: never delete an unmanaged folder inside a custom pool
      const marker = readPoolMarker(this.poolDir);
      if (
        fs.existsSync(poolTarget) &&
        !isManagedPoolEntry(this.poolDir, pluginDir, this.builtInPoolDir, marker)
      ) {
        throw new Error(
          `Custom pool contains an unmanaged folder named "${pluginDir}"; refusing to delete.`
        );
      }

      this.withSelfWrite(() => {
        this.stateStore.markKnownGlobal(pluginDir, false);
        this.stateStore.markParked(pluginDir, false);
        this.stateStore.clearSymlinkOrigin(pluginDir);
        this.stateStore.clearProjectOrigin(pluginDir);

        // 1. Remove from global if present (for symlinks, removes ONLY the link, never the target)
        if (fs.existsSync(globalTarget) || isSymlinkPath(globalTarget)) {
          removePluginDirSafe(globalTarget, t);
        }

        // 2. Remove from all discovered projects INCLUDING hidden ones (backing up divergent copies first)
        const projects = discoverAllProjects({
          agyProjectsDir: this.basePaths.agyProjectsDir,
          stateStore: this.stateStore,
          includeHidden: true,
        });
        for (const proj of projects) {
          if (!proj.exists) continue;
          const projPluginDir = path.join(proj.path, '.agents', 'plugins', pluginDir);
          if (fs.existsSync(projPluginDir)) {
            const backup = this._backupProjectCopyIfDivergent(proj.path, pluginDir);
            if (backup) backupsCreated.push(backup);
            removePluginDirSafe(projPluginDir, t);
            this.stateStore.clearDeployedHash(proj.path, pluginDir);
            this._cleanupProjectIfEmpty(proj.path);
          }
        }

        // 3. Remove from plugin pool and update pool marker
        if (fs.existsSync(poolTarget)) {
          removePluginDirSafe(poolTarget, t);
        }
        if (fs.existsSync(this.poolDir)) {
          writePoolMarker(this.poolDir, [], { removeDirs: [pluginDir] });
        }
      });
    });

    this.bumpRevision();
    const snapshot = this.getSnapshot();
    if (backupsCreated.length > 0) {
      snapshot.lastNotice = t('noticeBackedUp', { count: backupsCreated.length });
      snapshot.backupsCreated = backupsCreated;
    }
    return snapshot;
  }

  _cleanupProjectIfEmpty(projectPath) {
    const projPluginsDir = path.join(projectPath, '.agents', 'plugins');
    sweepEmptySkeletons(projPluginsDir, this.selfPluginId);
    const remaining = this.listPluginDirs(projPluginsDir, { excludeSelf: true });
    if (remaining.size === 0) {
      cleanupEmptyAgentsDirs(projectPath);
      removeGitLocalExclude(projectPath);
    }
  }

  /**
   * Update settings; validates custom poolDir safety and migrates ONLY manager-owned
   * plugins BEFORE persisting the new poolDir to state.json.
   */
  updateSettings(patch = {}) {
    let settings;
    let poolChanged = false;

    this.withProcessLock(() => {
      const prevPoolDir = this.poolDir;
      const sanitizedPatch = { ...patch };

      let nextPoolDir = prevPoolDir;
      if (sanitizedPatch.poolDir !== undefined) {
        const rawNext =
          typeof sanitizedPatch.poolDir === 'string' ? sanitizedPatch.poolDir.trim() : '';
        if (rawNext) {
          assertSafePoolDir(rawNext, this.basePaths);
          nextPoolDir = path.resolve(expandHome(rawNext, this.basePaths.home));
        } else {
          nextPoolDir = this.basePaths.defaultPoolDir;
        }
      }

      poolChanged = normalizePathKey(prevPoolDir) !== normalizePathKey(nextPoolDir);
      if (poolChanged) {
        const migrated = [];
        const newlyCreated = [];
        this.withSelfWrite(() => {
          fs.mkdirSync(nextPoolDir, { recursive: true });
          if (fs.existsSync(prevPoolDir)) {
            const prevMarker = readPoolMarker(prevPoolDir);
            const nextMarker = readPoolMarker(nextPoolDir);
            const prevMap = this.listPluginDirs(prevPoolDir, { excludeSelf: true });
            const prevOwned = getManagedPoolDirs(
              prevPoolDir,
              prevMap.keys(),
              this.builtInPoolDir,
              prevMarker
            );

            // Pre-flight conflict check: fail fast if nextPoolDir already holds an unmanaged
            // folder with the same name as any managed plugin being migrated.
            for (const dir of prevOwned) {
              const dest = path.join(nextPoolDir, dir);
              if (
                fs.existsSync(dest) &&
                !isManagedPoolEntry(nextPoolDir, dir, this.builtInPoolDir, nextMarker)
              ) {
                throw new Error(
                  `Destination pool already contains an unmanaged folder named "${dir}"; refusing to migrate.`
                );
              }
            }

            try {
              for (const [dir, meta] of prevMap.entries()) {
                if (!prevOwned.has(dir)) continue;
                const dest = path.join(nextPoolDir, dir);
                if (fs.existsSync(dest)) {
                  const destMeta = readPluginMeta(dest, dir);
                  if (isSourceNewerThanTarget(meta, destMeta)) {
                    copyPluginDirSafe(meta.fullPath, dest);
                  }
                  migrated.push(dir);
                } else {
                  copyPluginDirSafe(meta.fullPath, dest);
                  newlyCreated.push(dir);
                  migrated.push(dir);
                }
              }
            } catch (err) {
              // Roll back any freshly created folders on partial failure; record ownership for
              // any folder that could not be removed so a subsequent retry never loses track.
              const leftoverManaged = [];
              for (const createdDir of newlyCreated) {
                const target = path.join(nextPoolDir, createdDir);
                try {
                  if (fs.existsSync(target)) {
                    fs.rmSync(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 60 });
                  }
                } catch {
                  // ignore
                }
                if (fs.existsSync(target)) {
                  leftoverManaged.push(createdDir);
                }
              }
              if (leftoverManaged.length > 0) {
                writePoolMarker(nextPoolDir, leftoverManaged);
              }
              throw err;
            }
          }
          writePoolMarker(nextPoolDir, migrated);
        });
      }

      settings = this.stateStore.updateSettings(sanitizedPatch);

      if (poolChanged) {
        this.syncToPool();
      }
    });

    this.bumpRevision();
    return { settings, snapshot: this.getSnapshot() };
  }

  /**
   * Build the full UI state snapshot directly from real filesystem + read-only host config.json.
   */
  getSnapshot() {
    if (this._lockDepth === 0) {
      this.stateStore.load();
    }
    const hostEnabledMap = readHostPluginEnabledMap(this.basePaths.configFile);
    const poolMap = this.listPluginDirs(this.poolDir, { excludeSelf: true });
    const globalMap = this.listPluginDirs(this.globalPluginsDir, { excludeSelf: true });

    const allDiscoveredProjects = discoverAllProjects({
      agyProjectsDir: this.basePaths.agyProjectsDir,
      stateStore: this.stateStore,
      includeHidden: true,
    });

    const visibleProjects = [];
    const projectImpactByPlugin = new Map();
    for (const proj of allDiscoveredProjects) {
      const enabledPlugins = [];
      const isHidden = proj.source === 'hidden' || this.stateStore.isHidden(proj.path);
      if (proj.exists) {
        const projPluginsDir = path.join(proj.path, '.agents', 'plugins');
        const projMap = this.listPluginDirs(projPluginsDir, { excludeSelf: true });
        for (const dir of projMap.keys()) {
          if (poolMap.has(dir)) {
            enabledPlugins.push(dir);
            const cur = projectImpactByPlugin.get(dir) || { projectCount: 0, hiddenProjectCount: 0 };
            cur.projectCount++;
            if (isHidden) cur.hiddenProjectCount++;
            projectImpactByPlugin.set(dir, cur);
          }
        }
      }
      if (!isHidden) {
        visibleProjects.push({
          id: proj.id,
          name: proj.name,
          path: proj.path,
          source: proj.source,
          exists: proj.exists,
          enabledPlugins,
        });
      }
    }

    const plugins = Array.from(poolMap.values())
      .map((meta) => {
        const gMeta = globalMap.get(meta.dir);
        const globalPresent = Boolean(gMeta);
        const hostDisabled = this.isHostDisabled(
          meta.dir,
          gMeta ? gMeta.manifestDisabled : meta.manifestDisabled,
          hostEnabledMap
        );
        const projImpact = projectImpactByPlugin.get(meta.dir) || {
          projectCount: 0,
          hiddenProjectCount: 0,
        };
        return {
          dir: meta.dir,
          name: meta.name,
          displayName: meta.displayName,
          description: meta.description,
          version: meta.version,
          capabilities: meta.capabilities,
          globalPresent,
          hostDisabled,
          globalEnabled: globalPresent && !hostDisabled,
          isSymlink: Boolean(gMeta?.isSymlink || this.stateStore.getSymlinkOrigin(meta.dir)),
          deleteImpact: {
            global: globalPresent,
            projectCount: projImpact.projectCount,
            hiddenProjectCount: projImpact.hiddenProjectCount,
          },
        };
      })
      .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }));

    return {
      revision: this.revision,
      lastSyncAt: this.lastSyncAt,
      settings: this.stateStore.getSettings(),
      paths: {
        globalPluginsDir: this.globalPluginsDir,
        poolDir: this.poolDir,
        agyProjectsDir: this.basePaths.agyProjectsDir,
      },
      plugins,
      projects: visibleProjects,
    };
  }
}
