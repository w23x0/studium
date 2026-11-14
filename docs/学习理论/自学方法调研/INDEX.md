# 自学方法调研索引（数学物理）

> 状态：现行（参考材料索引）。证据的范围与读取程度见各条；产品关联两篇保留为历史提问，不作现行职责。当前取舍从 [学习理论索引](../README.md) 进入。

## META

- 调研范围：数学、物理自学方法
- 证据类型：署名专家建议、同行评议论文、大学课程材料、个人经验报告
- 覆盖语区：英文
- 未覆盖：付费社群、中文社区、非数理领域
- 证据限制：专家建议不等于普适有效；实证研究聚焦通用学习机制而非学科路径

## 文档清单

| 文件 | 字数 | 用途 | 关键标签 |
|------|------|------|----------|
| `01-sources.md` | ~1800 | 来源清单，作者、证据等级、原始链接 | `[SOURCE]` `[EVIDENCE_LEVEL]` `[URL]` |
| `02-methods.md` | ~2700 | 归纳方法论，按主题组织 | `[METHOD]` `[AUTHOR]` `[CLAIM]` |
| `03-evidence.md` | ~2000 | 实证证据，带数字和评级 | `[STUDY]` `[METRIC]` `[LIMITATION]` |
| `04-conflicts.md` | ~1900 | 来源矛盾点 | `[CONFLICT]` `[POSITION_A]` `[POSITION_B]` |
| `05-implications.md` | ~1300 | 与 Studium 模块关联（META 与 § 1–§ 5） | `[MODULE]` `[IMPLICATION]` `[UNRESOLVED]` |
| `05-implications-2.md` | ~1100 | 与 Studium 模块关联（续：§ 6–§ 10：社会性学习、LLM 定位、流畅谈论不懂的东西、未解答问题、不要直接推出的东西） | 同上 |

## 证据等级

```
LEVEL_1: 同行评议论文，已读原文
LEVEL_2: 署名专家建议，已读原文
LEVEL_3: 二手引用，无原文核对
LEVEL_4: 个人经验报告（n=1）
```

## 快速查询

### 按证据等级
- `LEVEL_1`: 03-evidence.md 全部
- `LEVEL_2`: 01-sources.md 物理路线、数学方法、记忆笔记
- `LEVEL_3`: 03-evidence.md § FCI、测验效应
- `LEVEL_4`: 01-sources.md § Scott Young

### 按主题
- **学习阶段模型**: 02-methods.md § 1（Tao 三阶段）
- **顺序依赖**: 02-methods.md § 2（Fowler/Zhou/Hooft）
- **资料质量判据**: 02-methods.md § 3（Zhou 元标准）
- **做题完整流程**: 02-methods.md § 4
- **时间尺度**: 02-methods.md § 6（Zhou 400h）
- **记忆技巧**: 02-methods.md § 7（Nielsen/Woźniak）
- **笔记组织**: 02-methods.md § 8（Matuschak/Vakil）
- **学习伦理**: 02-methods.md § 9（流畅表达 vs 真实理解）

### 按实证效用
- **高效用**: 练习测验、分散练习（03-evidence.md § 1）
- **中效用**: 精细化提问、自我解释、交错练习
- **低效用**: 总结、划线、重读

### 按争议点
- **严格性时机**: 04-conflicts.md § 1（Zhou vs Tao）
- **硬核书时机**: 04-conflicts.md § 2（系统学习 vs 难度校准）
- **教科书充分性**: 04-conflicts.md § 3（Zhou vs Matuschak）
- **记忆训练位置**: 04-conflicts.md § 4（显式卡片 vs 解题内化）
- **LLM 角色**: 04-conflicts.md § 5（共识汇总 vs 深入学习媒介）

### 按 Studium 模块
- **M04**: 05-implications.md § 2（阶段 vs 覆盖诊断）
- **M06/M07**: 05-implications.md § 5（资料质量元标准）
- **M08/M09**: 05-implications.md § 1（多理解侧面）
- **M10**: 05-implications.md § 3（策略证据对齐）
- **M15**: 05-implications.md § 4（时间与专注度）
- **结构性缺口**: 05-implications-2.md § 6（社会性学习）
- **LLM 定位**: 05-implications-2.md § 7
- **无归属问题**: 05-implications-2.md § 8（流畅地谈论自己不懂的东西）
- **未解答问题 / 不要直接推出的**: 05-implications-2.md § 9、§ 10

## 引用规范

格式：`[文件名:章节号:作者:年份]`
示例：`[02-methods.md:§3:Zhou:2025]` 表示方法论主线第三节 Zhou 的元标准

## 更新日志

- 2026-09-09: 初始版本，删除 ME.md 草稿，精简冗余引述
- 2026-10-25: `05-implications.md` 超 400 行，拆为 `05-implications.md`（§ 1–§ 5）与 `05-implications-2.md`（§ 6–§ 10），内容不变
