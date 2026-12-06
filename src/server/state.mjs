import fs from 'node:fs';
import path from 'node:path';
import { expandHome, normalizePathKey } from './paths.mjs';
import { detectSystemLocale, resolveLanguage } from '../shared/i18n.mjs';

const VALID_LANGUAGES = new Set(['auto', 'zh', 'en']);

const DEFAULT_STATE = {
  language: 'auto',
  poolDir: null,
  autoGitExclude: true,
  customProjects: [],
  hiddenProjects: [],
  scanRoots: [],
  // Records pre-manager baseline once on first sync so restore knows original provenance
  initialBaseline: null,
  // Records content digests of plugin copies deployed by this manager per project
  deployedHashes: {},
  // Tracks plugins known to be actively present in globalPluginsDir so we can tell
  // "disabled in our manager" apart from "uninstalled externally in Antigravity"
  knownGlobalPlugins: [],
  // Tracks plugins intentionally parked (globally disabled) by this manager so
  // concurrent instances never mistake a parked plugin for a native uninstall
  parkedPlugins: [],
  // Tracks project-only plugins added after initialBaseline (pluginDir -> projectPaths[])
  // so Clean Uninstall restores them to their original projects instead of leaking to global
  projectOnlyOrigins: {},
  // Remembers original symlink targets for symlink-installed global plugins so
  // re-enabling globally or Clean Uninstall can restore the user's symlink losslessly
  symlinkOrigins: {},
};

