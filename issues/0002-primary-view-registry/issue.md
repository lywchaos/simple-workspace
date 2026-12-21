---
title: "增加 primary symlink 视图与全局 workspace registry"
type: "feature"
status: "closed"
priority: "p1"
created: "2026-12-21"
updated: "2026-12-21"
blocked_by: []
related: [1]
resolution: "done"
closed: "2026-12-21"
---
# Issue：增加 primary symlink 视图与全局 workspace registry

## 背景

issue 0001 完成了通用 worktree adopt，但 adopted primary 与子仓库分属不同目录，agent 在 DSH worktree 内不能直接看到受管仓库。同时 workspace 发现依赖当前 manifest 的 workspaceRoot，无法跨仓库全局查看。

用户确认采用 primary symlink 视图，并要求增加全局元信息用于发现所有 workspace。

## 期望

- [x] create/adopt 后在 primary 内维护 `.simple-workspace/repos` 与 `.simple-workspace/state.json` symlink。
- [x] primary 内 `.simple-workspace/.gitignore` 忽略视图内容，不污染 primary Git status。
- [x] DSH 删除 primary 时只删除 symlink，外部子仓库和 state 保留。
- [x] adopt 回滚不会在不完整的已有视图中残留 dangling symlink，也不会删除未管理目录。
- [x] 新增全局 registry，默认位于 `~/.simple-workspace/registry.json`，支持 `SIMPLE_WORKSPACE_HOME` 覆盖。
- [x] registry 只记录 workspace 发现信息，sidecar 仍是状态唯一来源。
- [x] 新增 `sw list [--json]`，跨仓库列出 workspace；sidecar 丢失、损坏或与 registry 身份不一致时显式报告 stale。
- [x] create/adopt 成功自动登记 registry，重复执行不产生重复条目。
- [x] 测试覆盖 symlink 视图、primary 删除模拟、registry 多仓库发现、stale、幂等和环境覆盖。

## 备注

canonical 子仓库和 state 仍位于 workspaceRoot。primary 内只放 symlink 和忽略规则，不复制数据。

registry 不自动清理条目，也不参与 workspace 生命周期状态判断。

## 附件

- [human-intent.md](human-intent.md)
- [proposal.md](proposal.md)
- [design.md](design.md)
- [plan.md](plan.md)
- [验证报告](worklog/verification-2026-12-21.md)
