# 测试金字塔重构验证报告

## 环境

- 日期：2026-12-22
- 系统：macOS 27.0.1（26A434）
- Node.js：v24.3.0
- npm：11.4.2
- 基线提交：`3b0c08e53a01f4390c8ac818e12f5633d4c12146`

## 分层结果

| 层级 | 文件数 | 测试数 | 耗时 | 结果 |
|---|---:|---:|---:|---|
| unit | 6 | 34 | 0.16s | 通过 |
| integration | 8 | 63 | 9.43s | 通过 |
| E2E | 1 | 10 | 14.30s | 通过 |

## 验收命令

| 命令 | 结果 |
|---|---|
| `npm run test:unit` | 34/34 通过 |
| `npm run test:integration` | 63/63 通过 |
| `npm run test:e2e` | 10/10 通过 |
| `npm run check` | format、lint、typecheck、三层测试全部通过 |
| `git diff --check` | 通过 |

## 结论

测试套件从 62 个测试重构为 107 个测试。E2E 从 48 个收敛到 10 个，纯函数和组件行为分别由 unit 与 integration 承担。最终覆盖审查发现的安全、权限、路径、CLI adopt 默认行为和 managed view 回滚场景已补回 integration，旧 root 测试已删除，未修改业务源码。
