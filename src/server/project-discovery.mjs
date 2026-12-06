import fs from 'node:fs';
import path from 'node:path';
import { fileUriToPath, normalizePathKey } from './paths.mjs';

/**
 * Safely parse JSON text.
 */
export function parseJsonSafe(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Read Antigravity's native project registry from ~/.gemini/config/projects/*.json.
 * Automatically skips sidecar / scheduled-task entries.
 */
export function discoverAntigravityProjects(agyProjectsDir) {
  const found = [];
  if (!agyProjectsDir || !fs.existsSync(agyProjectsDir)) return found;

  let entries;
  try {
    entries = fs.readdirSync(agyProjectsDir, { withFileTypes: true });
  } catch {
    return found;
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const fullPath = path.join(agyProjectsDir, entry.name);
    let data;
    try {
      data = parseJsonSafe(fs.readFileSync(fullPath, 'utf8'));
    } catch {
      continue;
    }
    if (!data || typeof data !== 'object') continue;
    // Filter out sidecars / background scheduled tasks
    if (data.sidecar) continue;

    const resources = data.projectResources?.resources;
    if (!Array.isArray(resources) || resources.length === 0) continue;

    for (const res of resources) {
      if (!res?.folderUri) continue;
      const localPath = fileUriToPath(res.folderUri);
      if (!localPath) continue;
      const resolved = path.resolve(localPath);
      found.push({
        id: data.id || entry.name.replace(/\.json$/, ''),
        name: data.name || path.basename(resolved),
        path: resolved,
        source: 'antigravity',
        exists: fs.existsSync(resolved),
      });
    }
  }
  return found;
}

/**
 * Scan direct subdirectories of a user-configured scan root for candidate projects.
 */
function scanDirectoryForProjects(rootDir, source) {
  const found = [];
  if (!rootDir || !fs.existsSync(rootDir)) return found;

  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return found;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    const fullPath = path.join(rootDir, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = fs.statSync(fullPath).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;
    const hasGit = fs.existsSync(path.join(fullPath, '.git'));
    const hasAgents = fs.existsSync(path.join(fullPath, '.agents'));
    const hasPkg = fs.existsSync(path.join(fullPath, 'package.json'));
    if (!hasGit && !hasAgents && !hasPkg) continue;

    found.push({
      id: `${source}:${normalizePathKey(fullPath)}`,
      name: entry.name,
      path: path.resolve(fullPath),
      source,
      exists: true,
    });
  }
  return found;
}

/**
 * Aggregate projects from Antigravity's native registry, user manual entries,
 * and optional user-configured scan roots. Does NOT auto-pollute with scratch folders.
 */
export function discoverAllProjects({ agyProjectsDir, stateStore, includeHidden = false }) {
  const byKey = new Map();

  const register = (item) => {
    const key = normalizePathKey(item.path);
    if (!key) return;
    if (!includeHidden && stateStore.isHidden(item.path)) return;
    if (!byKey.has(key)) {
      byKey.set(key, { ...item, key });
    }
  };

  // 1. Antigravity native registered projects (highest priority)
  for (const p of discoverAntigravityProjects(agyProjectsDir)) {
    register(p);
  }

  // 2. User manually added projects
  for (const cp of stateStore.state.customProjects || []) {
    const resolved = path.resolve(cp.path);
    register({
      id: `manual:${normalizePathKey(resolved)}`,
      name: cp.name || path.basename(resolved),
      path: resolved,
      source: 'manual',
      exists: fs.existsSync(resolved),
    });
  }

  // 3. Optional user-configured scan roots
  for (const root of stateStore.state.scanRoots || []) {
    for (const p of scanDirectoryForProjects(root, 'scanned')) {
      register(p);
    }
  }

  // 4. Include hidden project paths explicitly when requested (e.g., permanent delete)
  if (includeHidden) {
    for (const hp of stateStore.state.hiddenProjects || []) {
      const resolved = path.resolve(hp);
      register({
        id: `hidden:${normalizePathKey(resolved)}`,
        name: path.basename(resolved),
        path: resolved,
        source: 'hidden',
        exists: fs.existsSync(resolved),
      });
    }
  }

  const order = { antigravity: 0, manual: 1, scanned: 2, hidden: 3 };
  return Array.from(byKey.values()).sort((a, b) => {
    const oa = order[a.source] ?? 9;
    const ob = order[b.source] ?? 9;
    if (oa !== ob) return oa - ob;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
}
