# 链式启动 · Chain Launch

[![CI](https://github.com/ruiflm/dsh-chain-launch/actions/workflows/ci.yml/badge.svg)](https://github.com/ruiflm/dsh-chain-launch/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/ruiflm/dsh-chain-launch?include_prereleases&label=release)](https://github.com/ruiflm/dsh-chain-launch/releases)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange.svg)](#路线图)

**面向 DeepSeek Harness（DSH）的跨项目、跨会话派发与接力系统。**  
把任务交给另一个项目里的真实独立会话执行，保留请求队列、回执、台账、调度与并发护栏；不是子代理，也不是一次性脚本。

> 状态：**v0.1.0 公开 alpha（预发布）**。接口与实现会随社区反馈演进；请先阅读 [CHANGELOG.md](CHANGELOG.md) 与 [SECURITY.md](SECURITY.md)。

## 为什么做这个

单个 DSH 会话很难同时了解多个项目的目录、规则和上下文；DSH 原生子代理适合父会话内的并行探索，但不适合让另一个项目的独立会话长期运行、被用户接管、再把正式回执交回。

链式启动把这件事拆成可审计的几层：

- **项目/会话代号**：稳定的 `Pxx` / `Pxx-Sxx` 注册表，而不是临时会话 ID；
- **真实独立会话**：通过 DSH headless profile 启动或续跑（外部进程），不是子代理；
- **请求队列**：`request → inbox → processing → done/failed` 的持久化请求目录；
- **可审计回执与台账**：`TRIGGER` / `RECEIPT`、旧 `.md` 回执 + 附加结构化 `.json`；
- **调度与看门狗**：定时调度、stale 检测、在飞配额、可选同目标并发阻断、互斥且幂等的追加式台账 helper；
- **只读状态插件**：DSH 内的 `chain_launch` 工具，查看项目、代号、角色、路由与最近请求/回执派生状态。

## 组件

```text
plugin/                  DSH 只读状态插件（chain_launch 工具）
router/                  router.py / dispatcher.py / request.py（派发路由与请求队列）
scheduler/               基于 SQLite 的定时/依赖调度器（DSH headless 适配）
tools/                   PowerShell 驱动：chain-drive、DSH adapter、台账、派发小工具
registry/                registry.json / roles.json 示例
docs/                    架构、安全边界、回执/通报接口契约
```

### 只读状态插件

`plugin/` 是一个 DSH 本地插件，注册 `chain_launch` 工具：

- `overview`：项目、会话、角色、最近请求/回执、`requestSummary`、`staleCount`；
- `projects` / `roles`：注册表与角色清单；
- `route`：基于关键词的只读路由预览（不派发）。

派生状态严格区分：

- `pending_or_inflight`：请求仍在处理/排队；
- `stale_pending`：processing/inbox 超过 `staleSeconds`（默认 1800 秒）仍未完成，**只告警、不自动改原文件**；
- `returned_unverified`：已收到回执，但**不等于已执行/已授权/已验收**；
- `done_without_receipt` / `failed`。

当前 DSH 侧已验证版本为 1.4.1（本仓库插件包 0.1.1 为其公开整理版）。`overview` 默认省略任务/结果正文，并按 `project` 过滤最近请求、最近回执与汇总计数；只有显式传 `includeDetails=true` 才返回截断预览。

### 路由与派发

- `router.py`：按 `roles.json` 关键词打分选目标，支持 `--dry-run`、`--to`、`--force`；派发时记录 SQLite `dispatches`，写派发件、台账 TRIGGER/RECEIPT，调用 headless adapter；
- `dispatcher.py`：扫描请求 `inbox/`，转为 `processing/done/failed`，适合后台串行处理；
- `request.py`：模型/调用方提交标准化请求文件；
- 并发护栏：
  - `--concurrent-policy warn|block_same_target`（默认 warn）；
  - `--stale-seconds N`（默认 1800，超时只告警，不阻断）；
  - `--max-inflight-total N` / `--max-inflight-per-source N`（默认 0 不限）；
  - 阻断时返回退出码 2，不插入新派发、不启动会话，并写 `notices/CONCURRENCY-*.md`；
  - 并发检查/插入使用 SQLite 写事务串行化，通知文件独占创建不覆盖；通报不保存任务原文，仅保存长度与哈希前缀；
- 回执：旧 `.md` 保持兼容，附加 `.json` 原子创建、不覆盖已有回执、写失败 fail-open（旧 md 仍可审计）；超时或 adapter 异常也会落 `failed` 收口回执，不留 `pending`；

### 调度器

`scheduler/scheduler.py`（Windows 友好）使用 SQLite 保存项目、任务、依赖与运行状态，支持 `plan/run/status`；通过同一个 DSH headless adapter 执行。历史检索（`ctx-history`）是可选集成，未配置时不会阻断调度。

## 快速开始

### 环境

- Windows 10/11 + PowerShell 5.1/7（PowerShell 脚本需要 UTF-8 BOM）
- Python 3.10+（无第三方 Python 依赖）
- Node.js 22/24 + 已安装 DeepSeek Harness（DSH），并配置好一个 `headless` profile
- DSH headless 调用凭据由本机 DSH 凭证库提供；本仓库不保存任何密钥

### 1. 准备自己的 registry

复制示例：

```powershell
Copy-Item registry\registry.example.json registry\registry.json
Copy-Item registry\roles.example.json registry\roles.json
```

按你的项目修改 `registry.json`（项目路径、会话代号/ID）与 `roles.json`（关键词、边界）。这些文件是你的部署配置，**不要提交真实会话 ID、个人路径或凭据**。

### 2. 安装 DSH 只读插件

```powershell
# 在 DSH 插件管理器中使用本地插件目录（把路径换成本仓库的 plugin/）
plugin_manager install_bundle <本仓库路径>\plugin
```

或把 `plugin/cordis.patch.yml` 中的 `registryDir` 改为你的绝对 registry 路径（也可设环境变量 `CHAIN_LAUNCH_DSH_REGISTRY`）。然后重启/重新加载 DSH，调用 `chain_launch op=overview` 验证。未配置 `registryDir` 时工具会明确报错，不会回退到任何机器特定路径。

### 3. 配置 headless adapter

`tools/dsh-chain-adapter.ps1` 需要以下环境变量（或在调用参数里指定）：

```powershell
$env:CHAIN_LAUNCH_DSH_BIN = 'C:\path\to\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js'
$env:CHAIN_LAUNCH_NODE    = 'C:\path\to\node.exe'
$env:CHAIN_LAUNCH_DSH_HOME = 'C:\path\to\isolated\dsh-headless-home'
```

- `DSH_HOME` 指向独立的 headless profile 家目录（不要与桌面的 profile 混用）；
- 凭据可从 `~/.dsh/.credentials.yaml` 的 `DEEPSEEK_API_KEY` 或环境变量读取，脚本不会回显；
- 模型/API 费用与配额由使用者自行承担。

`chain-drive-mini.ps1` 默认使用同目录 `dsh-chain-adapter.ps1`，也可用 `-Cli` 或 `CHAIN_LAUNCH_CLI` 覆盖。

### 4. 例子

```powershell
# 只读路由预览
python router\router.py route --task "为项目补充来源清单" --from P01-S01

# 只读状态（DSH 工具）
# chain_launch op=overview
# chain_launch op=route task="..." from="P01-S01"
```

派发会真实启动会话；请先在只读权限和测试项目里验证。

### WorkBuddy 技能

WorkBuddy 适配仅保留独立技能源：`workbuddy/chain-launch/`（`SKILL.md`、`references/`、`scripts/chain_launch.py`、`templates/`）。它是跨平台的独立规范化部署目录，数据根由 `--root` 或 `CHAIN_LAUNCH_HOME` 指定（回执在 `<root>/receipts/`，不是 DSH 实盘的 `registry/receipts/`），不要直接把技能根指向生产 DSH `_chain_launch` 目录。连接器/CLI 自动安装不属于本仓库范围。

## 安全与边界

- **独立会话而非子代理**：派发目标是真实 DSH 会话，用户可在 DSH 中查看/接管；不会伪造为普通用户消息。
- **只读优先**：`plugin/` 只读；`overview` 默认不返回任务/结果正文，且 `project` 过滤最近请求/回执；显式 `includeDetails=true` 才返回截断预览；派生 stale 只告警，不改队列/不取消任务。
- **回执≠授权**：`returned_unverified` 仅表示收到回执，不能自动升级为已执行/已验收/已发布。
- **台账追加式**：不删除历史行。通过 `tools/ledger_io.py`（router/scheduler）或 `tools/chain-launch-mini.ps1` 写入时，共享 Windows 命名互斥、字段转义、UTF-8 无 BOM、相同完整行幂等、单次追加 + fsync；写入失败不产生半行。绕过 helper 直写台账的其他进程不在协作锁保证范围内。
- **并发**：默认 `warn`；阻断/配额需显式开启；同目标阻断只对新鲜记录生效；跨项目互不阻塞设计；
- **不要在仓库提交**：`registry.json`/`roles.json` 的真实会话 ID、本机绝对路径、`*.db`、运行日志、`.credentials.yaml`、令牌或个人数据；`.gitignore` 已覆盖常见运行态。
- **headless 家目录隔离**：不要让 headless 与桌面 profile 同时写同一会话；每个共享 profile 只运行一个写入实例。

详见 [docs/architecture.md](docs/architecture.md)、[docs/security.md](docs/security.md)、[docs/interop-contract-v1.md](docs/interop-contract-v1.md)。

## 借鉴与致谢

链式启动的设计参考了 DSH 开源社区中以下项目的公开 README/实现思路（未复制其代码；具体差异见 [docs/prior-art.md](docs/prior-art.md)）：

- `dsh-workspace-dispatch`（跨目录真实会话派发、回报唤醒、看门狗、在飞配额）
- `agent-relay-dsh`（多会话接力、单写者租约、持久恢复）
- `dsh-swarm-orchestrator`（活跃 run 告警/阻断策略）
- `@linxin666/dsh-client-ui-task-board`（Host 权威台账、cron、任务板）
- DSH 官方 `agent-team` / `workflow` / `schedule` 等接口

## 路线图

- [ ] 插件发布到 npm / 社区插件目录
- [ ] `router.db` 派发记录导出格式（`dispatch-export/v1`）
- [ ] 更完整的失败恢复与 cross-restart watchdog（当前 stale 派主要只读告警）
- [ ] 可选单写者 CAS 租约（PID+token+TTL）
- [x] 自动化单测（插件隐私 fixture、router 超时/回执/看门狗/配额/台账并发；见 `tests/`）
- [ ] 英文文档与更多端到端测试（当前以 Windows 为主）
- [ ] 更多 DSH 版本兼容矩阵

欢迎提 Issue / PR；见 [CONTRIBUTING.md](CONTRIBUTING.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要在公开 Issue 附凭据或真实会话内容。

## License

MIT © 2026 Chain Launch contributors。见 [LICENSE](LICENSE)。
