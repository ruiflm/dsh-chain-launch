# 相关开源项目与设计借鉴

本项目的设计参考了以下 DSH 开源社区项目的公开说明/实现思路；未复制其代码，均按各自许可证使用原始项目：

| 项目 | 借鉴点 |
|---|---|
| [dsh-workspace-dispatch](https://github.com/a1286743184/dsh-workspace-dispatch) | 把任务派到另一个目录的真实独立会话、回报自动唤醒父会话、`detail_path` 长文落盘、静默停止看门狗、在飞配额、会话收尾 |
| [agent-relay-dsh](https://github.com/seventeenlyc/agent-relay) | 多会话静默接力、阶段状态机持久化、CAS 单写者租约与恢复标记 |
| [dsh-swarm-orchestrator](https://github.com/linkbag/dsh-swarm-orchestrator) | 同工作区已有活跃 run 时告警/可配置阻断、角色化任务 DAG |
| [@linxin666/dsh-client-ui-task-board](https://github.com/zhu1090093659/dsh-web) | Host 权威任务台账、真实 session 执行与 cron 调度 |
| [@nanmicoder/dsh-agent-teams](https://github.com/NanmiCoder/dsh-agent-teams) / [@contexera/dsh-agent-team](https://github.com/Contexera/dsh-agent-team) | Agent Teams 任务板/邮箱/独立会话团队协作思路 |
| [dsh-workflow-canvas](https://github.com/Wasabi2575/dsh-workflow-canvas) | 可视化多智能体工作流、重试与门禁概念 |

DSH 官方 `@deepseek-ai/dsh-agent-team`、`@deepseek-ai/dsh-workflow`、`@deepseek-ai/dsh-schedule` 等接口也是本项目集成所依赖/对照的基础能力。
