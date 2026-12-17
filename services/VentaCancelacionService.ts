import Realm from "realm";
import FullSyncService from "./FullSyncService";
import AuthService from "./AuthService";

export interface CancelacionVentaParams {
  noVenta: number;
  sucursal: number;
  caja?: number;
  idMovil: number;
  motivoCancelacion?: string;
  latitud?: number;
  longitud?: number;
}

class VentaCancelacionService {
  private static instance: VentaCancelacionService;
  private realm: Realm | null = null;

  private constructor() {}

  static getInstance(): VentaCancelacionService {
    if (!VentaCancelacionService.instance) {
      VentaCancelacionService.instance = new VentaCancelacionService();
    }
    return VentaCancelacionService.instance;
  }

  setRealm(realm: Realm): void {
    this.realm = realm;
  }

  private getRealm(): Realm {
    if (!this.realm || this.realm.isClosed) {
      throw new Error(
        "[VentaCancelacionService] Realm no inicializado. Debe llamarse FullSyncService.initialize() primero",
      );
    }
    return this.realm;
  }

  private generateUUID(): string {
    return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  async cancelarVenta(params: CancelacionVentaParams): Promise<void> {
    try {
      await FullSyncService.initialize();
      const realm = this.getRealm();
      const currentUser = AuthService.currentUser;

      if (!currentUser) {
        throw new Error("Usuario no autenticado");
      }

      const { noVenta, sucursal, caja, idMovil, motivoCancelacion, latitud, longitud } = params;

      if (FullSyncService.esVentaDePedido(noVenta, sucursal, idMovil)) {
        throw new Error("Las ventas de pedido no se pueden cancelar");
      }

      realm.write(() => {
        // Filtrar solo por noVenta y sucursal, ya que idMovil puede ser null para ventas sincronizadas
        const ventas = realm
          .objects("Venta")
          .filtered(`noVenta == ${noVenta} AND sucursal == ${sucursal}`);

        console.log(`[VentaCancelacion] Buscando ventas con noVenta=${noVenta}, sucursal=${sucursal}`);
        console.log(`[VentaCancelacion] Encontrados ${ventas.length} registros de venta`);

        if (ventas.length === 0) {
          console.warn(`[VentaCancelacion] ⚠️ No se encontraron ventas con los criterios especificados`);
        }

        // PASO 1: Revertir el desglose de inventario (sp_MovilesVentasMovilErp) ANTES de poner cantidades en 0.
        // Ej. 26: regresa 26 y saca el envase 18 que se había recibido.
        // Si hay copia de la venta con y sin idMovil (antes de la sincronización), solo se usa la que tiene idMovil
        // para no revertir dos veces.
        const hayConIdMovil = ventas.some((v: any) => !!v.idMovil);
        const ventasInventario = ventas.filter((v: any) => !hayConIdMovil || !!v.idMovil);
        console.log(`[VentaCancelacion] 📦 Revirtiendo inventario para ${ventasInventario.length} renglones...`);
        ventasInventario.forEach((venta: any) => {
          const claveProd = venta.claveProd;
          const cantidadVendida = venta.cantProducto || 0;

          if (cantidadVendida > 0 && claveProd) {
            FullSyncService.aplicarDesgloseVentaEnInventario(
              sucursal,
              claveProd,
              -cantidadVendida,
              `cancelación venta ${noVenta} prod ${claveProd} x${cantidadVendida}`,
            );
          }
        });

        // PASO 2: Poner cantidades y precios en 0
        ventas.forEach((venta: any) => {
          console.log(`[VentaCancelacion] Antes - ID: ${venta.id}, cantProducto: ${venta.cantProducto}, precio: ${venta.precio}, importe: ${venta.importe}`);
          venta.cantProducto = 0;
          venta.precio = 0;
          venta.importe = 0;
          console.log(`[VentaCancelacion] Después - ID: ${venta.id}, cantProducto: ${venta.cantProducto}, precio: ${venta.precio}, importe: ${venta.importe}`);
        });

        const cancelacionId = this.generateUUID();
        const fechaCancela = new Date();

        realm.create("VentaCancelacion", {
          id: cancelacionId,
          sucursal,
          noVenta,
          caja: caja ?? 1,
          idMovil,
          usuarioCancela: currentUser.id,
          fechaCancela,
          motivoCancelacion: motivoCancelacion ?? "Cancelación desde móvil",
          latitud: latitud ?? 0,
          longitud: longitud ?? 0,
          fechaAlta: new Date(),
          enviado: false,
        });

        console.log(`[VentaCancelacion] ✅ Venta cancelada localmente: ${noVenta}`);
      });
    } catch (error) {
      console.error("[VentaCancelacion] Error al cancelar venta:", error);
      throw error;
    }
  }

  /**
   * Cancela una venta LOCAL que aún no se envió al servidor (noVenta == 0 y arrastreEnviado != true).
   * Revierte el inventario y deja los renglones en cantidad 0 (igual que modificarRenglonLocal con 0).
   * No registra VentaCancelacion: el servidor no conoce la venta, el arrastre enviará cantidades en 0.
   */
  async cancelarVentaLocal(params: { sucursal: number; idMovil: number }): Promise<void> {
    await FullSyncService.initialize();
    const realm = this.getRealm();
    const { sucursal, idMovil } = params;

    if (FullSyncService.esVentaDePedido(0, sucursal, idMovil)) {
      throw new Error("Las ventas de pedido no se pueden cancelar");
    }

    realm.write(() => {
      const ventas = realm
        .objects("Venta")
        .filtered(`noVenta == 0 AND sucursal == ${sucursal} AND (idMovil == ${idMovil} OR id == ${idMovil})`);

      if (ventas.length === 0) {
        throw new Error("No se encontró la venta local");
      }
      if (ventas.some((v: any) => v.arrastreEnviado === true)) {
        throw new Error("Venta mandada al servidor, sincroniza para cancelar");
      }

      ventas.forEach((venta: any) => {
        const cantidadVendida = venta.cantProducto || 0;
        if (cantidadVendida > 0 && venta.claveProd) {
          FullSyncService.aplicarDesgloseVentaEnInventario(
            sucursal,
            venta.claveProd,
            -cantidadVendida,
            `cancelación venta local ${idMovil} prod ${venta.claveProd} x${cantidadVendida}`,
          );
        }
        venta.cantProducto = 0;
        venta.importe = 0;
      });
    });
  }

  getCancelacionesPendientes(): any[] {
    try {
      const realm = this.getRealm();
      const cancelaciones = realm.objects("VentaCancelacion").filtered("enviado == false");
      return Array.from(cancelaciones);
    } catch (error) {
      console.error("[VentaCancelacion] Error al obtener cancelaciones:", error);
      return [];
    }
  }
}

export default VentaCancelacionService;
