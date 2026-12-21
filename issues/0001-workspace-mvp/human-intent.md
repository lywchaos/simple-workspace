---
title: "用 manifest 和显式状态机组织多仓库开发上下文"
created: "2026-12-21"
---
# 人类意图：用 manifest 和显式状态机组织多仓库开发上下文

## 原话

> 主仓库还是需要的，但不用 subagent，而是自定义一个 manifest 文件定义我具体要引入哪些仓库。
>
> 工作时，在主仓库开 worktree，然后通过 manifest 文件来 clone 涉及到的仓库到主仓库的 worktree，clone 下来的仓库直接通过 new branch 的方式来工作。
>
> 工作完成，并不意味着主仓库和子仓库一定有提交或者说一定是干净的状态，因为有些工作本身就是 playground 性质的，可能不涉及提交。所以这里如何判断工作完成是需要进一步讨论的。

> 清理策略先不讨论，但状态机是正确的方向。

> simple workspace 作为一个 cli 工具，同时是 agent 友好的。
>
> 有一些常见的工作流通过内置 .agents/skills 的形式来内置。
>
> 对于多 repo 的管理，通常来讲是有一个主 repo 来作为整个上下文的存储中心。通过主 repo 可以创建 workspace，workspace 里包含其它 repos，并按 simple workspace 的工作流来管理。

> session-184f15c4-580e-4756-bb57-f120f2f4f1ad 读这个会话，new issue 实现 MVP。

> clone 应该 lazy，因为一开始不确定到底要用哪些 repo，只有创建以后按照用户意图才知道要用哪些 Repo。

> 嗯 4 个状态不错，就按 4 个更新 issue 内容。

> paused 是不是怪怪的？用户不回来可能不是一个显式的选择，毕竟用户走之前可能不确定自己会不会回来呢。abandoned 这个用词感觉也不太符合通常用户，你觉得 canceled 会更好吗？

> 感觉不对吧，直接把 create 设计为幂等，或者事务，是不是就好了？recover 感觉是不必要的复杂度。

> 不同步的问题都按你的建议来修复。第 5 项按 A，但也应可选地从指定 base 来创建。

> A. 改为 adopt DSH worktree（推荐）这个是可以的，但问题是我们其实是增加了对“已有 worktree”的适配，问题的实质并不在于 DSH，而在于已有 worktree 的情况。

## 背景

多个 Git 仓库需要协同演进，但仓库之间没有版本依赖。用户希望保留主仓库作为上下文中心，用 manifest 声明候选仓库，创建 workspace 后再按需 clone 实际需要的仓库。

## 目标

- 用 CLI 和内置 agent skill 管理多仓库开发上下文。
- 从主仓库创建 workspace，默认从当前 HEAD 创建主仓库 worktree，也允许通过 `--base` 指定起始提交。
- 通过 `sw adopt` 适配任意已有 linked worktree，不创建、不删除 primary worktree。
- 子仓库 lazy clone，并使用新的任务分支工作。
- 子仓库起始分支按 CLI `--ref`、manifest `ref`、remote 默认分支的顺序选择。
- 用 `created/active/done/canceled` 四状态表达用户意图，不根据 Git 状态推断工作完成。
- `create` 和 `clone` 支持幂等重试，普通失败由事务回滚。

## 约束

- 主仓库是 workspace definition repo，不是 submodule superproject。
- 子仓库是独立仓库，与主 worktree 兄弟放置；用户已确认按此建议修复布局。
- `done` 不要求已提交、已合并或工作树干净。
- `canceled` 表示用户主动停止，不代表失败或可以自动删除。
- 破坏性操作必须获得用户明确授权。
- MVP 不实现独立的 recover 命令。
- adopted primary 归创建它的工具所有；simple-workspace 不因外部删除自动取消，也不删除 primary。

## 非目标

- 自动清理策略、保留期和批量删除。
- submodule 兼容层。
- 跨仓库版本锁定或依赖管理。

## 参考

- 会话 `session-184f15c4-580e-4756-bb57-f120f2f4f1ad`。
- [AGENTS.md](../../AGENTS.md)。
- [workspace-state-machine.md](../../docs/workspace-state-machine.md)。
