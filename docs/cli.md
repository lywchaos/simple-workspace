# CLI 契约

## 运行

```bash
node src/cli.ts --help
node src/cli.ts init
node src/cli.ts add api git@github.com:example/api.git --ref main
node src/cli.ts create auth
node src/cli.ts create auth --base main
node src/cli.ts adopt --name auth
node src/cli.ts clone auth api
node src/cli.ts start auth
node src/cli.ts status auth --json
node src/cli.ts list --json
node src/cli.ts done auth
node src/cli.ts cancel auth
```

MVP 要求 Node.js 22.18+ 和 Git 2.29+，没有运行时依赖。

## 命令

| 命令 | 参数 | 行为 |
|---|---|---|
| `sw init` | 无 | 创建默认 `simple-workspace.json`；已存在合法文件时幂等返回 |
| `sw add` | `<name> <url> [--ref <branch>]` | 添加独立仓库定义 |
| `sw create` | `<task> [--base <ref>]` | 默认从当前 HEAD 创建主仓库 worktree 和状态文件，也可指定 base；不预先 clone 子仓库；已有合法 create workspace 时幂等返回 |
| `sw adopt` | `[path] [--name <task>]` | 登记已有 linked worktree；path 可指向 worktree 内任意目录并解析到根目录；不创建、不删除 primary；同一 primary 已登记时幂等返回 |
| `sw clone` | `<task> <repo> [--ref <branch>]` | 按需 clone manifest 中的仓库、创建任务分支并加入 workspace；仓库已加入时幂等返回，即使 manifest 已移除；`done`/`canceled` 后拒绝 |
| `sw status` | `[task]` | 查询当前 manifest 下的一个或全部 workspace |
| `sw list` | 无 | 读取全局 registry，跨仓库列出 workspace；不要求当前目录是 Git 仓库 |
| `sw start` | `<task>` | `created → active` |
| `sw done` | `<task>` | `active → done` |
| `sw cancel` | `<task>` | `created|active → canceled` |

`--json` 可放在命令前或命令后。所有命令非交互执行。Git 强制 `GIT_TERMINAL_PROMPT=0`，默认 SSH 使用 BatchMode；已有 `GIT_SSH_COMMAND` 会原样保留，自定义命令需自行保证非交互。需要预先配置凭据、SSH key 或 agent。

任务名和仓库名在所有命令中都必须是单个路径段，使用 1–63 位小写字母、数字、下划线、连字符且以字母或数字开头的规则。最终分支名还必须通过 `git check-ref-format --branch`。

`--base` 必须是 Git 能解析为 commit 的 branch、tag 或 commit，相对当前调用目录所在的 worktree 解析。省略时使用该 worktree 的当前 HEAD；未提交和未跟踪文件不会带入新 worktree。

`sw clone --ref` 只接受 Git 分支名。起始分支按 `--ref` > manifest `ref` > remote 默认分支的优先级选择，state 会记录实际使用的 ref。

## 输出

JSON 成功格式：

```json
{
  "ok": true,
  "data": {}
}
```

`sw status --json` 的 `data.workspaces` 是数组。每个元素包含 `task`、`path`、`status`、`updatedAt` 和 `repos`。每个仓库包含 `name`、`role`、`path`、`branch`、`expectedBranch`、`commit`、`dirty`、`ahead`、`behind`、`exists`。

`branch` 是当前实际分支，detached HEAD 时为 `null`；`expectedBranch` 来自 state，adopt 模式允许为 `null`。`dirty` 通过 `--untracked-files=all` 计算，包含 tracked 修改和 untracked 文件，排除 ignored。没有 upstream 时 `ahead`/`behind` 为 `null`。

只有 `ENOENT`（包括 dangling symlink）映射为 `exists: false`，其余 Git 字段为 `null`；`EACCES` 等错误返回 `io_error`。

无参数 status 只发现最终任务目录，忽略 `.<task>.tmp-*` 和普通文件。目录名必须等于 `state.task`；损坏 state 或 symlink workspace 返回 `invalid_state`，不静默跳过。

其他命令的成功 `data`：

| 命令 | data |
|---|---|
| `init` | `{ "manifest": "<absolute-path>", "created": boolean }` |
| `add` | `{ "manifest": "<absolute-path>", "repo": { "name": string, "url": string, "ref"?: string } }` |
| `create` | `{ "workspace": <status 中的 workspace 对象>, "created": boolean }` |
| `adopt` | `{ "workspace": <status 中的 workspace 对象>, "adopted": boolean }` |
| `clone` | `{ "workspace": <status 中的 workspace 对象>, "cloned": boolean }` |
| `start`、`done`、`cancel` | `{ "workspace": { "task", "path", "status", "updatedAt" } }`，不包含 repos |
| `list` | `{ "workspaces": [<registry entry + sidecar summary>] }` |

JSON 错误格式：

```json
{
  "ok": false,
  "error": {
    "code": "invalid_transition",
    "message": "cannot transition workspace auth from done to active"
  }
}
```

## 退出码

| 退出码 | 含义 |
|---|---|
| `0` | 成功 |
| `1` | 运行失败，包括 Git、I/O、manifest 或状态错误 |
| `2` | 参数错误 |

## 错误码

`usage_error`、`not_in_git_repo`、`manifest_not_found`、`invalid_manifest`、`invalid_task`、`invalid_ref`、`repo_exists`、`repo_not_found`、`workspace_exists`、`workspace_not_found`、`invalid_state`、`invalid_transition`、`branch_exists`、`git_error`、`io_error`、`rollback_failed`。

## Primary symlink 视图

create/adopt 后，primary 内会维护 `.simple-workspace/repos` 和 `.simple-workspace/state.json` symlink，指向 workspaceRoot 中的 canonical 数据。`.simple-workspace/.gitignore` 忽略视图内容，不污染 primary Git status。

删除 primary 只会删除 symlink，canonical 子仓库和 state 保留。已有但不是 simple-workspace 管理的 `.simple-workspace/` 目录会被拒绝覆盖。

## 全局 registry

`sw list` 读取 `~/.simple-workspace/registry.json`，可用 `SIMPLE_WORKSPACE_HOME` 覆盖默认目录。registry 只记录发现信息，sidecar 仍是状态唯一来源。sidecar 丢失或损坏时返回 `stale:true` 条目。

完整契约见 [registry.md](registry.md)。

## 安全边界

- 不提供清理、删除分支或删除 workspace 的命令。
- `done` 不检查提交、合并、dirty 或目录年龄。
- 创建失败按 stop-on-first-failure 回滚；worktree 注销失败时不得删除对应目录。
- rename 后执行 `git worktree repair`，失败进入回滚。
- clone 显式使用 `--origin origin`。
- 已成功创建的 workspace、已 adopt 的 primary 和已 clone 的仓库支持幂等重试。
- adopt 不创建、不删除 primary；workspaceRoot 位于 primary 内部时拒绝。
- primary 丢失或 dependency 权限损坏时，`done/cancel` 仍可执行；转换只做 state 结构校验，不访问 repo 路径。
- 硬崩溃残留不自动猜删，返回明确错误和人工恢复路径；MVP 不提供 recover 命令。
- 不调用远端 PR/MR API，不自动 fetch。
