// 学习页交互块的操作与报错请求类型（核心与界面共用）。

/** POST /sessions/:id/screens/action：交互块或页面发出的一句话。 */
export interface ComponentActionRequest {
  component: string;
  text: string;
  /** 等回应（如提交答案）：立刻跑一轮，不攒。 */
  awaited?: boolean;
  /** 交互块“现在的状态”（只留最后一次，下次学习者说话时带上）。 */
  state?: boolean;
}

export interface ComponentErrorRequest {
  component: string;
  version: number;
  message: string;
}
