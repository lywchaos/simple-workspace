# Workspace manifest 与布局

## Manifest

主仓库根目录的 `simple-workspace.json` 定义 workspace 需要哪些独立仓库。主仓库本身隐式作为 primary repo，不写入 `repos` 数组。

```json
{
  "version": 1,
  "workspaceRoot": "../simple-workspaces",
  "repos": [
    {
      "name": "api",
      "url": "git@github.com:example/api.git",
      "ref": "main"
    }
  ]
}
```

| 字段 | 必填 | 默认值 | 约束 |
|---|---|---|---|
| `version` | 是 | 无 | 当前只接受 `1` |
| `workspaceRoot` | 否 | `../simple-workspaces` | 相对主仓库根目录；realpath 规范化后必须与主仓库互不包含 |
| `repos` | 是 | 无 | 数组，可为空 |
| `repos[].name` | 是 | 无 | 1–63 位小写字母、数字、下划线、连字符，必须以字母或数字开头；不能是 `main` |
| `repos[].url` | 是 | 无 | 非空 Git URL 或本地路径；SSH 支持 `user@host:path` 和 `host:path` |
| `repos[].ref` | 否 | remote 默认分支 | Git 分支名 |

未知字段、重复仓库名、非法名称和包含 NUL 的路径/URL 会被拒绝。`sw add` 不会静默覆盖同名仓库。

任务名使用同一套名称规则。点号、隐藏名、`..` 和 `.lock` 后缀不允许，避免生成非法 Git ref 或路径。

## Workspace 布局

```text
<workspaceRoot>/
  <task>/
    main/
    repos/
      <repo-name>/
    .simple-workspace/
      state.json
```

- `main/` 是主仓库的任务 worktree。
- `repos/<repo-name>/` 是子仓库的独立 clone。
- 子仓库与 `main/` 是兄弟目录，不嵌套在主 worktree 内。
- 任务分支统一为 `ws/<task>/<repo>`，primary repo 使用 `ws/<task>/main`。
- `sw create` 不创建 `repos/`；用户执行 `sw clone <task> <repo>` 后才按需加入仓库。
- clone 显式使用 `--no-checkout --origin origin`，不受 `clone.defaultRemoteName` 配置影响。
- 子仓库起始分支按 `sw clone --ref` > manifest `ref` > remote 默认分支的优先级选择，state 记录实际 ref。

### Adopt 模式

`sw adopt [path] [--name <task>]` 登记已有 linked worktree。workspace 目录内不创建 `main/`，布局为：

```text
<workspaceRoot>/<task>/
  repos/<repo-name>/
  .simple-workspace/state.json
```

state 的 primary repo 使用绝对路径记录已有 worktree，并保存实际分支和 base。branch 非空时 ref 必须等于 branch；detached HEAD 时 branch 为 null，ref 必须是完整 commit OID。adopt 不创建、不删除 primary，也不修改 Git 历史。

## 状态文件

`.simple-workspace/state.json` 记录 workspace 的实际状态和布局：

```json
{
  "version": 1,
  "mode": "create",
  "task": "auth",
  "status": "created",
  "createdAt": "2026-12-21T08:00:00.000Z",
  "updatedAt": "2026-12-21T08:00:00.000Z",
  "history": [
    { "from": null, "to": "created", "at": "2026-12-21T08:00:00.000Z" }
  ],
  "repos": [
    {
      "name": "main",
      "role": "primary",
      "path": "main",
      "url": "/absolute/path/to/main-repo",
      "branch": "ws/auth/main",
      "ref": "HEAD"
    }
  ]
}
```

create 模式的 primary `path` 为相对路径 `main`；adopt 模式的 primary `path` 为已有 worktree 的绝对路径。dependency 的 `path` 相对 workspace 目录。状态文件通过原子 rename 更新，不进入主仓库或子仓库的 Git 历史。

state 还必须满足：目录名等于 `task`；mode 为 `create` 或 `adopt`；恰有一个名为 `main` 的 primary；仓库名唯一；dependency 路径为 `repos/<name>` 且分支为 `ws/<task>/<name>`；create 模式 primary 路径为 `main` 且分支为 `ws/<task>/main`；adopt 模式 primary 路径为绝对路径；history 首项为 `null → created` 且末项等于当前状态。
