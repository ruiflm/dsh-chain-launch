# 跨侧只读接口契约（Interop Contract v1）

本文定义 DSH 侧链式启动向外部工具/编排方（例如 Studio）暴露的只读稳定接口。

- 契约版本：`1`（2026-12-16）
- 原则：只增可选字段；消费方忽略未知字段、容忍历史回执缺可选字段；破坏性变更需升级版本。

## 回执 JSON

路径：`<chainRoot>/registry/receipts/<code>.json`

| 字段 | 必需 | 说明 |
|---|---|---|
| `schema_version` | 新写可选 | 当前 `"1"` |
| `receipt_code` | 是 | 任务回执编号 |
| `from` / `to` | 是 | 发起方 / 目标代号 |
| `state` | 是 | `done` / `failed`（执行器结果） |
| `derived_state` | 新写可选 | `failed` / `returned_unverified`（已回流未核验，不等于已执行/授权） |
| `exit` | 是 | 子进程退出码 |
| `started_at` / `finished_at` | 是 | Unix epoch 秒 |
| `result_chars` / `result_summary` | 是 | 完整正文长度 / 摘要（最长 1200 字符） |
| `dispatch_file` / `receipt_file` | 是 | 派发件 / 旧 `.md` 回执路径 |
| `detail_path` | 新写可选 | 长文细节/完整回执路径 |

可选扩展字段：`envelope`、`title`、`final` 等；消费方忽略未知字段。JSON 写入失败时主流程 fail-open，旧 `.md` 仍是兼容真源。

## 通报 Notice

- DSH 路径：`registry/notices/CONCURRENCY-<YYYYMMDD-HHMMSS>-<target>.md`；同秒冲突时追加 `-02` 等后缀，不覆盖已有通报；
- 外部工具应写入自己的 notices 目录，**不得写 DSH registry/台账/队列**；
- 通报是信息性告警/阻断记录，不是派发、命令或授权；
- 默认策略 `warn`；`block_same_target` 只对新鲜（未 stale）的同目标在飞记录生效；过期/stale 只告警不阻断；配额默认 0（不限）。
- 通报不包含任务原文，仅含任务长度与 SHA-256 前缀；这是内容最小化，不改变 Notice v1 的字段语义。

## 内部运行态（不在 v1 契约内）

`registry/router.db`、`registry/dispatches/<code>.md` 属于 DSH 内部运行态；外部只读消费 `.json` 回执、`notices/` 与只读工具 `chain_launch op=overview`，不要读写 `router.db`。未来如需稳定导出，将另定 `dispatch-export/v1`。
