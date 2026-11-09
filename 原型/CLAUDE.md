# 原型 · 写代码的地图

> 在 `原型/` 里写代码时读这页。产品结论以 `../docs/设计/` 为准，选型以 `../docs/设计/实现选型.md` 为准；进度看 `工单/README.md`；界面怎么摆以 `界面说明.md` 为准。
> 这页只写现在的样子。某样东西是哪张工单加的、为什么，查 `工单/`、`更新记录.md`、`提示词记录.md` 和 `git log`；标“试验中”的是还在等真用的。

## 规矩

- 改完跑 `npm run check`（类型 · lint · 格式；CI 和 Stop hook 跑同一条），不过不算完。不写自动测试、不用假模型、不另做验证（见根目录 `CLAUDE.md`）。
- 模型 SDK 只能在 `src/core/model/` 的适配器里引用；界面与核心只经 `src/shared/` 相通。
- 正本 JSONL 只追加：不写改旧行、删行、重排的代码；格式升级只产出新文件或派生层。记录类型只能加，不改旧字段的意思。
- 读到不认的旧类型就跳过，不抛异常，文件不动。
- 不写空 catch、不吞异常；确实要忽略的写明理由。
- 工具名和参数名只能用英文（中文会被接口拒绝）；给模型看的说明可以用中文。
- 改提示词（`src/core/prompts/`）每次记 `提示词记录.md`；使用者能感觉到的改动记 `更新记录.md`（见「正式使用中」）。

## 会话种类

名单在 `src/shared/records.ts` 的 `CONVERSATION_KINDS`（提示词装载、`STUDIUM_PROFILES` 的键都从它取）。提示词在 `src/core/prompts/`：`project.md` 是各对话的分工，`main` `loop` 用 `{{项目}}` 接（`app.ts` 装载时替换）。

- `main` 主对话（`main.md`）：一个项目一条，学习者在这里说话；开讨论串、给讨论串发话（照 Claude 项目的协调者）；不读本机、不给内置工具、不在沙盒里跑。
- `loop` 学习对话（`loop.md`，`{{页面}}` 接 `loop-stream.md`）：主对话 `start_thread` 开，讨论串都是它；自己读记录，开场只定从哪接（试验中）；在沙盒里跑、能联网；`close_thread` 或学习者在讨论串栏点结束，结束后再说话就重开。
- `import` 导入处理（`import.md`）：导入的原件里有非纯文字文件、学过的要写总结、上传归哪边拿不准时，程序在后台开；判归哪边、归谁；界面不显示。
- 旧种类（`talk` `guard` `nav` `state` `pedagogy` `retrieve` `output` `find` `editor`）的正本留在磁盘，索引跳过、界面不列；只有 `talk`（旧谈方向，里面有学习者的长期想法）模型还读（`src/core/goal.ts`）。

## 代码在哪

