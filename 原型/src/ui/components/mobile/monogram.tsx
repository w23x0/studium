// 项目的小色块（照 T3 Code 手机 App 列表里每行前面的项目标）：中文取第一个字，西文取前两个字母；颜色按项目 id 固定。
import { cn } from '@/lib/utils';

const TINTS = [
  'bg-rose-100 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300',
  'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300',
  'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
  'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  'bg-violet-100 text-violet-600 dark:bg-violet-500/15 dark:text-violet-300',
  'bg-fuchsia-100 text-fuchsia-600 dark:bg-fuchsia-500/15 dark:text-fuchsia-300',
  'bg-teal-100 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300',
  'bg-indigo-100 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300',
];

function tint(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return TINTS[h % TINTS.length] ?? TINTS[0] ?? '';
}

function letters(title: string): string {
  const t = title.trim();
  const first = Array.from(t)[0] ?? '·';
  if (!/[A-Za-z]/.test(first)) return first;
  const words = t.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w));
  const two =
    words.length >= 2
      ? `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}`
      : t.replace(/\s+/g, '').slice(0, 2);
  return two.toUpperCase();
}

export function ProjectMonogram(props: { id: string; title: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-6 shrink-0 items-center justify-center rounded-md text-[0.6875rem] leading-none font-semibold',
        tint(props.id),
        props.className,
      )}
    >
      {letters(props.title)}
    </span>
  );
}
