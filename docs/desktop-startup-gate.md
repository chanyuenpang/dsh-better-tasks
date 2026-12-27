# Windows Desktop 适配验证：从候选七包到原生冷启动

**维护入口。先构建最终七包，再用已安装、签名正确的目标 Desktop 原生程序启动隔离副本。** 验证的是这个副本的 Host 和 `dsh-app://app/` 渲染器，不是另装的 npm CLI、浏览器 Web 页或正在使用的窗口。仅做启动验证，安装另按[安装手册](install-desktop.md)执行。

## 适配发布只验证一件事

**目标 Desktop 带着本次候选正常启动，即可发布这份候选。** 下文的运行时、加载字节和核心界面用于证明启动的确实是目标组合；隔离和清理用于保护现场。功能、外观及非启动问题留到日常使用，不等用户手验，不再加 Web 探针或测试矩阵。

其他插件可复用此流程，不能照搬七包命令。先在隔离准备阶段把**待测插件**换成本次归档，替换原 `link:` 或旧版依赖，保留其他共存包。脚本默认冻结的是已装 File Viewer，默认只比对 Tasks 七包；必须按目标插件调整准备与观察，确认候选 Host 已激活，含 Client 时确认原生渲染器实际加载候选字节。仅七包通过不能证明另一插件通过。Cindy 不进入这个组合；验证 Cindy 自身时另用无身份、传输关闭的专用隔离 Host。

## 先排除旧路线

| 容易走错的路 | 正确判断 |
|---|---|
| 直接按当前 Git HEAD、仓库版本或全局 `node` 构建 | 先查 `Runtime.getVersion`、`list_bundles` 的版本、来源及拒绝原因，再比较已装归档、上次暂存源码和工作区。此次工作区是 rc.2，已装的是 rc.3，实际目标是 rc.4。 |
| 放宽 `engines.dsh`、只换主包、用官方 npm 同名包或拿旧 fork 改版本 | 精确锁定目标和两个 Host peer；比较相邻 tag 的源码，重建目标线六包。上游代码没变只意味着可以复用补丁。 |
| `dsh web`、`--dump-config`、独立浏览器、旧 `desktop-probe.ps1` 或 `layer-split-startup-gate.ps1` 通过 | 只能辅助排查。监听、HTML、boot 清单和磁盘哈希均不能证明原生模块实际激活；不必先跑一轮旧门禁。 |
| 用裸包名、仅靠 hoist、在 bundle 内写 `./node_modules/...` | `cordis.patch.yml` 从主包目录按 `../../@deepseek-ai/dsh-client-ui-<slug>/lib/index.js` 定位根依赖；检查七个实际响应的可执行字节。 |
| 复制真实 Profile 整棵目录，或只测七包的最小组合 | 保留实际插件顺序和依赖图，单独准备无凭据、无真实存储的 Profile。Cindy 必须不在启用名单中且显式禁用。 |
| 照抄上次端口、路径、签名哈希、运行目录或授权 | 每次重新确认；旧结果只证明原组合。不要用安装器、复制或解包的 EXE 注册 Windows 协议。 |

## 1. 先定版本，再统一构建

1. 用 Host `Runtime.getVersion` 和 `$env:DSH_INSTALL_DIR/package.json`（名称 `@deepseek-ai/dsh`）确认版本。Desktop 外层 `app.asar/dsh` 是 `dsh-desktop-runtime`，不是 CLI 文档目录。查安装版 `docs/upgrade-guide/README.md`，按**离开的版本**筛选；无对应章节仍应对比源码。只读检查真实 Profile。
2. 将目标 tag、commit、源码 SHA-256 和工具链登记到 `provenance/versions.json`，不覆盖历史 `source.lock.json`。核对官方六包 npm integrity。显式设置 `DSH_FORK_VERSION`，按[构建示例](dsh-0.3.0-rc.4-candidate.md)执行。跨 RC 若 npm 因旧 peer 树报 `ERESOLVE`，在全新临时目录只放新主包 manifest，用 `npm install --package-lock-only --ignore-scripts` 解析，核对后同步**仓库**锁；禁止 `--force`、`--legacy-peer-deps` 或删除真实 Profile 锁。
3. 统一构建最终候选，回归或合同检查仅供排障。按[发布规范](release.md)核对候选身份：六包与各自官方包相比只能改变 `lib/client.js`；主包必须包含源码、客户端、许可证和 bundle 补丁。将七个归档、`release-manifest.json`、`SHA256SUMS.txt` 放在同一新的、长期保留的目录。参考[七包清单格式](../provenance/releases/dsh-v0.3.0-rc.4-tasks-v0.5.2.json)。不要在门禁后重打包。

