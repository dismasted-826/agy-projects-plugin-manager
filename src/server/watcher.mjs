import fs from 'node:fs';
import path from 'node:path';
import { discoverAllProjects } from './project-discovery.mjs';
import { findPluginManifest } from './plugin-store.mjs';

/**
 * Compute a lightweight fingerprint of top-level entries across watched roots.
 */
function dirSignature(dir) {
  if (!dir || !fs.existsSync(dir)) return '';
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const parts = [];
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      try {
        const st = fs.statSync(full);
        let extra = e.isSymbolicLink() ? ':L' : '';
        if (st.isDirectory()) {
          const mf = findPluginManifest(full);
          if (mf) {
            extra += `:M${Math.floor(fs.statSync(mf).mtimeMs)}`;
          } else {
            extra += ':EMPTY';
          }
        }
        parts.push(`${e.name}:${Math.floor(st.mtimeMs)}${extra}`);
      } catch {
        parts.push(e.isSymbolicLink() ? `${e.name}:DANGLING` : e.name);
      }
    }
    parts.sort();
    return parts.join('|');
  } catch {
    return '';
  }
}

function fileMtimeSignature(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    const st = fs.statSync(filePath);
    return `${st.size}:${Math.floor(st.mtimeMs)}`;
  } catch {
    return '';
  }
}

/**
 * Live filesystem watcher that keeps the plugin pool, global directory,
 * Antigravity native config.json (read-only), projects registry, and per-project
 * .agents/plugins directories synchronized in real time.
 */
export class LiveSyncWatcher {
  constructor(store, { debounceMs = 250, reconcileIntervalMs = 2000 } = {}) {
    this.store = store;
    this.debounceMs = debounceMs;
    this.reconcileIntervalMs = reconcileIntervalMs;
    this.watchers = new Map();
    this._timer = null;
    this._interval = null;
    this._closed = false;
    this._lastSig = '';
  }

  start() {
    this._closed = false;
    this._lastSig = this.computeSignature();
    this.rebindWatchers();
    if (this.reconcileIntervalMs > 0) {
      this._interval = setInterval(() => {
        this.reconcileIfDrifted();
      }, this.reconcileIntervalMs);
      if (typeof this._interval.unref === 'function') {
        this._interval.unref();
      }
    }
  }

  stop() {
    this._closed = true;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this._interval) {
      clearInterval(this._interval);
      this._interval = null;
    }
    for (const w of this.watchers.values()) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.watchers.clear();
  }

  computeSignature() {
    const chunks = [
      `C=${fileMtimeSignature(this.store.basePaths.configFile)}`,
      `G=${dirSignature(this.store.globalPluginsDir)}`,
      `P=${dirSignature(this.store.poolDir)}`,
      `R=${dirSignature(this.store.basePaths.agyProjectsDir)}`,
    ];

    const projects = discoverAllProjects({
      agyProjectsDir: this.store.basePaths.agyProjectsDir,
      stateStore: this.store.stateStore,
    });
    for (const proj of projects) {
      if (!proj.exists) continue;
      chunks.push(`W[${proj.key}]=${dirSignature(path.join(proj.path, '.agents', 'plugins'))}`);
    }
    return chunks.join('\n');
  }

  reconcileIfDrifted() {
    if (this._closed || this.store.isSelfWriting()) return false;
    try {
      const nextSig = this.computeSignature();
      if (nextSig !== this._lastSig) {
        this.store.syncToPool();
        this.store.bumpRevision();
        this.rebindWatchers();
        this._lastSig = this.computeSignature();
        return true;
      }
    } catch {
      // ignore transient errors
    }
    return false;
  }

  markSynced() {
    this._lastSig = this.computeSignature();
  }

  rebindWatchers() {
    if (this._closed) return;

    const desired = new Set();
    const addIfExists = (dir) => {
      if (dir && fs.existsSync(dir)) desired.add(dir);
    };

    addIfExists(this.store.basePaths.configDir);
    addIfExists(this.store.globalPluginsDir);
    addIfExists(this.store.poolDir);
    addIfExists(this.store.basePaths.agyProjectsDir);

    for (const root of this.store.stateStore.state.scanRoots || []) {
      addIfExists(root);
    }

    const projects = discoverAllProjects({
      agyProjectsDir: this.store.basePaths.agyProjectsDir,
      stateStore: this.store.stateStore,
    });

    for (const proj of projects) {
      if (!proj.exists) continue;
      const agentsPlugins = path.join(proj.path, '.agents', 'plugins');
      const agentsDir = path.join(proj.path, '.agents');
      if (fs.existsSync(agentsPlugins)) {
        desired.add(agentsPlugins);
      } else if (fs.existsSync(agentsDir)) {
        desired.add(agentsDir);
      }
    }

    for (const [dir, watcher] of this.watchers.entries()) {
      if (!desired.has(dir)) {
        try {
          watcher.close();
        } catch {
          // ignore
        }
        this.watchers.delete(dir);
      }
    }

    for (const dir of desired) {
      if (this.watchers.has(dir)) continue;
      try {
        const w = fs.watch(dir, { persistent: false }, () => {
          this._scheduleRefresh();
        });
        w.on('error', () => {
          this.watchers.delete(dir);
          try {
            w.close();
          } catch {
            // ignore
          }
        });
        this.watchers.set(dir, w);
      } catch {
        // ignore
      }
    }
  }

  _scheduleRefresh() {
    if (this._closed) return;
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      if (this._closed) return;
      if (this.store.isSelfWriting()) {
        this._timer = setTimeout(() => {
          this._timer = null;
          this.reconcileIfDrifted();
        }, 350);
        return;
      }
      this.reconcileIfDrifted();
    }, this.debounceMs);
  }
}
