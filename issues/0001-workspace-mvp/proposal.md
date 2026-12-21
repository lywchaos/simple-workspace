---
title: "实现 simple-workspace MVP"
status: "approved"
created: "2026-12-21"
---
# 提案：实现 simple-workspace MVP

## 问题

当多个独立仓库需要同时开发时，submodule 会把仓库耦合到主仓库的 Git 状态中，worktree 与子模块的组合也会放大清理判断的复杂度。用户需要的是空间上靠近、Git 上独立、生命周期可显式表达的开发上下文。

仓库已建立 issue 和冻结的 MVP 契约，暂停前已有 `package.json` 和部分 `src/`；CLI、workspace 逻辑和测试尚未完成。

## 目标

1. 用户可以在主仓库用 `sw init` 和 `sw add` 声明 workspace 需要哪些独立仓库。
2. 用户可以用 `sw create <task> [--base <ref>]` 创建主仓库 worktree，或用 `sw adopt [path] [--name <task>]` 登记已有 linked worktree，再用 `sw clone <task> <repo> [--ref <branch>]` 按需加入子仓库和任务分支。
3. 用户可以用显式命令管理 `created/active/done/canceled` 生命周期，Git 状态不触发状态变化。
4. 用户和 agent 可以用稳定 JSON 查询 workspace 及各仓库的分支、提交、dirty 和 ahead/behind。
5. 内置 agent skill 和自动化测试覆盖创建、查询、状态转换与失败恢复。

## 非目标

- 自动清理、保留期、归档、批量删除和清理策略选择。
- submodule、嵌套仓库版本锁定、依赖解析。
- 远端 PR/MR、CI 状态或分支合并判断。
- 多用户并发编辑同一 workspace 状态。
- DSH Workspace 注册表管理。
- 独立的 `sw recover` 命令；幂等 create/clone 和事务回滚覆盖正常重试与普通失败。

## 改动前后差异

MVP 已实现独立创建模式，当前正在增加通用已有 worktree adopt 模式，并修复代码审查复现的边界问题；保留“主仓库是 definition repo、子仓库独立、完成不等于 Git 干净”的核心约束。

```mermaid
flowchart LR
    before["现状：手动创建 worktree 与 clone"] --> after["目标：manifest + sw create"]
    after --> main["主仓库任务 worktree"]
    after --> repos["独立子仓库 clone"]
    after --> state["显式 workspace 状态"]
```

新增的是编排和状态记录，不改变子仓库的 Git 独立性，也不自动删除任何目录或分支。

## 跨切面影响与兼容性

当前没有公开 CLI 或数据格式，因此不存在迁移兼容负担。既有 README、AGENTS 和状态机原则保持不变，只补充可执行契约。

新增文件包括 `package.json`、`src/`、`test/`、内置 skill 和文档。已有仓库不会被改写为 submodule superproject，已有分支和工作树不会被自动清理。

## 数据结构

- **Manifest**：主仓库中的 `simple-workspace.json`，记录版本、workspace 根目录和参与的独立仓库。
- **Workspace**：一个任务目录，包含主仓库 worktree 的引用或创建结果、按需加入的子仓库 clone 和 `.simple-workspace/state.json`。
- **WorkspaceState**：任务名、生命周期状态、时间戳、转换历史和每个仓库的运行路径与分支。
- **RepoStatus**：单个仓库的当前分支、短提交、dirty、ahead/behind 和是否存在。

Manifest 与 state 是不同事实来源。Manifest 描述“要哪些仓库”，state 记录“这个任务实际创建了什么、用户当前意图是什么”。

## 功能设计

1. **初始化与登记**：`sw init` 创建默认 manifest；`sw add <name> <url> [--ref <branch>]` 添加仓库定义，重复名称拒绝。
2. **创建或 adopt workspace**：`sw create <task> [--base <ref>]` 默认从当前主仓库 HEAD 创建 worktree 和状态文件，也可指定 base；`sw adopt [path] [--name <task>]` 登记已有 linked worktree，不创建、不删除 primary。两者都不预先 clone 子仓库。
3. **按需加入仓库**：`sw clone <task> <repo> [--ref <branch>]` 从 manifest 选择仓库，按 CLI、manifest、remote 默认分支的优先级选择起始分支，clone 到 `repos/<repo>`，创建 `ws/<task>/<repo>` 分支并更新状态。
4. **生命周期**：`sw start|done|cancel <task>` 按状态机更新 sidecar，不检查提交、合并或 dirty。
5. **查询**：`sw status [task]` 列出一个或全部 workspace；`--json` 输出机器可读结果。
6. **Agent 工作流**：内置 skill 要求 agent 使用显式命令和 JSON 输出，不推断完成、不自动清理。

所有命令非交互执行。错误写入 stderr，JSON 模式输出 `{"ok":false,"error":{"code","message"}}`。

