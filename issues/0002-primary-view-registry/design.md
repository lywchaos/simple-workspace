---
title: "增加 primary symlink 视图与全局 workspace registry"
status: "approved"
created: "2026-12-21"
base: "d3ac9d3ce5f7f750e108c29149917d7d442ac905"
---
# 设计：增加 primary symlink 视图与全局 workspace registry

设计目标：满足 `proposal.md` 的以下目标。编号与内容必须与 proposal 一致。

- 目标 1：primary 内提供统一的 `.simple-workspace/repos` 和 `state.json` 视图，agent 可直接访问受管仓库。
- 目标 2：canonical 子仓库和 state 仍保留在 workspaceRoot，primary 被删除时不丢失数据。
- 目标 3：提供全局 registry 和 `sw list`，跨仓库发现所有 workspace。
- 目标 4：registry 只记录发现信息，sidecar 保持状态唯一来源，stale 条目显式可见。

## 现场事实

- issue 0001 已实现 create/adopt/clone/status/start/done/cancel，提交为 `d3ac9d3`。
- adopt 模式 canonical 布局为 `<workspaceRoot>/<task>/repos` 与 `.simple-workspace/state.json`，primary 路径外置。
- 当前 `sw status` 无 task 时只扫描当前 manifest 的 workspaceRoot。
- DSH archive cleanup 使用非强制 `git worktree remove`，ignored 文件会被丢弃，因此 primary 内不能放真实子仓库。

## 结构

```mermaid
flowchart LR
    cli["src/cli.ts"] --> registry["src/registry.ts"]
    cli --> workspace["src/workspace.ts"]
    workspace --> view["src/primary-view.ts"]
    workspace --> registry
    registry --> types["src/types.ts"]
    view --> types
```

| 模块或边界 | 职责 | 依赖 | 错误、幂等与并发语义 |
|---|---|---|---|
| `src/primary-view.ts` | 创建、校验和修复 primary 内 symlink 视图 | `types.ts`、`errors.ts` | 不覆盖用户目录；symlink 目标必须匹配 |
| `src/registry.ts` | 全局 registry 读写、校验、upsert 和列表加载 | `types.ts`、`errors.ts`、`manifest.ts` 的原子写 | 原子写；缺失 registry 返回空；损坏显式报错 |
| `src/workspace.ts` | create/adopt 事务、sidecar、status、转换 | 上述模块 | registry 写入失败进入现有回滚；sidecar 仍是状态源 |
| `src/cli.ts` | 命令解析和输出 | `registry.ts`、`workspace.ts` | `list` 不要求当前目录是 Git 仓库 |

## 数据结构

### Primary View

```text
<primary>/
  .simple-workspace/
    .gitignore
    managed-by-simple-workspace
    repos -> <workspaceRoot>/<task>/repos
    state.json -> <workspaceRoot>/<task>/.simple-workspace/state.json
```

- `.gitignore` 内容固定为 `*`，忽略视图目录全部内容。
- `managed-by-simple-workspace` 是所有权标记，内容为固定版本标记。
- `repos` 是目录 symlink；Windows 使用 junction。
- `state.json` 是文件 symlink。
- 视图目录必须是真实目录，不能是 symlink。
- 已存在但没有所有权标记的 `.simple-workspace/` 拒绝覆盖。
- 已存在 symlink 的目标必须与当前 workspace 一致，否则返回 `invalid_state`。
- create/adopt 时确保 canonical `repos/` 目录存在。
- clone 后新仓库自动出现在 primary 视图中，无需额外复制或链接。

### Registry

默认路径：

```text
~/.simple-workspace/registry.json
```

`SIMPLE_WORKSPACE_HOME` 非空时覆盖 `~/.simple-workspace`。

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

约束：

- `id` 为完整 SHA-256 hex。
- `task` 使用现有名称规则。
- `path` 与 `mainRepoRoot` 必须是绝对路径。
- `id` 和 `path` 都不得重复。
- 未知字段和非法版本拒绝。
- registry 缺失时视为空。
- registry 损坏返回 `invalid_state`，I/O 失败返回 `io_error`。

### List 输出

```json
{
  "ok": true,
  "data": {
    "workspaces": [
      {
        "id": "<sha256>",
        "task": "auth",
        "path": "/absolute/path/to/workspace",
        "mainRepoRoot": "/absolute/path/to/main-repo",
        "mode": "adopt",
        "status": "active",
        "primaryPath": "/absolute/path/to/primary",
        "updatedAt": "2026-12-21T10:00:00.000Z",
        "stale": false
      }
    ]
  }
}
```

sidecar 丢失或损坏时：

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

## 功能设计

### CLI

| 命令 | 行为 |
|---|---|
| `sw list [--json]` | 读取全局 registry，合并 sidecar 状态；不要求当前目录是 Git 仓库 |
| `sw create` | 现有行为不变，成功后维护 primary 视图并登记 registry |
| `sw adopt` | 现有行为不变，成功后维护 primary 视图并登记 registry |
| `sw clone` | 现有行为不变，新仓库通过 primary 视图立即可见 |

