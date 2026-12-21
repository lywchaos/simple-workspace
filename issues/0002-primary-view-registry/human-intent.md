---
title: "在 DSH worktree 内查看受管仓库并全局发现 workspace"
created: "2026-12-21"
---
# 人类意图：在 DSH worktree 内查看受管仓库并全局发现 workspace

## 原话

> 我工作时是在 DSH 已有 worktree 里的，所以我希望受管仓库也在这个 worktree 下。有什么好办法吗？

> 按 A 吧。

> 另外我们是不是最好有一个全局的元信息来记录所有的 ws 信息比较好？不然我们还得遍历各种目录来找我们有哪些 ws，你觉得呢？

> 确认。

## 背景

用户通常在 DSH 的已有 worktree 中工作，希望 agent 能在当前工作目录直接访问受管子仓库，同时希望从一个全局入口发现所有 workspace。

## 目标

- 受管仓库在 DSH worktree 内可见。
- 全局查看所有 workspace，不依赖遍历多个目录。
- 保持现有 sidecar 状态机与数据安全边界。

## 约束

- 不复制子仓库数据。
- 不因 DSH archive cleanup 丢失子仓库或 state。
- registry 只做发现索引，不成为第二份状态源。

## 非目标

- 自动清理 registry 或 workspace。
- DSH 插件、事件监听或深度集成。
- 多用户并发写冲突解决。

## 参考

- [issue 0001](../0001-workspace-mvp/issue.md)。
- [已有 worktree 适配](../../docs/existing-worktree.md)。