- `src/shared/`：正本类型 `records.ts`；核心↔界面协议 `protocol.ts` `protocol-learned.ts`；出处 `citation.ts`；学习页从正本算 `stream-page.ts`（核心与界面共用的纯函数）；讨论串分组与结束没有 `threads.ts`；组件 `screen.ts`；左栏 `sidebar.ts`；时间 `time.ts`；用量类型 `usage.ts`。
- `src/core/main.ts` 读环境变量起服务；`src/core/app.ts` 组装：数据目录锁 → 派生索引 → 知识层 → Studium + Hub → 本地服务。
- `src/core/hub.ts`：会话管理：一次一轮、事件推送、重启后按正本里的续接凭据接上；会话之间发话 `hub.message`（马上返回，对方这一轮跑完回的话送回发话方）。
- `src/core/studium.ts`：各会话的系统提示与工具：主对话管讨论串的一套（开、发话、读、列、改名、结束 / 重开、改自己上一条、表情）、讨论串之间互读互发、`close_thread` / `endThread`、学习对话的 `tidy_message` 与页面工具、导入会话的判归与 mineru；删除讨论串、停止、改最后一句。
- `src/core/model/`：模型接口 `port.ts`（含可选的订阅额度 `quota()`）；适配器 `claude-agent-sdk.ts`、`codex-app-server.ts`；`profiles.ts` 按会话种类配模型与强度；`sandbox-paths.ts`。
- `src/core/page/`：学习页：`store.ts` 组件的块与清单按指纹存；`screens.ts` 学习者在组件上的操作、组件报错、试跑、每轮附给学习对话的事；`stream-tools.ts` 页面工具（`read_page` `edit_page` `move_on_page` `remove_from_page` `bring_back` `put_component`）。文字里 `[[组件:名字]]` 嵌组件。
- `src/core/sandbox.ts`：沙盒。学习对话 = 工作区（它自己的草稿）+ 只读区（每轮刷新，摆法见 `RO`：说明、本次对话、学过的记录、主对话、跨次记录、项目说明、资料目录；旧数据有才放谈方向）；导入会话 = 只读原件 + 可写正文、不联网；`denyRead` 挡存密钥的位置。
- `src/core/cross-notes.ts`：跨次记录（试验中）：`note_down` 的核对，与给模型看的清单。
- `src/core/learned.ts`：学过的记录与外部导入指针。`src/core/goal.ts`：旧谈方向留下的方向目标与原文（模型还读）。
- `src/core/knowledge/`：`materials.ts` 资料存一处、每份带归属，读原文都经它；`search.ts` 全文检索；`chat-export.ts` 别处 AI 对话导出 → 逐条 md。
- `src/core/uploads.ts`：上传与分流（按扩展名放、标待判，导入会话判归哪边，记 `upload_routed`；主对话的 `import_local` 也走这里）。`src/core/sources.ts`：原文与出处核对。
- `src/core/usage.ts`：使用情况面板（四类 token 从正本现算）。`src/core/transcript.ts`：对话原文渲染（带行号）。`src/core/sidebar.ts`：左栏存放。
- `src/core/index/`：派生索引（SQLite），删掉可从正本重建。`src/core/log/`：正本读写（一个写者、只追加、fsync）、数据目录锁与版本 `data-dir.ts`。
- `src/core/http/`：本地服务，只绑 127.0.0.1（手机经 `tailscale serve` 进来，Host 认 `*.ts.net`）、口令、HTTP 命令 + SSE 事件。
- `src/ui/`：React + Vite + assistant-ui。学习页 `components/learn/stream-page.tsx`；右栏讨论串 `threads-panel.tsx`；资料与出处 `components/evidence/`、`components/sources/`；额度与用量 `components/usage/`；过程记录 `process-model.ts`；可单测的纯转换 `thread-model.ts`；`route.ts` `layout.ts` `theme.ts` `files.ts`。
- `scripts/`：检查、hooks、独立审查、备份、截图。`工单/`：工单与进度。`dist/`：构建产物，不进 git。

## 正本记录

每个会话一个 `var/sessions/<会话 id>.jsonl`，一行一条；行号就是引用地址（`cited`、`cross_note` 的出处靠它），所以只追加、不改写、不挪动。类型以 `src/shared/records.ts` 为准，容易弄错的：

- `thread_message.attached`：程序附给模型、不算对话原文的内容（开场的沙盒说明、项目说明、跨次记录、上次学习的整份原文），发给模型时排在学习者这次的话前面（试验中）；渲染原文、给别的对话看时都不带。没有 `attached` 的旧行，附的内容拼在 text 末尾，渲染时去掉。
- `turn_context`：这一轮输入前附上的事，有才记（停止 / 删讨论串、主对话新接上时的“现在几点 + 最近的消息”、攒着的组件操作）；`forLine` 指那轮输入。
- `turn_failed`：服务交回的报错记在 `notice`，不记成 `assistant_message`。
- `context_opened` = 当时实际给的系统提示词与工具；`context_used` = 每轮跑完时上下文多大、输出多少；`model_raw` = 适配层的原始消息（含思考概要）；`model_session` = 续接凭据。
- `message_tidied`（试验中）：学习对话对学习者一行话的整理，原话不动，同一行以后写的为准。`cross_note`（试验中）：编号 `会话 id:L行号`，改主意、撤回都新记一条，用 `replaces` 指旧的。
- `session_opened.page = 'stream'` 是现行学习页；没有的是更早的学习，只读。
- 程序还读的旧类型只有：`loop_ended`（算已结束）、`subagent_result` 与 `user_message.replyTo`（旧学习原文里有）、`project_goal`。

## 存放处

`<数据>` = `STUDIUM_DATA`，默认 `原型/var/`：

