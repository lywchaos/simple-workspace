---
title: "实现 simple-workspace MVP"
status: "approved"
created: "2026-12-21"
base: "804741b8bf38ae82ab67363515ae64e8d28c3744"
---
# 设计：实现 simple-workspace MVP

设计目标：满足 `proposal.md` 的以下目标。编号与内容必须与 proposal 一致。

- 目标 1：用户可以在主仓库用 `sw init` 和 `sw add` 声明 workspace 需要哪些独立仓库。
- 目标 2：用户可以用 `sw create <task> [--base <ref>]` 创建主仓库 worktree，或用 `sw adopt [path] [--name <task>]` 登记已有 linked worktree，再用 `sw clone <task> <repo> [--ref <branch>]` 按需加入子仓库和任务分支。
- 目标 3：用户可以用显式命令管理 `created/active/done/canceled` 生命周期，Git 状态不触发状态变化。
- 目标 4：用户和 agent 可以用稳定 JSON 查询 workspace 及各仓库的分支、提交、dirty 和 ahead/behind。
- 目标 5：内置 agent skill 和自动化测试覆盖创建、查询、状态转换与失败恢复。

## 现场事实

- `README.md` 已记录 MVP 快速开始、lazy clone 和四状态生命周期。
- `AGENTS.md:9` 明确主仓库是 workspace definition repo，不是 submodule superproject。
- `AGENTS.md:24` 明确当前 MVP 实现 manifest、workspace 布局、四状态状态机和最小 CLI。
- `docs/workspace-state-machine.md:7` 已定义 `created/active/done/canceled` 四个状态。
- `.agents/skills/simple-workspace/SKILL.md` 已定义 agent 工作流。
- 基线提交 `804741b8bf38ae82ab67363515ae64e8d28c3744` 只有五个文件；暂停前已新增 `package.json` 和部分 `src/`，当前独立创建模式已实现并通过 16 项测试。
- 用户确认 simple-workspace 应适配任意已有 linked worktree，DSH 只是其中一个来源。

## 结构

```mermaid
flowchart LR
    cli["src/cli.ts"] --> manifest["src/manifest.ts"]
    cli --> workspace["src/workspace.ts"]
    workspace --> git["src/git.ts"]
    workspace --> machine["src/state-machine.ts"]
    manifest --> types["src/types.ts"]
    workspace --> types
    machine --> types
    git --> errors["src/errors.ts"]
    manifest --> errors
    workspace --> errors
```

CLI 只负责参数解析、输出和退出码。manifest 模块是 manifest 的唯一读写与校验边界。workspace 模块拥有布局、create/adopt/clone 事务、状态文件读写和查询编排。state-machine 模块是状态转换的唯一所有者。git 模块是唯一执行 Git 命令的边界。

| 模块或边界 | 职责 | 依赖 | 错误、幂等与并发语义 |
|---|---|---|---|
| `src/types.ts` | 定义 Manifest、WorkspaceState、RepoStatus 等数据形状 | 无 | 纯类型，不执行 I/O |
| `src/errors.ts` | 稳定错误码与退出码 | 无 | 所有预期失败转为 `SwError` |
| `src/git.ts` | Git 命令、仓库状态采集、worktree/clone 操作 | `errors.ts` | 不推断业务状态；失败带 stderr；权限错误映射 `io_error` |
| `src/manifest.ts` | manifest 校验、默认值、原子读写 | `types.ts`、`errors.ts` | 严格拒绝未知字段和重复仓库名；workspaceRoot 返回 realpath |
| `src/state-machine.ts` | 状态集合与转换表 | `types.ts`、`errors.ts` | 纯函数；非法转换不修改输入 |
| `src/workspace.ts` | 布局解析、create/adopt/clone 事务、state 读写、status、转换 | 上述模块 | 最终目录原子发布；回滚失败即停；状态转换不读取 Git |
| `src/cli.ts` | 子命令、帮助、文本/JSON 输出 | `manifest.ts`、`workspace.ts` | 非交互；usage 错误退出 2，运行错误退出 1 |

## 数据结构

### Manifest

主仓库根目录的 `simple-workspace.json` 是唯一 manifest 文件。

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

