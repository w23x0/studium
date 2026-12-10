# 原型 · 写代码的地图

> 目前没有现行设计：12-07 的设计文档已撤下，现在的代码和提示词是按它写的，不代表设计（见 `../docs/设计/README.md`）。界面安排读 `界面说明.md`。核对某次表现要看当时运行的版本。
> 这页只写现在的样子。某样东西是怎么来的、为什么，查 `更新记录.md` 和 `git log`（块页面及主对话协调层重构前快照在标签 `archive/原型重构前-12-07`）。

> 2026-12-07 起合拢为**两级纯确定性容器（全局层 + 项目主页）+ 单一通用单栏学习讨论串（`page: 'linear'`）**：移除主对话 AI 协调者、跨串传话与块页面底座；结构图用内联 Mermaid，定量图由沙盒 Python 生成、模型 `Read` 自看像素后按轮固化快照；新串创建、拆新串（`spawn`）与不重编前缀行号的热分叉（`fork`）100% 由界面确定性触发；讨论串自然冷却后后台增量 `fork` 提炼常驻时序条件账本。旧版学习对话与旧主对话原样只读保留。

## 开发说明

- `npm run check` 检查类型、lint 和格式，CI 也运行这条命令。
- 模型 SDK 只能在 `src/core/model/` 的适配器里引用；界面与核心只经 `src/shared/` 相通。
- 正本 JSONL 只追加：不写改旧行、删行、重排的代码；格式升级只产出新文件或派生层。记录类型只能加，不改旧字段的意思。
- 读到不认的旧类型就跳过，不抛异常，文件不动。
- 工具名和参数名只能用英文（中文会被接口拒绝）；给模型看的说明可以用中文。
- 使用者能感觉到的改动记在 `更新记录.md`（见「正式使用中」）。

## 会话种类

名单在 `src/shared/records.ts` 的 `CONVERSATION_KINDS`。提示词在 `src/core/prompts/`：

- `main` 项目容器账本（历史兼容名）：一个项目一份正本，仅由确定性程序记录项目标题、项目说明修订、资料变更、绑定的外部工程目录与讨论串删除记录；**不再运行 AI 主对话会话**。2026-12-07 之前的旧主对话消息在 `#/p/<项目>/legacy` 只读查看。
- `loop` 通用学习讨论串（`loop.md`）：唯一前台交互会话，新开一律标 `page: 'linear'`（单栏原生 Markdown + KaTeX + 内联 Mermaid + 冻结定量图）；在沙盒里跑、预置离线科学绘图库（`matplotlib` / `numpy` / `scipy` / `sympy`）、可联网检索；不设人工结束按钮，随时走开或接着说。旧版非 `linear` 讨论串只读展示消息并支持从任意消息拆新串继续。
- `import` 导入处理（`import.md`）：上传的静态资料含非纯文字文件（如 PDF）、外部学习记录要写说明或归属待判时，程序在后台独立沙盒中启动；界面不显示。
- 冷却增量提炼（`memory.md`）：不是独立会话种类。单栏讨论串静置满自然冷却阈值且水位线后有实质交流时，程序从该串最新续接凭据无损分叉（`fork: true, ephemeral: true`，冻结同系统提示与工具定义保缓存，写草稿 `记忆草稿/提交.json`），支持 `noop` 零写入推进水位线或更新双命名时序条件账本；提炼途中学习者发话立即中断让路（见 `src/core/memory/tidy.ts`）。
- 更早退役的种类（`talk` `guard` `nav` `state` `pedagogy` `retrieve` `output` `find` `editor`）正本留在磁盘，索引跳过、界面不列。

## 代码在哪

