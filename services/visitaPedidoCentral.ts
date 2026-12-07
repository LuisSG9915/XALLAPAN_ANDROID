// Visitas sinteticas "fuera de agenda" (tipo 99) que PedidoNotificacionService
// crea para cada pedido de central. Su idOriginal es el folio del pedido.
// Si el pedido sale del movil (cambio de ruta, eliminado) la visita debe salir
// tambien; si no, Cumplimiento sigue mostrando un pedido que ya no existe.

export const TIPO_VISITA_PEDIDO_CENTRAL = 99;

/**
 * Elimina las visitas tipo 99 sin visitar de los folios que ya no tienen
 * ningun renglon en la tabla Pedido. Las visitadas se conservan como registro.
 * Debe llamarse dentro de realm.write().
 * @returns numero de visitas eliminadas
 */
export function retirarVisitasDePedidosRetirados(realm: any, folios: Iterable<number>): number {
  let eliminadas = 0;
  const revisados = new Set<number>();

  for (const valor of folios) {
    const folio = Number(valor);
    if (!Number.isFinite(folio) || folio <= 0 || revisados.has(folio)) continue;
    revisados.add(folio);

    if (realm.objects("Pedido").filtered("folio == $0", folio).length > 0) continue;

    const visitas = realm
      .objects("Visita")
      .filtered(
        "tipo == $0 AND idOriginal == $1 AND visitado == 0",
        TIPO_VISITA_PEDIDO_CENTRAL,
        folio,
      );
    if (visitas.length > 0) {
      eliminadas += visitas.length;
      realm.delete(visitas);
    }
  }

  return eliminadas;
}
