import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { request } from '../../api/client';
import { api } from '../../api/endpoints';
import { management } from '../../api/management';
import { alertReadbackMs, alertsKey, readAlerts } from '../../api/alerts';
import { accessApi } from '../access/api';
import { Status } from '../../components/ui/status';
import { Icon } from '../../components/ui/icon';
import { type StatusSemantic } from '../../lib/status-map';
import { projectBusinessHealth, useBusinessChannels } from '../../api/business-health';
import { useConnection } from '../../realtime/use-admin-socket';
import { DashboardActivity } from './dashboard-activity';
import { DashboardTrend } from './dashboard-trend';
import { Sparkline, useSeries } from './dashboard-series';

type DashboardData = { devices: { total: number; online: number; offline: number; paused: number; byLevel: Record<string, number> };
  sims: { total: number; ready: number; numberKnown: number; needsReview: number }; capability: { smsReady: number; callReady: number; inCall: number };
  channels: { platform: string; state: string; paired: boolean; voiceVerified: boolean | null; busy: boolean; isInbound: boolean }[];
  alerts: { open: number; critical: number } };

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Dashboard laid out after the Graphite reference (docs/design/graphite-preview.html). */
export function Dashboard() {
  const { t, i18n } = useTranslation();
  const connection = useConnection(s => s.state);
  const query = useQuery({ queryKey: ['dashboard'], queryFn: ({ signal }) => request<DashboardData>('/api/dashboard', { signal }), refetchInterval: 30_000 });
  const data = query.data?.data;
  const stale = connection !== 'connected' || query.isError;
  const fmt = (n: unknown) => !stale && isNum(n) ? new Intl.NumberFormat(i18n.language).format(n) : '—';
  return <>
    <div className="page-heading"><h1>{t('dashboard')}</h1></div>
    {query.isPending ? <p role="status">{t('loading')}</p> : !data ? <p role="alert">{t('loadError')}</p> : <>
      {stale && <div className="notice"><Status semantic="unk">{t('dashboardPage.stale')}</Status><span>{t('dashboardPage.staleHelp')}</span></div>}
      <AlertStrip open={stale ? undefined : data.alerts?.open}/>
      <Kpis data={data} stale={stale} fmt={fmt}/>
      <div className="dash-row dash-row-main"><DashboardTrend/><Channels stale={stale}/></div>
      <div className="dash-row dash-row-half"><RecentSms/><RecentCalls/></div>
      <div className="dash-row dash-row-half"><DashboardActivity stale={stale}/></div>
      <section className="panel card"><div className="card-header"><h2>{t('dashboardKpi.capacity')}</h2><Link to="/devices">{t('devices')} →</Link></div>
        <div className="card-body"><dl className="stat-grid">
          {([['capability.devicesNotReachable', data.devices?.offline], ['dashboardPage.paused', data.devices?.paused], ['capability.smsCandidates', data.capability?.smsReady],
            ['capability.callCandidates', data.capability?.callReady], ['capability.recordedBridges', data.capability?.inCall], ['dashboardPage.numberKnown', data.sims?.numberKnown],
            ['device.review', data.sims?.needsReview]] as [string, unknown][]).map(([k, v]) => <div key={k}><dt>{t(k)}</dt><dd className="num">{fmt(v)}</dd></div>)}
          <div><dt>{t('dashboardPage.levels')}</dt><dd className="levels">{['L1', 'L2', 'L3', 'L4', 'L5'].map(l => <span key={l}><b>{l}</b> {fmt(data.devices?.byLevel?.[l])}</span>)}</dd></div>
        </dl><p className="metric-caption">{t('capability.readinessNotice')} · {t('dashboardPage.updated')}: <time dateTime={new Date(query.dataUpdatedAt).toISOString()}>{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' }).format(query.dataUpdatedAt)}</time></p></div>
      </section>
    </>}
  </>;
}

function Kpis({ data, stale, fmt }: { data: DashboardData; stale: boolean; fmt: (n: unknown) => string }) {
  const { t } = useTranslation();
  const day = useSeries('7d');
  const hours = useSeries('24h');
  const sessions = useQuery({ queryKey: ['access', 'sessions', 'dashboard'], queryFn: ({ signal }) => accessApi.sessions(signal), refetchInterval: 30_000 });
  const today = day.data?.points.at(-1);
  const hourly = hours.data?.points ?? [];
  const list = Array.isArray(sessions.data) ? sessions.data : undefined;
  const count = (p: 'sip' | 'smpp') => list?.filter(s => s.protocol === p).length;
  const tiles: { key: string; value: React.ReactNode; sub?: React.ReactNode; spark?: number[]; to: string }[] = [
    { key: 'dashboardKpi.devicesOnline', value: fmt(data.devices?.online), sub: isNum(data.devices?.total) && !stale ? '/' + fmt(data.devices.total) : undefined, to: '/devices' },
    { key: 'dashboardKpi.simsReady', value: fmt(data.sims?.ready), sub: isNum(data.sims?.total) && !stale ? '/' + fmt(data.sims.total) : undefined, to: '/devices' },
    { key: 'dashboardKpi.smsToday', value: today ? <><span className="kpi-sub">{t('dashboardKpi.in')}</span>{fmt(today.smsIn)}<span className="kpi-sub"> · {t('dashboardKpi.out')}</span>{fmt(today.smsOut)}</> : '—',
      spark: hourly.map(p => p.smsIn + p.smsOut), to: '/sms' },
    { key: 'dashboardKpi.callsToday', value: today ? fmt(today.calls) : '—', spark: hourly.map(p => p.calls), to: '/calls' },
    { key: 'dashboardKpi.sipRegistered', value: fmt(count('sip')), to: '/access' },
    { key: 'dashboardKpi.smppBound', value: fmt(count('smpp')), to: '/access' },
  ];
  return <section className="metrics kpis" aria-label={t('dashboard')}>
    {tiles.map(tile => <article className="metric" key={tile.key}>
      <h2><Link to={tile.to}>{t(tile.key)}</Link></h2>
      <div className="metric-value">{tile.value}{tile.sub && <span className="kpi-sub">{tile.sub}</span>}</div>
      {tile.value === '—' && <span className="metric-caption">{t('unknown')}</span>}
      {tile.spark && <Sparkline values={tile.spark}/>}
    </article>)}
  </section>;
}

function AlertStrip({ open }: { open: number | undefined }) {
  const { t } = useTranslation();
  const alerts = useQuery({ queryKey: [...alertsKey, 'dashboard', 'strip'], queryFn: ({ signal }) => readAlerts({ limit: 3, state: 'open', signal }), refetchInterval: alertReadbackMs });
  const rows = Array.isArray(alerts.data?.data) ? alerts.data.data : [];
  if (!rows.length) return null;
  const first = rows[0]!;
  return <div className="alert-strip" role="status"><Icon name="warn"/>
    <b>{t('dashboardKpi.alertCount', { count: isNum(open) && open > 0 ? open : rows.length })}</b>
    <span className="alert-strip-text">{t('alertType.' + first.type, { defaultValue: first.type })}</span>
    <Link to="/alerts">{t('viewAlerts')}</Link></div>;
}

function Channels({ stale }: { stale: boolean }) {
  const { t } = useTranslation();
  const channels = useBusinessChannels();
  const sessions = useQuery({ queryKey: ['access', 'sessions', 'dashboard'], queryFn: ({ signal }) => accessApi.sessions(signal), refetchInterval: 30_000 });
  const info = useQuery({ queryKey: ['access', 'info'], queryFn: ({ signal }) => accessApi.info(signal) });
  const list = Array.isArray(sessions.data) ? sessions.data : undefined;
  const rows: { name: string; semantic: StatusSemantic; state: string; meta: string }[] = ['qq', 'telegram'].map(platform => {
    const c = channels.rows.find(row => row.platform === platform);
    const projection = projectBusinessHealth(c, channels.stale);
    return { name: platform === 'qq' ? 'QQ' : 'Telegram', semantic: projection.semantic,
      state: t('businessHealth.state.' + projection.state),
      meta: [t('businessHealth.transport.' + projection.transport), projection.reason !== 'NONE' ? t('businessHealth.reason.' + projection.reason) : null, projection.stale ? t('businessHealth.staleShort') : null].filter(Boolean).join(' · ') };
  });
  for (const p of ['sip', 'smpp'] as const) {
    const enabled = p === 'sip' ? info.data?.sipEnabled : info.data?.smppEnabled;
    const n = list?.filter(s => s.protocol === p).length;
    const known = !stale && n !== undefined && enabled !== undefined;
    rows.push({ name: p.toUpperCase(), semantic: !known || !enabled ? 'unk' : n! > 0 ? 'ok' : 'warn',
      state: !known ? t('unknown') : !enabled ? t('dashboardAccess.disabled') : t('dashboardAccess.connected', { count: n }),
      meta: p === 'sip' ? t('dashboardAccess.sipHint') : t('dashboardAccess.smppHint') });
  }
  return <section className="panel card"><div className="card-header"><h2>{t('platforms')}</h2><Link to="/channels">{t('channels')} →</Link></div>
    <ul className="status-list">{rows.map(r => <li key={r.name}><strong>{r.name}</strong><Status semantic={r.semantic}>{r.state}</Status><span className="meta">{r.meta}</span></li>)}</ul></section>;
}

const time = (lang: string, at: number) => new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
const sameDay = (at: number) => new Date(at).toDateString() === new Date().toDateString();
const when = (lang: string, at: number) => sameDay(at) ? time(lang, at) : new Intl.DateTimeFormat(lang, { month: '2-digit', day: '2-digit' }).format(at) + ' ' + time(lang, at);

function RecentSms() {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['sms', 'threads', 'dashboard'], queryFn: ({ signal }) => api.threads(undefined, signal), refetchInterval: 30_000 });
  const rows = Array.isArray(q.data?.data) ? q.data.data.slice(0, 5) : [];
  return <section className="panel card"><div className="card-header"><h2>{t('dashboardKpi.recentSms')}</h2><Link to="/sms">{t('dashboardKpi.all')} →</Link></div>
    {q.isPending ? <div className="card-body"><div className="skeleton row-skeleton"/></div> : rows.length === 0 ? <p className="empty">{t('empty')}</p> :
      <div className="table-wrap"><table className="compact"><thead><tr><th>{t('dashboardTrend.time')}</th><th>{t('dashboardKpi.number')}</th><th>{t('dashboardKpi.direction')}</th><th>{t('dashboardKpi.content')}</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.key}><td className="mono muted">{when(i18n.language, r.lastAt)}</td>
          <td className="mono"><Link to={'/sms/' + encodeURIComponent(r.key)}><bdi>{r.peer}</bdi></Link></td>
          <td>{r.lastDirection === 'out' ? <span className="tag tag-out">{t('dashboardKpi.out')}</span> : r.lastDirection === 'in' ? <span className="tag tag-in">{t('dashboardKpi.in')}</span> : '—'}</td>
          <td className="ellipsis">{r.lastBody}</td></tr>)}</tbody></table></div>}
  </section>;
}

