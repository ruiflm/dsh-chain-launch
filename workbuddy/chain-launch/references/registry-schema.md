# Registry / Roles 字段说明

## registry.json

```json
{
  "projects": [{"code": "P01", "name": "example-project", "path": "/abs/path/to/example"}],
  "sessions": [{"code": "P01-S01", "project_code": "P01", "id": "session-<unique-id>", "title": "示例会话", "link_only": false}],
  "active_codes": ["P01-S01"]
}
```

- `projects[].path`：目标项目真实目录（worker 的 `cwd`）；
- `sessions[].id`：实际会话/任务系统 ID；`link_only: true` 仅链接，不参与派发；
- 代号 `Pxx` / `Pxx-Sxx` 由你自定义，需唯一稳定。

## roles.json

```json
{
  "P01-S01": {"project": "P01", "status": "executable", "main_task": "示例任务维护",
    "keywords": ["关键词1", "keyword2"], "boundary": "只读边界说明"}
}
```

路由打分：`keywords` 命中每条 +2，`main_task`（角色包含于任务文本）+3，项目名/路径命中 +1。`status: archived` 或 `link_only` 不作为目标；`--from` 自身不选；最高分并列需 `--to` 或 `--force`。

## 真实值保护

模板 `templates/registry.example.json`/`roles.example.json` 仅含占位符。真实部署请使用独立私有目录；不要提交到公开仓库或技能包。
