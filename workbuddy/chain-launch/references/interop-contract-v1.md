# 跨侧只读接口契约 v1（WorkBuddy 版摘要）

- 版本：`1`（2026-12-16）；只增可选字段，未知字段忽略。
- 回执 JSON：`<root>/receipts/<code>.json`，字段：`schema_version:"1"`、`receipt_code`、`from`、`to`、`state`（done/failed）、`derived_state`（failed/returned_unverified）、`exit`、`started_at`、`finished_at`、`result_chars`、`result_summary`、`dispatch_file`、`receipt_file`、`detail_path`。
- `derived_state=returned_unverified` 仅表示已回流，不等于已执行/已授权/已验收。
- 并发通报：`<root>/notices/CONCURRENCY-<YYYYMMDD-HHMMSS>-<target>.md`；信息性工件，不是命令/授权；不自动重试/取消。
- 追加式台账：`<root>/ledger.md`；状态枚举 `待回流|已回流|已通报|已升级|已闭环|不纳入|冻结`；零删除。
- 破坏性字段/语义变化需升 `contract_version=2` 并通报；不得把内部 `router.db` 当稳定跨侧接口。
