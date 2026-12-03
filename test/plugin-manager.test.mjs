import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fileUriToPath, resolveBasePaths, assertSafePoolDir } from '../src/server/paths.mjs';
import { StateStore } from '../src/server/state.mjs';
import { discoverAntigravityProjects } from '../src/server/project-discovery.mjs';
import {
  PluginManagerStore,
  parseJsonc,
  copyPluginDirSafe,
  computeDirFingerprint,
  isSymlinkPath,
  readPoolMarker,
  removePluginDirSafe,
} from '../src/server/plugin-store.mjs';
import { LiveSyncWatcher } from '../src/server/watcher.mjs';
import { resolveLanguage } from '../src/shared/i18n.mjs';
import { performCleanUninstall, resolveGitExcludeFile } from '../src/server/cleanup.mjs';

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pm-test-'));
  const home = path.join(root, 'home');
  // Strictly pass env: {} so developer's real AGY_* environment variables can NEVER leak into tests
  const basePaths = resolveBasePaths({ homeDir: home, env: {} });

  fs.mkdirSync(basePaths.globalPluginsDir, { recursive: true });
  fs.mkdirSync(basePaths.agyProjectsDir, { recursive: true });
  fs.mkdirSync(basePaths.scratchDir, { recursive: true });
  fs.mkdirSync(basePaths.dataDir, { recursive: true });

  const projectA = path.join(root, 'workspace-alpha');
  const projectB = path.join(root, 'workspace-beta');
  fs.mkdirSync(path.join(projectA, '.git', 'info'), { recursive: true });
  fs.mkdirSync(projectB, { recursive: true });

  // Register Project A in Antigravity projects registry
  const uriA =
    process.platform === 'win32'
      ? `file:///${projectA.replace(/\\/g, '/').replace(':', '%3A')}`
      : `file://${projectA}`;
  const uriB =
    process.platform === 'win32'
      ? `file:///${projectB.replace(/\\/g, '/')}`
      : `file://${projectB}`;

  fs.writeFileSync(
    path.join(basePaths.agyProjectsDir, 'proj-a.json'),
    JSON.stringify({
      id: 'proj-a',
      name: 'Alpha App',
      projectResources: { resources: [{ folderUri: uriA }] },
      isWorkspaceOnly: false,
    })
  );
  fs.writeFileSync(
    path.join(basePaths.agyProjectsDir, 'proj-b.json'),
    JSON.stringify({
      id: 'proj-b',
      name: 'Beta Service',
      projectResources: { resources: [{ folderUri: uriB }] },
      isWorkspaceOnly: false,
    })
  );
  // Sidecar entry that MUST be ignored
  fs.writeFileSync(
    path.join(basePaths.agyProjectsDir, 'sidecar-task.json'),
    JSON.stringify({
      id: 'sidecar-1',
      name: 'daily-schedule',
      projectResources: { resources: [{ folderUri: uriA }] },
      sidecar: { sidecarId: 'daily-schedule' },
    })
  );

  // Create two global plugins + self plugin
  const createPlugin = (parent, dir, manifest, extraFiles = {}) => {
    const p = path.join(parent, dir);
    fs.mkdirSync(p, { recursive: true });
    fs.writeFileSync(path.join(p, 'plugin.json'), JSON.stringify(manifest, null, 2));
    for (const [rel, content] of Object.entries(extraFiles)) {
      const target = path.join(p, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
  };

  createPlugin(
    basePaths.globalPluginsDir,
    'context7',
    { name: 'context7', displayName: 'Context7 Docs', version: '1.0.0', description: 'Up-to-date docs' },
    { 'mcp_config.json': '{"mcpServers":{}}' }
  );
  createPlugin(
    basePaths.globalPluginsDir,
    'notion',
    { name: 'notion', displayName: 'Notion', version: '2.0.0', description: 'Notion workspace' },
    { 'skills/notes/SKILL.md': '# Notes' }
  );
  createPlugin(basePaths.globalPluginsDir, 'agy-projects-plugin-manager', {
    name: 'agy-projects-plugin-manager',
    displayName: 'AGY Projects Plugin Manager',
    version: '1.0.0',
  });

  const stateStore = new StateStore(basePaths.dataDir, basePaths.defaultPoolDir, home);
  const store = new PluginManagerStore({
    basePaths,
    stateStore,
    selfPluginId: 'agy-projects-plugin-manager',
  });

  return {
    root,
    basePaths,
    stateStore,
    store,
    projectA,
    projectB,
    createPlugin,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('resolveLanguage follows zh/en and defaults all other locales to English', () => {
  assert.equal(resolveLanguage('auto', 'zh-CN'), 'zh');
  assert.equal(resolveLanguage('auto', 'zh-TW'), 'zh');
  assert.equal(resolveLanguage('auto', 'en-US'), 'en');
  assert.equal(resolveLanguage('auto', 'ja-JP'), 'en');
  assert.equal(resolveLanguage('auto', 'ko-KR'), 'en');
  assert.equal(resolveLanguage('auto', 'fr-FR'), 'en');
  assert.equal(resolveLanguage('zh', 'en-US'), 'zh');
  assert.equal(resolveLanguage('en', 'zh-CN'), 'en');
});

test('parseJsonc strips comments and trailing commas without breaking URLs', () => {
  const parsed = parseJsonc(`{
    // comment
    "name": "demo",
    "homepage": "https://example.com/a//b", /* inline */
  }`);
  assert.equal(parsed.name, 'demo');
  assert.equal(parsed.homepage, 'https://example.com/a//b');
});

test('fileUriToPath decodes Windows encoded drive letters and POSIX URIs', () => {
  assert.equal(
    fileUriToPath('file:///d%3A/Project/notion', 'win32'),
    'd:\\Project\\notion'
  );
  assert.equal(
    fileUriToPath('file:///Users/alice/my%20repo', 'darwin'),
    '/Users/alice/my repo'
  );
});

test('discoverAntigravityProjects discovers real projects and ignores sidecars', () => {
  const env = makeTempEnv();
  try {
    const list = discoverAntigravityProjects(env.basePaths.agyProjectsDir);
    assert.equal(list.length, 2);
    const names = list.map((p) => p.name).sort();
    assert.deepEqual(names, ['Alpha App', 'Beta Service']);
  } finally {
    env.cleanup();
  }
});

test('Core state machine: project ON -> global ON clears project -> global OFF turns all OFF', () => {
  const env = makeTempEnv();
  try {
    env.store.syncToPool();
    let snap = env.store.getSnapshot();

    // Pool has context7 & notion, self plugin excluded
    assert.deepEqual(
      snap.plugins.map((p) => p.dir),
      ['context7', 'notion']
    );
    assert.equal(snap.plugins.find((p) => p.dir === 'context7').globalEnabled, true);

    // 1. Disable context7 globally
    snap = env.store.setGlobalEnabled('context7', false);
    assert.equal(snap.plugins.find((p) => p.dir === 'context7').globalEnabled, false);
    assert.equal(fs.existsSync(path.join(env.store.poolDir, 'context7', 'plugin.json')), true);
    assert.equal(fs.existsSync(path.join(env.basePaths.globalPluginsDir, 'context7')), false);

    // 2. Enable context7 on Project A only
    snap = env.store.setProjectPluginEnabled(env.projectA, 'context7', true);
    const projA = snap.projects.find((p) => p.name === 'Alpha App');
    const projB = snap.projects.find((p) => p.name === 'Beta Service');
    assert.deepEqual(projA.enabledPlugins, ['context7']);
    assert.deepEqual(projB.enabledPlugins, []);
    assert.equal(
      fs.existsSync(path.join(env.projectA, '.agents', 'plugins', 'context7', 'plugin.json')),
      true
    );

    // Verify .git/info/exclude got .agents/plugins/
    const excludeContent = fs.readFileSync(path.join(env.projectA, '.git', 'info', 'exclude'), 'utf8');
    assert.match(excludeContent, /\.agents\/plugins\//);

    // 3. Now enable context7 globally -> MUST clear Project A's local copy
    snap = env.store.setGlobalEnabled('context7', true);
    assert.equal(snap.plugins.find((p) => p.dir === 'context7').globalEnabled, true);
    assert.equal(
      fs.existsSync(path.join(env.projectA, '.agents', 'plugins', 'context7')),
      false
    );

    // 4. Attempting to modify context7 inside Project A while globally enabled MUST fail
    assert.throws(
      () => env.store.setProjectPluginEnabled(env.projectA, 'context7', false),
      /已在全局中启用|Enabled globally/
    );

    // 5. Disable context7 globally -> ALL projects must be OFF
    snap = env.store.setGlobalEnabled('context7', false);
    assert.equal(snap.plugins.find((p) => p.dir === 'context7').globalEnabled, false);
    for (const proj of snap.projects) {
      assert.deepEqual(proj.enabledPlugins, []);
    }

    // 6. Self-protection check
    assert.throws(
      () => env.store.setGlobalEnabled('agy-projects-plugin-manager', false),
      /不能关闭插件管理器本体|Cannot disable Plugin Manager/
    );
  } finally {
    env.cleanup();
  }
});

test('Scratch folders are NOT auto-polluted into project list & skeleton restore works', () => {
  const env = makeTempEnv();
  try {
    // Put a random folder in scratch - should NOT appear in projects
    fs.mkdirSync(path.join(env.basePaths.scratchDir, 'random-scratch-folder'), { recursive: true });
    env.store.syncToPool();
    const snap = env.store.getSnapshot();
    assert.equal(snap.projects.length, 2);
    assert.ok(!snap.projects.some((p) => p.name === 'random-scratch-folder'));

    // Simulate a locked empty skeleton folder left behind in global plugins dir
    const skel = path.join(env.basePaths.globalPluginsDir, 'context7');
    env.store.setGlobalEnabled('context7', false);
    fs.mkdirSync(path.join(skel, 'skills', 'demo'), { recursive: true });
    assert.equal(env.store.isGlobalEnabled('context7'), false);

    // Re-enabling must restore cleanly into the existing skeleton folder
    copyPluginDirSafe(path.join(env.store.poolDir, 'context7'), skel);
    assert.equal(env.store.isGlobalEnabled('context7'), true);
    assert.equal(fs.existsSync(path.join(skel, 'mcp_config.json')), true);
  } finally {
    env.cleanup();
  }
});

test('LiveSyncWatcher auto-syncs newly installed global plugin into pool and bumps revision', async () => {
  const env = makeTempEnv();
  const watcher = new LiveSyncWatcher(env.store, { debounceMs: 120 });
  try {
    env.store.syncToPool();
    const initialRev = env.store.revision;
    watcher.start();

    // Simulate user installing a brand-new plugin from Marketplace into global plugins
    env.createPlugin(env.basePaths.globalPluginsDir, 'fresh-plugin', {
      name: 'fresh-plugin',
      displayName: 'Fresh Plugin',
      version: '0.1.0',
    });

    // Wait up to 2.5s for fs.watch + debounce
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && env.store.revision === initialRev) {
      await new Promise((r) => setTimeout(r, 80));
    }

    assert.ok(env.store.revision > initialRev, 'revision should bump automatically');
    assert.equal(
      fs.existsSync(path.join(env.store.poolDir, 'fresh-plugin', 'plugin.json')),
      true,
      'new plugin should automatically copy into plugin pool'
    );
  } finally {
    watcher.stop();
    env.cleanup();
  }
});

test('Day-to-day hygiene cleans empty .agents and managed git exclude lines on last plugin off', () => {
  const env = makeTempEnv();
  try {
    const excludeFile = path.join(env.projectA, '.git', 'info', 'exclude');
    fs.writeFileSync(excludeFile, '*.secret\n', 'utf8');

    env.store.syncToPool();
    env.store.setGlobalEnabled('context7', false);
    env.store.setProjectPluginEnabled(env.projectA, 'context7', true);

    assert.equal(fs.existsSync(path.join(env.projectA, '.agents', 'plugins', 'context7')), true);
    assert.match(fs.readFileSync(excludeFile, 'utf8'), /\.agents\/plugins\//);

    // Disable last project plugin -> empty .agents/ and managed exclude block must vanish
    env.store.setProjectPluginEnabled(env.projectA, 'context7', false);
    assert.equal(fs.existsSync(path.join(env.projectA, '.agents')), false);
    const afterExclude = fs.readFileSync(excludeFile, 'utf8');
    assert.match(afterExclude, /\*\.secret/);
    assert.doesNotMatch(afterExclude, /agy-projects-plugin-manager/);
    assert.doesNotMatch(afterExclude, /\.agents\/plugins\//);
  } finally {
    env.cleanup();
  }
});

test('Clean uninstall (restore-global) restores all plugins, preserves user .agents files, and leaves zero residue', () => {
  const env = makeTempEnv();
  try {
    const excludeFile = path.join(env.projectA, '.git', 'info', 'exclude');
    fs.writeFileSync(excludeFile, 'local-notes.txt\n', 'utf8');
    // User-owned rule in Project A that MUST NOT be deleted
    const userRule = path.join(env.projectA, '.agents', 'rules', 'custom.md');
    fs.mkdirSync(path.dirname(userRule), { recursive: true });
    fs.writeFileSync(userRule, '# Keep me\n', 'utf8');

    env.store.syncToPool();
    // Disable both globally; enable context7 on Project A, leave notion disabled everywhere
    env.store.setGlobalEnabled('context7', false);
    env.store.setGlobalEnabled('notion', false);
    env.store.setProjectPluginEnabled(env.projectA, 'context7', true);

    const summary = performCleanUninstall({
      basePaths: env.basePaths,
      stateStore: env.stateStore,
      store: env.store,
      selfPluginId: 'agy-projects-plugin-manager',
      removeSelf: true,
    });

    assert.deepEqual(summary.restoredToGlobal.sort(), ['context7', 'notion']);
    assert.equal(summary.removedPool, true);
    assert.equal(summary.removedDataDir, true);
    assert.equal(summary.removedSelf, true);

    // Both user plugins are safely restored in global plugins dir
    assert.equal(fs.existsSync(path.join(env.basePaths.globalPluginsDir, 'context7', 'plugin.json')), true);
    assert.equal(fs.existsSync(path.join(env.basePaths.globalPluginsDir, 'notion', 'plugin.json')), true);
    // Manager self, pool, data dir, and project .agents/plugins are completely gone
    assert.equal(fs.existsSync(path.join(env.basePaths.globalPluginsDir, 'agy-projects-plugin-manager')), false);
    assert.equal(fs.existsSync(env.store.poolDir), false);
    assert.equal(fs.existsSync(env.basePaths.dataDir), false);
    assert.equal(fs.existsSync(path.join(env.projectA, '.agents', 'plugins')), false);
    // User's own .agents/rules/custom.md and git exclude rule are preserved untouched
    assert.equal(fs.existsSync(userRule), true);
    const excludeAfter = fs.readFileSync(excludeFile, 'utf8');
    assert.match(excludeAfter, /local-notes\.txt/);
    assert.doesNotMatch(excludeAfter, /agy-projects-plugin-manager/);
  } finally {
    env.cleanup();
  }
});

test('P0: Clean uninstall NEVER deletes unrelated user files inside a custom pool directory', () => {
  const env = makeTempEnv();
  try {
    const customPool = path.join(env.root, 'shared-folder');
    fs.mkdirSync(path.join(customPool, 'my-photos'), { recursive: true });
    const unrelatedFile = path.join(customPool, 'important-doc.txt');
    const unrelatedPhoto = path.join(customPool, 'my-photos', 'pic.jpg');
    fs.writeFileSync(unrelatedFile, 'DO NOT DELETE', 'utf8');
    fs.writeFileSync(unrelatedPhoto, 'jpeg-bytes', 'utf8');

    // Reject unsafe pool directories
    assert.throws(() => assertSafePoolDir(env.basePaths.home, env.basePaths));
    assert.throws(() => assertSafePoolDir(env.basePaths.globalPluginsDir, env.basePaths));

    env.store.updateSettings({ poolDir: customPool });
    env.store.syncToPool();
    assert.equal(fs.existsSync(path.join(customPool, 'context7', 'plugin.json')), true);

    const summary = performCleanUninstall({
      basePaths: env.basePaths,
      stateStore: env.stateStore,
      store: env.store,
      selfPluginId: 'agy-projects-plugin-manager',
      removeSelf: false,
    });

    assert.equal(summary.poolLeftUnrelatedFiles, true);
    assert.equal(summary.removedPool, false);
    // Manager-owned pool plugins were cleaned
    assert.equal(fs.existsSync(path.join(customPool, 'context7')), false);
    assert.equal(fs.existsSync(path.join(customPool, 'notion')), false);
    assert.equal(fs.existsSync(path.join(customPool, '.agy-pm-pool.json')), false);
    // Unrelated user files are 100% preserved!
    assert.equal(fs.readFileSync(unrelatedFile, 'utf8'), 'DO NOT DELETE');
    assert.equal(fs.readFileSync(unrelatedPhoto, 'utf8'), 'jpeg-bytes');
  } finally {
    env.cleanup();
  }
});

test('P1: Divergent/modified project plugin copies are automatically backed up before removal', () => {
  const env = makeTempEnv();
  try {
    env.store.syncToPool();
    env.store.setGlobalEnabled('context7', false);
    env.store.setProjectPluginEnabled(env.projectA, 'context7', true);

    // User modifies a local config inside Project A's copy
    const customCfg = path.join(env.projectA, '.agents', 'plugins', 'context7', 'local.cfg');
    fs.writeFileSync(customCfg, 'secret-tuning=42', 'utf8');

    // Turning on global clears Project A's copy, so it MUST auto-backup first
    const snap = env.store.setGlobalEnabled('context7', true);
    assert.ok(Array.isArray(snap.backupsCreated) && snap.backupsCreated.length === 1);
    assert.equal(
      fs.readFileSync(path.join(snap.backupsCreated[0], 'local.cfg'), 'utf8'),
      'secret-tuning=42'
    );
  } finally {
    env.cleanup();
  }
});

test('P1: Project-only pre-existing plugins stay in their original project on restore-global uninstall', () => {
  const env = makeTempEnv();
  try {
    // Install a plugin ONLY in Project B before the manager ever syncs
    env.createPlugin(path.join(env.projectB, '.agents', 'plugins'), 'proj-only', {
      name: 'proj-only',
      displayName: 'Project Only',
      version: '1.0.0',
    });

    env.store.syncToPool();
    const summary = performCleanUninstall({
      basePaths: env.basePaths,
      stateStore: env.stateStore,
      store: env.store,
      selfPluginId: 'agy-projects-plugin-manager',
      removeSelf: false,
    });

    // Must NOT be dumped into global; must remain in Project B
    assert.equal(fs.existsSync(path.join(env.basePaths.globalPluginsDir, 'proj-only')), false);
    assert.equal(
      fs.existsSync(path.join(env.projectB, '.agents', 'plugins', 'proj-only', 'plugin.json')),
      true
    );
    assert.ok(!summary.restoredToGlobal.includes('proj-only'));
  } finally {
    env.cleanup();
  }
});

test('P1: Native config.json disabled state is respected (read-only) and never falsely locked as global', () => {
  const env = makeTempEnv();
  try {
    env.store.syncToPool();
    // Simulate user disabling 'notion' in Antigravity native Settings -> Plugins
    fs.writeFileSync(
      env.basePaths.configFile,
      JSON.stringify({ plugins: { notion: { enabled: false } } }),
      'utf8'
    );

    const snap = env.store.getSnapshot();
    const notion = snap.plugins.find((p) => p.dir === 'notion');
    assert.equal(notion.globalPresent, true);
    assert.equal(notion.hostDisabled, true);
    assert.equal(notion.globalEnabled, false);

    assert.throws(
      () => env.store.setGlobalEnabled('notion', true),
      /原生设置|native settings/
    );
  } finally {
    env.cleanup();
  }
});

test('P1: plugin.json manifest uses strict URL string for repository', () => {
  const manifestPath = path.resolve(import.meta.dirname, '..', 'plugin.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(typeof manifest.repository, 'string');
  assert.match(manifest.repository, /^https:\/\/github\.com\//);
});

test('P2: Git worktree .git file is resolved cleanly for info/exclude add & remove', () => {
  const env = makeTempEnv();
  try {
    const mainRepo = path.join(env.root, 'wt-main');
    const wtMeta = path.join(mainRepo, '.git', 'worktrees', 'feat-1');
    const worktreeDir = path.join(env.root, 'wt-feat-1');

    fs.mkdirSync(path.join(mainRepo, '.git', 'info'), { recursive: true });
    fs.mkdirSync(wtMeta, { recursive: true });
    fs.mkdirSync(worktreeDir, { recursive: true });

    fs.writeFileSync(path.join(wtMeta, 'commondir'), '../..\n', 'utf8');
    fs.writeFileSync(path.join(worktreeDir, '.git'), `gitdir: ${wtMeta}\n`, 'utf8');
    const expectedExclude = path.join(mainRepo, '.git', 'info', 'exclude');
    fs.writeFileSync(expectedExclude, '*.tmp\n', 'utf8');

    assert.equal(resolveGitExcludeFile(worktreeDir), expectedExclude);

    env.store.syncToPool();
    env.store.setGlobalEnabled('context7', false);
    env.store.setProjectPluginEnabled(worktreeDir, 'context7', true);
    assert.match(fs.readFileSync(expectedExclude, 'utf8'), /\.agents\/plugins\//);

    env.store.setProjectPluginEnabled(worktreeDir, 'context7', false);
    const after = fs.readFileSync(expectedExclude, 'utf8');
    assert.match(after, /\*\.tmp/);
    assert.doesNotMatch(after, /agy-projects-plugin-manager/);
  } finally {
    env.cleanup();
  }
});

test('Edge guards: sole pool copy preserved if origin project offline, custom pool ignores user plugin, idempotent project enable, manifest disabled', () => {
  const env = makeTempEnv();
  try {
    // 1. Pre-existing user plugin source inside a custom pool folder MUST NOT be claimed or deleted
    const customPool = path.join(env.root, 'user-plugins-src');
    env.createPlugin(customPool, 'my-own-source-plugin', {
      name: 'my-own-source-plugin',
      version: '0.0.1',
    });
    env.store.updateSettings({ poolDir: customPool });
    env.store.syncToPool();

    // 2. Idempotent project enable MUST NOT overwrite local edits
    env.store.setGlobalEnabled('context7', false);
    env.store.setProjectPluginEnabled(env.projectA, 'context7', true);
    const editedFile = path.join(env.projectA, '.agents', 'plugins', 'context7', 'tuned.txt');
    fs.writeFileSync(editedFile, 'keep-me', 'utf8');
    env.store.setProjectPluginEnabled(env.projectA, 'context7', true);
    assert.equal(fs.readFileSync(editedFile, 'utf8'), 'keep-me');

    // 3. Manifest disabled: true MUST be blocked on setGlobalEnabled
    env.createPlugin(customPool, 'shipped-off', {
      name: 'shipped-off',
      disabled: true,
    });
    assert.throws(
      () => env.store.setGlobalEnabled('shipped-off', true),
      /原生设置|native settings/
    );

    // 4. Uninstall MUST NOT touch or copy user's pre-existing 'my-own-source-plugin'
    const sum = performCleanUninstall({
      basePaths: env.basePaths,
      stateStore: env.stateStore,
      store: env.store,
      selfPluginId: 'agy-projects-plugin-manager',
    });
    assert.equal(sum.poolLeftUnrelatedFiles, true);
    assert.equal(
      fs.existsSync(path.join(customPool, 'my-own-source-plugin', 'plugin.json')),
      true
    );
    assert.equal(
      fs.existsSync(path.join(env.basePaths.globalPluginsDir, 'my-own-source-plugin')),
      false
    );
  } finally {
    env.cleanup();
  }
});

test('Edge guard: project-only plugin with offline original project keeps sole copy in pool on uninstall', () => {
  const env = makeTempEnv();
  try {
    env.createPlugin(path.join(env.projectB, '.agents', 'plugins'), 'offline-proj-plugin', {
      name: 'offline-proj-plugin',
      version: '1.0.0',
    });
    env.store.syncToPool();
    // Disable from Project B so sole copy lives in pool, then simulate Project B going offline/renamed
    env.store.setProjectPluginEnabled(env.projectB, 'offline-proj-plugin', false);
    fs.rmSync(env.projectB, { recursive: true, force: true });

    const sum = performCleanUninstall({
      basePaths: env.basePaths,
      stateStore: env.stateStore,
      store: env.store,
      selfPluginId: 'agy-projects-plugin-manager',
    });
    assert.equal(sum.preservedSolePoolCopies.length, 1);
    assert.equal(
      fs.existsSync(path.join(env.store.poolDir, 'offline-proj-plugin', 'plugin.json')),
      true
    );
  } finally {
    env.cleanup();
  }
});

test('Native uninstall auto-prunes stale pool copy while manager-disabled plugins stay in pool', () => {
  const env = makeTempEnv();
  try {
    env.store.syncToPool();
    // 1. Disable 'notion' via our manager -> MUST stay backed up in pool
    env.store.setGlobalEnabled('notion', false);
    // 2. Externally uninstall 'context7' (simulating Antigravity native Uninstall)
    fs.rmSync(path.join(env.basePaths.globalPluginsDir, 'context7'), { recursive: true, force: true });

    env.store.syncToPool();
    const snap = env.store.getSnapshot();
    assert.deepEqual(snap.plugins.map((p) => p.dir), ['notion']);
    assert.equal(fs.existsSync(path.join(env.store.poolDir, 'context7')), false);
    assert.equal(fs.existsSync(path.join(env.store.poolDir, 'notion', 'plugin.json')), true);
  } finally {
    env.cleanup();
  }
});

test('deletePluginFromPool permanently removes plugin from pool, global, and projects', () => {
  const env = makeTempEnv();
  try {
    env.store.syncToPool();
    env.store.setGlobalEnabled('context7', false);
    env.store.setProjectPluginEnabled(env.projectA, 'context7', true);

    const snap = env.store.deletePluginFromPool('context7');
    assert.deepEqual(snap.plugins.map((p) => p.dir), ['notion']);
    assert.equal(fs.existsSync(path.join(env.store.poolDir, 'context7')), false);
    assert.equal(fs.existsSync(path.join(env.basePaths.globalPluginsDir, 'context7')), false);
    assert.equal(fs.existsSync(path.join(env.projectA, '.agents')), false);
  } finally {
    env.cleanup();
  }
});

test('Audit R3: outage guard, custom-pool same-name isolation, promoted v2 restore, and hidden-project delete', () => {
  const env = makeTempEnv();
  try {
    // 1. Temporarily missing globalPluginsDir MUST NOT wipe pool backups
    env.store.syncToPool();
    const movedAside = path.join(env.root, 'global-moved');
    fs.renameSync(env.basePaths.globalPluginsDir, movedAside);
    env.store.syncToPool();
    assert.equal(fs.existsSync(path.join(env.store.poolDir, 'context7', 'plugin.json')), true);
    assert.equal(fs.existsSync(path.join(env.store.poolDir, 'notion', 'plugin.json')), true);
    fs.renameSync(movedAside, env.basePaths.globalPluginsDir);

    // 2. Custom pool with unlisted same-name user plugin MUST refuse migration AND never be overwritten by sync
    const customPool = path.join(env.root, 'custom-same-name-pool');
    env.createPlugin(customPool, 'context7', {
      name: 'context7',
      version: '9.9.9-user-custom',
    });
    fs.writeFileSync(
      path.join(customPool, '.agy-pm-pool.json'),
      JSON.stringify({ managedBy: 'agy-projects-plugin-manager', version: 1, managedPlugins: [] }),
      'utf8'
    );
    assert.throws(() => env.store.updateSettings({ poolDir: customPool }), /unmanaged folder/i);
    env.stateStore.updateSettings({ poolDir: customPool });
    env.store.syncToPool();
    const manifestAfterSync = JSON.parse(
      fs.readFileSync(path.join(customPool, 'context7', 'plugin.json'), 'utf8')
    );
    assert.equal(manifestAfterSync.version, '9.9.9-user-custom');

    // 3. Permanent delete MUST also remove plugin copies inside hidden projects
    env.store.setGlobalEnabled('notion', false);
    env.store.setProjectPluginEnabled(env.projectA, 'notion', true);
    env.stateStore.removeOrHideProject(env.projectA, true);
    env.store.deletePluginFromPool('notion');
    assert.equal(fs.existsSync(path.join(env.projectA, '.agents', 'plugins', 'notion')), false);
  } finally {
    env.cleanup();
  }
});

test('Audit R3: promoted project-only plugin updated to v2.0.0 restores v2.0.0 back to project on uninstall', () => {
  const env = makeTempEnv();
  try {
    env.createPlugin(path.join(env.projectB, '.agents', 'plugins'), 'proj-up', {
      name: 'proj-up',
      version: '1.0.0',
    });
    env.store.syncToPool();
    env.store.setGlobalEnabled('proj-up', true);
    // Simulate upgrading global copy to 2.0.0 right before uninstall without re-syncing pool
    fs.writeFileSync(
      path.join(env.basePaths.globalPluginsDir, 'proj-up', 'plugin.json'),
      JSON.stringify({ name: 'proj-up', version: '2.0.0' }),
      'utf8'
    );

    performCleanUninstall({
      basePaths: env.basePaths,
      stateStore: env.stateStore,
      store: env.store,
      selfPluginId: 'agy-projects-plugin-manager',
    });

    const restoredManifest = JSON.parse(
      fs.readFileSync(path.join(env.projectB, '.agents', 'plugins', 'proj-up', 'plugin.json'), 'utf8')
    );
    assert.equal(restoredManifest.version, '2.0.0');
    assert.equal(fs.existsSync(path.join(env.basePaths.globalPluginsDir, 'proj-up')), false);
  } finally {
    env.cleanup();
  }
});

test('Audit R4: disabling global refuses to overwrite unlisted custom-pool folder, and semver keeps pool v2 over global v1', () => {
  const env = makeTempEnv();
  try {
    // 1. Custom pool with unlisted same-name 'context7' -> setGlobalEnabled('context7', false) MUST refuse overwrite
    const customPool = path.join(env.root, 'custom-refuse-overwrite');
    env.createPlugin(customPool, 'context7', { name: 'context7', version: '9.9.9-unmanaged' });
    fs.writeFileSync(
      path.join(customPool, '.agy-pm-pool.json'),
      JSON.stringify({ managedBy: 'agy-projects-plugin-manager', version: 1, managedPlugins: [] }),
      'utf8'
    );
    env.store.updateSettings({ poolDir: customPool });
    assert.throws(() => env.store.setGlobalEnabled('context7', false), /unmanaged folder/i);
    const untouched = JSON.parse(
      fs.readFileSync(path.join(customPool, 'context7', 'plugin.json'), 'utf8')
    );
    assert.equal(untouched.version, '9.9.9-unmanaged');

    // 2. Semver comparison keeps higher pool v2.0.0 over lower global v1.0.0 on uninstall
    const env2 = makeTempEnv();
    try {
      env2.createPlugin(path.join(env2.projectB, '.agents', 'plugins'), 'proj-ver', {
        name: 'proj-ver',
        version: '2.0.0',
      });
      env2.store.syncToPool();
      env2.store.setGlobalEnabled('proj-ver', true);
      // Simulate stale/older v1.0.0 in global while pool has v2.0.0
      fs.writeFileSync(
        path.join(env2.basePaths.globalPluginsDir, 'proj-ver', 'plugin.json'),
        JSON.stringify({ name: 'proj-ver', version: '1.0.0' }),
        'utf8'
      );
      performCleanUninstall({
        basePaths: env2.basePaths,
        stateStore: env2.stateStore,
        store: env2.store,
        selfPluginId: 'agy-projects-plugin-manager',
      });
      const restored = JSON.parse(
        fs.readFileSync(path.join(env2.projectB, '.agents', 'plugins', 'proj-ver', 'plugin.json'), 'utf8')
      );
      assert.equal(restored.version, '2.0.0');
    } finally {
      env2.cleanup();
    }
  } finally {
    env.cleanup();
  }
});

test('Audit R5: syncToPool and setGlobalEnabled(false) NEVER downgrade a higher semver in the pool', () => {
  const env = makeTempEnv();
  try {
    env.store.syncToPool();
    // Pool has context7 v2.0.0 while global has older v1.0.0 (even with a newer mtime)
    const poolManifestPath = path.join(env.store.poolDir, 'context7', 'plugin.json');
    const globalManifestPath = path.join(env.basePaths.globalPluginsDir, 'context7', 'plugin.json');
    fs.writeFileSync(poolManifestPath, JSON.stringify({ name: 'context7', version: '2.0.0' }), 'utf8');
    fs.writeFileSync(globalManifestPath, JSON.stringify({ name: 'context7', version: '1.0.0' }), 'utf8');
    const future = new Date(Date.now() + 60_000);
    fs.utimesSync(globalManifestPath, future, future);

    env.store.syncToPool();
    assert.equal(JSON.parse(fs.readFileSync(poolManifestPath, 'utf8')).version, '2.0.0');

    // Disabling global must also keep pool v2.0.0 intact
    env.store.setGlobalEnabled('context7', false);
    assert.equal(JSON.parse(fs.readFileSync(poolManifestPath, 'utf8')).version, '2.0.0');

    // Re-enabling and upgrading global to v2.1.0 SHOULD upgrade the pool
    env.store.setGlobalEnabled('context7', true);
    fs.writeFileSync(globalManifestPath, JSON.stringify({ name: 'context7', version: '2.1.0' }), 'utf8');
    env.store.syncToPool();
    assert.equal(JSON.parse(fs.readFileSync(poolManifestPath, 'utf8')).version, '2.1.0');
  } finally {
    env.cleanup();
  }
});

test('Audit R5: copyPluginDirSafe stages first and preserves existing destDir on copy failure', () => {
  const env = makeTempEnv();
  try {
    const destDir = path.join(env.root, 'copy-dest', 'my-plugin');
    env.createPlugin(path.dirname(destDir), 'my-plugin', { name: 'my-plugin', version: '1.0.0' });
    fs.writeFileSync(path.join(destDir, 'old-stale.txt'), 'old-data', 'utf8');

    // Failing source must leave existing destDir 100% untouched
    const missingSrc = path.join(env.root, 'does-not-exist-src');
    assert.throws(() => copyPluginDirSafe(missingSrc, destDir));
    assert.equal(JSON.parse(fs.readFileSync(path.join(destDir, 'plugin.json'), 'utf8')).version, '1.0.0');
    assert.equal(fs.readFileSync(path.join(destDir, 'old-stale.txt'), 'utf8'), 'old-data');

    // Successful replacement swaps cleanly, removes stale files, and leaves zero staging/backup leftovers
    const srcV2 = path.join(env.root, 'copy-src-v2', 'my-plugin');
    env.createPlugin(path.dirname(srcV2), 'my-plugin', { name: 'my-plugin', version: '2.0.0' });
    copyPluginDirSafe(srcV2, destDir);

    assert.equal(JSON.parse(fs.readFileSync(path.join(destDir, 'plugin.json'), 'utf8')).version, '2.0.0');
    assert.equal(fs.existsSync(path.join(destDir, 'old-stale.txt')), false);
    const parentEntries = fs.readdirSync(path.dirname(destDir));
    assert.deepEqual(parentEntries, ['my-plugin']);
  } finally {
    env.cleanup();
  }
});

test('Audit R5: unified custom-pool ownership protects unmanaged folders even without marker across sync, disable, delete, and migration', () => {
  const env = makeTempEnv();
  try {
    // Prepare customPoolA with pre-existing unmanaged folders and NO .agy-pm-pool.json marker
    const customPoolA = path.join(env.root, 'custom-pool-a');
    env.createPlugin(customPoolA, 'context7', { name: 'context7', version: '9.9.9-user' });
    env.createPlugin(customPoolA, 'user-private', { name: 'user-private', version: '1.0.0' });

    // Point state directly at markerless customPoolA and test sync + disable + delete
    env.stateStore.updateSettings({ poolDir: customPoolA });
    assert.equal(readPoolMarker(customPoolA), null);

    // 1. Disable global on markerless custom pool MUST refuse overwriting unmanaged context7
    assert.throws(() => env.store.setGlobalEnabled('context7', false), /unmanaged folder/i);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(customPoolA, 'context7', 'plugin.json'), 'utf8')).version,
      '9.9.9-user'
    );

    // 2. syncToPool MUST NOT overwrite or claim unmanaged context7 / user-private, while managing notion
    env.store.syncToPool();
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(customPoolA, 'context7', 'plugin.json'), 'utf8')).version,
      '9.9.9-user'
    );
    const markerA = readPoolMarker(customPoolA);
    assert.deepEqual(markerA.managedPlugins, ['notion']);

    // 3. deletePluginFromPool MUST refuse deleting unmanaged folders in custom pool
    assert.throws(() => env.store.deletePluginFromPool('context7'), /unmanaged folder/i);
    assert.throws(() => env.store.deletePluginFromPool('user-private'), /unmanaged folder/i);
    assert.equal(fs.existsSync(path.join(customPoolA, 'user-private', 'plugin.json')), true);

    // 4. Migrating from customPoolA to customPoolB MUST migrate ONLY managed 'notion', NOT unmanaged folders
    const customPoolB = path.join(env.root, 'custom-pool-b');
    env.store.updateSettings({ poolDir: customPoolB });
    assert.equal(fs.existsSync(path.join(customPoolB, 'notion', 'plugin.json')), true);
    assert.equal(fs.existsSync(path.join(customPoolB, 'user-private')), false);
    const markerB = readPoolMarker(customPoolB);
    assert.ok(markerB.managedPlugins.includes('notion'));
    assert.ok(!markerB.managedPlugins.includes('user-private'));
  } finally {
    env.cleanup();
  }
});

test('Audit R5: failed pool migration does NOT persist new poolDir into state.json', () => {
  const env = makeTempEnv();
  try {
    env.store.syncToPool();
    const originalPool = env.store.poolDir;

    // Create a regular file where nextPoolDir would be so directory creation/migration fails
    const blockedPath = path.join(env.root, 'blocked-by-file');
    fs.writeFileSync(blockedPath, 'not-a-directory', 'utf8');

    assert.throws(() => env.store.updateSettings({ poolDir: blockedPath }));
    assert.equal(env.store.poolDir, originalPool);

    // Reload from disk to verify state.json was never updated to blockedPath
    const reloaded = new StateStore(
      env.basePaths.dataDir,
      env.basePaths.defaultPoolDir,
      env.basePaths.home
    );
    assert.equal(reloaded.getPoolDir(), originalPool);
  } finally {
    env.cleanup();
  }
});

test('Audit R6: clean uninstall upgrades older global and origin-project copies when pool holds v2.0.0', () => {
  const env = makeTempEnv();
  try {
    env.createPlugin(path.join(env.projectB, '.agents', 'plugins'), 'proj-older', {
      name: 'proj-older',
      version: '1.0.0',
    });
    env.store.syncToPool();

    // Pool holds v2.0.0 for both a global plugin (context7) and a project-original plugin (proj-older),
    // while global / projectB still hold v1.0.0.
    fs.writeFileSync(
      path.join(env.store.poolDir, 'context7', 'plugin.json'),
      JSON.stringify({ name: 'context7', version: '2.0.0' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(env.store.poolDir, 'proj-older', 'plugin.json'),
      JSON.stringify({ name: 'proj-older', version: '2.0.0' }),
      'utf8'
    );

    performCleanUninstall({
      basePaths: env.basePaths,
      stateStore: env.stateStore,
      store: env.store,
      selfPluginId: 'agy-projects-plugin-manager',
    });

    assert.equal(
      JSON.parse(fs.readFileSync(path.join(env.basePaths.globalPluginsDir, 'context7', 'plugin.json'), 'utf8')).version,
      '2.0.0'
    );
    assert.equal(
      JSON.parse(
        fs.readFileSync(path.join(env.projectB, '.agents', 'plugins', 'proj-older', 'plugin.json'), 'utf8')
      ).version,
      '2.0.0'
    );
  } finally {
    env.cleanup();
  }
});

test('Audit R6: AGY_PLUGIN_POOL_DIR env override is treated strictly as a custom pool (unmanaged plugins protected)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pm-envpool-'));
  try {
    const home = path.join(root, 'home');
    const customEnvPool = path.join(root, 'env-custom-pool');
    fs.mkdirSync(path.join(customEnvPool, 'user-only-plugin'), { recursive: true });
    fs.writeFileSync(
      path.join(customEnvPool, 'user-only-plugin', 'plugin.json'),
      JSON.stringify({ name: 'user-only-plugin', version: '1.0.0' }),
      'utf8'
    );

    const basePaths = resolveBasePaths({
      homeDir: home,
      env: { AGY_PLUGIN_POOL_DIR: customEnvPool },
    });
    fs.mkdirSync(basePaths.globalPluginsDir, { recursive: true });
    fs.mkdirSync(basePaths.agyProjectsDir, { recursive: true });
    fs.mkdirSync(basePaths.dataDir, { recursive: true });

    fs.mkdirSync(path.join(basePaths.globalPluginsDir, 'context7'), { recursive: true });
    fs.writeFileSync(
      path.join(basePaths.globalPluginsDir, 'context7', 'plugin.json'),
      JSON.stringify({ name: 'context7', version: '1.0.0' }),
      'utf8'
    );

    const stateStore = new StateStore(basePaths.dataDir, basePaths.defaultPoolDir, basePaths.home);
    const store = new PluginManagerStore({
      basePaths,
      stateStore,
      selfPluginId: 'agy-projects-plugin-manager',
    });

    store.syncToPool();
    const sum = performCleanUninstall({
      basePaths,
      stateStore,
      store,
      selfPluginId: 'agy-projects-plugin-manager',
    });

    // Unmanaged plugin inside AGY_PLUGIN_POOL_DIR must NOT be copied to global or deleted
    assert.equal(sum.poolLeftUnrelatedFiles, true);
    assert.equal(fs.existsSync(path.join(customEnvPool, 'user-only-plugin', 'plugin.json')), true);
    assert.equal(fs.existsSync(path.join(basePaths.globalPluginsDir, 'user-only-plugin')), false);
    // Manager-owned context7 was cleaned from pool and preserved in global
    assert.equal(fs.existsSync(path.join(customEnvPool, 'context7')), false);
    assert.equal(fs.existsSync(path.join(basePaths.globalPluginsDir, 'context7', 'plugin.json')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Audit R6: copyPluginDirSafe Windows lock fallback does NOT pre-delete old files on ENOSPC and prunes stale files on success', () => {
  const env = makeTempEnv();
  const origRename = fs.renameSync;
  const origCp = fs.cpSync;
  try {
    const destDir = path.join(env.root, 'lock-dest', 'my-plugin');
    const srcDir = path.join(env.root, 'lock-src', 'my-plugin');
    env.createPlugin(path.dirname(destDir), 'my-plugin', { name: 'my-plugin', version: '1.0.0' });
    fs.writeFileSync(path.join(destDir, 'keep-old.txt'), 'old-content', 'utf8');
    env.createPlugin(path.dirname(srcDir), 'my-plugin', { name: 'my-plugin', version: '2.0.0' });
    fs.writeFileSync(path.join(srcDir, 'new-file.txt'), 'new-content', 'utf8');

    // 1. Simulate EPERM on renameSync (Windows watcher lock) + ENOSPC during fallback cpSync
    fs.renameSync = () => {
      const e = new Error('EPERM: locked');
      e.code = 'EPERM';
      throw e;
    };
    let cpCalls = 0;
    fs.cpSync = (...args) => {
      cpCalls++;
      // Call 1 is staging copy (succeeds); Call 2 is fallback copy into destDir (simulate ENOSPC)
      if (cpCalls >= 2) {
        const e = new Error('ENOSPC: no space left');
        e.code = 'ENOSPC';
        throw e;
      }
      return origCp.apply(fs, args);
    };

    assert.throws(() => copyPluginDirSafe(srcDir, destDir), /ENOSPC/);
    // Old plugin.json and existing files MUST still exist!
    assert.equal(JSON.parse(fs.readFileSync(path.join(destDir, 'plugin.json'), 'utf8')).version, '1.0.0');
    assert.equal(fs.readFileSync(path.join(destDir, 'keep-old.txt'), 'utf8'), 'old-content');

    // 2. When fallback cpSync succeeds under EPERM lock, new files overwrite and stale files are pruned
    fs.cpSync = origCp;
    copyPluginDirSafe(srcDir, destDir);
    assert.equal(JSON.parse(fs.readFileSync(path.join(destDir, 'plugin.json'), 'utf8')).version, '2.0.0');
    assert.equal(fs.readFileSync(path.join(destDir, 'new-file.txt'), 'utf8'), 'new-content');
    assert.equal(fs.existsSync(path.join(destDir, 'keep-old.txt')), false);
  } finally {
    fs.renameSync = origRename;
    fs.cpSync = origCp;
    env.cleanup();
  }
});

test('Audit R6: partial pool migration rolls back newly created dirs so retry records full ownership cleanly', () => {
  const env = makeTempEnv();
  const origCp = fs.cpSync;
  try {
    env.store.syncToPool();
    const originalPool = env.store.poolDir;
    const nextPool = path.join(env.root, 'retry-target-pool');

    // Fail on the 2nd plugin copy during migration
    let cpCount = 0;
    fs.cpSync = (...args) => {
      cpCount++;
      if (cpCount === 2) {
        const e = new Error('EIO: simulated failure on second plugin');
        e.code = 'EIO';
        throw e;
      }
      return origCp.apply(fs, args);
    };

    assert.throws(() => env.store.updateSettings({ poolDir: nextPool }), /EIO/);
    assert.equal(env.store.poolDir, originalPool);

    // Restore fs.cpSync and retry migration -> MUST succeed and register BOTH plugins as managed
    fs.cpSync = origCp;
    env.store.updateSettings({ poolDir: nextPool });
    assert.equal(env.store.poolDir, nextPool);
    const marker = readPoolMarker(nextPool);
    assert.deepEqual(marker.managedPlugins, ['context7', 'notion']);
  } finally {
    fs.cpSync = origCp;
    env.cleanup();
  }
});

function createDirSymlinkOrSkip(t, target, linkPath) {
  try {
    fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') {
      t.skip(`OS/sandbox blocked symlink creation (${err.code})`);
      return false;
    }
    throw err;
  }
}

test('Symlink compat: symlinked global plugin is discovered, materialized in pool, safely toggled, restored, and never deletes source repo', (t) => {
  const env = makeTempEnv();
  try {
    const devRepo = path.join(env.root, 'dev-repos', 'linked-plugin');
    env.createPlugin(path.dirname(devRepo), 'linked-plugin', {
      name: 'linked-plugin',
      displayName: 'Linked Dev Plugin',
      version: '1.2.0',
    }, {
      'src/index.js': 'export const ok = true;\n',
    });

    const globalLink = path.join(env.basePaths.globalPluginsDir, 'linked-plugin');
    if (!createDirSymlinkOrSkip(t, devRepo, globalLink)) return;

    // 1. Discovery & pool sync materialize a real directory in pool (not a raw symlink)
    env.store.syncToPool();
    const snap1 = env.store.getSnapshot();
    const item = snap1.plugins.find((p) => p.dir === 'linked-plugin');
    assert.ok(item, 'symlinked plugin must be discovered');
    assert.equal(item.globalEnabled, true);
    assert.equal(item.isSymlink, true);

    const poolCopy = path.join(env.store.poolDir, 'linked-plugin');
    assert.equal(fs.existsSync(path.join(poolCopy, 'plugin.json')), true);
    assert.equal(isSymlinkPath(poolCopy), false, 'pool copy must be a real materialized directory');

    // 2. Disabling globally unlinks ONLY the symlink and leaves the source repo 100% intact
    env.store.setGlobalEnabled('linked-plugin', false);
    assert.equal(fs.existsSync(globalLink), false);
    assert.equal(isSymlinkPath(globalLink), false);
    assert.equal(
      fs.readFileSync(path.join(devRepo, 'src/index.js'), 'utf8'),
      'export const ok = true;\n',
      'original source repository must remain completely untouched'
    );

    // 3. Project enable deploys a materialized directory copy
    env.store.setProjectPluginEnabled(env.projectA, 'linked-plugin', true);
    const projCopy = path.join(env.projectA, '.agents', 'plugins', 'linked-plugin');
    assert.equal(fs.existsSync(path.join(projCopy, 'plugin.json')), true);
    assert.equal(isSymlinkPath(projCopy), false);

    // 4. Re-enabling globally restores the symlink back to devRepo
    env.store.setGlobalEnabled('linked-plugin', true);
    assert.equal(isSymlinkPath(globalLink), true, 're-enabling global should restore original symlink');
    assert.equal(fs.realpathSync(globalLink), fs.realpathSync(devRepo));
    assert.equal(fs.existsSync(projCopy), false);

    // 5. Disabling globally + Clean Uninstall restores the symlink losslessly
    env.store.setGlobalEnabled('linked-plugin', false);
    const sum = performCleanUninstall({
      basePaths: env.basePaths,
      stateStore: env.stateStore,
      store: env.store,
      selfPluginId: 'agy-projects-plugin-manager',
    });
    assert.ok(sum.restoredToGlobal.includes('linked-plugin'));
    assert.equal(isSymlinkPath(globalLink), true, 'clean uninstall should restore original symlink');
    assert.equal(fs.realpathSync(globalLink), fs.realpathSync(devRepo));
  } finally {
    env.cleanup();
  }
});

test('Symlink compat: deletePluginFromPool, dangling symlinks, missing target fallback, and user project symlinks are safe', (t) => {
  const env = makeTempEnv();
  try {
    const devRepoA = path.join(env.root, 'dev-repos', 'sym-delete');
    const devRepoB = path.join(env.root, 'dev-repos', 'sym-vanish');
    const devRepoProj = path.join(env.root, 'dev-repos', 'sym-proj-manual');
    env.createPlugin(path.dirname(devRepoA), 'sym-delete', { name: 'sym-delete', version: '1.0.0' });
    env.createPlugin(path.dirname(devRepoB), 'sym-vanish', { name: 'sym-vanish', version: '1.0.0' });
    env.createPlugin(path.dirname(devRepoProj), 'sym-proj-manual', { name: 'sym-proj-manual', version: '1.0.0' });

    const linkA = path.join(env.basePaths.globalPluginsDir, 'sym-delete');
    const linkB = path.join(env.basePaths.globalPluginsDir, 'sym-vanish');
    if (!createDirSymlinkOrSkip(t, devRepoA, linkA)) return;
    if (!createDirSymlinkOrSkip(t, devRepoB, linkB)) return;

    // Dangling symlink in globalPluginsDir must not crash discovery and must unlink cleanly
    const tempGone = path.join(env.root, 'temp-gone');
    fs.mkdirSync(tempGone, { recursive: true });
    const danglingLink = path.join(env.basePaths.globalPluginsDir, 'dangling-plugin');
    if (!createDirSymlinkOrSkip(t, tempGone, danglingLink)) return;
    fs.rmSync(tempGone, { recursive: true, force: true });

    env.store.syncToPool();
    const snap = env.store.getSnapshot();
    assert.ok(!snap.plugins.some((p) => p.dir === 'dangling-plugin'));
    removePluginDirSafe(danglingLink);
    assert.equal(isSymlinkPath(danglingLink), false);

    // 1. deletePluginFromPool removes ONLY symlink + pool copy, NEVER devRepoA
    env.store.deletePluginFromPool('sym-delete');
    assert.equal(isSymlinkPath(linkA), false);
    assert.equal(fs.existsSync(path.join(env.store.poolDir, 'sym-delete')), false);
    assert.equal(fs.existsSync(path.join(devRepoA, 'plugin.json')), true);

    // 2. If original symlink target vanishes while parked, re-enabling globally falls back to pool copy
    env.store.setGlobalEnabled('sym-vanish', false);
    fs.rmSync(devRepoB, { recursive: true, force: true });
    env.store.setGlobalEnabled('sym-vanish', true);
    assert.equal(isSymlinkPath(linkB), false);
    assert.equal(fs.existsSync(path.join(linkB, 'plugin.json')), true);

    // 3. Manually symlinked plugin inside <project>/.agents/plugins/ is NEVER deleted by Clean Uninstall
    const projPluginsDir = path.join(env.projectA, '.agents', 'plugins');
    fs.mkdirSync(projPluginsDir, { recursive: true });
    const projLink = path.join(projPluginsDir, 'sym-proj-manual');
    if (!createDirSymlinkOrSkip(t, devRepoProj, projLink)) return;

    performCleanUninstall({
      basePaths: env.basePaths,
      stateStore: env.stateStore,
      store: env.store,
      selfPluginId: 'agy-projects-plugin-manager',
    });
    assert.equal(isSymlinkPath(projLink), true, 'manual project symlink must be preserved');
    assert.equal(fs.existsSync(path.join(devRepoProj, 'plugin.json')), true);
  } finally {
    env.cleanup();
  }
});

test('Fingerprint exact streaming: detects edits at any offset in large binaries and deep node_modules without skipping backups', () => {
  const env = makeTempEnv();
  try {
    const dirA = path.join(env.root, 'fp-a');
    const dirB = path.join(env.root, 'fp-b');
    fs.mkdirSync(dirA, { recursive: true });

    fs.writeFileSync(path.join(dirA, 'plugin.json'), JSON.stringify({ name: 'heavy', version: '1.0.0' }));
    fs.writeFileSync(path.join(dirA, 'local.cfg'), 'mode=prod\n');

    const bigBuf = Buffer.alloc(3 * 1024 * 1024, 0x41);
    fs.writeFileSync(path.join(dirA, 'model.bin'), bigBuf);

    fs.mkdirSync(path.join(dirA, 'node_modules', '@scope', 'sdk', 'dist', 'deep'), { recursive: true });
    fs.writeFileSync(
      path.join(dirA, 'node_modules', '@scope', 'sdk', 'package.json'),
      JSON.stringify({ name: '@scope/sdk', version: '1.0.0' })
    );
    for (let i = 0; i < 300; i++) {
      fs.writeFileSync(
        path.join(dirA, 'node_modules', '@scope', 'sdk', 'dist', 'deep', `f-${i}.js`),
        `export const n = ${i};\n`
      );
    }

    copyPluginDirSafe(dirA, dirB);

    const fpA = computeDirFingerprint(dirA);
    const fpB = computeDirFingerprint(dirB);
    assert.ok(fpA.length === 64, 'should return SHA-256 hex digest');
    assert.equal(fpA, fpB, 'identical heavy directories must produce identical fingerprints');

    // 1. Editing 1 byte at an arbitrary non-head/mid/tail offset (700 KB) of a 3 MB binary MUST change fingerprint
    const fd = fs.openSync(path.join(dirB, 'model.bin'), 'r+');
    try {
      fs.writeSync(fd, Buffer.from([0x42]), 0, 1, 700 * 1024);
    } finally {
      fs.closeSync(fd);
    }
    assert.notEqual(computeDirFingerprint(dirA), computeDirFingerprint(dirB));
    fs.writeFileSync(path.join(dirB, 'model.bin'), bigBuf);
    assert.equal(computeDirFingerprint(dirA), computeDirFingerprint(dirB));

    // 2. Editing a deep nested file inside node_modules MUST change fingerprint (zero false negatives)
    const deepFile = path.join(dirB, 'node_modules', '@scope', 'sdk', 'dist', 'deep', 'f-42.js');
    fs.writeFileSync(deepFile, 'export const n = 999;\n');
    assert.notEqual(computeDirFingerprint(dirA), computeDirFingerprint(dirB));
  } finally {
    env.cleanup();
  }
});

test('Audit R7: assertSafePoolDir blocks dataDir/ancestor overlaps and setProjectPluginEnabled rejects regular files', () => {
  const env = makeTempEnv();
  try {
    assert.throws(() => assertSafePoolDir(env.basePaths.dataDir, env.basePaths));
    assert.throws(() => assertSafePoolDir(path.join(env.basePaths.dataDir, 'sub'), env.basePaths));
    assert.throws(() =>
      assertSafePoolDir(path.join(env.basePaths.globalPluginsDir, 'nested'), env.basePaths)
    );
    assert.throws(() => assertSafePoolDir(env.root, env.basePaths));

    env.store.syncToPool();
    env.store.setGlobalEnabled('context7', false);
    const notADir = path.join(env.root, 'plain-file.txt');
    fs.writeFileSync(notADir, 'hello', 'utf8');
    assert.throws(
      () => env.store.setProjectPluginEnabled(notADir, 'context7', true),
      /项目目录不存在|Project directory does not exist/
    );
  } finally {
    env.cleanup();
  }
});

test('P1 Fix #1: Two concurrent manager instances NEVER delete a parked plugin copy from pool', () => {
  const env = makeTempEnv();
  try {
    // Instance A syncs first
    env.store.syncToPool();

    // Instance B starts with its own StateStore + PluginManagerStore sharing the same disk paths
    const stateB = new StateStore(
      env.basePaths.dataDir,
      env.basePaths.defaultPoolDir,
      env.basePaths.home
    );
    const storeB = new PluginManagerStore({
      basePaths: env.basePaths,
      stateStore: stateB,
      selfPluginId: 'agy-projects-plugin-manager',
    });
    storeB.syncToPool();
    // Both instances currently hold knownGlobalPlugins = ['context7', 'notion'] in memory
    assert.ok(stateB.isKnownGlobal('context7'));

    // Instance A disables context7 globally (parks it in pool and removes global copy)
    env.store.setGlobalEnabled('context7', false);
    assert.equal(fs.existsSync(path.join(env.basePaths.globalPluginsDir, 'context7')), false);
    assert.equal(fs.existsSync(path.join(env.store.poolDir, 'context7', 'plugin.json')), true);

    // Instance B wakes up from watcher with stale in-memory state and runs syncToPool()
    // MUST reload state.json under process lock, see parkedPlugins, and KEEP pool/context7 intact!
    storeB.syncToPool();
    assert.equal(
      fs.existsSync(path.join(env.store.poolDir, 'context7', 'plugin.json')),
      true,
      'second instance must never delete parked plugin from pool'
    );
    const snapB = storeB.getSnapshot();
    assert.ok(snapB.plugins.some((p) => p.dir === 'context7'));
  } finally {
    env.cleanup();
  }
});

test('P1 Fix #2: Disabling a global plugin preserves deep nested file edits even with identical semver and unchanged top-level mtime', () => {
  const env = makeTempEnv();
  try {
    env.store.syncToPool();

    // Edit a deep file inside globalPluginsDir/notion without changing plugin.json version or top-level mtime
    const deepSkill = path.join(env.basePaths.globalPluginsDir, 'notion', 'skills', 'notes', 'SKILL.md');
    fs.writeFileSync(deepSkill, '# Updated Deep Notes v2\n', 'utf8');
    // Force an older mtime on the deep file to prove content comparison catches it regardless of mtime
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(deepSkill, past, past);

    env.store.setGlobalEnabled('notion', false);
    const parkedSkill = path.join(env.store.poolDir, 'notion', 'skills', 'notes', 'SKILL.md');
    assert.equal(fs.readFileSync(parkedSkill, 'utf8'), '# Updated Deep Notes v2\n');
  } finally {
    env.cleanup();
  }
});

test('P1 Fix #3: Disabling a project plugin backs up arbitrary byte edits in large binaries and deep node_modules files', () => {
  const env = makeTempEnv();
  try {
    // Create a plugin with a 2.5 MB binary + nested node_modules file
    const bigData = Buffer.alloc(Math.floor(2.5 * 1024 * 1024), 0x30);
    env.createPlugin(
      env.basePaths.globalPluginsDir,
      'heavy-plugin',
      { name: 'heavy-plugin', version: '1.0.0' },
      { 'node_modules/dep/lib/inner.js': 'export const v = 1;\n' }
    );
    fs.writeFileSync(path.join(env.basePaths.globalPluginsDir, 'heavy-plugin', 'weights.bin'), bigData);

    env.store.syncToPool();
    env.store.setGlobalEnabled('heavy-plugin', false);
    env.store.setProjectPluginEnabled(env.projectA, 'heavy-plugin', true);

    // Mutate 1 byte at offset 600 KB (not head/mid/tail) of weights.bin inside Project A
    const projBin = path.join(env.projectA, '.agents', 'plugins', 'heavy-plugin', 'weights.bin');
    const fd = fs.openSync(projBin, 'r+');
    try {
      fs.writeSync(fd, Buffer.from([0x39]), 0, 1, 600 * 1024);
    } finally {
      fs.closeSync(fd);
    }

    const snap = env.store.setProjectPluginEnabled(env.projectA, 'heavy-plugin', false);
    assert.ok(Array.isArray(snap.backupsCreated) && snap.backupsCreated.length === 1);
    const backedUpBin = fs.readFileSync(path.join(snap.backupsCreated[0], 'weights.bin'));
    assert.equal(backedUpBin[600 * 1024], 0x39);
  } finally {
    env.cleanup();
  }
});

test('P1 Fix #4 & #5: Clean uninstall preserves origin project independent config AND keeps post-baseline project-private plugins out of global', () => {
  const env = makeTempEnv();
  try {
    // Project B has a pre-baseline project-only plugin with its own independent config
    env.createPlugin(
      path.join(env.projectB, '.agents', 'plugins'),
      'orig-cfg-plugin',
      { name: 'orig-cfg-plugin', version: '1.0.0' },
      { 'local-only.cfg': 'project-b-secret=true\n' }
    );
    env.store.syncToPool();

    // Simulate pool copy getting a newer mtime (same version 1.0.0) without local-only.cfg
    const poolCfg = path.join(env.store.poolDir, 'orig-cfg-plugin', 'local-only.cfg');
    fs.unlinkSync(poolCfg);
    const future = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(env.store.poolDir, 'orig-cfg-plugin', 'plugin.json'), future, future);

    // AFTER initialBaseline is already recorded, user installs a brand-new private plugin ONLY in Project B
    env.createPlugin(
      path.join(env.projectB, '.agents', 'plugins'),
      'late-private-plugin',
      { name: 'late-private-plugin', version: '1.0.0' },
      { 'secret.txt': 'private-to-beta\n' }
    );
    env.store.syncToPool();
    // Enable late-private-plugin in Project A as a managed copy
    env.store.setProjectPluginEnabled(env.projectA, 'late-private-plugin', true);

    const sum = performCleanUninstall({
      basePaths: env.basePaths,
      stateStore: env.stateStore,
      store: env.store,
      selfPluginId: 'agy-projects-plugin-manager',
    });

    // P1 #4: Project B's independent local-only.cfg MUST NOT be overwritten by same-version newer-mtime pool copy
    assert.equal(
      fs.readFileSync(path.join(env.projectB, '.agents', 'plugins', 'orig-cfg-plugin', 'local-only.cfg'), 'utf8'),
      'project-b-secret=true\n'
    );

    // P1 #5: late-private-plugin MUST stay in Project B, be cleaned from Project A, and NEVER leak to global!
    assert.equal(fs.existsSync(path.join(env.basePaths.globalPluginsDir, 'late-private-plugin')), false);
    assert.ok(!sum.restoredToGlobal.includes('late-private-plugin'));
    assert.equal(
      fs.readFileSync(path.join(env.projectB, '.agents', 'plugins', 'late-private-plugin', 'secret.txt'), 'utf8'),
      'private-to-beta\n'
    );
    assert.equal(fs.existsSync(path.join(env.projectA, '.agents', 'plugins', 'late-private-plugin')), false);
  } finally {
    env.cleanup();
  }
});

test('P1 Fix #6 & P2 Fix #1: makeTempEnv ignores host AGY_* env vars and snapshot reports full deleteImpact including hidden projects', () => {
  const prevPlugins = process.env.AGY_PLUGINS_DIR;
  const prevGemini = process.env.AGY_GEMINI_DIR;
  let env;
  try {
    process.env.AGY_PLUGINS_DIR = path.join(os.tmpdir(), 'fake-developer-real-plugins');
    process.env.AGY_GEMINI_DIR = path.join(os.tmpdir(), 'fake-developer-real-gemini');
    env = makeTempEnv();

    // P1 #6: basePaths MUST stay inside env.root, ignoring process.env.AGY_*
    assert.ok(env.basePaths.globalPluginsDir.startsWith(env.root));
    assert.ok(env.basePaths.geminiDir.startsWith(env.root));

    // P2 #1: deleteImpact includes global, visible project, AND hidden project copies
    env.store.syncToPool();
    env.store.setGlobalEnabled('context7', false);
    env.store.setProjectPluginEnabled(env.projectA, 'context7', true);
    env.store.setProjectPluginEnabled(env.projectB, 'context7', true);
    env.stateStore.removeOrHideProject(env.projectB, true);

    const snap = env.store.getSnapshot();
    const c7 = snap.plugins.find((p) => p.dir === 'context7');
    const notion = snap.plugins.find((p) => p.dir === 'notion');
    assert.deepEqual(c7.deleteImpact, { global: false, projectCount: 2, hiddenProjectCount: 1 });
    assert.deepEqual(notion.deleteImpact, { global: true, projectCount: 0, hiddenProjectCount: 0 });
  } finally {
    if (prevPlugins === undefined) delete process.env.AGY_PLUGINS_DIR;
    else process.env.AGY_PLUGINS_DIR = prevPlugins;
    if (prevGemini === undefined) delete process.env.AGY_GEMINI_DIR;
    else process.env.AGY_GEMINI_DIR = prevGemini;
    if (env) env.cleanup();
  }
});

test('P2 Fix #3: copyPluginDirSafe passes verbatimSymlinks: true and preserves internal relative symlinks verbatim', () => {
  const env = makeTempEnv();
  const origCp = fs.cpSync;
  const observedOpts = [];
  try {
    const srcPlugin = path.join(env.basePaths.globalPluginsDir, 'rel-sym-plugin');
    env.createPlugin(
      env.basePaths.globalPluginsDir,
      'rel-sym-plugin',
      { name: 'rel-sym-plugin', version: '1.0.0' },
      { 'node_modules/tool/bin/cli.js': 'console.log("ok");\n' }
    );
    const binDir = path.join(srcPlugin, 'node_modules', '.bin');
    fs.mkdirSync(binDir, { recursive: true });
    const relLink = path.join(binDir, 'tool-dir');
    let createdRelSymlink = false;
    try {
      fs.symlinkSync(path.join('..', 'tool'), relLink, 'dir');
      createdRelSymlink = true;
    } catch (err) {
      if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
    }

    fs.cpSync = (s, d, opts) => {
      observedOpts.push(opts);
      return origCp.call(fs, s, d, opts);
    };

    env.store.syncToPool();
    env.store.setGlobalEnabled('rel-sym-plugin', false);
    env.store.setProjectPluginEnabled(env.projectA, 'rel-sym-plugin', true);

    assert.ok(observedOpts.length >= 2, 'expected cpSync calls for pool and project copy');
    for (const opts of observedOpts) {
      assert.equal(opts?.dereference, false);
      assert.equal(opts?.verbatimSymlinks, true);
    }

    if (createdRelSymlink) {
      // After parking (global dir deleted), relative symlink inside project copy must still resolve inside project copy!
      const projLink = path.join(env.projectA, '.agents', 'plugins', 'rel-sym-plugin', 'node_modules', '.bin', 'tool-dir');
      assert.equal(isSymlinkPath(projLink), true);
      assert.equal(fs.readlinkSync(projLink), path.join('..', 'tool'));
      assert.equal(fs.existsSync(path.join(projLink, 'bin', 'cli.js')), true);
    }
  } finally {
    fs.cpSync = origCp;
    env.cleanup();
  }
});

test('P2 Fix #2: scripts/install-local.mjs skips deletion and preserves plugin.json when targetDir resolves to the repo itself', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pm-install-self-'));
  try {
    const repoDir = path.resolve(import.meta.dirname, '..');
    const pluginsDir = path.join(root, 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    const linkTarget = path.join(pluginsDir, 'agy-projects-plugin-manager');
    if (!createDirSymlinkOrSkip(t, repoDir, linkTarget)) return;

    const out = execFileSync(process.execPath, [path.join(repoDir, 'scripts', 'install-local.mjs')], {
      env: { ...process.env, AGY_PLUGINS_DIR: pluginsDir },
      encoding: 'utf8',
    });
    assert.match(out, /already installed in place/i);
    assert.equal(fs.existsSync(path.join(repoDir, 'plugin.json')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