- `sessions/` 正本；`index.sqlite` 派生索引；`token` 核心口令（首次启动生成，之后不变，手机书签靠它）；`data-version` 数据版本（当前 `4`）。
- `资料/<资料 id>/`：`source.json`（种类、归属、版本、日期、状态、待判）· `原件/`（原样，不写）· `正文/`（工作层）· `mineru/`（PDF 转换产物）。
- `projects/<主对话 id>/上传/<上传 id>/`：上传的原样文件。`learned/imports.jsonl`：外部导入指针（删 = 追加一行）。
- `sandbox/<学习 id>/工作区`、`只读`；`screens/<学习 id>/块/`、`清单/`（组件按指纹存，第几版由正本说）。
- `ui/sidebar.jsonl`：左栏操作。
- 旧数据，留在磁盘、不再读：`knowledge/` 下的 `state/` 等、`pages/`、`teaching-tools/`、`cache/pages/`、`ui/learn-page.json`。

## 真模型

- Claude：走本机订阅（先 `claude` 登录一次）。Agent SDK 不读 CLAUDE.md 与设置（`settingSources: []`），系统提示用我们自己的；思考概要存进 `model_raw`。学习对话开六个内置工具（读写、搜索、命令）套沙盒，另开 WebSearch / WebFetch（沙盒里的命令不联网）；导入会话带沙盒、不联网；主对话不给内置工具。学习者在生成中途说的话排到这一轮之后；停止走 SDK 的 `interrupt`。我们自己的密钥不进模型那边的环境。SDK 自己的会话文件在 `~/.claude/projects/` 下，只作续接用。
- Codex / GPT：见 `Codex接入.md`。设置里选内核，首次默认 Claude。

## 命令与环境

- `npm start` 构建界面并起核心 · `npm run dev` 只起核心（界面另开 `npx vite`）· `npm run check` · `npm run review [-- --dry-run]` 独立审查（全新上下文、默认 Sonnet、只读，只报正确性与需求缺口）· `npm run backup` 整份拷数据目录 · `npm run screenshot -- <地址> <图.png> [--dark] [--width=…] [--full]`（产品负责人要 agent 看时才用；服务在拷贝的数据上起，拷时去掉 `.lock`；本机中文字体配成等宽的 Maple Mono，与产品负责人的浏览器不同）。
- 环境变量：`STUDIUM_MODEL_ADAPTER`（`claude` / `codex`，界面保存的选择优先）· `STUDIUM_CLAUDE_MODEL` · `STUDIUM_CODEX_MODEL` · `STUDIUM_CODEX_BIN` · `STUDIUM_PROFILES`（按会话种类覆盖模型 / 强度的 JSON，如 `{"loop":{"effort":"max"}}`，默认见 `profiles.ts`）· `STUDIUM_DATA` · `STUDIUM_PORT`（默认 4317）· `STUDIUM_TOKEN` · `MINERU_TOKEN`。
- 新装：`npm ci`；Linux 要装 `bubblewrap` `socat`（没装学习对话与导入会话一开就失败）；PDF 资料要 `MINERU_TOKEN` 与 `pdfinfo`。

## 正式使用中

产品负责人在拿原型真学，数据不能删掉重来。

- 核心由用户级 systemd 跑（`~/.config/systemd/user/studium.service`，额外变量在 `~/.config/studium.env`）；日志与带口令的地址看 `journalctl --user -u studium`；不要另起 `npm start`（数据目录锁会挡住后起的那个）。
- 更新：`git pull` → `npm ci`（依赖变了才要）→ `systemctl --user restart studium`；保险先 `npm run backup`。
- 改了记录形状（`records.ts`、存放处的行格式、目录结构）：`DATA_VERSION` 加一，在 `src/core/log/data-dir.ts` 的 `MIGRATIONS` 写这一步迁移；启动时程序先整份备份到 `<数据>-备份/` 再升级。只加可选字段、读侧兼容旧行的不算。
- 使用者能感觉到的改动（新功能、行为变了、要重新登录 / 装东西、数据升级）在 `更新记录.md` 最上面加一行；纯重构、文档不记。
- 手机：开 Tailscale，打开 `https://w23x.taild165aa.ts.net/?token=<var/token 里的口令>`，不上公网。
