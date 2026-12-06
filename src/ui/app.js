import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { createTranslator, resolveLanguage } from '../shared/i18n.mjs';

const app = new App(
  { name: 'agy-projects-plugin-manager', version: '0.1.0' },
  {}
);

const uiState = {
  snapshot: null,
  hostLocale: '',
  searchQuery: '',
  globalCollapsed: false,
  expandedProjects: new Set(),
  showSettings: false,
  showAddProject: false,
  showUninstallConfirm: false,
  uninstallPreview: null,
  uninstallToken: null,
  loadingPreview: false,
  uninstalling: false,
  uninstallDone: null,
  confirmDeletePluginDir: null,
  busyKeys: new Set(),
  initializedExpanded: false,
  connected: false,
  toastTimer: null,
  pollTimer: null,
  polling: false,
  pollingListenersBound: false,
};

function currentLang() {
  const setting = uiState.snapshot?.settings?.language || 'auto';
  const hint =
    uiState.hostLocale ||
    (typeof navigator !== 'undefined' ? navigator.language : '') ||
    uiState.snapshot?.settings?.systemLocale ||
    'en';
  return resolveLanguage(setting, hint);
}

function t(key, vars) {
  return createTranslator(currentLang())(key, vars);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'info', durationMs = 2800) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.className = `toast ${type} visible`;
  if (uiState.toastTimer) clearTimeout(uiState.toastTimer);
  uiState.toastTimer = setTimeout(() => {
    el.classList.remove('visible');
  }, durationMs);
}

function formatTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function extractResultPayload(res) {
  if (!res) return null;
  if (res.isError) {
    const msg =
      res.structuredContent?.error ||
      res.content?.find((c) => c.type === 'text')?.text ||
      t('errActionFailed');
    throw new Error(msg);
  }
  return res.structuredContent || null;
}

async function callTool(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  return extractResultPayload(res);
}

function applySnapshot(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.plugins)) return;
  uiState.snapshot = snapshot;
  document.documentElement.lang = currentLang() === 'zh' ? 'zh-CN' : 'en';

  if (!uiState.initializedExpanded && snapshot.projects.length > 0) {
    uiState.initializedExpanded = true;
    uiState.expandedProjects.add(snapshot.projects[0].path);
  }
  render();
}

function filterPlugins(plugins) {
  const q = uiState.searchQuery.trim().toLowerCase();
  if (!q) return plugins;
  return plugins.filter((p) => {
    return (
      p.displayName.toLowerCase().includes(q) ||
      p.dir.toLowerCase().includes(q) ||
      (p.description && p.description.toLowerCase().includes(q))
    );
  });
}

function renderPillSwitch({ checked, disabled, busy, attrs = '', ariaLabel = '' }) {
  const classes = ['toggle-switch'];
  if (disabled) classes.push('is-disabled');
  if (busy) classes.push('is-busy');
  return `
    <label class="${classes.join(' ')}">
      <input
        type="checkbox"
        class="toggle-input"
        ${attrs}
        ${checked ? 'checked' : ''}
        ${disabled || busy ? 'disabled' : ''}
        ${ariaLabel ? `aria-label="${escapeHtml(ariaLabel)}"` : ''}
      />
      <span class="toggle-track"></span>
    </label>
  `;
}

function formatDeleteScope(plugin) {
  const impact = plugin.deleteImpact || {
    global: plugin.globalPresent,
    projectCount: 0,
    hiddenProjectCount: 0,
  };
  const parts = [t('deleteScopePool')];
  if (impact.global) {
    parts.push(t('deleteScopeGlobal'));
  }
  if (impact.projectCount > 0) {
    parts.push(
      impact.hiddenProjectCount > 0
        ? t('deleteScopeProjectsWithHidden', {
            count: impact.projectCount,
            hidden: impact.hiddenProjectCount,
          })
        : t('deleteScopeProjects', { count: impact.projectCount })
    );
  }
  return parts.join(currentLang() === 'zh' ? '、' : ', ');
}

