# Better Tasks for DSH Desktop

DSH 侧栏任务泳道：共享原生 Pin、独立任务输入、Final 预览与任务卡片问答。

## 按 DSH 版本安装

**DSH Desktop `0.4.0-rc.2` 对应 Better Tasks `0.5.7`（GitHub Pre-release）。** [下载完整七包](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.4.0-rc.2-tasks-v0.5.7>) · [适配与验包记录](docs/dsh-0.4.0-rc.2-candidate.md)。六包按 rc.2 源码与官方包重建；本次以精确 rc.2 的隔离 Web 门禁发布，Desktop 原生冷启动记录待本机升级后补做。

**DSH Desktop `0.4.0-rc.1` 对应 Better Tasks `0.5.6`（GitHub Pre-release）。** [下载完整七包](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.4.0-rc.1-tasks-v0.5.6>) · [适配与验包记录](docs/dsh-0.4.0-rc.1-candidate.md)。短暂重连不再让任务卡集体闪红；连接连续 3 秒未恢复时仅在列表顶部提示。六个界面包沿用 0.5.5 的归档，不能复用 0.3 的界面包。

**DSH Desktop `0.3.0-rc.5` 对应 Better Tasks `0.5.3`（GitHub Pre-release）。** [下载完整七包](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.3.0-rc.5-tasks-v0.5.3>) · [适配与验包记录](<docs/dsh-0.3.0-rc.5-candidate.md>)。六个 fork 按 rc.5 重建，不能沿用 rc.4 归档。

**DSH Desktop `0.3.0-rc.4` 对应 Better Tasks `0.5.2`。** [下载完整七包](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.3.0-rc.4-tasks-v0.5.2>) · [适配与验包记录](<docs/dsh-0.3.0-rc.4-candidate.md>)。六个 fork 必须与运行时完全匹配，不能沿用 rc.3 归档。

**DSH Desktop `0.2.2-rc.5` 对应 Better Tasks `0.4.9`（GitHub Pre-release）。** 本版沿用 0.4.8 功能，按 rc.5 重建六个 fork；不跨 RC 混装。见 [rc.5 安装说明](<docs/install-rc5.md>)。

**rc.3 分发组合：DSH Desktop `0.2.2-rc.3` + Better Tasks `0.4.8`（Pre-release）。**

0.4.8 发布已使用的 local.5 执行代码：任务卡与会话行既可合法列表内排序，也可拖入另一主会话的消息区/输入区，向已有草稿插入原生会话引用，不自动发送。修复传输模块漏打包及可选 Remote 子服务访问错误；取消、切会话和真实草稿修改不误提交。合入侧栏期望宽度恢复与标题主要文字色/选中常规字重400。保留初始化、完整顺序持久化、新建置首和子agent状态修复。 引用速度仍受 DSH 原生候选查询影响，本版不声称性能优化。新任务创建成功后直接置首并持久化，不读取原会话日期；刷新、重启、消息与运行状态变化不重排，之后仅手动调整、新任务前插或移除会改变任务序列。已合并初始化优化：不扫描会话历史、按持久化的完整顺序恢复任务，并区分顺序恢复与旧队列导入提示；同时保留子/孙 agent 活跃状态修复；标题统一原生主要文字色，选中采用常规字重400，背景、描边及状态色不变。安装必须取齐[rc.3 完整七包](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.2.2-rc.3-tasks-v0.4.8>)，按[rc.3 安装说明](<docs/install-rc3.md>)处理；npm 主包不是完整运行时组合。以下 rc.2 入口保留供仍在使用 rc.2 的用户。

0.4.1 包含新任务排序与斜杠提交修复，必须同步更新主包和本 Release 的 conversation fork，见[安装说明](<docs/install.md>)。旧 [0.4.0 组合](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.2.2-rc.2-tasks-v0.4.0>)保留供回滚。

