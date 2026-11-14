// 仅此浏览器的返回位置；真实对话与资料仍由核心保存。
const KEY = 'studium.project-last-chat';
export function readLastChats(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '{}');
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch (error) {
    console.warn('无法恢复项目返回位置', error);
    return {};
  }
}
export function rememberChat(previous: Record<string, string>, project: string, session: string) {
  if (previous[project] === session) return previous;
  const next = { ...previous, [project]: session };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(next));
  } catch (error) {
    console.warn('无法保存项目返回位置', error);
  }
  return next;
}
