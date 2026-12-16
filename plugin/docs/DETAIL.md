# dsh-chain-launch 细节

## `overview` 返回要点

- `registry`：指向 `registry.json` 的路径；
- `projects / sessions / roles / active_codes`：只读注册表；
- `recentRequests[]`：`stage/id/from/target/state/temp_code/receipt_present/effective_state/age_seconds/stale/at/file`；任务/结果正文默认省略并标 `details_omitted:true`，仅显式 `includeDetails:true` 时附 `task`/`result` 截断预览；
- `recentReceipts[]`：项目过滤后最近回执 md 文件的名称/时间/字节数；
- `requestSummary`：按 `effective_state` 计数；
- `staleCount`、`staleSeconds`（默认 1800，可由配置 `staleSeconds` 覆盖，最小 60）；
- `detailsIncluded`：本响应是否包含任务/结果预览；
- `stateNote`：明确 stale 只告警、回执≠执行授权、正文默认省略。

## 兼容性

- `registryDir`：`config.registryDir` 优先，其次 `CHAIN_LAUNCH_DSH_REGISTRY`；
- 运行环境：DSH 0.3.0-rc.1 及以上、Node 24；
- 只读，不写注册表/队列/回执；正文与最近请求/回执按 `project` 过滤。
