---
title: "增加 primary symlink 视图与全局 workspace registry"
status: "approved"
created: "2026-12-21"
base: "d3ac9d3ce5f7f750e108c29149917d7d442ac905"
---
# 计划：增加 primary symlink 视图与全局 workspace registry

依据：`design.md` @ `d3ac9d3ce5f7f750e108c29149917d7d442ac905`。复检结论：现场事实与 design 一致。

## 待验证的假设

- primary 内 `.simple-workspace/.gitignore` 的 `*` 可以让 symlink 视图不出现在 Git status 中。
- 删除 primary 后，外部 repos 和 state 不受影响。
- 全局 registry 可通过 `SIMPLE_WORKSPACE_HOME` 隔离测试。

## 工作分解

| # | 产出（可独立验证） | 依赖 | 验证 |
|---|---|---|---|
| 1 | 更新 issue、design、CLI 与 skill 文档 | 无 | docs 校验通过 |
| 2 | `src/primary-view.ts` | 1 | 单元测试：创建、幂等、冲突、symlink 目标 |
| 3 | `src/registry.ts` 与类型 | 1 | 单元测试：schema、upsert、环境覆盖、stale |
| 4 | workspace/cli 集成 | 2、3 | create/adopt 登记 registry，list 可在非 Git 目录运行 |
| 5 | 真实 Git E2E | 4 | primary 视图、Git status 干净、删除 primary、跨仓库 list |
| 6 | 全量回归、审查与提交 | 5 | `npm test`、docs 校验、对抗复审 |

## 顺序与检查点

1. 先冻结 registry schema 和 primary 视图契约。
2. 实现 primary-view 与 registry 纯模块，再接入 workspace/cli。
3. 用真实 Git E2E 验证 DSH cleanup 场景和全局发现。
4. 全量回归通过后提交。

## 数据结构

- 步骤：新增 Registry、RegistryEntry、ListEntry 类型和严格运行时校验。
- 验证：未知字段、非法路径、重复 ID/路径、损坏 JSON 都被拒绝。

## 功能设计

- 步骤：实现 `sw list`、primary 视图维护、registry upsert。
- 验证：JSON/text 输出、退出码、非 Git 目录执行、幂等重试。

## 业务流程设计

- 步骤：create/adopt 发布后维护视图并登记 registry；list 合并 sidecar。
- 验证：registry 写入失败回滚；sidecar 丢失返回 stale。

## 界面交互设计

- 步骤：实现 list 文本和 JSON 输出。
- 验证：空列表、多仓库、stale、排序。

## 上下游协同

- 步骤：只使用文件系统与 symlink，不调用 DSH API。
- 验证：模拟 DSH 删除 primary 后 canonical 数据保留。

## 异常处理

- 步骤：处理视图冲突、symlink 不匹配、registry 损坏和 I/O 失败。
- 验证：不覆盖用户目录，不静默跳过 stale。

## 改动前后差异

- 新增：`src/primary-view.ts`、`src/registry.ts`、相关测试和文档。
- 修改：`src/workspace.ts`、`src/cli.ts`、`src/types.ts`、README、skill。
- 删除：无。

## 跨切面影响与兼容性

- 现有 sidecar schema 和状态机不变。
- 现有 workspace 重跑 create/adopt 后补齐 registry 和视图。
- 不改变 DSH 配置或 archive 行为。

## 触碰面

新增：

- `src/primary-view.ts`
- `src/registry.ts`
- `test/primary-view.test.ts`
- `test/registry.test.ts`
- `test/registry-e2e.test.ts`

修改：

- `src/types.ts`
- `src/workspace.ts`
- `src/cli.ts`
- `README.md`
- `docs/cli.md`
- `docs/existing-worktree.md`
- `.agents/skills/simple-workspace/SKILL.md`

删除：无。

## 验证

```bash
npm test
node src/cli.ts --help
node src/cli.ts list --json
node --experimental-strip-types <docs-skill>/validate-doc.ts issue issues/0002-primary-view-registry/issue.md
node --experimental-strip-types <docs-skill>/sync-index.ts --check
git diff --check
```

E2E 覆盖 primary 视图、Git status 干净、primary 删除、registry 多仓库发现、stale、环境覆盖和幂等。

## 回滚

通过 revert 提交回滚。registry 是新增文件，不影响 issue 0001 的 sidecar 和 canonical 数据。

## 停下来的条件

- symlink 视图无法保证 primary Git status 干净。
- registry 与 sidecar 出现双写状态冲突。
- 需要引入自动清理或跨进程锁才能保证数据安全。

## 验收覆盖

| proposal 目标 | 计划步骤 | 验证 |
|---|---|---|
| 目标 1 | 2、4、5 | primary 视图单测与真实 Git E2E |
| 目标 2 | 2、5 | 删除 primary 后 canonical 数据保留 |
| 目标 3 | 3、4、5 | registry 单测与跨仓库 list E2E |
| 目标 4 | 3、4、5 | stale、幂等、sidecar 唯一状态源 |
