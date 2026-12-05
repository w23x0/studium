# 原型 · 写代码的地图

> 查设计意图读 `../docs/设计/` 下的相关条目，查技术选型和界面安排分别读 `../docs/设计/实现选型.md` 和 `界面说明.md`。核对某次表现要看当时运行的版本。
> 这页只写现在的样子。某样东西是怎么来的、为什么，查 `更新记录.md` 和 `git log`（旧工单 11-26 已删，在标签 `archive/清理前-11-26`）。

> 学习页现为块页面（见[块页面](块页面.md)）：页面是一棵块树，模型用 `page`（动作 + 目标 + 内容）改、`page_read` 读；每轮只附别人造成的事，不附整页。旧版学习页、旧谈方向、旧跨次记录兼容层与未使用的 `Codex` / `pi` 适配器已撤除。

## 开发说明

- `npm run check` 检查类型、lint 和格式，CI 也运行这条命令。
- 模型 SDK 只能在 `src/core/model/` 的适配器里引用；界面与核心只经 `src/shared/` 相通。
- 正本 JSONL 只追加：不写改旧行、删行、重排的代码；格式升级只产出新文件或派生层。记录类型只能加，不改旧字段的意思。
- 读到不认的旧类型就跳过，不抛异常，文件不动。
- 工具名和参数名只能用英文（中文会被接口拒绝）；给模型看的说明可以用中文。
- 使用者能感觉到的改动记在 `更新记录.md`（见「正式使用中」）。

## 会话种类

名单在 `src/shared/records.ts` 的 `CONVERSATION_KINDS`（提示词装载、`STUDIUM_PROFILES` 的键都从它取）。提示词在 `src/core/prompts/`：`project.md` 是各对话的分工，`main` `loop` 用 `{{项目}}` 接（`app.ts` 装载时替换）。

- `main` 主对话（`main.md`）：一个项目一条，学习者在这里说话；开讨论串、给讨论串发话（照 Claude 项目的协调者）；不读本机、不给内置工具、不在沙盒里跑；默认 Opus（默认思考强度）。
- `loop` 学习对话（`loop.md`，`{{页面}}` 接 `loop-page.md`）：主对话 `start_thread` 开，讨论串都是它，新开的一律 `page: 'blocks'`（块页面）；旧版非 `blocks` 学习只读展示对话消息；在沙盒里跑、能联网；`close_thread` 或学习者在讨论串栏点结束，结束后再说话就重开。
- `import` 导入处理（`import.md`）：导入的原件里有非纯文字文件、学过的要写总结、上传归哪边拿不准时，程序在后台开；判归哪边、归谁；界面不显示。
- 记忆整理（`memory.md`，W22 试验中）：不是一种会话。学习对话收起后，程序从它的续接凭据分出一支（同系统提示、同工具名单但一调就拒、同沙盒另加可写的 `记忆/` 草稿），把 `memory.md` 加这次的事实作为一条程序消息交给它；见 `src/core/memory/tidy.ts`。
- 旧种类（`talk` `guard` `nav` `state` `pedagogy` `retrieve` `output` `find` `editor`）的正本留在磁盘，索引跳过、界面不列、不再读取。

## 代码在哪

