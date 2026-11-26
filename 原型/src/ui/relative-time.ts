// 列表里的短时间：刚刚 · 5 分钟 · 3 小时 · 2 天 · 更早写月-日（照 T3 Code 左栏行尾的相对时间）。
export function relativeTime(at: string, now = Date.now()): string {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return '';
  const min = Math.floor((now - t) / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${String(min)} 分钟`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${String(h)} 小时`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${String(d)} 天`;
  const date = new Date(t);
  return `${String(date.getMonth() + 1)}-${String(date.getDate())}`;
}
