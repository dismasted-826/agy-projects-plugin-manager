# AGY Projects Plugin Manager

[简体中文](./README.zh-CN.md)

A native **cross-project plugin management panel** (MCP App, supporting both the **side pane** and **full-page left sidebar**) for **Google Antigravity**. View and manage plugins across **Global** and **all registered Projects** in one unified visual interface, backed by a local plugin pool and one-click lossless uninstall.

![AGY Projects Plugin Manager Preview](./assets/preview.png)

## Requirements

- **Google Antigravity App v2.34.0+** (interactive MCP App views require the desktop app; `agy` CLI does not render visual MCP App panes).
- **Node.js >= 20**. Pre-bundled `dist/` artifacts require zero runtime `npm install`.
- **Platforms**: Windows, macOS, and Linux.

## Features

- **Cross-Project Visual Overview**: Automatically discovers all projects registered in Antigravity (`~/.gemini/config/projects/*.json`, filtering out sidecars) in a native light/dark panel, and supports adding local project folders manually.
- **Unified Local Plugin Pool (`~/.gemini/plugin-pool/`)**: Automatically backs up discovered plugins into a local pool (configurable in Settings or via `AGY_PLUGIN_POOL_DIR`) with explicit ownership tracking (`.agy-pm-pool.json`) so unrelated files or unmanaged folders in custom pool directories are never overwritten or deleted.
- **Symlink & Junction Friendly**: Discovers community plugins installed via symlinks or Windows directory junctions, materializes self-contained backups in the pool, unlinks only the link itself on disable/delete without touching your source repository, and restores the original symlink on global re-enable or Clean Uninstall.
- **Host-Aware & Fast Version Protection**:
  - Reads Antigravity's native `~/.gemini/config/config.json` **strictly read-only** to respect plugins disabled in native Settings without ever modifying `config.json`.
  - Uses bounded-memory streaming SHA-256 fingerprinting (64 KB chunked reads across every file) to detect locally modified or divergent project copies and back them up to `${PLUGIN_DATA}/backups/` before removal.
- **Global-to-Project Linkage**:
  - Plugins enabled globally appear **checked and locked (muted blue)** under every project with a **`Global`** badge beside the name.
  - Hovering **`Global`** explains it is globally enabled; clicking smoothly jumps to and highlights that plugin in the **Global** section.
  - Enabling a plugin globally cleans managed per-project copies so disabling it globally later turns it off across all projects.
- **Git & Worktree Friendly**: Writes per-project copies to `<project>/.agents/plugins/<dir>/` and appends `.agents/plugins/` to the repository's local `info/exclude` (supporting both standard `.git/` directories and Git worktree `.git` files, never modifying `.gitignore`).
- **Real-Time Live Sync & Bilingual UI**: Watches global plugins, pool, project registry, project `.agents/plugins/`, and `config.json` in real time; auto-detects Chinese / English from system locale (defaults to English for other locales), switchable in Settings.

## Local Files & Security Transparency

This plugin runs 100% locally via the standard Antigravity MCP App surface: **no client `.asar` patching, no DevTools CDP injection, no telemetry, and no outbound network requests at runtime**.

| Path | Access | Purpose |
| :--- | :--- | :--- |
| `~/.gemini/config/config.json` | **Read-only** | Detects native `plugins.<dir>.enabled === false` overrides |
| `~/.gemini/config/projects/*.json` | **Read-only** | Discovers Antigravity registered projects (ignoring sidecars) |
| `~/.gemini/config/plugins/<dir>/` | Read / Write | Enables or parks global plugins (unlinks symlinks without touching targets) |
| `~/.gemini/plugin-pool/` | Read / Write | Local plugin vault + `.agy-pm-pool.json` ownership manifest |
| `<project>/.agents/plugins/<dir>/` | Read / Write | Materialized per-project plugin copies |
| `<project>/.git/info/exclude` | Read / Write | Appends/removes managed `.agents/plugins/` exclude lines (worktree-aware) |
| `${PLUGIN_DATA}/` | Read / Write | Persists `state.json` and divergent project copy `backups/` |

## Compatibility & Known Limitations

- **Conversations outside any project ("No Project")**: Once you turn off a plugin in **Global** to manage it per project, conversations opened outside any project cannot load that plugin. Create a dedicated casual project (e.g., `General` or `Chat`) and enable your desired plugins there if needed.
- **Official Agent Marketplace plugins (Vault Parking)**: Turning off a plugin in **Global** safely parks its folder in `~/.gemini/plugin-pool/` rather than editing `config.json`. While parked, the plugin (along with its native OAuth account or update entry) temporarily disappears from Antigravity's native **Customizations → Plugins** list. Your files and settings remain intact; re-enabling it globally or running **Clean Uninstall** restores it immediately.
- **Community plugins with hardcoded global paths**: Standard plugins using `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` work seamlessly per project. Early community plugins that hardcode `~/.gemini/config/plugins/<dir>/...` in `hooks.json` or scripts may fail when disabled globally and enabled only in a project.
- **Large dependency bundles & Windows file locks**: Per-project isolation copies plugin directories into each enabled project, so heavy plugins bundling large `node_modules` / `.venv` / model weights use proportional disk space per project. On Windows, toggling off a plugin with running native executables or locked SQLite handles may report a file-lock error until the active process exits; no files are corrupted.

## Installation

### Option 1: Official Antigravity CLI
```bash
agy plugin install https://github.com/dismasted-826/agy-projects-plugin-manager.git
```

### Option 2: Clone, Build & Install Locally
```bash
git clone https://github.com/dismasted-826/agy-projects-plugin-manager.git
cd agy-projects-plugin-manager
npm install
npm run build
npm run install:local
```

### Option 3: One-Line Scripts
- **Windows (PowerShell)**:
  ```powershell
  irm https://raw.githubusercontent.com/dismasted-826/agy-projects-plugin-manager/main/scripts/install.ps1 | iex
  ```
- **macOS / Linux**:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/dismasted-826/agy-projects-plugin-manager/main/scripts/install.sh | sh
  ```

## Environment Variables (Optional)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `AGY_GEMINI_DIR` | `~/.gemini` | Override base Gemini config directory |
| `AGY_PLUGINS_DIR` | `~/.gemini/config/plugins` | Override global Antigravity plugins directory |
| `AGY_PLUGIN_POOL_DIR` | `~/.gemini/plugin-pool` | Override default local plugin pool location |
| `AGY_PROJECTS_DIR` | `~/.gemini/config/projects` | Override Antigravity project registry directory |

## Clean Uninstall

- **Recommended (In-App)**: Open **Plugin Manager → Settings (⚙) → Clean Uninstall** to restore all parked plugins (including original symlinks), remove manager-deployed project copies and `info/exclude` lines, and clean pool/data files in one click, then remove this plugin in Antigravity **Customizations → Plugins**.
- **Via CLI (from cloned repo)**: Run `npm run uninstall:local` (or `scripts/uninstall.ps1` / `scripts/uninstall.sh`).
- **If already deleted in Antigravity UI**: Parked plugins are still safe in `~/.gemini/plugin-pool/` (with a `README_RESTORE.txt` guide inside). Move those folders back into `~/.gemini/config/plugins/`.

## License

MIT