| DSH Desktop 运行时 | Better Tasks | 完整安装入口 |
|---|---|---|
| `0.3.0-rc.4` | `0.5.2` | [dsh-v0.3.0-rc.4-tasks-v0.5.2](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.3.0-rc.4-tasks-v0.5.2>)（完整七包） |
| `0.3.0-rc.2` | `0.5.1` | [dsh-v0.3.0-rc.2-tasks-v0.5.1](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.3.0-rc.2-tasks-v0.5.1>)（完整七包） |
| `0.2.2-rc.5` | `0.4.9` | [dsh-v0.2.2-rc.5-tasks-v0.4.9](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.2.2-rc.5-tasks-v0.4.9>)（完整七包） |
| `0.2.2-rc.3` | `0.4.8` | [dsh-v0.2.2-rc.3-tasks-v0.4.8](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.2.2-rc.3-tasks-v0.4.8>)（拖动排序与整会话区引用、宽度恢复） |
| `0.2.2-rc.2` | `0.4.1` | [dsh-v0.2.2-rc.2-tasks-v0.4.1](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.2.2-rc.2-tasks-v0.4.1>)（含输入框回退修复） |
| `0.2.1-rc.2` | `0.3.2` | [历史插件](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/v0.3.2>) + [对应 fork 库](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/better-tasks-forks-0.2.1-rc.2-r1>) |
| `0.2.0-rc.2` | `0.3.1` | [历史发行版](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/v0.3.1>) |

新 tag 统一为 **`dsh-v<DSH版本>-tasks-v<Tasks版本>`**。先确认 Desktop「关于」中的完整运行时版本，再选对应 Release；同一 DSH 线的 Tasks 更新会创建新的组合 tag，旧包保留供回滚。不要跨 RC 运行时版本混装，也不要仅按 GitHub 的 Latest 或 npm latest 安装。

**完整安装 = 插件本体 + 同一 Release 的六个 UI fork，共 7 个 `.tgz`。** 源码 ZIP 和单独 npm 包都不是完整安装包。六个 fork 保留原生包名，属于本项目兼容性修改，并非 DeepSeek 官方发行包。

**实际安装走 [Windows Desktop 安装手册](<docs/install-desktop.md>)。** 旧 Release 内的批量 Desktop CLI 步骤不适用；历史资产保持原样。

1. 选运行时完全匹配的 Release，对照上表下载并校验七包、`release-manifest.json`、`SHA256SUMS.txt` 和启动验证记录。
2. 隔离验证目标组合并备份 Profile。六个 fork 是根依赖，只补齐缺失或不匹配的包；主包才走 Desktop 插件管理器。不是每次都重装七包，也不是一次批量安装。
3. 七包一致后才启用新组合；若需要重启，由用户确认并验收。升级、卸载和故障恢复见[回滚说明](<docs/rollback.md>)。

本次完整 Release 包含最新 `ui-user-questions` 修复。较早的 `better-tasks-forks-0.2.2-rc.2` 是历史 fork 库，不含这次最终修复，不要与本次七包混用。

## Features

- Switch between the native Session browser and a task swimlane in the same sidebar; native search, Workspace grouping, rename, archive and directory operations remain.
- Drag a task card or Session row into the main conversation message/input area to insert a native Session-reference chip into the existing draft without sending. Legal in-list drops still reorder; copy and cancellation never commit a move. [Reference contract](<docs/session-drag-reference.md>).
- Native Pin membership is shared with official Session rows. Better Tasks persists a separate task-card order, not a second membership truth. New Session paths use the same native action and auto-Pin lifecycle hook.
- Cards keep the native running StateDot, localized relative time and current main-view selection. Clicking a card immediately opens its Session. Double-clicking its non-interactive area toggles Final: close immediately when expanded; open only when a current, nonempty Final preview is available.
- Final is a bounded, read-only Host projection (up to 4000 Unicode code points). The currently browsed task does not automatically expand Final for a new idle cycle; manual choices win, and navigation does not retroactively expand it. Cold startup catalog fallback/hydration does not erase saved choices or lower the consumed activity watermark.
- Independent native input surfaces let pinned idle tasks receive messages, commands and skill insertion without changing the main view. Hidden input retains its draft. Ordinary native questions can be answered inside cards through the same draft/settlement owner; plan-review approval stays in its native panel.
- Host-backed settings configure detail/question text size (11–16), default disclosures, native/tasks view, task/project title emphasis, and auto/single/double columns. Auto uses two independent vertical flows only above 528px. Input remains subordinate to expanded Final, rather than pretending every disclosure is display-independent.
- Host-side agent tools let any DSH agent manage this profile's sessions: `session_create`, `sessions_archive` (batch with optional stop-activity), `sessions_unarchive` (idempotent batch restore), `session_status` (activity-ordered list of unarchived sessions with pinned state, `pinned` filter, `archived: true` for restore workflows, and `lastActiveBefore` filtering over the full corpus before the output cap; plus one-session detail), `session_read` (identity, storage path, bounded pages with a backward cursor), `session_prompt` (queue/steer delivery) and `session_wait` (idle/input/timeout with bounded output). They register through the optional tools service, so a profile without it stays bootable, and a conflicting native tool name skips only that one tool.
- Native layout owns sidebar width and collapse. Its last positive width is retained. Windows caption controls remain reachable at zero-width collapse; macOS uses the legal frame-owned `shell.leading` reopen/New Session seat. Browser-style rails keep their existing behavior.