- `version` 必填，当前只接受 `1`。
- `workspaceRoot` 可选，默认 `../simple-workspaces`；相对路径相对主仓库根目录，绝对路径也可用。
- `workspaceRoot` 通过 realpath 规范化后返回，且必须与主仓库根目录互不包含，避免 status 把主仓库扫描为 workspace。
- `repos` 必填数组，可为空。
- 仓库的 `name` 必填，使用 1–63 位小写字母、数字、下划线、连字符，必须以字母或数字开头，且不能是 `main`。任务名使用同一套规则。
- `url` 必填非空字符串，可以是 HTTPS、SSH（含 `user@host:path` 与 `host:path`）或本地路径。
- `ref` 可选，无默认值；如果 manifest 未配置，则使用仓库的 remote 默认分支。配置后必须是 Git 分支名。
- 未知字段、重复名称、非法路径名和包含 NUL 的路径/URL 一律拒绝。

### Workspace 布局

create 模式：

```text
<workspaceRoot>/<task>/
  main/
  repos/<repo-name>/
  .simple-workspace/state.json
```

adopt 模式：

```text
<workspaceRoot>/<task>/
  repos/<repo-name>/
  .simple-workspace/state.json
```

adopt 模式不在 workspace 目录内创建 `main/`。state 记录已有 linked worktree 的绝对路径。子仓库和 state 始终位于 primary worktree 之外，避免外部工具删除 primary 时误删上下文。

### WorkspaceState

`.simple-workspace/state.json` 是 workspace 生命周期和实际布局的唯一事实来源。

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

adopt 模式的 primary 示例：

```json
{
  "name": "main",
  "role": "primary",
  "path": "/absolute/path/to/main/.agents/worktrees/auth",
  "url": "/absolute/path/to/main",
  "branch": "feature/auth",
  "ref": "feature/auth"
}
```

约束：

- `mode` 只能是 `create` 或 `adopt`。
- create 模式 primary 的 `path` 必须是 `main`，`branch` 必须是 `ws/<task>/main`。
- adopt 模式 primary 的 `path` 必须是绝对路径，`branch` 可以是实际分支名或 `null`；`branch` 非空时 `ref` 必须等于 branch，`branch` 为 `null` 时 `ref` 必须是完整 commit OID（40 或 64 位 hex）。
- dependency 的 `path` 必须是 `repos/<name>`，`branch` 必须是 `ws/<task>/<name>`。
- `state.task` 必须等于 workspace 目录名。
- 必须恰有一个 `role: primary` 的仓库，名称必须是 `main`；仓库名称必须唯一。
- `history` 首项必须为 `null → created`，末项必须等于当前 `status`，且每项都必须是合法转换。
- `.simple-workspace` 目录和 `state.json` 不得是 symlink；realpath 后必须仍位于 workspace 内。
- 状态文件通过同目录临时文件加 rename 原子替换。
- manifest 变化不会改写已有 workspace 的 state；status 以 state 记录的实际仓库为准。

### Status 输出

JSON 模式统一返回：

```json
{
  "ok": true,
  "data": {
    "workspaces": [
      {
        "task": "auth",
        "path": "/absolute/path/to/auth",
        "status": "active",
        "updatedAt": "2026-12-21T08:05:00.000Z",
        "repos": [
          {
            "name": "main",
            "role": "primary",
            "path": "/absolute/path/to/auth/main",
            "branch": "ws/auth/main",
            "expectedBranch": "ws/auth/main",
            "commit": "1a2b3c4",
            "dirty": false,
            "ahead": null,
            "behind": null,
            "exists": true
          }
        ]
      }
    ]
  }
}
```

`branch` 报告仓库当前实际分支，detached HEAD 时为 `null`；`expectedBranch` 来自 state，adopt 模式允许为 `null`。`dirty` 通过 `git status --porcelain --untracked-files=all` 计算，包含 tracked 修改和 untracked 文件，排除 ignored。`ahead`/`behind` 在没有 upstream 时为 `null`。

只有 `ENOENT`（包括 dangling symlink）映射为 `exists: false`，其余 Git 字段为 `null`；权限错误必须返回 `io_error`。

无参数 `sw status` 只发现 workspace 根目录下的最终任务目录，忽略 `.<task>.tmp-*` 和普通文件。symlink workspace 必须显式报 `invalid_state`，不能静默跳过。目录名必须与 `state.task` 一致；损坏 state 必须返回 `invalid_state`。