function renderGlobalSection(snap, visiblePlugins) {
  const totalCount = snap.plugins.length;

  let rowsHtml = '';
  if (totalCount === 0) {
    rowsHtml = `<div class="empty-state">${escapeHtml(t('emptyPool'))}</div>`;
  } else if (visiblePlugins.length === 0) {
    rowsHtml = `<div class="empty-state">${escapeHtml(t('emptySearch', { query: uiState.searchQuery }))}</div>`;
  } else {
    rowsHtml = visiblePlugins
      .map((p) => {
        const busy = uiState.busyKeys.has(`global:${p.dir}`) || uiState.busyKeys.has(`delete:${p.dir}`);
        const confirmingDelete = uiState.confirmDeletePluginDir === p.dir;
        const hostDisabledBadge = p.hostDisabled
          ? `<span class="global-tag-wrap">
               <span class="host-disabled-tag">${escapeHtml(t('hostDisabledBadge'))}</span>
               <span class="global-tooltip" role="tooltip">${escapeHtml(t('hostDisabledTooltip'))}</span>
             </span>`
          : '';
        const deleteConfirmBanner = confirmingDelete
          ? `<div class="delete-confirm-banner">
               <span class="delete-confirm-text">${escapeHtml(
                 t('deletePluginConfirmPrompt', {
                   name: p.displayName,
                   scope: formatDeleteScope(p),
                 })
               )}</span>
               <span class="inline-confirm">
                 <button type="button" class="inline-confirm-del" data-action="confirm-delete-plugin" data-plugin-dir="${escapeHtml(p.dir)}" ${busy ? 'disabled' : ''}>${escapeHtml(t('deletePluginConfirm'))}</button>
                 <button type="button" class="inline-confirm-cancel" data-action="cancel-delete-plugin" ${busy ? 'disabled' : ''}>${escapeHtml(t('deletePluginCancel'))}</button>
               </span>
             </div>`
          : '';
        const deleteControl = confirmingDelete
          ? ''
          : `<button
               type="button"
               class="trash-btn"
               data-action="ask-delete-plugin"
               data-plugin-dir="${escapeHtml(p.dir)}"
               title="${escapeHtml(t('deletePluginTitle'))}"
               aria-label="${escapeHtml(t('deletePluginTitle'))}"
               ${busy ? 'disabled' : ''}
             >
               <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
                 <path d="M2.5 4.2h11"></path>
                 <path d="M5.8 4.2V2.9a1 1 0 0 1 1-1h2.4a1 1 0 0 1 1 1v1.3"></path>
                 <path d="M3.8 4.2l.7 9a1.2 1.2 0 0 0 1.2 1.1h4.6a1.2 1.2 0 0 0 1.2-1.1l.7-9"></path>
                 <line x1="6.5" y1="7" x2="6.5" y2="11.5"></line>
                 <line x1="9.5" y1="7" x2="9.5" y2="11.5"></line>
               </svg>
             </button>`;
        return `
          <div class="plugin-row ${p.hostDisabled ? 'is-locked-global' : ''} ${confirmingDelete ? 'is-confirming-delete' : ''}" id="global-plugin-${escapeHtml(p.dir)}" data-global-dir="${escapeHtml(p.dir)}">
            <div class="plugin-row-main">
              <div class="plugin-info">
                <div class="plugin-title-line">
                  <span class="plugin-name">${escapeHtml(p.displayName)}</span>
                  ${hostDisabledBadge}
                </div>
                ${p.description ? `<div class="plugin-desc" title="${escapeHtml(p.description)}">${escapeHtml(p.description)}</div>` : ''}
              </div>
              <div class="plugin-actions">
                ${deleteControl}
                ${renderPillSwitch({
                  checked: p.globalEnabled,
                  disabled: p.hostDisabled,
                  busy,
                  attrs: `data-action="toggle-global" data-plugin-dir="${escapeHtml(p.dir)}"`,
                  ariaLabel: t('toggleGlobalAria', { name: p.displayName }),
                })}
              </div>
            </div>
            ${deleteConfirmBanner}
          </div>
        `;
      })
      .join('');
  }

  return `
    <section class="section" id="global-section">
      <div class="section-header">
        <div class="section-header-left">
          <button type="button" class="section-heading-btn" data-action="toggle-global-section">
            <span class="section-title">${escapeHtml(t('globalSectionTitle'))}</span>
            <span class="count-circle">${totalCount}</span>
            <svg class="section-chevron ${uiState.globalCollapsed ? 'is-collapsed' : ''}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="4 6 8 10 12 6"></polyline>
            </svg>
          </button>
          <span class="help-tip-wrap">
            <button
              type="button"
              class="help-tip-btn"
              aria-label="${escapeHtml(t('globalNoProjectHintAria'))}"
            >?</button>
            <span class="help-tooltip" role="tooltip">${escapeHtml(t('globalNoProjectHint'))}</span>
          </span>
        </div>
      </div>
      <div class="list-box ${uiState.globalCollapsed ? 'hidden' : ''}">
        ${rowsHtml}
      </div>
    </section>
  `;
}

