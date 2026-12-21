---
name: simple-workspace
description: 在 simple-workspace 主仓库中创建、adopt、查询和显式管理多仓库开发 workspace。涉及 manifest、已有 worktree、子仓库 clone、任务分支或 workspace 生命周期时使用。
---
# simple-workspace

使用 `sw` CLI 管理多仓库开发上下文。优先添加 `--json`，以便稳定读取结果。若 `sw` 未链接，使用 `node src/cli.ts`。

## 规则

- 主仓库是 definition repo，子仓库始终独立，不使用 submodule。
- 只能由用户显式决定完成或取消。不得根据 dirty、已提交、已合并、目录年龄或进程状态推断生命周期。
- 不执行清理、删除 workspace、删除分支、`git worktree remove` 或强制操作。
- 不手动编辑 `.simple-workspace/state.json`。状态变化必须通过 `sw start|done|cancel`。
- `sw create`、`sw adopt` 和 `sw clone` 可安全重试；已成功创建、adopt 或加入的仓库会直接返回。
- `done` 或 `canceled` 后不再执行 `sw clone`，终态 workspace 不接受结构变化。
- adopted primary 归创建它的工具所有，simple-workspace 不创建、不删除它。
- primary 内通过 `.simple-workspace/repos/<repo>` 访问受管仓库，canonical 数据仍在 workspaceRoot。
- 子仓库起始分支按 `--ref`、manifest `ref`、remote 默认分支的顺序选择。
- 命令失败时报告错误码和消息，不绕过 CLI 直接修改 Git 或状态文件。

## 已有 worktree 流程

```bash
sw init
sw add api <git-url> --ref main
# 在当前 linked worktree 中执行
sw adopt --name auth
sw clone auth api
sw start auth
sw status auth --json
sw list --json
```

`sw adopt` 只登记已有 linked worktree，不创建、不删除 primary。canonical 子仓库和 state 保存在 workspaceRoot，primary 内通过 `.simple-workspace/repos` 与 `state.json` symlink 视图访问。

## 新建 worktree 流程

```bash
sw create auth
# 可选：从指定 branch、tag 或 commit 创建
sw create auth --base main
sw clone auth api
```

`sw create` 创建 `main/` 和 `.simple-workspace/state.json`，不会预先 clone 子仓库。

## DSH archive 边界

DSH 归档会话时可能清理 worktree。若需要保留 adopted primary，开启 DSH 的 `retainOnArchive`。primary 被外部删除时，primary 内 symlink 视图消失，但 canonical 子仓库和 state 保留；`sw status` 报告 `exists:false`，不要自动改成 `canceled`。

## 生命周期

```bash
sw done auth
sw cancel auth
```

`done` 允许 workspace 未提交、未合并或 dirty。`canceled` 只表示用户主动停止，不代表失败或可以删除。执行终态命令后只确认状态变化，不要提交、合并或删除任何内容。

完整契约见 [docs/cli.md](../../../docs/cli.md)、[docs/workspace-manifest.md](../../../docs/workspace-manifest.md)、[已有 worktree 适配](../../../docs/existing-worktree.md) 和 [全局 registry](../../../docs/registry.md)。
