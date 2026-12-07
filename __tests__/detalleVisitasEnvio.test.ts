jest.mock("realm", () => ({ __esModule: true, default: { open: jest.fn() }, UpdateMode: { Modified: "modified", All: "all", Never: "never" } }));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: { getItem: jest.fn(() => Promise.resolve(null)), setItem: jest.fn(() => Promise.resolve()), removeItem: jest.fn(() => Promise.resolve()) },
}));
jest.mock("@microsoft/signalr/dist/esm/Utils", () => ({}));
jest.mock("../services/BitacoraService", () => ({ __esModule: true, default: {} }));
jest.mock("../services/GpsBitacoraService", () => ({ __esModule: true, default: {} }));
jest.mock("../services/ReubicacionService", () => ({ __esModule: true, default: {} }));
jest.mock("../services/AuthService", () => ({ __esModule: true, default: {} }));
jest.mock("../services/ClienteFotosService", () => ({ __esModule: true, default: {} }));
jest.mock("../services/sync/SyncOrchestrator", () => ({ SyncOrchestrator: jest.fn() }));
jest.mock("../services/fetchWithTimeout", () => ({
  fetchWithTimeout: jest.fn(),
}));

import FullSyncService from "../services/FullSyncService";

const mockFetch = jest.requireMock("../services/fetchWithTimeout").fetchWithTimeout as jest.Mock;

type Detalle = { id: string; idCliente: number; idUsuario: number; idRuta: number; tipoVisita: number | null; fechaInicio: Date; fechaFin: Date | null; sincronizado: boolean; syncedAt?: Date };

const fakeRealm = (detalles: Detalle[]) => ({
  isClosed: false,
  objects: () => ({
    filtered: () => detalles.filter((d) => !d.sincronizado),
  }),
  write: (fn: () => void) => fn(),
});

const detalle = (id: string, idCliente: number): Detalle => ({
  id,
  idCliente,
  idUsuario: 4,
  idRuta: 38,
  tipoVisita: 1,
  fechaInicio: new Date(2026, 11, 7, 12, 30, 0),
  fechaFin: new Date(2026, 11, 7, 12, 31, 0),
  sincronizado: false,
});

const enviadosPorLlamada = () =>
  mockFetch.mock.calls.map(([, init]) => JSON.parse(init.body).map((v: any) => v.idCliente));

describe("enviarDetalleVisitasPendientes", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("dos cierres casi simultáneos no mandan la misma visita dos veces", async () => {
    const detalles = [detalle("a", 2142)];
    (FullSyncService as any).realm = fakeRealm(detalles);
    let liberar: () => void = () => undefined;
    mockFetch
      .mockImplementationOnce(() => new Promise((resolve) => { liberar = () => resolve({ ok: true }); }))
      .mockResolvedValue({ ok: true });

    const primero = FullSyncService.enviarDetalleVisitasPendientes(4);
    for (let i = 0; i < 50 && mockFetch.mock.calls.length === 0; i++) await Promise.resolve();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Mientras el primer envío sigue en curso se cierra otra visita.
    detalles.push(detalle("b", 6603));
    const segundo = FullSyncService.enviarDetalleVisitasPendientes(4);
    for (let i = 0; i < 50; i++) await Promise.resolve();
    expect(mockFetch).toHaveBeenCalledTimes(1); // espera a que termine el primero
    liberar();

    await expect(primero).resolves.toBe(1);
    await expect(segundo).resolves.toBe(1);
    expect(enviadosPorLlamada()).toEqual([[2142], [6603]]);
    expect(detalles.every((d) => d.sincronizado)).toBe(true);
  });

  it("si el envío falla, la visita queda pendiente para la siguiente parcial", async () => {
    const detalles = [detalle("a", 2142)];
    (FullSyncService as any).realm = fakeRealm(detalles);
    mockFetch.mockResolvedValue({ ok: false, status: 500, statusText: "Error", text: () => Promise.resolve("") });

    await expect(FullSyncService.enviarDetalleVisitasPendientes(4)).rejects.toThrow("HTTP 500");
    expect(detalles[0].sincronizado).toBe(false);

    mockFetch.mockResolvedValue({ ok: true });
    await expect(FullSyncService.enviarDetalleVisitasPendientes(4)).resolves.toBe(1);
    expect(detalles[0].sincronizado).toBe(true);
  });
});
