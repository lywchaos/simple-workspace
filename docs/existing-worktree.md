# 已有 worktree 适配

状态：契约已冻结。simple-workspace 的核心扩展是管理“已有 primary worktree + 按需子仓库”的上下文，DSH 只是已有 worktree 的一个来源。

## 核心模型

- simple-workspace 不再拥有 primary worktree 的创建和删除。
- `sw adopt [path] [--name <task>]` 登记一个已经存在的 linked worktree，默认使用当前目录；路径可以指向 worktree 内任意目录，系统解析到 worktree 根目录。
- adopt 不创建分支、不创建 worktree、不修改 Git 历史。
- simple-workspace 拥有 manifest、子仓库 clone 和显式四状态生命周期。
- primary worktree 可以由 DSH、手工 `git worktree add` 或其他工具创建。
- primary 内维护 `.simple-workspace/repos` 和 `state.json` symlink 视图，agent 可直接访问受管仓库。

## 推荐布局

adopt 后仍使用 simple-workspace 的 workspace 根目录保存上下文：

```text
<workspaceRoot>/
  <task>/
    .simple-workspace/
      state.json
    repos/
      <repo>/
```

`state.json` 记录 primary repo 的绝对路径、实际分支和 base。workspace 目录内不创建 `main/`，因为 primary worktree 已经存在于外部。

primary 内会创建以下视图：

```text
<primary>/.simple-workspace/
  .gitignore
  managed-by-simple-workspace
  repos -> <workspaceRoot>/<task>/repos
  state.json -> <workspaceRoot>/<task>/.simple-workspace/state.json
```

`.gitignore` 忽略视图内容，primary Git status 保持干净。删除 primary 只删除 symlink，canonical 数据保留。

这样做的原因是：

- `sw status` 仍然可以从一个 workspace 根目录发现所有上下文。
- canonical 子仓库和 state 不放在 primary worktree 内部；primary 内只有 symlink 视图，外部工具删除 primary 时不会误删真实数据。
- primary 丢失后，状态文件仍然保留，用户可以显式 `done/cancel`。

## 与 DSH archive 的 cross-cutting

DSH archive 是会话级操作，simple-workspace 状态是任务级操作。两者只在 primary worktree 的生命周期上相交。

| 事件 | DSH 行为 | simple-workspace 行为 |
|---|---|---|
| `sw done/cancel` | 不感知 | 只更新 state，不删除 primary 或子仓库 |
| DSH 归档会话且 `retainOnArchive=false` | 可能清理无引用、干净的 primary worktree | 不自动改状态；status 报告 primary `exists:false` |
| DSH 开启 `retainOnArchive` | 保留 primary worktree | 状态保持可用 |
| primary 被外部删除 | DSH 负责自己的会话与注册表 | primary 内 symlink 视图消失；canonical state 和子仓库保留；`done/cancel` 仍可执行；`clone` 拒绝 |
| simple-workspace 清理未来上线 | 不应删除 DSH 拥有的 primary | 只能清理自己拥有的子仓库和 state，且需显式授权 |

关键边界：

1. **所有权分离**。adopt 后 primary 归创建它的工具所有，simple-workspace 只记录引用，永远不删除它。
2. **不自动推断状态**。primary 丢失不等于用户取消，simple-workspace 不自动转 `canceled`。
3. **子仓库隔离**。子仓库和 state 必须位于 primary worktree 之外，避免 DSH archive cleanup 误删；workspaceRoot/finalDirectory 与 primary 不得互相包含，否则拒绝 adopt。
4. **保留策略外置**。如果用户希望 DSH 归档后仍保留 primary，需要开启 DSH 的 `retainOnArchive`；simple-workspace 不替 DSH 决定。
5. **失效可观察**。primary 丢失时 status 必须明确报告，不能伪装成完整 workspace。

## DSH 工作流示例

1. 在 DSH 主 Workspace 新建会话。
2. 调用 `enter_worktree({ name: "auth" })`。
3. 在 worktree 内执行 `sw adopt --name auth`。
4. 通过 `.simple-workspace/repos/api` 或 `sw clone auth api` 按需加入子仓库。
5. 执行 `sw done auth` 或 `sw cancel auth`，只改变 simple-workspace 状态。

## 已收口

- adopt 默认任务名使用 worktree 目录名，`--name` 可覆盖。
- 保留独立 `sw create` 作为非 adopt 模式。
- MVP 不自动检测 DSH `retainOnArchive`，由 skill 文档提示用户开启。
- primary 丢失时 `clone` 返回 `invalid_state`，status 报告 `exists:false`。
- 状态转换只更新 state，JSON 返回 workspace summary，不包含 repos。
- `sw list` 通过全局 registry 跨仓库发现 workspace，详见 [registry.md](registry.md)。
