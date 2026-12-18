# DSH Desktop 0.3.0-rc.4 × Better Tasks 0.5.2（GitHub Pre-release）

从[固定组合 Release](https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.3.0-rc.4-tasks-v0.5.2) 下载全部七个 `.tgz`、`SHA256SUMS.txt`、`release-manifest.json` 和 `validation.json`。逐个用 `Get-FileHash -Algorithm SHA256` 核对[七包清单](../provenance/releases/dsh-v0.3.0-rc.4-tasks-v0.5.2.json)。归档与受测候选完全相同，内附文档仍保留打包时的候选标记；安装以[维护中的手册](install-desktop.md)为准。

2026-12-18 已通过[原生 Desktop 启动门禁](desktop-startup-gate.md)：589 项回归通过，106 个 Client 激活，七包实际响应全部匹配，零浏览器错误，隔离进程及监听均已清理。[脱敏证据](../provenance/releases/dsh-v0.3.0-rc.4-tasks-v0.5.2.validation.json)仅对应本次组合。

公开版 0.5.1 对应 0.3.0-rc.2，另有未公开的 rc.3 本地基线。0.5.2 的 `engines.dsh` 和两个 Host peer 均精确指定 0.3.0-rc.4，不给旧版加豁免。与公开版相比，主包还包含可选的会话管理工具，允许 Agent 在当前 Profile 中创建、查询、读取、发送提示、等待和归档会话。

对比 [上游 rc.3 → rc.4](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.3.0-rc.3...dsh-v0.3.0-rc.4)：包内代码变化集中在 Bash 和终端工具卡。六个接管模块的源码未变；保留 rc.3 的问答倒计时和任务卡焦点策略，用 rc.4 源码及官方包重建，不复用 rc.3 归档。随附升级索引没有 rc.3 专项；更早的 Chat 预设和 CUA 变化不涉及本插件。

## 复现

从 [源码登记](../provenance/versions.json) 的 `0.3.0-rc.4` 条目下载并校验源码归档。按 [rc.2 准备方法](dsh-0.3.0-rc.2-candidate.md) 获取六个 **0.3.0-rc.4** 官方 npm 包，解到 `third_party/ui-<slug>/0.3.0-rc.4/package/`。用 Desktop Node 24.22.3 在仓库根目录执行：

```powershell
$env:DSH_FORK_VERSION = '0.3.0-rc.4'
npm ci --ignore-scripts
npm run build:fork
npm test
npm run check
node scripts/check-upstream-contract.mjs --from-tag 0.3.0-rc.4 --to-tag 0.3.0-rc.4 --version 0.3.0-rc.4
./scripts/pack-forks.ps1 -Version $env:DSH_FORK_VERSION
```

七包包括 `@veewo/dsh-better-tasks@0.5.2` 及 `@deepseek-ai/dsh-client-ui-{layout,workspace,user-questions,input-trigger,commands,conversation}@0.3.0-rc.4`。六包各仅替换官方 `lib/client.js`。按 [Desktop 安装手册](install-desktop.md) 核对归档和客户端哈希、真实组合隔离启动与清理结果；证据未齐不安装。功能和外观由用户验收，回退参见[回滚说明](rollback.md)。
