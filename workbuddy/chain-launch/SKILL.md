---
name: chain-launch
display_name: 链式启动
display_name_en: Chain Launch
description: 跨项目、跨会话的链式任务派发与接力：用项目/会话代号注册表、关键词路由、请求队列、结构化回执与追加式台账，把任务交给独立执行单元并审计回流。触发词：链式启动、跨项目派发、跨会话接力、链式任务、路由派发、TRIGGER、RECEIPT。
description_zh: 跨项目、跨会话的链式任务派发与接力工具：登记项目/会话代号，做只读路由与派发，提供并发护栏、结构化 JSON 回执、stale 看门狗字段与追加式台账。
description_en: Cross-project chain task dispatch and relay with session codes, read-only routing, a request queue, concurrency guardrails, structured JSON receipts, stale watchdog fields, and an append-only ledger.
examples_zh:
  - "查看链式启动当前状态和最近回执"
  - "把“补全来源清单”路由给 P02-S01，先只读预览，不执行"
  - "把这个任务派发给另一个项目并生成 RECEIPT 回执台账"
examples_en:
  - "Show Chain Launch status and recent receipts"
  - "Route a source-collection task to P02-S01 as a read-only preview"
  - "Dispatch a task to another project and record a structured RECEIPT"
version: 0.1.0
author: "Chain Launch contributors"
---

# 链式启动 · Chain Launch

你正在使用 **链式启动**：一个跨项目/跨会话的任务派发与接力技能。它用项目代号（如 `P01`）和会话代号（如 `P01-S01`）管理路由，把任务交给目标目录的独立执行单元，并用 `TRIGGER` / `RECEIPT` 台账与 JSON 回执留下审计记录。

**核心边界：链式启动不是子代理，也不是一次性脚本；回执 ≠ 已授权 / 已验收 / 已执行结论。**

## 目录与脚本

- 本技能根目录：`$SKILL_DIR`（即 `SKILL.md` 所在目录）。
- 主脚本：`scripts/chain_launch.py`（仅 Python 3 标准库，可通过 Bash 执行）。
- 运行前先读取参考：

@references/architecture.md
@references/configuration.md
@references/security.md
@references/interop-contract-v1.md
@references/registry-schema.md

部署目录（`--root` 或环境变量 `CHAIN_LAUNCH_HOME`）由使用者提供，结构：

```text
<root>/
├── registry/
│   ├── registry.json
│   └── roles.json
├── receipts/              # 运行后生成 .md + .json
├── dispatches/            # 派发件
├── notices/               # CONCURRENCY-*.md 告警工件
├── router.db              # SQLite（内部运行态）
├── router/requests/{inbox,processing,done,failed}/
├── ledger.md              # 追加式台账（可配置）
└── chain-launch.config.json   # 可选：workerCmd 等
```

`templates/` 下有 `registry.example.json`、`roles.example.json`、`config.example.json` 与 `worker-echo.py`。

## 何时使用

当用户要求以下事项时使用本技能：

1. 跨项目/跨会话派发任务、建立链式接力或批量编排；
2. 查看链式任务状态、最近回执或谁在等待回流；
3. 为任务做只读路由预览；
4. 写入请求队列或生成 `TRIGGER` / `RECEIPT` 台账；
5. 审查链式派发的 stale、并发告警、配额与回执 JSON。

## 推荐工作流

1. **初始化/读取部署**
   ```bash
   python3 "$SKILL_DIR/scripts/chain_launch.py" init --root "$CHAIN_LAUNCH_HOME"
   ```
   修改 `<root>/registry/registry.json` 与 `roles.json`，只填写真实项目路径与你自己的会话代号；不要把真实值提交到公开仓库。

2. **只读查看状态**
   ```bash
   python3 "$SKILL_DIR/scripts/chain_launch.py" status --root "$CHAIN_LAUNCH_HOME"
   ```
   输出项目/角色数量、最近请求（`effective_state` / `stale` / `receipt_present`）、stale 计数与最近回执。`stale_pending` 只表示 processing/inbox 超过 `staleSeconds` 未完成，**不会自动取消或改写原请求**。

