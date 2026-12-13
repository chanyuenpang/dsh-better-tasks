# DSH 0.3.0-rc.1 支持评估（未适配）

> 状态：**评估完成，适配未开始**。本文记录 2026-12-13 的契约漂移事实与移植工作量判断，
> 作为后续专门适配会话的输入。在 `dsh-v0.3.0-rc.1-tasks-v*` 组合 Release 出现并随附
> `validation.json` 之前，本项目**不支持** DSH 0.3 线；主包 peer 范围保持
> `>=0.2.0-rc.2 <0.3.0-0` 不动（fail-closed）。

评估日期：2026-12-13。基准：已发布 DSH `0.2.2-rc.5` / Tasks `0.4.9` 组合。

## 1. 官方版本与证据

- 目标 tag：[dsh-v0.3.0-rc.1](<https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1>)（2026-12-12 发布），tag sha `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`。
- 已 vendor：`third_party/source/dsh-v0.3.0-rc.1.tar.gz`，SHA-256
  `e2063db02072bce3ccd73f5f60d467f6cdddbe34b5b6a7a671a80184aa0b0deb`（29,713 tar 条目；rc.5 为 23,924 条，量级相当，目录新增 apps/desktop 等）。
- 基准 rc.5 归档重新下载并校验与 `provenance/versions.json` 登记值一致。
- npm 侧 `@deepseek-ai/dsh-client-*` 各包均已发布 `0.3.0-rc.1`（next tag）。

## 2. 契约漂移结论（check:contract --from-tag 0.2.2-rc.5 --to-tag 0.3.0-rc.1）

**`VERDICT: incompatible` —— 0.2.2 → 0.3.0 不是机械 forward，a 层必须重写部分模块。**

与 rc.1→rc.2 级别的微调（3 个接管文件分叉）不同，本次是次版本级重构：

1. **公共扩展面破损（硬阻断）**：11 个 a 层依赖的 slot 在 0.3.0 的声明面消失——
   `conversation.composer.dock`、`conversation.input.{activity,attachments,left,model,overlay,permission,plan,right}`、
   `conversation.session.header.actions.subagent.footer`、`settings.plugins.tab`。
   会话输入区（任务卡的独立输入、拖拽引用、权限/计划按钮等都挂在这些 slot 上）被上游重排；
   需要先在上游 0.3.0 源码里确认新挂点（`packages/client/ui-chat` 承接了部分会话 UI），再重写声明面。
2. **8 个整模块接管需要逐个重放**（上游均改动了这些模块）：
   `ui-commands/service.ts`、`ui-conversation/input/facade.ts`、
   `ui-user-questions/index.ts`、`ui-user-questions/QuestionComposer.tsx`、
   `ui-workspace/navigation.ts`、`ui-workspace/rows/Rows.tsx`、
   `ui-workspace/rows/WorkspaceBrowser.tsx`、`ui-workspace/tree.ts`。
3. **内部模块大面积变更**：a 层 import 的上游内部模块多数内容变化（少量纯增益导出，
   如 `question-reply.answerBlockText`、`slots.SessionDragType`；CSS/TSX 多处重排）。
4. **ISessions 合同增量**：新增 `connection`、`connectionCount`、`facets`、`retainedFacets`
   （additive，风险低，但接管模块若触碰会话行渲染需同步）。
5. `tsdown.client.ts` 预设与 stage 清单需按 §4.1 惯例复核（0.3.0 目录结构有变）。

## 3. 工作量与顺序判断

预计是一个**专门的适配会话**（对照 0.4.2/rc.3 首次适配的节奏）：

1. 通读 0.3.0 输入区新架构（ui-chat 与 ui-conversation 的分工、slot 新命名）；
2. 重写 a 层声明面与受影响模块（新增 `src-overlay` 变体线 `0.3.0-rc.1`）；
3. `build-forks-from-source --build --version 0.3.0-rc.1` + 验字节 + `pack-forks`；
4. 沙盒冷启动门禁全绿后，注册 `provenance/versions.json` 并出七包组合 Release。

**时机建议**：若 DSH `0.3.0` 正式版临近且输入区仍在调整，可等正式版一次适配双线（rc.1 + final），
避免 slot 面二次返工；若需要在 rc.1 上立即使用任务泳道，则按上表开工。

## 4. 本次已落库的基础设施修复

- `scripts/check-upstream-contract.mjs`：tar 解包参数补 `--force-local`（Windows GNU tar 把
  `C:` 识别为远程主机导致 vendored tarball 解不开；不影响其它平台）。
- 本评估文档与 vendored tarball 落位；`provenance/versions.json` **尚未**登记 0.3.0-rc.1 线
  （登记与 `forkLibrary` 命名留待适配实施时一并提交）。
