# Workspace 状态机

## 目标

把“工作区是否完成”从 Git 状态中解耦。Git 状态用于判断删除是否安全，状态机用于表达用户意图。

## 状态

| 状态 | 含义 | MVP 命令 |
|---|---|---|
| `created` | 工作区已创建，尚未开始工作 | `sw create` 创建后的初始状态 |
| `active` | 正在开发或实验，或用户尚未明确结束 | `sw start` |
| `done` | 用户明确表示工作完成 | `sw done` |
| `canceled` | 用户明确表示不再继续 | `sw cancel` |

## 转换

```text
created → active
created → canceled
active → done
active → canceled
```

`done` 与 `canceled` 都是 MVP 终态。清理策略不在当前范围，因此不定义 `cleaning` 或 `cleaned`。

## 原则

- 状态转换必须由显式命令或用户动作触发。
- 用户暂时离开时，workspace 保持 `active`。状态记录最后一次明确意图，不描述用户当前是否在线。
- `done` 不要求已提交、已合并或工作树干净。
- `canceled` 只表示用户主动停止，不代表失败、分支未合并或可以自动删除。
- 不得仅根据分支已合并、目录年龄或 Git 干净状态推断工作完成或取消。
- status 可以报告 dirty、ahead/behind 等 Git 事实，但不能据此修改生命周期状态。
- 清理策略、保留期与自动删除规则暂不讨论。

## 持久化

每个 workspace 的状态保存在任务目录的 `.simple-workspace/state.json`。状态文件记录任务名、当前状态、创建/更新时间、转换历史和实际仓库布局。

状态转换通过同目录临时文件加原子 rename 更新。manifest 变化不会自动改写已有 workspace 的状态。

完整 schema 和 CLI 契约见 [workspace-manifest.md](workspace-manifest.md) 与 [cli.md](cli.md)。
