# Better Tasks：按 DSH 版本发布

## npm 发布现状（2026-12-25）

目标路径与同账号的其他插件一致：GitHub Actions 可信发布（OIDC），不使用 npm token；推送 tag 触发，手动运行默认只验证、显式参数才发布，发布前跑仓库自己的测试与打包校验。

**当前状态：还没有发布 workflow。** npm 包 `@veewo/dsh-better-tasks` 的可信发布连接已在 npm 上建好（`chanyuenpang/dsh-better-tasks` · `publish.yml`，状态 *Pending validation*；约两天内不通过它成功发一次就会过期，过期后删掉重建即可）。

缺的是什么：

- 测试与 fork 构建依赖不在仓库里的上游 DSH 源码包：`scripts/build-forks-from-source.mjs` 要求 `third_party/source/dsh-v<版本>.tar.gz`（脚本只接受本地文件并校验 SHA-256），干净检出里没有它。
- devDependencies 只有 `diff`；`npm test` 会报缺少 `typescript` 等构建期依赖。
- `npm run build`（`lib/client.js`）和 `npm run check` 在干净检出里可以通过；需要 `.srcbuild` 的是 fork 构建与测试。

补齐后要做的：

1. 让干净检出不依赖本机文件就能装、测、打包：把上游源码包的可复现获取方式写进脚本或文档（固定版本与校验和），补齐构建期 devDependencies。
2. 新增 `.github/workflows/publish.yml`（参照 dsh-better-file-viewer 或 dsh-services-manager 的同名文件）：`permissions.id-token: write`，`npm publish` 不带 token；tag 触发正式发布，workflow_dispatch 默认只验证；发布前跑 `npm run check`、`npm test` 及打包校验。
3. tag 沿用本仓库的组合 tag `dsh-v<DSH版本>-tasks-v<Tasks版本>`；workflow 的 tag 校验要按这个格式取 `<Tasks版本>` 并与 `package.json` 比对。
4. 手动只验证一次，全过后再正式发；发完核对 npm 连接为 *Valid*，并从 registry 干净安装主包一次。

**npm 连接的规矩**：新建、修改、删除连接每次都要账号本人过两步验证，等页面回到包的 Settings 页并看到连接在列表里才算存上。**本机 npm token 只是备用**：npm 已明示 2027 年 1 月起吊销绕过两步验证的 token。

## 当前公开组合与 tag 规则

[DSH 0.4.0-rc.2 / Tasks 0.5.7](dsh-0.4.0-rc.2-candidate.md) 使用组合标识 `dsh-v0.4.0-rc.2-tasks-v0.5.7`，2026-12-30 以 GitHub Pre-release 发布：六包按 rc.2 源码与官方包重建（四包客户端字节同 rc.1，`ui-layout`、`ui-conversation` 随上游样式变化），rc.1 的覆盖层与源码补丁全部干净套用；发布依据是精确 rc.2 的隔离 Web 门禁（维护者决定按 Cindy 流程先行发布），Desktop 原生冷启动记录待本机升级后补做，见[validation.json](../provenance/releases/dsh-v0.4.0-rc.2-tasks-v0.5.7.validation.json)。

[DSH 0.4.0-rc.1 / Tasks 0.5.6](dsh-0.4.0-rc.1-candidate.md) 使用组合标识 `dsh-v0.4.0-rc.1-tasks-v0.5.6`。GitHub Pre-release 分发完整七包；[原生启动记录](../provenance/releases/dsh-v0.4.0-rc.1-tasks-v0.5.6.validation.json)。

[DSH 0.4.0-rc.1 / Tasks 0.5.5](https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.4.0-rc.1-tasks-v0.5.5) 于 2026-12-28 通过原生 Desktop 启动门禁，证据见[脱敏记录](<../provenance/releases/dsh-v0.4.0-rc.1-tasks-v0.5.5.validation.json>)。

[DSH 0.3.0-rc.5 / Tasks 0.5.3](<dsh-0.3.0-rc.5-candidate.md>) 使用组合标识 `dsh-v0.3.0-rc.5-tasks-v0.5.3`。GitHub Pre-release 分发完整七包；2026-12-27 通过原生 Desktop 启动门禁，证据见[脱敏记录](<../provenance/releases/dsh-v0.3.0-rc.5-tasks-v0.5.3.validation.json>)。

[DSH 0.3.0-rc.4 / Tasks 0.5.2](<dsh-0.3.0-rc.4-candidate.md>) 使用组合标识 `dsh-v0.3.0-rc.4-tasks-v0.5.2`。GitHub Pre-release 分发完整七包。发布前必须同时验证按路径加载的六个入口、实际 served client 哈希与目标 Desktop 的冷启动，不能仅核对包名和版本。

