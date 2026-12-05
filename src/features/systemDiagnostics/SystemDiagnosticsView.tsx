import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AreaChart, Area, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Activity, AlertTriangle, CheckCircle2, Clock3, Gauge, MapPin, Route, ShieldCheck, XCircle } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { PageHeader, StatCard } from '../../components/common/CommonComponents';
import { checkBackendHealth } from '../../lib/backendHealth';
import { getBackendHealth, subscribeBackendHealth, backendErrorMessage, classifyBackendError } from '../../lib/backendDiagnostics';
import { loadDiagnostic, type DiagnosticFilters, type DiagnosticPeriod, type DiagnosticProgress } from './diagnosticService';
import type { DiagnosticResult, OdometerRow } from './diagnosticAnalysis';
import type { Vehicle } from '../../types';
import './systemDiagnostics.css';

type Props = {
  onViewTrip: (tripId: string) => void;
  initialContext?: { filters: DiagnosticFilters; allHistoryRequested: boolean };
  onContextChange?: (filters: DiagnosticFilters, allHistoryRequested: boolean) => void;
};
const formatDate = (value: string | null) => value ? new Date(value).toLocaleString('pt-BR') : '—';
const formatKm = (value: number) => `${value.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} km`;
const badge = (value: string) => value === 'CRÍTICO' ? 'text-red-400' : value === 'ATENÇÃO' ? 'text-amber-400' : value === 'APROVADO' ? 'text-emerald-400' : 'text-slate-400';

export function diagnosticCsv(result: DiagnosticResult, vehicles: Vehicle[], filters: DiagnosticFilters): string {
  const names = new Map(vehicles.map(v => [v.id, v.name]));
  const cell = (value: unknown) => `"${String(value ?? '').replace(/^[\s]*[=+\-@]/, "'$&").replace(/"/g, '""')}\"`;
  const lines: unknown[][] = [['tipo', 'data', 'veículo', 'viagem', 'classificação', 'GPS km', 'odômetro km', 'diferença km', 'diferença %', 'detalhe']];
  const vehicleName = filters.vehicleId === 'ALL' ? 'Todos os veículos' : names.get(filters.vehicleId) ?? 'Veículo indisponível';
  const periodName = filters.period === 'ALL' ? 'Todo o histórico' : `Últimos ${filters.period} dias`;
  lines.push(['Filtros', result.analyzedAt, vehicleName, '', '', '', '', '', '', `Período: ${periodName}`]);
  for (const [key, value] of Object.entries(result.summary)) lines.push(['Resumo', result.analyzedAt, '', '', '', '', '', '', '', `${key}: ${value ?? '—'}`]);
  for (const row of result.odometer.filter(row => row.severity !== 'APROVADO')) lines.push(['Odômetro', row.date, names.get(row.vehicleId), row.tripId, row.severity, row.gpsKm, row.odometerKm, row.differenceKm, row.differencePercent, '']);
  for (const row of result.distances) lines.push(['Distância recalculada', result.analyzedAt, names.get(row.vehicleId), row.tripId, '', row.recordedKm, '', row.differenceKm, row.differencePercent, `Haversine: ${row.recalculatedKm} km`]);
  for (const gap of result.gaps) lines.push(['Continuidade GPS', gap.date, names.get(gap.vehicleId), gap.tripId, gap.kind, '', '', '', '', `${gap.seconds} s; extremos: ${gap.endpointMeters} m; ${gap.movement}`]);
  for (const issue of result.issues) {
    if (issue.category === 'Odômetro' && issue.message === 'GPS e odômetro divergem além dos limites operacionais.') continue;
    lines.push([issue.category, issue.date, names.get(issue.vehicleId ?? ''), issue.tripId, issue.severity, '', '', '', '', issue.message]);
  }
  return '\uFEFF' + lines.map(line => line.map(cell).join(';')).join('\r\n');
}

