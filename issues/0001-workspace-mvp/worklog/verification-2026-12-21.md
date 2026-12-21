# 验证报告：simple-workspace MVP 与通用 worktree adopt

- **结论**：通过。issue 0001 的 MVP 主流程、通用 adopt、四状态生命周期和已复现的审查边界均有自动化或真实 Git E2E 证据。
- **时间**：2026-12-21 18:22 CST
- **范围来源**：issue 0001 + 用户确认的“适配任意已有 linked worktree”方向。
- **验证方式**：Node 内置测试套件、真实临时 Git 仓库 CLI 驱动、隔离 npm 安装与 symlink 入口、docs skill 校验。

## 环境指纹

| 项 | 值 |
|---|---|
| OS | macOS arm64 |
| 运行时与工具 | Node.js v24.3.0，npm 11.4.2，Git 2.56.0 |
| 仓库 | simple-workspace @ `804741b`，分支 `feat/workspace-mvp`，工作树包含本 issue 的未提交改动 |
| 启动命令 | `node src/cli.ts` 或 npm 安装后的 `sw` |
| 就绪判据 | `sw --version` 输出 `0.1.0`，`sw --help` 列出全部命令 |

## 验证矩阵

| # | 用户动作 | 期望终态 | 实测 | 证据 | 结果 |
|---|---|---|---|---|---|
 | 1 | 运行 `npm test` | 全部测试通过 | 45/45 pass，0 fail | [01-npm-test.txt](evidence/01-npm-test.txt) | 通过 |
 | 2 | 直接运行 CLI help/version | 正确输出命令与版本 | help 包含 adopt，version 为 0.1.0 | [02-cli-entry.txt](evidence/02-cli-entry.txt) | 通过 |
 | 3 | 通过 npm 安装和 symlink 执行 `sw` | 与直接执行一致 | 隔离全局安装和 symlink 均输出 0.1.0 | [02-cli-entry.txt](evidence/02-cli-entry.txt) | 通过 |
 | 4 | 在 linked worktree 子目录 adopt，再 lazy clone、start、status、done | primary 外置、子仓库加入、状态显式转换 | 全流程 exit 0，布局与分支符合契约 | [03-adopt-e2e.txt](evidence/03-adopt-e2e.txt) | 通过 |
 | 5 | 校验 issue 与设计文档 | 字段、链接、索引一致 | 五份受管文档 valid，索引 up to date | [04-docs-validation.txt](evidence/04-docs-validation.txt) | 通过 |
 | 6 | 负样本与边界 | 拒绝且不丢数据 | 非法转换、重复创建、clone 失败、symlink、权限、ref 碰撞、崩溃窗口、回滚路径均由测试覆盖 | [01-npm-test.txt](evidence/01-npm-test.txt) | 通过 |

## 外部系统

| 系统 | 类型 | 可达入口 | 需要权限 | 本次读数 | 交叉来源 | 是否一致 |
|---|---|---|---|---|---|---|
 | 无 | 仅本地 Git 与文件系统 | 本地用户权限 | 不适用 | 不适用 | 不适用 |

## 未验证与风险

- 未实际操作 DSH UI 的 archive cleanup；已用删除 adopted primary 和 dangling symlink 的 E2E 验证 simple-workspace 侧行为。
- MVP 不自动检测 DSH `retainOnArchive`，由 skill 文档提示用户配置。
- 自定义 `GIT_SSH_COMMAND` 原样保留，非交互责任由用户承担。
- Windows 未实测；symlink 入口测试在 Windows 显式 skip。
- 包保持 `private`，当前只承诺直接 `node src/cli.ts` 与 `npm link`。`npm pack` 后安装到 `node_modules` 会触发 Node 24.3 的 TypeScript type stripping 限制；未来发布 npm 包时需要 JS 构建产物或运行包装。

## 复现

```bash
npm test
node src/cli.ts --help
node src/cli.ts --version
for f in src/*.ts test/*.ts; do node --check "$f"; done
node --experimental-strip-types <docs-skill>/validate-doc.ts issue issues/0001-workspace-mvp/issue.md
node --experimental-strip-types <docs-skill>/sync-index.ts --check
git diff --check
```

真实 adopt E2E 使用临时主仓库、临时 api 仓库和一个 linked worktree，从 worktree 子目录执行 `sw adopt --name auth`，再依次执行 `clone/start/status/done`。

## 附件

- [01-npm-test.txt](evidence/01-npm-test.txt) — 45 项测试结果。
- [02-cli-entry.txt](evidence/02-cli-entry.txt) — 直接执行、npm 安装与 symlink 入口结果。
- [03-adopt-e2e.txt](evidence/03-adopt-e2e.txt) — 真实 adopt 多仓库工作流结果。
- [04-docs-validation.txt](evidence/04-docs-validation.txt) — 受管文档与索引校验结果。
