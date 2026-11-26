import { useRef, useState } from 'react';
import { FolderPlusIcon, LoaderCircleIcon, UploadIcon } from 'lucide-react';
import { Button } from '../ui/button.tsx';
import { collectDroppedFiles, pickedFiles, type PickedFile } from '../../files.ts';
import { cn } from '../../lib/utils.ts';

export function ProjectUpload(props: {
  onUpload: (files: PickedFile[]) => Promise<void>;
  busy: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const busy = props.busy || reading;
  const upload = async (files: Promise<PickedFile[]> | PickedFile[]) => {
    setReading(true);
    setError('');
    try {
      const picked = await files;
      if (picked.length > 0) await props.onUpload(picked);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
    }
  };
  return (
    <div
      className={cn(
        'rounded-xl border border-dashed px-4 py-5 transition-colors sm:px-5',
        dragging ? 'border-primary bg-primary/5' : 'border-border bg-card/40',
      )}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        if (!busy) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(false);
        if (!busy) void upload(collectDroppedFiles(e.dataTransfer));
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button className="px-4" disabled={busy} onClick={() => fileInput.current?.click()}>
          {busy ? <LoaderCircleIcon className="animate-spin" /> : <UploadIcon />}
          {busy ? '正在上传…' : '上传文件'}
        </Button>
        {/* 手机浏览器选不了文件夹，也拖不进来 */}
        <Button
          variant="outline"
          className="px-4 max-md:hidden"
          disabled={busy}
          onClick={() => folderInput.current?.click()}
        >
          <FolderPlusIcon />
          上传文件夹
        </Button>
      </div>
      <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
        {dragging ? (
          '松开即可上传。'
        ) : (
          <>
            <span className="max-md:hidden">也可以拖到这里。</span>
            笔记、对话导出和参考资料都从这里放进来。
          </>
        )}
      </p>
      <p className="text-muted-foreground mt-1 text-xs max-md:hidden">
        文件夹会保留原来的目录结构。
      </p>
      <input
        ref={fileInput}
        type="file"
        multiple
        className="hidden"
        aria-label="选择上传文件"
        onChange={(e) => {
          if (e.currentTarget.files !== null) void upload(pickedFiles(e.currentTarget.files));
          e.currentTarget.value = '';
        }}
      />
      <input
        ref={(el) => {
          folderInput.current = el;
          el?.setAttribute('webkitdirectory', '');
        }}
        type="file"
        multiple
        className="hidden"
        aria-label="选择上传文件夹"
        onChange={(e) => {
          if (e.currentTarget.files !== null) void upload(pickedFiles(e.currentTarget.files));
          e.currentTarget.value = '';
        }}
      />
      {error && (
        <p role="alert" className="text-destructive-foreground mt-3 text-sm break-words">
          {error}
        </p>
      )}
    </div>
  );
}