- `src/shared/`：正本类型 `records.ts`；核心↔界面协议 `protocol.ts` `protocol-learned.ts`；出处 `citation.ts`；块页面 `page-blocks.ts`（按行号重放块树 `pageState`、施加一条操作 `applyOp`、给小窗的样子 `pageView`、改动标记 `pageChanges`、正在写的块 `pageDrafts` 与不完整 JSON 的解析、小窗与界面之间的话、路径检查与文件类型、颜色、选中引用前缀 `quotesPrefix`）；讨论串分组、项目归属 `projectIn` 与结束判断 `threads.ts`；交互块操作类型 `screen.ts`；左栏 `sidebar.ts`；时间 `time.ts`；用量类型 `usage.ts`。
- `src/core/main.ts` 读环境变量起服务；`src/core/app.ts` 组装：数据目录锁 → 派生索引 → 知识层 → Studium + Hub → 本地服务。
- `src/core/hub.ts`：会话管理：一次一轮、事件推送、重启后按正本里的续接凭据接上；每轮比较当前沙盒权限，资料范围变化时自动续接重建连接；会话之间发话 `hub.message`（支持 `noReply` 单向通知；双向发话在对方这一轮跑完后把回话送回发话方）。
- `src/core/studium.ts`：各会话的系统提示与工具：主对话管讨论串的一套（开、发话、读、列、改名、结束 / 重开、改自己上一条、表情）；`read_thread` 统一读消息、改话、操作与页面操作，也可按块名/历史行号读一块全文；讨论串之间互读互发、`close_thread` / `endThread`、学习对话的块页面工具、导入会话的判归与 mineru；删除讨论串、停止、改最后一句。
- `src/core/model/`：模型接口 `port.ts`（含可选的订阅额度 `quota()`）；Claude 适配器 `claude-agent-sdk.ts`；登录与 API 连接 `accounts.ts` `api-connection.ts` `settings.ts`；`profiles.ts` 按会话种类配模型与强度；`sandbox-paths.ts`。
- `src/core/page/`：学习页。`block-tools.ts` 页面工具（`page`：ops 里每条动作 + 目标 + 内容，在副本上预演、全通才记一行 `page_ops`，等浏览器交回显示结果；`page_read`：大纲 / 某块全文 / 某块旧版）；`applies.ts` 等浏览器画好（工具返回之后才到的报错由 `studium.lateApplied` 记 `page_applied`）；`store.ts` 块与辅助文件内容按字节指纹存；`screens.ts` 学习者在交互块上的操作、报错、每轮附给学习对话的事件（交互操作、状态、浏览器报错、迟到的显示报错；不附整页）；`search-text.ts` 当前页面逐块的文字（界面搜索）。
- `src/core/http/page-routes.ts`：页面送给浏览器：`now/index.html` 是程序给的固定外壳（只有底座和空的 `<main>`），块内容按指纹 `~h/<指纹><扩展名>`，辅助文件 `<now | at-行号>/<路径>`；钥由口令算，带内容安全策略。
- `src/page-runtime/`：块页面的底座（按界面递来的树画块：md、html 片段、图、组、学习者的话；挪动不重建、版本变了才重画；正在写的块；改动标记与对比、拿掉留痕、“别处改了 N 处”；`window.studium`；报错认块；选中引用带块名与版本）；`vite.runtime.config.ts` 打成 `dist/page-runtime/runtime.js`，核心经 `/page-lib/runtime.js` 送。
- `src/core/sandbox.ts`：沙盒。学习对话 = 工作区（它自己的草稿）+ 只读区（每轮刷新，摆法见 `RO`：说明、本次对话、发话图片、学过的记录、主对话、记忆（链接到 `<数据>/memory/当前/`）、项目说明、资料目录）；导入会话 = 只读原件 + 可写正文、不联网；`denyRead` 挡存密钥的位置。
- `src/core/memory/`：学习者记忆（W22，试验中）。开场附全局索引和本项目最近三条经历，其他项目经历按需读；注明整理覆盖行号，未覆盖的近期学习者输入附短原话或原文位置。`store.ts` 存放：正本 `log.jsonl` 一行一批改动，当前内容是派生层，索引按认识开头三行生成；`tidy.ts` 对话结束整理（全局一次一个、草稿比对与核对、被别处改过请它重写、失败记一行不写半批）。学习对话中途记用 `note_memory`，主对话读索引用 `read_memory`（`studium.ts`）。
- `src/core/learned.ts`：学过的记录与外部导入指针。
- `src/core/knowledge/`：`materials.ts` 资料存一处、每份带归属，读原文都经它；重新处理只按已保存原件重建工作层，版本与导入日期保留，缺原件要求重新导入；`search.ts` 全文检索；`chat-export.ts` 别处 AI 对话导出 → 逐条 md。
- `src/core/message-images.ts`：学习发话附图，验证真实格式与尺寸，原件按会话保存；Claude 适配器接真实图片内容。
- `src/core/http/workspace-routes.ts`：资料原件只读（范围检查、安全路径、PDF分段读取）与可见发话全文查找/只读上下文。
- `src/core/uploads.ts`：上传与分流（按扩展名放、标待判，导入会话判归哪边，记 `upload_routed`；主对话的 `import_local` 也走这里）。`src/core/sources.ts`：原文与出处核对。
- `src/core/usage.ts`：使用情况面板（四类 token 从正本现算）。`src/core/transcript.ts`：对话原文渲染（带行号）。`src/core/sidebar.ts`：左栏存放。
- `src/core/index/`：派生索引（SQLite），删掉可从正本重建。`src/core/log/`：正本读写（一个写者、只追加、fsync）、数据目录锁与版本 `data-dir.ts`。
- `scripts/drive.ts` + `scripts/drive/`：驱动工具（`驱动.md`）；核心侧 `src/core/http/drive-routes.ts`（等全项目安静、带行号原文、页面内容），类型 `src/shared/protocol-drive.ts`；副本在 `var-drive/<名字>/`。
- `src/core/http/`：本地服务，只绑 127.0.0.1（手机经 `tailscale serve` 进来，Host 认 `*.ts.net` 与 `STUDIUM_PUBLIC_HOSTS` 中明确列出的域名）、口令、HTTP 命令 + SSE 事件。响应经 `compress.ts` 的 `endBody`：文字类超过 1KB 就 gzip；界面首页与页面底座带 etag（没变回 304），`assets/` 带指纹长期缓存。
- `src/ui/`：React + Vite + assistant-ui，样子照 T3 Code（pingdotgg/t3code，MIT；颜色与控件尺寸在 `styles.css`，按钮、菜单、提示在 `components/ui/`）。手机版（窄屏）是另一套外壳，在 `components/mobile/`（对话列表、底部标签栏、用量、设置、`MobileHeader`；`TopBar` 与 `Modal` 在窄屏自动换成手机样子，界面说明 §4）。学习页 `components/learn/`：`learn-page.tsx`（`blocks` 走 `env-page.tsx`，旧非 `blocks` 学习走轻量只读消息视图）、`env-page.tsx`（页面小窗占满，下方是处理状态、`LastWords`、过程记录一行与输入框；流式工具参数从 `hooks/use-session-stream.ts` 的 `tools` 来）；左栏 `components/sidebar/`；标题栏 `top-bar.tsx` 与 `project-actions.tsx`；项目资料与说明 `components/project/`；资料与出处 `components/evidence/`、`components/sources/`；额度与用量 `components/usage/`；模型连接与对话选型 `components/model/`；过程记录 `process-model.ts`；纯转换 `thread-model.ts`；`route.ts` `layout.ts` `theme.ts` `files.ts`。
- `scripts/`：检查、独立审查、备份、截图。`dist/`：构建产物，不进 git。

