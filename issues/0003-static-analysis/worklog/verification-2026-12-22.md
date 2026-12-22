# 静态检查基线验证报告

## 环境

- 日期：2026-12-22
- 系统：macOS 27.0.1（26A434）
- Node.js：v24.3.0
- npm：11.4.2
- Zed：1.33.0
- 基线提交：`f8e5d2b3312a0f4f955df8fc68558c98a3a8345f`

## 验收命令

| 命令 | 结果 |
|---|---|
| `npm ci` | 通过，exit 0，added 100 packages，0 vulnerabilities |
| `npm run format:check` | 通过，exit 0 |
| `npm run lint` | 通过，exit 0 |
| `npm run typecheck` | 通过，exit 0 |
| `npm test` | 通过，62 tests / 62 pass / 0 fail |
| `npm run check` | 通过，format:check、lint、typecheck、test 全链 exit 0 |
| `npm ls --omit=dev` | 通过，根包无 runtime dependencies |
| issue 文档校验 | 通过，`validate-doc.ts` 与 `sync-index.ts --check` 均 exit 0 |
| `git diff --check` | 通过，exit 0 |
| 注释与 lint 抑制审查 | 通过，正则豁免已收窄到 `no-control-regex` |

## 结论

通过。TypeScript、ESLint、Prettier 和测试均可在干净安装后重复执行。Zed 的 TypeScript 语言服务器读取同一 `tsconfig.json` 与本地 `@types/node`，缺少项目配置和 Node 类型导致的无效报警已消除。

未启用 `noUncheckedIndexedAccess` 与完整 `recommendedTypeChecked`，避免本次静态检查建设扩大为测试 helper 重构。