export function SystemDiagnosticsView({ onViewTrip, initialContext, onContextChange }: Props) {
  const { user } = useAuth();
  const request = useRef(0);
  const health = useSyncExternalStore(subscribeBackendHealth, getBackendHealth);
  const [filters, setFilters] = useState<DiagnosticFilters>(initialContext?.filters ?? { vehicleId: 'ALL', period: 30 });
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [result, setResult] = useState<DiagnosticResult | null>(null);
  const [progress, setProgress] = useState<DiagnosticProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<'date' | 'difference' | 'percent'>('difference');
  const [allHistoryRequested, setAllHistoryRequested] = useState(initialContext?.allHistoryRequested ?? false);

  async function refresh(next: DiagnosticFilters, allConfirmed = allHistoryRequested) {
    if (!user || (next.period === 'ALL' && !allConfirmed)) return;
    const id = ++request.current;
    setBusy(true); setError(null); setResult(null); setProgress(null);
    try {
      const loaded = await loadDiagnostic(user.id, next, value => { if (id === request.current) setProgress(value); });
      if (id === request.current) { setVehicles(loaded.vehicles); setResult(loaded.result); }
    } catch (cause) {
      if (id === request.current) setError(cause instanceof Error ? cause.message : backendErrorMessage(classifyBackendError(cause).kind));
    } finally { if (id === request.current) setBusy(false); }
  }
  useEffect(() => {
    const initial = initialContext?.filters ?? { vehicleId: 'ALL', period: 30 as const };
    const confirmed = initialContext?.allHistoryRequested ?? false;
    setFilters(initial); setAllHistoryRequested(confirmed); setVehicles([]); setResult(null);
    if (user) void checkBackendHealth();
    void refresh(initial, confirmed);
    return () => { request.current++; };
  }, [user?.id]);
  const changeFilters = (next: DiagnosticFilters) => {
    setFilters(next);
    onContextChange?.(next, allHistoryRequested);
    if (next.period === 'ALL' && !allHistoryRequested) { request.current++; setBusy(false); setResult(null); setProgress(null); return; }
    void refresh(next);
  };
  const confirmHistory = () => { setAllHistoryRequested(true); onContextChange?.(filters, true); void refresh(filters, true); };
  const exportCsv = () => {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([diagnosticCsv(result, vehicles, filters)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `ph-drive-diagnostico-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); URL.revokeObjectURL(url);
  };
  const names = new Map(vehicles.map(v => [v.id, v.name]));
  const divergences = result?.odometer.filter(row => row.severity !== 'APROVADO').sort((a, b) => sort === 'date' ? b.date.localeCompare(a.date) : sort === 'percent' ? b.differencePercent - a.differencePercent : b.differenceKm - a.differenceKm) ?? [];
  const categoryStatuses = result ? { ...result.categories, 'Disponibilidade do backend': health.status === 'ONLINE' ? 'APROVADO' : health.status === 'UNKNOWN' ? 'NÃO VERIFICADO' : health.status === 'AUTH_ERROR' || health.status === 'OFFLINE' ? 'CRÍTICO' : 'ATENÇÃO' } : null;
  return <div className="system-diagnostics space-y-6">
    <PageHeader title="Diagnóstico do Sistema" subtitle="Análise de leitura dos registros disponíveis para sua conta" />
    <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 flex flex-wrap items-end gap-3">
      <label className="text-sm text-slate-300">Veículo<select aria-label="Veículo" value={filters.vehicleId} onChange={event => changeFilters({ ...filters, vehicleId: event.target.value })} className="mt-1 block rounded-lg bg-slate-800 p-2 text-white"><option value="ALL">Todos os veículos</option>{vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicle.name}</option>)}</select></label>
      <label className="text-sm text-slate-300">Período<select aria-label="Período" value={filters.period} onChange={event => changeFilters({ ...filters, period: event.target.value === 'ALL' ? 'ALL' : Number(event.target.value) as DiagnosticPeriod })} className="mt-1 block rounded-lg bg-slate-800 p-2 text-white"><option value={7}>Últimos 7 dias</option><option value={30}>Últimos 30 dias</option><option value={90}>Últimos 90 dias</option><option value="ALL">Todo o histórico</option></select></label>
      <button type="button" disabled={busy || filters.period === 'ALL' && !allHistoryRequested} onClick={() => void refresh(filters)} className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white disabled:opacity-40">Atualizar diagnóstico</button>
      <button type="button" disabled={!result} onClick={exportCsv} className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-200 disabled:opacity-40">Exportar CSV</button>
    </div>
    {filters.period === 'ALL' && !allHistoryRequested && <div className="rounded-xl border border-amber-800 bg-amber-950/30 p-4 text-sm text-amber-200">Todo o histórico pode incluir dezenas de milhares de pontos GPS. <button type="button" className="ml-2 underline" onClick={confirmHistory}>Iniciar auditoria completa</button></div>}
    {busy && <div role="status" className="rounded-xl border border-slate-800 p-4 text-slate-300">Carregando diagnóstico... {progress && `${progress.stage}: ${progress.trips} viagens, ${progress.loadedPoints} pontos`}</div>}
    {error && <div role="alert" className="rounded-xl border border-red-900 p-4 text-red-300">Diagnóstico incompleto: {error}. Nenhum resultado parcial foi apresentado. <button type="button" className="underline" onClick={() => void refresh(filters)}>Tentar novamente</button></div>}
    {result && <>
      <p className="text-xs text-slate-400">Análise: {formatDate(result.analyzedAt)} · Última atualização observada no banco: {formatDate(result.summary.lastDatabaseUpdateAt)} · Última sincronização confirmada do Companion: não disponível</p>
      <section aria-label="Visão geral" className="space-y-3"><h2 className="text-xl font-semibold">Visão geral</h2><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard title="Viagens" value={result.summary.totalTrips} icon={Route} /><StatCard title="Concluídas" value={result.summary.completed} icon={CheckCircle2} /><StatCard title="Canceladas" value={result.summary.cancelled} icon={XCircle} /><StatCard title="Em andamento" value={result.summary.inProgress} icon={Activity} /><StatCard title="Pontos GPS" value={result.summary.pointCount} icon={MapPin} /><StatCard title="Distância GPS concluída" value={formatKm(result.summary.gpsKm)} icon={Gauge} /><StatCard title="Tempo concluído" value={`${(result.summary.completedSeconds / 3600).toFixed(1)} h`} icon={Clock3} /><StatCard title="Última viagem recebida" value={formatDate(result.summary.lastTripAt)} icon={Route} /><StatCard title="Último ponto recebido" value={formatDate(result.summary.lastPointAt)} icon={MapPin} />
      </div></section>
      <section aria-label="Odômetro" className="space-y-3"><h2 className="text-xl font-semibold">Odômetro</h2><p className="text-sm text-slate-400">{divergences.length} viagens divergentes. Normal: até 2 km ou 15%; crítico: acima de 10 km e 50%. Valores intermediários: atenção.</p>
        <div className="h-52 rounded-xl border border-slate-800 bg-slate-900 p-3"><ResponsiveContainer width="100%" height="100%"><AreaChart data={result.odometer.slice(0, 30).map((row: OdometerRow) => ({ name: new Date(row.date).toLocaleDateString('pt-BR'), GPS: row.gpsKm, Odômetro: row.odometerKm }))}><CartesianGrid stroke="#334155" /><XAxis dataKey="name" stroke="#94a3b8" fontSize={10} /><YAxis stroke="#94a3b8" fontSize={10} /><Tooltip /><Area type="monotone" dataKey="GPS" stroke="#3b82f6" fill="#1e3a8a" /><Area type="monotone" dataKey="Odômetro" stroke="#f59e0b" fill="#78350f" /></AreaChart></ResponsiveContainer></div>
        <label className="text-sm text-slate-300">Ordenar por <select aria-label="Ordenar divergências" value={sort} onChange={event => setSort(event.target.value as typeof sort)} className="ml-2 rounded bg-slate-800 p-1"><option value="date">Data</option><option value="difference">Maior diferença</option><option value="percent">Maior diferença percentual</option></select></label>
        <div className="overflow-x-auto rounded-xl border border-slate-800"><table className="w-full min-w-[700px] text-left text-sm"><thead className="bg-slate-900 text-slate-400"><tr>{['Data', 'Veículo', 'GPS', 'Odômetro', 'Diferença', '% GPS', 'Classificação', ''].map(h => <th key={h} className="p-3">{h}</th>)}</tr></thead><tbody>{divergences.map(row => <tr key={row.tripId} className="border-t border-slate-800"><td className="p-3">{formatDate(row.date)}</td><td className="p-3">{names.get(row.vehicleId) ?? '—'}</td><td className="p-3">{formatKm(row.gpsKm)}</td><td className="p-3">{formatKm(row.odometerKm)}</td><td className="p-3">{formatKm(row.differenceKm)}</td><td className="p-3">{row.differencePercent.toFixed(1)}%</td><td className={`p-3 ${badge(row.severity)}`}>{row.severity}</td><td className="p-3"><button type="button" className="text-blue-400" onClick={() => onViewTrip(row.tripId)}>Ver viagem</button></td></tr>)}</tbody></table></div>
      </section>
      <section aria-label="Integridade GPS" className="space-y-3"><h2 className="text-xl font-semibold">Integridade GPS</h2><p className="text-sm text-slate-400">{result.quality.count} pontos analisados · Precisão média informada: {result.quality.averageMeters?.toFixed(1) ?? '—'} m · Até 25 m: {result.quality.count ? (100 * result.quality.good / result.quality.count).toFixed(1) : '—'}% · Acima de 25 m: {result.quality.count ? (100 * result.quality.poor / result.quality.count).toFixed(1) : '—'}% · Sem precisão: {result.quality.missing}. accuracy_meters é estimativa do dispositivo, não erro medido.</p>
        <p className="text-sm text-slate-400">Distância recalculada: soma Haversine dos pontos disponíveis em ordem de sequência, raio 6.371 km. Pode diferir do Companion por filtragem e arredondamento.</p>
        <div className="max-h-72 overflow-auto rounded-xl border border-slate-800"><table className="w-full min-w-[600px] text-left text-sm"><thead><tr>{['Veículo', 'GPS registrado', 'Recalculado', 'Diferença', '% GPS', ''].map(h => <th key={h} className="p-3">{h}</th>)}</tr></thead><tbody>{result.distances.map(row => <tr key={row.tripId} className="border-t border-slate-800"><td className="p-3">{names.get(row.vehicleId)}</td><td className="p-3">{formatKm(row.recordedKm)}</td><td className="p-3">{formatKm(row.recalculatedKm)}</td><td className="p-3">{formatKm(row.differenceKm)}</td><td className="p-3">{row.differencePercent?.toFixed(1) ?? '—'}%</td><td className="p-3"><button type="button" className="text-blue-400" onClick={() => onViewTrip(row.tripId)}>Ver viagem</button></td></tr>)}</tbody></table></div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{Object.entries(categoryStatuses!).map(([name, status]) => <div key={name} className="rounded-xl border border-slate-800 bg-slate-900 p-3 text-sm"><div className="text-slate-400">{name}</div><div className={badge(status)}>{status}</div></div>)}</div>
        <p className="text-sm text-slate-400">Backend: {health.status} · Última verificação: {health.checkedAt ? formatDate(new Date(health.checkedAt).toISOString()) : '—'} <button type="button" className="text-blue-400" onClick={() => void checkBackendHealth()}>Verificar backend</button></p>
      </section>
      <section aria-label="Ocorrências" className="space-y-3"><h2 className="text-xl font-semibold">Ocorrências</h2><p className="text-sm text-slate-400">{result.gaps.length} intervalos acima de 15 s. A distância mede somente os extremos; não determina o que ocorreu durante o intervalo.</p>
        <div className="max-h-80 overflow-auto rounded-xl border border-slate-800 bg-slate-900"><table className="w-full min-w-[650px] text-left text-sm"><thead><tr>{['Data', 'Veículo', 'Intervalo', 'Extremos', 'Tipo', ''].map(h => <th key={h} className="p-3">{h}</th>)}</tr></thead><tbody>{result.gaps.map((gap, index) => <tr key={`${gap.tripId}-${index}`} className="border-t border-slate-800"><td className="p-3">{formatDate(gap.date)}</td><td className="p-3">{names.get(gap.vehicleId)}</td><td className="p-3">{Math.round(gap.seconds)} s</td><td className="p-3">{Math.round(gap.endpointMeters)} m · {gap.movement}</td><td className="p-3">{gap.kind}</td><td className="p-3"><button type="button" className="text-blue-400" onClick={() => onViewTrip(gap.tripId)}>Ver viagem</button></td></tr>)}</tbody></table></div>
        <div className="max-h-80 overflow-auto space-y-1">{result.issues.map((issue, index) => <div key={index} className="rounded-lg border border-slate-800 p-2 text-sm"><span className={badge(issue.severity)}>{issue.severity}</span> · {issue.category}: {issue.message} {issue.tripId && <button type="button" className="text-blue-400" onClick={() => onViewTrip(issue.tripId!)}>Ver viagem</button>}</div>)}</div>
        {result.summary.totalTrips === 0 && <p className="text-slate-400">Sem viagens no período selecionado.</p>}
      </section>
    </>}
  </div>;
}
