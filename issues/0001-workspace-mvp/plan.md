---
title: "实现 simple-workspace MVP"
status: "approved"
created: "2026-12-21"
base: "804741b8bf38ae82ab67363515ae64e8d28c3744"
---
# 计划：实现 simple-workspace MVP

依据：`design.md` @ `804741b8bf38ae82ab67363515ae64e8d28c3744`。复检结论：MVP 契约已冻结；暂停前已有 `package.json` 和部分 `src/`，其余实现与测试待完成。

## 待验证的假设

- Node.js 24.3 可以直接运行 TypeScript 类型剥离语法，无需构建或运行时依赖。
- 本地 Git 仓库 URL 可以用于 clone，并能从 `origin/main` 创建任务分支。
- 临时目录加 rename 配合 `git worktree repair` 足以保证创建成功前不发布失联的 worktree。
- 任务目录 sidecar 可以满足重启后的状态恢复。

## 工作分解

| # | 产出（可独立验证） | 依赖 | 验证 |
|---|---|---|---|
| 1 | 更新状态机、manifest、layout 与 CLI 设计文档 | 无 | docs 校验通过 |
| 2 | `package.json`、类型、错误和 Git 边界 | 1 | `node --check`/导入测试 |
| 3 | manifest 读写与校验 | 2 | manifest 单元测试 |
| 4 | 状态机纯函数 | 2 | 状态转换单元测试 |
| 5 | workspace create/adopt/clone、查询、状态文件与转换 | 3、4 | workspace 单元测试 |
| 6 | CLI 参数、文本/JSON 输出与退出码 | 5 | CLI 帮助与错误测试 |
| 7 | 内置 agent skill 与 README | 6 | frontmatter、链接和命令核对 |
| 8 | 真实临时 Git 仓库 E2E | 6 | `npm test`，含 worktree repair 与非法名称负样本 |
| 9 | 文档校验、diff 审查与提交 | 7、8 | docs 校验、`git diff --check` |

## 顺序与检查点

1. 设计文档冻结后，先实现数据形状和纯状态机，再实现 I/O。
2. manifest 与状态机测试通过后，才接入 workspace 事务。
3. CLI 主流程跑通后，补充真实 Git E2E 和失败回滚测试。
4. 所有测试通过后，再写 skill 和 README，最后校验文档并提交。

## 数据结构

- 步骤：实现 `Manifest`、`WorkspaceState`、`RepoStatus` 类型和严格运行时校验。
- 验证：非法版本、未知字段、重复仓库名、路径越界和损坏 state 都被拒绝。

## 功能设计

- 步骤：实现 `sw init/add/create/adopt/clone/status/start/done/cancel`，其中 `create` 支持可选 `--base`，`adopt` 支持可选路径和任务名。
- 验证：命令帮助、JSON envelope、错误码和退出码符合 design。

## 业务流程设计

- 步骤：实现 create/adopt/clone 事务、原子发布、失败回滚和显式状态转换。
- 验证：真实 Git E2E 覆盖 create 不 clone、adopt 已有 linked worktree、按需 clone、create/adopt/clone 幂等重试、dirty done、cancel 保留文件、终态后拒绝 clone、非法转换和 clone 失败回滚。

## 界面交互设计

- 步骤：实现默认文本输出和 `--json`。
- 验证：空列表、单 workspace、多 workspace、缺失仓库目录均有稳定输出。

## 上下游协同

- 步骤：通过 Git CLI 执行 worktree、clone、branch、status、rev-list。
- 验证：本地临时仓库覆盖成功和失败路径，不依赖网络。

## 异常处理

- 步骤：为 manifest、任务名、仓库名、状态文件和 Git 失败定义稳定错误码。
- 验证：失败不修改原状态，不发布半成品，不覆盖已有任务。

## 改动前后差异

- 新增：`package.json`、`src/`、`test/`、内置 skill、manifest/layout/CLI 文档。
- 修改：`README.md`、`docs/workspace-state-machine.md`、`.agents/skills/README.md`。
- 删除：无。

验证：既有 invariant 和状态机原则保持不变，新增命令均有文档和测试。

## 跨切面影响与兼容性

- 步骤：确认没有引入 submodule、自动清理或远端 API 依赖。
- 验证：搜索 diff，确认无破坏性 Git 命令作为正常用户路径；E2E 验证 done 不删除文件。

## 触碰面

新增：

- `package.json`
- `src/cli.ts`
- `src/errors.ts`
- `src/git.ts`
- `src/manifest.ts`
- `src/state-machine.ts`
- `src/types.ts`
- `src/workspace.ts`
- `test/manifest.test.ts`
- `test/state-machine.test.ts`
- `test/e2e.test.ts`
- `.agents/skills/simple-workspace/SKILL.md`
- `docs/workspace-manifest.md`
- `docs/cli.md`

修改：

- `README.md`
- `docs/workspace-state-machine.md`
- `.agents/skills/README.md`

删除：无。

## 验证

```bash
npm test
node src/cli.ts --help
node --experimental-strip-types /Users/liangyuanwei/.agents/skills/docs/scripts/validate-doc.ts issue issues/0001-workspace-mvp/issue.md
node --experimental-strip-types /Users/liangyuanwei/.agents/skills/docs/scripts/sync-index.ts --check
git diff --check
```

E2E 使用临时目录创建主仓库和两个子仓库，覆盖路径含空格、create 默认 HEAD 与指定 `--base`、adopt 已有 linked worktree、create/adopt 后无子仓库、按需 clone、clone 分支的 CLI/manifest/remote 默认三级优先级、create/adopt/clone 幂等重试、worktree repair 后无 prunable、纯 untracked dirty、实际分支与 detached HEAD、done/cancel 保留文件、终态后拒绝 clone、非法转换、clone 失败回滚、非法名称与路径穿越、损坏 state、权限拒绝、`clone.defaultRemoteName` 配置，以及代码审查复现的 symlink、ref 碰撞、recoveryPath、CAS 回滚和状态转换 Git 解耦。

## 回滚

本次只新增文件和扩展现有文档，可通过 revert 提交回滚代码。MVP 不提供 workspace 删除命令；测试临时目录由测试自身清理。

## 停下来的条件

- 现场事实与 design 不符。
- 需要引入新的破坏性命令或自动清理策略。
- Node.js 或 Git 行为导致无法保证创建事务的原子可观察性。

## 验收覆盖

| proposal 目标 | 计划步骤 | 验证 |
|---|---|---|
| 目标 1 | 2、3、6 | manifest 单测、CLI init/add E2E |
| 目标 2 | 5、8 | create/adopt 布局、分支、clone、回滚 E2E |
| 目标 3 | 4、5、8 | 状态机单测、dirty done、非法转换 E2E |
| 目标 4 | 5、6、8 | status JSON、空列表、缺失仓库 E2E |
| 目标 5 | 7、8、9 | skill 校验、`npm test`、docs 校验 |
