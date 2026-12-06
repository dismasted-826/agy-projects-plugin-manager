import { DEFAULT_SELF_PLUGIN_ID, resolveBasePaths } from '../src/server/paths.mjs';
import { StateStore } from '../src/server/state.mjs';
import { PluginManagerStore } from '../src/server/plugin-store.mjs';
import { performCleanUninstall } from '../src/server/cleanup.mjs';

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const keepSelf = args.has('--keep-self');

const basePaths = resolveBasePaths();
const stateStore = new StateStore(basePaths.dataDir, basePaths.defaultPoolDir, basePaths.home);
const store = new PluginManagerStore({
  basePaths,
  stateStore,
  selfPluginId: DEFAULT_SELF_PLUGIN_ID,
});

const summary = performCleanUninstall({
  basePaths,
  stateStore,
  store,
  selfPluginId: DEFAULT_SELF_PLUGIN_ID,
  removeSelf: !keepSelf,
  dryRun,
});

console.log(dryRun ? '[Dry Run] Clean uninstall preview:' : 'Clean uninstall completed:');
console.log(`  Restored to global: ${summary.restoredToGlobal.length ? summary.restoredToGlobal.join(', ') : '(none needed)'}`);
console.log(`  Cleaned projects:   ${summary.cleanedProjects.length}`);
console.log(`  Removed pool dir:   ${summary.removedPool}`);
console.log(`  Removed data dir:   ${summary.removedDataDir}`);
console.log(`  Removed plugin:     ${summary.removedSelf}`);
