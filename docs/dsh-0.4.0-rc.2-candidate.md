# DSH Desktop 0.4.0-rc.2 × Better Tasks 0.5.7（GitHub Pre-release）

从[固定组合 Release](https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.4.0-rc.2-tasks-v0.5.7) 下载全部七个 `.tgz`、`SHA256SUMS.txt`、`release-manifest.json` 和 `validation.json`。逐个用 `Get-FileHash -Algorithm SHA256` 核对[七包清单](../provenance/releases/dsh-v0.4.0-rc.2-tasks-v0.5.7.json)。归档与受测候选完全相同，内附文档保留打包时的说明；安装以[维护中的手册](install-desktop.md)为准。主包及六个 UI fork 必须来自同一份清单，不能安装在 rc.1；rc.1 的正式入口仍是 [0.5.6](dsh-0.4.0-rc.1-candidate.md)。

[rc.1 → rc.2](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.4.0-rc.1...dsh-v0.4.0-rc.2) 的源码变化只有 `ui-chat` 的消息图标与 turn 尾节点、`ui-layout` 的 AppFrame 样式、POSIX 新文本文件权限（0644）及配套测试；六个接管模块中只有 `ui-layout`、`ui-conversation` 的上游文件有变。沿用 [rc.1 构建流程](dsh-0.4.0-rc.1-candidate.md)与 `0.4.0-rc.1` 的覆盖层、源码补丁（补丁全部干净套用，无需重录），用 rc.2 源码及官方包重建六包：`ui-workspace`、`ui-user-questions`、`ui-input-trigger`、`ui-commands` 的客户端字节与 rc.1 相同，`ui-layout`、`ui-conversation` 因上游样式变化而不同。主包只改 `engines.dsh`、两个 Host peer 与锁到 rc.2，功能与 0.5.6 相同。

源码合同检查 rc.1 → rc.2：33 个依赖未变、0 个变化、6 个缺失（0.4 线拆分 `ui-commands`/`ui-input-trigger` 后的旧路径，rc.1 发布时已吸收，非 rc.2 新增）。`npm test` 566 项中 533 通过；33 项失败在 rc.1 线上完全相同（引用 0.3 形态输入面与工作区路径的遗留测试），rc.2 未新增失败。按[发布规范](release.md)它们只用于排障，不是发布条件。

**发布依据（2026-12-30）**：维护者决定按参考仓库 Cindy 的流程先行发布。在精确 `0.4.0-rc.2`（npm 官方版，Node 24.22.3）的全新 `DSH_HOME`/Web profile 中，用 DSH 原生 `plugin add` 安装主包、六个 fork 作为 Profile 根依赖（`--legacy-peer-deps` 对应 Desktop 的 `autoInstallPeers: false`），合成配置列出 bundle，主包 39 个安装文件与六个 fork 的 `lib/client.js` 均与归档逐字节一致，profile 内无本地 DSH 核心 SDK，回环 Web 启动后页面列出 7 个模块，Host 日志无 plugin tree / inject 错误。**Desktop 原生冷启动门禁已于 2026-12-30 补做**：维护者把本机 Desktop 升级到 rc.2 后，同一份七包（与 Viewer 0.1.26 共存）在已安装、签名有效的 rc.2 Desktop 上隔离冷启动 PASS——`run-20261230T074522Z-88ee3e`：8/8 响应匹配、107 个 Client 激活；加 services-manager 启用态 `run-20261230T074659Z-ea3fb8`：9/9、108 个 Client；两次均零浏览器错误，Job 清空、残留监听 0，协议登记/真实监听/载体未变。详见 [validation.json](../provenance/releases/dsh-v0.4.0-rc.2-tasks-v0.5.7.validation.json) 的 `desktopGate` 附录（Pre-release 附件中的副本早于附录，不覆盖）。正式 Profile 随后按授权切到 0.5.7 + 六个 rc.2 fork，Host 热加载后 `list_bundles` 拒载消失。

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
