# DSH Desktop 0.4.0-rc.1 × Better Tasks 0.5.6（GitHub Pre-release）

从[固定组合 Release](https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.4.0-rc.1-tasks-v0.5.6) 下载全部七个 `.tgz`、`SHA256SUMS.txt`、`release-manifest.json` 和 `validation.json`，逐个用 `Get-FileHash -Algorithm SHA256` 核对[七包清单](../provenance/releases/dsh-v0.4.0-rc.1-tasks-v0.5.6.json)与[原生冷启动记录](../provenance/releases/dsh-v0.4.0-rc.1-tasks-v0.5.6.validation.json)；安装以[维护中的手册](install-desktop.md)为准。

## 0.5.6 修复内容

切回窗口时，短暂重连不再把全部任务标红。断线或重连持续满 3 秒时，列表顶部显示一条提示，恢复后自动移除。任务自己的失败、停止、中断和输出上限提示保持不变。

## 0.5.5 修复内容

0.4.0-rc.1 把会话状态注册为 `uiSession:sessionStatus` 子服务（`UiSessionStatus extends Service`），原生 conversation / workspace 都在 `inject` 中声明它。Better Tasks 的任务输入面在提交前经 `ctx.get('uiSession').sessionStatus` 读取状态，Cordis 按调用方作用域的 inject 校验并抛出 `cannot get property "uiSession:sessionStatus" without inject`，prompt 无法发出。0.5.5 主包改用 `ctx.get('uiSession:sessionStatus')` 直接读 store（保留旧代际回退），`ui-user-questions` fork 的 `findQuestionCard` 同样修正；其余五个 fork 与 0.5.4 字节一致，六包各仅替换官方 `lib/client.js`。

## 复现

用 Desktop Node 24.22.3 在仓库根目录构建主包：

```powershell
$env:DSH_FORK_VERSION = '0.4.0-rc.1'
npm run build
npm pack
```

六包直接复用 [0.5.5 归档](https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.4.0-rc.1-tasks-v0.5.5)，不重打包。按 [Desktop 安装手册](install-desktop.md) 核对归档和客户端哈希、真实组合隔离启动与清理结果；证据未齐不安装。功能和外观由用户验收，回退参见[回滚说明](rollback.md)。
