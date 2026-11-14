// 滚动位置只跟随当前标签页；存储不可用时仍能在本页内切换对话。
export interface ScrollPosition {
  top: number;
  atBottom: boolean;
}
const positions = new Map<string, ScrollPosition>();
const prefix = 'studium-scroll:';
let storageWarning = false;

function reportStorage(error: unknown): void {
  if (storageWarning) return;
  storageWarning = true;
  console.warn('阅读位置无法保存到浏览器存储，当前页面仍保留位置。', error);
}

export function readScrollPosition(sessionId: string | undefined): ScrollPosition | undefined {
  if (sessionId === undefined) return undefined;
  if (positions.has(sessionId)) return positions.get(sessionId);
  try {
    const raw = sessionStorage.getItem(prefix + sessionId);
    if (raw === null) return undefined;
    const value = JSON.parse(raw) as Partial<ScrollPosition> | null;
    if (
      value !== null &&
      typeof value.top === 'number' &&
      Number.isFinite(value.top) &&
      value.top >= 0 &&
      typeof value.atBottom === 'boolean'
    )
      return { top: value.top, atBottom: value.atBottom };
  } catch (error) {
    // 禁用存储或损坏的旧值不妨碍阅读。
    reportStorage(error);
  }
  return undefined;
}

export function saveScrollPosition(sessionId: string | undefined, position: ScrollPosition): void {
  if (sessionId === undefined) return;
  positions.set(sessionId, position);
  try {
    sessionStorage.setItem(prefix + sessionId, JSON.stringify(position));
  } catch (error) {
    // 本页的 positions 仍能恢复切换前的位置。
    reportStorage(error);
  }
}
