import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDiagnostic } from './diagnosticService';

const mock = vi.hoisted(() => ({ rows: {} as Record<string, any[]>, failAt: -1, calls: [] as { table: string; from: number; user: string | null; tripIds: string[] | null; lower: string | null }[] }));
vi.mock('../../lib/supabase', () => ({ supabase: { from: (table: string) => {
  let user: string | null = null, tripIds: string[] | null = null, vehicleId: string | null = null, lower: string | null = null;
  const order: string[] = [];
  const query = {
    select: () => query, eq: (field: string, value: string) => { if (field === 'user_id') user = value; if (field === 'vehicle_id') vehicleId = value; return query; },
    or: (expression: string) => { lower = expression.match(/ended_at\.gte\.([^,]+)/)?.[1] ?? null; return query; }, in: (_: string, value: string[]) => { tripIds = value; return query; },
    order: (field: string) => { order.push(field); return query; },
    range: (from: number, to: number) => { mock.calls.push({ table, from, user, tripIds, lower });
      const rows = (mock.rows[table] ?? []).filter(row => row.user_id === user && (!tripIds || tripIds.includes(row.trip_id)) && (!vehicleId || row.vehicle_id === vehicleId) && (!lower || (row.ended_at ?? row.started_at) >= lower))
        .sort((a, b) => { for (const key of order) { if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1; } return 0; });
      const response = from === mock.failAt && table === 'trip_points' ? { data: null, error: { status: 403 }, status: 403 } : { data: rows.slice(from, to + 1), error: null };
      return { abortSignal: () => Promise.resolve(response) };
    },
  };
  return query;
} } }));

const user = 'user-a', date = '2026-12-04T10:00:00Z';
const vehicle = (id: string, owner = user) => ({ id, user_id: owner, name: id });
const trip = (id: string, owner = user, vehicleId = 'titan') => ({ id, user_id: owner, vehicle_id: vehicleId, status: 'COMPLETED', started_at: date, ended_at: date, created_at: date, duration_seconds: 0, gps_distance_km: 0 });
const point = (i: number, owner = user) => ({ id: `p-${i}`, user_id: owner, trip_id: 'trip-a', sequence_number: i, latitude: -20, longitude: -40, captured_at: date, created_at: date, accuracy_meters: 5 });

describe('consultas de diagnóstico somente leitura, paginadas e por usuário', () => {
  beforeEach(() => { mock.rows = { vehicles: [vehicle('titan'), vehicle('secret', 'user-b')], trips: [trip('trip-a'), trip('other', 'user-b')], trip_points: [] }; mock.failAt = -1; mock.calls.length = 0; });
  it('filtra usuário, veículo, período, e pagina mais de 500 pontos sem perda', async () => {
    mock.rows.trip_points = Array.from({ length: 1201 }, (_, i) => point(i)).reverse().concat(point(9999, 'user-b'));
    const { result, vehicles } = await loadDiagnostic(user, { vehicleId: 'titan', period: 30 }, undefined, new Date('2026-12-04T12:00:00Z'));
    expect(vehicles.map(v => v.id)).toEqual(['titan']);
    expect(result.summary).toMatchObject({ totalTrips: 1, pointCount: 1201 });
    expect(mock.calls.filter(c => c.table === 'trip_points').map(c => c.from)).toEqual([0, 500, 1000, 1201]);
    expect(mock.calls.every(c => c.user === user)).toBe(true);
    expect(mock.calls.find(c => c.table === 'trips')?.lower).toBeTruthy();
  });
  it('falha em página intermediária sem devolver relatório parcial', async () => {
    mock.rows.trip_points = Array.from({ length: 700 }, (_, i) => point(i)); mock.failAt = 500;
    await expect(loadDiagnostic(user, { vehicleId: 'ALL', period: 'ALL' })).rejects.toThrow();
  });
  it('não aceita veículo de outro usuário nem consulta pontos desse veículo', async () => {
    await expect(loadDiagnostic(user, { vehicleId: 'secret', period: 30 })).rejects.toThrow('não pertence');
    expect(mock.calls.some(c => c.table === 'trip_points')).toBe(false);
  });
  it('zero registros é resposta vazia válida', async () => {
    mock.rows.trips = [];
    const { result } = await loadDiagnostic(user, { vehicleId: 'ALL', period: 7 });
    expect(result.summary.totalTrips).toBe(0);
    expect(mock.calls.some(c => c.table === 'trip_points')).toBe(false);
  });
});