3. **只读路由预览（不派发）**
   ```bash
   python3 "$SKILL_DIR/scripts/chain_launch.py" route --root "$CHAIN_LAUNCH_HOME" \
     --task "为项目补全来源清单" --from P01-S01
   ```

4. **写入请求队列**（不自动执行）
   ```bash
   python3 "$SKILL_DIR/scripts/chain_launch.py" request --root "$CHAIN_LAUNCH_HOME" \
     --from P01-S01 --task "为项目补全来源清单" --to P02-S01
   ```
   请求写入 `<root>/router/requests/inbox/`。

5. **派发**（需要先配置 workerCmd）
   ```bash
   python3 "$SKILL_DIR/scripts/chain_launch.py" dispatch --root "$CHAIN_LAUNCH_HOME" \
     --from P01-S01 --task "..." --to P02-S01 \
     --worker-cmd "python3 /path/to/worker.py --task-file {prompt_file} --cwd {cwd}" \
     --permission-mode read-only --timeout 600
   ```
   - 未给 `--worker-cmd` 时读取环境变量 `CHAIN_LAUNCH_WORKER_CMD` 或 `<root>/chain-launch.config.json` 的 `workerCmd`；都没有会明确报错，不会伪造执行结果；
   - worker 收到 stdin 的任务全文（同时 `{prompt_file}` 指向包含全文的临时文件）；末行可输出 JSON `{"exit":0,"result":"..."}`；
   - 完成后写 `<root>/receipts/<code>.md` 与附加 `<code>.json`（`schema_version`、`receipt_code`、`from/to`、`state`、`derived_state`、`exit`、`started_at/finished_at`、`result_summary`、`dispatch_file`、`receipt_file`、`detail_path`），并追加台账 `TRIGGER` / `RECEIPT`；
   - JSON 回执写失败只告警，不改变旧 `.md` 兼容真源。
   - **默认 warn**：`--concurrent-policy block_same_target` 才阻断新鲜同目标在飞记录；`--stale-seconds` 默认 1800，stale 仅告警不阻断；`--max-inflight-total` / `--max-inflight-per-source` 默认 0（不限）。阻断返回退出码 2，不插入派发、不调用 worker，并写 `<root>/notices/CONCURRENCY-*.md`。

6. **追加台账**（不派发）
   ```bash
   python3 "$SKILL_DIR/scripts/chain_launch.py" append-ledger --root "$CHAIN_LAUNCH_HOME" \
     --chain C-01 --jump 1 --doc "任务交付件" --owner P02-S01 --state 已回流 \
     --note "见 receipt" --checkpoint "docs/receipts/xxx.json"
   ```
   允许状态：`待回流|已回流|已通报|已升级|已闭环|不纳入|冻结`；字段内 `|` 转 `/`、换行转空格；完全相同行幂等跳过。

## 必须遵守

- **先只读后写入**：不确定时先 `route` / `status`；只有用户明确要求才写入 inbox 或派发。
- **不覆盖用户配置**：`init` 已有 `registry.json`/`roles.json` 时不覆盖；配置变更先给用户确认。
- **不传凭据**：不要把 API Key、Token、Cookie、私钥写进 registry、台账、命令参数、回执或公开仓库；worker 使用本机环境凭据。
- **不伪造结果**：没有 worker 或 worker 失败时如实返回 `failed` / 错误，不把建议写成已执行；`returned_unverified` ≠ 已执行/已授权/已验收。
- **不自动取消/删除**：stale/失败只告警并保留现场；不自动 kill 会话、不删除台账或历史回执。
- **并发保守**：默认 `warn`；阻断/配额仅按用户显式参数启用；不同目标项目应可并行；同一目标已有在飞任务时先向用户报告。
- **路径安全**：项目路径来自用户配置；不要为不可信任务使用 `danger-full-access`；默认 `read-only`。
- **结果回报**：向用户报告 `code`、`state`、`derived_state`、回执路径、JSON 回执是否存在、并发/配额是否触发、stale 告警与下一步建议。

## 输出格式建议

```text
链式启动结果
- 任务代号: <code>
- 发起 → 目标: <from> → <to>
- 状态: done/failed（derived: returned_unverified/failed）
- 回执: <receipt_file>（JSON: schema_version=1）
- 并发/配额: 无 / blocked(reason)
- 未决事项: ...
```
