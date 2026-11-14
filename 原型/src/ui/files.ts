// 文件选择与拖放共用：保留文件夹根目录及其相对路径。

export interface PickedFile {
  file: File;
  /** 相对路径（文件夹里的带文件夹名）。 */
  path: string;
}

export function pickedFiles(files: FileList | readonly File[]): PickedFile[] {
  return Array.from(files).map((file) => ({
    file,
    path: file.webkitRelativePath || file.name,
  }));
}

/** 必须在 drop 回调里调用：先同步取出入口，再异步读取目录（拖放数据随后会被浏览器锁住）。 */
export async function collectDroppedFiles(transfer: DataTransfer): Promise<PickedFile[]> {
  const entries = Array.from(transfer.items)
    .filter((item) => item.kind === 'file')
    .map((item) => {
      const getEntry = (item as { webkitGetAsEntry?: () => FileSystemEntry | null })
        .webkitGetAsEntry;
      return { entry: getEntry?.call(item) ?? null, file: item.getAsFile() };
    });
  if (entries.length === 0) return pickedFiles(Array.from(transfer.files));
  const groups = await Promise.all(
    entries.map(({ entry, file }) =>
      entry !== null
        ? readEntry(entry, '')
        : Promise.resolve(file !== null ? pickedFiles([file]) : []),
    ),
  );
  return groups.flat();
}

async function readEntry(entry: FileSystemEntry, parent: string): Promise<PickedFile[]> {
  const path = `${parent}${entry.name}`;
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FileSystemFileEntry).file(resolve, reject);
    });
    return [{ file, path }];
  }
  if (!entry.isDirectory) return [];
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: FileSystemEntry[] = [];
  // 一次 readEntries 可能只给前 100 项，必须读到空批次。
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) break;
    children.push(...batch);
  }
  const groups = await Promise.all(children.map((child) => readEntry(child, `${path}/`)));
  return groups.flat();
}
