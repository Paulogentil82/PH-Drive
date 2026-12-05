import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SystemDiagnosticsView, diagnosticCsv } from './SystemDiagnosticsView';
import { analyzeDiagnostics } from './diagnosticAnalysis';

const mock = vi.hoisted(() => ({ load: vi.fn(), user: { id: 'user-a' } as { id: string } | null }));
vi.mock('./diagnosticService', () => ({ loadDiagnostic: mock.load }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: mock.user }) }));
vi.mock('../../lib/backendHealth', () => ({ checkBackendHealth: vi.fn() }));
vi.mock('recharts', () => ({ ResponsiveContainer: ({ children }: any) => <div>{children}</div>, AreaChart: ({ children }: any) => <div>{children}</div>, Area: () => null, CartesianGrid: () => null, Tooltip: () => null, XAxis: () => null, YAxis: () => null }));
const result = (total: number) => ({ result: { ...analyzeDiagnostics([], [], []), summary: { ...analyzeDiagnostics([], [], []).summary, totalTrips: total } }, vehicles: [{ id: 'titan', user_id: 'user-a', name: 'Titan' }, { id: 'verona', user_id: 'user-a', name: 'Verona' }] });
const pending = () => { let resolve!: (value: any) => void; const promise = new Promise<any>(yes => { resolve = yes; }); return { promise, resolve }; };

describe('interface de diagnóstico', () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; mock.user = { id: 'user-a' }; mock.load.mockReset().mockResolvedValue(result(2)); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
  const render = async () => { await act(async () => root.render(<SystemDiagnosticsView onViewTrip={() => {}} />)); };
  it('inicia em 30 dias e exige ação explícita para todo o histórico', async () => {
    await render(); expect(mock.load.mock.calls[0][1]).toEqual({ vehicleId: 'ALL', period: 30 });
    const period = container.querySelector('select[aria-label="Período"]')! as HTMLSelectElement;
    await act(async () => { period.value = 'ALL'; period.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(container.textContent).toContain('Iniciar auditoria completa'); expect(mock.load).toHaveBeenCalledTimes(1);
    const confirm = [...container.querySelectorAll('button')].find(button => button.textContent === 'Iniciar auditoria completa')!;
    await act(async () => confirm.click());
    expect(mock.load).toHaveBeenCalledTimes(2);
    expect(mock.load.mock.calls[1][1]).toEqual({ vehicleId: 'ALL', period: 'ALL' });
  });
  it('troca rápida de veículo e período ignora resposta antiga', async () => {
    await render(); const old = pending(); mock.load.mockReturnValueOnce(old.promise).mockResolvedValueOnce(result(7));
    const vehicle = container.querySelector('select[aria-label="Veículo"]')! as HTMLSelectElement;
    await act(async () => { vehicle.value = 'titan'; vehicle.dispatchEvent(new Event('change', { bubbles: true })); });
    const period = container.querySelector('select[aria-label="Período"]')! as HTMLSelectElement;
    await act(async () => { period.value = '7'; period.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => old.resolve(result(999)));
    expect(container.textContent).toContain('7'); expect(container.textContent).not.toContain('999');
    expect(mock.load.mock.calls.at(-1)?.[1]).toEqual({ vehicleId: 'titan', period: 7 });
  });
  it('falha de backend não mostra aprovação nem relatório parcial', async () => {
    mock.load.mockRejectedValue(new Error('Consulta indisponível')); await render();
    expect(container.textContent).toContain('Diagnóstico incompleto');
    expect(container.textContent).not.toContain('Viagens concluídas');
  });
  it('restaura veículo e histórico confirmados ao retornar ao módulo', async () => {
    await act(async () => root.render(<SystemDiagnosticsView onViewTrip={() => {}}
      initialContext={{ filters: { vehicleId: 'titan', period: 'ALL' }, allHistoryRequested: true }} />));
    expect(mock.load.mock.calls[0][1]).toEqual({ vehicleId: 'titan', period: 'ALL' });
    expect((container.querySelector('select[aria-label="Veículo"]') as HTMLSelectElement).value).toBe('titan');
    expect((container.querySelector('select[aria-label="Período"]') as HTMLSelectElement).value).toBe('ALL');
  });
  it('CSV identifica filtros, protege fórmulas e não duplica divergência de odômetro', () => {
    const data = result(1);
    data.vehicles[0].name = '=Titan';
    data.result.odometer = [{ tripId: 'trip', vehicleId: 'titan', date: '2026-12-04', gpsKm: 10, odometerKm: 30, differenceKm: 20, differencePercent: 200, severity: 'CRÍTICO' }];
    data.result.issues = [{ category: 'Odômetro', severity: 'CRÍTICO', message: 'GPS e odômetro divergem além dos limites operacionais.', tripId: 'trip', vehicleId: 'titan' }];
    const csv = diagnosticCsv(data.result, data.vehicles as any, { vehicleId: 'titan', period: 30 });
    expect(csv).toContain("'=Titan");
    expect(csv).toContain('Período: Últimos 30 dias');
    expect(csv.split('\r\n').filter(line => line.startsWith('"Odômetro"'))).toHaveLength(1);
    expect(csv).not.toMatch(/latitude|longitude|access_token|refresh_token/i);
  });
  it('descarta resposta após logout e inicia filtros e resultado limpos para B', async () => {
    const late = pending();
    mock.load.mockReturnValueOnce(late.promise).mockResolvedValueOnce(result(7));
    await render();
    expect(mock.load.mock.calls[0][0]).toBe('user-a');
    mock.user = null;
    await act(async () => root.render(null));
    await act(async () => late.resolve(result(999)));
    expect(container.textContent).not.toContain('999');
    mock.user = { id: 'user-b' };
    await render();
    expect(mock.load.mock.calls[1][0]).toBe('user-b');
    expect(mock.load.mock.calls[1][1]).toEqual({ vehicleId: 'ALL', period: 30 });
    expect(container.textContent).toContain('7');
    expect(container.textContent).not.toContain('999');
  });
  it('descarta resposta de A quando a identidade muda durante leitura', async () => {
    const late = pending();
    mock.load.mockReturnValueOnce(late.promise).mockResolvedValueOnce(result(8));
    await render();
    mock.user = { id: 'user-b' };
    await render();
    await act(async () => late.resolve(result(999)));
    expect(mock.load.mock.calls[1][0]).toBe('user-b');
    expect(container.textContent).toContain('8');
    expect(container.textContent).not.toContain('999');
    expect((container.querySelector('select[aria-label="Período"]') as HTMLSelectElement).value).toBe('30');
  });
});