[DSH 0.3.0-rc.2 / Tasks 0.5.1](<dsh-0.3.0-rc.2-candidate.md>) 使用组合标识 `dsh-v0.3.0-rc.2-tasks-v0.5.1`，不跨 RC 混用。

- DSH Desktop：**0.2.2-rc.5**；Better Tasks：**0.4.9**。
- Git tag / GitHub Release：**`dsh-v0.2.2-rc.5-tasks-v0.4.9`**（Pre-release，GitHub 提供完整七包）。npm 的 `dsh-0.2.2-rc.5` 指向主包 `0.4.9`，`latest` 仍为 `0.4.8`；npm 不是七包安装入口。
- 操作入口：[Windows Desktop 安装手册](<install-desktop.md>)；[rc.5](<install-rc5.md>)、[rc.3](<install-rc3.md>)、[rc.2](<install.md>)页面用于选包、验包与旧 Release 勘误。历史资产保持不变。

今后统一使用 `dsh-v<DSH版本>-tasks-v<Tasks版本>`。DSH 版本写完整，保留 rc 后缀；Tasks 版本仍由插件自己的 manifest 管理。同一 Tasks 源码可适配多条 DSH 线，但每条线都要有独立验证的组合 Release。已发布的 tag 与资产 URL 不移动、不覆盖；内容变化应升 Tasks 版本并创建新组合 tag。面向 RC 运行时的本次组合标记为 GitHub Pre-release，不依赖全局 Latest 作为安装入口。

## 唯一开发分支

- `main` 是唯一日常开发、修复和适配入口；不新建或继续维护 feature/release/按 DSH 版本划分的长期分支。旧分支只作历史引用，不再接收开发提交。
- 2026-11-14 将 `release/0.3.0` 的最新已提交代码 `5c34bef`（Tasks 0.4.1）快进合入 `main`，保留全部 19 个提交的历史；GitHub 默认分支仍为 `main`。
- 支持标记只用 `main` 上的 annotated 组合 tag；源码可以包含尚未发布的新线适配。某条线只有在目标运行时精确组合门禁和完整七包 Release 就绪后，才能宣称支持。
- 从历史 tag 排查问题用 detached checkout 或只读对比；修复最终仍提交到 `main`，不维护旧版本开发分支，不移动历史 tag。
- Tasks 0.4.2 是本轮 rc.3 适配候选，见[适配记录](<dsh-0.2.2-rc.3-support.md>)和[候选安装说明](<install-rc3.md>)。公开 rc.2 / Tasks 0.4.1 入口保留；候选的七包与精确 rc.3 启动证据单独交付，不将源码提交或 tag 当成 GitHub/npm 已发布。

## 本次组合与历史内容

0.5.6 / DSH 0.4.0-rc.1：连接异常不再触发整列卡片红色告警。持续 3 秒后在任务列表顶部提示，恢复时清除。只更新主包，复用 0.5.5 的全部六个 fork 归档。

0.5.5 / DSH 0.4.0-rc.1：修复 0.4 运行时下任务输入面无法发送 prompt。该线把会话状态注册为 `uiSession:sessionStatus` 子服务，经 `ctx.get('uiSession').sessionStatus` 访问会按调用方 inject 校验并抛错；主包改从 store 读取子服务（保留旧代际回退），`ui-user-questions` fork 同样修正。其余五个 fork 与 0.5.4 字节一致；完整七包在 rc.1 Windows Desktop 原生冷启动门禁通过。

0.5.3 / DSH 0.3.0-rc.5：六包按 rc.5 源码与官方包重建，接管模块源码与 rc.4 相同，沿用已审查的源码补丁；主包与 0.5.2 功能相同，`engines.dsh` 与两个 Host peer 精确指定 0.3.0-rc.5。七包与校验过 integrity 的官方 rc.5 包相比仅 `lib/client.js` 不同；完整七包在 rc.5 Windows Desktop 原生冷启动门禁通过后发布，不为修改说明重打包。

0.5.2 / DSH 0.3.0-rc.4：六包按 rc.4 重建，保留原生问答倒计时和任务卡焦点策略。主包包含可选 Host 会话管理工具。安装与发布复用同一批已验证归档，不为修改说明而重打包。

0.5.1 / DSH 0.3.0-rc.2：独立的运行时适配组合，保留原生任务输入、问答结算及任务卡错误反馈；主包显式选择 Profile 中的六个 fork。六包复用已验证的 `0.3.0-rc.2` 归档字节，不重打历史归档，不扩展 Host 会话管理工具。正式组合以随包清单与精确启动证据为准。

