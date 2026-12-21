# Built-in agent skills

这里存放 simple-workspace 内置的常见工作流 skill。

每个 skill 使用独立目录，并包含自己的 `SKILL.md`。skill 应覆盖简单、可复用的工作流，例如：

- 创建 workspace。
- 汇总多个仓库的状态。
- 标记 workspace 完成或暂停。
- 生成清理前检查报告。

具体 skill 在 CLI 与状态机契约稳定后再实现。
