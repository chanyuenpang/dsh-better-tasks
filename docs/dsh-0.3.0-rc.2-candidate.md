# DSH Desktop 0.3.0-rc.2 × Better Tasks 0.5.1

目标为 [DSH 0.3.0-rc.2](<https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.2>) 的 Windows x64 Desktop，不是 0.2.2 系列的原地更新。只使用[固定 GitHub Pre-release](<https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.3.0-rc.2-tasks-v0.5.1>) 中同一清单的七个包；该组合公开前不作为安装入口。npm 的 `dsh-0.3.0-rc.2` 仅分发主包，不安装六个 fork，不替代完整组合。

## 这次改了什么

按上游 [升级指南](<https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.2/docs/upgrade-guide>) 对照 `0.2.2-rc.5` 到目标版本：

- **Node、React 和动态 Client 包**：使用 `^24.22.3 || >=26.13.1` 的 Node；六个 fork 以目标源码、官方 preset 和 React 19 构建，复用 DSH 提供的 React 与 UI primitives。Host peer 和 `engines.dsh` 锁定目标 RC，不使用版本豁免。
- **bundle 行选择**：禁用原生侧栏和六行，主包保留 `better-tasks-ui`。DSH 在解析 pnpm 链接前，按补丁文件的目录拼接路径。主包补丁位于 `node_modules/@veewo/dsh-better-tasks/`，故六行用 `../../@deepseek-ai/dsh-client-ui-<slug>/lib/index.js` 指向同一 Profile 的根依赖。官方示例的 `./node_modules/` 只适用于 Profile 根目录的补丁，放入主包会导致核心组件等待 `layout`。裸包名、hoist 或版本号都不足以证明选中 fork。必须核对实际提供给渲染器的字节。
- **Slot 根元素、标准属性、HOC 和上下文菜单**：保持 `sidebar.session.action` 的 `options.children`，由两个 inline factory 分别拥有面板图标和尾部内容；恢复折叠徽标和工作区滚动挂钩。接入新菜单 opener、行按钮与搜索索引；继续由原生目录选择器提供目录能力，不重复挂载。聊天导入由上游设置页负责。响应式和主题遵循新版原生组件，不再向菜单按钮传旧 className。
- **会话与输入**：保留原生近期视图、分支顺序和会话拖动格式；列表移动仍只认本地有效 drop。问答两处展示共用结算锁，撤回问题时按原生规则只转移一次答案。命令搜索维持输入法保护，主输入与任务输入各自持有草稿。布局保留上次正宽度及右栏让位逻辑，兼容原生宽度记录。
- **无需迁移的部分**：Host 已使用 `sessionQuery.readSession`，未调用移除的 `inspectSession`；投影继续使用兼容的 `sessionProjections` 注册入口，不另维护状态表。不提供 CUA、模型、工具编排、Office 或反馈服务，不修改这些指南涉及的用户配置。
- **范围**：此组合复用已验证的 `0.3.0-rc.2` 客户端适配，包括原生发送失败保留草稿和已发送但 Goal 未恢复时的单条提示，不新增 Host 会话管理功能。

## 来源与复现

1. 上游提交 `3c8592f5417a5cb74e52832ac656260f3a3b58ee`。[源码压缩包](<https://codeload.github.com/deepseek-ai/deepseek-harness/tar.gz/refs/tags/dsh-v0.3.0-rc.2>) 存为 `third_party/source/dsh-v0.3.0-rc.2.tar.gz`，SHA-256 `651d5a8039813e4dbf66680adb25efb582ed885bb96d210e3be4940d46fe1220`。历史 source lock 不变。
2. 验证载体是[官方 Windows x64 安装包](<https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.3.0-rc.2-win-x64.exe>)，SHA-256 `4fe6938d392f2620ef1b80542ddbff8ad6a23893356a255e5ef1e495cb7b2dd9`，校验签名后解包而非安装。Desktop 与内置 DSH 均为 `0.3.0-rc.2`，Desktop 构建标识 `7196f87a0274d73be3e5317f856286ca0487a298`，与上面的 GitHub 源码 tag 分别记录。
3. 从官方 npm 分别获取 `@deepseek-ai/dsh-client-ui-{layout,workspace,user-questions,input-trigger,commands,conversation}@0.3.0-rc.2`，解到 `third_party/ui-<slug>/0.3.0-rc.2/package/`。以下命令在仓库根目录执行，不在 Desktop Profile 运行。

```powershell
$env:DSH_FORK_VERSION = '0.3.0-rc.2'
npm ci --ignore-scripts
npm run build:fork
npm test
npm run check
node scripts/check-upstream-contract.mjs --from-tag 0.3.0-rc.2 --to-tag 0.3.0-rc.2 --version 0.3.0-rc.2
./scripts/pack-forks.ps1 -Version $env:DSH_FORK_VERSION
```

源码合同仅检查挂接点，不代替目标进程冷启动。每个 fork 只替换对应官方包的 `lib/client.js`；不得混入旧版同名 fork。

## 验包与安装边界

- 七个归档：`veewo-dsh-better-tasks-0.5.1.tgz`，以及 `deepseek-ai-dsh-client-ui-<slug>-0.3.0-rc.2.tgz`（上列六项）。用同目录 `release-manifest.json`、`SHA256SUMS.txt` 对照归档、客户端哈希；`validation.json` 必须显示目标 Desktop、七个客户端、核心启动、浏览器错误检查与清理结果。缺项或失败不启用。
- 用户的真实组合需另按 [Windows Desktop 安装手册](<install-desktop.md>) 验证、备份和授权。仅主包交给插件管理器，六个根依赖按差异处理。不要在旧 Desktop 装此候选，不要混用历史安装命令。需要退回时见[回滚说明](<rollback.md>)。
- 隔离门禁只确认启动安全。功能与外观由用户在目标环境验收，不据此声称所有交互均已验证。
