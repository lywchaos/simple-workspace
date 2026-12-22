# 测试金字塔重构工作日志

## 2026-12-22

- 用户确认按测试金字塔计划开工。
- 当前基线为 62 个测试，其中 48 个 E2E、10 个组件测试、4 个纯单元测试。
- 建立 `refactor/test-pyramid` 分支，按 unit、integration、E2E 三层重构。
- 重构前基线 `npm test` 通过，62 个测试，耗时 40.7 秒。
- 已建立共享集成测试夹具 `test/integration/helpers.ts`，并行推进 unit、storage integration、workspace integration 和 E2E 分类。
- E2E 最终保留 10 个关键旅程：完整 lifecycle、base/ref 优先级、cancel、CLI 契约、symlink entry、adopt+lazy clone、adopted primary loss、detached HEAD adopt、linked worktree 创建、跨仓库 list。stale/list 容错下沉到 integration。
- `package.json` 已增加 `test:unit`、`test:integration`、`test:e2e`，`npm test` 按三层顺序运行。
- unit 层完成，6 个文件、28 个测试，独立复跑约 0.22 秒。
- E2E 精简完成，10 个测试、551 行，独立复跑约 14.8 秒。
- 组件审查发现 integration 中重复的纯函数用例，已要求下沉到 unit；workspace integration 的 src 相对导入路径问题已反馈修正。
- storage integration 收敛为 23 个测试，list integration 为 4 个测试，均独立复跑通过。
- 集成夹具增加 `realpathSync`，解决 macOS `/var` 与 `/private/var` 导致的 worktree 身份误判。
- workspace integration 新增的 adopt stale repair 场景超出现有产品行为，已移除，保留原 E2E 覆盖的 create repair。
- 删除已被 unit/integration 覆盖的 3 个旧 root 测试文件。
- 最终 `npm run check` 通过：unit 34 个约 0.16 秒，integration 63 个约 9.4 秒，E2E 10 个约 14.3 秒，共 107 个测试。
- 最终审查补回了 CLI nested cwd adopt、CLI 默认 task、既有分支保留和 existing managed view registry rollback 四个覆盖点。
- 最终覆盖审查发现 E2E 精简时有安全、权限和路径场景未等价迁移，已新增 integration safety 测试任务补回，避免覆盖回归。
- registry 的路径、entry 构造和 schema 纯校验进一步下沉 unit，unit 增至 34 个测试。
