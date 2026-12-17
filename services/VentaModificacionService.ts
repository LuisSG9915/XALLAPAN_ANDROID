import Realm from "realm";
import FullSyncService from "./FullSyncService";
import AuthService from "./AuthService";

export interface ModificacionVentaParams {
  noVenta: number;
  sucursal: number;
  caja?: number;
  idMovil: number;
  claveProd: number;
  nombreProducto?: string;
  cantidadNueva?: number;
  motivoModificacion?: string;
  latitud?: number;
  longitud?: number;
}

class VentaModificacionService {
  private static instance: VentaModificacionService;
  private realm: Realm | null = null;

  private constructor() {}

  static getInstance(): VentaModificacionService {
    if (!VentaModificacionService.instance) {
      VentaModificacionService.instance = new VentaModificacionService();
    }
    return VentaModificacionService.instance;
  }

  setRealm(realm: Realm): void {
    this.realm = realm;
  }

  private getRealm(): Realm {
    if (!this.realm || this.realm.isClosed) {
      throw new Error(
        "[VentaModificacionService] Realm no inicializado. Debe llamarse FullSyncService.initialize() primero",
      );
    }
    return this.realm;
  }

  private generateUUID(): string {
    return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  async quitarProducto(params: ModificacionVentaParams): Promise<void> {
    try {
      await FullSyncService.initialize();
      const realm = this.getRealm();
      const currentUser = AuthService.currentUser;

      if (!currentUser) {
        throw new Error("Usuario no autenticado");
      }

      const {
        noVenta,
        sucursal,
        caja,
        idMovil,
        claveProd,
        nombreProducto,
        cantidadNueva,
        motivoModificacion,
        latitud,
        longitud,
      } = params;

      if (FullSyncService.esVentaDePedido(noVenta, sucursal, idMovil)) {
        throw new Error("Las ventas de pedido no se pueden modificar");
      }

      realm.write(() => {
        const ventas = realm
          .objects("Venta")
          .filtered(`noVenta == ${noVenta} AND sucursal == ${sucursal} AND claveProd == ${claveProd}`);

        console.log(
          `[VentaModificacion] Buscando renglón noVenta=${noVenta}, sucursal=${sucursal}, claveProd=${claveProd}`,
        );
        console.log(`[VentaModificacion] Encontrados ${ventas.length} registros`);

        if (ventas.length === 0) {
          console.warn(`[VentaModificacion] ⚠️ No se encontró el renglón especificado`);
        }

        let cantidadAnteriorGuardada = 0;

        // PASO 1: Ajustar inventario por la diferencia con el desglose de sp_MovilesVentasMovilErp,
        // en ambos sentidos (igual que el 1201 de sp_ProcesarVentasModificacion).
        // Si hay copia con y sin idMovil (antes de la sincronización), solo se usa la que tiene idMovil.
        const hayConIdMovil = ventas.some((v: any) => !!v.idMovil);
        ventas.forEach((venta: any) => {
          const cantidadAnterior = venta.cantProducto || 0;
          cantidadAnteriorGuardada = cantidadAnterior;
          if (hayConIdMovil && !venta.idMovil) return;

          const cantFinal = cantidadNueva ?? 0;
          const diferencia = cantFinal - cantidadAnterior; // > 0 se vende más, < 0 se devuelve

          if (diferencia !== 0) {
            FullSyncService.aplicarDesgloseVentaEnInventario(
              sucursal,
              claveProd,
              diferencia,
              `modificación venta ${noVenta} prod ${claveProd} ${cantidadAnterior}→${cantFinal}`,
            );
          }
        });

        // PASO 2: Actualizar cantidad, precio e importe en Realm
        ventas.forEach((venta: any) => {
          const cantFinal = cantidadNueva ?? 0;
          const precioUnitario = venta.precio || 0;
          venta.cantProducto = cantFinal;
          venta.importe = cantFinal * precioUnitario;
          if (cantFinal === 0) {
            venta.precio = 0;
          }
          console.log(
            `[VentaModificacion] Renglón actualizado - ID: ${venta.id}, cantProducto: ${cantFinal}, importe: ${venta.importe}`,
          );
        });

        // PASO 3: Registrar la modificación para envío al servidor
        const modificacionId = this.generateUUID();
        const fechaModifica = new Date();

        realm.create("VentaModificacion", {
          id: modificacionId,
          sucursal,
          noVenta,
          caja: caja ?? 1,
          idMovil,
          claveProd,
          nombreProducto: nombreProducto ?? "",
          cantidadAnterior: cantidadAnteriorGuardada,
          cantidadNueva: cantidadNueva ?? 0,
          usuarioModifica: currentUser.id,
          fechaModifica,
          motivoModificacion: motivoModificacion ?? "Modificación de renglón desde móvil",
          latitud: latitud ?? 0,
          longitud: longitud ?? 0,
          fechaAlta: new Date(),
          enviado: false,
        });

        console.log(
          `[VentaModificacion] ✅ Renglón modificado localmente: noVenta=${noVenta}, claveProd=${claveProd}, cantNueva=${
            cantidadNueva ?? 0
          }`,
        );
      });
    } catch (error) {
      console.error("[VentaModificacion] Error al modificar venta:", error);
      throw error;
    }
  }

  /**
   * Modifica la cantidad de un renglón de una venta LOCAL que aún no se envió al servidor
   * (noVenta == 0 y arrastreEnviado != true). No registra VentaModificacion: el arrastre
   * enviará las cantidades ya corregidas.
   */
  async modificarRenglonLocal(params: {
    sucursal: number;
    idMovil: number;
    claveProd: number;
    cantidadNueva: number;
  }): Promise<void> {
    await FullSyncService.initialize();
    const realm = this.getRealm();
    const { sucursal, idMovil, claveProd, cantidadNueva } = params;

    if (!Number.isInteger(cantidadNueva) || cantidadNueva < 0) {
      throw new Error("Cantidad no válida");
    }
    if (FullSyncService.esVentaDePedido(0, sucursal, idMovil)) {
      throw new Error("Las ventas de pedido no se pueden modificar");
    }

    realm.write(() => {
      const ventas = realm
        .objects("Venta")
        .filtered(
          `noVenta == 0 AND sucursal == ${sucursal} AND claveProd == ${claveProd} AND (idMovil == ${idMovil} OR id == ${idMovil})`,
        );

      if (ventas.length === 0) {
        throw new Error("No se encontró el renglón de la venta local");
      }
      if (ventas.some((v: any) => v.arrastreEnviado === true)) {
        throw new Error("Venta mandada al servidor, sincroniza para modificar");
      }

      ventas.forEach((venta: any) => {
        const cantidadAnterior = venta.cantProducto || 0;
        const diferencia = cantidadNueva - cantidadAnterior; // > 0 se vende más, < 0 se devuelve
        if (diferencia !== 0) {
          FullSyncService.aplicarDesgloseVentaEnInventario(
            sucursal,
            claveProd,
            diferencia,
            `modificación venta local ${idMovil} prod ${claveProd} ${cantidadAnterior}→${cantidadNueva}`,
          );
        }
        venta.cantProducto = cantidadNueva;
        venta.importe = cantidadNueva * (venta.precio || 0);
      });
    });
  }

  getModificacionesPendientes(): any[] {
    try {
      const realm = this.getRealm();
      const modificaciones = realm.objects("VentaModificacion").filtered("enviado == false");
      return Array.from(modificaciones);
    } catch (error) {
      console.error("[VentaModificacion] Error al obtener modificaciones:", error);
      return [];
    }
  }
}

export default VentaModificacionService;
