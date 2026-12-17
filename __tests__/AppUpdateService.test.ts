const mockStorage = new Map<string, string>();
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn((key: string) => Promise.resolve(mockStorage.get(key) ?? null)),
    setItem: jest.fn((key: string, value: string) => {
      mockStorage.set(key, value);
      return Promise.resolve();
    }),
    multiSet: jest.fn((entries: Array<[string, string]>) => {
      entries.forEach(([key, value]) => mockStorage.set(key, value));
      return Promise.resolve();
    }),
  },
}));

jest.mock("@react-native-community/netinfo", () => ({
  __esModule: true,
  fetch: jest.fn(() => Promise.resolve({ type: "wifi", isConnected: true, isInternetReachable: true })),
}));

jest.mock("@notifee/react-native", () => ({
  __esModule: true,
  default: {
    createChannel: jest.fn(() => Promise.resolve()),
    requestPermission: jest.fn(() => Promise.resolve()),
    onForegroundEvent: jest.fn(() => jest.fn()),
    getInitialNotification: jest.fn(() => Promise.resolve(null)),
    displayNotification: jest.fn(() => Promise.resolve()),
  },
  AndroidImportance: { HIGH: 4 },
  EventType: { PRESS: 1, ACTION_PRESS: 2 },
}));

jest.mock("react-native-device-info", () => ({
  __esModule: true,
  default: {
    getBuildNumber: jest.fn(() => "3"),
    getVersion: jest.fn(() => "1.4"),
  },
}));

jest.mock("react-native-fs", () => ({
  __esModule: true,
  DocumentDirectoryPath: "/data/user/0/com.awesomeproject/files",
  mkdir: jest.fn(() => Promise.resolve()),
  exists: jest.fn(() => Promise.resolve(false)),
  stat: jest.fn(() => Promise.resolve({ size: 100 })),
  unlink: jest.fn(() => Promise.resolve()),
  hash: jest.fn(() => Promise.resolve("abc123")),
  downloadFile: jest.fn(),
}));

jest.mock("../services/AppUpdateNative", () => ({
  canRequestPackageInstalls: jest.fn(() => Promise.resolve(true)),
  installApk: jest.fn(() => Promise.resolve(true)),
  openInstallSettings: jest.fn(() => Promise.resolve()),
}));

jest.mock("../services/fetchWithTimeout", () => ({
  fetchWithTimeout: jest.fn(),
}));

import AppUpdateService from "../services/AppUpdateService";

const mockNetInfoFetch = jest.requireMock("@react-native-community/netinfo").fetch as jest.Mock;
const mockFetchWithTimeout = jest.requireMock("../services/fetchWithTimeout").fetchWithTimeout as jest.Mock;
const mockDownloadFile = jest.requireMock("react-native-fs").downloadFile as jest.Mock;
const mockExists = jest.requireMock("react-native-fs").exists as jest.Mock;
const mockDisplayNotification = jest.requireMock("@notifee/react-native").default.displayNotification as jest.Mock;

const createResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: jest.fn(() => Promise.resolve(body)),
});

const MANIFEST_URL = "https://github.com/LuisSG9915/XALLAPAN_ANDROID/releases/latest/download/update.json";
const EVENTS_URL = "https://api.cbinformatica.net:9031/api/AppUpdates/events";

// update.json tal como lo publica release-apk.ps1
const manifest = {
  plataforma: "android",
  versionCode: 4,
  versionApp: "1.4.0",
  sha256: "abc123",
  tamanoBytes: 100,
  obligatoria: true,
  forzarInmediata: false,
  permitirPosponerDatos: true,
  notas: "Correcciones",
};

const respondWith = (body: unknown, status = 200) => {
  mockFetchWithTimeout.mockImplementation((url: string) =>
    Promise.resolve(url === MANIFEST_URL ? createResponse(body, status) : createResponse({}, 200)),
  );
};

const manifestCalls = () => mockFetchWithTimeout.mock.calls.filter(([url]) => url === MANIFEST_URL);
const eventBodies = () => mockFetchWithTimeout.mock.calls
  .filter(([url]) => url === EVENTS_URL)
  .map(([, init]) => JSON.parse(init.body));

const flushPromises = async (): Promise<void> => {
  for (let index = 0; index < 100; index += 1) await Promise.resolve();
};