## 业务流程设计

1. 用户在主仓库初始化 manifest 并登记仓库。
2. 用户为任务创建 workspace，可以通过 `sw create` 新建主仓库 worktree，也可以通过 `sw adopt` 登记已有 linked worktree。
3. 用户确定需要某个仓库后，执行 `sw clone <task> <repo> [--ref <branch>]`，系统按优先级选择分支并加入 workspace。
4. workspace 初始状态为 `created`，用户显式 `start` 后进入 `active`。
5. 用户可以从允许的状态直接 `done/cancel`；暂时离开时保持 `active`，不需要显式暂停。
6. 用户可以随时查询状态；dirty、未提交、未合并都不会阻止 `done`。
7. 清理流程不在 MVP 中，不定义清理状态。

## 界面交互设计

CLI 默认输出简短文本，`--json` 输出完整结构化数据。帮助信息列出命令、参数和退出码。创建、转换和查询都返回明确成功或错误，不弹交互提示。

空 workspace 列表返回空数组；仓库目录缺失时在 status 中标记 `exists: false`，不伪造 Git 状态。纯 untracked 文件也算 dirty；损坏 state 和权限拒绝必须显式报错。

## 上下游协同

- 依赖本机 Git 2.29+ 和 Node.js 22.18+。
- 仓库 URL 由用户提供，可以是 HTTPS、SSH 或本地路径。
- MVP 不调用 GitHub/GitLab API，不推断 PR/MR 状态。
- Git 失败保留 stderr 供诊断，但对外使用稳定错误码。

## 异常处理

- manifest 不存在、格式错误、版本不支持、仓库名重复或任务名非法时拒绝执行。
- `sw create` 对已成功创建的 workspace 幂等返回，不重复创建分支或 worktree；目录存在但 state 损坏时显式报错。
- `sw adopt` 对已登记的同一 primary worktree 幂等返回；非 linked worktree、未注册 worktree 或 mode 冲突时拒绝。
- worktree 创建失败时按 stop-on-first-failure 回滚；只有注销 worktree 成功后才删除对应目录，失败时保留现场并返回恢复路径。
- `sw clone` 对已加入 workspace 的仓库幂等返回；失败或状态更新失败时移除本次尚未交付的 clone，不改变原 workspace 状态。
- 非法状态转换拒绝并保留原状态。
- 状态文件损坏时拒绝修改，提示用户修复或移走损坏文件。
- 回滚只操作本次命令创建的临时目录、worktree 和无独有提交的分支；不提供 workspace 清理或 recover 命令。
- 硬崩溃可能留下临时目录或分支。create/clone 不自动猜测删除，返回明确错误和人工恢复路径。
- adopt 的 primary 丢失时不自动改状态；status 报告 `exists:false`，`done/cancel` 仍可执行，`clone` 拒绝继续。

## 成功判据

- 在临时主仓库和两个独立子仓库中跑通 init/add/create/clone/start/status/done/cancel，并确认 create 后子仓库尚未 clone。
- 在临时主仓库创建 linked worktree 后跑通 adopt/clone/status/done，确认 adopt 不创建或删除 primary。
- primary 被外部删除后，status 明确报告缺失，done/cancel 成功，clone 失败。
- 对 dirty workspace 执行 done 后，文件仍在、Git 历史未变、状态为 done。
- 非法转换、重复 create/clone 幂等返回和 clone 失败都有可断言结果。
- 创建后 `git worktree list --porcelain` 只登记最终路径且没有 `prunable`。
- 纯 untracked 文件被报告为 dirty，权限拒绝和损坏 state 不被静默忽略。
- 代码审查复现的 symlink、worktree 注册、untracked 配置、回滚分支、recoveryPath、状态转换 Git 依赖和 ref 碰撞问题均有回归测试。
- `npm test` 全部通过，且真实 CLI 端到端脚本通过。

## 约束

- 零运行时依赖，使用 Node.js 内置测试运行器。
- 仓库采用 MIT License；MVP 只在仓库内使用，不发布 npm 包。
- 正常用户路径不执行破坏性 Git 操作；失败回滚只操作本次创建且无用户工作的临时资源。
- 文档先冻结 manifest、layout、CLI 和状态机契约，再实现代码。

## 候选方向

| 方向 | 一句话 | 代价 |
|---|---|---|
| TypeScript + JSON manifest + Node 内置测试 | 零运行时依赖，类型和 JSON 边界清晰，适合 agent 调用 | 需要 Node.js 22.18+ |
| Python + YAML | YAML 更接近早期讨论示例 | 增加运行时与依赖管理，JSON 输出和打包更重 |
| Shell 包装脚本 | 实现短 | 状态校验、错误契约和测试维护成本高 |

## 未决问题

无。manifest 格式、layout、命令名和状态字段是本次 MVP 的显式设计假设，已在 design 中记录。