- `src/shared/`：正本记录类型 `records.ts`；核心↔界面协议 `protocol.ts` `protocol-learned.ts` `protocol-workspace.ts` `protocol-images.ts` `protocol-drive.ts`；单栏判定与划词引用前缀 `quotes.ts`；资料出处 `citation.ts`；讨论串归属与分组 `threads.ts`；可见活动时间 `session-activity.ts`；左栏 `sidebar.ts`；时间 `time.ts`；用量 `usage.ts`。
- `src/core/main.ts` 读环境变量起服务；`src/core/app.ts` 组装：数据目录锁与升级 → SQLite 派生索引 → 静态资料层 → Studium + Hub → 本地 HTTP/SSE 服务。
- `src/core/hub.ts`：单会话串行队列、SSE 广播、续接与热分叉（末尾分叉直接 `fork: true` 复用母串凭据，中段分叉或切模型按母串原坐标重建前缀）、系统提示词首轮字节级冻结、每轮正文引用沙盒定量图按 SHA-256 固化快照（`snapshots/`）。
- `src/core/studium.ts`：确定性项目主页聚合、新讨论串创建（项目直开 / 随手快问 / `spawn` 拆新串 / `fork` 热分叉 / `engLogOrigin` 工程日志开串）、快问归入项目（`assignThread`）、首轮冻结 `# 开场底座` 与跨轮尾部 `turn_context` 水位线投递、单栏讨论串薄工具集（`read_slice` 一跳双边切片、`route_note` 稀疏路标、`update_instructions` 持久说明更新及界面一键撤销 `undoInstructions`、`set_title`、静态资料只读检索）、导入会话工具。
- `src/core/engineering.ts`：项目显式绑定本机外部工程目录路径校验（限家目录、禁密钥目录）、敏感文件扫描（供 `denyRead` 屏蔽 `.env*`/私钥）、`engineering-log.jsonl` 1-based 行解析与 `source_ref` 安全片段读取。
- `src/core/global-instructions.ts`：全局个人说明只追加存储（`<数据>/global-instructions.jsonl`）与乐观锁版本（`rev`）。
- `src/core/sandbox.ts`：沙盒装配。学习讨论串 = 私有可写工作区（预置 `.matplotlib/matplotlibrc` 中文字体与无头后端）+ `只读/`（每轮刷新：本次对话原文、常驻账本、全局与项目说明、本项目讨论串全表、静态资料、只读外部工程目录、历轮冻结图快照、发话附图原件），叠加 `denyRead` 屏蔽密钥与数据目录本身。
- `src/core/memory/`：常驻时序条件账本。`store.ts` 单写者维护 `<数据>/memory/log.jsonl`（`ledger_batch` 双栏条目 + 1–3 行条件电报、`ledger_noop` 零改动水位线，兼容旧 `memory_batch` 只读展示）并写出 `当前/账本.md`；`tidy.ts` 自然冷却定时扫描、无损 `fork` 提炼与归因红线机械门禁（`独立用出` / `强提示算出` 必须命中学习者发言行或 `origin === "human_proposed"` 的工程决策；`agent_proposed_human_approved` 与未核实的硬件 `observation` 严禁冒充掌握度证据）。
- `src/core/knowledge/`：`materials.ts` 静态资料统一存放与按归属授权；`search.ts` 全文检索；`chat-export.ts` 外部对话导出转 Markdown。
- `src/core/http/`：本地服务 `server.ts`（只绑 `127.0.0.1`，口令鉴权、gzip 压缩、快照长缓存）、资料与对话全文查找 `workspace-routes.ts`、模型设置 `model-routes.ts`、左栏 `sidebar-routes.ts`、驱动接口 `drive-routes.ts`。
- `src/ui/`：React + Vite + assistant-ui（桌面左栏 + 窄屏手机外壳 `components/mobile/`）。确定性项目主页 `components/project/project-home.tsx`；通用单栏讨论串 `components/learn/learn-page.tsx` + `components/assistant-ui/thread.tsx`；Markdown + KaTeX + 内联 Mermaid + 冻结定量图灯箱 `components/assistant-ui/markdown-text.tsx`；全局与项目说明页 `components/project/instructions-page.tsx`；旧主对话只读归档 `components/conversation.tsx`；消息时间线纯函数转换 `thread-model.ts`；路由 `route.ts`。
- `scripts/`：`check.mjs`（类型 + lint + 格式）、`drive.ts` + `scripts/drive/`（隔离副本驱动与增量提炼触发）、`review.mjs`（独立只读代码审查）、`context.mjs`（会话上下文导出）、`screenshot.mjs`、`backup.mjs`。

## 正本记录

每个会话一个 `var/sessions/<会话 id>.jsonl`，一行一条，1-based 行号即全局唯一物理引用地址（只追加、不改写、不重排）。核心记录契约见 `src/shared/records.ts`：

