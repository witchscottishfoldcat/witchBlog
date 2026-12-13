import { useEffect, useState } from 'react';
import { request } from './core/request';
import { OpenAPI } from './core/OpenAPI';

type Page<T> = { items: T[]; total: number; pages: number };
type Query = { availability: string; tags?: string; filter?: string };

export function useManagedPage<T>(url: string, { availability, tags, filter }: Query) {
  const limit = 20;
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; items: T[]; total: number; error?: string }>();
  const key = JSON.stringify([url, page, availability, tags, filter, revision]);
  const current = result?.key === key ? result : undefined;

  useEffect(() => {
    const query = {
      page, size: limit, tags: tags || undefined,
      include_inactive: availability === 'all',
      is_active: availability === 'all' ? undefined : availability === 'active',
      status: filter === 'want-watch' ? 'want_watch' : filter === 'watching' || filter === 'completed' ? filter : undefined,
      is_favorite: filter === 'favorites' || undefined,
      sort_by: filter === 'watching' ? 'progress' : filter === 'completed' ? 'rating' : 'sort_order',
    };
    const pending = request<Page<T>>(OpenAPI, { method: 'GET', url, query });
    let active = true;
    pending.then(({ items, total, pages }) => {
      if (!active) return;
      if (page > Math.max(1, pages)) setPage(Math.max(1, pages));
      else setResult({ key, items, total });
    }).catch(() => {
      if (active) setResult({ key, items: [], total: 0, error: '加载失败，请重试' });
    });
    return () => { active = false; pending.cancel(); };
  }, [url, key, page, availability, tags, filter]);

  return {
    items: current?.items ?? [], total: current?.total ?? 0, loading: !current,
    error: current?.error, page, setPage, limit, reload: () => setRevision(n => n + 1),
  };
}

export interface BatchResult {
  success: number;
  failed: number;
  skipped: number;
  error?: string;
}

export function updateSelectedAnime(action: 'covers' | 'metadata', ids: number[]) {
  if (!ids.length) throw new Error('请先选择条目');
  return request<BatchResult>(OpenAPI, {
    method: 'POST', url: '/api/v1/anime-watchlist/batch-update-' + action,
    query: { ids },
  });
}
