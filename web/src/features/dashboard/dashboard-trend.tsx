import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { request } from '../../api/client';

type Point = { t: number; smsIn: number; smsOut: number; calls: number };
type Series = { range: Range; bucket: 'hour' | 'day'; points: Point[] };
type Range = '24h' | '7d' | '30d';
const ranges: Range[] = ['24h', '7d', '30d'];
const W = 720, H = 180;

/** SMS and call activity chart (Graphite design spec §8.8): stacked SMS bars plus a call line, with a data table for screen readers. */
export function DashboardTrend() {
  const { t, i18n } = useTranslation();
  const [range, setRange] = useState<Range>('24h');
  const [hover, setHover] = useState<number | null>(null);
  const tableId = useId();
  const tz = -new Date().getTimezoneOffset();
  const query = useQuery({ queryKey: ['dashboard', 'series', range, tz],
    queryFn: ({ signal }) => request<Series>('/api/dashboard/series?range=' + range + '&tz=' + tz, { signal }), refetchInterval: 60_000 });
  const series = query.data?.data;
  const points = series?.points ?? [];
  const max = Math.max(4, ...points.map(p => Math.max(p.smsIn + p.smsOut, p.calls)));
  const step = points.length ? W / points.length : W;
  const y = (v: number) => H - (v / max) * (H - 8);
  const label = (time: number) => new Intl.DateTimeFormat(i18n.language, series?.bucket === 'day'
    ? { month: '2-digit', day: '2-digit' } : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(time);
  const ticks = points.length ? [0, Math.floor(points.length / 4), Math.floor(points.length / 2), Math.floor(points.length * 3 / 4), points.length - 1] : [];
  const totals = points.reduce((a, p) => ({ smsIn: a.smsIn + p.smsIn, smsOut: a.smsOut + p.smsOut, calls: a.calls + p.calls }), { smsIn: 0, smsOut: 0, calls: 0 });
  const focus = hover !== null ? points[hover] : undefined;
  return <section className="panel trend-panel" aria-labelledby={tableId + '-title'}>
    <div className="panel-heading">
      <h2 id={tableId + '-title'}>{t('dashboardTrend.title')}</h2>
      <div className="legend" aria-hidden="true">
        <span><i className="swatch swatch-in"/>{t('dashboardTrend.smsIn')}</span><span><i className="swatch swatch-out"/>{t('dashboardTrend.smsOut')}</span>
        <span><i className="swatch swatch-call"/>{t('dashboardTrend.calls')}</span>
      </div>
      <div className="segmented" role="radiogroup" aria-label={t('dashboardTrend.range')}>
        {ranges.map(r => <button key={r} type="button" role="radio" aria-checked={range === r} onClick={() => setRange(r)}>{t('dashboardTrend.ranges.' + r)}</button>)}
      </div>
    </div>
    {query.isPending ? <div className="skeleton chart-skeleton" role="status" aria-label={t('loading')}/> : query.isError || !series
      ? <p className="empty">{t('dashboardTrend.unavailable')}</p>
      : <>
        <p className="trend-totals"><span>{t('dashboardTrend.smsIn')} <b className="num">{totals.smsIn}</b></span>
          <span>{t('dashboardTrend.smsOut')} <b className="num">{totals.smsOut}</b></span><span>{t('dashboardTrend.calls')} <b className="num">{totals.calls}</b></span>
          {focus && <span className="trend-focus">{label(focus.t)} · {t('dashboardTrend.smsIn')} {focus.smsIn} · {t('dashboardTrend.smsOut')} {focus.smsOut} · {t('dashboardTrend.calls')} {focus.calls}</span>}</p>
        <svg className="chart" viewBox={'0 0 ' + W + ' ' + H} preserveAspectRatio="none" aria-hidden="true" onMouseLeave={() => setHover(null)}>
          {[0.25, 0.5, 0.75, 1].map(f => <line key={f} className="chart-grid" x1="0" x2={W} y1={y(max * f) + .5} y2={y(max * f) + .5}/>)}
          {points.map((p, i) => <g key={p.t} onMouseEnter={() => setHover(i)}>
            <rect className="chart-hit" x={i * step} y="0" width={step} height={H}/>
            {hover === i && <rect className="chart-hover" x={i * step} y="0" width={step} height={H}/>}
            <rect className="bar-in" x={i * step + step * .2} y={y(p.smsIn)} width={step * .6} height={H - y(p.smsIn)} rx="1.5"/>
            <rect className="bar-out" x={i * step + step * .2} y={y(p.smsIn + p.smsOut)} width={step * .6} height={y(p.smsIn) - y(p.smsIn + p.smsOut)} rx="1.5"/>
          </g>)}
          <polyline className="line-call" points={points.map((p, i) => (i * step + step / 2) + ',' + y(p.calls)).join(' ')}/>
        </svg>
        <div className="chart-axis" aria-hidden="true">{ticks.map(i => <span key={i}>{label(points[i]!.t)}</span>)}</div>
        <table className="sr-only"><caption>{t('dashboardTrend.title')}</caption><thead><tr><th>{t('dashboardTrend.time')}</th><th>{t('dashboardTrend.smsIn')}</th>
          <th>{t('dashboardTrend.smsOut')}</th><th>{t('dashboardTrend.calls')}</th></tr></thead>
          <tbody>{points.map(p => <tr key={p.t}><td>{label(p.t)}</td><td>{p.smsIn}</td><td>{p.smsOut}</td><td>{p.calls}</td></tr>)}</tbody></table>
      </>}
  </section>;
}