function renderProjectPluginRow(project, plugin) {
  const isGlobal = plugin.globalEnabled;
  const isHostDisabled = plugin.hostDisabled;
  const isLocalEnabled = project.enabledPlugins.includes(plugin.dir);
  const effectiveChecked = isGlobal || (!isHostDisabled && isLocalEnabled);
  const busy = uiState.busyKeys.has(`project:${project.path}:${plugin.dir}`);

  if (isHostDisabled) {
    return `
      <div class="plugin-row is-locked-global" data-project-plugin="${escapeHtml(plugin.dir)}">
        <div class="plugin-info">
          <div class="plugin-title-line">
            <span class="plugin-name">${escapeHtml(plugin.displayName)}</span>
            <span class="global-tag-wrap">
              <span class="host-disabled-tag">${escapeHtml(t('hostDisabledBadge'))}</span>
              <span class="global-tooltip" role="tooltip">${escapeHtml(t('hostDisabledTooltip'))}</span>
            </span>
          </div>
          ${plugin.description ? `<div class="plugin-desc">${escapeHtml(plugin.description)}</div>` : ''}
        </div>
        ${renderPillSwitch({
          checked: false,
          disabled: true,
          busy: false,
          ariaLabel: `${plugin.displayName} - ${t('hostDisabledTooltip')}`,
        })}
      </div>
    `;
  }

  if (isGlobal) {
    return `
      <div class="plugin-row is-locked-global" data-project-plugin="${escapeHtml(plugin.dir)}">
        <div class="plugin-info">
          <div class="plugin-title-line">
            <span class="plugin-name">${escapeHtml(plugin.displayName)}</span>
            <span class="global-tag-wrap">
              <button
                type="button"
                class="global-tag"
                data-action="jump-global"
                data-plugin-dir="${escapeHtml(plugin.dir)}"
                aria-label="${escapeHtml(t('globalLockedAria'))}"
              >${escapeHtml(t('globalBadge'))}</button>
              <span class="global-tooltip" role="tooltip">${escapeHtml(t('globalLockedTooltip'))}</span>
            </span>
          </div>
          ${plugin.description ? `<div class="plugin-desc">${escapeHtml(plugin.description)}</div>` : ''}
        </div>
        ${renderPillSwitch({
          checked: true,
          disabled: true,
          busy: false,
          ariaLabel: `${plugin.displayName} - ${t('globalLockedTooltip')}`,
        })}
      </div>
    `;
  }

  return `
    <div class="plugin-row">
      <div class="plugin-info">
        <div class="plugin-title-line">
          <span class="plugin-name">${escapeHtml(plugin.displayName)}</span>
        </div>
        ${plugin.description ? `<div class="plugin-desc" title="${escapeHtml(plugin.description)}">${escapeHtml(plugin.description)}</div>` : ''}
      </div>
      ${renderPillSwitch({
        checked: effectiveChecked,
        disabled: !project.exists,
        busy,
        attrs: `data-action="toggle-project-plugin" data-project-path="${escapeHtml(project.path)}" data-plugin-dir="${escapeHtml(plugin.dir)}"`,
        ariaLabel: t('toggleProjectAria', { project: project.name, name: plugin.displayName }),
      })}
    </div>
  `;
}

