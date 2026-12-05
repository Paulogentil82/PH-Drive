import { describe, expect, it } from 'vitest';
import type { Trip, TripPoint, Vehicle } from '../../types';
import { analyzeDiagnostics, classifyOdometer, recalculateDistance } from './diagnosticAnalysis';

const now = new Date('2026-12-04T12:00:00Z');
const vehicle = { id: 'titan', user_id: 'user-a', name: 'Titan' } as Vehicle;
const trip = (extra: Partial<Trip> = {}) => ({ id: 'trip-a', user_id: 'user-a', vehicle_id: 'titan', status: 'COMPLETED', started_at: '2026-12-04T10:00:00Z', ended_at: '2026-12-04T11:00:00Z', created_at: '2026-12-04T10:00:00Z', updated_at: '2026-12-04T11:00:00Z', duration_seconds: 3600, gps_distance_km: 5, distance_km: 5, start_odometer_km: 100, end_odometer_km: 105, ...extra }) as Trip;
const point = (sequence: number, extra: Partial<TripPoint> = {}) => ({ id: `point-${sequence}`, trip_id: 'trip-a', user_id: 'user-a', sequence_number: sequence, latitude: -20, longitude: -40, captured_at: new Date(Date.parse('2026-12-04T10:00:00Z') + sequence * 10000).toISOString(), created_at: '2026-12-04T11:00:00Z', accuracy_meters: 5, ...extra }) as TripPoint;
const analyze = (trips = [trip()], points = [point(0), point(1)]) => analyzeDiagnostics(trips, points, [vehicle], now);

describe('diagnóstico puro e sem arredondamento prematuro', () => {
  it('Haversine usa ordem de sequência e nenhum segmento antes do primeiro ponto', () => {
    expect(recalculateDistance([point(0)])).toBe(0);
    expect(recalculateDistance([point(1), point(0, { latitude: -20.01 })])).toBeGreaterThan(1);
    expect(recalculateDistance([point(0), point(1)])).toBe(0);
  });
  it('classifica por km OU percentual normal, ambos críticos e mantém precisão', () => {
    expect(classifyOdometer(100, 102)?.severity).toBe('APROVADO');
    expect(classifyOdometer(100, 115)?.severity).toBe('APROVADO');
    expect(classifyOdometer(10, 12.01)?.severity).toBe('ATENÇÃO');
    expect(classifyOdometer(10, 20)?.severity).toBe('ATENÇÃO');
    expect(classifyOdometer(10, 20.01)?.severity).toBe('CRÍTICO');
    expect(classifyOdometer(0, 10)).toBeNull();
    expect(classifyOdometer(null, 10)).toBeNull();
    expect(classifyOdometer(10, null)).toBeNull();
    expect(classifyOdometer(7, 8.3333)?.differenceKm).toBeCloseTo(1.3333);
  });
  it('detecta sequência duplicada, lacuna, hora invertida, coordenada inválida e borda de 30 s', () => {
    const result = analyze([trip()], [point(0), point(0, { id: 'duplicate', captured_at: '2026-12-04T09:59:29Z', latitude: 91 }), point(3, { captured_at: '2026-12-04T09:59:50Z' })]);
    expect(result.issues.map(i => i.message).join(' ')).toMatch(/duplicado/);
    expect(result.issues.map(i => i.message).join(' ')).toMatch(/Lacuna/);
    expect(result.issues.map(i => i.message).join(' ')).toMatch(/fora de ordem/);
    expect(result.issues.map(i => i.message).join(' ')).toMatch(/Coordenadas inválidas/);
    expect(result.issues.map(i => i.message).join(' ')).toMatch(/fora do intervalo/);
  });
  it('intervalos 15/60/300 s, extremos e precisão ausente são descritos sem inferir movimento interno', () => {
    const result = analyze([trip()], [point(0, { accuracy_meters: null }), point(1, { captured_at: '2026-12-04T10:00:16Z', latitude: -20.00001, accuracy_meters: 26 }), point(2, { captured_at: '2026-12-04T10:01:17Z', latitude: -20.01 }), point(3, { captured_at: '2026-12-04T10:06:18Z' })]);
    expect(result.gaps.map(g => g.kind)).toEqual(['PROLONGADO', 'RELEVANTE', 'EXTENSO']);
    expect(result.gaps[0].movement).toBe('EXTREMOS PRÓXIMOS');
    expect(result.gaps[1].movement).toBe('DESLOCAMENTO ENTRE EXTREMOS');
    expect(result.quality).toMatchObject({ count: 4, missing: 1, poor: 1, good: 2 });
  });
  it('viagem manual sem GPS não vira corrupção; cancelada não entra em km concluído', () => {
    const result = analyze([trip({ gps_distance_km: null, distance_km: 2 }), trip({ id: 'cancel', status: 'CANCELLED', gps_distance_km: 30 })], []);
    expect(result.summary).toMatchObject({ totalTrips: 2, completed: 1, cancelled: 1, gpsKm: 0 });
    expect(result.issues.some(i => i.message.includes('Sem GPS registrado') && i.severity === 'NÃO VERIFICADO')).toBe(true);
    expect(result.categories['Sequência GPS']).toBe('NÃO VERIFICADO');
  });
  it('identifica divergência entre distance_km e os marcos do odômetro', () => {
    const result = analyze([trip({ distance_km: 9, start_odometer_km: 100, end_odometer_km: 105 })]);
    expect(result.issues.some(i => i.message.includes('distance_km difere'))).toBe(true);
  });
  it('sem dados não é aprovação de GPS ou odômetro', () => {
    const result = analyze([], []);
    expect(result.categories['Qualidade GPS']).toBe('NÃO VERIFICADO');
    expect(result.categories.Odômetro).toBe('NÃO VERIFICADO');
  });
  it('mais de 35 mil pontos são processados integralmente', () => {
    const points = Array.from({ length: 35559 }, (_, i) => point(i, { id: `p-${i}`, captured_at: new Date(now.getTime() - (35559 - i) * 1000).toISOString() }));
    const started = performance.now(); const result = analyze([trip({ started_at: points[0].captured_at, ended_at: now.toISOString() })], points);
    expect(result.summary.pointCount).toBe(35559);
    expect(result.gaps).toHaveLength(0);
    expect(performance.now() - started).toBeLessThan(15000);
  });
});
