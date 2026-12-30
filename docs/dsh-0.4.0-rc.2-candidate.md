# DSH Desktop 0.4.0-rc.2 × Better Tasks 0.5.7（候选，未发布）

仅用于目标版隔离冷启动，未发布；正式安装入口仍是 [0.4.0-rc.1 / Tasks 0.5.6](dsh-0.4.0-rc.1-candidate.md)。主包及六个 UI fork 必须来自同一份 `dsh-v0.4.0-rc.2-tasks-v0.5.7` 清单，不能安装在 rc.1。

[rc.1 → rc.2](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.4.0-rc.1...dsh-v0.4.0-rc.2) 的源码变化只有 `ui-chat` 的消息图标与 turn 尾节点、`ui-layout` 的 AppFrame 样式、POSIX 新文本文件权限（0644）及配套测试；六个接管模块中只有 `ui-layout`、`ui-conversation` 的上游文件有变。沿用 [rc.1 构建流程](dsh-0.4.0-rc.1-candidate.md)与 `0.4.0-rc.1` 的覆盖层、源码补丁（补丁全部干净套用，无需重录），用 rc.2 源码及官方包重建六包：`ui-workspace`、`ui-user-questions`、`ui-input-trigger`、`ui-commands` 的客户端字节与 rc.1 相同，`ui-layout`、`ui-conversation` 因上游样式变化而不同。主包只改 `engines.dsh`、两个 Host peer 与锁到 rc.2，功能与 0.5.6 相同。

源码合同检查 rc.1 → rc.2：33 个依赖未变、0 个变化、6 个缺失（0.4 线拆分 `ui-commands`/`ui-input-trigger` 后的旧路径，rc.1 发布时已吸收，非 rc.2 新增）。`npm test` 566 项中 533 通过；33 项失败在 rc.1 线上完全相同（引用 0.3 形态输入面与工作区路径的遗留测试），rc.2 未新增失败。按[发布规范](release.md)它们只用于排障，不是发布条件。

**未完成**：本机 Desktop 仍为 0.4.0-rc.1，[原生启动门禁](desktop-startup-gate.md)需要在已安装、签名有效的 rc.2 Desktop 上执行；通过后才打组合 tag、发布 GitHub Pre-release 并补 `validation.json`。在那之前不要安装到正式 Profile。

## 复现

从 [源码登记](../provenance/versions.json) 的 `0.4.0-rc.2` 条目下载并校验源码归档到 `third_party/source/`。按 [rc.2 准备方法](dsh-0.3.0-rc.2-candidate.md) 获取六个 **0.4.0-rc.2** 官方 npm 包，解到 `third_party/ui-<slug>/0.4.0-rc.2/package/`。用 Desktop Node 24.22.3 在仓库根目录执行：

```powershell
$env:DSH_FORK_VERSION = '0.4.0-rc.2'
npm ci --ignore-scripts
npm run test:prepare
npm run build:fork
npm run build
npm test
npm run check
node scripts/check-upstream-contract.mjs --from-tag 0.4.0-rc.1 --to-tag 0.4.0-rc.2
./scripts/pack-forks.ps1 -Version $env:DSH_FORK_VERSION
npm pack
```

七包包括 `@veewo/dsh-better-tasks@0.5.7` 及 `@deepseek-ai/dsh-client-ui-{layout,workspace,user-questions,input-trigger,commands,conversation}@0.4.0-rc.2`。六包各仅替换官方 `lib/client.js`。
