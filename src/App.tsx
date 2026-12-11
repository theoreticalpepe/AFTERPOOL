import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  Database,
  ExternalLink,
  LayoutDashboard,
  Menu,
  RefreshCw,
  Search,
  ShieldAlert,
  Waves,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { activityStatus, afterlifeIndex, candleActivityTrend, cohortByDay, dataCompleteness, marketResearchStatus } from './analytics/metrics';
import { getMarket, getMarkets, getOhlcv, getPersistedDatasetOverview } from './services/api';
import type { Candle, Market, MarketsResponse, OhlcvResponse, PersistedDatasetOverview } from './types';

type Section = 'overview' | 'markets' | 'cohorts' | 'reports';
const money = (value: number | null | undefined, digits = 0) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: digits }).format(value);
const compactMoney = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 }).format(value);
const number = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value) ? '—' : new Intl.NumberFormat('en-US').format(value);
const formatDate = (date: string | number | null, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) =>
  date ? new Intl.DateTimeFormat('en-US', options).format(new Date(date)) : 'Not provided';
const formatExactDate = (date: string | null) =>
  date ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(date)) + ' UTC' : 'Not provided';

function StatusTag({ status }: { status: string }) {
  const tone = status === 'Active' ? 'positive' : status === 'Declining activity' ? 'warning' : status === 'Insufficient data' ? 'muted' : 'quiet';
  return <span className={`status-tag ${tone}`}><span className="status-dot" />{status}</span>;
}

function MetricCard({ label, value, note, icon: Icon, trend }: {
  label: string;
  value: string;
  note: string;
  icon: typeof Activity;
  trend?: 'up' | 'down';
}) {
  return (
    <article className="metric-card">
      <div className="metric-top">
        <span className="metric-label">{label}</span>
        <span className="metric-icon"><Icon size={16} strokeWidth={1.7} /></span>
      </div>
      <div className="metric-value">{value}</div>
      <div className="metric-note">
        {trend === 'up' && <ArrowUpRight size={13} className="text-green" />}
        {trend === 'down' && <ArrowDownRight size={13} className="text-muted" />}
        {note}
      </div>
    </article>
  );
}

