---
title: "消除 Zed 报警并建立静态检查基线"
created: "2026-12-22"
---
# 人类意图：消除 Zed 报警并建立静态检查基线

## 原话

> zed 打开该仓库有很多红色波浪线报警啊，我们得建立下 lint/formatter/type checker 之类的建设

## 背景

在 Zed 中打开仓库时出现大量红色波浪线，需要补齐静态检查与格式化基础。

## 目标

建立 lint、formatter、type checker 的可重复执行入口，并消除无效编辑器报警。

## 约束

保持现有 CLI 行为不变，不引入运行时依赖。

## 非目标

不重构业务代码，不修改 manifest schema、状态机或 CLI 契约。

## 参考

- [issue.md](issue.md)