## 2. 准备独立 Profile（不启动）

在仓库根目录、当前 Desktop 的 PowerShell 7 非管理员会话中运行。先核对 `$env:DSH_PROFILE` 为 `desktop`、`$env:DSH_PROFILE_DIR` 和本机 GUI 端口。以下以 rc.4 为例，**下次换版本必须换候选目录**。

```powershell
$install = Split-Path -Parent $env:DSH_NODE_EXECUTABLE
$node = Join-Path $install 'resources/runtime/primary-runtime/dependencies/node/bin/node.exe'
& $node -v
$release = 'releases/dsh-v0.3.0-rc.4-tasks-v0.5.2'
$stage = & $node scripts/desktop-gate/stage.mjs $release
if ($LASTEXITCODE) { $stage; throw '隔离准备失败' }
$run = $stage[-1]
& $node scripts/desktop-gate/audit-native.mjs verify $run
if ($LASTEXITCODE) { throw '七包离线核验失败' }
```

- [准备脚本](../scripts/desktop-gate/stage.mjs)为每次运行创建 `.local/desktop-gate/runs/run-…/home/profiles/desktop`。只复用已审查的依赖声明、锁和工作区设置；用随附 pnpm、私有 store/cache、`--ignore-scripts` 安装到隔离目录。File Viewer 的 `link:` 冻结为沙盒内的运行文件，其他未知链接须先审查。Cindy 可保留锁依赖，但不能被选择或启动。
- **启动前人工复核**：检查 `prepared.json` 中的 bundle 顺序、七包、Profile 锁差异及沙盒内实际路径。核对 `isolated`、`autoInstallPeers: false`、六条 hoist、无其他依赖漂移。检查工作区设置没有外部写入路径、钩子或凭据。脚本仅保留此次 `busyEnter` 和四个 Tasks 选项，禁用 CUA 和 Desktop 遥测；真实配置变化时先审查必要的非敏感行。绝不复制真实 `cordis.patch.yml`、凭据、服务启动清单、Session、ledger 或 `node_modules`。仅看到 `Offline audit only` 还没过门禁。

## 3. 运行原生门禁

1. 运行器锁定了本次 rc.4 的 EXE、`resources/app.asar` 和 `resources/app-update.yml` 哈希。换版本时先用 `Get-AuthenticodeSignature` 和 `Get-FileHash` 核实目标官方安装、签名和来源，再更新[运行器](../scripts/desktop-gate/run-native-gate.ps1)的 `$pin`。不能跳过比对，也不能把未知载体的当前值自动当成可信值。
2. **沙盒启停不需另行确认，但启动官方 Electron 会调用 `setAsDefaultProtocolClient('dsh')`。** 隔离 user-data 并不隔离 HKCU。只在用户允许本次同值登记，且当前用户及有效处理程序都已精确指向该签名 EXE 加 `"%1"`、无其他覆盖时使用下面开关。不同值、未注册或未授权就停止；不能自行改注册表或恢复。该许可不授权真实安装或重启。
3. 输入的是**正在使用的 DSH GUI 端口**，只用于保护现场，不是沙盒端口。运行器从空环境启动，独立 `DSH_HOME`、系统用户目录、AppData、Session/ledger、临时目录和 Electron user-data。Host 与调试端口由系统分配且必须仅监听 loopback。若出现独立欢迎页，只选「跳过 / 不登录试用」，不登录、不更新、不做功能操作。

```powershell
$livePort = [int](Read-Host '本次真实 GUI 端口（不要照抄旧记录）')
./scripts/desktop-gate/run-native-gate.ps1 -RunDirectory $run -ProductionPort $livePort `
  -AuthorizeSameValueProtocolRegistration -TimeoutSeconds 90