## 功能设计

### CLI 契约

| 命令 | 行为 |
|---|---|
| `sw init` | 在主仓库创建默认 manifest；已存在合法 manifest 时幂等返回 |
| `sw add <name> <url> [--ref <branch>]` | 添加仓库定义；重复名称或非法名称拒绝 |
| `sw create <task> [--base <ref>]` | 创建主仓库 worktree 和状态文件；已有合法 create workspace 时幂等返回 |
| `sw adopt [path] [--name <task>]` | 登记已有 linked worktree；同一 primary 已登记时幂等返回 |
| `sw clone <task> <repo> [--ref <branch>]` | 按需 clone manifest 中的仓库、创建任务分支并加入 workspace；仓库已加入时幂等返回 |
| `sw status [task]` | 查询一个或全部 workspace |
| `sw start <task>` | `created → active` |
| `sw done <task>` | `active → done` |
| `sw cancel <task>` | `created|active → canceled` |

全局选项 `--json` 可放在命令前或命令后。`--help` 和 `--version` 不访问仓库。退出码 `0` 表示成功，`1` 表示运行失败，`2` 表示参数错误。

JSON 错误格式为 `{"ok":false,"error":{"code":"...","message":"..."}}`。错误码包括 `usage_error`、`not_in_git_repo`、`manifest_not_found`、`invalid_manifest`、`invalid_task`、`invalid_ref`、`repo_exists`、`repo_not_found`、`workspace_exists`、`workspace_not_found`、`invalid_state`、`invalid_transition`、`branch_exists`、`git_error`、`io_error`、`rollback_failed`。

所有命令在拼接路径前调用同一套名称校验。任务名和仓库名必须是单个路径段，并使用 manifest 章节中的保守正则；最终分支名再通过 `git check-ref-format --branch` 校验。

### 创建事务

1. 校验主仓库、manifest 和任务名。`--base` 相对调用目录所在的 worktree 解析，默认使用该 worktree 的当前 HEAD，指定时必须能解析为 commit。
2. 若最终 workspace 已存在且 state 合法，验证 primary worktree 注册；需要时执行 `git worktree repair` 并确认无 `prunable`，然后返回已有 workspace，`created: false`。无法修复返回 `invalid_state` 和恢复路径。
3. 若最终目录不存在但主仓库任务分支已存在，返回 `branch_exists` 和人工恢复路径，不自动删除。
4. 在 workspace 根目录创建 `.<task>.tmp-<random>` 临时目录。
5. 创建主仓库 worktree 和任务分支。
6. 写入只包含 primary repo 的 state 文件。
7. 将临时目录 rename 为最终任务目录。
8. 执行 `git worktree repair <final>/main`，修复 linked worktree 的注册路径；失败则进入回滚。
9. 任一步失败时进入 stop-on-first-failure 回滚：先将已发布的最终目录 rename 回临时目录并更新 recoveryPath；再注销本次主仓库 worktree；只有注销成功后才用 `git update-ref -d refs/heads/<branch> <baseCommit>` 做 CAS 删除；最后删除临时目录。前一步失败就停止后续删除，保留目录、分支和注册信息，并返回 `rollback_failed` 与恢复路径。

重复 create 对已有合法 create workspace 幂等返回。adopt workspace 使用 `sw adopt` 重试，不混用 mode。

### Adopt 事务

1. 解析目标路径，默认当前目录；路径可以指向 worktree 内任意目录，系统解析到包含它的已注册且非 `prunable` linked worktree。主工作树仍拒绝。
2. 从 linked worktree 解析主仓库根目录、实际分支和 HEAD。detached HEAD 时 `branch` 为 `null`，`ref` 记录 commit。
3. 任务名默认使用 worktree 目录名，也可用 `--name` 指定。
4. workspaceRoot、finalDirectory 与 adopted primary 通过 realpath 规范化后必须互不包含，避免 state 和子仓库被 primary 包含、随 primary 删除，或被 status 误扫描为 workspace。
5. 若 workspace 已存在且 state 合法、mode 为 `adopt` 且 primary 路径相同，验证注册后返回已有 workspace，`adopted: false`。
6. 在 workspace 根目录创建临时目录，写入 adopt state，然后 rename 为最终任务目录。
7. adopt 不创建分支、不创建 worktree、不修改 primary；失败只清理本次临时目录。

