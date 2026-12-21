---
title: "增加 primary symlink 视图与全局 workspace registry"
status: "approved"
created: "2026-12-21"
---
# 提案：增加 primary symlink 视图与全局 workspace registry

## 问题

adopt 模式把子仓库和 state 放在 workspaceRoot，primary worktree 仍由 DSH 或其他工具管理。agent 在 primary 内工作时必须跨目录访问子仓库，不符合多仓库协同开发体验。

同时 `sw status` 只能在当前 manifest 的 workspaceRoot 下发现 workspace，用户无法从一个入口查看所有项目的 workspace。

## 目标

1. primary 内提供统一的 `.simple-workspace/repos` 和 `state.json` 视图，agent 可直接访问受管仓库。
2. canonical 子仓库和 state 仍保留在 workspaceRoot，primary 被删除时不丢失数据。
3. 提供全局 registry 和 `sw list`，跨仓库发现所有 workspace。
4. registry 只记录发现信息，sidecar 保持状态唯一来源，stale 条目显式可见。

## 非目标

- 自动清理 registry 或 workspace。
- 自动删除 stale 条目。
- DSH 插件、archive 事件监听或 retainOnArchive 自动配置。
- 多用户并发写冲突解决。
- 复制或迁移现有子仓库。

## 改动前后差异

当前 adopt 后只能从 workspaceRoot 访问子仓库。目标是在 primary 内增加 symlink 视图，并新增全局 `sw list`。

```mermaid
flowchart LR
    before["primary 与 repos 分离"] --> view["primary 内 symlink 视图"]
    before --> scan["按 workspaceRoot 扫描"]
    scan --> registry["全局 registry + sw list"]
```

现有 create/adopt/clone/status 命令保持兼容，只增加视图维护和全局发现能力。

## 跨切面影响与兼容性

- 不改变 state schema 或四状态生命周期。
- 不改变 canonical 数据位置。
- primary 内新增 `.simple-workspace/` 目录，只包含 symlink 和 `.gitignore`，不修改 tracked 文件。
- registry 是新增的全局索引，缺失时不影响现有 create/adopt/status。

## 数据结构

- **PrimaryView**：primary 内的 `.simple-workspace/`，包含 `.gitignore`、`repos` symlink 和 `state.json` symlink。
- **Registry**：全局 JSON 文件，记录 workspace ID、task、workspace 目录和主仓库根目录。
- **ListEntry**：registry 条目加上从 sidecar 读取的 mode、status、primaryPath、updatedAt；sidecar 不可用时标记 stale。

## 功能设计

1. **Primary 视图维护**：create/adopt 成功后创建或校验 primary 内 `.simple-workspace/`，建立 `repos` 和 `state.json` symlink。
2. **视图幂等**：已有视图必须匹配当前 workspace，不能覆盖用户文件或错误 symlink。
3. **全局登记**：create/adopt 成功后原子 upsert registry；重复执行不产生重复条目。
4. **全局发现**：`sw list [--json]` 读取 registry，加载 sidecar 补全状态；stale 条目显式返回。
5. **环境覆盖**：`SIMPLE_WORKSPACE_HOME` 覆盖默认 `~/.simple-workspace`，用于测试和多环境。

## 业务流程设计

1. 用户 create 或 adopt workspace。
2. 系统发布 workspace，维护 primary symlink 视图。
3. 系统原子登记 registry。
4. agent 在 primary 内通过 `.simple-workspace/repos/<repo>` 访问子仓库。
5. 用户执行 `sw list` 查看所有 workspace。
6. 如果 primary 被 DSH 删除，symlink 视图消失，canonical repos/state 保留；list 仍能发现 workspace。

## 界面交互设计

- `sw list` 文本输出 task、mode、status、primary 路径和 stale 标记。
- `sw list --json` 输出稳定数组，包含 registry 与 sidecar 的合并结果。
- stale 条目返回 `stale:true` 和错误码，不静默跳过。

## 上下游协同

- 只使用 Node 文件系统能力，不调用 DSH API。
- symlink 视图兼容 DSH archive cleanup：删除 primary 只删除 symlink。
- registry 写入使用同目录临时文件加 rename。

## 异常处理

- primary 内 `.simple-workspace` 已存在但不是本工具管理时拒绝覆盖。
- symlink 目标不匹配时返回 `invalid_state`。
- registry 损坏返回 `invalid_state`，I/O 失败返回 `io_error`。
- sidecar 丢失或损坏时 list 返回 stale 条目，不让其他 workspace 消失。
- registry 写入失败时 create/adopt 进入现有回滚流程，不留下已发布但无法发现的 workspace。

## 成功判据

- adopt 后 primary 内可直接访问 `.simple-workspace/repos/api`，且 primary Git status 不显示该目录。
- 删除 primary 后，canonical repos 和 state 仍存在。
- `sw list` 能列出不同主仓库的 workspace。
- sidecar 删除后 `sw list` 返回 stale 条目。
- 全部测试通过。

## 约束

- 零运行时依赖。
- sidecar 仍是状态唯一来源。
- 不自动删除 registry 条目。
- 不修改 primary 的 tracked 文件。

## 候选方向

| 方向 | 一句话 | 代价 |
|---|---|---|
| primary symlink 视图 + 全局索引 | agent 友好且数据安全 | 需要维护 symlink 与 registry |
| 物理嵌套仓库 | 路径最自然 | DSH cleanup 可能删除数据 |
| 仅全局 registry | 发现方便 | primary 内仍看不到子仓库 |

## 未决问题

无。
