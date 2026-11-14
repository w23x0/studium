import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ProjectMaterialView,
  ProjectSummary,
  UploadItemView,
} from '../../../shared/protocol.ts';
import { api, subscribeResync } from '../../api.ts';
import { projectApi } from '../../api-project.ts';

interface MaterialData {
  materials: ProjectMaterialView[];
  uploads: UploadItemView[];
  projects: ProjectSummary[];
}

export function useMaterials(projectId: string) {
  const [data, setData] = useState<MaterialData>();
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const sequence = useRef(0);
  const reload = useCallback(async () => {
    const request = ++sequence.current;
    setRefreshing(true);
    try {
      const [materials, uploads, projects] = await Promise.all([
        projectApi.materials(projectId),
        projectApi.uploads(projectId),
        api.projects(),
      ]);
      if (request !== sequence.current) return;
      setData({
        materials: materials.materials,
        uploads: uploads.items,
        projects: projects.projects,
      });
      setError('');
    } catch (e) {
      if (request === sequence.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request === sequence.current) setRefreshing(false);
    }
  }, [projectId]);
  useEffect(() => {
    void reload();
    let debounce: ReturnType<typeof setTimeout> | undefined;
    const resync = subscribeResync(() => {
      void reload();
    });
    const stop = api.events((event) => {
      if (
        event.type !== 'record' ||
        ![
          'project_material',
          'material_classification',
          'upload_routed',
          'material_owner',
          'project_title',
        ].includes(event.record.type)
      )
        return;
      if (debounce !== undefined) clearTimeout(debounce);
      debounce = setTimeout(() => void reload(), 200);
    });
    const visible = () => {
      if (!document.hidden) void reload();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      sequence.current++;
      stop();
      resync();
      if (debounce !== undefined) clearTimeout(debounce);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [reload]);
  const processing = data?.materials.some((m) => m.status === '处理中') === true;
  useEffect(() => {
    // 导入完成更新 source.json，不一定写 SSE 事件；处理中的项目持续读取状态。
    const timer = window.setInterval(
      () => {
        if (!document.hidden) void reload();
      },
      processing ? 3000 : 20000,
    );
    return () => window.clearInterval(timer);
  }, [reload, processing]);
  return { data, error, refreshing, reload, processing };
}
