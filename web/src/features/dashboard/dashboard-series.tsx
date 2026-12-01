import { useQuery } from '@tanstack/react-query';
import { request } from '../../api/client';

export type SeriesPoint = { t: number; smsIn: number; smsOut: number; calls: number };
export type SeriesRange = '24h' | '7d' | '30d';
export type Series = { range: SeriesRange; bucket: 'hour' | 'day'; points: SeriesPoint[] };

/** Shared by the KPI tiles and the activity chart so one request serves both. */
export function useSeries(range: SeriesRange) {
  const tz = -new Date().getTimezoneOffset();
  return useQuery({
    queryKey: ['dashboard', 'series', range, tz],
    queryFn: async ({ signal }) => {
      const value = (await request<Series>('/api/dashboard/series?range=' + range + '&tz=' + tz, { signal })).data;
      return value && Array.isArray(value.points) ? value : null;
    },
    refetchInterval: 60_000,
  });
}

export function Sparkline({ values, label }: { values: number[]; label?: string }) {
  if (values.length < 2) return null;
  const max = Math.max(1, ...values);
  const points = values.map((v, i) => (i * 60 / (values.length - 1)).toFixed(1) + ',' + (19 - v / max * 17).toFixed(1)).join(' ');
  return <svg className="spark" viewBox="0 0 60 20" preserveAspectRatio="none" aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label}>
    <polyline points={points}/>
  </svg>;
}
