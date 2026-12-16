# 配置与使用

## 部署目录

`--root <root>` 或环境变量 `CHAIN_LAUNCH_HOME`。推荐目录：

```text
<root>/
├── registry/{registry.json,roles.json}
├── receipts/
├── dispatches/
├── notices/
├── router.db
├── router/requests/{inbox,processing,done,failed}/
├── ledger.md
└── chain-launch.config.json        # 可选
```

首次使用：`python3 scripts/chain_launch.py init --root "$CHAIN_LAUNCH_HOME"`，然后编辑 `<root>/registry/registry.json` 与 `roles.json`（参考 `templates/` 示例）。已有配置不会被覆盖。

## worker 命令

`dispatch` 需要 worker 命令，来源优先级：`--worker-cmd` > 环境变量 `CHAIN_LAUNCH_WORKER_CMD` > `<root>/chain-launch.config.json` 的 `workerCmd`。

支持占位符（运行时替换，值会做简单字符串替换）：`{prompt_file}`（包含完整任务的临时 UTF-8 文件）、`{cwd}`（目标项目路径）、`{code}`、`{target}`、`{from}`。同时任务全文经 stdin 传给 worker。

worker 约定：

- 退出码 0 + stdout 末行 JSON `{"exit":0,"result":"..."}` 视为 `done`；
- 非 0 / 超时 / 非法 JSON 时尽力保留 stdout 为回执并以 `failed` 记录；
- 不要向 stdout 写日志（写 stderr）；不要把凭据放进命令行。

配置示例见 `templates/config.example.json`，最小 echo worker 示例见 `templates/worker-echo.py`。

## CLI 子命令

```text
init            创建目录与示例配置（不覆盖已有文件）
status          只读：项目/角色、最近请求派生状态、staleCount、最近回执
route           只读：关键词路由预览
request         写入 inbox 请求 JSON（不执行）
dispatch        路由并调用 worker，生成 .md + .json 回执、更新台账
append-ledger   追加 TRIGGER/RECEIPT 台账行（幂等、字段转义）
```

并发参数（dispatch）：

- `--stale-seconds N`（默认 1800）：超时 pending/running 仅告警不阻断；
- `--concurrent-policy warn|block_same_target`（默认 warn）：阻断只针对新鲜同目标记录，退出码 2，不插入新派发、不调用 worker，写 `notices/CONCURRENCY-*.md`；
- `--max-inflight-total N` / `--max-inflight-per-source N`（默认 0 不限）：达到配额阻断并返回 `inflight_quota`。

## 状态语义

- `pending_or_inflight`：processing/inbox 尚未超时；
- `stale_pending`：processing/inbox 超过 staleSeconds（只告警，不改原文件）；
- `returned_unverified`：已收到回执但未核验执行；
- `failed` / `done_without_receipt`：失败或完成但缺回执。

**回执不等于已执行/已授权/已验收。**
