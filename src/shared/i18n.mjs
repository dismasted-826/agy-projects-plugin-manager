/**
 * Bilingual i18n module (Simplified Chinese & English).
 * Rule: Follow system/host locale on install; any language other than zh/en defaults to English.
 */

export function detectSystemLocale() {
  try {
    const envLocale = process?.env?.LC_ALL || process?.env?.LC_MESSAGES || process?.env?.LANG;
    if (envLocale && typeof envLocale === 'string') {
      const cleaned = envLocale.split('.')[0].replace('_', '-');
      if (cleaned && cleaned.toLowerCase() !== 'c' && cleaned.toLowerCase() !== 'posix') {
        return cleaned;
      }
    }
  } catch {
    // browser environment
  }
  try {
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
    if (intlLocale) return intlLocale;
  } catch {
    // ignore
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.language) {
      return navigator.language;
    }
  } catch {
    // ignore
  }
  return 'en';
}

/**
 * Resolve effective UI language ('zh' | 'en').
 * Any locale outside Chinese and English defaults to 'en'.
 */
export function resolveLanguage(languageSetting = 'auto', localeHint = '') {
  if (languageSetting === 'zh') return 'zh';
  if (languageSetting === 'en') return 'en';

  const candidate = String(localeHint || detectSystemLocale() || 'en').trim().toLowerCase();
  if (candidate === 'zh' || candidate.startsWith('zh-') || candidate.startsWith('zh_')) {
    return 'zh';
  }
  return 'en';
}

