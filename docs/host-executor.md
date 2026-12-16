# Host 原生执行器（实验性，alpha）

本文说明 `plugin-host-executor/` 与 router/orchestrator 的 host-bound 分支。**Host 执行器是实验性能力，不是通用开放服务；当前仅建议在受控可信工作区做最小任务。**

## 架构

```text
router.py / orchestrator
  │  schema2 能力信封（dsh-host-bound）
  ▼
HostBridgeClient（tools/host_bridge_client.py）
  │  loopback HTTP /bridge/execute，HMAC 签名 + 一次性 pairing
  ▼
plugin-host-executor（DSH Host 内）
  │  校验目标/信封/权限/工具面
  ├─ ctx.agents.create 新临时 Agent（新 UUID）
  ├─ preset / model / 受限工具 / mask / 权限预检
  ├─ sessionController.prompt / wait
  ├─ 事件采集 → attestation
  └─ cancel / wait / updateQueue(remove) / dispose
  ▼
host_bound_dispatches.db + host-bound-receipts/<code>.md
```

router 的 legacy headless 分支与 host-bound 分支并存；schema2 `runtime.kind: dsh-host-bound` 走 Host 执行器，旧信封不会自动路由到新路径。`scheduler.py` 已硬退役，不再作为执行入口。

## 信封要点（schema2）

- `status: bound`、`target_code`、`workspace.cwd`；
- `model.provider` / `model.model`：受派目标模型，执行器会在启动前与实际预设/组合模型核对；
- `runtime.kind: dsh-host-bound`；
- `runtime.permission_mode: read-only`、`approval_policy: ask`；
- `runtime.agent_preset`、`runtime.allowed_tools`；
- 信封原始字节 SHA-256 会贯穿准入、bridge、attestation 与回执。

## 环境与启动

Host 执行器不会自动启动 worker。已有安装的实际 worker profile 示例（请按你的部署路径调整）：

- 专用 DSH profile：`dsh-base` + `dsh-web-app` + 本执行器插件；
- 模型指向受派目标；
- permission 默认只读、sandbox `read-only`、approval `ask`；
- **DSH 0.3.0-rc.3 起**必须显式 `ui-cua.enabled: false`（或使用不含 CUA 的官方组合），否则 CUA 的 `cua_run_code` 可进入工具面导致 attestation 拒绝；
- 官方 CLI 以独立 `DSH_HOME` 与回环临时端口手工启动 worker；bootstrap 输出含临时 token，不打印、不落盘；
- bridge control file 只留在受限 ACL 的本机路径；任务结束后停止 worker 并删除已消费的 control file。

DSH 核心版本兼容：0.3.0-rc.2 与 0.3.0-rc.3 已完成 lab/最小真实派发验证；不把 rc.2 证据外推到其他版本。

## 权限与工具面

- `read-only` 沙箱只约束写/执行；读取路径必须由专用受限工具与策略约束；
- 读取工具：`chain_read_file`、`chain_list_dir`（及可选 `chain_grep`），使用路径策略与用户态句柄/身份稳定性检查；
- 明确**不是内核级 TOCTOU/no-reparse 保证**；不用于不可信并发写入环境、敏感凭据目录或跨信任域数据；
- 默认继承工具必须被掩码；attestation 要求可见工具与实际调用符合信封；
- `input-required` 仅记录、取消并返回 `HOST_APPROVAL_REQUIRED`；不自动批准；
- 失败/超时/取消不产生成功回执；诊断不含 prompt/凭据值。

## 回执与只读查询

```text
registry/host_bound_dispatches.db      # prepared/running/done/failed
registry/host-bound-receipts/<code>.md # 不覆盖已有回执
```

只读查询：

```powershell
python tools/host_bound_status.py --db <你的 host_bound_dispatches.db> --limit 20
# 或设置 CHAIN_LAUNCH_HOST_DB
```

成功回执只有在 attestation 校验通过后才生成；`failed` 行与失败样本应保留用于审计，不自动重试已失败计划。

## 已知限制

- 内核级 TOCTOU/no-reparse 防护未实现，用户态加固不能替代；
- bridge 为 loopback HTTP + header sessionKey alpha，不是最终零信任 IPC/TLS；
- worker 需人工启停，没有经过验证的自动启停脚本；
- `sessionController.create` 并不返回 AgentHandle；执行器当前走 `ctx.agents.create` 并在 setup 中处理 preset/模型/工具面，所有权约定仍为 alpha；
- 未进行大规模业务验证；所有真实派发先 `--dry-run`，任务最小化、可回滚。
