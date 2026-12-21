# Workspace 状态机

## 目标

把“工作区是否完成”从 Git 状态中解耦。Git 状态用于判断删除是否安全，状态机用于表达用户意图。

## 状态

| 状态 | 含义 |
|---|---|
| `created` | 工作区已创建，尚未开始工作 |
| `active` | 正在开发或实验 |
| `paused` | 用户主动暂停，暂时保留 |
| `done` | 用户明确表示工作完成 |
| `abandoned` | 用户明确表示放弃 |
| `cleaning` | 正在执行清理流程 |
| `cleaned` | 清理完成 |

## 转换

```text
created → active
created → abandoned
active → paused
paused → active
active → done
paused → done
active → abandoned
paused → abandoned
done → cleaning
abandoned → cleaning
cleaning → cleaned
```

## 原则

- 状态转换必须由显式命令或用户动作触发。
- `done` 不要求已提交、已合并或工作树干净。
- `paused` 表示主动保留，不应被自动清理。
- `abandoned` 表示用户明确放弃，不等于 Git 分支未合并。
- 清理策略、保留期与自动删除规则暂不讨论。
