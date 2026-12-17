import AsyncStorage from "@react-native-async-storage/async-storage";
import { addEventListener, fetch as fetchNetwork, NetInfoState } from "@react-native-community/netinfo";
import notifee, { AndroidImportance, EventType } from "@notifee/react-native";
import DeviceInfo from "react-native-device-info";
import {
  DocumentDirectoryPath,
  downloadFile,
  exists,
  hash as hashFile,
  mkdir,
  stat as statFile,
  unlink,
} from "react-native-fs";
import { fetchWithTimeout } from "./fetchWithTimeout";
import { canRequestPackageInstalls, installApk, openInstallSettings } from "./AppUpdateNative";
import { APP_NAME } from "../theme/theme";

const API_BASE_URL = "https://api.cbinformatica.net:9031";
// Descarga directa de archivos del último release. No se usa api.github.com porque sin
// autenticación permite solo 60 consultas por hora por IP pública, y todos los móviles de
// una misma red comparten esa cuota: al agotarse, GitHub responde 403 y nadie se actualiza.
const GITHUB_RELEASES_URL = "https://github.com/LuisSG9915/XALLAPAN_ANDROID/releases";
const GITHUB_MANIFEST_URL = `${GITHUB_RELEASES_URL}/latest/download/update.json`;
const GITHUB_APK_ASSET = "app-release.apk";
const APPLICATION_ID = "com.awesomeproject";
const CHANNEL_ID = "actualizaciones-app";
const NOTIFIED_VERSION_KEY = "@xallapan/actualizacion_version_notificada";
const LAST_CHECK_KEY = "@xallapan/actualizacion_ultima_consulta";
const DEFERRED_VERSION_KEY = "@xallapan/actualizacion_version_pospuesta";
const DEFERRED_UNTIL_KEY = "@xallapan/actualizacion_pospuesta_hasta";
const LAST_TARGET_ID_KEY = "@xallapan/actualizacion_ultimo_objetivo_id";
const LAST_TARGET_VERSION_KEY = "@xallapan/actualizacion_ultimo_objetivo_version";
const INSTALLATION_ID_KEY = "@xallapan/actualizacion_id_instalacion";
const CHECK_INTERVAL_MS = 15 * 60 * 1000;
const DATA_DEFER_INTERVAL_MS = 30 * 60 * 1000;
const DOWNLOAD_DIRECTORY = "updates";

export type AppUpdate = {
  id: number;
  plataforma: string;
  versionCode: number;
  versionApp: string;
  downloadUrl: string;
  sha256?: string | null;
  tamanoBytes?: number | null;
  obligatoria: boolean;
  forzarInmediata: boolean;
  permitirPosponerDatos: boolean;
  fechaDespliegueUtc?: string | null;
  notas?: string | null;
};

export type UpdateCheckContext = "startup" | "foreground" | "login" | "restored" | "notification" | "poll";
export type AppUpdatePhase =
  | "idle"
  | "checking"
  | "available"
  | "waiting_wifi"
  | "awaiting_data_consent"
  | "downloading"
  | "ready_to_install"
  | "awaiting_install_permission"
  | "installing"
  | "deferred"
  | "offline"
  | "error";

export type AppUpdateState = {
  phase: AppUpdatePhase;
  update: AppUpdate | null;
  progress: number;
  networkType: string | null;
  blocking: boolean;
  localPath: string | null;
  error: string | null;
};

type StateListener = (state: AppUpdateState) => void;

class AppUpdateService {
  private inicializado = false;
  private consultaEnCurso: Promise<AppUpdate | null> | null = null;
  private descargaEnCurso: Promise<string | null> | null = null;
  private notificationUnsubscribe: (() => void) | null = null;
  private networkUnsubscribe: (() => void) | null = null;
  private listeners = new Set<StateListener>();
  private state: AppUpdateState = {
    phase: "idle",
    update: null,
    progress: 0,
    networkType: null,
    blocking: false,
    localPath: null,
    error: null,
  };

