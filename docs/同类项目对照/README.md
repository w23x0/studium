# 同类项目对照

这组对照写于 2026-10-01 至 10-05，关注各项目面向谁、怎样组织学习、怎样判断学习效果，以及依据来自哪里。

## 10-05 与 Studium 当时方案的比较

| 不同点 | 别人通常怎么做 | Studium 当时的设想 | 出处 |
| --- | --- | --- | --- |
| 学习结构在哪 | 通用聊天 / 工具循环 + 学习插件（DeepTutor、WeSmartFlow、ai-learning-support-test） | 闭环、证据、知识面进到系统本身 | `01` §6、`02`、`03` §6 |
| 判什么 | 判做题、算答对率或掌握概率（Math Academy、ALEKS、Cognitive Tutor、对话知识追踪） | 判理解：靠所选出发点把新点理解到目标层次 | `04`、`05`、`06`、`07` |
| 谁来判、认什么 | 辅导者自判（DeepTutor）、权重公式（WeSmartFlow）、词语相似度（AutoTutor） | 与教学隔离的守卫判，只认学习者自己的输出；讲过的部分检验更严 | `01`、`02`、`06` 1.1 |
| 一个点怎么学 | 一个点一组前置，状态只记“会 / 不会”（Math Academy、ALEKS） | 一个点可从不同出发点学，理解不同；记下用了哪组出发点 | `04`、`05` 1.1 |
| 路线 | 学前定好的课程图或固定课程 | 按学习者知识面在学中长出，以书本路径为基准 | `01` §6、`05` 2.1b |
| 价值在哪 | 单次辅导做好（LearnLM、Khanmigo、哈佛物理 RCT） | 单次不差于通用模型 + 教材，价值放在跨闭环：记得学到哪、会了什么、下一段走哪、连上了什么 | `06` 1.2、`08` |
| 任务与学习 | 学习长在真实任务里，需要时才拉引导（Matuschak） | 知识结构为先，真实工程作迁移检验 | `09` |
| 给谁用 | 课堂配套、教师 / 家长端（ALEKS、Cognitive Tutor） | 使用者 = 学习者本人，不做账号 / 家长 / 教师 / 班级 | `01` §6、`05`、`06` |
| 角色扮演 | 虚拟同学、多身份 agent 课堂（Betty's Brain、OpenMAIC） | 不做角色扮演（“不做多身份 agent”在 #16 重审中） | `07` 1.1 |

## 对照过的项目

### 已看

| # | 项目 | 类别 | 为什么看 | 状态 | 文件 |
| --- | --- | --- | --- | --- | --- |
| 1 | [DeepTutor](https://github.com/HKUDS/DeepTutor) | 开源 | 规模最大、离我们最近；掌握门、学习路径、模式切换；概念掌握由 tutor 自判（我们是独立守卫） | ✅ 10-01 | `01-DeepTutor.md` |
| 8 | [WeSmartFlow](https://github.com/Tencent/WeSmartFlow)（腾讯） | 开源 | 通用 ReAct + 学习工具；掌握度从 agent 自写 0–1 数转向存证据（权重公式判）；只看学习核心，产品生态不看 | ✅ 10-01 | `02-WeSmartFlow.md` |
| 9 | [ai-learning-support-test](https://github.com/69420pm/ai-learning-support-test) | 开源（个人） | 反认知外包、偏应试；核实后是通用工具循环 + LLM 概念图，学习者侧未做；反例 | ✅ 10-01 | `03-ai-learning-support-test.md` |
| A | Math Academy | 无代码（书 + 文章） | 知识图谱驱动的数学自学；程序全控、只判做题；FIRe 复习沿包含图传导 | ✅ 10-02 | `04-MathAcademy.md` |
| B | ALEKS / 知识空间理论 | 无代码（论文 + 技术说明） | 一个点可有几组前置（子句）；题型粒度不适合 M08，细粒度放在路径上；关系种类由消费者定义；系统学了理论要点与前沿 | ✅ 10-02 | `05-ALEKS-知识空间理论.md` |

| C | 经典 ITS 谱系：Cognitive Tutor / MATHia · AutoTutor · VanLehn 2011 | 论文（子代理读原文） | AutoTutor-2 起只认学生自己说出的要点，守卫已同；讲过的步检验要提到很高（Bloom 2σ 大头来自过关线）；对话只在材料略高于学习者水平时胜过读书；自出测验大幅高估 | ✅ 10-05 | `06-经典ITS谱系.md` |
| D | Betty's Brain · 对话知识追踪 | agent 凭已知 | 没有可借的：角色扮演不取；对话知识追踪是答对率路线 | ✅ 10-05 | `07-讲解与对话判学会.md` |
| E | LearnLM · Eedi × DeepMind · 哈佛物理 RCT · Khanmigo | agent 凭已知 | 没有可借的：都是强模型 + 提示词 + 材料的单次辅导 | ✅ 10-05 | `08-大模型原生辅导.md` |
| F | Matuschak《How Might We Learn?》 | agent 凭已知 | 没有可借的；方向不同（任务为先 vs 知识结构为先） | ✅ 10-05 | `09-Matuschak-方向.md` |

C–F 于 10-05 在一个会话里看完：只有 C 派子代理调研，D–F 由 agent 凭已知先自判有没有新东西再讲（产品负责人：能找出的有意义的东西不多了）。

### 未看

| 项目 | 为什么不看 |
| --- | --- |
| G [OpenMAIC](https://github.com/THU-MAIC/OpenMAIC)（清华多身份 agent 课堂） | 10-05 跳过：就是产品负责人难以接受的角色扮演（`07` 1.1）；原计划只作“不做多身份 agent”的反面参照 |

备选：OATutor（开源经典 ITS，BKT 端）。

剔除（不符合“成熟代表或最新前沿、有技术材料”）：CogniFlow、mastery-tutor（小项目）；MIT open-learning-ai-tutor（仓库无架构材料，最多读论文 arXiv 2410.03781）；OpenAI Study Mode、Anthropic 学习模式（只有产品页 / 提示词，一句“提示词路线”带过）；`../agent框架学习/03` §2 的其余小项目。
