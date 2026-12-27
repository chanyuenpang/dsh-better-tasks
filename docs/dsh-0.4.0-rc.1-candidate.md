# DSH Desktop 0.4.0-rc.1 × Better Tasks 0.5.5（GitHub Pre-release）

从[固定组合 Release](https://github.com/chanyuenpang/dsh-better-tasks/releases/tag/dsh-v0.4.0-rc.1-tasks-v0.5.5) 下载全部七个 `.tgz`、`SHA256SUMS.txt`、`release-manifest.json` 和 `validation.json`，逐个用 `Get-FileHash -Algorithm SHA256` 核对[七包清单](../provenance/releases/dsh-v0.4.0-rc.1-tasks-v0.5.5.json)；安装以[维护中的手册](install-desktop.md)为准。

2026-12-28 已通过[原生 Desktop 启动门禁](desktop-startup-gate.md)：108 个客户端激活，七包实际响应全部匹配，零浏览器错误，隔离进程及监听均已清理，协议登记、真实监听与官方载体未变。[脱敏证据](../provenance/releases/dsh-v0.4.0-rc.1-tasks-v0.5.5.validation.json)仅对应本次组合。

## 0.5.5 修复内容

0.4.0-rc.1 把会话状态注册为 `uiSession:sessionStatus` 子服务（`UiSessionStatus extends Service`），原生 conversation / workspace 都在 `inject` 中声明它。Better Tasks 的任务输入面在提交前经 `ctx.get('uiSession').sessionStatus` 读取状态，Cordis 按调用方作用域的 inject 校验并抛出 `cannot get property "uiSession:sessionStatus" without inject`，prompt 无法发出。0.5.5 主包改用 `ctx.get('uiSession:sessionStatus')` 直接读 store（保留旧代际回退），`ui-user-questions` fork 的 `findQuestionCard` 同样修正；其余五个 fork 与 0.5.4 字节一致，六包各仅替换官方 `lib/client.js`。

## 复现

用 Desktop Node 24.22.3 在仓库根目录执行：

```powershell
npm run build
node scripts/build-forks-from-source.mjs --build --version 0.4.0-rc.1
```

主包 `npm pack`；`ui-user-questions` 以 `third_party/ui-user-questions/0.4.0-rc.1/package/` 官方字节替换 `lib/client.js` 后打包；其余五包复用 0.5.4 归档。按 [Desktop 安装手册](install-desktop.md) 核对归档和客户端哈希、真实组合隔离启动与清理结果；证据未齐不安装。功能和外观由用户验收，回退参见[回滚说明](rollback.md)。
