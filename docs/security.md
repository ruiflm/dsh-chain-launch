# 安全边界与运行建议

> 本项目处于 alpha。以下为公开版本的安全边界；实际部署请以你的威胁模型、DSH 版本和专用 runbook 为准。

1. **凭据边界**
   - Host 原生执行器不读取、不输出、不复制 `.credentials.yaml`、环境变量 Token、Cookie 或 Authorization；模型调用账号由 DSH 官方已登录域管理；
   - 公开仓库、Issue、日志、回执、信封不得包含凭据值、真实会话 ID、个人路径或私有台账。
2. **能力信封**
   - 只有通过契约/哈希/模型/权限/工具面校验的 `bound` schema2 信封才允许 host-bound 派发；
   - `read-only` 是目标绑定 profile 的显式配置，不能只写在信封标签里；
   - 失败/超时/未通过 attestation 不得生成成功回执。
3. **只读工具与路径策略**
   - `read-only` 沙箱只约束写/执行，不约束读取；必须使用受限读取工具、路径/内容策略；
   - 用户态句柄/身份/目录稳定性加固是缓解措施，**不是内核级 TOCTOU/no-reparse 安全保证**；
   - 仅用于受控可信工作区；不要用于不可信并发写入环境或敏感凭据目录。
4. **DSH 0.3.0-rc.3 的 CUA 注意**
   - `ui-cua` 在 rc.3 默认启用，其 `cua_run_code` 由独立工具注册层提供，普通 `tools.restrict` 可能无法移除；
   - 用于 host-bound worker 的 profile 必须显式 `ui-cua.enabled: false` 或使用不含 CUA 的官方组合；未禁用时严格 attestation 会拒绝工具面泄漏；
   - 桌面用户 profile 的 CUA 设置按用户需要单独评估，不应为 worker 方便修改桌面默认权限。
5. **审批与取消**
   - `ask` 遇到 `pendingInput` 时执行器只记录并取消，不自动批准；返回 `HOST_APPROVAL_REQUIRED`；
   - `cancel` 不丢弃 pending inbox，清理需通过官方 `updateQueue(remove)`/受支持生命周期并核实队列为 0；
   - 超时返回 `HOST_WAIT_TIMEOUT`，不把部分输出判成功。
6. **Bridge 与 worker**
   - loopback HTTP + 一次性 pairing/HMAC/sessionKey、防重放/过期、ACL 降权 controlFile；仍是 alpha，不是最终零信任边界；不得暴露到网络；
   - worker 需按 runbook 人工启动并清理 controlFile/bootstrap 临时输出；不可靠自动启停脚本已移除，不应恢复使用。
7. **数据最小化**
   - `overview` 默认不返回任务/结果正文；`includeDetails=true` 才返回截断预览并受 `project` 过滤；
   - 并发 notice 不保存任务原文，仅长度与哈希前缀；回执/台账只追加不覆盖。
8. **旧外部 headless adapter**
   - 通用 headless 外部 adapter 不再作为新生产派发路径；旧 `scheduler.py` 已硬退役；
   - 若仍运行历史 PowerShell 工具，应自行审查凭据/路径/权限，不要把它们当作 Host 原生执行器的安全等价物。
9. **失败证据**
   - 不自动重试已失败计划；保留失败回执/诊断，不删除或回写为成功。
10. **报告问题**
   - 安全报告请按 [SECURITY.md](../SECURITY.md) 私下提交；勿附真实凭据、会话内容或私有台账。
