# 安全边界与运行建议

1. **密钥**：adapter 优先读环境变量 `DEEPSEEK_API_KEY`，否则读 `~/.dsh/.credentials.yaml` 的该键名；不回显、不写入回执。不要把凭据提交到仓库或 Issue。
2. **headless home 隔离**：`CHAIN_LAUNCH_DSH_HOME` 指向独立目录；同一 profile 不要双写实例运行。桌面会话与 headless 共享会话日志时需自行评估文件锁/并发。
3. **权限**：`--permission-mode` 默认 `read-only`（router）或 adapter 的 `workspace-write` 默认；不要对不可信任务使用 `danger-full-access`。
4. **命令/路径**：环境变量 `CHAIN_LAUNCH_DSH_BIN`、`CHAIN_LAUNCH_NODE`、`CHAIN_LAUNCH_CLI` 决定实际执行的程序；请确保它们指向可信、可写保护的本机路径。
5. **台账/回执**：只追加不删除历史；写失败不能产生半行；回执 JSON 失败主流程 fail-open（旧 `.md` 仍可用）。
6. **并发**：默认 `warn`；只有显式 `--concurrent-policy block_same_target` 或 `--max-inflight-* > 0` 才阻断；不要将阻断当作安全访问控制。
7. **数据脱敏**：公开仓库前移除 `registry.json`/`roles.json` 真实值、会话 ID、个人路径、回执中的项目内容。
8. **费用与外部 API**：链式启动本身不调用付费服务；实际模型/API 费用由你的 DSH 配置决定。
9. **只读视图隐私**：`overview` 默认不返回任务/结果正文；跨项目摘要必须由调用方显式传 `includeDetails=true` 才返回截断预览，并受 `project` 过滤。不要把 `includeDetails=true` 的输出写入公开日志或 Issue。
10. **通报最小化**：`CONCURRENCY-*.md` 不保存任务原文，仅保存长度与哈希前缀；通报文件独占命名，不覆盖已有记录。