## 正本记录

每个会话一个 `var/sessions/<会话 id>.jsonl`，一行一条；行号就是引用地址，所以只追加、不改写、不挪动。类型以 `src/shared/records.ts` 为准，容易弄错的：

- `thread_message.relayThrough` 记录程序转交原文截至哪行；`program_fact.deferred` 存停着的串也要收到的说明变更，由下一轮 `turn_context.deferredLines` 标记投递；`relayLines` 标记本轮转交，只有正常完成后追加的 `deliveredContext` 回执才算送达，失败/停止后下一轮按原身份重投。
- `thread_message.attached`：程序附给模型、不算对话原文的内容（开场的短目录、记忆总索引与本项目最近经历、现在），发给模型时排在学习者这次的话前面；渲染原文、给别的对话看时都不带。
- `turn_context`：这一轮输入前附上的事，有才记（停止 / 删讨论串、主对话每轮的当前项目说明与讨论串状态、新接上时的最近消息、学习页上别人造成的事：交互操作与状态、浏览器报错、迟到的显示报错）；`forLine` 指那轮输入。
- `turn_failed`：服务交回的报错记在 `notice`，不记成 `assistant_message`。
- `context_opened` = 核心请求适配器采用的提示与工具，不证明内核实际生效；Claude 的请求选项与初始化回执分别记 `model_raw.claude_context_request` / `claude_sdk_init`；`context_used` = 每轮跑完时上下文多大、输出多少；`model_raw` = 适配层的原始消息（含思考概要）；`model_session` = 续接凭据。
- 块页面（`session_opened.page = 'blocks'`）：`page_ops` 一行 = 一次页面工具调用生效的几条操作（insert / content / move / remove / set / asset，位置已解析成 `parent` + `after`，内容是指纹）；`pageState(records, 行号)` 按行号重放就是那一刻的页面，版本由重放时数；学习者的话从 `user_message` 来（名字 L<行号>，选中恰好一块说的放在那块的讨论后面），开场照抄的原话是 L<行号>.<序号>。`page_applied` 只记迟到的显示报错。
- 磁盘上已不再产生的历史记录类型（如 `page_change`、`page_contract`、`component_version`、`cross_note`、`project_goal`、`message_tidied` 等）保持原文件不动，读取时遇到未知类型自动跳过；保留 `loop_ended` 使旧学习对话仍标为已结束。