adopt 后 primary 归创建它的工具所有。simple-workspace 永远不删除 adopted primary。

### 按需 clone 事务

1. 校验 workspace、manifest 和仓库名。workspace 为 `done` 或 `canceled` 时返回 `invalid_transition`；primary 不存在时返回 `invalid_state`。
2. 若仓库已在 state 中且路径存在，直接返回已有 workspace，`cloned: false`，即使 manifest 已移除该仓库；若 state 与路径不一致，返回 `invalid_state`。只有新仓库才查找 manifest definition。
3. 在 `repos/` 下创建 `.<repo>.tmp-<random>`，使用 `git clone --no-checkout --origin origin` clone 仓库。
4. 按 `--ref` > manifest `ref` > remote 默认分支的优先级选择起始分支。remote 默认分支从 `origin/HEAD` 解析。
5. 从 `origin/<selected-ref>` 创建 `ws/<task>/<repo>` 分支，并把实际选择的 ref 写入 state。
6. 将临时 clone rename 为 `repos/<repo>`。
7. 原子更新 state，追加 dependency repo。
8. clone、rename 或 state 更新失败时，将已发布的 clone rename 回临时目录、更新 recoveryPath 并删除；state 保持不变。删除失败即停止并返回 `rollback_failed` 和恢复路径。

`sw clone` 只读取 manifest，不修改 manifest。manifest 新增仓库不会自动影响已有 workspace。

### 幂等与崩溃残留

- 已成功创建的 workspace、已成功 adopt 的 primary 和已成功 clone 的仓库可以安全重试。
- create 幂等重试会验证并修复 primary worktree 注册，不把失联注册报告为成功。
- 普通失败由事务回滚收敛。
- 硬崩溃可能留下临时目录、worktree 注册或分支。create/adopt/clone 不自动猜测删除这些资源，返回明确错误和人工恢复路径。
- MVP 不提供独立的 recover 命令。

### 状态转换

| 当前状态 | 允许目标 |
|---|---|
| `created` | `active`、`canceled` |
| `active` | `done`、`canceled` |
| `done` | 无 |
| `canceled` | 无 |

转换命令只更新 state，不读取 Git status，不检查 dirty、提交、合并、目录年龄或进程占用。转换使用结构校验，仍校验 state 存储安全、schema、history 和 path 语法，但跳过 repo path 的 realpath/可访问性检查。即使 primary 或 dependency 损坏，`done/cancel` 仍可执行。

JSON 返回 `{ "workspace": { "task", "path", "status", "updatedAt" } }`，不包含 repos，避免状态转换被 Git 读取失败阻塞。

## 业务流程设计

```mermaid
stateDiagram-v2
    [*] --> created: sw create / sw adopt
    created --> active: sw start
    created --> canceled: sw cancel
    active --> done: sw done
    active --> canceled: sw cancel
```

create 和 adopt 都只建立上下文，不预先 clone 子仓库。子仓库在用户显式执行 `sw clone` 后才加入。状态转换是单次原子文件替换。

## 界面交互设计

- 默认文本输出面向终端，包含任务名、状态、仓库分支和简短错误。
- JSON 输出面向 agent，字段稳定，空列表返回 `workspaces: []`。
- 所有命令非交互，不读取 stdin，不弹确认提示。
- 帮助信息列出命令、参数、JSON 选项和退出码。

## 上下游协同

- Git 命令通过 `spawnSync`/`spawn` 执行，参数以数组传递，避免 shell 注入。
- Git 强制 `GIT_TERMINAL_PROMPT=0`；默认 SSH 使用 BatchMode，`GIT_SSH` 按 variant 选择 batch 参数，已有 `GIT_SSH_COMMAND` 原样保留并由用户负责非交互。凭据、key 和 agent 需预先配置。
- clone 使用用户提供的 URL 和显式 `--no-checkout --origin origin`；本地相对路径相对主仓库根目录解析。
- adopt 只读取 Git worktree 注册和当前 HEAD，不修改 primary。
- MVP 不访问远端 API，不 fetch 主仓库，不推断 PR/MR。
- status 的 ahead/behind 来自本地 upstream，不主动联网。