function renderProjectsSection(snap, visiblePlugins) {
  const globalEnabledCount = snap.plugins.filter((p) => p.globalEnabled).length;
  const projects = snap.projects || [];

  const cardsHtml =
    projects.length === 0
      ? `<div class="list-box"><div class="empty-state">${escapeHtml(t('emptyProjects'))}</div></div>`
      : `<div class="projects-stack">${projects
          .map((proj) => {
            const expanded = uiState.expandedProjects.has(proj.path);
            const localCount = proj.enabledPlugins.length;
            const totalActive = globalEnabledCount + localCount;
            const countText =
              localCount > 0
                ? t('enabledCountWithLocal', { total: totalActive, local: localCount })
                : t('enabledCount', { count: totalActive });

            let innerBody = '';
            if (!proj.exists) {
              innerBody = `<div class="missing-warning">${escapeHtml(t('missingProjectDir'))}</div>`;
            } else if (snap.plugins.length === 0) {
              innerBody = `<div class="empty-state">${escapeHtml(t('emptyPool'))}</div>`;
            } else if (visiblePlugins.length === 0) {
              innerBody = `<div class="empty-state">${escapeHtml(t('emptySearch', { query: uiState.searchQuery }))}</div>`;
            } else {
              innerBody = visiblePlugins
                .map((plugin) => renderProjectPluginRow(proj, plugin))
                .join('');
            }

            return `
              <div class="project-box ${expanded ? 'is-expanded' : ''}" data-project-card="${escapeHtml(proj.path)}">
                <div class="project-header" data-action="toggle-expand" data-project-path="${escapeHtml(proj.path)}">
                  <div class="project-header-left">
                    <svg class="chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="6 4 10 8 6 12"></polyline>
                    </svg>
                    <div class="project-meta">
                      <span class="project-name" title="${escapeHtml(proj.name)}">${escapeHtml(proj.name)}</span>
                      <span class="project-path" title="${escapeHtml(proj.path)}">${escapeHtml(proj.path)}</span>
                    </div>
                  </div>
                  <div class="project-header-right">
                    <span class="project-count-pill">${escapeHtml(countText)}</span>
                    <button
                      type="button"
                      class="project-remove-btn"
                      data-action="remove-project"
                      data-project-path="${escapeHtml(proj.path)}"
                      data-project-source="${escapeHtml(proj.source)}"
                      title="${escapeHtml(proj.source === 'manual' ? t('removeProjectTitle') : t('hideProjectTitle'))}"
                    >×</button>
                  </div>
                </div>
                <div class="project-body ${expanded ? '' : 'hidden'}">
                  ${innerBody}
                </div>
              </div>
            `;
          })
          .join('')}</div>`;

  return `
    <section class="section" id="projects-section">
      <div class="section-header">
        <div class="section-heading-static">
          <span class="section-title">${escapeHtml(t('projectsSectionTitle'))}</span>
          <span class="count-circle">${projects.length}</span>
        </div>
        <button type="button" class="ghost-btn ${uiState.showAddProject ? 'active' : ''}" data-action="toggle-add-project">
          + ${escapeHtml(t('addProjectBtn'))}
        </button>
      </div>
      <div class="add-project-bar ${uiState.showAddProject ? '' : 'hidden'}">
        <div class="field-row">
          <input
            type="text"
            id="add-project-path"
            class="text-input"
            placeholder="${escapeHtml(t('addProjectPlaceholder'))}"
          />
          <button type="button" class="btn-primary" data-action="submit-add-project">${escapeHtml(t('confirmAddBtn'))}</button>
        </div>
      </div>
      ${cardsHtml}
    </section>
  `;
}

