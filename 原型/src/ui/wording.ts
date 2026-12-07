// 界面上给学习者看的日常叫法，统一放这里。
import { WS } from './wording-sidebar.ts';
import { WU } from './wording-usage.ts';
import { WM } from './wording-mobile.ts';

export const W = {
  sidebar: WS,
  usage: WU,
  mobile: WM,
  projectHome: '项目主页',
  projectChat: '历史项目对话',
  quickAsk: '随手快问',
  threads: {
    title: '讨论串',
    show: '打开讨论串',
    close: '收起讨论串',
    open: '进行中',
    ended: '历史归档',
    empty: '还没有讨论串。在上方输入框直接提问即可新开一条。',
    more: '更多',
    delete: '删除',
    deleteTitle: '删掉这个讨论串？',
    deleteHint: (title: string) =>
      `删掉「${title}」后它不再显示，之后的对话也读不到它。删了不能撤销。`,
    deleteGo: '删掉',
    cancel: '算了',
  },

  process: {
    head: (live: boolean, ms: number, thoughts: number, steps: number) => {
      const secs = Math.max(1, Math.round(ms / 1000));
      const parts: string[] = [];
      if (thoughts > 0) parts.push('思考');
      if (steps > 0) parts.push(`${String(steps)} 步动作`);
      const what = parts.join(' · ') || '思考与操作';
      return live ? `正在${what}…` : `${what}（${String(secs)}s）`;
    },
    failed: '（未成功）',
  },

  oldLoop:
    '这条记录来自早期版本，现为只读归档；要接着讨论，可在任一消息旁点“拆新串”或回项目主页新开讨论串。',

  panelClose: '关上',
  panelSourceTitle: '出处',
  whereAmI: '现在在哪',
  mainWelcome: '想讨论或推算什么？直接写下来。',
  panelBack: '返回',

  materialsNav: '资料',
  materialsEmpty: '还没有资料。',
  materialList: '资料',
  bookSections: (n: number) => `${String(n)} 节`,
  toc: '目录',
  noText: '（这一条没有单独的正文）',
  search: '在书里搜',
  searchPlaceholder: '搜书里的字句，词之间用空格隔开…',
  searchInBook: '只搜这本书',
  searchGo: '搜',
  searchFound: (n: number) => `找到 ${String(n)} 处`,
  searchShown: (n: number) => `，先列出前 ${String(n)} 处`,
  searchNone: '没搜到。换个说法，或少写几个词试试。',
  lineSpan: (from: number, to: number) =>
    to > from ? `第 ${String(from)}–${String(to)} 行` : `第 ${String(from)} 行`,

  citation: '书里的出处',
  citationPending: '正在核对出处…',
  citationBad: '这个出处对不上',
  citationBadHint: '回复里写的出处在书里找不到对应的原文，下面是它写的位置和对不上的原因。',
  citationWritten: '回复里写的位置',
  citationCheckFailed: '没能核对这个出处：',

  dropHere: '松开上传',
  send: '发送',
  close: '关上',

  inProject: '项目资料',
  searchScopeProject: (n: number) => `在项目资料里搜（${String(n)} 份）`,
  searchScopeAll: '在全部资料里搜',
  searchAll: '查全部资料',

  filesUploading: (n: number) => `正在传 ${String(n)} 个文件…`,
  routedTo: { 资料: '资料', 学过的: '学过的' } as const,
  rerouteTo: (to: string) => `改成${to}`,
  ownerIs: (o: string) => `归${o}`,
  ownerTo: (o: string) => `改归${o}`,
  ownerHint: '归学习者 = 所有项目都能读；归项目 = 只给这个项目读',
  filesSent: (n: number) => `收下了 ${String(n)} 份`,
  loading: '正在读…',
  loadFailed: '没读到：',
} as const;
