import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import {
  detectSelfPluginId,
  expandHome,
  parseCliArgs,
  resolveBasePaths,
} from './paths.mjs';
import { createTranslator } from '../shared/i18n.mjs';
import { StateStore } from './state.mjs';
import { PluginManagerStore } from './plugin-store.mjs';
import { LiveSyncWatcher } from './watcher.mjs';
import { performCleanUninstall } from './cleanup.mjs';

const APP_URI = 'ui://agy-projects-plugin-manager/app.html';
const UNINSTALL_TOKEN_TTL_MS = 5 * 60 * 1000;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function loadAppHtml() {
  const overridePath = process.env.AGY_PM_APP_HTML;
  const htmlPath = overridePath || path.join(__dirname, 'app.html');
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return '<!doctype html><html><body><p>AGY Projects Plugin Manager UI bundle missing. Run npm run build.</p></body></html>';
}

function okResult(text, structuredContent) {
  return {
    content: [{ type: 'text', text }],
    structuredContent,
  };
}

function errResult(message) {
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
    structuredContent: { error: message },
  };
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

async function main() {
  const cli = parseCliArgs();
  const basePaths = resolveBasePaths({
    dataDir: cli.dataDir,
    defaultPoolDir: cli.poolDir,
    globalPluginsDir: cli.pluginsDir,
  });
  const selfPluginId = detectSelfPluginId(PLUGIN_ROOT, basePaths.globalPluginsDir);
  const stateStore = new StateStore(basePaths.dataDir, basePaths.defaultPoolDir, basePaths.home);
  const store = new PluginManagerStore({ basePaths, stateStore, selfPluginId });

  // Server-side one-time confirmation token store for destructive uninstall cleanup
  // (protects agy CLI environments where visibility: ["app"] is ignored)
  let pendingUninstallToken = null;

  try {
    store.syncToPool();
  } catch (err) {
    console.error('[agy-projects-plugin-manager] Initial pool sync warning:', err?.message || err);
  }

  const watcher = new LiveSyncWatcher(store);
  watcher.start();

  const server = new McpServer({
    name: 'agy-projects-plugin-manager',
    version: '0.1.0',
  });

  // Register MCP App HTML resource
  registerAppResource(
    server,
    'AGY Projects Plugin Manager UI',
    APP_URI,
    {
      mimeType: RESOURCE_MIME_TYPE,
      description: 'Interactive plugin pool, global, and per-project plugin manager UI.',
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadAppHtml(),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    })
  );

  // Entrypoint tool: visible to model & Antigravity App UI entrypoints
  registerAppTool(
    server,
    'open_plugin_manager',
    {
      title: 'Plugin Manager',
      description:
        'Open the AGY Projects Plugin Manager UI to manage global and per-project Antigravity plugins via a unified local plugin pool.',
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
      _meta: {
        ui: {
          resourceUri: APP_URI,
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Plugin Manager' },
            { type: 'global', title: 'Plugin Manager' },
          ],
        },
      },
    },
    async () => {
      try {
        store.syncToPool();
        watcher.rebindWatchers();
        watcher.markSynced();
      } catch {
        // non-fatal
      }
      const snapshot = store.getSnapshot();
      return okResult(
        `Opened AGY Projects Plugin Manager (${snapshot.plugins.length} plugins in pool, ${snapshot.projects.length} projects).`,
        snapshot
      );
    }
  );

  const APP_ONLY_META = {
    ui: {
      visibility: ['app'],
    },
  };

  server.registerTool(
    'pm_poll_version',
    {
      title: 'Poll Revision',
      description: 'Return current live-sync revision counter.',
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async () => {
      watcher.reconcileIfDrifted();
      return okResult('ok', {
        revision: store.revision,
        lastSyncAt: store.lastSyncAt,
      });
    }
  );

  server.registerTool(
    'pm_get_state',
    {
      title: 'Get State',
      description: 'Get full plugin pool, global, and project state.',
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async () => okResult('ok', store.getSnapshot())
  );

  server.registerTool(
    'pm_sync_now',
    {
      title: 'Sync Pool Now',
      description: 'Immediately sync installed plugins into pool and refresh projects.',
      inputSchema: {},
      annotations: WRITE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async () => {
      try {
        store.syncToPool();
        watcher.rebindWatchers();
        watcher.markSynced();
        store.bumpRevision();
        return okResult('Synced plugin pool and project list.', store.getSnapshot());
      } catch (err) {
        return errResult(err?.message || String(err));
      }
    }
  );

  server.registerTool(
    'pm_toggle_global',
    {
      title: 'Toggle Global Plugin',
      description: 'Enable or disable a plugin globally.',
      inputSchema: {
        pluginDir: z.string().min(1),
        enabled: z.boolean(),
      },
      annotations: WRITE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async ({ pluginDir, enabled }) => {
      try {
        const snapshot = store.setGlobalEnabled(pluginDir, enabled);
        watcher.rebindWatchers();
        watcher.markSynced();
        return okResult(
          `Global plugin "${pluginDir}" ${enabled ? 'enabled' : 'disabled'}.`,
          snapshot
        );
      } catch (err) {
        return errResult(err?.message || String(err));
      }
    }
  );

  server.registerTool(
    'pm_delete_plugin',
    {
      title: 'Delete Plugin From Pool',
      description:
        'Permanently delete a plugin from the local plugin pool, global directory, and all managed projects.',
      inputSchema: {
        pluginDir: z.string().min(1),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async ({ pluginDir }) => {
      try {
        const snapshot = store.deletePluginFromPool(pluginDir);
        watcher.rebindWatchers();
        watcher.markSynced();
        return okResult(`Deleted plugin "${pluginDir}" from pool and workspaces.`, snapshot);
      } catch (err) {
        return errResult(err?.message || String(err));
      }
    }
  );

  server.registerTool(
    'pm_toggle_project_plugin',
    {
      title: 'Toggle Project Plugin',
      description: 'Enable or disable a plugin for a specific project.',
      inputSchema: {
        projectPath: z.string().min(1),
        pluginDir: z.string().min(1),
        enabled: z.boolean(),
      },
      annotations: WRITE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async ({ projectPath, pluginDir, enabled }) => {
      try {
        const snapshot = store.setProjectPluginEnabled(projectPath, pluginDir, enabled);
        watcher.rebindWatchers();
        watcher.markSynced();
        return okResult(
          `Project plugin "${pluginDir}" ${enabled ? 'enabled' : 'disabled'}.`,
          snapshot
        );
      } catch (err) {
        return errResult(err?.message || String(err));
      }
    }
  );

  server.registerTool(
    'pm_add_project',
    {
      title: 'Add Project',
      description: 'Add a project directory manually.',
      inputSchema: {
        projectPath: z.string().min(1),
        name: z.string().optional(),
      },
      annotations: WRITE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async ({ projectPath, name }) => {
      try {
        const t = createTranslator(stateStore.getResolvedLanguage());
        const candidate = path.resolve(expandHome(projectPath, basePaths.home));
        if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
          return errResult(t('errDirNotFound', { path: candidate }));
        }
        const resolved = stateStore.addCustomProject(candidate, name);
        store.syncToPool();
        watcher.rebindWatchers();
        watcher.markSynced();
        store.bumpRevision();
        return okResult(`Added project ${resolved}.`, {
          ...store.getSnapshot(),
          addedProjectPath: resolved,
        });
      } catch (err) {
        return errResult(err?.message || String(err));
      }
    }
  );

  server.registerTool(
    'pm_remove_project',
    {
      title: 'Remove Project',
      description: 'Remove a manual project or hide an auto-discovered project.',
      inputSchema: {
        projectPath: z.string().min(1),
        isAutoDiscovered: z.boolean().optional(),
      },
      annotations: WRITE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async ({ projectPath, isAutoDiscovered }) => {
      try {
        stateStore.removeOrHideProject(projectPath, Boolean(isAutoDiscovered));
        watcher.rebindWatchers();
        watcher.markSynced();
        store.bumpRevision();
        return okResult('Removed project from list.', store.getSnapshot());
      } catch (err) {
        return errResult(err?.message || String(err));
      }
    }
  );

  server.registerTool(
    'pm_unhide_all_projects',
    {
      title: 'Unhide Projects',
      description: 'Restore all hidden auto-discovered projects.',
      inputSchema: {},
      annotations: WRITE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async () => {
      stateStore.unhideAllProjects();
      watcher.rebindWatchers();
      watcher.markSynced();
      store.bumpRevision();
      return okResult('Restored hidden projects.', store.getSnapshot());
    }
  );

  server.registerTool(
    'pm_update_settings',
    {
      title: 'Update Settings',
      description: 'Update language, plugin pool directory, git exclude option, or scan roots.',
      inputSchema: {
        language: z.enum(['auto', 'zh', 'en']).optional(),
        poolDir: z.string().optional(),
        autoGitExclude: z.boolean().optional(),
        scanRoots: z.array(z.string()).optional(),
      },
      annotations: WRITE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (patch) => {
      try {
        const { snapshot } = store.updateSettings(patch);
        watcher.rebindWatchers();
        watcher.markSynced();
        return okResult('Settings updated.', snapshot);
      } catch (err) {
        return errResult(err?.message || String(err));
      }
    }
  );

  // Step 1 of two-step server-enforced uninstall confirmation (safe for agy CLI too)
  server.registerTool(
    'pm_preview_uninstall',
    {
      title: 'Preview Clean Uninstall',
      description:
        'Dry-run preview of lossless clean uninstall and issue a short-lived one-time confirmation token.',
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async () => {
      try {
        const preview = performCleanUninstall({
          basePaths,
          stateStore,
          store,
          selfPluginId,
          removeSelf: false,
          dryRun: true,
        });
        const token = crypto.randomBytes(16).toString('hex');
        pendingUninstallToken = {
          token,
          expiresAt: Date.now() + UNINSTALL_TOKEN_TTL_MS,
        };
        return okResult('Uninstall preview ready.', { preview, confirmToken: token });
      } catch (err) {
        return errResult(err?.message || String(err));
      }
    }
  );

  // Step 2: Requires the server-issued one-time confirmToken from pm_preview_uninstall
  server.registerTool(
    'pm_prepare_uninstall',
    {
      title: 'Prepare Clean Uninstall',
      description:
        'Execute lossless clean uninstall preparation after verifying the one-time confirmToken issued by pm_preview_uninstall.',
      inputSchema: {
        confirmToken: z.string().min(1),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async ({ confirmToken }) => {
      const t = createTranslator(stateStore.getResolvedLanguage());
      const tokenMatches = (() => {
        if (!pendingUninstallToken || Date.now() > pendingUninstallToken.expiresAt) return false;
        const expected = Buffer.from(pendingUninstallToken.token, 'utf8');
        const actual = Buffer.from(confirmToken, 'utf8');
        return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
      })();

      if (!tokenMatches) {
        return errResult(t('errInvalidConfirmToken'));
      }
      pendingUninstallToken = null;

      try {
        watcher.stop();
        const summary = performCleanUninstall({
          basePaths,
          stateStore,
          store,
          selfPluginId,
          removeSelf: false,
          dryRun: false,
        });
        return okResult('Clean uninstall preparation completed.', { summary });
      } catch (err) {
        watcher.start();
        return errResult(err?.message || String(err));
      }
    }
  );

  const shutdown = () => {
    watcher.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[agy-projects-plugin-manager] Fatal error:', err);
  process.exit(1);
});
