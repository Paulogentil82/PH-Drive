import type { Trip, TripPoint, Vehicle } from '../../types';
import { haversineDistance } from '../trips/tripPointsService';

export const ODOMETER_LIMITS = { normalKm: 2, normalPercent: 15, criticalKm: 10, criticalPercent: 50 } as const;
export const DIAGNOSTIC_LIMITS = { durationToleranceSeconds: 60, tripEdgeToleranceSeconds: 30, accuracyMeters: 25, unusualTripHours: 24, distanceToleranceKm: 0.5, distanceTolerancePercent: 10 } as const;
export type Severity = 'APROVADO' | 'ATENÇÃO' | 'CRÍTICO' | 'NÃO VERIFICADO';
export type DiagnosticCategory = 'Integridade das viagens' | 'Sequência GPS' | 'Consistência temporal' | 'Distância recalculada' | 'Odômetro' | 'Continuidade GPS' | 'Qualidade GPS' | 'Disponibilidade do backend';
export type DiagnosticIssue = { category: DiagnosticCategory; severity: Exclude<Severity, 'APROVADO'>; message: string; tripId?: string; vehicleId?: string; date?: string };
export type OdometerRow = { tripId: string; vehicleId: string; date: string; gpsKm: number; odometerKm: number; differenceKm: number; differencePercent: number; severity: Severity };
export type DistanceRow = { tripId: string; vehicleId: string; recordedKm: number; recalculatedKm: number; differenceKm: number; differencePercent: number | null };
export type GapRow = { tripId: string; vehicleId: string; date: string; seconds: number; endpointMeters: number; kind: 'PROLONGADO' | 'RELEVANTE' | 'EXTENSO'; movement: 'EXTREMOS PRÓXIMOS' | 'DESLOCAMENTO ENTRE EXTREMOS' };
export type DiagnosticResult = {
  analyzedAt: string;
  summary: { totalTrips: number; completed: number; cancelled: number; inProgress: number; pointCount: number; gpsKm: number; completedSeconds: number; lastTripAt: string | null; lastPointAt: string | null; lastDatabaseUpdateAt: string | null };
  odometer: OdometerRow[]; distances: DistanceRow[]; gaps: GapRow[]; issues: DiagnosticIssue[];
  quality: { count: number; withAccuracy: number; good: number; poor: number; missing: number; averageMeters: number | null };
  categories: Record<DiagnosticCategory, Severity>;
};

const categories: DiagnosticCategory[] = ['Integridade das viagens', 'Sequência GPS', 'Consistência temporal', 'Distância recalculada', 'Odômetro', 'Continuidade GPS', 'Qualidade GPS', 'Disponibilidade do backend'];
const validDate = (date: string | null | undefined) => { const ms = date ? Date.parse(date) : NaN; return Number.isFinite(ms) ? ms : null; };
const validCoordinate = (p: TripPoint) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude) && Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180;
const finitePositive = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const severityRank: Record<Severity, number> = { 'NÃO VERIFICADO': 0, 'APROVADO': 1, 'ATENÇÃO': 2, 'CRÍTICO': 3 };

export function classifyOdometer(gpsKm: number | null | undefined, odometerKm: number | null | undefined): Omit<OdometerRow, 'tripId' | 'vehicleId' | 'date' | 'gpsKm' | 'odometerKm'> | null {
  if (!finitePositive(gpsKm) || odometerKm == null || !Number.isFinite(odometerKm) || odometerKm < 0) return null;
  const differenceKm = Math.abs(odometerKm - gpsKm);
  const differencePercent = differenceKm / gpsKm * 100;
  const severity: Severity = differenceKm > ODOMETER_LIMITS.criticalKm && differencePercent > ODOMETER_LIMITS.criticalPercent ? 'CRÍTICO'
    : differenceKm <= ODOMETER_LIMITS.normalKm || differencePercent <= ODOMETER_LIMITS.normalPercent ? 'APROVADO' : 'ATENÇÃO';
  return { differenceKm, differencePercent, severity };
}