export class StateStore {
  constructor(dataDir, defaultPoolDir, homeDir) {
    this.dataDir = dataDir;
    this.defaultPoolDir = defaultPoolDir;
    this.homeDir = homeDir;
    this.stateFile = path.join(dataDir, 'state.json');
    this.state = { ...DEFAULT_STATE };
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.stateFile)) {
        const raw = fs.readFileSync(this.stateFile, 'utf8');
        const parsed = JSON.parse(raw);
        this.state = {
          language: VALID_LANGUAGES.has(parsed.language) ? parsed.language : 'auto',
          poolDir: typeof parsed.poolDir === 'string' && parsed.poolDir.trim() ? parsed.poolDir.trim() : null,
          autoGitExclude: parsed.autoGitExclude !== false,
          customProjects: Array.isArray(parsed.customProjects) ? parsed.customProjects : [],
          hiddenProjects: Array.isArray(parsed.hiddenProjects) ? parsed.hiddenProjects : [],
          scanRoots: Array.isArray(parsed.scanRoots) ? parsed.scanRoots : [],
          initialBaseline: parsed.initialBaseline && typeof parsed.initialBaseline === 'object'
            ? parsed.initialBaseline
            : null,
          deployedHashes: parsed.deployedHashes && typeof parsed.deployedHashes === 'object'
            ? parsed.deployedHashes
            : {},
          knownGlobalPlugins: Array.isArray(parsed.knownGlobalPlugins)
            ? parsed.knownGlobalPlugins
            : [],
          parkedPlugins: Array.isArray(parsed.parkedPlugins)
            ? parsed.parkedPlugins
            : [],
          projectOnlyOrigins:
            parsed.projectOnlyOrigins && typeof parsed.projectOnlyOrigins === 'object'
              ? parsed.projectOnlyOrigins
              : {},
          symlinkOrigins:
            parsed.symlinkOrigins && typeof parsed.symlinkOrigins === 'object'
              ? parsed.symlinkOrigins
              : {},
        };
      }
    } catch {
      this.state = { ...DEFAULT_STATE };
    }
    return this.state;
  }

  save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmpFile = `${this.stateFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpFile, this.stateFile);
  }

  getPoolDir() {
    if (this.state.poolDir) {
      return path.resolve(expandHome(this.state.poolDir, this.homeDir));
    }
    return this.defaultPoolDir;
  }

  getResolvedLanguage(localeHint = '') {
    return resolveLanguage(this.state.language, localeHint || detectSystemLocale());
  }

  getSettings() {
    const systemLocale = detectSystemLocale();
    return {
      language: this.state.language,
      systemLocale,
      resolvedLanguage: resolveLanguage(this.state.language, systemLocale),
      poolDir: this.getPoolDir(),
      customPoolDir: this.state.poolDir,
      defaultPoolDir: this.defaultPoolDir,
      autoGitExclude: this.state.autoGitExclude,
      scanRoots: [...this.state.scanRoots],
      hiddenCount: this.state.hiddenProjects.length,
    };
  }

  recordInitialBaselineIfMissing({ globalPlugins, projectPluginsByPath }) {
    if (this.state.initialBaseline) return false;
    this.state.initialBaseline = {
      recordedAt: new Date().toISOString(),
      globalPlugins: [...globalPlugins],
      projectPlugins: projectPluginsByPath,
    };
    this.save();
    return true;
  }

  setDeployedHash(projectPath, pluginDir, hash) {
    const key = normalizePathKey(projectPath);
    if (!this.state.deployedHashes[key]) {
      this.state.deployedHashes[key] = {};
    }
    this.state.deployedHashes[key][pluginDir] = hash;
    this.save();
  }

  getDeployedHash(projectPath, pluginDir) {
    const key = normalizePathKey(projectPath);
    return this.state.deployedHashes?.[key]?.[pluginDir] || null;
  }

  clearDeployedHash(projectPath, pluginDir) {
    const key = normalizePathKey(projectPath);
    if (this.state.deployedHashes?.[key]?.[pluginDir]) {
      delete this.state.deployedHashes[key][pluginDir];
      if (Object.keys(this.state.deployedHashes[key]).length === 0) {
        delete this.state.deployedHashes[key];
      }
      this.save();
    }
  }

  markKnownGlobal(pluginDir, present) {
    const set = new Set(this.state.knownGlobalPlugins || []);
    const before = set.size;
    if (present) {
      set.add(pluginDir);
    } else {
      set.delete(pluginDir);
    }
    if (set.size !== before) {
      this.state.knownGlobalPlugins = Array.from(set).sort();
      this.save();
    }
  }

  isKnownGlobal(pluginDir) {
    return (this.state.knownGlobalPlugins || []).includes(pluginDir);
  }

  markParked(pluginDir, parked) {
    const set = new Set(this.state.parkedPlugins || []);
    const before = set.size;
    if (parked) {
      set.add(pluginDir);
    } else {
      set.delete(pluginDir);
    }
    if (set.size !== before) {
      this.state.parkedPlugins = Array.from(set).sort();
      this.save();
    }
  }

  isParked(pluginDir) {
    return (this.state.parkedPlugins || []).includes(pluginDir);
  }

  addProjectOrigin(pluginDir, projectPath) {
    if (!pluginDir || !projectPath) return;
    if (!this.state.projectOnlyOrigins || typeof this.state.projectOnlyOrigins !== 'object') {
      this.state.projectOnlyOrigins = {};
    }
    const resolved = path.resolve(projectPath);
    const key = normalizePathKey(resolved);
    const existing = Array.isArray(this.state.projectOnlyOrigins[pluginDir])
      ? this.state.projectOnlyOrigins[pluginDir]
      : [];
    if (existing.some((p) => normalizePathKey(p) === key)) {
      return;
    }
    this.state.projectOnlyOrigins[pluginDir] = [...existing, resolved];
    this.save();
  }

  getProjectOrigins(pluginDir) {
    const list = this.state.projectOnlyOrigins?.[pluginDir];
    return Array.isArray(list) ? [...list] : [];
  }

  clearProjectOrigin(pluginDir) {
    if (this.state.projectOnlyOrigins?.[pluginDir]) {
      delete this.state.projectOnlyOrigins[pluginDir];
      this.save();
    }
  }

  setSymlinkOrigin(pluginDir, target, resolvedTarget) {
    if (!pluginDir || !target) return;
    if (!this.state.symlinkOrigins || typeof this.state.symlinkOrigins !== 'object') {
      this.state.symlinkOrigins = {};
    }
    const prev = this.state.symlinkOrigins[pluginDir];
    const nextResolved = resolvedTarget || target;
    if (prev && prev.target === target && prev.resolvedTarget === nextResolved) {
      return;
    }
    this.state.symlinkOrigins[pluginDir] = {
      target,
      resolvedTarget: nextResolved,
    };
    this.save();
  }

  getSymlinkOrigin(pluginDir) {
    return this.state.symlinkOrigins?.[pluginDir] || null;
  }

  clearSymlinkOrigin(pluginDir) {
    if (this.state.symlinkOrigins?.[pluginDir]) {
      delete this.state.symlinkOrigins[pluginDir];
      this.save();
    }
  }

  updateSettings(patch = {}) {
    if (patch.language !== undefined && VALID_LANGUAGES.has(patch.language)) {
      this.state.language = patch.language;
    }
    if (patch.poolDir !== undefined) {
      const val = typeof patch.poolDir === 'string' ? patch.poolDir.trim() : '';
      this.state.poolDir = val || null;
    }
    if (typeof patch.autoGitExclude === 'boolean') {
      this.state.autoGitExclude = patch.autoGitExclude;
    }
    if (Array.isArray(patch.scanRoots)) {
      const cleaned = [];
      const seen = new Set();
      for (const r of patch.scanRoots) {
        if (typeof r !== 'string' || !r.trim()) continue;
        const resolved = path.resolve(expandHome(r, this.homeDir));
        const key = normalizePathKey(resolved);
        if (!seen.has(key)) {
          seen.add(key);
          cleaned.push(resolved);
        }
      }
      this.state.scanRoots = cleaned;
    }
    this.save();
    return this.getSettings();
  }

  addCustomProject(projectPath, name) {
    const resolved = path.resolve(expandHome(projectPath, this.homeDir));
    const key = normalizePathKey(resolved);

    this.state.hiddenProjects = this.state.hiddenProjects.filter(
      (h) => normalizePathKey(h) !== key
    );

    const existing = this.state.customProjects.find(
      (p) => normalizePathKey(p.path) === key
    );
    if (existing) {
      if (name && name.trim()) existing.name = name.trim();
    } else {
      this.state.customProjects.push({
        path: resolved,
        name: (name && name.trim()) || path.basename(resolved),
      });
    }
    this.save();
    return resolved;
  }

  removeOrHideProject(projectPath, isAutoDiscovered) {
    const resolved = path.resolve(expandHome(projectPath, this.homeDir));
    const key = normalizePathKey(resolved);

    const beforeLen = this.state.customProjects.length;
    this.state.customProjects = this.state.customProjects.filter(
      (p) => normalizePathKey(p.path) !== key
    );

    if (isAutoDiscovered || this.state.customProjects.length === beforeLen) {
      if (!this.state.hiddenProjects.some((h) => normalizePathKey(h) === key)) {
        this.state.hiddenProjects.push(resolved);
      }
    }
    this.save();
  }

  unhideAllProjects() {
    this.state.hiddenProjects = [];
    this.save();
  }

  isHidden(projectPath) {
    const key = normalizePathKey(projectPath);
    return this.state.hiddenProjects.some((h) => normalizePathKey(h) === key);
  }
}
