# 架构

## 总览

```text
调用方/会话
   │  request.py 或 router.py route/dispatch
   ▼
router.py ── 选目标（roles.json 打分）──► 派发件/台账/SQLite dispatches
   │
   ▼  tools/dsh-chain-adapter.ps1
独立 DSH headless 会话（独立 DSH_HOME，真实会话，不是子代理）
   │
   ▼  RECEIPT（.md + 附加 .json）
registry/receipts/ + 台账 + notices/

dispatcher.py：串行消费 router/requests/inbox → processing → done/failed
scheduler.py ：SQLite 保存项目/任务/依赖，经同一 adapter 执行
plugin/      ：DSH 只读工具 chain_launch；overview/route 等
```

## 关键设计

### 1. 稳定代号而非临时 ID
`registry.json` 维护项目（`Pxx`）、会话（`Pxx-Sxx`）、路径；`roles.json` 维护关键词、主任务、边界与可执行状态。临时派发会话使用 `源代号-序号-目标代号` 编号，不冒充原会话。

### 2. 真实独立会话
adapter 调用本机 DSH CLI 的 `headless` profile，任务经 stdin 传入，最终以末行 JSON 返回结果与退出信息。headless 使用独立 `DSH_HOME`，与桌面会话隔离。需要用户自行配置 DSH 与凭据。

### 3. 请求队列与派发
- `router.py dispatch`：同步等待一个临时会话完成；支持只读 `--dry-run`；写 `registry/dispatches/<code>.md`、台账 TRIGGER/RECEIPT、`.md` + `.json` 回执（不覆盖既有文件）；超时/adapter 异常也落 `failed` 收口；
- `dispatcher.py`：轮询 `router/requests/inbox/*.json`，处理后移入 `done/failed`，并由 `result.json` 记录状态；opt-in 并发/stale/配额参数透传给 router；
- `scheduler.py`：定时/依赖任务；`scheduler.db` 是运行态，不入库。

### 4. 台账与回执
- 台账是追加式 Markdown 表格；`tools/ledger_io.py` 与 `tools/chain-launch-mini.ps1` 共用 Windows 命名互斥，做字段转义（`|`→`/`、换行→空格）、UTF-8 无 BOM 校验、相同完整行幂等、单次追加 + fsync；绕过 helper 的外部直写不在协作锁范围；
- `.md` 为兼容真源；`.json` 为附加结构化摘要（写失败不影响主流程）；`returned_unverified` 仅表示已回流，不代表已执行/授权。

### 5. 看门狗/并发派生
- `plugin/index.js` 的 `overview` 读取 router 请求目录，派生 `effective_state`、`age_seconds`、`stale`；`processing/inbox` 超过 `staleSeconds` 归 `stale_pending`，只告警不改队列；默认省略任务/结果正文，`project` 过滤最近请求/回执，显式 `includeDetails=true` 才附截断预览；
- router 的 `--stale-seconds` 控制 stale 判定；stale 不参与同目标阻断；
- 在飞配额与同目标阻断均为显式 opt-in（默认 warn / 配额 0）；检查/插入由 SQLite 写事务串行化，阻断前不插入 dispatch 行，不启动临时会话；所有开放 pending/running 记录都参与 stale 判断（不受 24 小时窗口遗漏），但只有新鲜记录参与阻断/配额。

### 6. 已知限制
- 当前以 Windows + PowerShell 为主；Linux/macOS 需自行替换 adapter/脚本；
- `router.db`、`registry/dispatches/` 是内部运行态，不是稳定跨工具接口；
- stale 仅只读告警，重启恢复/自动续跑尚未完整实现；
- 不提供多租户隔离或远程认证；请仅在受控本机环境使用。