### Primary 视图事务

1. 根据 state 解析 primary 路径。
2. 检查 primary 是否存在且是目录。
3. 检查 `.simple-workspace` 是否已存在；存在时验证所有权标记和 symlink 目标。
4. 创建视图目录、`.gitignore` 和标记文件。
5. 创建或校验 `repos` 与 `state.json` symlink。
6. 任一步失败返回 `invalid_state` 或 `io_error`，不覆盖用户内容。

create/adopt 将视图维护放在 workspace 发布之后、registry 登记之前。视图维护失败进入现有回滚。`ensurePrimaryView` 返回本次创建的目录和 entries；adopt 回滚时，新建视图删除整目录，已有视图只删除本次新建的 `repos`/`state.json` symlink，保留 marker、`.gitignore` 和原有正确链接。

### Registry 事务

1. 读取 registry，缺失则创建空结构。
2. 校验条目。
3. 以 `id` upsert；同 id 路径不一致或同路径不同 id 返回 `invalid_state`。
4. 同目录临时文件写入后 rename。
5. 新建 create/adopt 在 registry 登记成功后才返回成功；登记失败进入现有回滚。已有 workspace 的幂等重试也会补齐视图和 registry，但登记失败只返回错误并保留已有 workspace。

### List 流程

1. 读取 registry；缺失返回空列表。
2. 对每条记录加载 `<path>/.simple-workspace/state.json`。
3. 成功则校验 `state.task` 与 registry entry.task 一致，再合并 mode、status、primaryPath、updatedAt；身份不一致按 stale 处理。
4. 失败则返回 `stale:true` 和错误信息，不阻塞其他条目。
5. 按 task、mainRepoRoot、path 排序。

## 业务流程设计

```mermaid
sequenceDiagram
    participant U as 用户/Agent
    participant W as simple-workspace
    participant P as primary worktree
    participant R as registry
    U->>W: create/adopt
    W->>P: 建立 .simple-workspace symlink 视图
    W->>R: upsert workspace 索引
    U->>W: clone task repo
    W->>P: repos symlink 自动显示新仓库
    U->>W: list
    W->>R: 读取全部索引
    W->>W: 加载 sidecar 合并状态
```

## 界面交互设计

- `sw list` 文本每行显示 task、mode、status、primary 路径；stale 条目显示 `stale` 和错误。
- JSON 输出稳定，空列表返回 `workspaces: []`。
- `list` 在非 Git 目录也可运行。

## 上下游协同

- 不调用 DSH API，只利用文件系统和 symlink。
- DSH 删除 primary 时 symlink 视图随之删除，canonical 数据不受影响。
- registry 是用户级本地文件，不进入 Git 仓库。

## 异常处理

- `invalid_state`：视图所有权冲突、symlink 目标不匹配、registry 损坏或条目冲突。
- `io_error`：文件系统权限或写入失败。
- stale：sidecar 缺失或损坏，list 返回条目级错误，不静默跳过。
- registry 登记失败时 create/adopt 回滚，避免发布无法发现的 workspace；adopt 同时清理本次新建的 primary 视图。

## 改动前后差异

- 新增 primary symlink 视图和全局 registry。
- 新增 `sw list`。
- create/adopt 增加视图维护和 registry 登记。
- 不改变 sidecar schema、状态机、canonical 数据位置或现有命令语义。

## 跨切面影响与兼容性

- issue 0001 的现有 workspace 重新执行 create/adopt 后会补齐视图和 registry 条目。
- 不自动回填历史 workspace，因为无法全局发现它们。
- 不改变 DSH 配置或 archive 行为。
- 不增加自动清理或删除。

## 假设

- 用户接受 `~/.simple-workspace/registry.json` 作为默认全局索引。
- 用户接受 primary 内增加 ignored 的 `.simple-workspace/` 视图目录。
- 单用户场景可接受原子写但无跨进程锁。

## 备选与否决

| 方案 | 为什么不选 |
|---|---|
| 物理嵌套仓库 | DSH cleanup 可能删除真实数据 |
| registry 复制完整状态 | 形成双写事实来源 |
| 继续目录扫描 | 无法跨仓库全局发现 |
| 什么都不做 | 不符合 agent-friendly 多仓库体验 |

## 风险

- 已有 workspace 需要重跑 create/adopt 才能进入 registry。
- primary 内 `.simple-workspace` 与用户目录冲突时 adopt/create 会拒绝，需要用户改名或移走。
- Windows 文件 symlink 权限可能受限，目录 repos 使用 junction。

## 这次不覆盖

- registry 自动清理、prune 或修复命令。
- 跨进程写锁。
- DSH 插件或事件集成。
- primary 视图的自动迁移工具。

## 验收映射

| proposal 目标 | 由哪块结构满足 |
|---|---|
| 目标 1 | `primary-view.ts`、create/adopt/clone 集成 |
| 目标 2 | canonical 数据外置 + primary symlink 视图 |
| 目标 3 | `registry.ts`、`sw list` |
| 目标 4 | sidecar 单一事实源、stale 列表语义 |
