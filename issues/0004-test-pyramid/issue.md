---
title: "重构测试分层并补齐单元组件测试"
type: "refactor"
status: "closed"
priority: "p1"
created: "2026-12-22"
updated: "2026-12-22"
blocked_by: []
related: []
resolution: "done"
closed: "2026-12-22"
---
# Issue：重构测试分层并补齐单元组件测试

## 背景

当前测试套件共 62 个测试，其中 48 个是启动真实 CLI 的 E2E，纯单元测试只有 4 个。E2E 承担了过多纯函数、组件和事务逻辑验证，完整运行约 45 秒，失败定位层级偏深。

## 期望

- [x] 建立 `test/unit/`、`test/integration/` 与 `test/e2e.test.ts` 三层结构。
- [x] 纯函数测试下沉到 unit，状态机、manifest 校验、registry ID、Git source/env 有直接覆盖。
- [x] Git、文件系统、回滚、权限和 primary view 场景迁移到 integration，直接调用模块函数。
- [x] E2E 收敛到 8 到 12 个关键用户旅程，每个用例只验证一个主要目标。
- [x] `package.json` 提供 `test:unit`、`test:integration`、`test:e2e`，`npm test` 与 `npm run check` 运行全部层。
- [x] 现有行为覆盖不回归，format、lint、typecheck 和全部测试通过。

## 备注

继续使用 Node.js 内置测试运行器，不引入新依赖，不修改业务行为。先迁移现有场景，再补纯函数覆盖缺口。

## 附件

- [human-intent.md](human-intent.md)
- [worklog/2026-12-22-test-pyramid.md](worklog/2026-12-22-test-pyramid.md)
- [验证报告](worklog/verification-2026-12-22.md)