```

## 4. 判定与清理：全部满足才允许进入安装流程

- `result.json` 与 `browser-result.json` 均为 `PASS`。Host 的 `dsh web:` 地址必须属于隔离 Job；原生首屏有 Desktop preload、live 模块加载器和侧栏。只重载**沙盒渲染器一次**挂载观察器，不重启 Host，不触碰用户窗口。
- [渲染器检查](../scripts/desktop-gate/audit-native.mjs)确认 layout、sidebar、Session、Workspace、conversation 和七个候选 Client 实际激活；无服务等待、启动错误、加载失败或原生 sidebar 重复接管。逐个请求 `dsh-app://app/plugins/…`，剔除加载器 source map / URL 包装并按实际分号换行规则比较 SHA-256，必须 7/7。禁止截图、几何测量或功能测试。
- [Windows Job](../scripts/desktop-gate/OwnedDesktopJob.cs)仅清理自己创建的进程树。核对 `ownedJobEmpty=true`、`remainingListeners=[]`、`productionListenerUnchanged`、`protocolValuesUnchanged`、`carrierUnchanged` 均为真。失败时也要清理；不得按应用名杀进程。超时、错误或不确定时，停在沙盒阶段，用新目录重试必要检查，不改真实 Profile。
- 留存脱敏 `validation.json`：实际命令、隔离 Profile、无 token 的 URL、版本、启动服务、错误、七包哈希与清理结果。原始日志、注册表快照、真实路径和账号信息不发布。再次检查现场漂移，之后才按[安装手册](install-desktop.md)申请不匹配根依赖的写入授权、备份、通过插件管理器更新主包；不自动重启。

## 本次实测：2026-12-18

DSH `0.3.0-rc.4` / Tasks `0.5.2`，Node `24.22.3`，pnpm `11.28.5`。589 项通过，合同 `attachable`。隔离 Host `http://127.0.0.1:37359/`，渲染器 `dsh-app://app/`，106 个 Client 激活，7/7 响应匹配，浏览器错误和残留监听均为零，Job 已空，协议值和原监听未变化。**这些数字是实测记录，不是下次的固定参数。**

[原始命令及脱敏结果](../provenance/releases/dsh-v0.3.0-rc.4-tasks-v0.5.2.validation.json)记录了当时的 `.local/rc4/` 临时入口。上面的仓库脚本从该次实现整理而来，已将路径和现场端口改为参数，另行核验了离线准备；不把归档的运行目录当作可重用沙盒，也不把这次 PASS 当作以后版本的证据。

## 本次实测：2026-12-27

DSH `0.3.0-rc.5` / Tasks `0.5.3`，Node `24.22.3`，pnpm `11.28.5`。589 项通过，合同 `attachable`。运行器指纹更新为 rc.5 官方签名载体（EXE / `app.asar` 哈希，`app-update.yml` 不变），先以 `Get-AuthenticodeSignature` 与 `Get-FileHash` 核实。离线准备脚本在私有目录按本页第 9 行的规则适配：Tasks 七包来自发布目录，共存的 Better File Viewer 以本轮 `0.1.24` 归档替换其 `file:` 依赖作为第八个资产，Cindy 与自动服务管理器显式禁用。隔离 Host `http://127.0.0.1:6705/`，渲染器 `dsh-app://app/`，105 个 Client 激活，8/8 响应匹配，浏览器错误和残留监听均为零，Job 已空，协议值和原监听未变化。[脱敏结果](../provenance/releases/dsh-v0.3.0-rc.5-tasks-v0.5.3.validation.json)。

## 本次实测：2026-12-28

DSH `0.4.0-rc.1` / Tasks `0.5.5`，Node `24.22.3`，pnpm `11.28.5`。运行器指纹更新为 rc.1 官方签名载体（EXE / `app.asar` 哈希；签名者与 `app-update.yml` 发布者一致，`app-update.yml` 哈希不变）。隔离 Host `http://127.0.0.1:57623/`，渲染器 `dsh-app://app/`，108 个客户端激活，7/7 响应匹配，浏览器错误和残留监听均为零，Job 已空，协议值和原监听未变化。[脱敏结果](../provenance/releases/dsh-v0.4.0-rc.1-tasks-v0.5.5.validation.json)。
