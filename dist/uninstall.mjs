// src/server/paths.mjs
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
var DEFAULT_SELF_PLUGIN_ID = "agy-projects-plugin-manager";
function resolveBasePaths(options = {}) {
  const env = options.env || process.env;
  const home = options.homeDir || os.homedir();
  const geminiDir = options.geminiDir || env.AGY_GEMINI_DIR || path.join(home, ".gemini");
  const configDir = path.join(geminiDir, "config");
  const configFile = path.join(configDir, "config.json");
  const globalPluginsDir = options.globalPluginsDir || env.AGY_PLUGINS_DIR || path.join(configDir, "plugins");
  const agyProjectsDir = options.agyProjectsDir || env.AGY_PROJECTS_DIR || path.join(configDir, "projects");
  const scratchDir = options.scratchDir || env.AGY_SCRATCH_DIR || path.join(geminiDir, "antigravity", "scratch");
  const builtInPoolDir = path.join(geminiDir, "plugin-pool");
  const defaultPoolDir = options.defaultPoolDir || env.AGY_PLUGIN_POOL_DIR || builtInPoolDir;
  const dataDir = options.dataDir || env.AGY_PM_DATA_DIR || path.join(geminiDir, "antigravity", "plugin_data", DEFAULT_SELF_PLUGIN_ID);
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
    dataDir
  };
}
function expandHome(inputPath, homeDir = os.homedir()) {
  if (!inputPath || typeof inputPath !== "string") return "";
  const trimmed = inputPath.trim();
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}
function fileUriToPath(uri, platform = process.platform) {
  if (!uri || typeof uri !== "string") return null;
  if (!uri.startsWith("file://")) {
    return path.resolve(uri);
  }
  try {
    const normalizedUri = uri.replace(/^file:\/\/\/([a-zA-Z])%3[aA]/, "file:///$1:");
    if (platform === "win32") {
      try {
        return fileURLToPath(normalizedUri);
      } catch {
      }
    }
    if (platform === "win32" || /^file:\/\/\/[a-zA-Z]:/.test(normalizedUri)) {
      const stripped = decodeURIComponent(normalizedUri.replace(/^file:\/\/\//, ""));
      return stripped.replace(/\//g, platform === "win32" ? "\\" : "/");
    }
    return fileURLToPath(normalizedUri);
  } catch {
    try {
      let raw = decodeURIComponent(uri.replace(/^file:\/\//, ""));
      if (/^\/[a-zA-Z]:/.test(raw)) {
        raw = raw.slice(1);
      }
      return platform === "win32" ? raw.replace(/\//g, "\\") : raw;
    } catch {
      return null;
    }
  }
}
function normalizePathKey(p, platform = process.platform) {
  if (!p) return "";
  const resolved = path.resolve(p).replace(/[\\/]+$/, "");
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}
function isSameOrInside(candidateKey, parentKey) {
  if (!candidateKey || !parentKey) return false;
  return candidateKey === parentKey || candidateKey.startsWith(`${parentKey}${path.sep}`);
}
function assertSafePoolDir(candidatePath, basePaths2) {
  const resolved = path.resolve(expandHome(candidatePath, basePaths2.home));
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) {
    throw new Error(`Unsafe pool directory (filesystem root): ${resolved}`);
  }
  const key = normalizePathKey(resolved);
  const forbidden = [
    basePaths2.home,
    basePaths2.geminiDir,
    basePaths2.configDir,
    basePaths2.globalPluginsDir,
    basePaths2.agyProjectsDir,
    basePaths2.dataDir
  ].filter(Boolean);
  for (const dir of forbidden) {
    if (key === normalizePathKey(dir)) {
      throw new Error(`Unsafe pool directory (conflicts with system/Antigravity path): ${resolved}`);
    }
  }
  const globalKey = normalizePathKey(basePaths2.globalPluginsDir);
  if (isSameOrInside(key, globalKey)) {
    throw new Error(`Pool directory cannot be inside global plugins directory: ${resolved}`);
  }
  const dataKey = normalizePathKey(basePaths2.dataDir);
  if (isSameOrInside(key, dataKey)) {
    throw new Error(`Pool directory cannot be inside plugin data directory: ${resolved}`);
  }
  if (isSameOrInside(globalKey, key) || isSameOrInside(dataKey, key)) {
    throw new Error(`Pool directory cannot contain Antigravity plugins or data directory: ${resolved}`);
  }
  return resolved;
}

// src/server/state.mjs
import fs from "node:fs";
import path2 from "node:path";

// src/shared/i18n.mjs
function detectSystemLocale() {
  try {
    const envLocale = process?.env?.LC_ALL || process?.env?.LC_MESSAGES || process?.env?.LANG;
    if (envLocale && typeof envLocale === "string") {
      const cleaned = envLocale.split(".")[0].replace("_", "-");
      if (cleaned && cleaned.toLowerCase() !== "c" && cleaned.toLowerCase() !== "posix") {
        return cleaned;
      }
    }
  } catch {
  }
  try {
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
    if (intlLocale) return intlLocale;
  } catch {
  }
  try {
    if (typeof navigator !== "undefined" && navigator.language) {
      return navigator.language;
    }
  } catch {
  }
  return "en";
}
function resolveLanguage(languageSetting = "auto", localeHint = "") {
  if (languageSetting === "zh") return "zh";
  if (languageSetting === "en") return "en";
  const candidate = String(localeHint || detectSystemLocale() || "en").trim().toLowerCase();
  if (candidate === "zh" || candidate.startsWith("zh-") || candidate.startsWith("zh_")) {
    return "zh";
  }
  return "en";
}
var MESSAGES = {
  zh: {
    appTitle: "Plugin Manager",
    loading: "\u6B63\u5728\u52A0\u8F7D\u63D2\u4EF6\u6C60\u4E0E\u9879\u76EE\u5217\u8868...",
    initFailed: "\u521D\u59CB\u5316\u5931\u8D25\uFF1A{error}",
    liveSync: "\u5B9E\u65F6\u540C\u6B65",
    lastSyncTitle: "\u4E0A\u6B21\u540C\u6B65\uFF1A{time}",
    syncNowTitle: "\u7ACB\u5373\u540C\u6B65\u63D2\u4EF6\u6C60\u4E0E\u9879\u76EE\u5217\u8868",
    settingsTitle: "\u8BBE\u7F6E",
    searchPlaceholder: "\u641C\u7D22\u63D2\u4EF6...",
    clearSearchTitle: "\u6E05\u7A7A\u641C\u7D22",
    // Sections
    globalSectionTitle: "\u5168\u5C40\u7BA1\u7406",
    globalNoProjectHintAria: "\u5173\u4E8E\u5168\u5C40\u7BA1\u7406\u4E0E\u65E0\u9879\u76EE\u5BF9\u8BDD\u7684\u63D0\u793A",
    globalNoProjectHint: "\u6CE8\u610F\uFF1A\u5173\u95ED\u63D2\u4EF6\u7684\u5168\u5C40\u7BA1\u7406\u5E76\u6539\u4E3A\u6309\u9879\u76EE\u542F\u7528\u540E\uFF0C\u9879\u76EE\u5916\u7684\u5BF9\u8BDD\uFF08No Project\uFF09\u5C06\u65E0\u6CD5\u4F7F\u7528\u8BE5\u63D2\u4EF6\u3002\u5EFA\u8BAE\u4E13\u95E8\u65B0\u5EFA\u4E00\u4E2A\u95F2\u804A\u5BF9\u8BDD\u9879\u76EE\u6765\u627F\u63A5\u539F\u672C\u7684\u65E0\u9879\u76EE\u5BF9\u8BDD\u3002",
    projectsSectionTitle: "\u9879\u76EE\u7BA1\u7406",
    addProjectBtn: "\u6DFB\u52A0\u9879\u76EE",
    addProjectPlaceholder: "\u8F93\u5165\u9879\u76EE\u7EDD\u5BF9\u8DEF\u5F84\uFF08\u652F\u6301 ~/...\uFF09",
    confirmAddBtn: "\u6DFB\u52A0",
    enabledCount: "{count} \u542F\u7528",
    enabledCountWithLocal: "{total} \u542F\u7528 (+{local})",
    // Plugin rows
    globalBadge: "Global",
    globalLockedTooltip: "\u5DF2\u5728\u5168\u5C40\u4E2D\u542F\u7528\uFF0C\u4E0D\u53EF\u5173\u95ED",
    globalLockedAria: "\u5DF2\u5728\u5168\u5C40\u4E2D\u542F\u7528\uFF0C\u4E0D\u53EF\u5173\u95ED\uFF0C\u70B9\u51FB\u8DF3\u8F6C\u5230\u5168\u5C40\u7BA1\u7406",
    hostDisabledBadge: "\u539F\u751F\u5DF2\u505C\u7528",
    hostDisabledTooltip: "\u8BE5\u63D2\u4EF6\u5728 Antigravity \u539F\u751F\u8BBE\u7F6E\u4E2D\u88AB\u505C\u7528\uFF0C\u8BF7\u5148\u5728 Customizations \u2192 Plugins \u4E2D\u91CD\u65B0\u6253\u5F00",
    toggleGlobalAria: "\u5168\u5C40\u5207\u6362 {name}",
    toggleProjectAria: "\u5728\u9879\u76EE {project} \u4E2D\u5207\u6362 {name}",
    deletePluginTitle: "\u5F7B\u5E95\u5220\u9664\u63D2\u4EF6\uFF08\u542B\u5168\u5C40\u4E0E\u6240\u6709\u9879\u76EE\u526F\u672C\uFF09",
    deletePluginConfirmPrompt: "\u5F7B\u5E95\u5220\u9664\u300C{name}\u300D\uFF1F\u5C06\u540C\u65F6\u79FB\u9664\uFF1A{scope}",
    deleteScopePool: "\u63D2\u4EF6\u6C60",
    deleteScopeGlobal: "\u5168\u5C40\u5B89\u88C5",
    deleteScopeProjects: "{count} \u4E2A\u9879\u76EE\u526F\u672C",
    deleteScopeProjectsWithHidden: "{count} \u4E2A\u9879\u76EE\u526F\u672C\uFF08\u542B {hidden} \u4E2A\u5DF2\u9690\u85CF\u9879\u76EE\uFF09",
    deletePluginConfirm: "\u786E\u8BA4\u5220\u9664",
    deletePluginCancel: "\u53D6\u6D88",
    toastPluginDeleted: "\u5DF2\u5F7B\u5E95\u5220\u9664 {name}",
    toastPluginDeleteFailed: "\u5220\u9664\u63D2\u4EF6\u5931\u8D25",
    parkedFooterTip: "\u63D0\u793A\uFF1A\u5DF2\u5173\u95ED\u7684\u5168\u5C40\u63D2\u4EF6\u6682\u5B58\u5728\u63D2\u4EF6\u6C60\uFF08{poolDir}\uFF09\u3002\u5378\u8F7D\u672C\u7BA1\u7406\u5668\u524D\uFF0C\u8BF7\u5148\u5728\u300C\u8BBE\u7F6E \u2699 \u2192 \u5B89\u5168\u5378\u8F7D\u300D\u4E00\u952E\u8FD8\u539F\u3002",
    emptyPool: "\u63D2\u4EF6\u6C60\u6682\u65E0\u53EF\u7BA1\u7406\u63D2\u4EF6\u3002\u5B89\u88C5\u65B0\u63D2\u4EF6\u540E\u4F1A\u81EA\u52A8\u540C\u6B65\u5230\u6B64\u5217\u8868\u3002",
    emptySearch: "\u6CA1\u6709\u5339\u914D \u201C{query}\u201D \u7684\u63D2\u4EF6",
    emptyProjects: "\u6682\u672A\u53D1\u73B0\u9879\u76EE\u3002\u5728 Antigravity \u4E2D\u521B\u5EFA\u9879\u76EE\u4F1A\u81EA\u52A8\u540C\u6B65\u51FA\u73B0\uFF0C\u4E5F\u53EF\u70B9\u51FB\u53F3\u4E0A\u89D2\u201C\u6DFB\u52A0\u9879\u76EE\u201D\u3002",
    missingProjectDir: "\u9879\u76EE\u76EE\u5F55\u5728\u78C1\u76D8\u4E0A\u4E0D\u5B58\u5728\uFF0C\u65E0\u6CD5\u5199\u5165\u63D2\u4EF6\u914D\u7F6E\u3002",
    removeProjectTitle: "\u4ECE\u5217\u8868\u79FB\u9664",
    hideProjectTitle: "\u5728\u5217\u8868\u4E2D\u9690\u85CF",
    // Settings
    languageLabel: "\u754C\u9762\u8BED\u8A00",
    languageAuto: "\u8DDF\u968F\u7CFB\u7EDF",
    languageZh: "\u7B80\u4F53\u4E2D\u6587",
    languageEn: "English",
    poolDirLabel: "\u63D2\u4EF6\u6C60\u76EE\u5F55\uFF08\u7559\u7A7A\u6062\u590D\u9ED8\u8BA4\uFF1A{defaultDir}\uFF09",
    saveBtn: "\u4FDD\u5B58",
    gitExcludeLabel: "\u542F\u7528\u9879\u76EE\u63D2\u4EF6\u65F6\u81EA\u52A8\u6392\u9664 .agents/plugins/\uFF08\u5199\u5165\u672C\u5730 .git/info/exclude\uFF09",
    gitExcludeAria: "\u81EA\u52A8\u5199\u5165\u672C\u5730 Git \u6392\u9664\u89C4\u5219",
    globalPluginsDirLabel: "\u5168\u5C40\u63D2\u4EF6\u76EE\u5F55",
    agyProjectsDirLabel: "Antigravity \u9879\u76EE\u6CE8\u518C\u8868",
    unhideProjectsBtn: "\u6062\u590D {count} \u4E2A\u5DF2\u9690\u85CF\u9879\u76EE",
    // Safe Uninstall
    uninstallSectionTitle: "\u5B89\u5168\u5378\u8F7D",
    uninstallSectionDesc: "\u5728\u5378\u8F7D\u672C\u63D2\u4EF6\u524D\u4E00\u952E\u8FD8\u539F\u5168\u90E8\u63D2\u4EF6\u5E76\u6E05\u7406\u63D2\u4EF6\u6C60\u4E0E\u9879\u76EE\u6B8B\u7559\u3002",
    uninstallPrepareBtn: "\u4E00\u952E\u65E0\u635F\u5378\u8F7D\u51C6\u5907...",
    uninstallConfirmBtn: "\u786E\u8BA4\u6267\u884C\u6E05\u7406",
    uninstallCancelBtn: "\u53D6\u6D88",
    uninstallRunning: "\u6B63\u5728\u8FD8\u539F\u5E76\u6E05\u7406\u6B8B\u7559...",
    uninstallPreviewLoading: "\u6B63\u5728\u8BA1\u7B97\u5F85\u6E05\u7406\u8303\u56F4...",
    uninstallPreviewSummary: "\u9884\u8BA1\u6062\u590D {restored} \u4E2A\u63D2\u4EF6\u81F3\u5168\u5C40\u3001{projects} \u4E2A\u9879\u76EE\u6E05\u7406\uFF08\u65E0\u5173\u6587\u4EF6\u4E0E\u672C\u5730\u4FEE\u6539\u526F\u672C\u5C06\u88AB\u5B89\u5168\u4FDD\u7559\uFF09\u3002",
    uninstallPoolKeptNote: "\uFF08\u63D2\u4EF6\u6C60\u76EE\u5F55\u4E2D\u5B58\u5728\u5176\u4ED6\u65E0\u5173\u6587\u4EF6\uFF0C\u5DF2\u5B89\u5168\u4FDD\u7559\u672A\u88AB\u5220\u9664\uFF09",
    uninstallDoneTitle: "\u6E05\u7406\u5B8C\u6210\uFF0C\u53EF\u4EE5\u5B89\u5168\u5378\u8F7D",
    uninstallDoneBody: "\u5DF2\u6062\u590D {restored} \u4E2A\u63D2\u4EF6\u81F3\u5168\u5C40\uFF0C\u6E05\u7406\u4E86 {projects} \u4E2A\u9879\u76EE\u7684\u914D\u7F6E\u5E76\u79FB\u9664\u4E86\u7BA1\u7406\u5668\u6570\u636E\u3002\u73B0\u5728\u53EF\u76F4\u63A5\u524D\u5F80 Antigravity\u300C\u8BBE\u7F6E \u2192 Plugins\u300D\u70B9\u51FB\u5220\u9664\u56FE\u6807\u79FB\u9664\u672C\u63D2\u4EF6\u3002",
    uninstallFailed: "\u5378\u8F7D\u524D\u6E05\u7406\u5931\u8D25",
    noticeBackedUp: "\u68C0\u6D4B\u5230 {count} \u5904\u9879\u76EE\u672C\u5730\u4FEE\u6539/\u4E0D\u540C\u7248\u672C\uFF0C\u5DF2\u81EA\u52A8\u5907\u4EFD\u81F3\u63D2\u4EF6\u6570\u636E\u76EE\u5F55 backups/ \u9632\u6B62\u4E22\u5931",
    // Toasts
    toastGlobalEnabled: "\u5DF2\u5728\u5168\u5C40\u542F\u7528 {name}",
    toastGlobalDisabled: "\u5DF2\u5728\u5168\u5C40\u5173\u95ED {name}\uFF08\u6240\u6709\u9879\u76EE\u5747\u5DF2\u5173\u95ED\uFF09",
    toastGlobalToggleFailed: "\u5168\u5C40\u5207\u6362\u5931\u8D25",
    toastProjectToggleFailed: "\u9879\u76EE\u63D2\u4EF6\u5207\u6362\u5931\u8D25",
    toastGitExcludeSaved: "\u5DF2\u66F4\u65B0 Git \u672C\u5730\u6392\u9664\u8BBE\u7F6E",
    toastSettingsFailed: "\u4FDD\u5B58\u8BBE\u7F6E\u5931\u8D25",
    toastProjectHidden: "\u5DF2\u5728\u5217\u8868\u4E2D\u9690\u85CF\u8BE5\u9879\u76EE\uFF08\u53EF\u5728\u8BBE\u7F6E\u4E2D\u6062\u590D\uFF09",
    toastProjectRemoved: "\u5DF2\u79FB\u9664\u9879\u76EE",
    toastRemoveFailed: "\u79FB\u9664\u5931\u8D25",
    toastEnterProjectPath: "\u8BF7\u8F93\u5165\u9879\u76EE\u6587\u4EF6\u5939\u8DEF\u5F84",
    toastProjectAdded: "\u5DF2\u6DFB\u52A0\u9879\u76EE",
    toastAddProjectFailed: "\u6DFB\u52A0\u9879\u76EE\u5931\u8D25",
    toastSynced: "\u5DF2\u5B8C\u6210\u540C\u6B65",
    toastSyncFailed: "\u540C\u6B65\u5931\u8D25",
    toastPoolUpdated: "\u63D2\u4EF6\u6C60\u76EE\u5F55\u5DF2\u66F4\u65B0\u5E76\u5B8C\u6210\u540C\u6B65",
    toastPoolUpdateFailed: "\u66F4\u65B0\u63D2\u4EF6\u6C60\u76EE\u5F55\u5931\u8D25",
    toastLanguageSaved: "\u754C\u9762\u8BED\u8A00\u5DF2\u5207\u6362",
    toastUnhidden: "\u5DF2\u6062\u590D\u5168\u90E8\u9690\u85CF\u9879\u76EE",
    toastUnhideFailed: "\u6062\u590D\u5931\u8D25",
    // Server errors
    errCannotDisableSelf: "\u4E0D\u80FD\u5173\u95ED\u63D2\u4EF6\u7BA1\u7406\u5668\u672C\u4F53\u3002",
    errSelfGlobalOnly: "\u63D2\u4EF6\u7BA1\u7406\u5668\u672C\u4F53\u59CB\u7EC8\u5168\u5C40\u8FD0\u884C\uFF0C\u65E0\u9700\u5728\u5355\u4E2A\u9879\u76EE\u4E2D\u5207\u6362\u3002",
    errPoolMissing: '\u63D2\u4EF6\u6C60\u4E2D\u672A\u627E\u5230\u63D2\u4EF6 "{dir}"',
    errLockedGlobal: "\u5DF2\u5728\u5168\u5C40\u4E2D\u542F\u7528\uFF0C\u4E0D\u53EF\u5173\u95ED\uFF0C\u8BF7\u5148\u5728\u5168\u5C40\u7BA1\u7406\u4E2D\u5173\u95ED\u3002",
    errProjectMissing: "\u9879\u76EE\u76EE\u5F55\u4E0D\u5B58\u5728\uFF1A{path}",
    errDirNotFound: "\u76EE\u5F55\u4E0D\u5B58\u5728\u6216\u4E0D\u662F\u6587\u4EF6\u5939\uFF1A{path}",
    errFileLocked: '\u65E0\u6CD5\u505C\u7528 "{dir}"\uFF1A\u6587\u4EF6\uFF08{files}\uFF09\u6B63\u88AB\u8FD0\u884C\u4E2D\u7684\u8FDB\u7A0B\u5360\u7528\u3002\u8BF7\u5148\u505C\u6B62\u5BF9\u5E94 MCP \u670D\u52A1\u6216\u91CD\u542F\u5BF9\u8BDD\u540E\u91CD\u8BD5\u3002',
    errHostDisabled: '\u63D2\u4EF6 "{dir}" \u5728 Antigravity \u539F\u751F\u8BBE\u7F6E\u4E2D\u5DF2\u88AB\u505C\u7528\uFF0C\u8BF7\u5148\u5728\u539F\u751F\u7684 Customizations \u2192 Plugins \u4E2D\u91CD\u65B0\u542F\u7528\u3002',
    errInvalidConfirmToken: "\u7F3A\u5C11\u6216\u5DF2\u8FC7\u671F\u7684\u5378\u8F7D\u786E\u8BA4\u4EE4\u724C\uFF0C\u8BF7\u5148\u8C03\u7528\u9884\u89C8\u786E\u8BA4\u540E\u518D\u6267\u884C\u6E05\u7406\u3002",
    errActionFailed: "\u64CD\u4F5C\u5931\u8D25"
  },
  en: {
    appTitle: "Plugin Manager",
    loading: "Loading plugin pool and projects...",
    initFailed: "Initialization failed: {error}",
    liveSync: "Live",
    lastSyncTitle: "Last synced: {time}",
    syncNowTitle: "Sync plugin pool and projects now",
    settingsTitle: "Settings",
    searchPlaceholder: "Search plugins...",
    clearSearchTitle: "Clear search",
    // Sections
    globalSectionTitle: "Global",
    globalNoProjectHintAria: "About Global plugins and project-less chats",
    globalNoProjectHint: "Note: Plugins disabled in Global cannot be used in project-less chats (No Project). We recommend creating a dedicated casual chat project for general conversations.",
    projectsSectionTitle: "Projects",
    addProjectBtn: "Add project",
    addProjectPlaceholder: "Enter project folder path (supports ~/...)",
    confirmAddBtn: "Add",
    enabledCount: "{count} on",
    enabledCountWithLocal: "{total} on (+{local})",
    // Plugin rows
    globalBadge: "Global",
    globalLockedTooltip: "Enabled globally \u2014 cannot be disabled here",
    globalLockedAria: "Enabled globally, cannot be disabled here. Click to jump to Global section.",
    hostDisabledBadge: "Disabled in Host",
    hostDisabledTooltip: "Disabled in Antigravity native Settings. Re-enable it in Customizations \u2192 Plugins first.",
    toggleGlobalAria: "Toggle {name} globally",
    toggleProjectAria: "Toggle {name} for project {project}",
    deletePluginTitle: "Delete permanently (pool, global & all projects)",
    deletePluginConfirmPrompt: 'Delete "{name}"? Removes: {scope}',
    deleteScopePool: "Plugin pool",
    deleteScopeGlobal: "Global install",
    deleteScopeProjects: "{count} project copy(ies)",
    deleteScopeProjectsWithHidden: "{count} project copy(ies) (incl. {hidden} hidden)",
    deletePluginConfirm: "Confirm delete",
    deletePluginCancel: "Cancel",
    toastPluginDeleted: "Removed {name} permanently",
    toastPluginDeleteFailed: "Failed to delete plugin",
    parkedFooterTip: "Tip: Parked global plugins live in {poolDir}. Run Settings \u2699 \u2192 Clean Uninstall before removing this manager.",
    emptyPool: "No plugins in pool yet. Newly installed plugins sync here automatically.",
    emptySearch: 'No plugins match "{query}"',
    emptyProjects: 'No projects found yet. Projects created in Antigravity appear automatically, or click "Add project".',
    missingProjectDir: "Project folder does not exist on disk.",
    removeProjectTitle: "Remove from list",
    hideProjectTitle: "Hide from list",
    // Settings
    languageLabel: "Language",
    languageAuto: "System Default",
    languageZh: "\u7B80\u4F53\u4E2D\u6587",
    languageEn: "English",
    poolDirLabel: "Plugin pool directory (leave empty for default: {defaultDir})",
    saveBtn: "Save",
    gitExcludeLabel: "Auto-exclude .agents/plugins/ in local .git/info/exclude",
    gitExcludeAria: "Auto-exclude project plugins from git",
    globalPluginsDirLabel: "Global plugins directory",
    agyProjectsDirLabel: "Antigravity projects registry",
    unhideProjectsBtn: "Restore {count} hidden project(s)",
    // Safe Uninstall
    uninstallSectionTitle: "Clean Uninstall",
    uninstallSectionDesc: "Restore all plugins and clean up local pool & project leftovers before uninstalling.",
    uninstallPrepareBtn: "Prepare lossless uninstall...",
    uninstallConfirmBtn: "Run cleanup now",
    uninstallCancelBtn: "Cancel",
    uninstallRunning: "Restoring and cleaning up...",
    uninstallPreviewLoading: "Calculating cleanup preview...",
    uninstallPreviewSummary: "Will restore {restored} plugin(s) to global and clean {projects} project(s) (unrelated files and modified project copies are preserved safely).",
    uninstallPoolKeptNote: " (Unrelated files in the custom pool folder were preserved untouched.)",
    uninstallDoneTitle: "Cleanup complete \u2014 ready to uninstall",
    uninstallDoneBody: "Restored {restored} plugin(s) to global, cleaned {projects} project(s), and removed manager data. You can now safely click the trash icon in Antigravity Settings \u2192 Plugins.",
    uninstallFailed: "Clean uninstall preparation failed",
    noticeBackedUp: "Backed up {count} modified/divergent project plugin copy(ies) under plugin_data/backups/ to prevent data loss.",
    // Toasts
    toastGlobalEnabled: "Enabled {name} globally",
    toastGlobalDisabled: "Disabled {name} globally (off across all projects)",
    toastGlobalToggleFailed: "Failed to toggle global plugin",
    toastProjectToggleFailed: "Failed to toggle project plugin",
    toastGitExcludeSaved: "Git exclude setting saved",
    toastSettingsFailed: "Failed to save settings",
    toastProjectHidden: "Project hidden (restore anytime in Settings)",
    toastProjectRemoved: "Project removed",
    toastRemoveFailed: "Failed to remove project",
    toastEnterProjectPath: "Please enter a project directory path",
    toastProjectAdded: "Project added",
    toastAddProjectFailed: "Failed to add project",
    toastSynced: "Synced plugin pool and projects",
    toastSyncFailed: "Sync failed",
    toastPoolUpdated: "Plugin pool directory updated and synced",
    toastPoolUpdateFailed: "Failed to update plugin pool directory",
    toastLanguageSaved: "Language updated",
    toastUnhidden: "Restored all hidden projects",
    toastUnhideFailed: "Failed to restore hidden projects",
    // Server errors
    errCannotDisableSelf: "Cannot disable Plugin Manager itself.",
    errSelfGlobalOnly: "Plugin Manager runs globally and cannot be toggled per project.",
    errPoolMissing: 'Plugin "{dir}" was not found in the plugin pool.',
    errLockedGlobal: "Enabled globally \u2014 disable it in Global management first.",
    errProjectMissing: "Project directory does not exist: {path}",
    errDirNotFound: "Directory does not exist: {path}",
    errFileLocked: 'Cannot disable "{dir}": file(s) ({files}) are locked by a running process. Stop its MCP server or restart the session and retry.',
    errHostDisabled: 'Plugin "{dir}" is disabled in Antigravity native settings. Re-enable it in Customizations \u2192 Plugins first.',
    errInvalidConfirmToken: "Missing or expired uninstall confirmation token. Preview uninstall before confirming.",
    errActionFailed: "Operation failed"
  }
};
function createTranslator(lang) {
  const resolved = lang === "zh" ? "zh" : "en";
  const dict = MESSAGES[resolved] || MESSAGES.en;
  return function t(key, vars = {}) {
    let text = dict[key] ?? MESSAGES.en[key] ?? key;
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v ?? ""));
    }
    return text;
  };
}

// src/server/state.mjs
var VALID_LANGUAGES = /* @__PURE__ */ new Set(["auto", "zh", "en"]);
var DEFAULT_STATE = {
  language: "auto",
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
  symlinkOrigins: {}
};
var StateStore = class {
  constructor(dataDir, defaultPoolDir, homeDir) {
    this.dataDir = dataDir;
    this.defaultPoolDir = defaultPoolDir;
    this.homeDir = homeDir;
    this.stateFile = path2.join(dataDir, "state.json");
    this.state = { ...DEFAULT_STATE };
    this.load();
  }
  load() {
    try {
      if (fs.existsSync(this.stateFile)) {
        const raw = fs.readFileSync(this.stateFile, "utf8");
        const parsed = JSON.parse(raw);
        this.state = {
          language: VALID_LANGUAGES.has(parsed.language) ? parsed.language : "auto",
          poolDir: typeof parsed.poolDir === "string" && parsed.poolDir.trim() ? parsed.poolDir.trim() : null,
          autoGitExclude: parsed.autoGitExclude !== false,
          customProjects: Array.isArray(parsed.customProjects) ? parsed.customProjects : [],
          hiddenProjects: Array.isArray(parsed.hiddenProjects) ? parsed.hiddenProjects : [],
          scanRoots: Array.isArray(parsed.scanRoots) ? parsed.scanRoots : [],
          initialBaseline: parsed.initialBaseline && typeof parsed.initialBaseline === "object" ? parsed.initialBaseline : null,
          deployedHashes: parsed.deployedHashes && typeof parsed.deployedHashes === "object" ? parsed.deployedHashes : {},
          knownGlobalPlugins: Array.isArray(parsed.knownGlobalPlugins) ? parsed.knownGlobalPlugins : [],
          parkedPlugins: Array.isArray(parsed.parkedPlugins) ? parsed.parkedPlugins : [],
          projectOnlyOrigins: parsed.projectOnlyOrigins && typeof parsed.projectOnlyOrigins === "object" ? parsed.projectOnlyOrigins : {},
          symlinkOrigins: parsed.symlinkOrigins && typeof parsed.symlinkOrigins === "object" ? parsed.symlinkOrigins : {}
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
    fs.writeFileSync(tmpFile, JSON.stringify(this.state, null, 2), "utf8");
    fs.renameSync(tmpFile, this.stateFile);
  }
  getPoolDir() {
    if (this.state.poolDir) {
      return path2.resolve(expandHome(this.state.poolDir, this.homeDir));
    }
    return this.defaultPoolDir;
  }
  getResolvedLanguage(localeHint = "") {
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
      hiddenCount: this.state.hiddenProjects.length
    };
  }
  recordInitialBaselineIfMissing({ globalPlugins, projectPluginsByPath }) {
    if (this.state.initialBaseline) return false;
    this.state.initialBaseline = {
      recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
      globalPlugins: [...globalPlugins],
      projectPlugins: projectPluginsByPath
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
    if (!this.state.projectOnlyOrigins || typeof this.state.projectOnlyOrigins !== "object") {
      this.state.projectOnlyOrigins = {};
    }
    const resolved = path2.resolve(projectPath);
    const key = normalizePathKey(resolved);
    const existing = Array.isArray(this.state.projectOnlyOrigins[pluginDir]) ? this.state.projectOnlyOrigins[pluginDir] : [];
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
    if (!this.state.symlinkOrigins || typeof this.state.symlinkOrigins !== "object") {
      this.state.symlinkOrigins = {};
    }
    const prev = this.state.symlinkOrigins[pluginDir];
    const nextResolved = resolvedTarget || target;
    if (prev && prev.target === target && prev.resolvedTarget === nextResolved) {
      return;
    }
    this.state.symlinkOrigins[pluginDir] = {
      target,
      resolvedTarget: nextResolved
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
    if (patch.language !== void 0 && VALID_LANGUAGES.has(patch.language)) {
      this.state.language = patch.language;
    }
    if (patch.poolDir !== void 0) {
      const val = typeof patch.poolDir === "string" ? patch.poolDir.trim() : "";
      this.state.poolDir = val || null;
    }
    if (typeof patch.autoGitExclude === "boolean") {
      this.state.autoGitExclude = patch.autoGitExclude;
    }
    if (Array.isArray(patch.scanRoots)) {
      const cleaned = [];
      const seen = /* @__PURE__ */ new Set();
      for (const r of patch.scanRoots) {
        if (typeof r !== "string" || !r.trim()) continue;
        const resolved = path2.resolve(expandHome(r, this.homeDir));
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
    const resolved = path2.resolve(expandHome(projectPath, this.homeDir));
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
        name: name && name.trim() || path2.basename(resolved)
      });
    }
    this.save();
    return resolved;
  }
  removeOrHideProject(projectPath, isAutoDiscovered) {
    const resolved = path2.resolve(expandHome(projectPath, this.homeDir));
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
};

// src/server/plugin-store.mjs
import crypto from "node:crypto";
import fs4 from "node:fs";
import path5 from "node:path";

// src/server/project-discovery.mjs
import fs2 from "node:fs";
import path3 from "node:path";
function parseJsonSafe(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
function discoverAntigravityProjects(agyProjectsDir) {
  const found = [];
  if (!agyProjectsDir || !fs2.existsSync(agyProjectsDir)) return found;
  let entries;
  try {
    entries = fs2.readdirSync(agyProjectsDir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const fullPath = path3.join(agyProjectsDir, entry.name);
    let data;
    try {
      data = parseJsonSafe(fs2.readFileSync(fullPath, "utf8"));
    } catch {
      continue;
    }
    if (!data || typeof data !== "object") continue;
    if (data.sidecar) continue;
    const resources = data.projectResources?.resources;
    if (!Array.isArray(resources) || resources.length === 0) continue;
    for (const res of resources) {
      if (!res?.folderUri) continue;
      const localPath = fileUriToPath(res.folderUri);
      if (!localPath) continue;
      const resolved = path3.resolve(localPath);
      found.push({
        id: data.id || entry.name.replace(/\.json$/, ""),
        name: data.name || path3.basename(resolved),
        path: resolved,
        source: "antigravity",
        exists: fs2.existsSync(resolved)
      });
    }
  }
  return found;
}
function scanDirectoryForProjects(rootDir, source) {
  const found = [];
  if (!rootDir || !fs2.existsSync(rootDir)) return found;
  let entries;
  try {
    entries = fs2.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
    const fullPath = path3.join(rootDir, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = fs2.statSync(fullPath).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;
    const hasGit = fs2.existsSync(path3.join(fullPath, ".git"));
    const hasAgents = fs2.existsSync(path3.join(fullPath, ".agents"));
    const hasPkg = fs2.existsSync(path3.join(fullPath, "package.json"));
    if (!hasGit && !hasAgents && !hasPkg) continue;
    found.push({
      id: `${source}:${normalizePathKey(fullPath)}`,
      name: entry.name,
      path: path3.resolve(fullPath),
      source,
      exists: true
    });
  }
  return found;
}
function discoverAllProjects({ agyProjectsDir, stateStore: stateStore2, includeHidden = false }) {
  const byKey = /* @__PURE__ */ new Map();
  const register = (item) => {
    const key = normalizePathKey(item.path);
    if (!key) return;
    if (!includeHidden && stateStore2.isHidden(item.path)) return;
    if (!byKey.has(key)) {
      byKey.set(key, { ...item, key });
    }
  };
  for (const p of discoverAntigravityProjects(agyProjectsDir)) {
    register(p);
  }
  for (const cp of stateStore2.state.customProjects || []) {
    const resolved = path3.resolve(cp.path);
    register({
      id: `manual:${normalizePathKey(resolved)}`,
      name: cp.name || path3.basename(resolved),
      path: resolved,
      source: "manual",
      exists: fs2.existsSync(resolved)
    });
  }
  for (const root of stateStore2.state.scanRoots || []) {
    for (const p of scanDirectoryForProjects(root, "scanned")) {
      register(p);
    }
  }
  if (includeHidden) {
    for (const hp of stateStore2.state.hiddenProjects || []) {
      const resolved = path3.resolve(hp);
      register({
        id: `hidden:${normalizePathKey(resolved)}`,
        name: path3.basename(resolved),
        path: resolved,
        source: "hidden",
        exists: fs2.existsSync(resolved)
      });
    }
  }
  const order = { antigravity: 0, manual: 1, scanned: 2, hidden: 3 };
  return Array.from(byKey.values()).sort((a, b) => {
    const oa = order[a.source] ?? 9;
    const ob = order[b.source] ?? 9;
    if (oa !== ob) return oa - ob;
    return a.name.localeCompare(b.name, void 0, { sensitivity: "base" });
  });
}

// src/server/cleanup.mjs
import fs3 from "node:fs";
import path4 from "node:path";
var GIT_EXCLUDE_MARKER = "# Managed by agy-projects-plugin-manager";
var GIT_EXCLUDE_RULE = ".agents/plugins/";
function resolveGitExcludeFile(projectPath) {
  const gitEntry = path4.join(projectPath, ".git");
  try {
    if (!fs3.existsSync(gitEntry)) return null;
    const st = fs3.statSync(gitEntry);
    if (st.isDirectory()) {
      return path4.join(gitEntry, "info", "exclude");
    }
    if (st.isFile()) {
      const content = fs3.readFileSync(gitEntry, "utf8");
      const match = content.match(/^gitdir:\s*(.+)$/im);
      if (!match) return null;
      const rawGitDir = match[1].trim();
      const resolvedGitDir = path4.isAbsolute(rawGitDir) ? rawGitDir : path4.resolve(projectPath, rawGitDir);
      const commonDirFile = path4.join(resolvedGitDir, "commondir");
      if (fs3.existsSync(commonDirFile)) {
        const rawCommon = fs3.readFileSync(commonDirFile, "utf8").trim();
        if (rawCommon) {
          const resolvedCommon = path4.isAbsolute(rawCommon) ? rawCommon : path4.resolve(resolvedGitDir, rawCommon);
          return path4.join(resolvedCommon, "info", "exclude");
        }
      }
      return path4.join(resolvedGitDir, "info", "exclude");
    }
  } catch {
    return null;
  }
  return null;
}
function removeGitLocalExclude(projectPath) {
  const excludeFile = resolveGitExcludeFile(projectPath);
  try {
    if (!excludeFile || !fs3.existsSync(excludeFile)) return false;
    const raw = fs3.readFileSync(excludeFile, "utf8");
    if (!raw.includes(GIT_EXCLUDE_MARKER)) return false;
    const eol = raw.includes("\r\n") ? "\r\n" : "\n";
    const lines = raw.split(/\r?\n/);
    const next = [];
    let removed = false;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim() === GIT_EXCLUDE_MARKER) {
        removed = true;
        if (i + 1 < lines.length && lines[i + 1].trim() === GIT_EXCLUDE_RULE) {
          i++;
        }
        if (next.length > 0 && next[next.length - 1].trim() === "") {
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
    fs3.writeFileSync(excludeFile, output, "utf8");
    return true;
  } catch {
    return false;
  }
}
function cleanupEmptyAgentsDirs(projectPath) {
  let removedPluginsDir = false;
  let removedAgentsDir = false;
  const agentsDir = path4.join(projectPath, ".agents");
  const pluginsDir = path4.join(agentsDir, "plugins");
  try {
    if (fs3.existsSync(pluginsDir) && fs3.readdirSync(pluginsDir).length === 0) {
      fs3.rmdirSync(pluginsDir);
      removedPluginsDir = true;
    }
  } catch {
  }
  try {
    if (fs3.existsSync(agentsDir) && fs3.readdirSync(agentsDir).length === 0) {
      fs3.rmdirSync(agentsDir);
      removedAgentsDir = true;
    }
  } catch {
  }
  return { removedPluginsDir, removedAgentsDir };
}
function collectAllKnownProjects({ basePaths: basePaths2, stateStore: stateStore2 }) {
  const byKey = /* @__PURE__ */ new Map();
  const add = (p) => {
    if (!p) return;
    const resolved = path4.resolve(p);
    const key = normalizePathKey(resolved);
    if (!byKey.has(key)) {
      byKey.set(key, { path: resolved, key, exists: fs3.existsSync(resolved) });
    }
  };
  for (const p of discoverAntigravityProjects(basePaths2.agyProjectsDir)) {
    add(p.path);
  }
  for (const cp of stateStore2.state.customProjects || []) {
    add(cp.path);
  }
  for (const hp of stateStore2.state.hiddenProjects || []) {
    add(hp);
  }
  for (const root of stateStore2.state.scanRoots || []) {
    if (!root || !fs3.existsSync(root)) continue;
    try {
      for (const e of fs3.readdirSync(root, { withFileTypes: true })) {
        const candidate = path4.join(root, e.name);
        if (!e.name.startsWith(".") && isDirectoryEntry(candidate, e)) {
          add(candidate);
        }
      }
    } catch {
    }
  }
  return Array.from(byKey.values());
}
function isManagedUnmodifiedProjectCopy({ projectPath, pluginDir, poolPath, stateStore: stateStore2 }) {
  const projTarget = path4.join(projectPath, ".agents", "plugins", pluginDir);
  if (isSymlinkPath(projTarget)) return false;
  if (!fs3.existsSync(projTarget)) return false;
  const currentHash = computeDirFingerprint(projTarget);
  const deployedHash = stateStore2.getDeployedHash(projectPath, pluginDir);
  if (deployedHash && currentHash === deployedHash) return true;
  if (poolPath && fs3.existsSync(poolPath)) {
    const poolHash = computeDirFingerprint(poolPath);
    if (currentHash === poolHash) return true;
  }
  return false;
}
function performCleanUninstall({
  basePaths: basePaths2,
  stateStore: stateStore2,
  store: store2,
  selfPluginId,
  removeSelf = false,
  dryRun: dryRun2 = false
}) {
  const summary2 = {
    dryRun: dryRun2,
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
    removedSelf: false
  };
  const run = () => {
    const poolDir = stateStore2.getPoolDir();
    const globalPluginsDir = basePaths2.globalPluginsDir;
    const dataDir = basePaths2.dataDir;
    const keepInPoolDirs = /* @__PURE__ */ new Set();
    const poolMarker = readPoolMarker(poolDir);
    const poolMap = store2.listPluginDirs(poolDir, { excludeSelf: true });
    const globalMap = store2.listPluginDirs(globalPluginsDir, { excludeSelf: true });
    const projects = collectAllKnownProjects({ basePaths: basePaths2, stateStore: stateStore2 });
    const builtInPoolDir = basePaths2.builtInPoolDir || basePaths2.defaultPoolDir;
    const ownedPoolDirs = getManagedPoolDirs(poolDir, poolMap.keys(), builtInPoolDir, poolMarker);
    const baseline = stateStore2.state.initialBaseline;
    const baselineGlobalSet = new Set(baseline?.globalPlugins || []);
    const projectOnlyHomesMap = /* @__PURE__ */ new Map();
    const addProjectHome = (dir, projPath) => {
      if (!dir || !projPath) return;
      const resolved = path4.resolve(projPath);
      const key = normalizePathKey(resolved);
      if (!projectOnlyHomesMap.has(dir)) projectOnlyHomesMap.set(dir, []);
      const list = projectOnlyHomesMap.get(dir);
      if (!list.some((p) => normalizePathKey(p) === key)) {
        list.push(resolved);
      }
    };
    if (baseline?.projectPlugins && typeof baseline.projectPlugins === "object") {
      for (const [projPath, dirs] of Object.entries(baseline.projectPlugins)) {
        if (!Array.isArray(dirs)) continue;
        for (const dir of dirs) {
          if (!baselineGlobalSet.has(dir)) {
            addProjectHome(dir, projPath);
          }
        }
      }
    }
    const trackedProjectOrigins = stateStore2.state.projectOnlyOrigins;
    if (trackedProjectOrigins && typeof trackedProjectOrigins === "object") {
      for (const [dir, homes] of Object.entries(trackedProjectOrigins)) {
        if (!Array.isArray(homes) || baselineGlobalSet.has(dir)) continue;
        for (const projPath of homes) {
          addProjectHome(dir, projPath);
        }
      }
    }
    for (const proj of projects) {
      if (!proj.exists) continue;
      const projMap = store2.listPluginDirs(path4.join(proj.path, ".agents", "plugins"), {
        excludeSelf: true
      });
      for (const dir of projMap.keys()) {
        if (!globalMap.has(dir) && !baselineGlobalSet.has(dir) && !stateStore2.isParked?.(dir) && !stateStore2.isKnownGlobal?.(dir) && !stateStore2.getDeployedHash(proj.path, dir)) {
          addProjectHome(dir, proj.path);
        }
      }
    }
    for (const [dir, pMeta] of poolMap.entries()) {
      if (!ownedPoolDirs.has(dir)) continue;
      const alreadyGlobal = globalMap.has(dir);
      const originalProjectHomes = projectOnlyHomesMap.get(dir) || [];
      if (originalProjectHomes.length > 0 && !baselineGlobalSet.has(dir)) {
        const gMeta = globalMap.get(dir);
        let bestSourceMeta = pMeta;
        if (gMeta && isSourceNewerThanTarget(gMeta, pMeta)) {
          bestSourceMeta = gMeta;
        }
        let restoredOrPresentInOrigin = false;
        for (const origProjPath of originalProjectHomes) {
          if (!fs3.existsSync(origProjPath)) continue;
          const target = path4.join(origProjPath, ".agents", "plugins", dir);
          if (findPluginManifest(target)) {
            if (!isSymlinkPath(target)) {
              const existingMeta = readPluginMeta(target, dir);
              const strictlyNewerSemver = Boolean(
                bestSourceMeta.version && existingMeta?.version && compareSemver(bestSourceMeta.version, existingMeta.version) > 0
              );
              if (strictlyNewerSemver) {
                summary2.restoredToProjects.push({ project: origProjPath, plugin: dir });
                if (!dryRun2) {
                  if (computeDirFingerprint(target) !== computeDirFingerprint(bestSourceMeta.fullPath)) {
                    const safeProjName = path4.basename(origProjPath).replace(/[^a-zA-Z0-9._-]/g, "_");
                    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
                    const backupDir = path4.join(
                      dataDir,
                      "backups",
                      `${safeProjName}__${dir}__${stamp}`
                    );
                    copyPluginDirSafe(target, backupDir);
                    summary2.backedUpOriginCopies.push(backupDir);
                  }
                  copyPluginDirSafe(bestSourceMeta.fullPath, target);
                }
              }
            }
            restoredOrPresentInOrigin = true;
          } else {
            summary2.restoredToProjects.push({ project: origProjPath, plugin: dir });
            if (!dryRun2) {
              copyPluginDirSafe(bestSourceMeta.fullPath, target);
            }
            restoredOrPresentInOrigin = true;
          }
        }
        if (!restoredOrPresentInOrigin) {
          keepInPoolDirs.add(dir);
          summary2.preservedSolePoolCopies.push(path4.join(poolDir, dir));
        } else if (alreadyGlobal) {
          if (!dryRun2) {
            removePluginDirSafe(path4.join(globalPluginsDir, dir));
          }
        }
      } else {
        const gMeta = globalMap.get(dir);
        const globalTarget = path4.join(globalPluginsDir, dir);
        const shouldRestore = !alreadyGlobal ? true : gMeta?.isSymlink ? Boolean(
          pMeta.version && gMeta.version && compareSemver(pMeta.version, gMeta.version) > 0
        ) : isSourceNewerThanTarget(pMeta, gMeta);
        if (shouldRestore) {
          summary2.restoredToGlobal.push(dir);
          if (!dryRun2) {
            let restoredSymlink = false;
            if (!alreadyGlobal) {
              const symOrigin = stateStore2.getSymlinkOrigin?.(dir);
              if (symOrigin?.resolvedTarget && findPluginManifest(symOrigin.resolvedTarget)) {
                const targetMeta = readPluginMeta(symOrigin.resolvedTarget, dir);
                const poolStrictlyNewer = Boolean(
                  pMeta.version && targetMeta?.version && compareSemver(pMeta.version, targetMeta.version) > 0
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
    for (const proj of projects) {
      if (!proj.exists) continue;
      const projPluginsDir = path4.join(proj.path, ".agents", "plugins");
      let touchedProject = false;
      let keptAnyPlugin = false;
      if (fs3.existsSync(projPluginsDir)) {
        const projMap = store2.listPluginDirs(projPluginsDir, { excludeSelf: true });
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
          const isManagedCopy = ownedPoolDirs.has(dir) && isManagedUnmodifiedProjectCopy({
            projectPath: proj.path,
            pluginDir: dir,
            poolPath,
            stateStore: stateStore2
          });
          if (isManagedCopy) {
            touchedProject = true;
            if (!dryRun2) {
              removePluginDirSafe(path4.join(projPluginsDir, dir));
            }
          } else {
            keptAnyPlugin = true;
            if (ownedPoolDirs.has(dir)) {
              summary2.preservedDivergentCopies.push({ project: proj.path, plugin: dir });
            }
          }
        }
        if (!dryRun2) {
          sweepEmptySkeletons(projPluginsDir, selfPluginId);
          cleanupEmptyAgentsDirs(proj.path);
        }
      }
      if (!keptAnyPlugin) {
        if (!dryRun2) {
          if (removeGitLocalExclude(proj.path)) {
            summary2.removedGitExcludes.push(proj.path);
            touchedProject = true;
          }
        } else {
          const excludeFile = resolveGitExcludeFile(proj.path);
          if (excludeFile && fs3.existsSync(excludeFile) && fs3.readFileSync(excludeFile, "utf8").includes(GIT_EXCLUDE_MARKER)) {
            summary2.removedGitExcludes.push(proj.path);
            touchedProject = true;
          }
        }
      }
      if (touchedProject) {
        summary2.cleanedProjects.push(proj.path);
      }
    }
    if (!dryRun2) {
      sweepEmptySkeletons(globalPluginsDir, selfPluginId);
    }
    if (fs3.existsSync(poolDir)) {
      for (const dir of ownedPoolDirs) {
        if (keepInPoolDirs.has(dir)) continue;
        const target = path4.join(poolDir, dir);
        if (fs3.existsSync(target) || isSymlinkPath(target)) {
          summary2.removedPoolPlugins.push(dir);
          if (!dryRun2) {
            removePluginDirSafe(target);
          }
        }
      }
      const markerPath = path4.join(poolDir, POOL_MARKER_FILE);
      const notePath = path4.join(poolDir, POOL_RESTORE_NOTE_FILE);
      if (!dryRun2 && keepInPoolDirs.size === 0) {
        for (const metaFile of [markerPath, notePath]) {
          if (fs3.existsSync(metaFile)) {
            try {
              fs3.unlinkSync(metaFile);
            } catch {
            }
          }
        }
      }
      let remainingEntries = [];
      try {
        remainingEntries = fs3.readdirSync(poolDir).filter((name) => {
          if (dryRun2) {
            if (keepInPoolDirs.has(name)) return true;
            return name !== POOL_MARKER_FILE && name !== POOL_RESTORE_NOTE_FILE && !ownedPoolDirs.has(name);
          }
          return true;
        });
      } catch {
        remainingEntries = [];
      }
      if (remainingEntries.length === 0) {
        summary2.removedPool = true;
        if (!dryRun2) {
          try {
            fs3.rmdirSync(poolDir);
          } catch {
            summary2.removedPool = false;
          }
        }
      } else {
        summary2.removedPool = false;
        summary2.poolLeftUnrelatedFiles = true;
      }
    }
    if (fs3.existsSync(dataDir)) {
      const backupsDir = path4.join(dataDir, "backups");
      const hasBackups = fs3.existsSync(backupsDir) && (() => {
        try {
          return fs3.readdirSync(backupsDir).length > 0;
        } catch {
          return false;
        }
      })();
      if (!hasBackups) {
        summary2.removedDataDir = true;
        if (!dryRun2) {
          fs3.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        }
      } else {
        const stateFile = path4.join(dataDir, "state.json");
        if (!dryRun2 && fs3.existsSync(stateFile)) {
          try {
            fs3.unlinkSync(stateFile);
          } catch {
          }
        }
      }
    }
    if (removeSelf) {
      const selfDir = path4.join(globalPluginsDir, selfPluginId);
      if (fs3.existsSync(selfDir) && findPluginManifest(selfDir)) {
        summary2.removedSelf = true;
        if (!dryRun2) {
          removePluginDirSafe(selfDir);
        }
      }
    }
  };
  const execute = () => {
    if (store2?.withSelfWrite) {
      store2.withSelfWrite(run);
    } else {
      run();
    }
  };
  if (store2?.withProcessLock) {
    store2.withProcessLock(execute);
  } else {
    stateStore2.load();
    execute();
  }
  return summary2;
}

// src/server/plugin-store.mjs
var POOL_MARKER_FILE = ".agy-pm-pool.json";
var POOL_RESTORE_NOTE_FILE = "README_RESTORE.txt";
var POOL_RESTORE_NOTE_CONTENT = `AGY Projects Plugin Manager \u2014 Local Plugin Pool
===============================================

[English]
This folder stores plugins parked (globally disabled) by AGY Projects Plugin Manager.
None of your plugins or credentials were lost.

To restore all plugins manually if you already uninstalled the manager:
  Move the plugin folders from here back into: ~/.gemini/config/plugins/

Or run the one-line clean uninstall script from:
  https://github.com/dismasted-826/agy-projects-plugin-manager#clean-uninstall

[\u7B80\u4F53\u4E2D\u6587]
\u6B64\u76EE\u5F55\u7528\u4E8E\u6682\u5B58\u88AB AGY Projects Plugin Manager \u5173\u95ED\u5168\u5C40\u7684\u63D2\u4EF6\u526F\u672C\u3002
\u4F60\u7684\u63D2\u4EF6\u6587\u4EF6\u4E0E\u914D\u7F6E\u5E76\u672A\u4E22\u5931\u3002

\u5982\u679C\u4F60\u5DF2\u7ECF\u76F4\u63A5\u5728 Antigravity \u539F\u751F\u754C\u9762\u5378\u8F7D\u4E86\u672C\u7BA1\u7406\u5668\uFF0C\u968F\u65F6\u53EF\u4EE5\u624B\u52A8\u8FD8\u539F\uFF1A
  \u76F4\u63A5\u628A\u6B64\u76EE\u5F55\u91CC\u7684\u63D2\u4EF6\u6587\u4EF6\u5939\u79FB\u56DE ~/.gemini/config/plugins/ \u5373\u53EF\u3002

\u6216\u8FD0\u884C\u9879\u76EE\u4E3B\u9875\u63D0\u4F9B\u7684\u4E00\u884C\u65E0\u6B8B\u7559\u5378\u8F7D\u811A\u672C\uFF1A
  https://github.com/dismasted-826/agy-projects-plugin-manager/blob/main/README.zh-CN.md
`;
function writePoolRestoreNote(poolDir) {
  if (!poolDir) return;
  try {
    fs4.mkdirSync(poolDir, { recursive: true });
    const notePath = path5.join(poolDir, POOL_RESTORE_NOTE_FILE);
    if (!fs4.existsSync(notePath)) {
      fs4.writeFileSync(notePath, POOL_RESTORE_NOTE_CONTENT, "utf8");
    }
  } catch {
  }
}
var MANIFEST_CANDIDATES = [
  "plugin.json",
  path5.join(".antigravity-plugin", "plugin.json"),
  path5.join(".gemini-plugin", "plugin.json")
];
function parseJsonc(text) {
  let out = "";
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
      } else if (ch === "\\") {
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
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  const cleaned = out.replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(cleaned);
}
function assertSafePluginDir(pluginDir) {
  if (!pluginDir || typeof pluginDir !== "string" || pluginDir === "." || pluginDir === ".." || pluginDir.includes("/") || pluginDir.includes("\\") || pluginDir.includes("\0")) {
    throw new Error(`Invalid plugin directory name: "${pluginDir}"`);
  }
}
function findPluginManifest(pluginPath) {
  for (const rel of MANIFEST_CANDIDATES) {
    const full = path5.join(pluginPath, rel);
    if (fs4.existsSync(full)) return full;
  }
  return null;
}
var HEAVY_VENDOR_DIRS = /* @__PURE__ */ new Set([
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".git",
  ".cache",
  ".next",
  ".nuxt",
  "target"
]);
var DEFAULT_CHUNK_BYTES = 64 * 1024;
var PROCESS_LOCK_STALE_MS = 15e3;
var PROCESS_LOCK_TIMEOUT_MS = 4e3;
function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
function isSymlinkPath(targetPath) {
  if (!targetPath) return false;
  try {
    return fs4.lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}
function isDirectoryEntry(fullPath, dirent = null) {
  if (dirent && dirent.isDirectory()) return true;
  if (!dirent || dirent.isSymbolicLink()) {
    try {
      return fs4.statSync(fullPath).isDirectory();
    } catch {
      return false;
    }
  }
  return false;
}
function readSymlinkInfo(linkPath) {
  try {
    if (!fs4.lstatSync(linkPath).isSymbolicLink()) return null;
    const rawTarget = fs4.readlinkSync(linkPath);
    let resolvedTarget = path5.resolve(path5.dirname(linkPath), rawTarget);
    try {
      resolvedTarget = fs4.realpathSync(linkPath);
    } catch {
    }
    return { target: rawTarget, resolvedTarget };
  } catch {
    return null;
  }
}
function unlinkSymlinkSafe(linkPath) {
  try {
    fs4.unlinkSync(linkPath);
    return;
  } catch (err) {
    if (err?.code === "ENOENT") return;
    if (process.platform === "win32" && (err?.code === "EPERM" || err?.code === "EISDIR" || err?.code === "EACCES")) {
      fs4.rmdirSync(linkPath);
      return;
    }
    throw err;
  }
}
function tryRestoreDirSymlink(targetPath, linkPath) {
  if (!targetPath || !linkPath) return false;
  try {
    const resolvedTarget = path5.isAbsolute(targetPath) ? targetPath : path5.resolve(path5.dirname(linkPath), targetPath);
    if (!fs4.existsSync(resolvedTarget) || !fs4.statSync(resolvedTarget).isDirectory()) {
      return false;
    }
    fs4.mkdirSync(path5.dirname(linkPath), { recursive: true });
    if (isSymlinkPath(linkPath)) {
      unlinkSymlinkSafe(linkPath);
    } else if (fs4.existsSync(linkPath)) {
      return false;
    }
    if (process.platform === "win32") {
      fs4.symlinkSync(resolvedTarget, linkPath, "junction");
    } else {
      fs4.symlinkSync(targetPath, linkPath, "dir");
    }
    return true;
  } catch {
    return false;
  }
}
function hashFileChunked(hash, fullPath, size, chunkBuf) {
  let fd = null;
  try {
    fd = fs4.openSync(fullPath, "r");
    let offset = 0;
    while (offset < size) {
      const toRead = Math.min(chunkBuf.length, size - offset);
      const bytesRead = fs4.readSync(fd, chunkBuf, 0, toRead, offset);
      if (bytesRead <= 0) break;
      hash.update(chunkBuf.subarray(0, bytesRead));
      offset += bytesRead;
    }
  } catch {
  } finally {
    if (fd !== null) {
      try {
        fs4.closeSync(fd);
      } catch {
      }
    }
  }
}
function computeDirFingerprint(rootDir, { chunkBytes = DEFAULT_CHUNK_BYTES } = {}) {
  if (!rootDir || !fs4.existsSync(rootDir)) return "";
  let effectiveRoot = rootDir;
  if (isSymlinkPath(rootDir)) {
    try {
      effectiveRoot = fs4.realpathSync(rootDir);
    } catch {
      return "";
    }
  }
  const hash = crypto.createHash("sha256");
  hash.update("v3\0");
  const chunkBuf = Buffer.allocUnsafe(Math.max(4096, chunkBytes));
  const walk = (current, relBase) => {
    let entries;
    try {
      entries = fs4.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compareCodeUnits(a.name, b.name));
    for (const entry of entries) {
      if (entry.name === ".DS_Store" || entry.name === "Thumbs.db") continue;
      const full = path5.join(current, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        let linkTarget = "";
        try {
          linkTarget = fs4.readlinkSync(full);
        } catch {
        }
        hash.update(`SYM\0${rel}\0${linkTarget}\0`);
      } else if (entry.isDirectory()) {
        hash.update(`DIR\0${rel}\0`);
        walk(full, rel);
      } else if (entry.isFile()) {
        let size = 0;
        try {
          size = fs4.lstatSync(full).size;
        } catch {
          continue;
        }
        hash.update(`FILE\0${rel}\0${size}\0`);
        hashFileChunked(hash, full, size, chunkBuf);
        hash.update("\0");
      }
    }
  };
  walk(effectiveRoot, "");
  return hash.digest("hex");
}
function readPoolMarker(poolDir) {
  if (!poolDir) return null;
  const markerPath = path5.join(poolDir, POOL_MARKER_FILE);
  try {
    if (!fs4.existsSync(markerPath)) return null;
    const parsed = JSON.parse(fs4.readFileSync(markerPath, "utf8"));
    if (parsed && parsed.managedBy === "agy-projects-plugin-manager") {
      return {
        managedBy: parsed.managedBy,
        version: parsed.version || 1,
        managedPlugins: Array.isArray(parsed.managedPlugins) ? parsed.managedPlugins : []
      };
    }
  } catch {
  }
  return null;
}
function writePoolMarker(poolDir, managedPluginDirs, { removeDirs = [] } = {}) {
  fs4.mkdirSync(poolDir, { recursive: true });
  const markerPath = path5.join(poolDir, POOL_MARKER_FILE);
  const existing = readPoolMarker(poolDir);
  const merged = /* @__PURE__ */ new Set([...existing?.managedPlugins || [], ...managedPluginDirs]);
  for (const r of removeDirs) {
    merged.delete(r);
  }
  const payload = {
    managedBy: "agy-projects-plugin-manager",
    version: 1,
    managedPlugins: Array.from(merged).sort()
  };
  const tmp = `${markerPath}.${process.pid}.${Date.now()}.tmp`;
  fs4.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
  fs4.renameSync(tmp, markerPath);
  writePoolRestoreNote(poolDir);
}
function compareSemver(a, b) {
  const parse = (v) => {
    const cleaned = String(v || "").trim().replace(/^v/i, "");
    const [core, ...preParts] = cleaned.split("-");
    const nums = core.split(".").map((n) => parseInt(n, 10) || 0);
    return { nums, pre: preParts.join("-") };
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
    return pa.pre.localeCompare(pb.pre, void 0, { numeric: true });
  }
  return 0;
}
function isSourceNewerThanTarget(srcMeta, dstMeta, { mtimeGraceMs = 0 } = {}) {
  if (!srcMeta) return false;
  if (!dstMeta) return true;
  if (srcMeta.version && dstMeta.version) {
    const verCmp = compareSemver(srcMeta.version, dstMeta.version);
    if (verCmp > 0) return true;
    if (verCmp < 0) return false;
  }
  return (srcMeta.latestMtimeMs || 0) > (dstMeta.latestMtimeMs || 0) + mtimeGraceMs;
}
function isDefaultPoolDir(poolDir, defaultPoolDir) {
  if (!poolDir || !defaultPoolDir) return false;
  return normalizePathKey(path5.resolve(poolDir)) === normalizePathKey(path5.resolve(defaultPoolDir));
}
function isManagedPoolEntry(poolDir, pluginDir, defaultPoolDir, marker = readPoolMarker(poolDir)) {
  if (isDefaultPoolDir(poolDir, defaultPoolDir)) return true;
  if (!marker || !Array.isArray(marker.managedPlugins)) return false;
  return marker.managedPlugins.includes(pluginDir);
}
function getManagedPoolDirs(poolDir, pluginDirNames, defaultPoolDir, marker = readPoolMarker(poolDir)) {
  const owned = /* @__PURE__ */ new Set();
  for (const dir of pluginDirNames) {
    if (isManagedPoolEntry(poolDir, dir, defaultPoolDir, marker)) {
      owned.add(dir);
    }
  }
  return owned;
}
function readHostPluginEnabledMap(configFilePath) {
  const map = /* @__PURE__ */ new Map();
  if (!configFilePath || !fs4.existsSync(configFilePath)) return map;
  try {
    const raw = fs4.readFileSync(configFilePath, "utf8");
    const parsed = JSON.parse(raw);
    const plugins = parsed?.plugins;
    if (plugins && typeof plugins === "object") {
      for (const [dir, cfg] of Object.entries(plugins)) {
        if (cfg && typeof cfg.enabled === "boolean") {
          map.set(dir, cfg.enabled);
        }
      }
    }
  } catch {
  }
  return map;
}
function readPluginMeta(pluginPath, dirName) {
  const manifestPath = findPluginManifest(pluginPath);
  if (!manifestPath) return null;
  let manifest = {};
  try {
    manifest = parseJsonc(fs4.readFileSync(manifestPath, "utf8")) || {};
  } catch {
    manifest = {};
  }
  const hasDirItems = (sub) => {
    const p = path5.join(pluginPath, sub);
    try {
      return fs4.existsSync(p) && fs4.readdirSync(p).length > 0;
    } catch {
      return false;
    }
  };
  let latestMtimeMs = 0;
  const statSafe = (p) => {
    try {
      const st = fs4.statSync(p);
      if (st.mtimeMs > latestMtimeMs) latestMtimeMs = st.mtimeMs;
    } catch {
    }
  };
  statSafe(pluginPath);
  statSafe(manifestPath);
  const walkMtime = (dir, depth = 0) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = fs4.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === ".DS_Store" || entry.name === "Thumbs.db") continue;
      const full = path5.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          const lst = fs4.lstatSync(full);
          if (lst.mtimeMs > latestMtimeMs) latestMtimeMs = lst.mtimeMs;
        } catch {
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
  const name = typeof manifest.name === "string" && manifest.name.trim() ? manifest.name.trim() : dirName;
  const displayName = typeof manifest.displayName === "string" && manifest.displayName.trim() ? manifest.displayName.trim() : name;
  const description = typeof manifest.description === "string" ? manifest.description.trim() : "";
  const version = typeof manifest.version === "string" ? manifest.version.trim() : "";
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
      mcp: fs4.existsSync(path5.join(pluginPath, "mcp_config.json")),
      skills: hasDirItems("skills"),
      rules: hasDirItems("rules"),
      hooks: fs4.existsSync(path5.join(pluginPath, "hooks.json")),
      agents: hasDirItems("agents"),
      sidecars: hasDirItems("sidecars") || fs4.existsSync(path5.join(pluginPath, "sidecars.json"))
    }
  };
}
function isLockError(err) {
  return Boolean(err && (err.code === "EBUSY" || err.code === "EPERM" || err.code === "EACCES"));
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
      entries = fs4.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path5.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          unlinkSymlinkSafe(full);
        } catch (err) {
          if (err?.code !== "ENOENT") {
            remainingFiles.push(full);
          }
        }
      } else if (entry.isDirectory()) {
        walk(full);
        try {
          fs4.rmdirSync(full);
        } catch (err) {
          if (isLockError(err) || err?.code === "ENOTEMPTY") {
            lockedDirs.push(full);
          }
        }
      } else {
        try {
          try {
            fs4.chmodSync(full, 438);
          } catch {
          }
          fs4.unlinkSync(full);
        } catch (err) {
          if (err?.code !== "ENOENT") {
            remainingFiles.push(full);
          }
        }
      }
    }
  };
  walk(dirPath);
  return { remainingFiles, lockedDirs };
}
function removePluginDirSafe(targetDir, t = createTranslator("en")) {
  let lstat = null;
  try {
    lstat = fs4.lstatSync(targetDir);
  } catch (err) {
    if (err?.code === "ENOENT") return { fullyRemoved: true, skeletonLeft: false };
    throw err;
  }
  if (lstat.isSymbolicLink()) {
    unlinkSymlinkSafe(targetDir);
    return { fullyRemoved: true, skeletonLeft: false };
  }
  try {
    fs4.rmSync(targetDir, {
      recursive: true,
      force: true,
      maxRetries: 2,
      retryDelay: 80
    });
    return { fullyRemoved: true, skeletonLeft: false };
  } catch (err) {
    if (!isLockError(err)) throw err;
  }
  const { remainingFiles } = evacuateDirContents(targetDir);
  if (remainingFiles.length > 0) {
    const stillHasManifest = Boolean(findPluginManifest(targetDir));
    if (stillHasManifest) {
      const lockedNames = remainingFiles.slice(0, 3).map((f) => path5.basename(f)).join(", ");
      throw new Error(t("errFileLocked", { dir: path5.basename(targetDir), files: lockedNames }));
    }
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs4.rmSync(targetDir, { recursive: true, force: true });
      return { fullyRemoved: true, skeletonLeft: false };
    } catch {
      sleepSync(120);
    }
  }
  return { fullyRemoved: false, skeletonLeft: true };
}
function copyPluginDirSafe(srcDir, destDir) {
  const parent = path5.dirname(destDir);
  const baseName = path5.basename(destDir);
  fs4.mkdirSync(parent, { recursive: true });
  const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stageDir = path5.join(parent, `.${baseName}.staging-${nonce}`);
  const backupDir = path5.join(parent, `.${baseName}.backup-${nonce}`);
  const cleanupDirQuiet = (dir) => {
    try {
      if (isSymlinkPath(dir)) {
        unlinkSymlinkSafe(dir);
      } else if (fs4.existsSync(dir)) {
        fs4.rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 60 });
      }
    } catch {
    }
  };
  const resolvedSrc = isSymlinkPath(srcDir) ? fs4.realpathSync(srcDir) : srcDir;
  if (!isSymlinkPath(destDir) && normalizePathKey(resolvedSrc) === normalizePathKey(path5.resolve(destDir))) {
    return;
  }
  try {
    fs4.cpSync(resolvedSrc, stageDir, {
      recursive: true,
      force: true,
      dereference: false,
      verbatimSymlinks: true,
      preserveTimestamps: true
    });
  } catch (err) {
    cleanupDirQuiet(stageDir);
    throw err;
  }
  let destExists = false;
  try {
    fs4.lstatSync(destDir);
    destExists = true;
  } catch {
    destExists = false;
  }
  if (!destExists) {
    try {
      fs4.renameSync(stageDir, destDir);
      return;
    } catch (err) {
      cleanupDirQuiet(stageDir);
      if (!isLockError(err)) throw err;
    }
  } else {
    let movedToBackup = false;
    try {
      fs4.renameSync(destDir, backupDir);
      movedToBackup = true;
      fs4.renameSync(stageDir, destDir);
      cleanupDirQuiet(backupDir);
      return;
    } catch (err) {
      if (movedToBackup) {
        try {
          let destStillMissing = false;
          try {
            fs4.lstatSync(destDir);
          } catch {
            destStillMissing = true;
          }
          if (destStillMissing) {
            fs4.renameSync(backupDir, destDir);
          }
        } catch {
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
  const pruneExtraEntries = (targetRoot, refRoot) => {
    let entries;
    try {
      entries = fs4.readdirSync(targetRoot, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const targetPath = path5.join(targetRoot, entry.name);
      const refPath = path5.join(refRoot, entry.name);
      let refExists = false;
      try {
        fs4.lstatSync(refPath);
        refExists = true;
      } catch {
        refExists = false;
      }
      if (!refExists) {
        try {
          if (entry.isSymbolicLink()) {
            unlinkSymlinkSafe(targetPath);
          } else {
            fs4.rmSync(targetPath, { recursive: true, force: true, maxRetries: 2, retryDelay: 60 });
          }
        } catch {
        }
      } else if (entry.isDirectory() && !entry.isSymbolicLink()) {
        pruneExtraEntries(targetPath, refPath);
      }
    }
  };
  try {
    const copySource = fs4.existsSync(stageDir) ? stageDir : resolvedSrc;
    if (isSymlinkPath(destDir)) {
      unlinkSymlinkSafe(destDir);
    }
    fs4.mkdirSync(destDir, { recursive: true });
    const entries = fs4.readdirSync(copySource, { withFileTypes: true });
    let manifestEntry = null;
    for (const entry of entries) {
      if (entry.name === "plugin.json") {
        manifestEntry = entry;
        continue;
      }
      const srcEntry = path5.join(copySource, entry.name);
      const dstEntry = path5.join(destDir, entry.name);
      let dstStat = null;
      try {
        dstStat = fs4.lstatSync(dstEntry);
      } catch {
        dstStat = null;
      }
      if (dstStat) {
        if (dstStat.isSymbolicLink()) {
          unlinkSymlinkSafe(dstEntry);
        } else if (entry.isDirectory() !== dstStat.isDirectory()) {
          fs4.rmSync(dstEntry, { recursive: true, force: true });
        }
      }
      fs4.cpSync(srcEntry, dstEntry, {
        recursive: true,
        force: true,
        dereference: false,
        verbatimSymlinks: true,
        preserveTimestamps: true
      });
    }
    if (manifestEntry) {
      fs4.cpSync(path5.join(copySource, "plugin.json"), path5.join(destDir, "plugin.json"), {
        force: true,
        preserveTimestamps: true
      });
    }
    pruneExtraEntries(destDir, copySource);
  } finally {
    cleanupDirQuiet(stageDir);
  }
}
function sweepEmptySkeletons(parentDir, excludeDirName) {
  if (!parentDir || !fs4.existsSync(parentDir)) return;
  let entries;
  try {
    entries = fs4.readdirSync(parentDir, { withFileTypes: true });
  } catch {
    return;
  }
  const hasAnyFile = (dir) => {
    try {
      for (const e of fs4.readdirSync(dir, { withFileTypes: true })) {
        const full = path5.join(dir, e.name);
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
    if (entry.name.startsWith(".") || entry.name === excludeDirName) continue;
    const full = path5.join(parentDir, entry.name);
    if (!findPluginManifest(full) && !hasAnyFile(full)) {
      try {
        fs4.rmSync(full, { recursive: true, force: true });
      } catch {
      }
    }
  }
}
function ensureGitLocalExclude(projectPath) {
  const excludeFile = resolveGitExcludeFile(projectPath);
  if (!excludeFile) return false;
  try {
    fs4.mkdirSync(path5.dirname(excludeFile), { recursive: true });
    let content = "";
    if (fs4.existsSync(excludeFile)) {
      content = fs4.readFileSync(excludeFile, "utf8");
    }
    const lines = content.split(/\r?\n/).map((l) => l.trim());
    if (lines.includes(GIT_EXCLUDE_RULE) || lines.includes(".agents/plugins")) {
      return false;
    }
    const prefix = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
    const addition = `${prefix}
${GIT_EXCLUDE_MARKER}
${GIT_EXCLUDE_RULE}
`;
    fs4.appendFileSync(excludeFile, addition, "utf8");
    return true;
  } catch {
    return false;
  }
}
var PluginManagerStore = class {
  constructor({ basePaths: basePaths2, stateStore: stateStore2, selfPluginId }) {
    this.basePaths = basePaths2;
    this.stateStore = stateStore2;
    this.selfPluginId = selfPluginId;
    this.revision = 1;
    this.lastSyncAt = (/* @__PURE__ */ new Date()).toISOString();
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
    const lockPath = dataDir ? path5.join(dataDir, ".agy-pm.lock") : null;
    let acquired = false;
    if (lockPath) {
      try {
        fs4.mkdirSync(dataDir, { recursive: true });
      } catch {
      }
      const deadline = Date.now() + PROCESS_LOCK_TIMEOUT_MS;
      while (Date.now() <= deadline) {
        try {
          const fd = fs4.openSync(lockPath, "wx");
          try {
            fs4.writeSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }));
          } finally {
            fs4.closeSync(fd);
          }
          acquired = true;
          break;
        } catch (err) {
          if (err?.code !== "EEXIST") break;
          try {
            const st = fs4.statSync(lockPath);
            if (Date.now() - st.mtimeMs > PROCESS_LOCK_STALE_MS) {
              fs4.unlinkSync(lockPath);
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
          fs4.unlinkSync(lockPath);
        } catch {
        }
      }
    }
  }
  bumpRevision() {
    this.revision++;
    this.lastSyncAt = (/* @__PURE__ */ new Date()).toISOString();
    return this.revision;
  }
  _t() {
    return createTranslator(this.stateStore.getResolvedLanguage());
  }
  listPluginDirs(parentDir, { excludeSelf = false } = {}) {
    const map = /* @__PURE__ */ new Map();
    if (!parentDir || !fs4.existsSync(parentDir)) return map;
    let entries;
    try {
      entries = fs4.readdirSync(parentDir, { withFileTypes: true });
    } catch {
      return map;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (excludeSelf && entry.name === this.selfPluginId) continue;
      const fullPath = path5.join(parentDir, entry.name);
      if (!isDirectoryEntry(fullPath, entry)) continue;
      const symlinkInfo = entry.isSymbolicLink() ? readSymlinkInfo(fullPath) : null;
      const meta = readPluginMeta(fullPath, entry.name);
      if (meta) {
        map.set(entry.name, {
          ...meta,
          fullPath,
          isSymlink: Boolean(symlinkInfo),
          symlinkTarget: symlinkInfo?.target || null,
          symlinkResolvedTarget: symlinkInfo?.resolvedTarget || null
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
    const projTarget = path5.join(projectPath, ".agents", "plugins", pluginDir);
    if (!fs4.existsSync(projTarget)) return null;
    const currentHash = computeDirFingerprint(projTarget);
    const deployedHash = this.stateStore.getDeployedHash(projectPath, pluginDir);
    if (deployedHash && currentHash === deployedHash) return null;
    const poolSource = path5.join(this.poolDir, pluginDir);
    if (fs4.existsSync(poolSource)) {
      const poolHash = computeDirFingerprint(poolSource);
      if (currentHash === poolHash) return null;
    }
    const safeProjName = path5.basename(projectPath).replace(/[^a-zA-Z0-9._-]/g, "_");
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    const backupDir = path5.join(
      this.basePaths.dataDir,
      "backups",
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
        fs4.mkdirSync(poolDir, { recursive: true });
        sweepEmptySkeletons(this.globalPluginsDir, this.selfPluginId);
        const poolMap = this.listPluginDirs(poolDir, { excludeSelf: true });
        const globalMap = this.listPluginDirs(this.globalPluginsDir, { excludeSelf: true });
        const projects = discoverAllProjects({
          agyProjectsDir: this.basePaths.agyProjectsDir,
          stateStore: this.stateStore
        });
        if (!this.stateStore.state.initialBaseline) {
          const projectPluginsByPath = {};
          for (const proj of projects) {
            if (!proj.exists) continue;
            const pMap = this.listPluginDirs(path5.join(proj.path, ".agents", "plugins"), {
              excludeSelf: true
            });
            if (pMap.size > 0) {
              projectPluginsByPath[proj.path] = Array.from(pMap.keys());
            }
          }
          this.stateStore.recordInitialBaselineIfMissing({
            globalPlugins: Array.from(globalMap.keys()),
            projectPluginsByPath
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
          const poolTarget = path5.join(poolDir, dir);
          if (!pMeta) {
            if (fs4.existsSync(poolTarget) && !isManagedPoolEntry(poolDir, dir, this.builtInPoolDir, marker)) {
              continue;
            }
            copyPluginDirSafe(gMeta.fullPath, poolTarget);
            poolMap.set(dir, gMeta);
            touchedManagedDirs.push(dir);
            changed = true;
          } else {
            if (!isManagedPoolEntry(poolDir, dir, this.builtInPoolDir, marker)) {
              continue;
            }
            if (isSourceNewerThanTarget(gMeta, pMeta, { mtimeGraceMs: 2e3 })) {
              copyPluginDirSafe(gMeta.fullPath, poolTarget);
              touchedManagedDirs.push(dir);
              changed = true;
            }
          }
        }
        const usedInProjects = /* @__PURE__ */ new Set();
        for (const proj of projects) {
          if (!proj.exists) continue;
          const projPluginsDir = path5.join(proj.path, ".agents", "plugins");
          sweepEmptySkeletons(projPluginsDir, this.selfPluginId);
          const projMap = this.listPluginDirs(projPluginsDir, { excludeSelf: true });
          for (const [dir, projMeta] of projMap.entries()) {
            usedInProjects.add(dir);
            const wasExternallyAddedToProject = !globalMap.has(dir) && !baselineGlobalSet.has(dir) && !this.stateStore.isParked(dir) && !this.stateStore.isKnownGlobal(dir) && !this.stateStore.getDeployedHash(proj.path, dir);
            if (wasExternallyAddedToProject) {
              this.stateStore.addProjectOrigin(dir, proj.path);
            }
            if (!poolMap.has(dir)) {
              const poolTarget = path5.join(poolDir, dir);
              if (fs4.existsSync(poolTarget) && !isManagedPoolEntry(poolDir, dir, this.builtInPoolDir, marker)) {
                continue;
              }
              copyPluginDirSafe(projMeta.fullPath, poolTarget);
              poolMap.set(dir, projMeta);
              touchedManagedDirs.push(dir);
              changed = true;
            }
          }
        }
        let globalDirReadable = false;
        try {
          if (this.globalPluginsDir && fs4.existsSync(this.globalPluginsDir)) {
            fs4.readdirSync(this.globalPluginsDir);
            globalDirReadable = true;
          }
        } catch {
          globalDirReadable = false;
        }
        const knownList = [...this.stateStore.state.knownGlobalPlugins || []];
        const looksLikeDirectoryOutage = !globalDirReadable || knownList.length >= 2 && globalMap.size === 0;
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
                const stalePoolPath = path5.join(poolDir, knownDir);
                try {
                  removePluginDirSafe(stalePoolPath);
                  poolMap.delete(knownDir);
                  this.stateStore.clearSymlinkOrigin(knownDir);
                  this.stateStore.clearProjectOrigin(knownDir);
                  removedManagedDirs.push(knownDir);
                  changed = true;
                } catch {
                }
              }
            }
          }
        }
        if (touchedManagedDirs.length > 0 || removedManagedDirs.length > 0 || !marker) {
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
    const target = path5.join(this.globalPluginsDir, pluginDir);
    const meta = fs4.existsSync(target) ? readPluginMeta(target, pluginDir) : null;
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
        throw new Error(t("errCannotDisableSelf"));
      }
      const poolSource = path5.join(this.poolDir, pluginDir);
      const globalTarget = path5.join(this.globalPluginsDir, pluginDir);
      const poolMeta = fs4.existsSync(poolSource) ? readPluginMeta(poolSource, pluginDir) : null;
      if (enabled && this.isHostDisabled(pluginDir, Boolean(poolMeta?.manifestDisabled))) {
        throw new Error(t("errHostDisabled", { dir: pluginDir }));
      }
      this.withSelfWrite(() => {
        if (enabled) {
          if (!fs4.existsSync(poolSource) || !findPluginManifest(poolSource)) {
            throw new Error(t("errPoolMissing", { dir: pluginDir }));
          }
          if (!findPluginManifest(globalTarget)) {
            const symOrigin = this.stateStore.getSymlinkOrigin(pluginDir);
            let restoredSymlink = false;
            if (symOrigin?.resolvedTarget && findPluginManifest(symOrigin.resolvedTarget)) {
              const targetMeta = readPluginMeta(symOrigin.resolvedTarget, pluginDir);
              const poolStrictlyNewerSemver = Boolean(
                poolMeta?.version && targetMeta?.version && compareSemver(poolMeta.version, targetMeta.version) > 0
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
            stateStore: this.stateStore
          });
          for (const proj of projects) {
            if (!proj.exists) continue;
            const projPluginDir = path5.join(proj.path, ".agents", "plugins", pluginDir);
            if (fs4.existsSync(projPluginDir)) {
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
            fs4.mkdirSync(this.poolDir, { recursive: true });
            const marker = readPoolMarker(this.poolDir);
            if (fs4.existsSync(poolSource) && !isManagedPoolEntry(this.poolDir, pluginDir, this.builtInPoolDir, marker)) {
              throw new Error(
                `Custom pool already contains an unmanaged folder named "${pluginDir}"; refusing to overwrite.`
              );
            }
            const gMeta = readPluginMeta(globalTarget, pluginDir);
            const pMeta = fs4.existsSync(poolSource) ? readPluginMeta(poolSource, pluginDir) : null;
            const poolStrictlyNewerSemver = Boolean(
              pMeta?.version && gMeta?.version && compareSemver(pMeta.version, gMeta.version) > 0
            );
            const shouldCopyToPool = !pMeta || isSourceNewerThanTarget(gMeta, pMeta) || !poolStrictlyNewerSemver && computeDirFingerprint(globalTarget) !== computeDirFingerprint(poolSource);
            if (shouldCopyToPool) {
              copyPluginDirSafe(globalTarget, poolSource);
            }
            writePoolMarker(this.poolDir, [pluginDir]);
          }
          this.stateStore.markKnownGlobal(pluginDir, false);
          this.stateStore.markParked(pluginDir, true);
          if (fs4.existsSync(globalTarget) || isSymlinkPath(globalTarget)) {
            removePluginDirSafe(globalTarget, t);
          }
        }
      });
    });
    this.bumpRevision();
    const snapshot = this.getSnapshot();
    if (backupsCreated.length > 0) {
      snapshot.lastNotice = t("noticeBackedUp", { count: backupsCreated.length });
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
        throw new Error(t("errSelfGlobalOnly"));
      }
      const poolSource = path5.join(this.poolDir, pluginDir);
      const poolMeta = fs4.existsSync(poolSource) ? readPluginMeta(poolSource, pluginDir) : null;
      if (this.isHostDisabled(pluginDir, Boolean(poolMeta?.manifestDisabled))) {
        throw new Error(t("errHostDisabled", { dir: pluginDir }));
      }
      if (this.isGlobalEnabled(pluginDir)) {
        throw new Error(t("errLockedGlobal"));
      }
      const resolvedProject = path5.resolve(expandHome(projectPath, this.basePaths.home));
      if (!fs4.existsSync(resolvedProject) || !fs4.statSync(resolvedProject).isDirectory()) {
        throw new Error(t("errProjectMissing", { path: resolvedProject }));
      }
      const projPluginsRoot = path5.join(resolvedProject, ".agents", "plugins");
      const projTarget = path5.join(projPluginsRoot, pluginDir);
      if (enabled && findPluginManifest(projTarget)) {
        shortCircuitSnapshot = this.getSnapshot();
        return;
      }
      this.withSelfWrite(() => {
        if (enabled) {
          if (!fs4.existsSync(poolSource) || !findPluginManifest(poolSource)) {
            throw new Error(t("errPoolMissing", { dir: pluginDir }));
          }
          fs4.mkdirSync(projPluginsRoot, { recursive: true });
          copyPluginDirSafe(poolSource, projTarget);
          const hash = computeDirFingerprint(projTarget);
          this.stateStore.setDeployedHash(resolvedProject, pluginDir, hash);
          if (this.stateStore.state.autoGitExclude) {
            ensureGitLocalExclude(resolvedProject);
          }
        } else {
          if (fs4.existsSync(projTarget)) {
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
      snapshot.lastNotice = t("noticeBackedUp", { count: backupsCreated.length });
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
        throw new Error(t("errCannotDisableSelf"));
      }
      const poolTarget = path5.join(this.poolDir, pluginDir);
      const globalTarget = path5.join(this.globalPluginsDir, pluginDir);
      const marker = readPoolMarker(this.poolDir);
      if (fs4.existsSync(poolTarget) && !isManagedPoolEntry(this.poolDir, pluginDir, this.builtInPoolDir, marker)) {
        throw new Error(
          `Custom pool contains an unmanaged folder named "${pluginDir}"; refusing to delete.`
        );
      }
      this.withSelfWrite(() => {
        this.stateStore.markKnownGlobal(pluginDir, false);
        this.stateStore.markParked(pluginDir, false);
        this.stateStore.clearSymlinkOrigin(pluginDir);
        this.stateStore.clearProjectOrigin(pluginDir);
        if (fs4.existsSync(globalTarget) || isSymlinkPath(globalTarget)) {
          removePluginDirSafe(globalTarget, t);
        }
        const projects = discoverAllProjects({
          agyProjectsDir: this.basePaths.agyProjectsDir,
          stateStore: this.stateStore,
          includeHidden: true
        });
        for (const proj of projects) {
          if (!proj.exists) continue;
          const projPluginDir = path5.join(proj.path, ".agents", "plugins", pluginDir);
          if (fs4.existsSync(projPluginDir)) {
            const backup = this._backupProjectCopyIfDivergent(proj.path, pluginDir);
            if (backup) backupsCreated.push(backup);
            removePluginDirSafe(projPluginDir, t);
            this.stateStore.clearDeployedHash(proj.path, pluginDir);
            this._cleanupProjectIfEmpty(proj.path);
          }
        }
        if (fs4.existsSync(poolTarget)) {
          removePluginDirSafe(poolTarget, t);
        }
        if (fs4.existsSync(this.poolDir)) {
          writePoolMarker(this.poolDir, [], { removeDirs: [pluginDir] });
        }
      });
    });
    this.bumpRevision();
    const snapshot = this.getSnapshot();
    if (backupsCreated.length > 0) {
      snapshot.lastNotice = t("noticeBackedUp", { count: backupsCreated.length });
      snapshot.backupsCreated = backupsCreated;
    }
    return snapshot;
  }
  _cleanupProjectIfEmpty(projectPath) {
    const projPluginsDir = path5.join(projectPath, ".agents", "plugins");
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
      if (sanitizedPatch.poolDir !== void 0) {
        const rawNext = typeof sanitizedPatch.poolDir === "string" ? sanitizedPatch.poolDir.trim() : "";
        if (rawNext) {
          assertSafePoolDir(rawNext, this.basePaths);
          nextPoolDir = path5.resolve(expandHome(rawNext, this.basePaths.home));
        } else {
          nextPoolDir = this.basePaths.defaultPoolDir;
        }
      }
      poolChanged = normalizePathKey(prevPoolDir) !== normalizePathKey(nextPoolDir);
      if (poolChanged) {
        const migrated = [];
        const newlyCreated = [];
        this.withSelfWrite(() => {
          fs4.mkdirSync(nextPoolDir, { recursive: true });
          if (fs4.existsSync(prevPoolDir)) {
            const prevMarker = readPoolMarker(prevPoolDir);
            const nextMarker = readPoolMarker(nextPoolDir);
            const prevMap = this.listPluginDirs(prevPoolDir, { excludeSelf: true });
            const prevOwned = getManagedPoolDirs(
              prevPoolDir,
              prevMap.keys(),
              this.builtInPoolDir,
              prevMarker
            );
            for (const dir of prevOwned) {
              const dest = path5.join(nextPoolDir, dir);
              if (fs4.existsSync(dest) && !isManagedPoolEntry(nextPoolDir, dir, this.builtInPoolDir, nextMarker)) {
                throw new Error(
                  `Destination pool already contains an unmanaged folder named "${dir}"; refusing to migrate.`
                );
              }
            }
            try {
              for (const [dir, meta] of prevMap.entries()) {
                if (!prevOwned.has(dir)) continue;
                const dest = path5.join(nextPoolDir, dir);
                if (fs4.existsSync(dest)) {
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
              const leftoverManaged = [];
              for (const createdDir of newlyCreated) {
                const target = path5.join(nextPoolDir, createdDir);
                try {
                  if (fs4.existsSync(target)) {
                    fs4.rmSync(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 60 });
                  }
                } catch {
                }
                if (fs4.existsSync(target)) {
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
      includeHidden: true
    });
    const visibleProjects = [];
    const projectImpactByPlugin = /* @__PURE__ */ new Map();
    for (const proj of allDiscoveredProjects) {
      const enabledPlugins = [];
      const isHidden = proj.source === "hidden" || this.stateStore.isHidden(proj.path);
      if (proj.exists) {
        const projPluginsDir = path5.join(proj.path, ".agents", "plugins");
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
          enabledPlugins
        });
      }
    }
    const plugins = Array.from(poolMap.values()).map((meta) => {
      const gMeta = globalMap.get(meta.dir);
      const globalPresent = Boolean(gMeta);
      const hostDisabled = this.isHostDisabled(
        meta.dir,
        gMeta ? gMeta.manifestDisabled : meta.manifestDisabled,
        hostEnabledMap
      );
      const projImpact = projectImpactByPlugin.get(meta.dir) || {
        projectCount: 0,
        hiddenProjectCount: 0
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
          hiddenProjectCount: projImpact.hiddenProjectCount
        }
      };
    }).sort((a, b) => a.displayName.localeCompare(b.displayName, void 0, { sensitivity: "base" }));
    return {
      revision: this.revision,
      lastSyncAt: this.lastSyncAt,
      settings: this.stateStore.getSettings(),
      paths: {
        globalPluginsDir: this.globalPluginsDir,
        poolDir: this.poolDir,
        agyProjectsDir: this.basePaths.agyProjectsDir
      },
      plugins,
      projects: visibleProjects
    };
  }
};

// scripts/uninstall-local.mjs
var args = new Set(process.argv.slice(2));
var dryRun = args.has("--dry-run");
var keepSelf = args.has("--keep-self");
var basePaths = resolveBasePaths();
var stateStore = new StateStore(basePaths.dataDir, basePaths.defaultPoolDir, basePaths.home);
var store = new PluginManagerStore({
  basePaths,
  stateStore,
  selfPluginId: DEFAULT_SELF_PLUGIN_ID
});
var summary = performCleanUninstall({
  basePaths,
  stateStore,
  store,
  selfPluginId: DEFAULT_SELF_PLUGIN_ID,
  removeSelf: !keepSelf,
  dryRun
});
console.log(dryRun ? "[Dry Run] Clean uninstall preview:" : "Clean uninstall completed:");
console.log(`  Restored to global: ${summary.restoredToGlobal.length ? summary.restoredToGlobal.join(", ") : "(none needed)"}`);
console.log(`  Cleaned projects:   ${summary.cleanedProjects.length}`);
console.log(`  Removed pool dir:   ${summary.removedPool}`);
console.log(`  Removed data dir:   ${summary.removedDataDir}`);
console.log(`  Removed plugin:     ${summary.removedSelf}`);