## 存放处

`<数据>` = `STUDIUM_DATA`，默认 `原型/var/`：

- `sessions/` 正本；`index.sqlite` 派生索引；`token` 核心口令（首次启动生成，之后不变，手机书签靠它）；`data-version` 数据版本（当前 `4`）。
- `资料/<资料 id>/`：`source.json`（种类、归属、版本、日期、状态、待判）· `原件/`（原样，不写）· `正文/`（工作层）· `mineru/`（PDF 转换产物）。
- `attachments/<学习 id>/<图片 id>/`：发话图片原件 `original` 与元信息 `image.json`，`user_message.images` 只记引用；上传未发送的草稿不交模型/学习页。
- `projects/<主对话 id>/上传/<上传 id>/`：上传的原样文件。`learned/imports.jsonl`：外部导入指针（删 = 追加一行）。
- `sandbox/<学习 id>/工作区`、`只读`；`screens/<学习 id>/文件/`（块内容与辅助文件，按字节指纹存，哪个版本由正本的 `page_ops` 说）。
- `ui/sidebar.jsonl`：左栏操作。
- `memory/`（W22）：`log.jsonl` 记忆的正本（只追加；维护修正记 `by.kind: repair` 与理由，不推进整理行号）；`当前/` 从它重建的认识、经历、索引（删了启动时重建）；`整理/<整理 id>.jsonl` 每次整理那一支的原始消息；`草稿/` 整理进行中的草稿（跑完删）。不分项目。
- 旧数据，留在磁盘、不再读：`knowledge/` 下的 `state/` 等、`pages/`、`teaching-tools/`、`cache/pages/`、`ui/learn-page.json`、`screens/<学习 id>/块` 与 `清单`。

## 真模型