function MarketTable({ markets, onSelect, compact = false }: {
  markets: Market[];
  onSelect: (market: Market) => void;
  compact?: boolean;
}) {
  return (
    <div className="table-scroll">
      <table className="market-table">
        <thead>
          <tr>
            <th>Market</th>
            <th>First observed pool</th>
            <th>Price (USD)</th>
            <th>Volume · 24h</th>
            {!compact && <th>Reserve · current</th>}
            <th>Swap activity · 24h</th>
            <th>Observation</th>
            <th aria-label="Open research" />
          </tr>
        </thead>
        <tbody>
          {markets.map((market) => {
            const status = activityStatus(market);
            return (
              <tr key={market.id} onClick={() => onSelect(market)} tabIndex={0} onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') onSelect(market);
              }}>
                <td>
                  <div className="market-name">{market.symbol}<span className="pair-quote">/{market.quoteSymbol ?? '—'}</span></div>
                  <div className="market-subname">{market.tokenName ?? 'Token name unavailable'} <span>·</span> {market.dex ?? 'DEX not provided'}</div>
                </td>
                <td>
                  <div className="table-primary">{formatDate(market.poolCreatedAt, { month: 'short', day: 'numeric', year: 'numeric' })}</div>
                  <div className="table-secondary">Pool creation · UTC</div>
                </td>
                <td className="table-primary">{money(market.priceUsd, market.priceUsd !== null && market.priceUsd < 0.01 ? 8 : 4)}</td>
                <td className="table-primary">{compactMoney(market.volume24hUsd)}</td>
                {!compact && <td className="table-primary">{compactMoney(market.reserveUsd)}</td>}
                <td>
                  <div className="table-primary">{market.buys24h === null || market.sells24h === null ? '—' : number(market.buys24h + market.sells24h)}</div>
                  <div className="table-secondary">
                    {market.buys24h === null || market.sells24h === null ? 'Not provided' : `${number(market.buys24h)} buys · ${number(market.sells24h)} sells`}
                  </div>
                </td>
                <td><StatusTag status={status} /></td>
                <td><button className="row-open" aria-label={`Research ${market.symbol}`} onClick={(event) => { event.stopPropagation(); onSelect(market); }}><ChevronRight size={17} /></button></td>
              </tr>
            );
          })}
          {markets.length === 0 && <tr><td colSpan={compact ? 7 : 8} className="empty-table">No markets match this search.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function App() {
  const [response, setResponse] = useState<MarketsResponse | null>(null);
  const [persisted, setPersisted] = useState<PersistedDatasetOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [marketPage, setMarketPage] = useState(1);
  const [section, setSection] = useState<Section>('overview');
  const [selected, setSelected] = useState<Market | null>(null);
  const [detailMarket, setDetailMarket] = useState<Market | null>(null);
  const [detailUpdatedAt, setDetailUpdatedAt] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [ohlcv, setOhlcv] = useState<OhlcvResponse | null>(null);
  const [ohlcvLoading, setOhlcvLoading] = useState(false);
  const [ohlcvError, setOhlcvError] = useState<string | null>(null);
  const [inactivityHours, setInactivityHours] = useState(24);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setResponse(await getMarkets(marketPage));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to load market observations.');
    } finally {
      setLoading(false);
    }
  }, [marketPage]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    let active = true;
    getPersistedDatasetOverview()
      .then((overview) => { if (active) setPersisted(overview); })
      .catch(() => { if (active) setPersisted(null); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!selected?.poolAddress) {
      setOhlcv(null);
      setDetailMarket(null);
      setDetailUpdatedAt(null);
      return;
    }
    let active = true;
    setDetailMarket(selected);
    setDetailError(null);
    setOhlcvLoading(true);
    setOhlcvError(null);
    setOhlcv(null);
    getMarket(selected.poolAddress)
      .then((result) => {
        if (active) {
          setDetailMarket(result.market);
          setDetailUpdatedAt(result.lastUpdated);
        }
      })
      .catch((caught: unknown) => { if (active) setDetailError(caught instanceof Error ? caught.message : 'Unable to load current pool details.'); });
    getOhlcv(selected.poolAddress)
      .then((result) => { if (active) setOhlcv(result); })
      .catch((caught: unknown) => { if (active) setOhlcvError(caught instanceof Error ? caught.message : 'Unable to load history.'); })
      .finally(() => { if (active) setOhlcvLoading(false); });
    return () => { active = false; };
  }, [selected]);

  const markets = response?.markets ?? [];
  const cohorts = useMemo(() => cohortByDay(markets), [markets]);
  const filteredMarkets = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return markets;
    return markets.filter((market) => [market.symbol, market.tokenName, market.poolName, market.poolAddress, market.dex]
      .some((value) => value?.toLowerCase().includes(needle)));
  }, [markets, query]);
  const activeMarkets = markets.filter((market) => activityStatus(market) === 'Active');
  const reportableMarkets = markets.filter((market) => market.buys24h !== null && market.sells24h !== null);
  const activeRate = reportableMarkets.length ? (activeMarkets.length / reportableMarkets.length) * 100 : null;
  const totalVolume = markets.reduce((sum, market) => sum + (market.volume24hUsd ?? 0), 0);

  const openMarket = (market: Market) => {
    setSelected(market);
    setDetailMarket(market);
    setDetailUpdatedAt(response?.lastUpdated ?? null);
    setMobileNavOpen(false);
  };
  const navigate = (next: Section) => {
    setSection(next);
    setSelected(null);
    if (next !== 'markets') setMarketPage(1);
    setMobileNavOpen(false);
  };

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? 'mobile-open' : ''}`}>
        <div className="brand">
          <div className="brand-mark"><Waves size={19} strokeWidth={2} /></div>
          <div className="brand-wordmark">AFTER<span>POOL</span><small>MARKET OBSERVATORY</small></div>
          <button className="mobile-close" onClick={() => setMobileNavOpen(false)} aria-label="Close navigation"><X size={18} /></button>
        </div>
        <div className="network-select"><span className="solana-mark">S</span><span>Solana network</span><ChevronDown size={14} /></div>
        <div className="nav-caption">WORKSPACE</div>
        <nav className="primary-nav" aria-label="Primary navigation">
          <button className={section === 'overview' && !selected ? 'nav-item selected' : 'nav-item'} onClick={() => navigate('overview')}><LayoutDashboard size={17} />Overview</button>
          <button className={section === 'markets' && !selected ? 'nav-item selected' : 'nav-item'} onClick={() => navigate('markets')}><Activity size={17} />Market observatory<span className="nav-count">{markets.length}</span></button>
          <button className={section === 'cohorts' && !selected ? 'nav-item selected' : 'nav-item'} onClick={() => navigate('cohorts')}><BarChart3 size={17} />Cohort analytics</button>
          <button className={section === 'reports' && !selected ? 'nav-item selected' : 'nav-item'} onClick={() => navigate('reports')}><Database size={17} />Research reports</button>
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-rule" />
          <div className="source-card">
            <span className={`source-indicator ${response?.mode === 'live' ? 'live' : ''}`} />
            <div><strong>{response?.mode === 'live' ? (response.freshness === 'cached' ? 'Persisted research dataset' : 'Live data connection') : 'Demo environment'}</strong><small>{response?.mode === 'live' ? response.source : 'Synthetic sample fixtures'}</small></div>
          </div>
          <div className="sidebar-footer">Independent research · Not financial advice</div>
        </div>
      </aside>

      {mobileNavOpen && <button className="nav-backdrop" onClick={() => setMobileNavOpen(false)} aria-label="Close navigation overlay" />}

      <main className="main-content">
        <header className="topbar">
          <button className="mobile-menu" onClick={() => setMobileNavOpen(true)} aria-label="Open navigation"><Menu size={19} /></button>
          <div className="breadcrumb"><span>Solana</span><ChevronRight size={14} /><strong>{selected ? 'Market research' : sectionLabel(section)}</strong></div>
          <div className="topbar-actions">
            <div className="updated-indicator"><span className={`source-indicator ${response?.mode === 'live' ? 'live' : ''}`} />{response?.freshness === 'cached' ? 'Cached data' : response?.mode === 'live' ? 'Live data' : 'Demo data'}</div>
            <button className="icon-button refresh-button" onClick={() => void refresh()} disabled={loading} title="Refresh observations" aria-label="Refresh observations"><RefreshCw size={16} className={loading ? 'spinning' : ''} /></button>
          </div>
        </header>

        <div className="content-wrap">
          {response?.mode === 'demo' && (
            <div className="demo-banner"><CircleHelp size={15} /><span><strong>Demonstration mode</strong> — all markets, identifiers and chart values below are synthetic examples, not real Solana data.</span><a href="#methodology" onClick={() => setSection('reports')}>Data notes <ArrowRight size={13} /></a></div>
          )}

          {persisted?.available && (
            <div className="demo-banner persisted-banner"><Database size={15} /><span><strong>Persisted research available</strong> — {persisted.poolCount} pools and {persisted.snapshotCount} market snapshots in the longitudinal dataset.</span></div>
          )}

          {error && <div className="error-banner" role="alert"><ShieldAlert size={17} /><div><strong>Market data unavailable</strong><span>{error}</span></div><button onClick={() => void refresh()}>Retry</button></div>}

          {selected ? (
            <MarketDetail
              market={detailMarket ?? selected}
              mode={response?.mode ?? 'demo'}
              candles={ohlcv?.candles ?? []}
              ohlcvSource={ohlcv?.source ?? ''}
              ohlcvFreshness={ohlcv?.freshness ?? null}
              lastUpdated={detailUpdatedAt}
              loading={ohlcvLoading}
              error={ohlcvError}
              detailError={detailError}
              inactivityHours={inactivityHours}
              setInactivityHours={setInactivityHours}
              onBack={() => setSelected(null)}
            />
          ) : section === 'overview' ? (
            <Overview
              markets={markets}
              cohorts={cohorts}
              activeRate={activeRate}
              totalVolume={totalVolume}
              loading={loading}
              onSelect={openMarket}
              onViewAll={() => navigate('markets')}
              lastUpdated={response?.lastUpdated ?? null}
            />
          ) : section === 'markets' ? (
            <MarketsPage
              markets={filteredMarkets}
              query={query}
              setQuery={setQuery}
              onSelect={openMarket}
              loading={loading}
              page={response?.page ?? 1}
              hasNextPage={response?.hasNextPage ?? false}
              onPageChange={setMarketPage}
            />
          ) : section === 'cohorts' ? (
            <CohortsPage cohorts={cohorts} markets={markets} loading={loading} />
          ) : (
            <ReportsPage
              markets={markets}
              cohorts={cohorts}
              reportableMarkets={reportableMarkets}
              activeRate={activeRate}
              loading={loading}
              persisted={persisted}
            />
          )}
        </div>
      </main>
    </div>
  );
}

function sectionLabel(section: Section) {
  return { overview: 'Overview', markets: 'Market observatory', cohorts: 'Cohort analytics', reports: 'Research reports' }[section];
}

function PageHeading({ eyebrow, title, description, right }: { eyebrow: string; title: string; description: string; right?: React.ReactNode }) {
  return <div className="page-heading"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{description}</p></div>{right}</div>;
}

function Overview({ markets, cohorts, activeRate, totalVolume, loading, onSelect, onViewAll, lastUpdated }: {
  markets: Market[];
  cohorts: ReturnType<typeof cohortByDay>;
  activeRate: number | null;
  totalVolume: number;
  loading: boolean;
  onSelect: (market: Market) => void;
  onViewAll: () => void;
  lastUpdated: string | null;
}) {
  const activityChart = cohorts.slice(-10).map((cohort) => ({
    ...cohort,
    label: formatDate(cohort.date),
  }));
  return (
    <>
      <PageHeading eyebrow="THE SOLANA MARKET SURVIVAL OBSERVATORY" title="Market overview" description="A measured look at which pools are active, and what the available data can actually tell us." right={<span className="date-range"><Clock3 size={14} />Current snapshot</span>} />
      {loading && !markets.length ? <LoadingPanel label="Loading market observations…" /> : (
        <>
          <div className="metric-grid">
            <MetricCard label="Markets observed" value={number(markets.length)} note="Pools in the loaded observation set" icon={Waves} />
            <MetricCard label="Measurable activity" value={activeRate === null ? '—' : `${activeRate.toFixed(0)}%`} note={`${number(markets.filter((market) => market.buys24h !== null && market.sells24h !== null).length)} markets with 24h swap counts`} icon={Activity} trend={activeRate !== null && activeRate > 0 ? 'up' : undefined} />
            <MetricCard label="Observed volume · 24h" value={compactMoney(totalVolume)} note="Sum of reported pool volumes" icon={BarChart3} />
            <MetricCard label="Historical coverage" value="On demand" note="Daily OHLCV when available" icon={Database} />
          </div>
          <div className="overview-grid">
            <section className="panel cohort-overview">
              <div className="panel-heading"><div><div className="eyebrow">OBSERVATION COHORTS</div><h2>Pool creation by day</h2></div><span className="panel-caption">Observed dataset only</span></div>
              {activityChart.length ? (
                <div className="chart-area">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={activityChart} margin={{ top: 8, right: 6, left: -18, bottom: 0 }}>
                      <CartesianGrid stroke="#24262d" vertical={false} />
                      <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: '#858791', fontSize: 11 }} />
                      <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: '#858791', fontSize: 11 }} />
                      <Tooltip content={<CohortTooltip />} cursor={{ fill: 'rgba(255,255,255,.025)' }} />
                      <Bar dataKey="markets" name="Markets" radius={[4, 4, 0, 0]} maxBarSize={34}>
                        {activityChart.map((entry, index) => <Cell key={entry.date} fill={index === activityChart.length - 1 ? '#a999ff' : '#6553a8'} fillOpacity={index === activityChart.length - 1 ? 1 : 0.66} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : <EmptyState title="No cohort data" message="Pool creation timestamps were not present in the current dataset." />}
              <div className="chart-footnote"><span><i className="legend-dot violet" />Observed pools</span><span>Pool creation date · UTC</span></div>
            </section>
            <section className="panel activity-summary">
              <div className="panel-heading"><div><div className="eyebrow">OBSERVED ACTIVITY</div><h2>Current snapshot</h2></div><span className="live-label"><span className="source-indicator live" />Provider observation</span></div>
              <div className="activity-summary-body">
                <div className="activity-big-number">{number(activeMarketsCount(markets))}<span>/{number(markets.length)}</span></div>
                <p>pools with at least one reported swap in the last 24 hours</p>
                <div className="activity-track"><span style={{ width: `${activeRate ?? 0}%` }} /></div>
                <div className="activity-legend"><span>Measured active</span><strong>{activeRate === null ? '—' : `${activeRate.toFixed(1)}%`}</strong></div>
                <div className="summary-separator" />
                <div className="summary-meta"><span>Data updated</span><strong>{lastUpdated ? formatDate(lastUpdated, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }) + ' UTC' : '—'}</strong></div>
                <div className="summary-meta"><span>Source</span><strong>{markets[0]?.source ?? 'Awaiting data'}</strong></div>
              </div>
            </section>
          </div>
          <section className="panel market-list-panel">
            <div className="panel-heading"><div><div className="eyebrow">LATEST OBSERVATIONS</div><h2>Market observatory</h2></div><button className="text-button" onClick={onViewAll}>View all markets <ArrowRight size={15} /></button></div>
            <MarketTable markets={markets.slice(0, 6)} onSelect={onSelect} compact />
          </section>
          <div className="snapshot-note"><CircleHelp size={14} /><span>Activity is a snapshot, not a survival score. A zero 24-hour swap count alone does not establish that a market is inactive.</span></div>
        </>
      )}
    </>
  );
}

function activeMarketsCount(markets: Market[]) {
  return markets.filter((market) => activityStatus(market) === 'Active').length;
}

function CohortTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload?: { date: string; markets: number; activityRate: number | null; measurable: number } }> }) {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const cohort = payload[0].payload;
  return <div className="chart-tooltip"><strong>{formatDate(cohort.date, { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</strong><span>{cohort.markets} observed pools</span><span>{cohort.activityRate === null ? 'Activity not measurable' : `${cohort.activityRate.toFixed(1)}% with 24h swaps`}</span><small>{cohort.measurable} with reported counts</small></div>;
}

function MarketsPage({ markets, query, setQuery, onSelect, loading, page, hasNextPage, onPageChange }: {
  markets: Market[];
  query: string;
  setQuery: (value: string) => void;
  onSelect: (market: Market) => void;
  loading: boolean;
  page: number;
  hasNextPage: boolean;
  onPageChange: (page: number) => void;
}) {
  return (
    <>
      <PageHeading eyebrow="OBSERVED POOLS" title="Market observatory" description="Explore observed pools. First observed pool creation is not necessarily a token's original launch date." right={<span className="date-range"><Waves size={14} />Solana · market data</span>} />
      <section className="panel full-table-panel">
        <div className="list-toolbar">
          <div><strong>{number(markets.length)}</strong><span> markets in this view</span></div>
          <label className="search-field"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name, symbol, pool…" aria-label="Search observed markets" />{query && <button onClick={() => setQuery('')} aria-label="Clear search"><X size={14} /></button>}</label>
        </div>
        {loading && !markets.length ? <LoadingPanel label="Loading observed pools…" /> : <MarketTable markets={markets} onSelect={onSelect} />}
        <div className="pagination">
          <span>Page {page} · {markets.length} pools shown</span>
          <div>
            <button onClick={() => onPageChange(page - 1)} disabled={page <= 1 || loading}><ArrowLeft size={13} />Previous</button>
            <button onClick={() => onPageChange(page + 1)} disabled={!hasNextPage || loading}>Next<ArrowRight size={13} /></button>
          </div>
        </div>
        <div className="table-disclaimer"><CircleHelp size={14} /><span>Reserve is a current provider-reported snapshot, not historical liquidity. Missing fields are shown as unavailable.</span></div>
      </section>
    </>
  );
}

function CohortsPage({ cohorts, markets, loading }: { cohorts: ReturnType<typeof cohortByDay>; markets: Market[]; loading: boolean }) {
  return (
    <>
      <PageHeading eyebrow="POOL CREATION COHORTS" title="Cohort analytics" description="Compare observed pool groups by their provider-reported creation date. Activity means at least one reported buy or sell in the last 24 hours." right={<span className="date-range"><BarChart3 size={14} />{cohorts.length} date cohorts</span>} />
      <div className="notice-box"><CircleHelp size={16} /><p><strong>Snapshot, not longitudinal retention.</strong> The new-pools feed covers pools created in the past 48 hours and returns up to 20 per page. Persisted observations are available, but a single collection run cannot establish activity retention over time or represent the full Solana market.</p></div>
      {loading && !markets.length ? <LoadingPanel label="Loading cohort observations…" /> : (
        <>
          <section className="panel cohort-chart-panel">
            <div className="panel-heading"><div><div className="eyebrow">COHORT COMPARISON</div><h2>Observed pools per creation date</h2></div><span className="panel-caption">Date range in loaded dataset</span></div>
            {cohorts.length ? (
              <div className="large-chart">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={cohorts} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}>
                    <CartesianGrid stroke="#24262d" vertical={false} />
                    <XAxis dataKey="date" tickFormatter={(value: string) => formatDate(value)} axisLine={false} tickLine={false} tick={{ fill: '#858791', fontSize: 11 }} />
                    <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: '#858791', fontSize: 11 }} />
                    <Tooltip content={<CohortTooltip />} cursor={{ fill: 'rgba(255,255,255,.025)' }} />
                    <Bar dataKey="markets" name="Observed pools" fill="#8270d4" radius={[5, 5, 0, 0]} maxBarSize={44} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <EmptyState title="No pool creation dates available" message="Cohort comparisons require provider-reported pool creation timestamps." />}
          </section>
          <section className="panel cohort-table-panel">
            <div className="panel-heading"><div><div className="eyebrow">COHORT BREAKDOWN</div><h2>Measured activity and volume</h2></div><span className="panel-caption">{markets.length} pools total</span></div>
            <div className="table-scroll"><table className="market-table cohort-table"><thead><tr><th>Pool creation date · UTC</th><th>Markets observed</th><th>Activity measurable</th><th>With 24h swaps</th><th>24h volume · snapshot</th></tr></thead><tbody>
              {cohorts.map((cohort) => <tr key={cohort.date}><td className="table-primary">{formatDate(cohort.date, { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</td><td className="table-primary">{number(cohort.markets)}</td><td className="table-primary">{number(cohort.measurable)} <span className="table-secondary">/ {number(cohort.markets)}</span></td><td>{cohort.activityRate === null ? '—' : <div className="rate-cell"><strong>{cohort.activityRate.toFixed(1)}%</strong><span>{cohort.active} of {cohort.measurable}</span></div>}</td><td className="table-primary">{compactMoney(cohort.volumeUsd)}</td></tr>)}
              {!cohorts.length && <tr><td colSpan={5} className="empty-table">No cohort data available.</td></tr>}
            </tbody></table></div>
            <div className="table-disclaimer"><CircleHelp size={14} /><span>The percentage denominator includes only pools with reported 24-hour buy and sell counts. It is not a survival rate.</span></div>
          </section>
        </>
      )}
    </>
  );
}

function ReportsPage({ markets, cohorts, reportableMarkets, activeRate, loading, persisted }: {
  markets: Market[];
  cohorts: ReturnType<typeof cohortByDay>;
  reportableMarkets: Market[];
  activeRate: number | null;
  loading: boolean;
  persisted: PersistedDatasetOverview | null;
}) {
  const noActivity = reportableMarkets.filter((market) => activityStatus(market) === 'No 24h swaps').length;
  const totalVolume = markets.reduce((sum, market) => sum + (market.volume24hUsd ?? 0), 0);
  const latestCohort = cohorts[cohorts.length - 1];
  return (
    <>
      <PageHeading eyebrow="AUTOMATED OBSERVATIONS" title="Research reports" description="Data-derived snapshots with explicit coverage notes. Interpretations are kept separate from measured values." right={<span className="date-range"><Database size={14} />Generated from current dataset</span>} />
      {loading && !markets.length ? <LoadingPanel label="Preparing report from observations…" /> : (
        <>
          <article className="report-card featured-report">
            <div className="report-topline"><span className="report-kind">MARKET ACTIVITY · CURRENT SNAPSHOT</span><span className="report-generated"><Clock3 size={13} />{new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date())} UTC</span></div>
            <h2>Activity in the observed dataset</h2>
            <p className="report-intro">This summary describes only the pools returned to AFTERPOOL at the time of this request. It is not an ecosystem-wide estimate.</p>
            <div className="report-stat-row">
              <div><strong>{number(markets.length)}</strong><span>markets observed</span></div>
              <div><strong>{activeRate === null ? '—' : `${activeRate.toFixed(1)}%`}</strong><span>with measurable 24h activity</span></div>
              <div><strong>{compactMoney(totalVolume)}</strong><span>reported 24h volume</span></div>
            </div>
            <div className="report-observation"><div className="eyebrow">MEASURED OBSERVATION</div><p>{reportableMarkets.length} of {markets.length} returned pools include both 24-hour buy and sell counts. Among those, {activeMarketsCount(markets)} reported at least one swap and {noActivity} reported zero swaps during that window.</p></div>
            <div className="report-interpretation"><div className="eyebrow">INTERPRETATION & LIMITS</div><p>A zero 24-hour swap count is not proof that a pool is permanently inactive. This one-time snapshot cannot show retention, decline over time, or causation. The current new-pools endpoint includes pools created within the past 48 hours only.</p></div>
          </article>
          <div className="report-grid">
            <article className="report-card small-report"><span className="report-kind">COHORT ACTIVITY</span><h3>Creation-date comparison</h3>
              {latestCohort ? <p>The latest observed creation-date cohort contains <strong>{latestCohort.markets} pools</strong>. 24-hour activity was measurable for {latestCohort.measurable}; {latestCohort.activityRate === null ? 'no activity percentage can be calculated.' : `${latestCohort.activityRate.toFixed(1)}% of measurable pools had at least one swap.`}</p> : <p>No cohort summary is available because pool creation timestamps are missing.</p>}
              <span className="report-footnote">Cohort means first provider-reported pool creation date, not token launch date.</span>
            </article>
            <article className="report-card small-report"><span className="report-kind">DATA COVERAGE</span><h3>What is and isn't measured</h3>
              <p>{number(markets.filter((market) => market.reserveUsd !== null).length)} of {markets.length} pools have a current reserve figure. This dataset contains no historical reserve series, so liquidity persistence is not measured.</p>
              <span className="report-footnote">Daily OHLCV observations are persisted. Repeated scheduled captures are needed before long-term activity retention can be inferred.</span>
            </article>
            <article className="report-card small-report"><span className="report-kind">PERSISTED DATA</span><h3>Collection status</h3>
              {persisted?.available ? (
                <p>{number(persisted.poolCount)} pools, {number(persisted.snapshotCount)} snapshots, {number(persisted.ohlcvCount)} OHLCV revisions, and {number(persisted.gapCount)} collection gaps are available in the local persisted dataset.</p>
              ) : (
                <p>No persisted observations are available in the application data directory. Live and demo market views do not become historical evidence unless collection runs persist them.</p>
              )}
              <span className="report-footnote">{persisted?.latestCollectionAt ? `Latest snapshot: ${formatExactDate(persisted.latestCollectionAt)}` : 'Latest collection timestamp unavailable'}</span>
            </article>
          </div>
          <section id="methodology" className="panel methodology-panel">
            <div className="panel-heading"><div><div className="eyebrow">RESEARCH METHODOLOGY</div><h2>Definitions & limitations</h2></div><CircleHelp size={17} className="text-muted" /></div>
            <div className="methodology-grid">
              <div><strong>Measurable activity</strong><p>Both 24-hour buy and sell counts are present. A market is active in this snapshot if those counts sum to more than zero.</p></div>
              <div><strong>Declining activity</strong><p>Only surfaced in a detail view when at least six daily OHLCV candles exist and mean volume in the latest three is at least 40% lower than the preceding three.</p></div>
              <div><strong>Inactive under rule</strong><p>Only available in detail when OHLCV observations span at least seven days and the latest trade candle is older than the selected inactivity threshold.</p></div>
              <div><strong>Liquidity persistence</strong><p>Not calculated. The provider returns a current reserve snapshot, not historical reserve observations.</p></div>
                <div><strong>Market Afterlife Index</strong><p>Experimental only: 40% 24-hour activity persistence, 30% OHLCV volume consistency, and 30% trend persistence. It requires six candles and both swap counts. It is not scientifically validated.</p></div>
            </div>
            <div className="methodology-note"><ShieldAlert size={15} /><span>These descriptive rules are not validated survival models and provide no safety, legitimacy, or investment assessment.</span></div>
          </section>
        </>
      )}
    </>
  );
}

function MarketDetail({ market, mode, candles, ohlcvSource, ohlcvFreshness, lastUpdated, loading, error, detailError, inactivityHours, setInactivityHours, onBack }: {
  market: Market;
  mode: 'live' | 'demo';
  candles: Candle[];
  ohlcvSource: string;
  ohlcvFreshness: OhlcvResponse['freshness'] | null;
  lastUpdated: string | null;
  loading: boolean;
  error: string | null;
  detailError: string | null;
  inactivityHours: number;
  setInactivityHours: (value: number) => void;
  onBack: () => void;
}) {
  const completeness = dataCompleteness(market);
  const afterlife = afterlifeIndex(market, candles);
  const activityCount = market.buys24h !== null && market.sells24h !== null ? market.buys24h + market.sells24h : null;
  const researchStatus = marketResearchStatus(candles, inactivityHours);
  const trend = candleActivityTrend(candles);
  const chartData = candles.map((candle) => ({ ...candle, label: formatDate(candle.timestamp) }));
  return (
    <>
      <button className="back-button" onClick={onBack}><ArrowLeft size={15} />Back to market observations</button>
      <div className="detail-heading">
        <div>
          <div className="eyebrow">SOLANA POOL RESEARCH</div>
          <h1>{market.tokenName ?? market.symbol} <span className="detail-symbol">{market.symbol}</span></h1>
          <div className="detail-market-name">{market.poolName} <span>·</span> {market.dex ?? 'DEX unavailable'}</div>
        </div>
        <StatusTag status={researchStatus} />
      </div>
      <div className="detail-addresses">
        <AddressChip label="Token address" value={market.tokenAddress} />
        <AddressChip label="Pool address" value={market.poolAddress} />
      </div>
      {detailError && <div className="detail-data-note" role="status"><CircleHelp size={14} />Current pool details could not be refreshed: {detailError}. Showing discovery-response values.</div>}
      <div className="detail-metric-grid">
        <MetricCard label="Base token price" value={money(market.priceUsd, market.priceUsd !== null && market.priceUsd < 0.01 ? 8 : 4)} note="Current provider observation" icon={Activity} />
        <MetricCard label="Trading volume · 24h" value={compactMoney(market.volume24hUsd)} note="Reported by provider" icon={BarChart3} />
        <MetricCard label="Current reserve" value={compactMoney(market.reserveUsd)} note="Not a historical series" icon={Database} />
        <MetricCard label="24h swaps" value={activityCount === null ? '—' : number(activityCount)} note={activityCount === null ? 'Counts not provided' : `${number(market.buys24h)} buys · ${number(market.sells24h)} sells`} icon={Waves} />
      </div>
      <section className="panel detail-chart-panel">
        <div className="panel-heading"><div><div className="eyebrow">HISTORICAL PRICE & ACTIVITY</div><h2>Daily OHLCV observations</h2></div><span className="panel-caption">{loading ? 'Loading…' : candles.length ? `${ohlcvFreshness === 'cached' ? 'Cached history' : ohlcvFreshness === 'demo' ? 'Demo history' : 'Historical'} · ${candles.length} daily candles` : 'No history loaded'}</span></div>
        {loading ? <LoadingPanel label="Requesting daily OHLCV…" /> : error ? <EmptyState title="Historical data unavailable" message={error} /> : chartData.length ? (
          <>
            <div className="detail-line-chart"><ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -8, bottom: 0 }}>
                <defs><linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#8b78e8" stopOpacity={0.24} /><stop offset="100%" stopColor="#8b78e8" stopOpacity={0.01} /></linearGradient></defs>
                <CartesianGrid stroke="#24262d" vertical={false} />
                <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: '#858791', fontSize: 11 }} minTickGap={30} />
                <YAxis domain={['auto', 'auto']} axisLine={false} tickLine={false} tick={{ fill: '#858791', fontSize: 11 }} tickFormatter={(value: number) => value < 0.01 ? value.toExponential(1) : value.toFixed(2)} width={64} />
                <Tooltip content={<PriceTooltip />} />
                <Area type="monotone" dataKey="close" name="Close" stroke="#a999ff" strokeWidth={2} fill="url(#priceFill)" dot={false} activeDot={{ r: 4, strokeWidth: 0, fill: '#d3c9ff' }} />
              </AreaChart>
            </ResponsiveContainer></div>
            <div className="chart-footnote"><span><i className="legend-dot violet" />Daily close · USD</span><span>{ohlcvSource}</span></div>
            <div className="volume-chart-wrap"><div className="eyebrow">REPORTED TRADING VOLUME · USD</div><div className="volume-chart"><ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 4, right: 10, left: -8, bottom: 0 }}>
                <XAxis dataKey="label" axisLine={false} tickLine={false} tick={false} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: '#777984', fontSize: 10 }} tickFormatter={(value: number) => compactMoney(value)} width={58} />
                <Tooltip content={<VolumeTooltip />} />
                <Bar dataKey="volumeUsd" name="Volume" fill="#6658a7" radius={[2, 2, 0, 0]} maxBarSize={24} />
              </BarChart>
            </ResponsiveContainer></div></div>
          </>
        ) : <EmptyState title="No OHLCV observations returned" message="The provider may have no daily swap candles for this pool, or historical data may be unavailable on this API plan." />}
      </section>
      <div className="detail-lower-grid">
        <section className="panel research-panel">
          <div className="panel-heading"><div><div className="eyebrow">AFTERLIFE OBSERVATIONS</div><h2>Activity persistence</h2></div><Waves size={17} className="text-muted" /></div>
          <div className="afterlife-index">
            <div>
              <span className="afterlife-label">Market Afterlife Index</span>
              <strong>{afterlife?.value ?? '—'}<small>{afterlife ? '/100' : ''}</small></strong>
            </div>
            <span className="afterlife-status">{afterlife ? 'Experimental index' : 'Insufficient data'}</span>
          </div>
          {afterlife ? (
            <div className="afterlife-components">
              <span>Activity <strong>{afterlife.activityPersistence}%</strong></span>
              <span>Trading consistency <strong>{afterlife.tradingConsistency}%</strong></span>
              <span>Trend <strong>{afterlife.trendPersistence}%</strong></span>
              <span>Evidence coverage <strong>{afterlife.evidenceCoverage}%</strong></span>
            </div>
          ) : (
            <p className="rule-explanation">Requires at least six OHLCV candles plus reported 24-hour buy and sell counts. This is not a validated prediction or market-quality rating.</p>
          )}
          <div className="rule-control"><label htmlFor="inactivity-threshold">Inactivity threshold</label><div className="select-wrap"><select id="inactivity-threshold" value={inactivityHours} onChange={(event) => setInactivityHours(Number(event.target.value))}><option value={24}>24 hours</option><option value={48}>48 hours</option><option value={72}>72 hours</option></select><ChevronDown size={14} /></div></div>
          <StatusTag status={researchStatus} />
          <p className="rule-explanation">{statusExplanation(researchStatus, inactivityHours, trend)}</p>
          <div className="summary-separator" />
          <div className="research-line"><span>OHLCV observation window</span><strong>{candles.length ? `${formatDate(candles[0]!.timestamp)} — ${formatDate(candles[candles.length - 1]!.timestamp)}` : 'Unavailable'}</strong></div>
          <div className="research-line"><span>Recent volume trend</span><strong>{trend === null ? 'Insufficient candles' : `${trend > 0 ? '+' : ''}${trend.toFixed(1)}%`}</strong></div>
          <div className="research-line"><span>Data completeness</span><strong>{completeness.percentage}% · {completeness.present}/{completeness.total} fields</strong></div>
        </section>
        <section className="panel identity-panel">
          <div className="panel-heading"><div><div className="eyebrow">MARKET IDENTITY</div><h2>Provider details</h2></div><ExternalLink size={16} className="text-muted" /></div>
          <div className="identity-row"><span>Network</span><strong>Solana · {market.network}</strong></div>
          <div className="identity-row"><span>Pool creation</span><strong>{formatExactDate(market.poolCreatedAt)}</strong></div>
          <div className="identity-row"><span>First observed by AFTERPOOL</span><strong>{formatExactDate(market.firstSeenAt ?? null)}</strong></div>
          <div className="identity-row"><span>Quote token</span><strong>{market.quoteSymbol ?? 'Not provided'}</strong></div>
          <div className="identity-row"><span>Data source</span><strong>{mode === 'demo' ? 'Synthetic local fixture' : 'CoinGecko GeckoTerminal'}</strong></div>
          <div className="identity-row"><span>Data updated</span><strong>{lastUpdated ? formatExactDate(lastUpdated) : 'Not provided'}</strong></div>
          <div className="identity-row"><span>Historical liquidity</span><strong className="unavailable">Not available</strong></div>
        </section>
      </div>
      <div className="detail-caveat"><ShieldAlert size={15} /><span>{mode === 'demo' ? 'Synthetic demonstration market and chart. No real address or on-chain measurement is represented.' : 'Current reserve does not imply historical liquidity. Pool creation time does not establish original token launch time. Activity labels are descriptive rules, not investment or safety assessments.'}</span></div>
    </>
  );
}

function statusExplanation(status: ReturnType<typeof marketResearchStatus>, threshold: number, trend: number | null) {
  if (status === 'Active') {
    return trend !== null && trend <= -40
      ? `Most recent candle is within ${threshold}h. Volume trend has not met the declining rule; activity remains observed under the current threshold.`
      : `Latest OHLCV candle is within the selected ${threshold}-hour threshold. This confirms recent recorded swaps only.`;
  }
  if (status === 'Declining activity') return 'Mean daily volume for the latest three candles is at least 40% lower than the preceding three. This is a descriptive short-window comparison, not a forecast.';
  if (status === 'Inactive under rule') return `No candle was recorded within ${threshold}h, and the OHLCV series spans at least 7 days. The provider omits no-swap intervals; this rule describes available observations only.`;
  return 'Not enough OHLCV observations to apply the selected inactivity or declining-activity rules. Missing candles are not filled with invented values.';
}

function AddressChip({ label, value }: { label: string; value: string | null }) {
  return <div className="address-chip"><span>{label}</span><code>{value ?? 'Not provided'}</code>{value && !value.startsWith('DEMO-') && <a href={`https://solscan.io/account/${encodeURIComponent(value)}`} target="_blank" rel="noreferrer" aria-label={`Open ${label} in Solscan`}><ExternalLink size={13} /></a>}</div>;
}

function PriceTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload?: Candle & { label: string } }> }) {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const candle = payload[0].payload;
  return <div className="chart-tooltip"><strong>{formatDate(candle.timestamp, { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</strong><span>Close: {money(candle.close, 8)}</span><small>O {money(candle.open, 8)} · H {money(candle.high, 8)} · L {money(candle.low, 8)}</small></div>;
}

function VolumeTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload?: Candle & { label: string } }> }) {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const candle = payload[0].payload;
  return <div className="chart-tooltip"><strong>{formatDate(candle.timestamp, { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</strong><span>Volume: {money(candle.volumeUsd)}</span></div>;
}

function LoadingPanel({ label }: { label: string }) {
  return <div className="loading-panel"><RefreshCw size={17} className="spinning" />{label}</div>;
}

function EmptyState({ title, message }: { title: string; message: string }) {
  return <div className="empty-state"><div className="empty-icon"><Database size={18} /></div><strong>{title}</strong><p>{message}</p></div>;
}

export default App;
