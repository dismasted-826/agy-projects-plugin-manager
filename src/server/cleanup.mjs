import fs from 'node:fs';
import path from 'node:path';
import { discoverAntigravityProjects } from './project-discovery.mjs';
import { normalizePathKey } from './paths.mjs';
import {
  POOL_MARKER_FILE,
  POOL_RESTORE_NOTE_FILE,
  compareSemver,
  computeDirFingerprint,
  copyPluginDirSafe,
  findPluginManifest,
  getManagedPoolDirs,
  isDirectoryEntry,
  isSourceNewerThanTarget,
  isSymlinkPath,
  readPluginMeta,
  readPoolMarker,
  removePluginDirSafe,
  sweepEmptySkeletons,
  tryRestoreDirSymlink,
} from './plugin-store.mjs';

export const GIT_EXCLUDE_MARKER = '# Managed by agy-projects-plugin-manager';
export const GIT_EXCLUDE_RULE = '.agents/plugins/';

/**
 * Resolve the effective Git info/exclude file for both regular repositories (.git directory)
 * and Git worktrees / submodules (.git file containing "gitdir: ...").
 */
export function resolveGitExcludeFile(projectPath) {
  const gitEntry = path.join(projectPath, '.git');
  try {
    if (!fs.existsSync(gitEntry)) return null;
    const st = fs.statSync(gitEntry);
    if (st.isDirectory()) {
      return path.join(gitEntry, 'info', 'exclude');
    }
    if (st.isFile()) {
      const content = fs.readFileSync(gitEntry, 'utf8');
      const match = content.match(/^gitdir:\s*(.+)$/im);
      if (!match) return null;
      const rawGitDir = match[1].trim();
      const resolvedGitDir = path.isAbsolute(rawGitDir)
        ? rawGitDir
        : path.resolve(projectPath, rawGitDir);

      // In Git worktrees, info/exclude lives under the shared commondir
      const commonDirFile = path.join(resolvedGitDir, 'commondir');
      if (fs.existsSync(commonDirFile)) {
        const rawCommon = fs.readFileSync(commonDirFile, 'utf8').trim();
        if (rawCommon) {
          const resolvedCommon = path.isAbsolute(rawCommon)
            ? rawCommon
            : path.resolve(resolvedGitDir, rawCommon);
          return path.join(resolvedCommon, 'info', 'exclude');
        }
      }
      return path.join(resolvedGitDir, 'info', 'exclude');
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Remove only the exact exclude block managed by agy-projects-plugin-manager
 * from the repo's info/exclude file, preserving every other line untouched.
 */
export function removeGitLocalExclude(projectPath) {
  const excludeFile = resolveGitExcludeFile(projectPath);
  try {
    if (!excludeFile || !fs.existsSync(excludeFile)) return false;
    const raw = fs.readFileSync(excludeFile, 'utf8');
    if (!raw.includes(GIT_EXCLUDE_MARKER)) return false;

    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const lines = raw.split(/\r?\n/);
    const next = [];
    let removed = false;

    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim() === GIT_EXCLUDE_MARKER) {
        removed = true;
        if (i + 1 < lines.length && lines[i + 1].trim() === GIT_EXCLUDE_RULE) {
          i++;
        }
        if (next.length > 0 && next[next.length - 1].trim() === '') {
          next.pop();
        }
        continue;
      }
      next.push(lines[i]);
    }

    if (!removed) return false;
    let output = next.join(eol).replace(/(\r?\n){3,}/g, `${eol}${eol}`);
    if (output.length > 0 && !output.endsWith(eol)) {
      output += eol;
    }
    fs.writeFileSync(excludeFile, output, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Remove <project>/.agents/plugins if empty, and <project>/.agents if it becomes empty.
 * Never removes .agents if it holds any user rules, skills, or other files.
 */
export function cleanupEmptyAgentsDirs(projectPath) {
  let removedPluginsDir = false;
  let removedAgentsDir = false;

  const agentsDir = path.join(projectPath, '.agents');
  const pluginsDir = path.join(agentsDir, 'plugins');

  try {
    if (fs.existsSync(pluginsDir) && fs.readdirSync(pluginsDir).length === 0) {
      fs.rmdirSync(pluginsDir);
      removedPluginsDir = true;
    }
  } catch {
    // ignore if non-empty or locked
  }

  try {
    if (fs.existsSync(agentsDir) && fs.readdirSync(agentsDir).length === 0) {
      fs.rmdirSync(agentsDir);
      removedAgentsDir = true;
    }
  } catch {
    // ignore if non-empty or locked
  }

  return { removedPluginsDir, removedAgentsDir };
}

/**
 * Collect every project path ever known to the manager (registered, manual,
 * scan roots, AND hidden projects) so uninstall never misses a hidden project.
 */
function collectAllKnownProjects({ basePaths, stateStore }) {
  const byKey = new Map();
  const add = (p) => {
    if (!p) return;
    const resolved = path.resolve(p);
    const key = normalizePathKey(resolved);
    if (!byKey.has(key)) {
      byKey.set(key, { path: resolved, key, exists: fs.existsSync(resolved) });
    }
  };

  for (const p of discoverAntigravityProjects(basePaths.agyProjectsDir)) {
    add(p.path);
  }
  for (const cp of stateStore.state.customProjects || []) {
    add(cp.path);
  }
  for (const hp of stateStore.state.hiddenProjects || []) {
    add(hp);
  }
  for (const root of stateStore.state.scanRoots || []) {
    if (!root || !fs.existsSync(root)) continue;
    try {
      for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        const candidate = path.join(root, e.name);
        if (!e.name.startsWith('.') && isDirectoryEntry(candidate, e)) {
          add(candidate);
        }
      }
    } catch {
      // ignore
    }
  }

  return Array.from(byKey.values());
}

/**
 * Check whether a project's plugin copy is safe to remove without losing local edits
 * or a project-specific version.
 */
function isManagedUnmodifiedProjectCopy({ projectPath, pluginDir, poolPath, stateStore }) {
  const projTarget = path.join(projectPath, '.agents', 'plugins', pluginDir);
  if (isSymlinkPath(projTarget)) return false;
  if (!fs.existsSync(projTarget)) return false;

  const currentHash = computeDirFingerprint(projTarget);
  const deployedHash = stateStore.getDeployedHash(projectPath, pluginDir);
  if (deployedHash && currentHash === deployedHash) return true;

  if (poolPath && fs.existsSync(poolPath)) {
    const poolHash = computeDirFingerprint(poolPath);
    if (currentHash === poolHash) return true;
  }
  return false;
}

/**
 * Perform a one-click lossless, zero-residue cleanup / uninstall:
 * - Restores all plugins to their original global/project locations so nothing is lost;
 * - Cleans manager-deployed per-project copies, empty .agents dirs, and our info/exclude lines;
 * - Removes ONLY manager-owned plugin dirs & metadata from poolDir (never touches unrelated files);
 * - Removes plugin data dir (preserving backups/ if any divergent local edits were backed up).
 */
export function performCleanUninstall({
  basePaths,
  stateStore,
  store,
  selfPluginId,
  removeSelf = false,
  dryRun = false,
}) {
  const summary = {
    dryRun,
    restoredToGlobal: [],
    restoredToProjects: [],
    backedUpOriginCopies: [],
    preservedDivergentCopies: [],
    preservedSolePoolCopies: [],
    cleanedProjects: [],
    removedGitExcludes: [],
    removedPool: false,
    removedPoolPlugins: [],
    poolLeftUnrelatedFiles: false,
    removedDataDir: false,
    removedSelf: false,
  };

  const run = () => {
    const poolDir = stateStore.getPoolDir();
    const globalPluginsDir = basePaths.globalPluginsDir;
    const dataDir = basePaths.dataDir;

    const keepInPoolDirs = new Set();

    const poolMarker = readPoolMarker(poolDir);
    const poolMap = store.listPluginDirs(poolDir, { excludeSelf: true });
    const globalMap = store.listPluginDirs(globalPluginsDir, { excludeSelf: true });
    const projects = collectAllKnownProjects({ basePaths, stateStore });

    // Shared ownership rule: only built-in ~/.gemini/plugin-pool is implicitly full-managed;
    // custom pools (including AGY_PLUGIN_POOL_DIR env overrides) strictly trust marker ownership.
    const builtInPoolDir = basePaths.builtInPoolDir || basePaths.defaultPoolDir;
    const ownedPoolDirs = getManagedPoolDirs(poolDir, poolMap.keys(), builtInPoolDir, poolMarker);

    // Provenance from initialBaseline AND post-baseline projectOnlyOrigins so project-private
    // plugins installed later are also kept in their original projects instead of leaking to global.
    const baseline = stateStore.state.initialBaseline;
    const baselineGlobalSet = new Set(baseline?.globalPlugins || []);
    const projectOnlyHomesMap = new Map();
    const addProjectHome = (dir, projPath) => {
      if (!dir || !projPath) return;
      const resolved = path.resolve(projPath);
      const key = normalizePathKey(resolved);
      if (!projectOnlyHomesMap.has(dir)) projectOnlyHomesMap.set(dir, []);
      const list = projectOnlyHomesMap.get(dir);
      if (!list.some((p) => normalizePathKey(p) === key)) {
        list.push(resolved);
      }
    };
    if (baseline?.projectPlugins && typeof baseline.projectPlugins === 'object') {
      for (const [projPath, dirs] of Object.entries(baseline.projectPlugins)) {
        if (!Array.isArray(dirs)) continue;
        for (const dir of dirs) {
          if (!baselineGlobalSet.has(dir)) {
            addProjectHome(dir, projPath);
          }
        }
      }
    }
    const trackedProjectOrigins = stateStore.state.projectOnlyOrigins;
    if (trackedProjectOrigins && typeof trackedProjectOrigins === 'object') {
      for (const [dir, homes] of Object.entries(trackedProjectOrigins)) {
        if (!Array.isArray(homes) || baselineGlobalSet.has(dir)) continue;
        for (const projPath of homes) {
          addProjectHome(dir, projPath);
        }
      }
    }

    // Also catch any project-private plugin discovered on disk right now that was never global
    // and was never deployed by this manager (even if syncToPool hasn't run since it was added).
    for (const proj of projects) {
      if (!proj.exists) continue;
      const projMap = store.listPluginDirs(path.join(proj.path, '.agents', 'plugins'), {
        excludeSelf: true,
      });
      for (const dir of projMap.keys()) {
        if (
          !globalMap.has(dir) &&
          !baselineGlobalSet.has(dir) &&
          !stateStore.isParked?.(dir) &&
          !stateStore.isKnownGlobal?.(dir) &&
          !stateStore.getDeployedHash(proj.path, dir)
        ) {
          addProjectHome(dir, proj.path);
        }
      }
    }

    // 1. Restore plugins so zero user plugins are ever lost
    for (const [dir, pMeta] of poolMap.entries()) {
      if (!ownedPoolDirs.has(dir)) continue;

      const alreadyGlobal = globalMap.has(dir);
      const originalProjectHomes = projectOnlyHomesMap.get(dir) || [];

      if (originalProjectHomes.length > 0 && !baselineGlobalSet.has(dir)) {
        // Shared version-selection policy: never downgrade pool v2 with global v1
        const gMeta = globalMap.get(dir);
        let bestSourceMeta = pMeta;
        if (gMeta && isSourceNewerThanTarget(gMeta, pMeta)) {
          bestSourceMeta = gMeta;
        }

        let restoredOrPresentInOrigin = false;
        for (const origProjPath of originalProjectHomes) {
          if (!fs.existsSync(origProjPath)) continue;
          const target = path.join(origProjPath, '.agents', 'plugins', dir);
          if (findPluginManifest(target)) {
            // Never overwrite an intact origin-project copy (or symlink) merely due to mtime;
            // only upgrade when bestSourceMeta has a strictly higher semver, backing up local edits first.
            if (!isSymlinkPath(target)) {
              const existingMeta = readPluginMeta(target, dir);
              const strictlyNewerSemver = Boolean(
                bestSourceMeta.version &&
                  existingMeta?.version &&
                  compareSemver(bestSourceMeta.version, existingMeta.version) > 0
              );
              if (strictlyNewerSemver) {
                summary.restoredToProjects.push({ project: origProjPath, plugin: dir });
                if (!dryRun) {
                  if (computeDirFingerprint(target) !== computeDirFingerprint(bestSourceMeta.fullPath)) {
                    const safeProjName = path
                      .basename(origProjPath)
                      .replace(/[^a-zA-Z0-9._-]/g, '_');
                    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
                    const backupDir = path.join(
                      dataDir,
                      'backups',
                      `${safeProjName}__${dir}__${stamp}`
                    );
                    copyPluginDirSafe(target, backupDir);
                    summary.backedUpOriginCopies.push(backupDir);
                  }
                  copyPluginDirSafe(bestSourceMeta.fullPath, target);
                }
              }
            }
            restoredOrPresentInOrigin = true;
          } else {
            summary.restoredToProjects.push({ project: origProjPath, plugin: dir });
            if (!dryRun) {
              copyPluginDirSafe(bestSourceMeta.fullPath, target);
            }
            restoredOrPresentInOrigin = true;
          }
        }

        if (!restoredOrPresentInOrigin) {
          keepInPoolDirs.add(dir);
          summary.preservedSolePoolCopies.push(path.join(poolDir, dir));
        } else if (alreadyGlobal) {
          if (!dryRun) {
            removePluginDirSafe(path.join(globalPluginsDir, dir));
          }
        }
      } else {
        const gMeta = globalMap.get(dir);
        const globalTarget = path.join(globalPluginsDir, dir);
        const shouldRestore = !alreadyGlobal
          ? true
          : gMeta?.isSymlink
            ? Boolean(
                pMeta.version &&
                  gMeta.version &&
                  compareSemver(pMeta.version, gMeta.version) > 0
              )
            : isSourceNewerThanTarget(pMeta, gMeta);

        if (shouldRestore) {
          summary.restoredToGlobal.push(dir);
          if (!dryRun) {
            let restoredSymlink = false;
            if (!alreadyGlobal) {
              const symOrigin = stateStore.getSymlinkOrigin?.(dir);
              if (symOrigin?.resolvedTarget && findPluginManifest(symOrigin.resolvedTarget)) {
                const targetMeta = readPluginMeta(symOrigin.resolvedTarget, dir);
                const poolStrictlyNewer = Boolean(
                  pMeta.version &&
                    targetMeta?.version &&
                    compareSemver(pMeta.version, targetMeta.version) > 0
                );
                if (!poolStrictlyNewer) {
                  restoredSymlink = tryRestoreDirSymlink(symOrigin.target, globalTarget);
                }
              }
            }
            if (!restoredSymlink) {
              copyPluginDirSafe(pMeta.fullPath, globalTarget);
            }
          }
        }
      }
    }

    // 2. Remove manager-deployed project copies (never deleting divergent/project-original copies)
    for (const proj of projects) {
      if (!proj.exists) continue;
      const projPluginsDir = path.join(proj.path, '.agents', 'plugins');
      let touchedProject = false;
      let keptAnyPlugin = false;

      if (fs.existsSync(projPluginsDir)) {
        const projMap = store.listPluginDirs(projPluginsDir, { excludeSelf: true });
        for (const dir of projMap.keys()) {
          const origHomes = projectOnlyHomesMap.get(dir) || [];
          const isOriginalHome = origHomes.some(
            (hp) => normalizePathKey(hp) === proj.key
          );
          if (isOriginalHome) {
            keptAnyPlugin = true;
            continue;
          }

          const poolPath = poolMap.get(dir)?.fullPath || null;
          const isManagedCopy =
            ownedPoolDirs.has(dir) &&
            isManagedUnmodifiedProjectCopy({
              projectPath: proj.path,
              pluginDir: dir,
              poolPath,
              stateStore,
            });

          if (isManagedCopy) {
            touchedProject = true;
            if (!dryRun) {
              removePluginDirSafe(path.join(projPluginsDir, dir));
            }
          } else {
            keptAnyPlugin = true;
            if (ownedPoolDirs.has(dir)) {
              summary.preservedDivergentCopies.push({ project: proj.path, plugin: dir });
            }
          }
        }

        if (!dryRun) {
          sweepEmptySkeletons(projPluginsDir, selfPluginId);
          cleanupEmptyAgentsDirs(proj.path);
        }
      }

      if (!keptAnyPlugin) {
        if (!dryRun) {
          if (removeGitLocalExclude(proj.path)) {
            summary.removedGitExcludes.push(proj.path);
            touchedProject = true;
          }
        } else {
          const excludeFile = resolveGitExcludeFile(proj.path);
          if (
            excludeFile &&
            fs.existsSync(excludeFile) &&
            fs.readFileSync(excludeFile, 'utf8').includes(GIT_EXCLUDE_MARKER)
          ) {
            summary.removedGitExcludes.push(proj.path);
            touchedProject = true;
          }
        }
      }

      if (touchedProject) {
        summary.cleanedProjects.push(proj.path);
      }
    }

    // 3. Sweep empty skeletons in global plugins dir
    if (!dryRun) {
      sweepEmptySkeletons(globalPluginsDir, selfPluginId);
    }

    // 4. P0 SAFE POOL CLEANUP: Remove ONLY manager-owned plugin dirs (excluding preserved sole copies) + marker
    if (fs.existsSync(poolDir)) {
      for (const dir of ownedPoolDirs) {
        if (keepInPoolDirs.has(dir)) continue;
        const target = path.join(poolDir, dir);
        if (fs.existsSync(target) || isSymlinkPath(target)) {
          summary.removedPoolPlugins.push(dir);
          if (!dryRun) {
            removePluginDirSafe(target);
          }
        }
      }

      const markerPath = path.join(poolDir, POOL_MARKER_FILE);
      const notePath = path.join(poolDir, POOL_RESTORE_NOTE_FILE);
      if (!dryRun && keepInPoolDirs.size === 0) {
        for (const metaFile of [markerPath, notePath]) {
          if (fs.existsSync(metaFile)) {
            try {
              fs.unlinkSync(metaFile);
            } catch {
              // ignore
            }
          }
        }
      }

      // Check whether any unrelated files or preserved sole copies remain in poolDir
      let remainingEntries = [];
      try {
        remainingEntries = fs.readdirSync(poolDir).filter((name) => {
          if (dryRun) {
            if (keepInPoolDirs.has(name)) return true;
            return (
              name !== POOL_MARKER_FILE &&
              name !== POOL_RESTORE_NOTE_FILE &&
              !ownedPoolDirs.has(name)
            );
          }
          return true;
        });
      } catch {
        remainingEntries = [];
      }

      if (remainingEntries.length === 0) {
        summary.removedPool = true;
        if (!dryRun) {
          try {
            fs.rmdirSync(poolDir);
          } catch {
            summary.removedPool = false;
          }
        }
      } else {
        summary.removedPool = false;
        summary.poolLeftUnrelatedFiles = true;
      }
    }

    // 5. Delete plugin data directory (preserve backups/ if any divergent backups exist!)
    if (fs.existsSync(dataDir)) {
      const backupsDir = path.join(dataDir, 'backups');
      const hasBackups =
        fs.existsSync(backupsDir) &&
        (() => {
          try {
            return fs.readdirSync(backupsDir).length > 0;
          } catch {
            return false;
          }
        })();

      if (!hasBackups) {
        summary.removedDataDir = true;
        if (!dryRun) {
          fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        }
      } else {
        // Keep backups/ so user can still retrieve backed-up local edits; remove state.json
        const stateFile = path.join(dataDir, 'state.json');
        if (!dryRun && fs.existsSync(stateFile)) {
          try {
            fs.unlinkSync(stateFile);
          } catch {
            // ignore
          }
        }
      }
    }

    // 6. Optionally delete the plugin installation itself (used by CLI uninstall scripts)
    if (removeSelf) {
      const selfDir = path.join(globalPluginsDir, selfPluginId);
      if (fs.existsSync(selfDir) && findPluginManifest(selfDir)) {
        summary.removedSelf = true;
        if (!dryRun) {
          removePluginDirSafe(selfDir);
        }
      }
    }
  };

  const execute = () => {
    if (store?.withSelfWrite) {
      store.withSelfWrite(run);
    } else {
      run();
    }
  };

  if (store?.withProcessLock) {
    store.withProcessLock(execute);
  } else {
    stateStore.load();
    execute();
  }

  return summary;
}
