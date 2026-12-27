# DSH Desktop 0.3.0-rc.5 × Better Tasks 0.5.3（GitHub Pre-release）

从[固定组合 Release](https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.3.0-rc.5-tasks-v0.5.3) 下载全部七个 `.tgz`、`SHA256SUMS.txt`、`release-manifest.json` 和 `validation.json`。逐个用 `Get-FileHash -Algorithm SHA256` 核对[七包清单](../provenance/releases/dsh-v0.3.0-rc.5-tasks-v0.5.3.json)。归档与受测候选完全相同，内附文档仍保留打包时的候选标记；安装以[维护中的手册](install-desktop.md)为准。

2026-12-27 已通过[原生 Desktop 启动门禁](desktop-startup-gate.md)：589 项回归通过，105 个 Client 激活，七包实际响应全部匹配（同次运行还核对了共存的 Better File Viewer 0.1.24，其响应摘要亦匹配），零浏览器错误，隔离进程及监听均已清理，协议登记、真实监听与官方载体未变。[脱敏证据](../provenance/releases/dsh-v0.3.0-rc.5-tasks-v0.5.3.validation.json)仅对应本次组合。

公开版 0.5.2 对应 0.3.0-rc.4。0.5.3 的 `engines.dsh` 和两个 Host peer 均精确指定 0.3.0-rc.5，不给旧版加豁免；功能与 0.5.2 相同（含可选的 Host 会话管理工具）。

对比 [上游 rc.4 → rc.5](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.3.0-rc.4...dsh-v0.3.0-rc.5)：源码变化只有终端卡片、Bash 示例和 PowerShell 工具。六个接管模块和 Host 接口没有源码变化（合同检查 rc.4 → rc.5 为 `attachable`，10 个整模块接管点、0 个缺失导入），沿用 rc.4 已审查的源码补丁（`src-patches/<slug>/0.3.0-rc.4-better-tasks.patch`，内容不变），用 rc.5 源码及官方包重建六包，不复用 rc.4 归档：六包与校验过 integrity 的官方 rc.5 包相比仅 `lib/client.js` 不同。随附升级索引没有 rc.4 专节。勿与 `0.2.2-rc.5` 混用。

## 复现

从 [源码登记](../provenance/versions.json) 的 `0.3.0-rc.5` 条目下载并校验源码归档。按 [rc.4 构建流程](dsh-0.3.0-rc.4-candidate.md) 获取六个 **0.3.0-rc.5** 官方 npm 包，解到 `third_party/ui-<slug>/0.3.0-rc.5/package/`。用 Desktop Node 24.22.3 在仓库根目录执行：

```powershell
$env:DSH_FORK_VERSION = '0.3.0-rc.5'
npm ci --ignore-scripts
npm run build:fork
npm test
npm run check
node scripts/check-upstream-contract.mjs --from-tag 0.3.0-rc.4 --to-tag 0.3.0-rc.5
./scripts/pack-forks.ps1 -Version $env:DSH_FORK_VERSION
```

七包包括 `@veewo/dsh-better-tasks@0.5.3` 及 `@deepseek-ai/dsh-client-ui-{layout,workspace,user-questions,input-trigger,commands,conversation}@0.3.0-rc.5`。六包各仅替换官方 `lib/client.js`。按 [Desktop 安装手册](install-desktop.md) 核对归档和客户端哈希、真实组合隔离启动与清理结果；证据未齐不安装。功能和外观由用户验收，回退参见[回滚说明](rollback.md)。
