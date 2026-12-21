---
title: "实现 simple-workspace MVP"
type: "feature"
status: "closed"
priority: "p1"
created: "2026-12-21"
updated: "2026-12-21"
blocked_by: []
related: []
resolution: "done"
closed: "2026-12-21"
---
# Issue：实现 simple-workspace MVP

## 背景

仓库已建立 MVP 契约，基线提交为 `804741b`，暂停前已有 `package.json` 和部分 `src/`。会话 `session-184f15c4-580e-4756-bb57-f120f2f4f1ad` 已确认多仓库开发上下文的基本形状；manifest、CLI、workspace 生命周期和测试尚未完成。

人类原话与确认范围见 [human-intent.md](human-intent.md)，方案与技术边界见 [proposal.md](proposal.md) 和 [design.md](design.md)。

## 期望

- [x] `sw init` 在主仓库创建 `simple-workspace.json`，`sw add` 可登记独立仓库；workspaceRoot 与主仓库 realpath 后互不包含。
- [x] `sw adopt [path] [--name <task>]` 可登记任意已有 linked worktree，path 可指向 worktree 子目录；不创建、不删除 primary worktree；workspaceRoot 不得位于 primary 内部；重复执行幂等返回。
- [x] `sw create <task>` 从调用目录所在 worktree 的当前 HEAD 创建主仓库 worktree 和 workspace 状态，不预先 clone 子仓库；重复执行返回已有 workspace。
- [x] `sw clone <task> <repo> [--ref <branch>]` 按需从 manifest clone 指定子仓库、建立任务分支并加入 workspace；重复执行返回已有仓库，即使 manifest 已移除该仓库；`done`/`canceled` 后拒绝。
- [x] 创建和 adopt 结果能被 Git 正常识别；普通失败由事务回滚，硬崩溃残留显式报错且不自动猜删。
- [x] `sw start`、`sw done`、`sw cancel` 严格遵循 `created/active/done/canceled` 四状态状态机。
- [x] 对未提交、未合并或 dirty 的 workspace 执行 `sw done` 成功，且不提交、不合并、不删除。
- [x] `sw status [task] --json` 输出稳定 JSON，包含 workspace 状态及各仓库分支、提交、dirty 和 ahead/behind；primary 丢失时明确报告 `exists:false`；忽略 workspaceRoot 中的普通文件。
- [x] 状态转换只更新 state，不依赖 Git status 或 repo 路径可访问性；即使 primary 或 dependency 损坏、权限不可读，`done/cancel` 仍可执行。
- [x] 内置 `.agents/skills/simple-workspace/SKILL.md` 说明 agent 工作流并禁止推断完成或自动清理。
- [x] 单元测试和真实临时 Git 仓库端到端测试覆盖 adopt、lazy clone、幂等重试、主流程、非法转换、部分失败回滚和审查复现的 10 个边界问题。

## 备注

本次采用零运行时依赖的 TypeScript CLI、JSON manifest、任务目录内 `.simple-workspace/state.json` 记录 workspace 状态和实际加入的仓库。具体格式属于 MVP 设计选择，不是会话中已逐项确认的用户要求。

自动清理、保留期、归档、submodule、跨仓库版本锁定和远端 PR/MR 编排不在本次范围。

## 附件

- [proposal.md](proposal.md)
- [design.md](design.md)
- [plan.md](plan.md)
- [已有 worktree 适配](../../docs/existing-worktree.md)
- [验证报告](worklog/verification-2026-12-21.md)