- Claude：走本机订阅（先 `claude` 登录一次）或在设置“模型连接”中配兼容 Anthropic Messages API 的地址与 Key。Agent SDK 不读 CLAUDE.md 与设置（`settingSources: []`），系统提示用我们自己的（custom / snapshot:false，重启续接与整理分叉采用当前版本；前缀变更可能影响缓存及旧思考，消息历史保留）；思考概要存进 `model_raw`。学习对话开六个内置工具（读写、搜索、命令）套沙盒，另开 WebSearch / WebFetch（沙盒里的命令不联网）；导入会话带沙盒、不联网；主对话不给内置工具。学习者在生成中途说的话排到这一轮之后；停止走 SDK 的 `interrupt`；SDK 输出流结束或抛错会使连接失效，下一轮按最新凭据重建，普通一轮报错仍可复用连接。我们自己的密钥不进模型那边的环境。SDK 自己的会话文件在 `~/.claude/projects/` 下，只作续接用。Opus 把一轮里工具调用之前写的文字作为过程说明放进思考块返回（现在取的是概要），不会成为 `assistant_message`、不上页面；页面工具的内容显示在块中，最后一次工具调用之后的普通文字显示在输入框上方。Claude 适配器把工具参数的流式片段交成 `tool_input_delta`，界面据此边写边显示块。

## 命令与环境

- `npm start` 构建界面与页面底座并起核心（构建产物在 `dist/`，正式服务从这里送；驱动工具的副本构建到 `var-drive/<名字>/dist`，经 `STUDIUM_DIST` 指给副本，不碰 `dist/`） · `npm run dev` 只起核心（界面另开 `npx vite`；页面底座要先 `npm run build:page` 一次）· `npm run check` · `npm run review [-- --dry-run]` 独立审查（全新上下文、默认 Sonnet、只读，只报正确性与需求缺口）· `npm run backup` 整份拷数据目录 · `npm run drive -- …` 驱动工具（起副本 / 接正式服务、以学习者身份发话、等全项目说完、读原文与页面，见 `驱动.md`）· `npm run screenshot -- <地址> <图.png> [--dark] [--width=…] [--full]`（服务可用 `npm run drive -- up` 起的副本；本机中文字体配成等宽的 Maple Mono，与产品负责人的浏览器不同）。
- 环境变量：`STUDIUM_CLAUDE_MODEL` · `STUDIUM_PROFILES`（按会话种类覆盖模型 / 强度的 JSON，如 `{"loop":{"effort":"max"}}`，默认见 `profiles.ts`）· `STUDIUM_DATA` · `STUDIUM_PORT`（默认 4317）· `STUDIUM_PUBLIC_HOSTS`（逗号分隔的公网域名，只加 Host 白名单，不改变本机监听）· `STUDIUM_TOKEN` · `MINERU_TOKEN` · `STUDIUM_FORK_RESUME_BEFORE`（驱动工具起副本时设：这之前的续接凭据接上时分叉）· `STUDIUM_DIST`（构建产物目录，默认 `dist/`；驱动工具的副本用自己的）。
- 新装：`npm ci`；Linux 要装 `bubblewrap` `socat`（没装学习对话与导入会话一开就失败）；PDF 资料要 `MINERU_TOKEN` 与 `pdfinfo`。

## 正式使用中

本机服务使用学习者的正式数据，更新时须保留已有记录。

- 核心由用户级 systemd 跑（`~/.config/systemd/user/studium.service`，额外变量在 `~/.config/studium.env`）；日志与带口令的地址看 `journalctl --user -u studium`；不要另起 `npm start`（数据目录锁会挡住后起的那个）。
- 更新：`git pull` → `npm ci`（依赖变了才要）→ `systemctl --user restart studium`；保险先 `npm run backup`。
- 改了记录形状（`records.ts`、存放处的行格式、目录结构）：`DATA_VERSION` 加一，在 `src/core/log/data-dir.ts` 的 `MIGRATIONS` 写这一步迁移；启动时程序先整份备份到 `<数据>-备份/` 再升级。只加可选字段、读侧兼容旧行的不算。
- 使用者能感觉到的改动（新功能、行为变了、要重新登录 / 装东西、数据升级）在 `更新记录.md` 最上面加一行；纯重构、文档不记。
- 手机原入口：开 Tailscale，打开 `https://w23x.taild165aa.ts.net/?token=<var/token 里的口令>`。自有域名入口的部署与状态见 `公网访问.md`；原访问口令继续使用。
