# Studium

Studium 是一个自学系统：产品负责人自己拿它学大学数理与工程。设计在 `docs/设计/`（从 `00-定位与原则.md` 读起），原型代码在 `原型/`（写代码先读 `原型/CLAUDE.md`）。产品负责人多用语音输入，消息里会有同音错词。

## 文件

| 路径 | 内容 |
| --- | --- |
| `任务线路.md` | 现在在做什么（§1） |
| `docs/设计/` | 现行设计 |
| `定稿记录.md` | 定下的设计结论，一行一条 |
| `想法池.md` | 零碎想法，不作依据 |
| `会话记录/` | 每个会话一页，`<开始日期>-<话题>/README.md` |
| `移出的规矩.md` | 11-26 从本文件移出的旧规矩，待审，不作依据 |
| `docs/` 其余目录 | 参考材料（学习理论、调研、同类项目、agent 框架笔记），不作结论 |
| `原型/` | 原型代码 |
| `书库处理/` | PDF 转 Markdown 的代码 |
| `.agents/skills/` | 技能：`wrap-up` 收尾、`web-access` 浏览器、`research-sources` 论文与代码取料 |
| `~/studium-sessions/对话/` | 对话原文（私有仓库） |

## 提交

- 提交信息用英文，格式 `type(scope): description`（type：feat / fix / refactor / docs / chore）。
- 不自动 `git push`，他要求时再推。云端会话推到 `claude/*` 分支后自己开 PR 合进 `main`。
- Claude Code 的记忆功能关着；跨会话要记的写进本文件。
