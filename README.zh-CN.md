# AGY Projects Plugin Manager

[English](./README.md)

为 **Google Antigravity 桌面端**打造的原生 **跨项目插件管理面板**（MCP App，同时支持**右侧辅助面板**与**左侧导航全页**入口）。在一块原生风格的界面里统一管理 **全局** 与 **所有已登记项目** 的插件分配，内置本地插件池与一键无损卸载。

![AGY Projects Plugin Manager 预览](./assets/preview.png)

## 环境要求

- **Google Antigravity App v2.34.0+**（可视化侧面板与全页入口依赖桌面端 MCP Apps 支持；纯终端 `agy` CLI 无法渲染交互面板）。
- **Node.js >= 20**。发布产物 `dist/` 已预先打包为单文件，安装后无需额外执行 `npm install`。
- **支持平台**：Windows、macOS、Linux。

## 核心功能

- **跨项目可视化总览**：自动发现 Antigravity 本机登记的全部项目（`~/.gemini/config/projects/*.json`，自动过滤 sidecar），亮暗双主题与原生设置页保持一致，并支持手动添加本地项目。
- **安全本地插件池（默认 `~/.gemini/plugin-pool/`）**：自动备份已安装插件，支持在设置中或通过 `AGY_PLUGIN_POOL_DIR` 自定义插件池路径，并通过归属清单 `.agy-pm-pool.json` 严格隔离，同步、迁移或卸载清理时绝不覆盖或误删自定义目录中的无关文件。
- **软链接与 Windows Junction 友好**：完整支持通过软链接（`ln -s`）或 Windows 目录联接安装的社区插件；同步到插件池时自动物化为独立副本，关闭全局或删除时**仅解除链接本身、绝不触碰原源码仓库**，重新开启全局或执行安全卸载时自动还原原软链接。
- **原生状态感知与高性能版本防丢**：
  - 对 `~/.gemini/config/config.json` 保持**严格只读**，准确识别原生设置中已停用的插件，绝不改写宿主配置；
  - 采用有界内存流式 SHA-256 目录指纹（全文件 64 KB 分块读取，零漏检），在移除或归并项目副本前自动识别本地修改与异版本，并备份至 `${PLUGIN_DATA}/backups/`。
- **全局与项目联动**：
  - 全局已启用的插件在各项目中显示为**已开启的柔和灰蓝锁定开关**，名字旁带 **`Global` 标签**；
  - 鼠标悬浮 **`Global`** 提示已在全局启用，点击平滑滚动跳转到全局区域并高亮定位；
  - 全局启用某插件时自动清理各项目受管副本，后续关闭全局时所有项目同步恢复关闭。
- **Git 与 Worktree 友好**：单项目启用插件时写入 `<项目>/.agents/plugins/<插件名>/`，并自动将 `.agents/plugins/` 写入仓库本地 `info/exclude`（同时兼容标准 `.git/` 目录与 Git worktree `.git` 文件，绝不改写 `.gitignore`）。
- **实时自动同步与中英双语**：实时监听全局插件目录、插件池、项目注册表、项目 `.agents/plugins/` 与 `config.json`；默认跟随系统语言切换中/英文（其余语言默认英文），可在设置中随时切换。

## 本地文件触达与安全透明度

本插件完全基于 Antigravity 官方标准 MCP App 扩展面在本地运行：**不修改客户端 `.asar`、不注入 DevTools CDP、无暗藏遥测、运行时零外网请求**。

| 本地路径 | 权限 | 用途说明 |
| :--- | :--- | :--- |
| `~/.gemini/config/config.json` | **仅只读** | 感知原生 `plugins.<dir>.enabled === false` 禁用状态 |
| `~/.gemini/config/projects/*.json` | **仅只读** | 自动发现 Antigravity 已登记项目（过滤 sidecar） |
| `~/.gemini/config/plugins/<dir>/` | 读 / 写 | 启用或停放全局插件（对软链接仅解链，不触碰源目录） |
| `~/.gemini/plugin-pool/` | 读 / 写 | 本地插件停放池与 `.agy-pm-pool.json` 归属清单 |
| `<project>/.agents/plugins/<dir>/` | 读 / 写 | 按项目部署的独立插件副本 |
| `<project>/.git/info/exclude` | 读 / 写 | 写入或清理受管的 `.agents/plugins/` 忽略规则（兼容 worktree） |
| `${PLUGIN_DATA}/` | 读 / 写 | 保存 `state.json` 及异版本项目副本 `backups/` |

