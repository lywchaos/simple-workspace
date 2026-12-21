# 全局 Workspace Registry

## 用途

registry 用于跨仓库发现 simple-workspace workspace。它只是索引，不保存生命周期状态、分支或仓库列表；这些信息仍以每个 workspace 的 `.simple-workspace/state.json` 为唯一来源。

## 位置

默认：

```text
~/.simple-workspace/registry.json
```

设置 `SIMPLE_WORKSPACE_HOME` 后使用：

```text
$SIMPLE_WORKSPACE_HOME/registry.json
```

## Schema

```json
{
  "version": 1,
  "workspaces": [
    {
      "id": "<sha256(mainRepoRoot + NUL + task)>",
      "task": "auth",
      "path": "/absolute/path/to/workspace",
      "mainRepoRoot": "/absolute/path/to/main-repo"
    }
  ]
}
```

- `id` 是完整 SHA-256 hex。
- `task` 使用现有任务名称规则。
- `path` 是 workspace 目录绝对路径。
- `mainRepoRoot` 是主仓库根目录绝对路径。
- `id` 和 `path` 不得重复。
- 未知字段和非法版本会被拒绝。

## 写入

create/adopt 成功后自动 upsert。写入使用同目录临时文件加 rename。新建 workspace 的 registry 写入失败时进入现有回滚流程；已有 workspace 的幂等重试只返回错误并保留现场，不删除已有 workspace 或 primary 视图。

重复 create/adopt 不会产生重复条目。现有 issue 0001 workspace 需要重新执行 create/adopt 才能补齐 registry。

## 读取

```bash
sw list
sw list --json
```

`sw list` 不要求当前目录是 Git 仓库。它读取 registry 后加载每个 sidecar，合并 mode、status、primaryPath 和 updatedAt。

sidecar 丢失或损坏时返回：

```json
{
  "id": "<sha256>",
  "task": "auth",
  "path": "/absolute/path/to/workspace",
  "mainRepoRoot": "/absolute/path/to/main-repo",
  "mode": null,
  "status": null,
  "primaryPath": null,
  "updatedAt": null,
  "stale": true,
  "error": { "code": "invalid_state", "message": "..." }
}
```

registry task 与 sidecar task 不一致也按 stale 处理。stale 条目不会阻塞其他 workspace，也不会被自动删除。

## 非目标

- 自动清理或 prune。
- 跨进程写锁。
- 复制 sidecar 状态。
- DSH 插件或事件集成。
