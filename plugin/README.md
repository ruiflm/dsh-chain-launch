# dsh-chain-launch（只读状态与看板插件）

DeepSeek Harness（DSH）0.3.0 线的链式启动只读状态插件：`chain_launch` 工具查看项目、会话代号、角色与路由；附带本地只读/看板 UI。

## 能力

- `chain_launch op=projects`：列出项目与路径；
- `chain_launch op=overview [project] [includeDetails=true]`：项目/会话/角色摘要、最近请求/回执与能力绑定状态；默认省略任务/结果正文，`includeDetails=true` 仅返回受控截断预览；
- `chain_launch op=roles`：角色与关键词；
- `chain_launch op=route task="…" from="Pxx-Sxx"`：只读路由预览；
- 本地看板：协作组/成员治理与只读健康展示，不自动派发、不授予权限、不改写 router/dispatcher 策略。

## 安装与配置

通过 DSH 插件管理器安装本目录（或发布包），将 `cordis.patch.yml` 中的 `registryDir` 指向你的部署 registry 绝对路径；也可在 DSH 环境设置 `CHAIN_LAUNCH_DSH_REGISTRY`。**未配置时工具明确报错，不回退到任何机器特定路径。**

`registryDir` 期望包含 `registry.json`、`roles.json`；你的真实 registry、会话 ID、看板成员表、台账与回执属于运行态，不要提交到仓库或公开日志。

## 兼容性

- DSH `>=0.3.0-rc.1 <0.4.0-0`（Node 24+）；rc.2 / rc.3 已验证基础加载；
- `chain_launch` 只读；Host 执行器位于独立目录/包，需要显式启用与单独的安全评估。

## 安全

- 默认不返回任务/结果正文；
- 派生状态仅只读展示，不代表执行/授权/验收；
- 不要在 Issue 或公开日志附真实 registry、会话 ID、回执或凭据。

License: MIT。详见仓库根目录 [README](../README.md) 与 [SECURITY](../SECURITY.md)。
