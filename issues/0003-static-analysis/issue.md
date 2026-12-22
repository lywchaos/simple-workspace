---
title: "建立 lint、formatter 与 type checker 基线"
type: "chore"
status: "closed"
priority: "p1"
created: "2026-12-22"
updated: "2026-12-22"
blocked_by: []
related: []
resolution: "done"
closed: "2026-12-22"
---
# Issue：建立 lint、formatter 与 type checker 基线

## 背景

仓库原先只有 `npm test`，没有 `tsconfig.json`、ESLint、Prettier 或开发依赖。Zed 打开仓库时缺少 Node 类型与项目级 TypeScript 配置，出现大量红色波浪线。基线时 61 个测试通过，但类型错误和格式问题没有统一检查入口。

## 期望

- [x] `npm run format:check`、`npm run lint`、`npm run typecheck` 和 `npm test` 全部通过。
- [x] `tsconfig.json` 覆盖 `src/` 与 `test/`，使用 NodeNext 模块解析并启用严格类型检查。
- [x] `package.json` 提供统一的 `format`、`format:check`、`lint`、`typecheck` 与 `check` 脚本，开发依赖和 lockfile 入库。
- [x] Zed 读取的 `tsconfig.json` 与本地 `@types/node` 已补齐，TypeScript 项目诊断通过。
- [x] README 记录开发检查命令，修复静态检查问题时不改变 CLI 行为。

## 备注

采用 TypeScript、ESLint、Prettier 和 `@types/node`。不引入运行时依赖，不修改 manifest schema、状态机或 CLI 契约。

## 附件

- [human-intent.md](human-intent.md)
- [worklog/2026-12-22-static-analysis.md](worklog/2026-12-22-static-analysis.md)
- [验证报告](worklog/verification-2026-12-22.md)
