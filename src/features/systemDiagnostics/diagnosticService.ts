import { supabase } from '../../lib/supabase';
import { readAllPages } from '../../lib/readAllPages';
import { runBackendRead } from '../../lib/backendDiagnostics';
import type { Trip, TripPoint, Vehicle } from '../../types';
import { analyzeDiagnostics } from './diagnosticAnalysis';

export type DiagnosticPeriod = 7 | 30 | 90 | 'ALL';
export type DiagnosticFilters = { vehicleId: string; period: DiagnosticPeriod };
export type DiagnosticProgress = { stage: string; loadedPoints: number; trips: number };

async function paged<T extends { id: string; user_id: string }>(
  operation: 'map_vehicles' | 'map_trips' | 'trip_points', userId: string,
  queryForPage: (from: number, to: number, signal: AbortSignal) => PromiseLike<{ data: T[] | null; error: unknown; status?: number }>,
): Promise<T[]> {
  const seen = new Set<string>();
  return readAllPages<T>(async (from, to) => {
    const data = await runBackendRead<T[] | null>(operation, signal => queryForPage(from, to, signal));
    if (!Array.isArray(data)) throw new Error('Resposta inválida do backend; diagnóstico interrompido.');
    for (const item of data) {
      if (!item || item.user_id !== userId || !item.id || seen.has(item.id))
        throw new Error('Resposta duplicada ou de outro usuário; diagnóstico interrompido.');
      seen.add(item.id);
    }
    return { data, error: null };
  });
}

/** Sequential pages and groups bound network concurrency. No database write occurs. */
export async function loadDiagnostic(userId: string, filters: DiagnosticFilters, onProgress?: (value: DiagnosticProgress) => void, now = new Date()) {
  if (!userId) throw new Error('Sessão necessária para o diagnóstico.');
  const vehicles = await paged<Vehicle>('map_vehicles', userId, (from, to, signal) => supabase.from('vehicles')
    .select('*').eq('user_id', userId).order('id', { ascending: true }).range(from, to).abortSignal(signal));
  if (filters.vehicleId !== 'ALL' && !vehicles.some(vehicle => vehicle.id === filters.vehicleId))
    throw new Error('Veículo não pertence ao usuário autenticado.');
  let tripQuery = supabase.from('trips').select('*').eq('user_id', userId);
  if (filters.vehicleId !== 'ALL') tripQuery = tripQuery.eq('vehicle_id', filters.vehicleId);
  if (filters.period !== 'ALL') {
    const lower = new Date(now.getTime() - filters.period * 86400000).toISOString();
    const upper = now.toISOString();
    tripQuery = tripQuery.or(`and(ended_at.gte.${lower},ended_at.lte.${upper}),and(ended_at.is.null,started_at.gte.${lower},started_at.lte.${upper})`);
  }
  const trips = await paged<Trip>('map_trips', userId, (from, to, signal) => tripQuery
    .order('started_at', { ascending: true }).order('id', { ascending: true }).range(from, to).abortSignal(signal));
  onProgress?.({ stage: 'Viagens carregadas', trips: trips.length, loadedPoints: 0 });
  const points: TripPoint[] = [], allIds = new Set<string>();
  for (let start = 0; start < trips.length; start += 25) {
    const ids = trips.slice(start, start + 25).map(trip => trip.id);
    const chunk = await paged<TripPoint>('trip_points', userId, (from, to, signal) => supabase.from('trip_points')
      .select('*').eq('user_id', userId).in('trip_id', ids)
      .order('trip_id', { ascending: true }).order('sequence_number', { ascending: true }).order('id', { ascending: true })
      .range(from, to).abortSignal(signal));
    for (const point of chunk) {
      if (!ids.includes(point.trip_id) || allIds.has(point.id)) throw new Error('Ponto duplicado ou fora das viagens analisadas.');
      allIds.add(point.id);
    }
    points.push(...chunk);
    onProgress?.({ stage: 'Analisando pontos GPS', trips: trips.length, loadedPoints: points.length });
  }
  return { result: analyzeDiagnostics(trips, points, vehicles, now), vehicles };
}
