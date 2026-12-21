# 验证报告：primary symlink 视图与全局 registry

- **结论**：通过。issue 0002 的 primary 视图、全局发现、stale 语义和回滚边界均有自动化或真实 Git E2E 证据。
- **时间**：2026-12-21 19:02 CST
- **范围来源**：issue 0002 + 用户确认的 A 方案和全局 registry。
- **验证方式**：Node 内置测试、真实临时 Git 仓库 CLI 驱动、对抗审查和 docs skill 校验。

## 环境指纹

| 项 | 值 |
|---|---|
| OS | macOS arm64 |
| 运行时与工具 | Node.js v24.3.0，npm 11.4.2，Git 2.56.0 |
| 仓库 | simple-workspace @ `d3ac9d3`，分支 `feat/primary-view-registry`，工作树包含本 issue 的未提交改动 |
| 启动命令 | `node src/cli.ts` |
| 就绪判据 | `sw --help` 包含 `list`，`sw --version` 输出 `0.1.0` |

## 验证矩阵

| # | 用户动作 | 期望终态 | 实测 | 证据 | 结果 |
|---|---|---|---|---|---|
 | 1 | 运行 `npm test` | 全部测试通过 | 61/61 pass，0 fail | [01-npm-test.txt](evidence/01-npm-test.txt) | 通过 |
 | 2 | adopt 后从 primary 访问受管仓库 | `.simple-workspace/repos/api` 可见，primary Git status 干净 | symlink 视图正确，Git status 为空 | [02-view-registry-e2e.txt](evidence/02-view-registry-e2e.txt) | 通过 |
 | 3 | 删除 primary | canonical repos/state 保留 | `git worktree remove` 后 canonical 数据仍存在 | [02-view-registry-e2e.txt](evidence/02-view-registry-e2e.txt) | 通过 |
 | 4 | 在非 Git 目录执行 `sw list --json` | 全局列出 workspace | 返回 adopted workspace，状态来自 sidecar | [02-view-registry-e2e.txt](evidence/02-view-registry-e2e.txt) | 通过 |
 | 5 | sidecar 丢失、损坏或身份不一致 | 返回 stale，不阻塞其他条目 | 测试覆盖 missing/corrupt/identity mismatch | [01-npm-test.txt](evidence/01-npm-test.txt) | 通过 |
 | 6 | adopt 视图补建后 registry 失败 | 精确回滚，无 dangling symlink | 仅保留原 marker/.gitignore，重试成功 | [01-npm-test.txt](evidence/01-npm-test.txt) | 通过 |
 | 7 | 校验 issue 与设计文档 | 字段、链接、索引一致 | 五份受管文档 valid，索引 up to date | [03-docs-validation.txt](evidence/03-docs-validation.txt) | 通过 |

## 外部系统

| 系统 | 类型 | 可达入口 | 需要权限 | 本次读数 | 交叉来源 | 是否一致 |
|---|---|---|---|---|---|---|
 | 无 | 仅本地 Git 与文件系统 | 本地用户权限 | 不适用 | 不适用 | 不适用 |

## 未验证与风险

- 未实际操作 DSH UI archive；已用 `git worktree remove` 模拟 primary 删除。
- Windows 文件 symlink 权限未实测；repos 目录使用 junction。
- registry 为单用户原子写，不提供跨进程写锁。
- 已有 issue 0001 workspace 需重跑 create/adopt 才能补齐 registry 和 primary 视图。

## 复现

```bash
npm test
node src/cli.ts --help
node src/cli.ts list --json
node --experimental-strip-types <docs-skill>/validate-doc.ts issue issues/0002-primary-view-registry/issue.md
node --experimental-strip-types <docs-skill>/sync-index.ts --check
git diff --check
```

真实 E2E 使用临时主仓库、api 仓库和 linked worktree，从 worktree 内 adopt/clone，检查 primary 视图与 Git status，再从非 Git 目录执行 list，最后删除 primary 并验证 canonical 数据保留。

## 附件

- [01-npm-test.txt](evidence/01-npm-test.txt) — 61 项测试结果。
- [02-view-registry-e2e.txt](evidence/02-view-registry-e2e.txt) — primary 视图与 registry 真实工作流。
- [03-docs-validation.txt](evidence/03-docs-validation.txt) — 受管文档与索引校验。