## Distribution and provenance

Each combined release freezes one plugin version and six forks built for the exact upstream DSH tag. Original package names, ModuleLoader identities and licenses are retained; nothing is published to the upstream `@deepseek-ai` npm scope. The release includes sanitized archive/client SHA-256 values and upstream provenance. Existing tags and download URLs are never overwritten.

Source patches live under [src-patches](<src-patches/>), project-owned modules under [src-overlay](<src-overlay/>), and per-line upstream source facts in [versions](<provenance/versions.json>). For the forward-port procedure see [upgrading DSH](<docs/upgrading-dsh-version.md>) and [fork layers](<docs/fork-layers.md>). Release assets contain no real Profile backups, Session stores, credentials, runtime logs or workflow state.

## Development

**仅在 `main` 上开发和提交**；不再维护按功能、发布或 DSH 版本划分的长期分支。已有分支仅保留历史引用。支持版本只由 `main` 上不可变的 `dsh-v<DSH版本>-tasks-v<Tasks版本>` annotated tag 与完整 Release 标记，`main` 的最新提交不等于已经发布或适配完成，详见[发布规范](<docs/release.md>)。

rc.3 的 HOC 与六个 fork 来源见[0.4.2 适配记录](<docs/dsh-0.2.2-rc.3-support.md>)；0.4.8 合并[初始化与完整顺序持久化](<docs/task-order-persistence.md>)，并保留 0.4.4 的[会话活跃状态与选中标题修复](<docs/task-session-activity.md>)。精确七包哈希及启动结果随 Release 的 `validation.json` 交付。rc.2 入口保持不变，不混装旧 rc.3 产物或仅按 npm latest 安装。

侧栏新增按钮、调整排版或适配新 DSH 前，先遵循[侧栏排版与适配规范](<docs/sidebar-layout.md>)；数字、原生语义样式与版本合同分层维护。

Windows Desktop 升级先读[原生冷启动验证路径](<docs/desktop-startup-gate.md>)。使用随附 Node 和[目标源码](<docs/dsh-0.3.0-rc.4-candidate.md>)，以下只做开发回归，不代替七包冷启动：

```powershell
npm ci --ignore-scripts
$env:DSH_FORK_VERSION = '0.3.0-rc.4'
npm run test:prepare  # stage pinned, patched TS test sources; does not rebuild fork artifacts
npm test             # build the main client, then run unit/contract tests
npm run check
```

`npm run build:fork` is a deliberate source-fork rebuild for development, not a routine main release step. It uses the pinned upstream tag and official preset; revalidate changed bytes before deployment. `.srcbuild/` is generated and ignored. Never point a real Profile at the mutable checkout.

Technical unit/package/startup checks do not replace user acceptance. Desktop candidates must cold-start in isolated storage with Cindy disabled, and every sandbox process/listener must be removed before real installation. Functional and appearance acceptance belong to the user; the agent does not automatically restart the real Desktop.