function RecentCalls() {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['calls', 'dashboard', 'recent'], queryFn: ({ signal }) => management.calls(undefined, signal), refetchInterval: 30_000 });
  const rows = Array.isArray(q.data?.data) ? q.data.data.slice(0, 5) : [];
  const duration = (a: number, b: number | null) => { if (!b) return '—'; const s = Math.max(0, Math.round((b - a) / 1000)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
  return <section className="panel card"><div className="card-header"><h2>{t('dashboardKpi.recentCalls')}</h2><Link to="/calls">{t('dashboardKpi.all')} →</Link></div>
    {q.isPending ? <div className="card-body"><div className="skeleton row-skeleton"/></div> : rows.length === 0 ? <p className="empty">{t('empty')}</p> :
      <div className="table-wrap"><table className="compact"><thead><tr><th>{t('dashboardTrend.time')}</th><th>{t('dashboardKpi.number')}</th><th>{t('dashboardKpi.type')}</th><th>{t('dashboardKpi.duration')}</th><th>{t('dashboardKpi.result')}</th></tr></thead>
        <tbody>{rows.map(c => <tr key={c.id}><td className="mono muted">{when(i18n.language, c.startedAt)}</td>
          <td className="mono"><Link to={'/calls/' + encodeURIComponent(c.id)}><bdi>{c.peer ?? t('unknown')}</bdi></Link></td>
          <td>{t('callRecord.kinds.' + c.kind, { defaultValue: c.kind })}{c.platform ? ' · ' + (c.platform === 'qq' ? 'QQ' : c.platform === 'telegram' ? 'Telegram' : c.platform.toUpperCase()) : ''}</td>
          <td className="mono">{duration(c.startedAt, c.endedAt)}</td>
          <td>{c.state === 'ended' ? <Status semantic={c.endCause && /fail|error|reject|busy|no_answer|timeout|unreachable|cancel/.test(c.endCause) ? 'warn' : 'ok'}>{t('callRecord.causes.' + (c.endCause ?? 'unknown'), { defaultValue: c.endCause ?? c.state })}</Status>
            : <Status semantic="live">{t('callRecord.states.' + c.state, { defaultValue: c.state })}</Status>}</td></tr>)}</tbody></table></div>}
  </section>;
}