/** Raw Haversine sum over sequence order; deliberately does not mimic Companion point filtering. */
export function recalculateDistance(points: TripPoint[]): number {
  let total = 0;
  const ordered = [...points].sort((a, b) => a.sequence_number - b.sequence_number || a.id.localeCompare(b.id));
  for (let i = 1; i < ordered.length; i++) if (validCoordinate(ordered[i - 1]) && validCoordinate(ordered[i]))
    total += haversineDistance(ordered[i - 1].latitude, ordered[i - 1].longitude, ordered[i].latitude, ordered[i].longitude);
  return total;
}

export function analyzeDiagnostics(trips: Trip[], points: TripPoint[], vehicles: Vehicle[], now = new Date()): DiagnosticResult {
  const vehicleIds = new Set(vehicles.map(v => v.id));
  const tripById = new Map(trips.map(t => [t.id, t]));
  const grouped = new Map<string, TripPoint[]>();
  const issues: DiagnosticIssue[] = [], odometer: OdometerRow[] = [], distances: DistanceRow[] = [], gaps: GapRow[] = [];
  const add = (category: DiagnosticCategory, severity: 'ATENÇÃO' | 'CRÍTICO' | 'NÃO VERIFICADO', message: string, trip?: Trip, date?: string) =>
    issues.push({ category, severity, message, tripId: trip?.id, vehicleId: trip?.vehicle_id, date: date ?? trip?.started_at });
  let lastPointAt: string | null = null, good = 0, poor = 0, missing = 0, accuracyTotal = 0;
  for (const point of points) {
    const trip = tripById.get(point.trip_id);
    if (!trip || point.user_id !== trip.user_id) { add('Integridade das viagens', 'CRÍTICO', 'Ponto com referência ou ownership incompatível.', trip, point.captured_at); continue; }
    if (!grouped.has(point.trip_id)) grouped.set(point.trip_id, []);
    grouped.get(point.trip_id)!.push(point);
    const received = validDate(point.created_at);
    if (received !== null && (lastPointAt === null || received > Date.parse(lastPointAt))) lastPointAt = point.created_at;
    if (!validCoordinate(point)) add('Integridade das viagens', 'CRÍTICO', 'Coordenadas inválidas.', trip, point.captured_at);
    if (point.accuracy_meters == null || !Number.isFinite(point.accuracy_meters) || point.accuracy_meters < 0) missing++;
    else if (point.accuracy_meters <= DIAGNOSTIC_LIMITS.accuracyMeters) { good++; accuracyTotal += point.accuracy_meters; }
    else { poor++; accuracyTotal += point.accuracy_meters; add('Qualidade GPS', 'ATENÇÃO', 'Precisão estimada acima de 25 m.', trip, point.captured_at); }
  }
  for (const trip of trips) {
    const started = validDate(trip.started_at), ended = validDate(trip.ended_at);
    if (!vehicleIds.has(trip.vehicle_id) || !vehicles.find(v => v.id === trip.vehicle_id && v.user_id === trip.user_id))
      add('Integridade das viagens', 'CRÍTICO', 'Veículo associado ausente ou de outro usuário.', trip);
    if (trip.status === 'COMPLETED' && ended === null) add('Integridade das viagens', 'ATENÇÃO', 'Viagem concluída sem horário válido de encerramento.', trip);
    if (started !== null && ended !== null && ended < started) add('Consistência temporal', 'CRÍTICO', 'Encerramento anterior ao início.', trip);
    if (trip.status === 'COMPLETED' && (trip.duration_seconds == null || !Number.isFinite(trip.duration_seconds) || trip.duration_seconds < 0))
      add('Consistência temporal', 'ATENÇÃO', 'Duração ausente ou negativa.', trip);
    else if (started !== null && ended !== null && trip.duration_seconds != null && Math.abs((ended - started) / 1000 - trip.duration_seconds) > DIAGNOSTIC_LIMITS.durationToleranceSeconds)
      add('Consistência temporal', 'ATENÇÃO', 'Duração difere dos horários em mais de 60 s.', trip);
    if (trip.status === 'IN_PROGRESS' && started !== null && now.getTime() - started > DIAGNOSTIC_LIMITS.unusualTripHours * 3600000)
      add('Integridade das viagens', 'ATENÇÃO', 'Viagem em andamento há mais de 24 h.', trip);
    const tripPoints = (grouped.get(trip.id) ?? []).sort((a, b) => a.sequence_number - b.sequence_number || a.id.localeCompare(b.id));
    if (trip.status === 'COMPLETED' && !tripPoints.length) add('Integridade das viagens', 'NÃO VERIFICADO', 'Sem GPS registrado; a origem manual não pode ser distinguida com segurança.', trip);
    if (trip.status === 'COMPLETED' && !finitePositive(trip.gps_distance_km)) add('Distância recalculada', 'NÃO VERIFICADO', 'Distância GPS ausente ou zero.', trip);
    const gps = trip.gps_distance_km;
    if (trip.distance_km != null && trip.start_odometer_km != null && trip.end_odometer_km != null &&
      Number.isFinite(trip.distance_km) && Number.isFinite(trip.start_odometer_km) && Number.isFinite(trip.end_odometer_km) &&
      Math.abs(trip.distance_km - (trip.end_odometer_km - trip.start_odometer_km)) > 0.01)
      add('Odômetro', 'ATENÇÃO', 'distance_km difere de end_odometer_km menos start_odometer_km.', trip);
    const odo = trip.distance_km != null && Number.isFinite(trip.distance_km) && trip.distance_km >= 0 ? trip.distance_km
      : trip.start_odometer_km != null && trip.end_odometer_km != null ? trip.end_odometer_km - trip.start_odometer_km : null;
    const comparison = classifyOdometer(gps, odo);
    if (comparison && finitePositive(gps) && odo !== null) {
      odometer.push({ tripId: trip.id, vehicleId: trip.vehicle_id, date: trip.ended_at ?? trip.started_at, gpsKm: gps, odometerKm: odo, ...comparison });
      if (comparison.severity !== 'APROVADO') add('Odômetro', comparison.severity, 'GPS e odômetro divergem além dos limites operacionais.', trip);
    }
    const recalculatedKm = recalculateDistance(tripPoints);
    if (tripPoints.length >= 2 && finitePositive(gps)) {
      const differenceKm = Math.abs(recalculatedKm - gps), differencePercent = differenceKm / gps * 100;
      distances.push({ tripId: trip.id, vehicleId: trip.vehicle_id, recordedKm: gps, recalculatedKm, differenceKm, differencePercent });
      if (differenceKm > DIAGNOSTIC_LIMITS.distanceToleranceKm && differencePercent > DIAGNOSTIC_LIMITS.distanceTolerancePercent)
        add('Distância recalculada', 'ATENÇÃO', 'Soma Haversine difere do GPS registrado; filtros de captura podem explicar.', trip);
    }
    for (let i = 0; i < tripPoints.length; i++) {
      const p = tripPoints[i], timestamp = validDate(p.captured_at);
      if (!Number.isInteger(p.sequence_number) || p.sequence_number < 0) add('Sequência GPS', 'CRÍTICO', 'Número de sequência inválido.', trip, p.captured_at);
      if (timestamp === null) add('Consistência temporal', 'CRÍTICO', 'Horário de ponto inválido.', trip, p.captured_at);
      else if ((started !== null && timestamp < started - 30000) || (ended !== null && timestamp > ended + 30000))
        add('Consistência temporal', 'ATENÇÃO', 'Ponto fora do intervalo da viagem (tolerância de 30 s).', trip, p.captured_at);
      if (i === 0) continue;
      const previous = tripPoints[i - 1], previousTime = validDate(previous.captured_at);
      if (p.sequence_number === previous.sequence_number) add('Sequência GPS', 'CRÍTICO', 'sequence_number duplicado.', trip, p.captured_at);
      else if (p.sequence_number > previous.sequence_number + 1) add('Sequência GPS', 'ATENÇÃO', 'Lacuna em sequence_number; não prova perda física de pontos.', trip, p.captured_at);
      if (timestamp !== null && previousTime !== null) {
        if (timestamp < previousTime) add('Consistência temporal', 'ATENÇÃO', 'Horários fora de ordem na sequência GPS.', trip, p.captured_at);
        const seconds = (timestamp - previousTime) / 1000;
        if (seconds > 15 && validCoordinate(previous) && validCoordinate(p)) {
          const endpointMeters = haversineDistance(previous.latitude, previous.longitude, p.latitude, p.longitude) * 1000;
          gaps.push({ tripId: trip.id, vehicleId: trip.vehicle_id, date: p.captured_at, seconds, endpointMeters,
            kind: seconds > 300 ? 'EXTENSO' : seconds > 60 ? 'RELEVANTE' : 'PROLONGADO',
            movement: endpointMeters <= 10 ? 'EXTREMOS PRÓXIMOS' : 'DESLOCAMENTO ENTRE EXTREMOS' });
          add('Continuidade GPS', seconds > 60 ? 'ATENÇÃO' : 'ATENÇÃO', `Intervalo GPS de ${Math.round(seconds)} s; só os extremos são conhecidos.`, trip, p.captured_at);
        }
      }
    }
  }
  const completed = trips.filter(t => t.status === 'COMPLETED');
  const lastTrip = trips.reduce<string | null>((latest, trip) => !latest || (validDate(trip.created_at) ?? 0) > (validDate(latest) ?? 0) ? trip.created_at : latest, null);
  const lastTripUpdate = trips.reduce<string | null>((latest, trip) => !latest || (validDate(trip.updated_at) ?? 0) > (validDate(latest) ?? 0) ? trip.updated_at : latest, null);
  const lastDatabaseUpdateAt = [lastTripUpdate, lastPointAt].filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
  const status = Object.fromEntries(categories.map(category => {
    if (category === 'Disponibilidade do backend') return [category, 'NÃO VERIFICADO'];
    const relevant = issues.filter(issue => issue.category === category);
    const value = relevant.reduce<Severity>((current, issue) => severityRank[issue.severity] > severityRank[current] ? issue.severity : current, relevant.length ? 'NÃO VERIFICADO' : 'APROVADO');
    return [category, value];
  })) as Record<DiagnosticCategory, Severity>;
  if (points.length === 0) for (const category of ['Sequência GPS', 'Continuidade GPS', 'Qualidade GPS', 'Distância recalculada'] as DiagnosticCategory[]) status[category] = 'NÃO VERIFICADO';
  if (!odometer.length && !issues.some(issue => issue.category === 'Odômetro')) status.Odômetro = 'NÃO VERIFICADO';
  if (!trips.length) for (const category of categories) status[category] = 'NÃO VERIFICADO';
  return { analyzedAt: now.toISOString(), summary: { totalTrips: trips.length, completed: completed.length,
    cancelled: trips.filter(t => t.status === 'CANCELLED').length, inProgress: trips.filter(t => t.status === 'IN_PROGRESS').length,
    pointCount: points.length, gpsKm: completed.reduce((sum, t) => sum + (finitePositive(t.gps_distance_km) ? t.gps_distance_km : 0), 0),
    completedSeconds: completed.reduce((sum, t) => sum + (t.duration_seconds != null && t.duration_seconds > 0 ? t.duration_seconds : 0), 0),
    lastTripAt: lastTrip, lastPointAt, lastDatabaseUpdateAt }, odometer, distances, gaps, issues,
    quality: { count: points.length, withAccuracy: good + poor, good, poor, missing, averageMeters: good + poor ? accuracyTotal / (good + poor) : null }, categories: status };
}
