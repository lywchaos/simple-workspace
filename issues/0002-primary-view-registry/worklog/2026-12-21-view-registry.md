# Primary 视图与全局 registry 实施记录

## 2026-12-21 需求确认

- 用户确认采用 primary symlink 视图，希望在 DSH worktree 内直接访问受管仓库。
- 用户确认增加全局 registry，用于跨仓库发现 workspace。
- registry 只记录发现信息，sidecar 仍是状态唯一来源。

## 2026-12-21 设计冻结

- primary 内维护 `.simple-workspace/repos` 与 `state.json` symlink，并用 `.gitignore` 保持 primary Git status 干净。
- canonical 子仓库和 state 仍在 workspaceRoot，primary 删除不影响真实数据。
- 新增 `sw list` 和 `~/.simple-workspace/registry.json`，支持 `SIMPLE_WORKSPACE_HOME` 覆盖。
- sidecar 丢失或损坏时 list 返回 stale 条目，不静默跳过。
- issue、proposal、design、plan 已创建并校验通过。
- 实测 `.simple-workspace/.gitignore` 的 `*` 可让 symlink 视图不出现在 primary Git status。
- 实测非强制 `git worktree remove` 删除 primary 后，外部 canonical repos/state 保留。
- 补充 adopt 回滚边界：registry 失败时只清理本次新建的 primary 视图，不删除已有正确视图。
- 复审复现：已有 managed 视图缺 symlink 时，adopt 补建后 registry 失败会留下 dangling symlink；已改为按本次创建的 entries 精确回滚。
- 复审复现：removePrimaryView 在 marker 缺失时可能删除未管理目录；已改为强制校验 marker。
- 复审复现：registry task 与 sidecar task 不一致时 list 混合身份；已改为标记 stale。
- 最终 61 项测试通过，真实 primary 视图/registry E2E 和文档校验通过；详见 [验证报告](verification-2026-12-21.md)。
