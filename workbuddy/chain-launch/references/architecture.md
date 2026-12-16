# 架构

链式启动把跨项目任务拆成可审计的链路：

```text
调用方
  │  route（只读预览）/ request（写入 inbox）/ dispatch（执行）
  ▼
chain_launch.py ── registry/roles 选目标 ──► SQLite dispatches + dispatches/<code>.md + ledger.md
  │
  ├── 请求队列：router/requests/{inbox,processing,done,failed}/*.json
  ├── worker 命令（由配置/参数提供；独立执行，stdin 收任务，末行 JSON 回结果）
  └── receipts/<code>.md + receipts/<code>.json + ledger RECEIPT
```

- `registry.json`：项目代号/路径、会话代号/session ID、active codes；真实值仅保留在用户本地。
- `roles.json`：项目角色、main_task、关键词、边界、可执行状态。
- `status`：只读派生请求/回执状态（`pending_or_inflight`、`stale_pending`、`returned_unverified`、`failed`、`done_without_receipt`）。
- 回执/台账：追加式；JSON 回执写失败 fail-open，旧 `.md` 仍可审计；`returned_unverified` ≠ 已执行/已授权/已验收。
- 并发：默认 `warn`；`block_same_target`、在飞配额需显式开启；stale 只告警、不阻断、不取消任务。

## 与 DSH 插件版的关系

本 WorkBuddy 技能包是 `dsh-chain-launch` 的跨平台整理版，核心语义与回执 JSON v1 对齐；DSH 桌面状态插件保留在 GitHub 项目的 `plugin/`，不属于 WorkBuddy 技能的必需组件。`scripts/chain_launch.py` 只依赖 Python 3 标准库，可通过 Bash 调用。
