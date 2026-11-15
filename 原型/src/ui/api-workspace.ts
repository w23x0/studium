import type {
  MaterialOriginalsResponse,
  WorkspaceExcerptResponse,
  WorkspaceSearchResponse,
  WorkspaceSearchSource,
} from '../shared/protocol-workspace.ts';
import { authenticatedUrl, call, qs } from './api.ts';

const materialPath = (projectId: string, material: string) =>
  `/projects/${encodeURIComponent(projectId)}/materials/${encodeURIComponent(material)}`;

export const workspaceApi = {
  search: (
    q: string,
    project?: string,
    signal?: AbortSignal,
    source: WorkspaceSearchSource = 'page',
  ) =>
    call<WorkspaceSearchResponse>(`/workspace/search?${qs({ q, project, source })}`, {
      ...(signal !== undefined ? { signal } : {}),
    }),
  excerpt: (session: string, line: number, signal?: AbortSignal) =>
    call<WorkspaceExcerptResponse>(`/workspace/excerpt?${qs({ session, line })}`, {
      ...(signal !== undefined ? { signal } : {}),
    }),
  originals: (projectId: string, material: string, signal?: AbortSignal) =>
    call<MaterialOriginalsResponse>(`${materialPath(projectId, material)}/originals`, {
      ...(signal !== undefined ? { signal } : {}),
    }),
  originalUrl: (projectId: string, material: string, file: string, download = false) =>
    authenticatedUrl(
      `${materialPath(projectId, material)}/original?${qs({
        file,
        download: download ? 1 : undefined,
      })}`,
    ),
  /** 与全局资料正文搜索同范围，不依赖当前打开的项目。 */
  globalOriginals: (material: string, signal?: AbortSignal) =>
    call<Omit<MaterialOriginalsResponse, 'projectId'>>(
      `/materials/${encodeURIComponent(material)}/originals`,
      {
        ...(signal !== undefined ? { signal } : {}),
      },
    ),
  globalOriginalUrl: (material: string, file: string, download = false) =>
    authenticatedUrl(
      `/materials/${encodeURIComponent(material)}/original?${qs({ file, download: download ? 1 : undefined })}`,
    ),
};
