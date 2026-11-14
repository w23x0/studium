import { useState } from 'react';
import { DownloadIcon, FileIcon } from 'lucide-react';
import { workspaceApi } from '../../api-workspace.ts';
import { useLoad } from '../../hooks/use-load.ts';
import { usePanel } from '../../panel.ts';
import { shortTime } from '../../evidence-model.ts';
import { Loading } from '../evidence/parts.tsx';

export function OriginalView({ material }: { material: string }) {
  const panel = usePanel();
  const [chosen, setChosen] = useState('');
  const r = useLoad(`originals:${material}`, () => workspaceApi.globalOriginals(material));
  if (!r.data) return <Loading error={r.error} />;
  const d = r.data;
  const file = d.files.find((f) => f.file === chosen) ?? d.files[0];
  const url = file ? workspaceApi.globalOriginalUrl(material, file.file) : '';
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="original-view">
      <header className="flex flex-col gap-2">
        <div className="text-muted-foreground text-xs">原件 · {d.status}</div>
        <h2 className="break-words text-lg font-medium">{d.title}</h2>
        <p className="text-muted-foreground text-xs">
          导入于 {shortTime(d.fetchedAt)} ·{' '}
          {d.owner.kind === 'learner'
            ? '所有项目可读'
            : `指定的 ${String(d.owner.projects.length)} 个项目可读`}
        </p>
        {d.version && (
          <p className="text-muted-foreground truncate text-xs" title={d.version}>
            版本 {d.version}
          </p>
        )}
        <button
          className="text-primary self-start text-sm underline underline-offset-4"
          onClick={() => panel.show({ kind: 'materials', material })}
        >
          查看可读正文
        </button>
      </header>
      {d.files.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          原件还没有准备好，处理完成后可以在这里查看。
        </p>
      ) : (
        <>
          <label className="flex flex-col gap-2 text-xs">
            原文件
            <select
              aria-label="选择原文件"
              className="bg-card w-full min-w-0 rounded-lg border px-2 py-2 text-sm"
              value={file?.file ?? ''}
              onChange={(e) => setChosen(e.target.value)}
            >
              {d.files.map((f) => (
                <option key={f.file} value={f.file}>
                  {f.file}
                </option>
              ))}
            </select>
          </label>
          {file && (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <FileIcon className="size-3.5" />
                <span className="min-w-0 flex-1 break-all">{file.file}</span>
                <a
                  className="text-primary inline-flex items-center gap-1 underline underline-offset-4"
                  href={workspaceApi.globalOriginalUrl(material, file.file, true)}
                  download
                >
                  <DownloadIcon className="size-3.5" />
                  下载原件
                </a>
              </div>
              {file.preview === 'image' ? (
                <a href={url} target="_blank" rel="noreferrer">
                  <img
                    src={url}
                    alt={file.file}
                    className="bg-card w-full rounded-lg border object-contain"
                  />
                </a>
              ) : file.preview === 'pdf' ? (
                <>
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary text-sm underline"
                  >
                    在新窗口打开 PDF
                  </a>
                  <iframe
                    title={file.file}
                    src={url}
                    className="h-[65dvh] w-full rounded-lg border bg-white"
                  />
                </>
              ) : file.preview === 'text' ? (
                <iframe
                  title={file.file}
                  src={url}
                  sandbox=""
                  className="h-[65dvh] w-full rounded-lg border bg-white"
                />
              ) : (
                <p className="text-muted-foreground rounded-lg border p-4 text-sm">
                  这个格式可以下载后打开。
                </p>
              )}
            </>
          )}
        </>
      )}
      {d.truncated && (
        <p role="status" className="text-muted-foreground text-xs">
          文件较多，当前只列出部分原件。
        </p>
      )}
    </div>
  );
}
