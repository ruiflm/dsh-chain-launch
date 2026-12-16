# dsh-chain-launch-host-executor（实验性 / alpha）

面向 DeepSeek Harness（DSH）0.3.0 线的 **Host 原生临时 Agent 执行器**，为链式启动提供受控执行路径。当前版本 `0.1.0-alpha.1`，**不是通用开放服务**。

## 特点

- 通过 DSH Host 的 `agents` / `agentPresets` / `tools` / `sessionController` 服务创建独立临时 Agent，不续写派发方或受派目标原会话；
- 默认 `enabled: false`，显式配置后才启动；`controlFile`、`envelopesDir` 为必填；
- 目标 schema2 `dsh-host-bound` 能力信封规定模型/provider、预设、只读模式、审批策略与允许工具；
- 仅保留受限读取工具（`chain_read_file` / `chain_list_dir` 等），在 prompt 前检查实际权限与工具面；
- 仅监听 loopback 的 HTTP bridge：一次性 pairing、HMAC 请求签名、防重放/过期、timing-safe；不打印/不落盘 pairing/sessionKey；
- `input-required`：不自动批准，取消并返回 `HOST_APPROVAL_REQUIRED`；
- 超时返回 `HOST_WAIT_TIMEOUT`，不把部分结果判成功；
- 成功时返回结构化 attestation，并在退出清理中 cancel / 清队列 / dispose。

## 配置示例

```yaml
- id: chain-launch-host-executor
  config:
    enabled: false
    # enabled: true only in a dedicated, target-bound worker profile after review
    controlFile: '/absolute/path/to/host-runtime/worker-control.json'
    envelopesDir: '/absolute/path/to/registry/capability-envelopes'
    preset: 'standard'
    provider: 'deepseek-account'
    model: 'deepseek-flash'
    timeoutMs: 60000
```

## 安全边界（务必阅读）

- **仅适用于受控、可信工作区**；`chain_*` 读取工具的句柄/身份/路径检查属于用户态缓解，**不是内核级 TOCTOU/no-reparse 安全保证**；
- `read-only` 沙箱只限制写/执行，不限制路径读取；必须依靠受限工具、路径策略与内容策略；
- `ui-cua` 在 DSH 0.3.0-rc.3 默认启用，其 `cua_run_code` 可绕过普通 `tools.restrict`；host-bound worker profile **必须禁用 `ui-cua` 或使用无 CUA 组合**，严格 attestation 才可通过；
- Host 执行器本身不读取/输出凭据、Token、Cookie；使用 DSH 官方已登录账号域；
- bridge 仍为 alpha（loopback HTTP + header sessionKey），不应暴露至网络或视为最终零信任边界；
- 没有可靠的自动 worker 启停脚本；应按部署 runbook 人工启停并清理 controlFile；
- 临时会话 ID 当前使用 `session-lab-host-<uuid>` 命名空间作为所有权标记；生产部署接入前请评估并适配该所有权约定。

## 验证状态

- 单元/模拟测试与隔离 lab 真实往返已验证；
- 在 DSH 0.3.0-rc.2 与 rc.3 上完成最小无害 host-bound 派发验证（模型/权限/工具面/attestation/dispose）；成功仅证明最小链路，不代表大规模生产安全认证；
- 详见仓库根目录的 [docs/host-executor.md](../docs/host-executor.md) 与 [CHANGELOG.md](../CHANGELOG.md)。

License: MIT。
