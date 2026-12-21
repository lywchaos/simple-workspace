# simple-workspace

一个用于组织多个 Git 仓库协同演进上下文的 CLI 与 agent 工作流工具。

## 核心概念

- **主仓库**：工作区定义与上下文中心，不作为子仓库的版本父仓库。
- **manifest**：定义一个 workspace 需要引入哪些独立仓库。
- **workspace**：主仓库 worktree 与若干独立子仓库组成的一次性开发上下文。
- **状态机**：显式表达工作区生命周期，不通过 Git 状态猜测用户是否完成工作。

## 设计原则

- 无版本依赖的仓库不使用 submodule 管理。
- 子仓库默认按独立仓库或独立 worktree 管理。
- `done` 不要求已提交、已合并或工作树干净。
- Git 状态只作为安全辅助证据，不代表用户意图。
- 批量清理策略暂不纳入当前设计。

## 当前阶段

项目处于设计阶段。首先固化 manifest、workspace 布局和状态机，再实现 CLI 与内置 agent skills。

## 开发约定

详见 [AGENTS.md](AGENTS.md) 与 [工作区状态机设计](docs/workspace-state-machine.md)。