0.4.9 / rc.5：保留 0.4.8 功能。六个 fork 沿用 rc.5 隔离候选的归档字节，正式七包重新通过精确 rc.5 Windows Desktop 启动门禁。本轮不纳入其他工作树改动，不安装或重启本机。

0.4.8 发布已使用的 local.5 执行代码：任务卡与会话行既可合法列表内排序，也可拖入另一主会话的消息区/输入区，向已有草稿插入原生会话引用，不自动发送。修复传输模块漏打包及可选 Remote 子服务访问错误；取消、切会话和真实草稿修改不误提交。合入侧栏期望宽度恢复与标题主要文字色/选中常规字重400。保留初始化、完整顺序持久化、新建置首和子agent状态修复。 六个 fork 采用 local.5 的精确已安装字节，正式0.4.8另做完整七包启动门禁；不移动旧tag，不再次安装或重启本机。本版不包含原生引用性能优化；上游讨论见 [#5043 补充反馈](<https://github.com/deepseek-ai/deepseek-harness/discussions/5043#discussioncomment-19649223>)。

0.4.7 / rc.3：发布与已安装 0.4.7-local.2 相同的执行代码。任务标题采用原生灰阶：普通及未选中 hover 使用 label-secondary，选中使用 label-primary（浅色近黑/深色近白）；保留原背景、描边、字号字重和状态色，不再引入蓝色标题。完整保留0.4.6新建置首持久化、0.4.5初始化优化及subagent状态修复，六个 fork 字节不变。本轮仅发布，不再次安装或重启本机。

0.4.6 / rc.3：明确创建成功的新任务直接前插（含复用已 Pin 空白），不读取原会话日期。创建提交期间保护前插显示，迟到 GET 不覆盖；CAS 重试重新锚定最新首项，快速创建按意图串行保存。Host 保存完整顺序，刷新/重建后恢复，除手动调整、新任务前插或移除外不重排。新增实际 Host/Client 接口链路的保存、重建、手动调整后再重建回归。保留0.4.5初始化优化和0.4.4状态/标题修复，六个 fork 原字节不变；旧 tag/assets 不覆盖。

0.4.5 / rc.3：在 0.4.4 的 subagent 活跃态和选中标题修复上，完整合入初始化优化、唯一完整顺序持久化及恢复/旧队列导入提示分离。排序不再调用 listSessions/listEvents 或读取历史首工作时间；旧 native-order schema 保持可读，旧队列只读，导入仍有副作用前栅栏与中断不重试规则。完整七包独立通过本轮启动门禁后交付；六个 fork 不改字节。0.4.4 tag 与资产保留，不覆盖。

0.4.4 / rc.3：在已验证的 0.4.2 上修复子/孙 agent 活跃时任务卡误显示 idle，并用官方主题蓝色标识当前选中会话标题。主包更新，六个 fork 保留 0.4.2 的已验证字节；完整七包有独立最终组合启动证据。0.4.3 是已安装的本地先行候选，不覆盖它的本地包或既有 tag。并行开发的排序重构明确不在这次发布中。GitHub 分发完整七包；npm 只发布 `@veewo/dsh-better-tasks` 主包，不向上游 `@deepseek-ai` scope 发布 fork，且不表示 npm 单包可独立安装。

0.4.2 / rc.3：主包声明 root/hoc 的 `sidebar.session.action`，把原生新会话内容作为第三参 children 交给渲染器；整行受创建权限保护，可选动作不增加服务硬依赖。六个 fork 按精确 rc.3 基线从最新 overlay/patch 重建，保留 workspace picker factory、问答回退、原生 Pin、导航与真实仲裁 Promise。候选使用新的完整七包、清单与独立 rc.3 Desktop 启动证据，不沿用旧 rc.3 库的接受结论。最终结果以随包 `validation.json` 为准。

0.4.1：原生新会话、紧凑导航/More/入口固定；默认强调任务名；按首次实际工作时间补正新任务顺序，保留较晚手动拖拽；rc.2 conversation 返回真实仲裁 Promise，修复斜杠提交 reading catch。主包与 conversation 改变，其他五包沿用已验证字节；不能只按 fork 的上游版本号判断字节一致。

侧栏任务泳道、原生 Pin、Final 预览、独立输入与问答卡片；rc.2 行菜单适配新的 context-menu factory slot，并透传 Workspace/quote/empty-submit 参数。包含最新 questions 修复：问答 composer 选择器失败时退出竞选，让原生输入框回退，不再用区域错误边界吞掉整个输入区。

**完整分发是七个独立 tarball，不是 bundledDependencies 或嵌套 Loader 树。** 六个 fork 保留原生包名、ModuleLoader ID、上游版本及许可证，以 Profile 根依赖安装；插件自身依赖不携带 fork。早期 `better-tasks-forks-0.2.2-rc.2` 库保留为历史资产，不覆盖，其中 questions 包并非本次最终修复字节。

## 一次性准备、构建与审计

1. 确认 GitHub 写权限、源码提交和目标运行时。保留用户未提交的工作，仅显式暂存本次发布文件。
2. 完成全部代码与文档改动，更新目标版本的验包页、[Windows Desktop 安装手册](<install-desktop.md>)、[回滚说明](<rollback.md>)、兼容矩阵和 lockfile 根版本，然后统一验证。发行包的 `INSTALL.md` 应链接到本次版本验包页及维护中的 Desktop 操作手册，避免旧资产里的操作命令成为唯一入口。
3. 使用目标 Desktop 对应的 Node，显式设置 `DSH_FORK_VERSION` 后构建。默认 source lock 为历史基线，不自动选择最新候选。`npm test`、`npm run check`、`scripts/check-upstream-contract.mjs` 可辅助排障，不是额外发布条件。
4. 使用已审查的目标线六个 fork，检查每个包内客户端与 `forks-<目标版本>/` 的哈希一致。不要误打包 npm 官方未修改模块。只有需要改变 fork 字节时才重建 fork，并重新记录来源。
5. 在新的 `releases/<组合tag>/` 打包插件本体一次；其余六包复制已验证字节。检查所有 tar 路径和包名、版本、许可、依赖、bundle patch、源码与客户端哈希。公开包仅含代码、文档和许可证，禁止任何 Profile、凭据、Session、日志、备份或工作流状态。
6. 生成 `release-manifest.json`：组合 tag、两种版本、上游来源、七个文件名/大小/archiveSha256/clientSha256。只用相对文件名，不泄露本机路径。生成 `SHA256SUMS.txt`，附 `INSTALL.md`、`ROLLBACK.md` 和脱敏 `validation.json`。清单副本保存在 provenance 下供源码 tag 追溯。

## 隔离冷启动门禁

Windows Desktop 适配后只验证[目标原生 Desktop 带候选正常启动](desktop-startup-gate.md)，启动通过即可发布，不等功能或视觉验收。按该页准备本次独立目录、核对签名和同值协议授权，再检查原生渲染器和进程清理。不要预跑 Web 探针。

最终七包必须在目标运行时的精确组合中冷启动。独立 DSH_HOME、Profile、Session/ledger 和 Electron user-data；禁用 `dsh-cindy-host`，监听仅 loopback，使用与安装说明相同的 isolated/hoist 策略。不得把沙盒指向真实 Profile 存储。

确认监听地址、实际浏览器核心 shell/侧栏/Session/Workspace/会话激活，无启动错误或可选服务等待死锁，并核对七个 served client 的哈希。只做启动验证，不做功能交互、截图或像素 QA。记录命令、目标版本、隔离 Profile、URL（公开证据移除 token）、浏览器错误与清理结果。退出全部自有沙盒进程并确认监听消失。失败时修复并重跑必要检查，不动真实 DSH。

## 提交、tag 与发布

审查最终 diff，通过后在 `main` 提交准确源码；只推送 `main` 与本次新 annotated tag，不用 `--tags` 批量推送历史标签，不 force push。普通源码/文档提交不创建支持 tag；未完成门禁的新线不得提前打 tag。

```powershell
# 仅在全部发布门禁通过后执行；版本必须替换为本轮已验证的新组合。
$dshVersion = '<已验证的DSH完整版本>'
$tasksVersion = '<新的Tasks版本>'
$tag = "dsh-v$dshVersion-tasks-v$tasksVersion"
if ((git branch --show-current) -ne 'main') { throw 'Release must originate from main' }
git show-ref --verify --quiet "refs/tags/$tag"
if ($LASTEXITCODE -eq 0) { throw 'Tag already exists; do not move it' }
git tag -a $tag -m "Better Tasks $tasksVersion for DSH $dshVersion"
git push origin main
git push origin "refs/tags/$tag"
# gh release create 用 --verify-tag，显式上传审计后的资产；先 draft，上传完成再公开。
```

Release 标题包含 DSH 与 Tasks 两种版本，说明链接固定到该 tag 的安装文档。上传完整七包和清单，不使用会匹配 Profile/日志的递归通配上传。发布后确认非 draft、组合 tag 对应准确提交；匿名逐个下载七包并与清单 SHA-256 对照。GitHub Release 发布与 npm 发布、真实 Profile 安装/重启互相独立，本流程不自动执行后两者。