- **派生谱系与不重编契约**：`session_opened.spawnedFrom` 记录拆新串母串与行号；`session_opened.forkedFrom` 记录热分叉母串与行号，**绝不在子串 JSONL 中复制重编母串前 `k` 行**，读取与渲染时保留 `母串id:L行号` 原坐标；`session_opened.engLogOrigin` 记录从哪条外部工程日志开串；`thread_assigned` 记录快问串事后归入哪个项目（原 `sessionId` 与行号不变）。
- **前缀冻结与尾部水位线（`turn_context`）**：新串首轮一次性装配 `# 开场底座`，冻结在首轮前缀中；后续轮次只将发生变化的全局/项目说明 `rev`、直接子串（严格 1 跳）新增路标、快问归入项目提示、外部 `engineering-log.jsonl` 新行追加在当轮输入尾部，正常跑完后追加 `deliveredContext` 回执固化水位线。
- **按轮冻结图片快照（`assistant_message.snapshots`）**：每轮回复落盘时，程序扫描正文引用的工作区相对图片（如 `plots/ring.png`），按 SHA-256 拷入 `snapshots/<sha256>.<ext>` 并记入记录，前端与 `read_slice` 始终读取不可变快照，后续同名重绘不污染历史画面。
- **讨论串内轻量留痕**：`route_note` 记本串稀疏中性路标；`instructions_updated` 记模型按学习者明示要求对全局/项目说明的修改（含 `prevText` 供一键撤销）；`memory_tidied` 记后台冷却增量提炼覆盖行号（`throughLine`）与结果（`updated` / `noop`）。
- 磁盘上历史退役事件（如 `page_ops`、`page_applied`、`component_action`、`loop_ended`、`thread_message` 等）保持原文件不动，读取侧安全兼容或跳过。

## 存放处

`<数据>` = `STUDIUM_DATA`，默认 `原型/var/`：

- `sessions/` 会话正本；`index.sqlite` 派生索引（删掉自动重建）；`token` 访问口令；`data-version` 数据目录版本（当前 `5`）。
- `global-instructions.jsonl`：全局个人说明正本。
- `snapshots/<sha256>.<ext>`：按轮固化的沙盒定量图快照。
- `资料/<资料 id>/`：`source.json` · `原件/` · `正文/` · `mineru/`。
- `attachments/<学习 id>/<图片 id>/`：学习者发话附图原件与元信息。
- `projects/<项目 id>/上传/<上传 id>/`：上传原文件；`learned/imports.jsonl`：外部学习记录指针。
- `sandbox/<学习 id>/工作区`、`只读`（含外部工程只读符号链接与说明）。
- `ui/sidebar.jsonl`：左栏置顶、隐藏与重命名记录。
- `memory/`：`log.jsonl` 常驻账本正本（`ledger_batch` / `ledger_noop` / 历史 `memory_batch`）；`当前/账本.md`（及历史 `认识/` 只读归档）；`整理/<tidy-id>.jsonl` 每次增量提炼日志；`草稿/` 临时目录。

## 命令与环境

- `npm start` 构建界面（`dist/`）并启动核心 · `npm run dev` 热重载核心（界面另开 `npx vite`）· `npm run check` · `npm run review [-- --dry-run]` · `npm run backup` · `npm run drive -- …`（见 `驱动.md`）· `npm run screenshot -- <地址> <图.png> [--dark] [--width=…] [--full]` · `npm run context -- <会话 id>`。
- 环境变量：`STUDIUM_CLAUDE_MODEL` · `STUDIUM_PROFILES` · `STUDIUM_DATA` · `STUDIUM_PORT`（默认 4317）· `STUDIUM_PUBLIC_HOSTS` · `STUDIUM_TOKEN` · `MINERU_TOKEN` · `STUDIUM_TIDY_COOLDOWN_MS`（自然冷却毫秒数，默认 2 小时）· `STUDIUM_FORK_RESUME_BEFORE` · `STUDIUM_DIST`。
- 运行依赖：Node >= 22、Linux `bubblewrap` + `socat`、Python 3（含 `matplotlib` / `numpy` / `scipy` / `sympy` 与 Noto CJK 字体，供沙盒离线科学绘图）；PDF 转换可选配 `MINERU_TOKEN` 与 `pdfinfo`。

## 正式使用中

本机服务使用学习者的正式数据，更新时须保留已有记录。

- 核心由用户级 systemd 运行（`~/.config/systemd/user/studium.service`，环境变量在 `~/.config/studium.env`）；日志看 `journalctl --user -u studium`；不要与正式服务抢同一 `STUDIUM_DATA` 锁。
- 更新部署：先 `npm run backup`（若升 `DATA_VERSION`，启动时也会自动整份备份到 `<数据>-备份/`）→ `systemctl --user restart studium`。
- 使用者能感觉到的改动在 `更新记录.md` 最上面加一行。
