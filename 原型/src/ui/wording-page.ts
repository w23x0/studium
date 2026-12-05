// 学习页在界面上的叫法（会话/学习对话.md §11）。右边注释是内部叫法，只给写代码的人看。

export const WP = {
  /** 最后一屏之后有一轮没跑成（如额度用完）；notice = 服务交回的那句报错（不是模型的话）。 */
  failed: (notice?: string) =>
    notice !== undefined
      ? `这一轮没跑成（${notice}），可以再说一次。`
      : '这一轮没跑成，可以再说一次。',
  /** 过程记录（11-06）折起来那一行。 */
  processHead: (live: boolean, ms: number, thoughts: number, steps: number) => {
    const time =
      ms < 60_000
        ? `${String(Math.round(ms / 1000))} 秒`
        : `${String(Math.round(ms / 60_000))} 分钟`;
    return [
      live ? '正在进行' : '过程',
      time,
      ...(thoughts > 0 ? [`想了 ${String(thoughts)} 段`] : []),
      ...(steps > 0 ? [`做了 ${String(steps)} 步`] : []),
    ].join(' · ');
  },
  processFailed: '（没成功）',
  /** 学习结束后：再说话就重开（W12 §2）。 */
  reopenPlaceholder: '这次学习结束了；再说话就接着学…',
  /** 旧版学习页开的学习只读。 */
  oldLoop: '这次学习是旧版学习页开的，只能看。要接着学，回项目里说一声，另开一次。',
  /** 页面地址还没拿到。 */
  pageLoading: '页面加载中…',
} as const;
