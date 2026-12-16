# 安全与信息保护

- 不要提交/公开真实的 `registry.json`、`roles.json`、会话 ID、个人绝对路径、`router.db`、回执正文或凭据；公开示例只能使用占位符。
- worker 凭据应来自本机环境或密钥管理工具，不要写进 `workerCmd` 参数、日志、台账或回执。
- 默认 `warn`；只有在明确需要时才使用 `block_same_target` 或配额；它们不是安全访问控制。
- 不自动取消、删除、覆盖任务或台账；stale/失败只告警并保留现场；需要人工确认后再处理。
- worker 对项目有写权限时，遵循用户授权范围；不可信任务不要给 `danger-full-access` 等价权限。
- `returned_unverified` 仅表示已回流；不能把回执当作已执行/已授权/已验收/已发布。
- 本技能不内置任何付费 API；模型/外部调用费用由你自己的 worker/环境决定。

## 公开仓库前自检

搜索 `CHAIN_LAUNCH_HOME` 的真实目录、`C:\Users\`、`/home/`、真实 session ID、`api_key`/`token`/`sk-` 等模式；删除运行数据库与回执目录。