export const MESSAGES = {
  zh: {
    appTitle: 'Plugin Manager',
    loading: '正在加载插件池与项目列表...',
    initFailed: '初始化失败：{error}',
    liveSync: '实时同步',
    lastSyncTitle: '上次同步：{time}',
    syncNowTitle: '立即同步插件池与项目列表',
    settingsTitle: '设置',
    searchPlaceholder: '搜索插件...',
    clearSearchTitle: '清空搜索',

    // Sections
    globalSectionTitle: '全局管理',
    globalNoProjectHintAria: '关于全局管理与无项目对话的提示',
    globalNoProjectHint: '注意：关闭插件的全局管理并改为按项目启用后，项目外的对话（No Project）将无法使用该插件。建议专门新建一个闲聊对话项目来承接原本的无项目对话。',
    projectsSectionTitle: '项目管理',
    addProjectBtn: '添加项目',
    addProjectPlaceholder: '输入项目绝对路径（支持 ~/...）',
    confirmAddBtn: '添加',
    enabledCount: '{count} 启用',
    enabledCountWithLocal: '{total} 启用 (+{local})',

    // Plugin rows
    globalBadge: 'Global',
    globalLockedTooltip: '已在全局中启用，不可关闭',
    globalLockedAria: '已在全局中启用，不可关闭，点击跳转到全局管理',
    hostDisabledBadge: '原生已停用',
    hostDisabledTooltip: '该插件在 Antigravity 原生设置中被停用，请先在 Customizations → Plugins 中重新打开',
    toggleGlobalAria: '全局切换 {name}',
    toggleProjectAria: '在项目 {project} 中切换 {name}',
    deletePluginTitle: '彻底删除插件（含全局与所有项目副本）',
    deletePluginConfirmPrompt: '彻底删除「{name}」？将同时移除：{scope}',
    deleteScopePool: '插件池',
    deleteScopeGlobal: '全局安装',
    deleteScopeProjects: '{count} 个项目副本',
    deleteScopeProjectsWithHidden: '{count} 个项目副本（含 {hidden} 个已隐藏项目）',
    deletePluginConfirm: '确认删除',
    deletePluginCancel: '取消',
    toastPluginDeleted: '已彻底删除 {name}',
    toastPluginDeleteFailed: '删除插件失败',
    parkedFooterTip: '提示：已关闭的全局插件暂存在插件池（{poolDir}）。卸载本管理器前，请先在「设置 ⚙ → 安全卸载」一键还原。',
    emptyPool: '插件池暂无可管理插件。安装新插件后会自动同步到此列表。',
    emptySearch: '没有匹配 “{query}” 的插件',
    emptyProjects: '暂未发现项目。在 Antigravity 中创建项目会自动同步出现，也可点击右上角“添加项目”。',
    missingProjectDir: '项目目录在磁盘上不存在，无法写入插件配置。',
    removeProjectTitle: '从列表移除',
    hideProjectTitle: '在列表中隐藏',

    // Settings
    languageLabel: '界面语言',
    languageAuto: '跟随系统',
    languageZh: '简体中文',
    languageEn: 'English',
    poolDirLabel: '插件池目录（留空恢复默认：{defaultDir}）',
    saveBtn: '保存',
    gitExcludeLabel: '启用项目插件时自动排除 .agents/plugins/（写入本地 .git/info/exclude）',
    gitExcludeAria: '自动写入本地 Git 排除规则',
    globalPluginsDirLabel: '全局插件目录',
    agyProjectsDirLabel: 'Antigravity 项目注册表',
    unhideProjectsBtn: '恢复 {count} 个已隐藏项目',

    // Safe Uninstall
    uninstallSectionTitle: '安全卸载',
    uninstallSectionDesc: '在卸载本插件前一键还原全部插件并清理插件池与项目残留。',
    uninstallPrepareBtn: '一键无损卸载准备...',
    uninstallConfirmBtn: '确认执行清理',
    uninstallCancelBtn: '取消',
    uninstallRunning: '正在还原并清理残留...',
    uninstallPreviewLoading: '正在计算待清理范围...',
    uninstallPreviewSummary: '预计恢复 {restored} 个插件至全局、{projects} 个项目清理（无关文件与本地修改副本将被安全保留）。',
    uninstallPoolKeptNote: '（插件池目录中存在其他无关文件，已安全保留未被删除）',
    uninstallDoneTitle: '清理完成，可以安全卸载',
    uninstallDoneBody: '已恢复 {restored} 个插件至全局，清理了 {projects} 个项目的配置并移除了管理器数据。现在可直接前往 Antigravity「设置 → Plugins」点击删除图标移除本插件。',
    uninstallFailed: '卸载前清理失败',
    noticeBackedUp: '检测到 {count} 处项目本地修改/不同版本，已自动备份至插件数据目录 backups/ 防止丢失',

    // Toasts
    toastGlobalEnabled: '已在全局启用 {name}',
    toastGlobalDisabled: '已在全局关闭 {name}（所有项目均已关闭）',
    toastGlobalToggleFailed: '全局切换失败',
    toastProjectToggleFailed: '项目插件切换失败',
    toastGitExcludeSaved: '已更新 Git 本地排除设置',
    toastSettingsFailed: '保存设置失败',
    toastProjectHidden: '已在列表中隐藏该项目（可在设置中恢复）',
    toastProjectRemoved: '已移除项目',
    toastRemoveFailed: '移除失败',
    toastEnterProjectPath: '请输入项目文件夹路径',
    toastProjectAdded: '已添加项目',
    toastAddProjectFailed: '添加项目失败',
    toastSynced: '已完成同步',
    toastSyncFailed: '同步失败',
    toastPoolUpdated: '插件池目录已更新并完成同步',
    toastPoolUpdateFailed: '更新插件池目录失败',
    toastLanguageSaved: '界面语言已切换',
    toastUnhidden: '已恢复全部隐藏项目',
    toastUnhideFailed: '恢复失败',

    // Server errors
    errCannotDisableSelf: '不能关闭插件管理器本体。',
    errSelfGlobalOnly: '插件管理器本体始终全局运行，无需在单个项目中切换。',
    errPoolMissing: '插件池中未找到插件 "{dir}"',
    errLockedGlobal: '已在全局中启用，不可关闭，请先在全局管理中关闭。',
    errProjectMissing: '项目目录不存在：{path}',
    errDirNotFound: '目录不存在或不是文件夹：{path}',
    errFileLocked: '无法停用 "{dir}"：文件（{files}）正被运行中的进程占用。请先停止对应 MCP 服务或重启对话后重试。',
    errHostDisabled: '插件 "{dir}" 在 Antigravity 原生设置中已被停用，请先在原生的 Customizations → Plugins 中重新启用。',
    errInvalidConfirmToken: '缺少或已过期的卸载确认令牌，请先调用预览确认后再执行清理。',
    errActionFailed: '操作失败',
  },

  en: {
    appTitle: 'Plugin Manager',
    loading: 'Loading plugin pool and projects...',
    initFailed: 'Initialization failed: {error}',
    liveSync: 'Live',
    lastSyncTitle: 'Last synced: {time}',
    syncNowTitle: 'Sync plugin pool and projects now',
    settingsTitle: 'Settings',
    searchPlaceholder: 'Search plugins...',
    clearSearchTitle: 'Clear search',

    // Sections
    globalSectionTitle: 'Global',
    globalNoProjectHintAria: 'About Global plugins and project-less chats',
    globalNoProjectHint: 'Note: Plugins disabled in Global cannot be used in project-less chats (No Project). We recommend creating a dedicated casual chat project for general conversations.',
    projectsSectionTitle: 'Projects',
    addProjectBtn: 'Add project',
    addProjectPlaceholder: 'Enter project folder path (supports ~/...)',
    confirmAddBtn: 'Add',
    enabledCount: '{count} on',
    enabledCountWithLocal: '{total} on (+{local})',

    // Plugin rows
    globalBadge: 'Global',
    globalLockedTooltip: 'Enabled globally — cannot be disabled here',
    globalLockedAria: 'Enabled globally, cannot be disabled here. Click to jump to Global section.',
    hostDisabledBadge: 'Disabled in Host',
    hostDisabledTooltip: 'Disabled in Antigravity native Settings. Re-enable it in Customizations → Plugins first.',
    toggleGlobalAria: 'Toggle {name} globally',
    toggleProjectAria: 'Toggle {name} for project {project}',
    deletePluginTitle: 'Delete permanently (pool, global & all projects)',
    deletePluginConfirmPrompt: 'Delete "{name}"? Removes: {scope}',
    deleteScopePool: 'Plugin pool',
    deleteScopeGlobal: 'Global install',
    deleteScopeProjects: '{count} project copy(ies)',
    deleteScopeProjectsWithHidden: '{count} project copy(ies) (incl. {hidden} hidden)',
    deletePluginConfirm: 'Confirm delete',
    deletePluginCancel: 'Cancel',
    toastPluginDeleted: 'Removed {name} permanently',
    toastPluginDeleteFailed: 'Failed to delete plugin',
    parkedFooterTip: 'Tip: Parked global plugins live in {poolDir}. Run Settings ⚙ → Clean Uninstall before removing this manager.',
    emptyPool: 'No plugins in pool yet. Newly installed plugins sync here automatically.',
    emptySearch: 'No plugins match "{query}"',
    emptyProjects: 'No projects found yet. Projects created in Antigravity appear automatically, or click "Add project".',
    missingProjectDir: 'Project folder does not exist on disk.',
    removeProjectTitle: 'Remove from list',
    hideProjectTitle: 'Hide from list',

    // Settings
    languageLabel: 'Language',
    languageAuto: 'System Default',
    languageZh: '简体中文',
    languageEn: 'English',
    poolDirLabel: 'Plugin pool directory (leave empty for default: {defaultDir})',
    saveBtn: 'Save',
    gitExcludeLabel: 'Auto-exclude .agents/plugins/ in local .git/info/exclude',
    gitExcludeAria: 'Auto-exclude project plugins from git',
    globalPluginsDirLabel: 'Global plugins directory',
    agyProjectsDirLabel: 'Antigravity projects registry',
    unhideProjectsBtn: 'Restore {count} hidden project(s)',

    // Safe Uninstall
    uninstallSectionTitle: 'Clean Uninstall',
    uninstallSectionDesc: 'Restore all plugins and clean up local pool & project leftovers before uninstalling.',
    uninstallPrepareBtn: 'Prepare lossless uninstall...',
    uninstallConfirmBtn: 'Run cleanup now',
    uninstallCancelBtn: 'Cancel',
    uninstallRunning: 'Restoring and cleaning up...',
    uninstallPreviewLoading: 'Calculating cleanup preview...',
    uninstallPreviewSummary: 'Will restore {restored} plugin(s) to global and clean {projects} project(s) (unrelated files and modified project copies are preserved safely).',
    uninstallPoolKeptNote: ' (Unrelated files in the custom pool folder were preserved untouched.)',
    uninstallDoneTitle: 'Cleanup complete — ready to uninstall',
    uninstallDoneBody: 'Restored {restored} plugin(s) to global, cleaned {projects} project(s), and removed manager data. You can now safely click the trash icon in Antigravity Settings → Plugins.',
    uninstallFailed: 'Clean uninstall preparation failed',
    noticeBackedUp: 'Backed up {count} modified/divergent project plugin copy(ies) under plugin_data/backups/ to prevent data loss.',

    // Toasts
    toastGlobalEnabled: 'Enabled {name} globally',
    toastGlobalDisabled: 'Disabled {name} globally (off across all projects)',
    toastGlobalToggleFailed: 'Failed to toggle global plugin',
    toastProjectToggleFailed: 'Failed to toggle project plugin',
    toastGitExcludeSaved: 'Git exclude setting saved',
    toastSettingsFailed: 'Failed to save settings',
    toastProjectHidden: 'Project hidden (restore anytime in Settings)',
    toastProjectRemoved: 'Project removed',
    toastRemoveFailed: 'Failed to remove project',
    toastEnterProjectPath: 'Please enter a project directory path',
    toastProjectAdded: 'Project added',
    toastAddProjectFailed: 'Failed to add project',
    toastSynced: 'Synced plugin pool and projects',
    toastSyncFailed: 'Sync failed',
    toastPoolUpdated: 'Plugin pool directory updated and synced',
    toastPoolUpdateFailed: 'Failed to update plugin pool directory',
    toastLanguageSaved: 'Language updated',
    toastUnhidden: 'Restored all hidden projects',
    toastUnhideFailed: 'Failed to restore hidden projects',

    // Server errors
    errCannotDisableSelf: 'Cannot disable Plugin Manager itself.',
    errSelfGlobalOnly: 'Plugin Manager runs globally and cannot be toggled per project.',
    errPoolMissing: 'Plugin "{dir}" was not found in the plugin pool.',
    errLockedGlobal: 'Enabled globally — disable it in Global management first.',
    errProjectMissing: 'Project directory does not exist: {path}',
    errDirNotFound: 'Directory does not exist: {path}',
    errFileLocked: 'Cannot disable "{dir}": file(s) ({files}) are locked by a running process. Stop its MCP server or restart the session and retry.',
    errHostDisabled: 'Plugin "{dir}" is disabled in Antigravity native settings. Re-enable it in Customizations → Plugins first.',
    errInvalidConfirmToken: 'Missing or expired uninstall confirmation token. Preview uninstall before confirming.',
    errActionFailed: 'Operation failed',
  },
};

export function createTranslator(lang) {
  const resolved = lang === 'zh' ? 'zh' : 'en';
  const dict = MESSAGES[resolved] || MESSAGES.en;
  return function t(key, vars = {}) {
    let text = dict[key] ?? MESSAGES.en[key] ?? key;
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v ?? ''));
    }
    return text;
  };
}