describe("AppUpdateService", () => {
  beforeEach(async () => {
    mockStorage.clear();
    jest.clearAllMocks();
    mockExists.mockResolvedValue(false);
    mockNetInfoFetch.mockResolvedValue({
      type: "wifi",
      isConnected: true,
      isInternetReachable: true,
    });
    mockDownloadFile.mockReturnValue({
      promise: Promise.resolve({ statusCode: 200 }),
    });
    // Reinicia el estado del singleton entre pruebas.
    respondWith({}, 404);
    await AppUpdateService.verificarActualizacion(true, "startup");
    jest.clearAllMocks();
    mockStorage.clear();
    respondWith(manifest);
  });

  it("lee update.json por descarga directa (no por la API de GitHub) y descarga el APK de ese release", async () => {
    const result = await AppUpdateService.verificarActualizacion(true, "login");
    await flushPromises();

    expect(manifestCalls()).toHaveLength(1);
    expect(mockFetchWithTimeout.mock.calls.some(([url]) => String(url).includes("api.github.com"))).toBe(false);
    expect(result).toMatchObject({ versionCode: 4, versionApp: "1.4.0", notas: "Correcciones" });
    expect(mockDownloadFile).toHaveBeenCalledWith(expect.objectContaining({
      fromUrl: "https://github.com/LuisSG9915/XALLAPAN_ANDROID/releases/download/v1.4.0%2B4/app-release.apk",
      toFile: expect.stringContaining("xallapan-4.apk"),
      background: true,
    }));
    expect(AppUpdateService.getState()).toMatchObject({
      phase: "ready_to_install",
      blocking: true,
      progress: 1,
    });
  });

  it("usa el downloadUrl del manifiesto cuando viene informado", async () => {
    respondWith({ ...manifest, downloadUrl: "https://example.com/xallapan.apk" });

    await AppUpdateService.verificarActualizacion(true, "login");
    await flushPromises();

    expect(mockDownloadFile).toHaveBeenCalledWith(expect.objectContaining({
      fromUrl: "https://example.com/xallapan.apk",
    }));
  });

  it("no hace nada cuando todavía no hay releases publicados", async () => {
    respondWith({}, 404);

    const result = await AppUpdateService.verificarActualizacion(true, "login");

    expect(result).toBeNull();
    expect(AppUpdateService.getState()).toMatchObject({ phase: "idle", update: null });
  });

  it("la revisión periódica también notifica la versión nueva, una sola vez", async () => {
    await AppUpdateService.verificarActualizacion(true, "poll");
    await flushPromises();
    await AppUpdateService.verificarActualizacion(true, "poll");
    await flushPromises();

    const avisos = mockDisplayNotification.mock.calls.filter(([n]) => n.id === "actualizacion-4");
    expect(avisos).toHaveLength(1);
  });

  it("si la descarga falla con la ventana abierta, muestra el error en lugar de ocultarla", async () => {
    mockDownloadFile.mockReturnValue({ promise: Promise.resolve({ statusCode: 500 }) });

    await AppUpdateService.verificarActualizacion(true, "login");
    await flushPromises();

    expect(AppUpdateService.getState()).toMatchObject({ phase: "error", blocking: true });
  });

  it("no envía el id del release de GitHub como idActualizacion de la bitácora", async () => {
    await AppUpdateService.verificarActualizacion(true, "login");
    await flushPromises();

    const bodies = eventBodies();
    expect(bodies.length).toBeGreaterThan(0);
    bodies.forEach((body) => expect(body.idActualizacion).toBeNull());
    expect(bodies[0]).toMatchObject({ versionCodeObjetivo: 4, tipoEvento: "detectada" });
  });

  it("abre la ventana si la revisión de sesión restaurada coincide con la de inicio", async () => {
    const inicio = AppUpdateService.verificarActualizacion(false, "startup");
    const restaurada = AppUpdateService.verificarActualizacion(true, "restored");
    await Promise.all([inicio, restaurada]);
    await flushPromises();

    expect(manifestCalls()).toHaveLength(1);
    expect(AppUpdateService.getState()).toMatchObject({ phase: "ready_to_install", blocking: true });
  });

  it("volver a la app no cierra la ventana de una actualización ya abierta", async () => {
    await AppUpdateService.verificarActualizacion(true, "restored");
    await flushPromises();
    expect(AppUpdateService.getState().blocking).toBe(true);

    await AppUpdateService.verificarActualizacion(true, "foreground");
    await flushPromises();

    expect(AppUpdateService.getState()).toMatchObject({ phase: "ready_to_install", blocking: true });
  });

  it("solicita autorización en datos y permite posponer temporalmente", async () => {
    mockNetInfoFetch.mockResolvedValue({
      type: "cellular",
      isConnected: true,
      isInternetReachable: true,
    });

    await AppUpdateService.verificarActualizacion(true, "login");
    await flushPromises();

    expect(mockDownloadFile).not.toHaveBeenCalled();
    expect(AppUpdateService.getState()).toMatchObject({
      phase: "awaiting_data_consent",
      blocking: true,
      networkType: "cellular",
    });

    await AppUpdateService.posponerDatos();
    expect(AppUpdateService.getState()).toMatchObject({
      phase: "deferred",
      blocking: false,
    });
  });

  it("la X cierra la ventana sin perder la actualización lista para instalar", async () => {
    await AppUpdateService.verificarActualizacion(true, "login");
    await flushPromises();
    expect(AppUpdateService.getState()).toMatchObject({ phase: "ready_to_install", blocking: true });

    AppUpdateService.cerrarVentana();

    expect(AppUpdateService.getState()).toMatchObject({
      phase: "ready_to_install",
      blocking: false,
      localPath: expect.stringContaining("xallapan-4.apk"),
    });
  });

  it("una actualización con forzarInmediata no se puede cerrar", async () => {
    respondWith({ ...manifest, forzarInmediata: true });

    await AppUpdateService.verificarActualizacion(true, "login");
    await flushPromises();
    AppUpdateService.cerrarVentana();

    expect(AppUpdateService.getState().blocking).toBe(true);
  });

  it("si el manifiesto no indica obligatoria, no bloquea al iniciar sesión", async () => {
    const { obligatoria, ...sinObligatoria } = manifest;
    respondWith(sinObligatoria);

    await AppUpdateService.verificarActualizacion(true, "login");
    await flushPromises();

    expect(AppUpdateService.getState()).toMatchObject({ phase: "ready_to_install", blocking: false });
  });

  it("no bloquea la aplicación cuando no hay conectividad validada", async () => {
    mockNetInfoFetch.mockResolvedValue({
      type: "cellular",
      isConnected: false,
      isInternetReachable: false,
    });

    const result = await AppUpdateService.verificarActualizacion(true, "login");

    expect(result).toBeNull();
    expect(mockFetchWithTimeout).not.toHaveBeenCalled();
    expect(AppUpdateService.getState()).toMatchObject({
      phase: "offline",
      blocking: false,
    });
  });

  it("abrirActualizacion reabre el modal listo para instalar si el APK ya está descargado", async () => {
    respondWith({ ...manifest, obligatoria: false });
    await AppUpdateService.verificarActualizacion(true, "login");
    await flushPromises();
    expect(AppUpdateService.getState()).toMatchObject({ phase: "ready_to_install", blocking: false });

    mockExists.mockResolvedValue(true);
    await AppUpdateService.abrirActualizacion();

    expect(AppUpdateService.getState()).toMatchObject({
      phase: "ready_to_install",
      blocking: true,
      localPath: expect.stringContaining("xallapan-4.apk"),
    });
  });

  it("si el usuario regresa del instalador sin instalar, recupera ready_to_install aunque esté en datos o sin red", async () => {
    await AppUpdateService.verificarActualizacion(true, "login");
    await flushPromises();
    await AppUpdateService.instalarActualizacion();
    expect(AppUpdateService.getState().phase).toBe("installing");

    mockExists.mockResolvedValue(true);
    mockNetInfoFetch.mockResolvedValue({
      type: "cellular",
      isConnected: true,
      isInternetReachable: true,
    });
    await AppUpdateService.verificarActualizacion(false, "foreground");
    await flushPromises();

    expect(AppUpdateService.getState()).toMatchObject({
      phase: "ready_to_install",
      blocking: true,
      localPath: expect.stringContaining("xallapan-4.apk"),
    });

    await AppUpdateService.instalarActualizacion();
    mockNetInfoFetch.mockResolvedValue({
      type: "none",
      isConnected: false,
      isInternetReachable: false,
    });
    await AppUpdateService.verificarActualizacion(false, "foreground");

    expect(AppUpdateService.getState()).toMatchObject({
      phase: "ready_to_install",
      blocking: true,
      localPath: expect.stringContaining("xallapan-4.apk"),
    });
  });

  it("abrirActualizacion solicita permiso de datos si el APK no se ha descargado en red celular", async () => {
    mockNetInfoFetch.mockResolvedValue({
      type: "cellular",
      isConnected: true,
      isInternetReachable: true,
    });
    await AppUpdateService.verificarActualizacion(true, "login");
    await flushPromises();
    await AppUpdateService.posponerDatos();
    expect(AppUpdateService.getState()).toMatchObject({ phase: "deferred", blocking: false });

    await AppUpdateService.abrirActualizacion();

    expect(AppUpdateService.getState()).toMatchObject({
      phase: "awaiting_data_consent",
      blocking: true,
      networkType: "cellular",
    });
  });
});
