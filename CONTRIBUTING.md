# 贡献指南

感谢关注链式启动。当前是早期 alpha，欢迎以 Issue/PR 形式反馈。

## 开发环境

- Windows 10/11（PowerShell 脚本以 Windows 为先；跨平台改进欢迎）
- Python 3.10+，仅标准库
- Node.js 22/24，DSH `>=0.3.0-rc.1 <0.4.0-0`（见 `plugin/package.json`）

## 提交前检查

```powershell
python -m py_compile router\router.py router\dispatcher.py router\request.py scheduler\scheduler.py
node --check plugin\index.js
# PowerShell 语法检查（若装有 pwsh）
[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path tools\chain-launch-mini.ps1), [ref]$null, [ref]$null)
```

并在隔离临时 registry 上验证 `--dry-run`、并发参数与 JSON 回执，不要在真实项目/台账上做破坏性试验。

## 提交约定

- 一次 PR 只做一类变更（功能 / 修复 / 文档）；
- 不提交密钥、令牌、真实会话 ID、个人绝对路径、运行数据库/日志、真实回执行内容；
- 新行为默认保持向后兼容；会阻断派发/改写台账的改动必须有显式 switch、回滚说明与测试；
- 更新相关 README/docs 与示例配置；
- Commit 规范建议：`feat(chain): ...` / `fix(router): ...` / `docs: ...`。

## 报告问题

请提供：DSH 版本、Python/Node 版本、脱敏后的配置片段、最小复现步骤、期望/实际结果。安全漏洞请勿公开披露，遵守 [SECURITY.md](SECURITY.md)。

## License

贡献即表示同意按 MIT License 发布。
