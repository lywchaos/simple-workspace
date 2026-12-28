# simple-workspace

> **已废弃。** DSH v0.4.0 已提供工作区对应多仓库的能力，本仓库不再维护。以下内容仅保留作历史参考，建议新项目直接使用 DSH。

一个用于组织多个 Git 仓库协同演进上下文的 CLI 与 agent 工作流工具。

## 核心概念

- **主仓库**：工作区定义与上下文中心，不作为子仓库的版本父仓库。
- **manifest**：`simple-workspace.json` 定义一个 workspace 需要引入哪些独立仓库。
- **workspace**：主仓库 worktree 与若干独立子仓库组成的一次性开发上下文。
- **状态机**：显式表达工作区生命周期，不通过 Git 状态猜测用户是否完成工作。

## 快速开始

要求 Node.js 22.18+ 和 Git 2.29+。没有运行时依赖。CLI 非交互运行，HTTPS 凭据、SSH key 或 agent 需预先配置。已有 `GIT_SSH_COMMAND` 会原样保留，自定义命令需自行保证非交互。

```bash
npm link
sw init
sw add api git@github.com:example/api.git --ref main
# 在当前 linked worktree 中执行
sw adopt --name auth
sw clone auth api
sw start auth
sw status auth --json
sw list --json
```

也可以不链接全局命令，直接运行 `node src/cli.ts`。

`sw adopt` 登记已有 linked worktree，不创建、不删除 primary。若没有已有 worktree，也可以用 `sw create auth` 新建，或用 `sw create auth --base main` 指定起始提交。未提交内容不会自动带入。

create 模式执行 `sw clone auth api` 后，布局才是：

```text
../simple-workspaces/
  auth/
    main/
    repos/
      api/
    .simple-workspace/
      state.json
```

主仓库使用 `ws/auth/main` 分支，子仓库使用 `ws/auth/api` 分支。子仓库按需 clone，与主 worktree 是兄弟目录，不使用 submodule。

adopt 模式不在 workspace 目录内创建 `main/`，而是把已有 worktree 的绝对路径写入 state。canonical 子仓库和 state 仍保存在 workspaceRoot，primary 内通过 `.simple-workspace/repos` 和 `.simple-workspace/state.json` symlink 视图访问，agent 可以直接在当前 worktree 内协同开发。

子仓库起始分支按 `sw clone --ref`、manifest 的 `ref`、remote 默认分支的顺序选择。

## 生命周期

```bash
sw done auth
sw cancel auth
```

`done` 只表达用户意图，不要求已提交、已合并或工作树干净。MVP 不实现清理、归档、保留期或自动删除。

完整命令、JSON 格式和退出码见 [CLI 契约](docs/cli.md)。Manifest 与布局见 [workspace manifest](docs/workspace-manifest.md)，状态机见 [状态机设计](docs/workspace-state-machine.md)，全局发现见 [registry](docs/registry.md)。

## Agent 工作流

内置 [simple-workspace skill](.agents/skills/simple-workspace/SKILL.md) 指导 agent 使用显式命令和 JSON 输出。agent 不得根据 Git 状态推断完成，也不得自动清理 workspace。

## 开发

安装开发依赖：

```bash
npm install
```

提交前运行完整检查：

```bash
npm run check
```

也可以分别运行：

```bash
npm run format          # 格式化 src、test、根目录 JSON 与 JS 文件
npm run lint            # 运行 ESLint
npm run typecheck       # 运行 TypeScript 严格类型检查
npm run test:unit       # 纯函数测试，无文件系统、Git 或子进程
npm run test:integration # 真实临时 Git/FS 组件测试，不启动 CLI
npm run test:e2e        # 关键 CLI 用户旅程
npm test                # 按 unit、integration、E2E 顺序运行全部测试
```

需要自动修复 lint 问题时，运行 `npm run lint:fix`。格式化不处理 Markdown、`docs/`、`issues/` 与 `.agents/`。

以下为手动检查 CLI：

```bash
node src/cli.ts --help
```

测试使用 Node.js 内置测试运行器和真实临时 Git 仓库，覆盖 create/adopt、lazy clone、状态转换、dirty workspace、审查回归和失败回滚。

## 当前范围

- 主仓库是 workspace definition repo，不是 submodule superproject。
- 子仓库默认按独立仓库管理。
- 支持 `sw create` 新建 primary worktree，也支持 `sw adopt` 登记已有 linked worktree。
- `done` 不要求已提交、已合并或工作树干净。
- Git 状态只作为安全辅助证据，不代表用户意图。
- 批量清理策略暂不纳入当前设计。

实施背景与验收条件见 [issue 0001](issues/0001-workspace-mvp/issue.md)。

## License

[MIT](LICENSE)。
