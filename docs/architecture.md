# 架构

## 总览

```text
调用方 / 会话（代号 Pxx-Sxx）
  │
  ├─ 只读查看：plugin/（chain_launch + 本地看板）
  │
  ├─ 单任务：router.py route --dry-run → dispatch
  │             │
  │             ├─ schema2 dsh-host-bound → HostBridgeClient → HostExecutor（Host 原生临时 Agent）
  │             └─ legacy 分支（历史兼容；scheduler 已退役）
  │
  └─ 群组任务：orchestrator submit → plan → approve → run
                  每个节点仍经 router 能力准入
```

## 核心设计

1. **稳定代号**：`registry.json` / `roles.json` 将项目、会话代号、角色、关键词与边界分离于临时派发会话。
2. **Host 原生临时 Agent**：`plugin-host-executor` 在 DSH Host 内创建全新临时 Agent，不续写派发方或目标原会话；模型/provider/预设/权限由受派目标绑定配置与信封约束，独立临时会话通过结构化 attestation 证明实际运行面。
3. **能力信封 / 准入**：`tools/capability_contract.py` 与 router host-bound 分支校验目标、工作区、模型、权限与工具面；无有效信封时 fail-closed。旧的通用 headless 外部 adapter 不是新的 Host 执行路径。
4. **受限工具与路径策略**：执行器默认掩码继承工具，仅保留受限读取工具；用户态句柄/身份/目录稳定性检查、路径策略、内容策略与资源上限降低越界风险，但不宣称内核级安全保证。
5. **回执与状态机**：router 保持旧 `.md` 回执兼容并附加结构化 JSON；host-bound 使用独立 SQLite (`host_bound_dispatches.db`) 与 `host-bound-receipts/`；失败/超时/取消保留 failed 记录，不生成成功回执。
6. **群组编排**：`orchestrator/` 使用不可变 DAG 计划、固定批准、租约防重、重试/升级与汇总；只经 router 执行节点，要求 verified attestation。
7. **只读插件/看板**：`plugin/` 仅展示状态与协作组治理元数据，不授予权限、不自动派发、不改写注册表/策略。
8. **环境隔离**：建议为 worker 使用专用 profile（只读沙箱、ask 审批、受派模型、禁用无关工具），与桌面用户 profile 分开；DSH 0.3.0-rc.3 下 worker 必须禁用 `ui-cua` 或使用无 CUA 组合。

## 已知限制

- Windows-first；Host 执行器为 alpha，loopback bridge 仍非最终零信任边界；
- 核心读取工具的完整物理路径/句柄稳定检查尚未达到内核级 TOCTOU 保证；
- worker 需按 runbook 人工启动/停止；
- 不提供多租户隔离或远程认证；仅建议受控可信工作区做最小任务验证；
- `router.db` / `registry/dispatches/` 等是部署本机运行态，不属于公开接口契约。