function renderSettingsPanel(snap) {
  const s = snap.settings || {};
  const langPref = s.language || 'auto';

  return `
    <div class="settings-panel ${uiState.showSettings ? '' : 'hidden'}" id="settings-panel">
      <div class="settings-row-inline">
        <span class="field-label">${escapeHtml(t('languageLabel'))}</span>
        <div class="segmented" role="radiogroup" aria-label="${escapeHtml(t('languageLabel'))}">
          <button type="button" class="seg-btn ${langPref === 'auto' ? 'active' : ''}" data-action="set-language" data-lang="auto">${escapeHtml(t('languageAuto'))}</button>
          <button type="button" class="seg-btn ${langPref === 'zh' ? 'active' : ''}" data-action="set-language" data-lang="zh">${escapeHtml(t('languageZh'))}</button>
          <button type="button" class="seg-btn ${langPref === 'en' ? 'active' : ''}" data-action="set-language" data-lang="en">${escapeHtml(t('languageEn'))}</button>
        </div>
      </div>
      <div class="settings-row">
        <label class="field-label" for="pool-dir-input">${escapeHtml(t('poolDirLabel', { defaultDir: s.defaultPoolDir || '' }))}</label>
        <div class="field-row">
          <input
            type="text"
            id="pool-dir-input"
            class="text-input"
            value="${escapeHtml(s.customPoolDir || s.poolDir || '')}"
            placeholder="${escapeHtml(s.defaultPoolDir || '~/.gemini/plugin-pool')}"
          />
          <button type="button" class="btn-primary" data-action="save-pool-dir">${escapeHtml(t('saveBtn'))}</button>
        </div>
      </div>
      <div class="settings-row-inline">
        <span class="field-sub">${escapeHtml(t('gitExcludeLabel'))}</span>
        ${renderPillSwitch({
          checked: s.autoGitExclude !== false,
          disabled: false,
          busy: false,
          attrs: `id="auto-git-exclude" data-action="toggle-git-exclude"`,
          ariaLabel: t('gitExcludeAria'),
        })}
      </div>
      <div class="settings-row">
        <span class="field-sub">${escapeHtml(t('globalPluginsDirLabel'))}</span>
        <span class="meta-path">${escapeHtml(snap.paths?.globalPluginsDir || '')}</span>
        <span class="field-sub" style="margin-top: 4px;">${escapeHtml(t('agyProjectsDirLabel'))}</span>
        <span class="meta-path">${escapeHtml(snap.paths?.agyProjectsDir || '')}</span>
        ${
          s.hiddenCount > 0
            ? `<div style="margin-top: 8px;">
                 <button type="button" class="btn-secondary" data-action="unhide-projects">${escapeHtml(t('unhideProjectsBtn', { count: s.hiddenCount }))}</button>
               </div>`
            : ''
        }
      </div>
      <div class="settings-row">
        <span class="field-label">${escapeHtml(t('uninstallSectionTitle'))}</span>
        <span class="field-sub">${escapeHtml(t('uninstallSectionDesc'))}</span>
        ${
          uiState.showUninstallConfirm
            ? `<div class="uninstall-confirm-box">
                 <div class="preview-note">
                   ${
                     uiState.loadingPreview
                       ? escapeHtml(t('uninstallPreviewLoading'))
                       : uiState.uninstallPreview
                         ? escapeHtml(
                             t('uninstallPreviewSummary', {
                               restored: uiState.uninstallPreview.restoredToGlobal?.length || 0,
                               projects: uiState.uninstallPreview.cleanedProjects?.length || 0,
                             }) +
                               (uiState.uninstallPreview.poolLeftUnrelatedFiles
                                 ? t('uninstallPoolKeptNote')
                                 : '')
                           )
                         : ''
                   }
                 </div>
                 <div class="field-row">
                   <button type="button" class="btn-danger" data-action="confirm-uninstall" ${uiState.uninstalling || uiState.loadingPreview || !uiState.uninstallToken ? 'disabled' : ''}>
                     ${escapeHtml(uiState.uninstalling ? t('uninstallRunning') : t('uninstallConfirmBtn'))}
                   </button>
                   <button type="button" class="btn-secondary" data-action="cancel-uninstall" ${uiState.uninstalling ? 'disabled' : ''}>
                     ${escapeHtml(t('uninstallCancelBtn'))}
                   </button>
                 </div>
               </div>`
            : `<button type="button" class="btn-danger-outline" data-action="open-uninstall">${escapeHtml(t('uninstallPrepareBtn'))}</button>`
        }
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  if (uiState.uninstallDone) {
    const sum = uiState.uninstallDone;
    const bodyText =
      t('uninstallDoneBody', {
        restored: sum.restoredToGlobal?.length || 0,
        projects: sum.cleanedProjects?.length || 0,
      }) + (sum.poolLeftUnrelatedFiles ? t('uninstallPoolKeptNote') : '');
    root.innerHTML = `
      <div class="uninstall-done-card">
        <div class="uninstall-done-title">✓ ${escapeHtml(t('uninstallDoneTitle'))}</div>
        <div class="uninstall-done-body">${escapeHtml(bodyText)}</div>
      </div>
    `;
    return;
  }

  const snap = uiState.snapshot;
  if (!snap) {
    root.innerHTML = `<div class="empty-state">${escapeHtml(t('loading'))}</div>`;
    return;
  }

  const activeEl = document.activeElement;
  const activeId = activeEl?.id || null;
  const selStart = typeof activeEl?.selectionStart === 'number' ? activeEl.selectionStart : null;
  const selEnd = typeof activeEl?.selectionEnd === 'number' ? activeEl.selectionEnd : null;

  const visiblePlugins = filterPlugins(snap.plugins);
  const hasParkedGlobal = snap.plugins.some((p) => !p.globalPresent && !p.hostDisabled);

  root.innerHTML = `
    <header class="topbar">
      <div class="topbar-row">
        <div class="brand">
          <span class="brand-title">${escapeHtml(t('appTitle'))}</span>
          <span class="live-indicator" title="${escapeHtml(t('lastSyncTitle', { time: formatTime(snap.lastSyncAt) }))}">
            <span class="live-dot"></span>
            ${escapeHtml(t('liveSync'))}
          </span>
        </div>
        <div class="topbar-actions">
          <button type="button" class="ghost-btn" data-action="sync-now" title="${escapeHtml(t('syncNowTitle'))}">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6"></path>
              <polyline points="13.5 2.5 13.5 5.5 10.5 5.5"></polyline>
            </svg>
          </button>
          <button type="button" class="ghost-btn ${uiState.showSettings ? 'active' : ''}" data-action="toggle-settings" title="${escapeHtml(t('settingsTitle'))}">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="8" cy="8" r="2.2"></circle>
              <path d="M13.2 8a5.2 5.2 0 0 0-.08-.9l1.38-1.08-1.3-2.25-1.64.66a5.1 5.1 0 0 0-1.56-.9L9.75 1.8h-2.6l-.25 1.73a5.1 5.1 0 0 0-1.56.9l-1.64-.66-1.3 2.25 1.38 1.08a5.2 5.2 0 0 0 0 1.8L2.4 9.98l1.3 2.25 1.64-.66c.47.39 1 .7 1.56.9l.25 1.73h2.6l.25-1.73c.56-.2 1.09-.51 1.56-.9l1.64.66 1.3-2.25-1.38-1.08c.05-.3.08-.6.08-.9Z"></path>
            </svg>
          </button>
        </div>
      </div>
      <div class="search-wrap">
        <svg class="search-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="7" cy="7" r="4.8"></circle>
          <line x1="10.6" y1="10.6" x2="14" y2="14"></line>
        </svg>
        <input
          type="text"
          id="plugin-search"
          class="search-input"
          placeholder="${escapeHtml(t('searchPlaceholder'))}"
          value="${escapeHtml(uiState.searchQuery)}"
        />
        ${uiState.searchQuery ? `<button type="button" class="search-clear" data-action="clear-search" title="${escapeHtml(t('clearSearchTitle'))}">×</button>` : ''}
      </div>
    </header>
    ${renderSettingsPanel(snap)}
    ${renderGlobalSection(snap, visiblePlugins)}
    ${renderProjectsSection(snap, visiblePlugins)}
    ${hasParkedGlobal ? `<footer class="parked-footer-tip">${escapeHtml(t('parkedFooterTip', { poolDir: snap.paths?.poolDir || '~/.gemini/plugin-pool' }))}</footer>` : ''}
  `;

  if (activeId) {
    const restored = document.getElementById(activeId);
    if (restored) {
      restored.focus();
      if (selStart !== null && selEnd !== null && typeof restored.setSelectionRange === 'function') {
        restored.setSelectionRange(selStart, selEnd);
      }
    }
  }
}

function jumpToGlobalPlugin(pluginDir) {
  if (uiState.globalCollapsed) {
    uiState.globalCollapsed = false;
    render();
  }
  let target = document.querySelector(`[data-global-dir="${CSS.escape(pluginDir)}"]`);
  if (!target && uiState.searchQuery) {
    uiState.searchQuery = '';
    render();
    target = document.querySelector(`[data-global-dir="${CSS.escape(pluginDir)}"]`);
  }
  if (!target) return;

  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('flash-highlight');
  void target.offsetWidth;
  target.classList.add('flash-highlight');
  setTimeout(() => target.classList.remove('flash-highlight'), 1700);
}

async function handleToggleGlobal(pluginDir, enabled) {
  const key = `global:${pluginDir}`;
  if (uiState.busyKeys.has(key)) return;
  uiState.busyKeys.add(key);
  const plugin = uiState.snapshot?.plugins?.find((p) => p.dir === pluginDir);
  const label = plugin?.displayName || pluginDir;
  render();
  try {
    const next = await callTool('pm_toggle_global', { pluginDir, enabled });
    applySnapshot(next);
    if (next?.lastNotice) {
      showToast(next.lastNotice, 'info', 4200);
    } else {
      showToast(enabled ? t('toastGlobalEnabled', { name: label }) : t('toastGlobalDisabled', { name: label }));
    }
  } catch (err) {
    showToast(err.message || t('toastGlobalToggleFailed'), 'error', 4200);
    await refreshFullState();
  } finally {
    uiState.busyKeys.delete(key);
    render();
  }
}

async function handleToggleProjectPlugin(projectPath, pluginDir, enabled) {
  const key = `project:${projectPath}:${pluginDir}`;
  if (uiState.busyKeys.has(key)) return;
  uiState.busyKeys.add(key);
  render();
  try {
    const next = await callTool('pm_toggle_project_plugin', {
      projectPath,
      pluginDir,
      enabled,
    });
    applySnapshot(next);
    if (next?.lastNotice) {
      showToast(next.lastNotice, 'info', 4200);
    }
  } catch (err) {
    showToast(err.message || t('toastProjectToggleFailed'), 'error', 4200);
    await refreshFullState();
  } finally {
    uiState.busyKeys.delete(key);
    render();
  }
}

async function refreshFullState() {
  try {
    const snap = await callTool('pm_get_state', {});
    applySnapshot(snap);
  } catch {
    // ignore transient failures
  }
}

async function pollRevision() {
  if (!uiState.connected || uiState.polling || uiState.busyKeys.size > 0) return;
  if (document.visibilityState === 'hidden') return;
  uiState.polling = true;
  try {
    const info = await callTool('pm_poll_version', {});
    if (
      info &&
      typeof info.revision === 'number' &&
      (!uiState.snapshot || info.revision !== uiState.snapshot.revision)
    ) {
      await refreshFullState();
    }
  } catch {
    // ignore transient errors
  } finally {
    uiState.polling = false;
  }
}

function startLivePolling() {
  if (uiState.pollTimer) clearInterval(uiState.pollTimer);
  uiState.pollTimer = setInterval(pollRevision, 2000);
  if (!uiState.pollingListenersBound) {
    uiState.pollingListenersBound = true;
    window.addEventListener('focus', () => pollRevision());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') pollRevision();
    });
  }
}

// Event delegation
document.addEventListener('input', (e) => {
  const target = e.target;
  if (target && target.id === 'plugin-search') {
    uiState.searchQuery = target.value;
    render();
  }
});

document.addEventListener('change', async (e) => {
  const target = e.target;
  if (!target || !target.dataset) return;
  const action = target.dataset.action;

  if (action === 'toggle-global') {
    await handleToggleGlobal(target.dataset.pluginDir, target.checked);
  } else if (action === 'toggle-project-plugin') {
    await handleToggleProjectPlugin(
      target.dataset.projectPath,
      target.dataset.pluginDir,
      target.checked
    );
  } else if (action === 'toggle-git-exclude') {
    try {
      const next = await callTool('pm_update_settings', {
        autoGitExclude: target.checked,
      });
      applySnapshot(next);
      showToast(t('toastGitExcludeSaved'));
    } catch (err) {
      showToast(err.message || t('toastSettingsFailed'), 'error');
    }
  }
});

async function loadUninstallPreview() {
  uiState.loadingPreview = true;
  uiState.uninstallPreview = null;
  uiState.uninstallToken = null;
  render();
  try {
    const payload = await callTool('pm_preview_uninstall', {});
    uiState.uninstallPreview = payload?.preview || null;
    uiState.uninstallToken = payload?.confirmToken || null;
  } catch (err) {
    showToast(err.message || t('uninstallFailed'), 'error', 4000);
  } finally {
    uiState.loadingPreview = false;
    render();
  }
}

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;

  if (action === 'jump-global') {
    e.stopPropagation();
    jumpToGlobalPlugin(btn.dataset.pluginDir);
    return;
  }

  if (action === 'toggle-global-section') {
    uiState.globalCollapsed = !uiState.globalCollapsed;
    render();
    return;
  }

  if (action === 'ask-delete-plugin') {
    e.stopPropagation();
    uiState.confirmDeletePluginDir = btn.dataset.pluginDir;
    render();
    return;
  }

  if (action === 'cancel-delete-plugin') {
    e.stopPropagation();
    uiState.confirmDeletePluginDir = null;
    render();
    return;
  }

  if (action === 'confirm-delete-plugin') {
    e.stopPropagation();
    const pluginDir = btn.dataset.pluginDir;
    const key = `delete:${pluginDir}`;
    if (uiState.busyKeys.has(key)) return;
    const plugin = uiState.snapshot?.plugins?.find((p) => p.dir === pluginDir);
    const label = plugin?.displayName || pluginDir;
    uiState.busyKeys.add(key);
    render();
    try {
      const next = await callTool('pm_delete_plugin', { pluginDir });
      uiState.confirmDeletePluginDir = null;
      applySnapshot(next);
      showToast(next?.lastNotice || t('toastPluginDeleted', { name: label }));
    } catch (err) {
      showToast(err.message || t('toastPluginDeleteFailed'), 'error', 4200);
      await refreshFullState();
    } finally {
      uiState.busyKeys.delete(key);
      render();
    }
    return;
  }

  if (action === 'set-language') {
    const lang = btn.dataset.lang;
    try {
      const next = await callTool('pm_update_settings', { language: lang });
      applySnapshot(next);
      showToast(t('toastLanguageSaved'));
    } catch (err) {
      showToast(err.message || t('toastSettingsFailed'), 'error');
    }
    return;
  }

  if (action === 'remove-project') {
    e.stopPropagation();
    const projectPath = btn.dataset.projectPath;
    const isAuto = btn.dataset.projectSource !== 'manual';
    try {
      const next = await callTool('pm_remove_project', {
        projectPath,
        isAutoDiscovered: isAuto,
      });
      uiState.expandedProjects.delete(projectPath);
      applySnapshot(next);
      showToast(isAuto ? t('toastProjectHidden') : t('toastProjectRemoved'));
    } catch (err) {
      showToast(err.message || t('toastRemoveFailed'), 'error');
    }
    return;
  }

  if (action === 'toggle-expand') {
    const projectPath = btn.dataset.projectPath;
    if (uiState.expandedProjects.has(projectPath)) {
      uiState.expandedProjects.delete(projectPath);
    } else {
      uiState.expandedProjects.add(projectPath);
    }
    render();
    return;
  }

  if (action === 'clear-search') {
    uiState.searchQuery = '';
    render();
    return;
  }

  if (action === 'toggle-settings') {
    uiState.showSettings = !uiState.showSettings;
    render();
    return;
  }

  if (action === 'toggle-add-project') {
    uiState.showAddProject = !uiState.showAddProject;
    render();
    if (uiState.showAddProject) {
      const input = document.getElementById('add-project-path');
      if (input) input.focus();
    }
    return;
  }

  if (action === 'submit-add-project') {
    const input = document.getElementById('add-project-path');
    const rawPath = input?.value?.trim();
    if (!rawPath) {
      showToast(t('toastEnterProjectPath'), 'error');
      return;
    }
    try {
      const next = await callTool('pm_add_project', { projectPath: rawPath });
      uiState.showAddProject = false;
      const targetPath = next?.addedProjectPath;
      const added = targetPath
        ? next?.projects?.find((p) => p.path === targetPath)
        : next?.projects?.find((p) => p.path.toLowerCase() === rawPath.toLowerCase());
      if (added) uiState.expandedProjects.add(added.path);
      applySnapshot(next);
      showToast(t('toastProjectAdded'));
    } catch (err) {
      showToast(err.message || t('toastAddProjectFailed'), 'error', 3800);
    }
    return;
  }

  if (action === 'sync-now') {
    try {
      const next = await callTool('pm_sync_now', {});
      applySnapshot(next);
      showToast(t('toastSynced'));
    } catch (err) {
      showToast(err.message || t('toastSyncFailed'), 'error');
    }
    return;
  }

  if (action === 'save-pool-dir') {
    const input = document.getElementById('pool-dir-input');
    const poolDir = input?.value?.trim() || '';
    try {
      const next = await callTool('pm_update_settings', { poolDir });
      applySnapshot(next);
      showToast(t('toastPoolUpdated'));
    } catch (err) {
      showToast(err.message || t('toastPoolUpdateFailed'), 'error');
    }
    return;
  }

  if (action === 'unhide-projects') {
    try {
      const next = await callTool('pm_unhide_all_projects', {});
      applySnapshot(next);
      showToast(t('toastUnhidden'));
    } catch (err) {
      showToast(err.message || t('toastUnhideFailed'), 'error');
    }
    return;
  }

  if (action === 'open-uninstall') {
    uiState.showUninstallConfirm = true;
    await loadUninstallPreview();
    return;
  }

  if (action === 'cancel-uninstall') {
    uiState.showUninstallConfirm = false;
    uiState.uninstallPreview = null;
    uiState.uninstallToken = null;
    render();
    return;
  }

  if (action === 'confirm-uninstall') {
    if (uiState.uninstalling || !uiState.uninstallToken) return;
    uiState.uninstalling = true;
    if (uiState.pollTimer) {
      clearInterval(uiState.pollTimer);
      uiState.pollTimer = null;
    }
    render();
    try {
      const payload = await callTool('pm_prepare_uninstall', {
        confirmToken: uiState.uninstallToken,
      });
      uiState.uninstallDone = payload?.summary || { restoredToGlobal: [], cleanedProjects: [] };
      uiState.uninstalling = false;
      render();
    } catch (err) {
      uiState.uninstalling = false;
      startLivePolling();
      showToast(err.message || t('uninstallFailed'), 'error', 4200);
      render();
    }
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target?.id === 'add-project-path') {
    document.querySelector('[data-action="submit-add-project"]')?.click();
  }
});

// Register MCP App handlers BEFORE connect()
app.ontoolresult = (result) => {
  if (result?.structuredContent && Array.isArray(result.structuredContent.plugins)) {
    applySnapshot(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx?.locale && ctx.locale !== uiState.hostLocale) {
    uiState.hostLocale = ctx.locale;
    render();
  }
};

async function init() {
  try {
    await app.connect();
    uiState.connected = true;
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (ctx?.locale) uiState.hostLocale = ctx.locale;

    if (!uiState.snapshot) {
      await refreshFullState();
    }
    startLivePolling();
  } catch (err) {
    const root = document.getElementById('app');
    if (root) {
      root.innerHTML = `<div class="empty-state">${escapeHtml(t('initFailed', { error: err?.message || String(err) }))}</div>`;
    }
  }
}

init();