## 异常处理

- `invalid_manifest`：JSON 语法、schema、版本、名称或路径非法。
- `invalid_ref`：`--base` 无法解析为 commit，或 `--ref` 不是可用分支。
- `workspace_exists`/`branch_exists`：目标资源已存在但无法安全复用，保留现有资源并给出恢复路径。
- `invalid_state`：state、symlink、worktree 注册或 primary 路径损坏。
- `invalid_transition`：状态机拒绝，state 文件保持不变。
- `git_error`：Git 非零退出，消息包含命令和 stderr。
- `io_error`：文件系统或 Git 权限错误。
- `rollback_failed`：回滚失败即停，保留现场并返回恢复路径。

## 改动前后差异

- 新增 manifest、workspace 布局、CLI、状态文件、测试和内置 skill。
- 新增通用 adopt 模式，不再拥有 adopted primary 的生命周期。
- 修改 README 和状态机文档，补充可执行契约。
- 不改变主仓库与子仓库的独立性，不引入 submodule。
- 不增加清理、归档、保留期或自动删除行为。

## 跨切面影响与兼容性

- 现有文档没有公开数据格式，无需迁移。
- 新 CLI 使用 Node.js 22.18+ 和 Git 2.29+，不引入运行时依赖。
- 只读写主仓库 manifest、workspace 根目录和子仓库；不修改 adopted primary。
- 正常用户路径不提供破坏性命令；回滚仅限本次失败创建或 clone 所拥有的临时资源，且必须 stop-on-first-failure。
- DSH archive cleanup 与 simple-workspace 只在 primary 生命周期上相交；simple-workspace 不自动推断取消，也不删除 adopted primary。

## 假设

- 用户接受 JSON manifest 和 `sw` 命令名。
- 用户接受子仓库与主 worktree 兄弟放置，或 adopt 模式下子仓库位于 workspaceRoot。
- create 模式默认从当前 HEAD 创建，`--base` 可指定其他 commit-ish；未提交内容不会自动带入。
- adopt 模式要求目标是已注册的 linked worktree，不 adopt 主工作树。
- 子仓库起始分支按 CLI `--ref`、manifest `ref`、remote 默认分支的顺序解析。

## 备选与否决

| 方案 | 为什么不选 |
|---|---|
| YAML manifest | 需要额外解析依赖，JSON 已足够表达 MVP |
| 子仓库嵌套主 worktree | `git worktree remove` 可能误删独立仓库 |
| 全局注册表 | 增加机器级状态和迁移成本，任务目录 sidecar 更自包含 |
| 自动清理 | 用户明确搁置清理策略 |
| 创建时 clone 全部仓库 | 用户不确定实际需要哪些仓库，lazy clone 避免无用工作 |
| DSH 专用 adopt | 实质是适配已有 worktree，不应绑定单一工具 |
| 什么都不做 | 无法满足 CLI 与 agent-friendly 目标 |

## 风险

- 本地路径 URL 的可移植性有限，但便于离线测试和私人仓库。
- adopted primary 可能被外部工具删除；status 必须显式报告，且状态转换不能依赖 Git。
- 创建过程中的回滚依赖 Git 命令成功；异常退出可能留下临时目录和任务分支，错误信息必须指出路径。
- DSH `retainOnArchive` 是外部策略；关闭时 primary 可能在会话归档后被删除，但 simple-workspace 不会自动改状态。

## 这次不覆盖

- 清理状态与清理命令。
- 归档、保留期、批量清理、进程占用检测。
- 远端 PR/MR、CI、依赖版本锁定。
- 多用户并发写保护。
- 独立的崩溃恢复命令。
- DSH 插件或 bundle 集成。

## 验收映射

| proposal 目标 | 由哪块结构满足 |
|---|---|
| 目标 1 | `manifest.ts`、`sw init`、`sw add`、manifest 单元测试 |
| 目标 2 | `workspace.ts` create/adopt/clone 事务、`git.ts`、真实 Git E2E |
| 目标 3 | `state-machine.ts`、显式转换命令、非法转换测试 |
| 目标 4 | `status` JSON envelope、`git.ts` 状态采集、JSON 输出测试 |
| 目标 5 | 内置 skill、`npm test`、真实 CLI E2E |
