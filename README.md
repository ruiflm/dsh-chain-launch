# 链式启动 · Chain Launch

[![CI](https://github.com/ruiflm/dsh-chain-launch/actions/workflows/ci.yml/badge.svg)](https://github.com/ruiflm/dsh-chain-launch/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/ruiflm/dsh-chain-launch?include_prereleases&label=release)](https://github.com/ruiflm/dsh-chain-launch/releases)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange.svg)](#安全与已知限制)

**面向 DeepSeek Harness（DSH）的跨项目、跨会话任务派发与编排系统。**

> 状态：**v0.2.0-alpha（预发布）**。Host 原生临时 Agent 执行为实验性能力；接口、权限模型与实现会继续演进。请先阅读 [CHANGELOG.md](CHANGELOG.md) 与 [SECURITY.md](SECURITY.md)。

## 是什么

链式启动用稳定的 `Pxx` / `Pxx-Sxx` 代号，把一个项目里的任务交给另一个项目的受派目标执行，并保留请求、批准、回执、台账与审计证据。它**不是子代理**，也不冒充用户向目标原会话写入消息。

当前包含三条互补的能力线：

1. **只读状态与本地看板插件**：查看项目、角色、路由、能力绑定状态、协作组与健康信息，不执行派发；
2. **受控 Host 原生执行（实验性）**：在已登录的 DSH Host 内，通过能力信封与专用 worker profile 创建独立临时 Agent 执行最小任务，并以 attestation、回执和只读台账留痕；
3. **离线控制面与群组编排**：手工 DAG、固定批准、租约防重、重试/升级、状态查询与回执状态机。

旧的通用 `headless` 外部 adapter 与自动 `scheduler` 不再推荐用于新的生产派发；`scheduler.py` 已硬退役。保留的 PowerShell 辅助脚本仅作为历史/兼容工具，使用前请核对 [docs/security.md](docs/security.md)。

## 组件

```text
plugin/                  只读状态与本地看板插件（chain_launch；要求 DSH 0.3.0-rc.1+，含 0.4 预发布线）
plugin-host-executor/    实验性 Host 原生临时 Agent 执行器（alpha）
router/                  路由、dry-run、并发护栏、host-bound 分支与结构化回执
orchestrator/            群组任务编排控制面（DAG / 批准 / 租约 / 状态机）
tools/                   能力契约、Host bridge 客户端、回执 DB、台账 helper 等 Python 工具
scheduler/               已退役的旧调度器（仅保留兼容入口）
docs/                    架构、Host 执行器说明、安全边界、互操作契约、致谢
registry/                仅示例文件；真实运行态不入库
workbuddy/chain-launch/  独立 WorkBuddy 技能源（数据根独立）
```

### 只读状态插件

`plugin/`（公开包版本 `1.17.0-beta.1`）注册只读 `chain_launch` 工具并提供本地看板：

- `overview / projects / roles / route`：项目、会话代号、角色与路由预览；
- 能力绑定状态与协作组看板：只读展示，不自动派发、不授予权限；
- 治理看板：分组态势速览、会话详情弹窗、自登记职责/功能与多项目成员关系、Host 执行证据、回执与台账封存只读展示；
- `overview` 默认省略任务/结果正文；仅显式 `includeDetails=true` 返回截断预览，并可按项目过滤；
- **未配置 `registryDir` 时明确报错，不内置任何机器特定路径。**

安装：在 DSH 中通过插件管理器安装本仓库的 `plugin/` 目录，并把 `registryDir` 指向你的绝对 registry 路径（或设置 `CHAIN_LAUNCH_DSH_REGISTRY`）。

### Host 原生执行器（实验性）

`plugin-host-executor/`（`0.1.0-alpha.1`）提供受控临时 Agent 执行路径，详见 [docs/host-executor.md](docs/host-executor.md)。

核心链路：

```text
router 请求准入 / schema2 能力信封
  → 靶向 worker profile（read-only、ask、受派模型、禁用无关工具）
  → loopback 认证桥（一次性 pairing + HMAC、防重放、仅本机）
  → Host 内创建全新临时 Agent、挂载预设、仅保留受限读取工具
  → prompt 前预检权限，等待结果与事件
  → attestation 校验（模型、权限、实际可见工具、结束状态）
  → cancel / 清队列 / dispose
  → 结构化回执与独立 SQLite 记录
```

- 执行器默认 `enabled: false`（inert）；必须显式配置 `controlFile`、`envelopesDir` 等后才会启用；
- **模型/provider 以受派目标信封与 worker profile 为准**，不沿用派发方模型，不读取/输出凭据；
- 工具面仅保留受控读取工具；遇到审批 `pendingInput` 绝不自动批准，返回 `HOST_APPROVAL_REQUIRED`；
- 超时返回 `HOST_WAIT_TIMEOUT`，不把部分输出判为成功；
- Windows 下 `chain_*` 读取工具包含用户态句柄/身份稳定性与路径策略加固；**不是内核级 TOCTOU-safe**。

### 路由与回执

`router/router.py`：

- `route` / `dispatch`，支持 `--dry-run`（只读）；
- 语义路由（`roles.json` 关键词）或显式 `--to`；
- 并发护栏：默认 `warn`；可选 `--concurrent-policy block_same_target`、`--stale-seconds`、`--max-inflight-total` / `--max-inflight-per-source`；
- schema2 `dsh-host-bound` 信封走 Host bridge 分支；历史信封保持原 legacy 行为；
- 旧 `.md` 回执兼容，附加结构化 `.json`；回执文件不覆盖已有记录；失败/超时/取消不产生成功回执。

`tools/host_bound_receipts.py` 管理独立 SQLite 状态机（`prepared → running → done/failed`）；`host_bridge_client.py` 与 `host_dispatch_adapter.py` 负责 bridge 调用与 attestation 验证；`host_bound_status.py` 提供只读查询。

### 群组编排（离线控制面）

`orchestrator/` 提供：

- 手工结构化 DAG 的校验与不可变计划；
- 节点级风险/能力准入、固定批准；
- 租约防重、失败升级、重试策略与汇总；
- 只通过 `router` 执行节点，不绕过目标能力信封；成功判定要求经过验证的 attestation。

当前控制面可作为离线/实验性编排使用；Host 执行器仍为 alpha。

### WorkBuddy 技能

`workbuddy/chain-launch/` 是独立技能源，数据根由 `--root` 或 `CHAIN_LAUNCH_HOME` 指定；不要把技能根直接指向生产 DSH `_chain_launch` 目录。

## 快速开始

环境：Windows 10/11、PowerShell 5.1/7、Python 3.10+、Node.js 24、DSH 0.3.0-rc.2 或更新（rc.2/rc.3 已验证基础链路）。

1. 复制 `registry/*.example.json` 为你的本地 `registry.json` / `roles.json`，填入**你自己**的项目路径与会话代号；这些运行配置不要提交；
2. 安装并配置 `plugin/` 只读插件；
3. 若只需要状态/路由，无需启用 Host 执行器；
4. 若要试用 Host 执行器：按 [docs/host-executor.md](docs/host-executor.md) 创建专用 worker profile、能力信封并保持默认 disabled，先在独立 lab/只读任务验证；
5. 任何时候先用 `--dry-run` 检查准入与目标，再决定是否真实派发。

## 安全与已知限制

- **凭据边界**：Host 执行器不读取、不输出、不复制 `.credentials.yaml`、Token、Cookie 或 Authorization；实际账号由 Host 官方登录域管理。公开仓库、日志与 Issue 不得包含真实会话 ID、台账、回执、个人路径或凭据。
- **能力信封与 attestation**：模型、provider、权限预设、沙箱、审批策略与可见工具必须与信封一致；验证失败拒绝，不生成成功回执。
- **只读边界**：`read-only` 沙箱只约束写/执行，不约束读取；必须配合受限工具与路径/内容策略。用户态加固不能替代原生内核级保证。
- **Host 执行器为 alpha**：loopback HTTP + header sessionKey 仍非最终零信任边界；worker 当前按 runbook 人工启停，不提供可靠自动启停脚本。
- **DSH 版本差异**：DSH 0.3.0-rc.3 默认启用 `ui-cua`，其 `cua_run_code` 可绕过普通 `tools.restrict`；用于 host-bound worker 时必须在 worker profile 中显式禁用 `ui-cua` 或使用无 CUA 的组合，否则严格 attestation 会拒绝。桌面用户 profile 的 CUA 设置需单独评估。
- **不夸大的范围**：成功样本是最小无害任务；不代表大规模生产安全认证、完整业务验收或正式版本发布。
- **失败证据**：不删除、不改写历史失败计划/回执；不自动重试已失败计划。

详见 [docs/security.md](docs/security.md)、[docs/host-executor.md](docs/host-executor.md)、[docs/architecture.md](docs/architecture.md)、[docs/interop-contract-v1.md](docs/interop-contract-v1.md)。

## 版本与发布

- 公开仓库：<https://github.com/ruiflm/dsh-chain-launch>
- 当前公开代码版本：`0.2.0-alpha`（本快照）；插件包版本 `1.17.0-beta.1`；Host 执行器 `0.1.0-alpha.1`。
- 变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 借鉴与致谢

见 [docs/prior-art.md](docs/prior-art.md)。欢迎 Issue / PR；安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要在 Issue 附凭据、真实会话内容或私密台账。

## License

MIT © 2026 Chain Launch contributors。见 [LICENSE](LICENSE)。
