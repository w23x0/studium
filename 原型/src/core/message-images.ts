// 发话图片：原件保存于 attachments/<会话>/<随机 id>/，正本只记引用，不把 base64 写进正本。
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';
import {
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_UPLOAD_BYTES,
  MAX_MESSAGE_IMAGES,
  type ImageMediaType,
  type MessageImage,
} from '../shared/protocol-images.ts';
import { isSessionId } from './log/data-dir.ts';

export class MessageImageError extends Error {}

const IMAGE_ID = /^[a-f0-9]{32}$/;
const MAX_DIMENSION = 8000;
const MAX_PIXELS = 40_000_000;
const imageSchema = z.object({
  id: z.string().regex(IMAGE_ID),
  name: z.string(),
  mimeType: z.enum(IMAGE_TYPES),
  bytes: z.number().int().positive().max(MAX_IMAGE_BYTES),
  width: z.number().int().positive().max(MAX_DIMENSION),
  height: z.number().int().positive().max(MAX_DIMENSION),
});

export class MessageImages {
  constructor(private readonly root: string) {}

  async save(sessionId: string, files: { name: string; data: Buffer }[]): Promise<MessageImage[]> {
    if (!isSessionId(sessionId)) throw new MessageImageError('对话编号不正确。');
    if (files.length === 0 || files.length > MAX_MESSAGE_IMAGES) {
      throw new MessageImageError(`一次请选择 1–${MAX_MESSAGE_IMAGES} 张图片。`);
    }
    if (files.reduce((sum, file) => sum + file.data.length, 0) > MAX_IMAGE_UPLOAD_BYTES) {
      throw new MessageImageError('这次图片合计超过 20 MB，请分开发送。');
    }
    // 先全批验证，再保存，格式不对时不留半批上传。
    const prepared = files.map((file) => {
      const name =
        Array.from(basename(file.name.replaceAll('\\', '/')))
          .filter((character) => character.charCodeAt(0) > 31 && character.charCodeAt(0) !== 127)
          .join('')
          .slice(0, 160) || '图片';
      if (file.data.length === 0 || file.data.length > MAX_IMAGE_BYTES) {
        throw new MessageImageError(`${name} 超过 5 MB 或内容为空，请缩小图片后再发。`);
      }
      const shape = imageShape(file.data);
      if (shape === undefined) {
        throw new MessageImageError(`${name} 不是可读取的 PNG、JPEG、GIF 或 WebP 图片。`);
      }
      if (
        shape.width < 1 ||
        shape.height < 1 ||
        shape.width > MAX_DIMENSION ||
        shape.height > MAX_DIMENSION ||
        shape.width * shape.height > MAX_PIXELS
      ) {
        throw new MessageImageError(
          `${name} 的尺寸太大，请缩小到边长 8000 像素、总计 4000 万像素以内。`,
        );
      }
      return {
        data: file.data,
        image: { id: randomBytes(16).toString('hex'), name, bytes: file.data.length, ...shape },
      };
    });
    for (const { image, data } of prepared) {
      const directory = this.directory(sessionId, image.id);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(join(directory, 'original'), data, { flag: 'wx', mode: 0o600 });
      await writeFile(join(directory, 'image.json'), JSON.stringify(image), {
        flag: 'wx',
        mode: 0o600,
      });
    }
    return prepared.map(({ image }) => image);
  }

  async read(sessionId: string, imageId: string): Promise<{ image: MessageImage; data: Buffer }> {
    const directory = this.directory(sessionId, imageId);
    const [root, session, real, meta, original] = await Promise.all([
      realpath(this.root),
      realpath(join(this.root, sessionId)),
      realpath(directory),
      realpath(join(directory, 'image.json')),
      realpath(join(directory, 'original')),
    ]);
    if (
      session !== join(root, sessionId) ||
      real !== join(session, imageId) ||
      !inside(real, meta) ||
      !inside(real, original)
    ) {
      throw new MessageImageError('图片路径不可读取。');
    }
    const image = imageSchema.parse(JSON.parse(await readFile(meta, 'utf8')) as unknown);
    if (image.id !== imageId) throw new MessageImageError('图片记录不一致。');
    const data = await readFile(original);
    const shape = imageShape(data);
    if (
      data.length !== image.bytes ||
      shape === undefined ||
      shape.mimeType !== image.mimeType ||
      shape.width !== image.width ||
      shape.height !== image.height
    ) {
      throw new MessageImageError('图片原件与记录不一致，请重新上传。');
    }
    return { image, data };
  }

  private directory(sessionId: string, imageId: string): string {
    if (!isSessionId(sessionId) || !IMAGE_ID.test(imageId))
      throw new MessageImageError('图片编号不正确。');
    return join(this.root, sessionId, imageId);
  }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** 只认原件字节，不能把文件名或浏览器声明的 MIME 当成图片格式。 */
function imageShape(
  data: Buffer,
): { mimeType: ImageMediaType; width: number; height: number } | undefined {
  if (
    data.length >= 24 &&
    data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    data.toString('ascii', 12, 16) === 'IHDR'
  ) {
    return { mimeType: 'image/png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (data.length >= 10 && /^GIF8[79]a$/.test(data.toString('ascii', 0, 6))) {
    return { mimeType: 'image/gif', width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 3 < data.length) {
      if (data[offset] !== 0xff) return undefined;
      while (data[offset] === 0xff) offset++;
      const marker = data[offset++];
      if (marker === undefined || marker === 0xda || marker === 0xd9) return undefined;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > data.length) return undefined;
      const length = data.readUInt16BE(offset);
      if (length < 2 || offset + length > data.length) return undefined;
      if (
        [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
          marker,
        )
      ) {
        if (length < 8) return undefined;
        return {
          mimeType: 'image/jpeg',
          width: data.readUInt16BE(offset + 5),
          height: data.readUInt16BE(offset + 3),
        };
      }
      offset += length;
    }
  }
  if (
    data.length >= 30 &&
    data.toString('ascii', 0, 4) === 'RIFF' &&
    data.toString('ascii', 8, 12) === 'WEBP' &&
    data.readUInt32LE(4) + 8 <= data.length
  ) {
    const kind = data.toString('ascii', 12, 16);
    if (kind === 'VP8X')
      return {
        mimeType: 'image/webp',
        width: 1 + data.readUIntLE(24, 3),
        height: 1 + data.readUIntLE(27, 3),
      };
    if (kind === 'VP8 ' && data.toString('hex', 23, 26) === '9d012a')
      return {
        mimeType: 'image/webp',
        width: data.readUInt16LE(26) & 0x3fff,
        height: data.readUInt16LE(28) & 0x3fff,
      };
    if (kind === 'VP8L' && data[20] === 0x2f) {
      const dimensions = data.readUInt32LE(21);
      return {
        mimeType: 'image/webp',
        width: 1 + (dimensions & 0x3fff),
        height: 1 + ((dimensions >>> 14) & 0x3fff),
      };
    }
  }
  return undefined;
}
