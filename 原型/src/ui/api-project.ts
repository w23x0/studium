import type {
  AddEngineeringDirRequest,
  EngineeringDirView,
  MaterialOwner,
  ProjectHomeResponse,
  ProjectInstructionsResponse,
  ProjectMaterialsResponse,
  UploadsResponse,
} from '../shared/protocol.ts';
import { call } from './api.ts';

const projectPath = (project: string) => `/projects/${encodeURIComponent(project)}`;
const materialPath = (project: string, material: string) =>
  `${projectPath(project)}/materials/${encodeURIComponent(material)}`;

/** 项目主页、资料、长期说明与外部工程目录挂载；上传文件本身沿用 api.upload。 */
export const projectApi = {
  home: (project: string) => call<ProjectHomeResponse>(`${projectPath(project)}/home`),
  materials: (project: string) =>
    call<ProjectMaterialsResponse>(`${projectPath(project)}/materials`),
  uploads: (project: string) => call<UploadsResponse>(`${projectPath(project)}/uploads`),
  setOwner: (project: string, material: string, owner: MaterialOwner) =>
    call<UploadsResponse>(`${materialPath(project, material)}/owner`, {
      method: 'POST',
      body: JSON.stringify({
        owner: owner.kind,
        ...(owner.kind === 'project' ? { projects: owner.projects } : {}),
      }),
    }),
  classify: (project: string, material: string, to: '资料' | '学过的') =>
    call<ProjectMaterialsResponse>(`${materialPath(project, material)}/classification`, {
      method: 'POST',
      body: JSON.stringify({ to }),
    }),
  retry: (project: string, material: string) =>
    call<ProjectMaterialsResponse>(`${projectPath(project)}/materials/retry`, {
      method: 'POST',
      body: JSON.stringify({ material }),
    }),
  remove: (project: string, material: string) =>
    call<ProjectMaterialsResponse>(`${projectPath(project)}/materials`, {
      method: 'POST',
      body: JSON.stringify({ remove: [material] }),
    }),
  instructions: (project: string) =>
    call<ProjectInstructionsResponse>(`${projectPath(project)}/instructions`),
  saveInstructions: (project: string, text: string, expectedLine: number) =>
    call<ProjectInstructionsResponse>(`${projectPath(project)}/instructions`, {
      method: 'PUT',
      body: JSON.stringify({ text, expectedLine }),
    }),
  engineeringDirs: (project: string) =>
    call<{ dirs: EngineeringDirView[] }>(`${projectPath(project)}/engineering-dirs`),
  addEngineeringDir: (project: string, req: AddEngineeringDirRequest) =>
    call<{ dirs: EngineeringDirView[] }>(`${projectPath(project)}/engineering-dirs`, {
      method: 'POST',
      body: JSON.stringify(req),
    }),
  removeEngineeringDir: (project: string, dirId: string) =>
    call<{ dirs: EngineeringDirView[] }>(
      `${projectPath(project)}/engineering-dirs/${encodeURIComponent(dirId)}`,
      { method: 'DELETE' },
    ),
};
