# 静态检查建设工作日志

## 2026-12-22

- 用户反馈 Zed 打开仓库出现大量红色波浪线。
- 现状审计确认仓库没有 `tsconfig.json`、ESLint、Prettier 或开发依赖，`npm ls` 为空。
- `npm test` 基线通过，61 个测试全部成功。
- 直接运行严格 TypeScript 检查失败，当前环境找不到 `@types/node`。
- 已建立 issue 0003，开始补齐静态检查配置与脚本。
- 方案 A 采用 TypeScript `strict`、ESLint recommended 加少量类型感知规则、Prettier。方案 B 额外开启 `noUncheckedIndexedAccess` 与完整 `recommendedTypeChecked`。
- 选择方案 A。审计显示方案 B 会在测试数组与 JSON 断言处增加约 36 处告警，当前改动会变成大规模非空断言或 helper 重构，超出静态检查建设范围。
- 严格基线需要修复 4 处现有问题：`src/cli.ts` 的 `text` definite assignment、`src/workspace.ts` 的 `previousStatus` 字面量推断、`src/primary-view.ts` 的未使用变量、`test/e2e.test.ts` 的 `TEST_ENV` 类型。
- 实现已委派给独立子任务，写入范围限定为工具配置、npm scripts、README 和上述最小修复。主任务负责审查 diff 与验证结果。
- 验证环境记录为 macOS 27.0.1（26A434）、Node.js v24.3.0、npm 11.4.2、Zed 1.33.0，基线提交 `f8e5d2b3312a0f4f955df8fc68558c98a3a8345f`。
- 主任务审查发现 Git ref 正则在一次 lint 修复中失去语义等价性，已恢复原正则并新增表驱动回归测试。
- 主任务重新执行 `npm ci` 与 `npm run check`，format、lint、typecheck 和 62 个测试全部通过。`npm ls --omit=dev` 确认没有运行时依赖。
- 注释审查将正则 lint 豁免收窄到 `no-control-regex`。字符类中的 `[` 无需转义，移除 `\[` 中的反斜杠后 ASCII 0–127 的匹配结果一致。
- 收窄后重新运行 `npm run check`，format、lint、typecheck 和 62 个测试再次全部通过；`eslint --no-inline-config` 确认没有残留的 `no-useless-escape`。
