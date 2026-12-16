# 安全策略

## 报告安全问题

请不要在公开 Issue 中提交安全漏洞细节、凭据、令牌、真实会话内容或个人路径。请通过仓库维护者的 GitHub 私信/私密安全报告渠道（若启用）联系维护者，并附最小复现说明与影响范围；待修复后再公开讨论。

## 设计中的安全边界

- **无密钥入库**：适配器只从本机 DSH 凭证库或环境变量读取 `DEEPSEEK_API_KEY`；不在日志/回执/仓库中回显。请勿在 Issue/PR 中粘贴密钥。
- **独立 home**：headless profile 的 `DSH_HOME` 应独立于桌面 profile，避免多写者争用同一会话。
- **回执非授权**：`done`/`returned_unverified` 只表示执行器返回，不代表已验收、已授权或可发布。
- **并发策略默认 warn**：`block_same_target` 与配额需要显式参数开启；stale 记录只告警、不自动取消任务。
- **路径与命令**：adapter 运行外部 DSH CLI；仅在你信任的本机环境使用。不要把 `CHAIN_LAUNCH_DSH_BIN`/`CHAIN_LAUNCH_NODE` 指向不可信路径。
- **公开仓库清洁**：提交前检查 `registry.json`、`roles.json`、日志、回执、`.db` 与示例，确保已脱敏。

## 支持范围

当前为早期 alpha，仅适合受控的本地/自托管环境；未做多租户隔离、远程认证或不可信输入加固。
