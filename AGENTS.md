# AGENTS.md

> **仓库状态：已废弃。** DSH v0.4.0 已提供工作区对应多仓库的能力，本仓库不再维护。以下内容仅保留作历史参考。

## 项目目标

simple-workspace 只解决一个问题：当多个 Git 仓库需要协同演进时，如何组织开发上下文。

## Invariants

- 主仓库是 workspace definition repo，不是 submodule superproject。
- 子仓库是独立仓库；除非明确需要版本耦合，否则不使用 submodule。
- workspace 的生命周期由显式状态机表达。
- 不得仅根据分支已合并、目录年龄或 Git 干净状态推断工作完成。
- 破坏性操作必须获得用户明确授权。

## 开发方式

- 默认使用简体中文沟通，技术标识符与命令保持原样。
- 设计决策记录在 `docs/`，不要建立平行的工作清单。
- 内置 agent 工作流放在 `.agents/skills/`，每个 skill 一个目录。
- 修改状态机、manifest schema 或 CLI 契约时，先更新对应设计文档。

## 当前范围

- MVP 实现 manifest、workspace 布局、四状态状态机和最小 CLI。
- 内置 agent skill 覆盖创建、adopt 已有 worktree、按需 clone、查询与显式生命周期命令。
- primary 内维护 `.simple-workspace` symlink 视图，global registry 用于跨仓库发现 workspace。
- 暂不实现自动清理策略。
- 暂不引入 submodule 兼容层。