  getState(): AppUpdateState {
    return this.state;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  async inicializar(): Promise<void> {
    if (this.inicializado) return;

    await this.asegurarCanal();
    await notifee.requestPermission();

    this.notificationUnsubscribe = notifee.onForegroundEvent(async ({ type, detail }) => {
      if (type !== EventType.PRESS && type !== EventType.ACTION_PRESS) return;
      const updateId = Number(detail.notification?.data?.updateId);
      if (Number.isFinite(updateId) && updateId > 0) {
        await this.manejarToqueNotificacion(updateId);
      }
    });

    const initialNotification = await notifee.getInitialNotification();
    const initialUpdateId = Number(initialNotification?.notification?.data?.updateId);
    if (Number.isFinite(initialUpdateId) && initialUpdateId > 0) {
      await this.manejarToqueNotificacion(initialUpdateId);
    }

    this.networkUnsubscribe = addEventListener((network) => {
      const update = this.state.update;
      const canStartDownload = update &&
        !this.descargaEnCurso &&
        this.esWifi(network) &&
        ["available", "awaiting_data_consent", "deferred", "error"].includes(this.state.phase);
      if (canStartDownload) {
        void this.iniciarDescarga(update, false);
      }
    });

    await this.obtenerIdInstalacion();
    this.inicializado = true;
  }

  async procesarPushActualizacion(): Promise<void> {
    await this.verificarActualizacion(true, "notification");
  }

  async verificarActualizacion(
    force = false,
    context: UpdateCheckContext = "foreground",
  ): Promise<AppUpdate | null> {
    if (this.consultaEnCurso) {
      // Otra revisión ya está en curso (p. ej. la de inicio): se reutiliza su resultado, pero si
      // este contexto exige mostrar la ventana (sesión restaurada, login), se abre igualmente.
      const enCurso = await this.consultaEnCurso;
      if (enCurso && this.debeBloquear(enCurso, context) && !this.state.blocking) {
        this.setState({ blocking: true });
      }
      return enCurso;
    }

    this.consultaEnCurso = this.verificarActualizacionInterno(force, context);
    try {
      return await this.consultaEnCurso;
    } finally {
      this.consultaEnCurso = null;
    }
  }

  async autorizarDatos(): Promise<void> {
    const update = this.state.update;
    if (!update) return;
    await this.iniciarDescarga(update, true);
  }

  async posponerDatos(): Promise<void> {
    const update = this.state.update;
    if (!update) return;

    await AsyncStorage.multiSet([
      [DEFERRED_VERSION_KEY, String(update.versionCode)],
      [DEFERRED_UNTIL_KEY, String(Date.now() + DATA_DEFER_INTERVAL_MS)],
    ]);
    this.setState({ phase: "deferred", blocking: false, error: null });
    void this.registrarEvento(update, "pospuesta_datos");
  }

  /**
   * Abre la ventana de actualización desde el Panel Principal (o reanuda una descarga/instalación pendiente).
   */
  async abrirActualizacion(): Promise<void> {
    if (!this.state.update) {
      await this.verificarActualizacion(true, "notification");
    }

    const update = this.state.update;
    if (!update) return;

    if (update.versionCode <= Number(DeviceInfo.getBuildNumber())) {
      await this.registrarVersionInstaladaSiCorresponde();
      await this.limpiarEstadoActualizado();
      return;
    }

    const localPath = await this.obtenerApkLocalValido(update);
    if (localPath) {
      await this.limpiarPosposicion();
      this.setState({
        phase: "ready_to_install",
        progress: 1,
        localPath,
        blocking: true,
        error: null,
      });
      return;
    }

    if (this.state.phase === "downloading" || this.descargaEnCurso) {
      this.setState({ blocking: true, error: null });
      return;
    }

    await this.limpiarPosposicion();

    const network = await fetchNetwork().catch(() => null);
    if (!this.tieneInternet(network)) {
      this.setState({
        phase: "error",
        networkType: network?.type ?? null,
        blocking: true,
        error: "Sin conexión a internet para descargar la actualización.",
      });
      return;
    }

    if (this.esWifi(network)) {
      this.setState({ blocking: true, networkType: network?.type ?? null, error: null });
      await this.iniciarDescarga(update, false);
      return;
    }

    this.setState({
      phase: "awaiting_data_consent",
      networkType: network?.type ?? null,
      blocking: true,
      error: null,
    });
  }

  /**
   * Cierra la ventana (botón X / atrás) sin cancelar la descarga ni la instalación pendiente.
   * Una actualización con forzarInmediata no se puede cerrar.
   */
  cerrarVentana(): void {
    const update = this.state.update;
    if (!update || update.forzarInmediata) return;
    this.setState({ blocking: false });
  }

  async instalarActualizacion(): Promise<void> {
    const update = this.state.update;
    const path = this.state.localPath;
    if (!update || !path) return;

    try {
      const allowed = await canRequestPackageInstalls();
      if (!allowed) {
        this.setState({ phase: "awaiting_install_permission", error: null });
        await openInstallSettings();
        return;
      }

      await installApk(path);
      this.setState({ phase: "installing", blocking: true, error: null });
      void this.registrarEvento(update, "instalador_abierto");
    } catch (error: any) {
      this.setState({ phase: "error", error: error?.message || "No fue posible abrir el instalador." });
      void this.registrarEvento(update, "error", error?.message);
    }
  }

  async registrarDispositivo(datos: {
    idUsuario?: number | null;
    sucursal?: number | null;
    tokenFcm?: string | null;
    notificacionesHabilitadas?: boolean | null;
  } = {}): Promise<void> {
    const idInstalacion = await this.obtenerIdInstalacion();
    try {
      await fetchWithTimeout(
        `${API_BASE_URL}/api/AppUpdates/device`,
        {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify({
            idInstalacion,
            plataforma: "android",
            applicationId: APPLICATION_ID,
            idUsuario: datos.idUsuario ?? null,
            sucursal: datos.sucursal ?? null,
            versionCode: Number(DeviceInfo.getBuildNumber()),
            versionApp: DeviceInfo.getVersion(),
            tokenFcm: datos.tokenFcm ?? null,
            notificacionesHabilitadas: datos.notificacionesHabilitadas ?? null,
          }),
        },
        8000,
      );
    } catch (error) {
      console.warn("[AppUpdateService] No se pudo registrar el dispositivo:", error);
    }
  }

  private async verificarActualizacionInterno(
    force: boolean,
    context: UpdateCheckContext,
  ): Promise<AppUpdate | null> {
    const lastCheck = Number(await AsyncStorage.getItem(LAST_CHECK_KEY));
    const installFlowInProgress = this.state.phase === "installing" || this.state.phase === "awaiting_install_permission";
    if (!force && !installFlowInProgress && Number.isFinite(lastCheck) && Date.now() - lastCheck < CHECK_INTERVAL_MS) {
      return this.state.update;
    }

    const network = await fetchNetwork().catch(() => null);
    if (!this.tieneInternet(network)) {
      const restaurada = await this.restaurarApkLocalSiExiste(network?.type ?? null);
      if (restaurada) return restaurada;
      this.setState({ phase: "offline", networkType: network?.type ?? null, blocking: false, error: null });
      return null;
    }

    this.setState({ phase: "checking", networkType: network?.type ?? null, error: null });

    try {
      const actualizacion = await this.consultarUltimoRelease();
      await AsyncStorage.setItem(LAST_CHECK_KEY, String(Date.now()));

      if (!actualizacion || actualizacion.versionCode <= Number(DeviceInfo.getBuildNumber())) {
        await this.registrarVersionInstaladaSiCorresponde();
        await this.limpiarEstadoActualizado();
        return null;
      }

      await AsyncStorage.multiSet([
        [LAST_TARGET_ID_KEY, String(actualizacion.id)],
        [LAST_TARGET_VERSION_KEY, String(actualizacion.versionCode)],
      ]);

      // Una revisión posterior (al volver a la app, sondeo) no cierra la ventana ya abierta para la misma versión.
      const yaVisible = this.state.blocking && this.state.update?.versionCode === actualizacion.versionCode;
      this.setState({
        update: actualizacion,
        phase: "available",
        progress: 0,
        networkType: network?.type ?? null,
        blocking: yaVisible || this.debeBloquear(actualizacion, context),
        localPath: null,
        error: null,
      });
      void this.registrarEventoUnaVez(actualizacion, "detectada");

      try {
        if (await this.debeNotificar(actualizacion, context)) {
          await this.mostrarNotificacion(actualizacion);
          await AsyncStorage.setItem(NOTIFIED_VERSION_KEY, String(actualizacion.versionCode));
        }
      } catch (notificationError) {
        console.warn("[AppUpdateService] No se pudo mostrar la notificación de actualización:", notificationError);
      }

      void this.evaluarDescarga(actualizacion, context, network).catch((error) => {
        this.setState({ phase: "error", blocking: false, error: "No fue posible preparar la descarga." });
        console.warn("[AppUpdateService] No se pudo preparar la descarga:", error);
      });
      return actualizacion;
    } catch (error) {
      const restaurada = await this.restaurarApkLocalSiExiste(network?.type ?? null);
      if (restaurada) return restaurada;
      this.setState({ phase: "error", networkType: network?.type ?? null, blocking: false, error: "No fue posible verificar actualizaciones." });
      console.warn("[AppUpdateService] No se pudo verificar actualización:", error);
      return null;
    }
  }

  private async evaluarDescarga(
    update: AppUpdate,
    context: UpdateCheckContext,
    network: NetInfoState | null,
  ): Promise<void> {
    if (!update.downloadUrl) {
      this.setState({ phase: "error", error: "La actualización no tiene una descarga configurada." });
      return;
    }

    const localPath = await this.obtenerApkLocalValido(update);
    if (localPath) {
      await this.limpiarPosposicion();
      this.setState({ phase: "ready_to_install", progress: 1, localPath, error: null });
      return;
    }

    if (this.esWifi(network)) {
      await this.iniciarDescarga(update, false);
      return;
    }

    if (await this.estaPospuesta(update)) {
      this.setState({ phase: "deferred", blocking: false, networkType: network?.type ?? null });
      return;
    }

    this.setState({
      phase: "awaiting_data_consent",
      networkType: network?.type ?? null,
      blocking: this.state.blocking,
    });
  }

  private async iniciarDescarga(
    update: AppUpdate,
    autorizadaPorUsuario: boolean,
  ): Promise<string | null> {
    if (this.descargaEnCurso) return this.descargaEnCurso;

    this.descargaEnCurso = this.descargar(update, autorizadaPorUsuario);
    try {
      return await this.descargaEnCurso;
    } finally {
      this.descargaEnCurso = null;
    }
  }

  private async descargar(
    update: AppUpdate,
    autorizadaPorUsuario: boolean,
  ): Promise<string | null> {
    const network = await fetchNetwork().catch(() => null);
    if (!this.esWifi(network) && !autorizadaPorUsuario) {
      this.setState({ phase: "awaiting_data_consent", networkType: network?.type ?? null });
      return null;
    }

    const directory = `${DocumentDirectoryPath}/${DOWNLOAD_DIRECTORY}`;
    const path = `${directory}/xallapan-${update.versionCode}.apk`;
    try {
      await mkdir(directory);
      if (await exists(path)) {
        const existing = await statFile(path);
        if (await this.archivoValido(path, Number(existing.size), update)) {
          await AsyncStorage.setItem(DEFERRED_VERSION_KEY, "");
          await AsyncStorage.setItem(DEFERRED_UNTIL_KEY, "0");
          this.setState({ phase: "ready_to_install", progress: 1, localPath: path, error: null });
          return path;
        }
        await unlink(path);
      }

      this.setState({ phase: "downloading", progress: 0, localPath: path, error: null });
      void this.registrarEvento(update, "descarga_iniciada");
      let lastProgressAt = 0;
      const download = downloadFile({
        fromUrl: update.downloadUrl,
        toFile: path,
        background: true,
        discretionary: false,
        cacheable: false,
        progressDivider: 10,
        progress: ({ contentLength, bytesWritten }) => {
          const now = Date.now();
          if (now - lastProgressAt < 250 && bytesWritten < contentLength) return;
          lastProgressAt = now;
          const progress = contentLength > 0 ? bytesWritten / contentLength : 0;
          this.setState({ phase: "downloading", progress, localPath: path });
        },
      });
      const result = await download.promise;
      if (result.statusCode < 200 || result.statusCode >= 300) {
        throw new Error(`HTTP ${result.statusCode}`);
      }

      const stat = await statFile(path);
      if (!(await this.archivoValido(path, Number(stat.size), update))) {
        await unlink(path).catch(() => undefined);
        throw new Error("La descarga no coincide con el hash o tamaño esperado.");
      }

      await AsyncStorage.multiSet([
        [DEFERRED_VERSION_KEY, ""],
        [DEFERRED_UNTIL_KEY, "0"],
      ]);
      this.setState({ phase: "ready_to_install", progress: 1, localPath: path, error: null });
      void this.registrarEvento(update, "descargada");
      await this.mostrarNotificacionLista(update);
      return path;
    } catch (error: any) {
      // No se toca "blocking": si la ventana está abierta, sigue visible con el error y "Continuar temporalmente".
      this.setState({ phase: "error", localPath: path, error: error?.message || "No fue posible descargar la actualización." });
      void this.registrarEvento(update, "error", error?.message);
      return null;
    }
  }

  private async manejarToqueNotificacion(updateId: number): Promise<void> {
    if (this.state.update?.id === updateId && this.state.phase === "ready_to_install") {
      await this.instalarActualizacion();
      return;
    }
    await this.verificarActualizacion(true, "notification");
    if (this.state.update?.id === updateId && this.state.phase === "awaiting_data_consent") {
      this.setState({ blocking: true });
    }
  }

  private async asegurarCanal(): Promise<void> {
    await notifee.createChannel({
      id: CHANNEL_ID,
      name: "Actualizaciones de la aplicación",
      importance: AndroidImportance.HIGH,
      sound: "default",
      vibration: true,
    });
  }

  private async mostrarNotificacion(update: AppUpdate): Promise<void> {
    await this.asegurarCanal();
    await notifee.displayNotification({
      id: `actualizacion-${update.versionCode}`,
      title: "Nueva versión disponible",
      body: `${APP_NAME} ${update.versionApp} está disponible. Toca para revisar la descarga.`,
      data: {
        updateId: String(update.id),
        versionCode: String(update.versionCode),
      },
      android: {
        channelId: CHANNEL_ID,
        importance: AndroidImportance.HIGH,
        pressAction: { id: "default" },
        smallIcon: "ic_launcher",
      },
    });
  }

  private async mostrarNotificacionLista(update: AppUpdate): Promise<void> {
    await this.asegurarCanal();
    await notifee.displayNotification({
      id: `actualizacion-lista-${update.versionCode}`,
      title: "Actualización lista para instalar",
      body: `${APP_NAME} ${update.versionApp} terminó de descargarse. Toca para instalar.`,
      data: {
        updateId: String(update.id),
        versionCode: String(update.versionCode),
      },
      android: {
        channelId: CHANNEL_ID,
        importance: AndroidImportance.HIGH,
        pressAction: { id: "default" },
        smallIcon: "ic_launcher",
      },
    });
  }

  private async registrarEventoUnaVez(update: AppUpdate, event: string): Promise<void> {
    const key = `@xallapan/actualizacion_evento:${event}:${update.versionCode}`;
    if (await AsyncStorage.getItem(key)) return;
    if (await this.registrarEvento(update, event)) {
      await AsyncStorage.setItem(key, "1");
    }
  }

  private async registrarVersionInstaladaSiCorresponde(): Promise<void> {
    const targetVersion = Number(await AsyncStorage.getItem(LAST_TARGET_VERSION_KEY));
    const targetId = Number(await AsyncStorage.getItem(LAST_TARGET_ID_KEY));
    const installedVersion = Number(DeviceInfo.getBuildNumber());
    if (!Number.isFinite(targetVersion) || targetVersion <= 0 || installedVersion < targetVersion) return;

    const update: AppUpdate = {
      id: Number.isFinite(targetId) ? targetId : 0,
      plataforma: "android",
      versionCode: targetVersion,
      versionApp: "",
      downloadUrl: "",
      obligatoria: false,
      forzarInmediata: false,
      permitirPosponerDatos: true,
    };
    if (await this.registrarEvento(update, "actualizada")) {
      await AsyncStorage.multiSet([
        [LAST_TARGET_ID_KEY, ""],
        [LAST_TARGET_VERSION_KEY, "0"],
      ]);
    }
  }

  private async registrarEvento(update: AppUpdate, event: string, detail?: string): Promise<boolean> {
    try {
      const response = await fetchWithTimeout(
        `${API_BASE_URL}/api/AppUpdates/events`,
        {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify({
            // Las versiones vienen de GitHub, no de cat_actualizaciones: enviar su número violaría la llave foránea.
            idActualizacion: null,
            idInstalacion: await this.obtenerIdInstalacion(),
            versionCodeInstalada: Number(DeviceInfo.getBuildNumber()),
            versionCodeObjetivo: update.versionCode,
            tipoEvento: event,
            detalle: detail ?? null,
          }),
        },
        8000,
      );
      return response.ok;
    } catch (error) {
      console.warn(`[AppUpdateService] No se pudo registrar evento ${event}:`, error);
      return false;
    }
  }

  private async obtenerIdInstalacion(): Promise<string> {
    const stored = await AsyncStorage.getItem(INSTALLATION_ID_KEY);
    if (stored) return stored;
    const id = `xallapan-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    await AsyncStorage.setItem(INSTALLATION_ID_KEY, id);
    return id;
  }

  private async estaPospuesta(update: AppUpdate): Promise<boolean> {
    const version = Number(await AsyncStorage.getItem(DEFERRED_VERSION_KEY));
    const until = Number(await AsyncStorage.getItem(DEFERRED_UNTIL_KEY));
    return version === update.versionCode && Number.isFinite(until) && until > Date.now();
  }

  private async limpiarPosposicion(): Promise<void> {
    await AsyncStorage.multiSet([
      [DEFERRED_VERSION_KEY, ""],
      [DEFERRED_UNTIL_KEY, "0"],
    ]);
  }

  private async restaurarApkLocalSiExiste(networkType: string | null): Promise<AppUpdate | null> {
    const pendiente = this.state.update;
    if (!pendiente || pendiente.versionCode <= Number(DeviceInfo.getBuildNumber())) return null;
    const localPath = await this.obtenerApkLocalValido(pendiente);
    if (!localPath) return null;
    this.setState({
      phase: "ready_to_install",
      progress: 1,
      networkType,
      localPath,
      error: null,
    });
    return pendiente;
  }

  private async obtenerApkLocalValido(update: AppUpdate): Promise<string | null> {
    const path = `${DocumentDirectoryPath}/${DOWNLOAD_DIRECTORY}/xallapan-${update.versionCode}.apk`;
    try {
      if (!(await exists(path))) return null;
      const existing = await statFile(path);
      return (await this.archivoValido(path, Number(existing.size), update)) ? path : null;
    } catch {
      return null;
    }
  }

  private async archivoValido(path: string, size: number, update: AppUpdate): Promise<boolean> {
    if (update.tamanoBytes && size !== update.tamanoBytes) return false;
    if (!update.sha256) return size > 0;
    const hash = await hashFile(path, "sha256");
    return hash.toLowerCase() === update.sha256.toLowerCase();
  }

  private async limpiarEstadoActualizado(): Promise<void> {
    const currentPath = this.state.localPath;
    if (currentPath && await exists(currentPath)) {
      await unlink(currentPath).catch(() => undefined);
    }
    this.setState({ phase: "idle", update: null, progress: 0, blocking: false, localPath: null, error: null });
  }

  private async consultarUltimoRelease(): Promise<AppUpdate | null> {
    const response = await fetchWithTimeout(
      GITHUB_MANIFEST_URL,
      { headers: { accept: "application/json" } },
      10000,
    );
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const manifest = await response.json();
    return this.actualizacionDesdeManifiesto(manifest);
  }

  private actualizacionDesdeManifiesto(manifest: any): AppUpdate | null {
    if (!manifest || typeof manifest !== "object") return null;
    const versionCode = Number(manifest.versionCode ?? manifest.VersionCode);
    const versionApp = String(manifest.versionApp ?? manifest.VersionApp ?? "");
    if (!Number.isFinite(versionCode) || versionCode <= 0) return null;

    const tag = encodeURIComponent(`v${versionApp}+${versionCode}`);
    return this.normalizarActualizacion({
      plataforma: "android",
      ...manifest,
      // El versionCode identifica la versión (para notificaciones y bitácora local).
      id: versionCode,
      downloadUrl: manifest.downloadUrl ?? manifest.DownloadUrl ?? `${GITHUB_RELEASES_URL}/download/${tag}/${GITHUB_APK_ASSET}`,
    });
  }

  private normalizarActualizacion(row: any): AppUpdate | null {
    if (!row || typeof row !== "object") return null;
    const versionCode = Number(row.versionCode ?? row.VersionCode);
    const id = Number(row.id ?? row.Id);
    const downloadUrl = String(row.downloadUrl ?? row.DownloadUrl ?? row.ligaDescarga ?? row.LigaDescarga ?? "");
    if (!Number.isFinite(id) || !Number.isFinite(versionCode) || versionCode <= 0) return null;

    return {
      id,
      plataforma: String(row.plataforma ?? row.Plataforma ?? "android"),
      versionCode,
      versionApp: String(row.versionApp ?? row.VersionApp ?? ""),
      downloadUrl,
      sha256: row.sha256 ?? row.Sha256 ?? null,
      tamanoBytes: this.toNullableNumber(row.tamanoBytes ?? row.TamanoBytes),
      obligatoria: this.toBoolean(row.obligatoria ?? row.Obligatoria, false),
      forzarInmediata: this.toBoolean(row.forzarInmediata ?? row.ForzarInmediata, false),
      permitirPosponerDatos: this.toBoolean(row.permitirPosponerDatos ?? row.PermitirPosponerDatos, true),
      fechaDespliegueUtc: row.fechaDespliegueUtc ?? row.FechaDespliegueUtc ?? null,
      notas: row.notas ?? row.Notas ?? null,
    };
  }

  private debeBloquear(update: AppUpdate, context: UpdateCheckContext): boolean {
    return update.forzarInmediata ||
      (update.obligatoria && (context === "login" || context === "restored"));
  }

  private async debeNotificar(update: AppUpdate, context: UpdateCheckContext): Promise<boolean> {
    if (update.forzarInmediata && context === "notification") return true;
    const notifiedVersion = Number(await AsyncStorage.getItem(NOTIFIED_VERSION_KEY));
    return notifiedVersion !== update.versionCode;
  }

  private tieneInternet(network: NetInfoState | null): boolean {
    return network?.isConnected === true && network.isInternetReachable !== false;
  }

  private esWifi(network: NetInfoState | null): boolean {
    return this.tieneInternet(network) && (network?.type === "wifi" || network?.type === "ethernet");
  }

  private toNullableNumber(value: any): number | null {
    const number = Number(value);
    return value === null || value === undefined || value === "" || !Number.isFinite(number) ? null : number;
  }

  private toBoolean(value: any, defaultValue: boolean): boolean {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
      if (value.toLowerCase() === "false") return false;
      if (value.toLowerCase() === "true") return true;
    }
    if (value === null || value === undefined) return defaultValue;
    return Boolean(value);
  }

  private setState(patch: Partial<AppUpdateState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener(this.state));
  }
}

export default new AppUpdateService();
