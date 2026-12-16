# dsh-chain-launch（插件部分）

DSH 只读状态插件，提供 `chain_launch` 工具：

- `overview`：项目/会话/角色、最近请求与回执、`requestSummary`、`staleCount`、`staleSeconds`；
- `projects` / `roles`：注册表内容；
- `route`：关键词路由预览，不派发。

## 配置（必填）

`registryDir` 必须指向包含 `registry.json` 与 `roles.json` 的目录：

- 在 DSH profile 的 `cordis.patch.yml` 的 `config.registryDir` 填写绝对路径；或
- 设置环境变量 `CHAIN_LAUNCH_DSH_REGISTRY`。

未配置时工具调用返回明确错误，不回退到任何机器特定路径（这是刻意的可移植性设计）。

## 派生状态

- `pending_or_inflight`：processing/inbox 未超过 staleSeconds；
- `stale_pending`：超过 staleSeconds，仅告警，不修改队列/不取消任务；
- `returned_unverified`：已收到回执但未核验执行/授权；
- `failed`、`done_without_receipt`。

`returned_unverified` ≠ 已执行/已授权/已验收。插件只读，不派发、不写注册表/台账。

## 隐私默认值（0.1.1）

- `overview` 默认不返回任务/结果正文，仅保留状态、计数与标识；`recentRequests[].details_omitted=true`。
- 仅当显式传 `includeDetails=true`（或本机配置 `config.includeDetails=true`）时，才返回截断的任务/结果预览。
- `project=<代号>` 同时过滤 `recentRequests`、`recentReceipts` 与汇总计数，避免把其他项目的摘要带入当前会话上下文。

## 版本

公开包 0.1.1 为内部 DSH 1.4.1 的公开整理版；需要 Node >=24（DSH >=0.3.0-rc.1 <0.4.0-0）。