## 兼容性与已知边界

- **无项目对话（No Project）**：通过本面板关闭某个插件的**全局管理**并改为按项目分配后，未归属任何项目的对话将无法使用该插件。若希望在原本的无项目闲聊中使用插件，建议新建一个专用项目（如 `General` 或 `闲聊对话`）并在其中启用。
- **官方内置插件市场（Agent Marketplace）插件与停放仓机制**：关闭某个插件的「全局管理」开关时，本插件会将其安全停放至 `~/.gemini/plugin-pool/` 而非修改 `config.json`。停放期间，该插件（及其原生 OAuth 账号连接/更新入口）会暂时从 Antigravity 原生 **Customizations → Plugins** 列表中消失；文件与配置均完整保留，重新开启全局或执行**安全卸载**即可立即恢复。
- **硬编码全局路径的第三方社区插件**：使用 `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` 的规范插件均可无缝按项目隔离；少数在 `hooks.json` 或脚本里写死 `~/.gemini/config/plugins/<dir>/...` 的早期社区插件，在「关全局 + 仅开单项目」模式下可能会因对方路径假设而报错。
- **超大依赖插件与 Windows 运行中文件锁**：单项目隔离会为每个启用的项目复制独立插件目录，若单个社区插件自带数百 MB 的 `node_modules` / `.venv` / 本地模型，在多个项目中同时开启会相应增加磁盘占用；Windows 下若目标插件包含正在运行的原生可执行程序或被占用的 SQLite 文件，关闭全局时可能触发文件锁保护提示，待进程退出后重试即可，不会损坏原有文件。

## 安装方式

### 方式 1：使用官方 `agy` CLI 安装
```bash
agy plugin install https://github.com/dismasted-826/agy-projects-plugin-manager.git
```

### 方式 2：克隆源码构建并安装到本机
```bash
git clone https://github.com/dismasted-826/agy-projects-plugin-manager.git
cd agy-projects-plugin-manager
npm install
npm run build
npm run install:local
```

### 方式 3：跨平台一键脚本
- **Windows (PowerShell)**：
  ```powershell
  irm https://raw.githubusercontent.com/dismasted-826/agy-projects-plugin-manager/main/scripts/install.ps1 | iex
  ```
- **macOS / Linux**：
  ```bash
  curl -fsSL https://raw.githubusercontent.com/dismasted-826/agy-projects-plugin-manager/main/scripts/install.sh | sh
  ```

## 环境变量（可选）

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `AGY_GEMINI_DIR` | `~/.gemini` | 覆盖基础 Gemini 配置目录 |
| `AGY_PLUGINS_DIR` | `~/.gemini/config/plugins` | 覆盖全局 Antigravity 插件目录 |
| `AGY_PLUGIN_POOL_DIR` | `~/.gemini/plugin-pool` | 覆盖默认本地插件池路径 |
| `AGY_PROJECTS_DIR` | `~/.gemini/config/projects` | 覆盖 Antigravity 项目注册表目录 |

## 无损卸载

- **推荐方式（面板内一键操作）**：卸载前在 **Plugin Manager → 设置（⚙）→ 安全卸载** 中一键还原全部插件（含原始软链接）、清理受管项目副本与 `info/exclude` 记录并清除插件池残留，再去 Antigravity **Customizations → Plugins** 删除本插件即可。
- **命令行卸载（源码目录内）**：运行 `npm run uninstall:local`（或执行 `scripts/uninstall.ps1` / `scripts/uninstall.sh`）。
- **若已直接在原生界面删除本插件**：停放在插件池里的插件并未丢失（目录内附带 `README_RESTORE.txt` 还原说明），直接将 `~/.gemini/plugin-pool/` 中的插件文件夹移回 `~/.gemini/config/plugins/` 即可恢复。

## 开源协议

MIT
