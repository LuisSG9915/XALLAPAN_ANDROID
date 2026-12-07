/* =====================================================================
   MONITOREO: CAMBIO DE RUTA TEMPORAL -> SINCRONIZACION MOVIL
   Solo lectura. Cambia @idOperacion y ejecuta todo el script.

   Tablas que escribe sp_agendaCambioRutaTemporal:
     - cat_clientes_agendaAlterna        (INSERT; la alterna manda sobre la base)
     - detalle_pedidos                   (UPDATE ruta)
     - agendaFusionTemporalMovimientos   (bitacora de la operacion)
   Tablas que se llenan por trigger y que leen las parciales:
     - cat_clientes_agendaAlterna_Log    ('Alta' / 'Dato eliminado')
     - detalle_pedidos_Log               ('Dato anterior' trae la ruta origen)
   Vista que leen las completas y las parciales:
     - c_cat_clientesAgendaAll           (ruta efectiva = alterna o base)

   Sincronizaciones del movil:
     Parcial  Pedidos  -> sp_MovilesPedidos (@ruta, @fechaInicial)
     Parcial  Visitas  -> sp_MovilesVisitasFullIncrementalSucursalPiboteIncremental
     Parcial  Clientes -> sp_MovilClientes (columna baja)
     Completa Pedidos  -> sp_MovilesPedidosFull (@ruta)
     Completa Visitas  -> sp_MovilesVisitasFullIncrementalSucursalPibote (@sucursal)
     Completa Clientes -> sp_MovilClientesFull (@sucursal)
   ===================================================================== */

SET NOCOUNT ON;

DECLARE @idOperacion UNIQUEIDENTIFIER = '00000000-0000-0000-0000-000000000000'; -- <-- CAMBIAR

DECLARE @rutaOrigen INT, @rutaDestino INT, @fechaMov DATETIME, @desde DATETIME;

SELECT TOP (1)
    @rutaOrigen  = rutaAnterior,
    @rutaDestino = rutaNueva,
    @fechaMov    = fechaMovimiento
FROM dbo.agendaFusionTemporalMovimientos
WHERE idOperacion = @idOperacion
ORDER BY fechaMovimiento;

/* Cursor simulado del movil: ultima sincronizacion antes del cambio */
SET @desde = DATEADD(MINUTE, -1, @fechaMov);

SELECT @idOperacion AS idOperacion, @rutaOrigen AS rutaOrigen,
       @rutaDestino AS rutaDestino, @fechaMov AS fechaMovimiento;

/* ---------------------------------------------------------------------
   1. Resumen de la operacion
   --------------------------------------------------------------------- */
SELECT tipoRegistro,
       COUNT(*)                   AS movimientos,
       COUNT(DISTINCT idCliente)  AS clientes,
       MIN(fecha)                 AS fechaMin,
       MAX(fecha)                 AS fechaMax,
       SUM(CASE WHEN fechaReversion IS NOT NULL THEN 1 ELSE 0 END) AS revertidos
FROM dbo.agendaFusionTemporalMovimientos
WHERE idOperacion = @idOperacion
GROUP BY tipoRegistro;

/* ---------------------------------------------------------------------
   2. AGENDA: alterna existe, tiene log y la ruta efectiva es la destino
      estado debe ser OK (o REVERTIDO si ya se revirtio)
   --------------------------------------------------------------------- */
SELECT m.idCliente, m.fecha, m.idRegistro AS idAlterna,
       alt.ruta  AS rutaAlterna,
       vis.ruta  AS rutaEfectiva,
       lg.fechaLog AS fechaLogAlta,
       CASE
           WHEN m.fechaReversion IS NOT NULL THEN 'REVERTIDO'
           WHEN alt.id IS NULL               THEN 'ERROR: alterna no existe'
           WHEN lg.idLog IS NULL             THEN 'ERROR: sin log (parcial no la ve)'
           WHEN vis.ruta <> m.rutaNueva      THEN 'ERROR: ruta efectiva distinta'
           ELSE 'OK'
       END AS estado
FROM dbo.agendaFusionTemporalMovimientos m
LEFT JOIN dbo.cat_clientes_agendaAlterna alt ON alt.id = m.idRegistro
OUTER APPLY (SELECT TOP (1) l.idLog, l.fechaLog
             FROM dbo.cat_clientes_agendaAlterna_Log l
             WHERE l.id = m.idRegistro AND l.tipoCambio = 'Alta'
             ORDER BY l.fechaLog DESC) lg
OUTER APPLY (SELECT TOP (1) v.ruta
             FROM dbo.c_cat_clientesAgendaAll v
             WHERE v.idCliente = m.idCliente
               AND CAST(v.fecha AS DATE) = m.fecha) vis
WHERE m.idOperacion = @idOperacion
  AND m.tipoRegistro = 'AGENDA'
ORDER BY estado DESC, m.fecha, m.idCliente;

/* ---------------------------------------------------------------------
   3. PEDIDOS: ruta actual = destino y log 'Dato anterior' con ruta origen
   --------------------------------------------------------------------- */
SELECT m.idCliente, m.fecha, m.idRegistro AS idPedido,
       p.folio, p.ruta AS rutaActual, p.estatus,
       lg.fechaLog AS fechaLogCambio,
       CASE
           WHEN m.fechaReversion IS NOT NULL THEN 'REVERTIDO'
           WHEN p.id IS NULL                 THEN 'AVISO: pedido eliminado'
           WHEN p.ruta <> m.rutaNueva        THEN 'ERROR: ruta distinta a destino'
           WHEN lg.fechaLog IS NULL          THEN 'ERROR: sin log (parcial origen no lo retira)'
           ELSE 'OK'
       END AS estado
FROM dbo.agendaFusionTemporalMovimientos m
LEFT JOIN dbo.detalle_pedidos p ON p.id = m.idRegistro
OUTER APPLY (SELECT TOP (1) l.fechaLog
             FROM dbo.detalle_pedidos_Log l
             WHERE l.id = m.idRegistro
               AND l.tipoCambio = 'Dato anterior'
               AND l.ruta = m.rutaAnterior
               AND l.fechaLog >= DATEADD(SECOND, -5, m.fechaMovimiento)
             ORDER BY l.fechaLog) lg
WHERE m.idOperacion = @idOperacion
  AND m.tipoRegistro = 'PEDIDO'
ORDER BY estado DESC, m.fecha, m.idCliente;

/* ---------------------------------------------------------------------
   4. Incoherencias visita/pedido del mismo cliente y fecha
      (pedido en una ruta y visita efectiva en otra)
   --------------------------------------------------------------------- */
SELECT p.cliente AS idCliente, p.fechaEntrega, p.folio,
       p.ruta AS rutaPedido, v.ruta AS rutaVisita
FROM dbo.detalle_pedidos p
INNER JOIN dbo.c_cat_clientesAgendaAll v
    ON v.idCliente = p.cliente
   AND CAST(v.fecha AS DATE) = p.fechaEntrega
WHERE p.cliente IN (SELECT idCliente FROM dbo.agendaFusionTemporalMovimientos
                    WHERE idOperacion = @idOperacion)
  AND p.fechaEntrega >= CAST(GETDATE() AS DATE)
  AND p.estatus IN (1,3,4,5,6,7,8)
  AND p.ruta <> v.ruta;

/* ---------------------------------------------------------------------
   5. PARCIALES: lo que recibiria cada movil con cursor = antes del cambio
      Origen  -> debe traer los registros con ruta = destino (para retirarlos)
      Destino -> debe traer los registros con ruta = destino (para agregarlos)
      Nota: las visitas parciales solo cubren hoy + 3 dias.
   --------------------------------------------------------------------- */
CREATE TABLE #parcialPedidos (
    id INT, folio INT, listaPrecio INT, cliente INT, numeroProductos INT,
    cantPedido DECIMAL(18,3), fecha DATETIME, fechaEntrega DATE, ruta INT,
    idVendedor INT, estatus INT, fueraAgenda BIT, observaciones NVARCHAR(MAX),
    no_venta INT, idProducto INT, nombreCliente NVARCHAR(500), domicilioCliente NVARCHAR(1000),
    rutaConsulta INT NULL);

CREATE TABLE #parcialVisitas (
    id INT, idCliente INT, ruta INT, fecha DATETIME, orden INT, tipo INT, visitado INT,
    sucursalConsulta INT NULL);

INSERT INTO #parcialPedidos (id, folio, listaPrecio, cliente, numeroProductos, cantPedido, fecha,
    fechaEntrega, ruta, idVendedor, estatus, fueraAgenda, observaciones, no_venta, idProducto,
    nombreCliente, domicilioCliente)
EXEC dbo.sp_MovilesPedidos @ruta = @rutaOrigen, @fechaInicial = @desde;
UPDATE #parcialPedidos SET rutaConsulta = @rutaOrigen WHERE rutaConsulta IS NULL;

INSERT INTO #parcialPedidos (id, folio, listaPrecio, cliente, numeroProductos, cantPedido, fecha,
    fechaEntrega, ruta, idVendedor, estatus, fueraAgenda, observaciones, no_venta, idProducto,
    nombreCliente, domicilioCliente)
EXEC dbo.sp_MovilesPedidos @ruta = @rutaDestino, @fechaInicial = @desde;
UPDATE #parcialPedidos SET rutaConsulta = @rutaDestino WHERE rutaConsulta IS NULL;

INSERT INTO #parcialVisitas (id, idCliente, ruta, fecha, orden, tipo, visitado)
EXEC dbo.sp_MovilesVisitasFullIncrementalSucursalPiboteIncremental @sucursal = @rutaOrigen, @fechaInicial = @desde;
UPDATE #parcialVisitas SET sucursalConsulta = @rutaOrigen WHERE sucursalConsulta IS NULL;

INSERT INTO #parcialVisitas (id, idCliente, ruta, fecha, orden, tipo, visitado)
EXEC dbo.sp_MovilesVisitasFullIncrementalSucursalPiboteIncremental @sucursal = @rutaDestino, @fechaInicial = @desde;
UPDATE #parcialVisitas SET sucursalConsulta = @rutaDestino WHERE sucursalConsulta IS NULL;

/* 5a. Pedidos movidos que NO aparecen en la parcial (deben salir 0 filas) */
SELECT r.rutaConsulta, m.idRegistro AS idPedido, m.idCliente, m.fecha,
       'FALTA en parcial de pedidos' AS problema
FROM dbo.agendaFusionTemporalMovimientos m
CROSS JOIN (VALUES (@rutaOrigen), (@rutaDestino)) r(rutaConsulta)
WHERE m.idOperacion = @idOperacion
  AND m.tipoRegistro = 'PEDIDO'
  AND m.fechaReversion IS NULL
  AND NOT EXISTS (SELECT 1 FROM #parcialPedidos x
                  WHERE x.id = m.idRegistro AND x.rutaConsulta = r.rutaConsulta);

/* 5b. Visitas movidas (ventana hoy..+3) que NO aparecen en la parcial (deben salir 0 filas) */
SELECT r.sucursalConsulta, m.idCliente, m.fecha,
       'FALTA en parcial de visitas' AS problema
FROM dbo.agendaFusionTemporalMovimientos m
CROSS JOIN (VALUES (@rutaOrigen), (@rutaDestino)) r(sucursalConsulta)
WHERE m.idOperacion = @idOperacion
  AND m.tipoRegistro = 'AGENDA'
  AND m.fechaReversion IS NULL
  AND m.fecha >= CAST(GETDATE() AS DATE)
  AND m.fecha <  DATEADD(DAY, 4, CAST(GETDATE() AS DATE))
  AND NOT EXISTS (SELECT 1 FROM #parcialVisitas x
                  WHERE x.idCliente = m.idCliente
                    AND CAST(x.fecha AS DATE) = m.fecha
                    AND x.sucursalConsulta = r.sucursalConsulta
                    AND x.ruta = m.rutaNueva);

/* 5c. Resumen de lo que trae cada parcial para los clientes de la operacion */
SELECT 'PEDIDOS' AS parcial, rutaConsulta AS movil, ruta AS rutaDevuelta, COUNT(*) AS renglones
FROM #parcialPedidos
WHERE cliente IN (SELECT idCliente FROM dbo.agendaFusionTemporalMovimientos WHERE idOperacion = @idOperacion)
GROUP BY rutaConsulta, ruta
UNION ALL
SELECT 'VISITAS', sucursalConsulta, ruta, COUNT(*)
FROM #parcialVisitas
WHERE idCliente IN (SELECT idCliente FROM dbo.agendaFusionTemporalMovimientos WHERE idOperacion = @idOperacion)
GROUP BY sucursalConsulta, ruta
ORDER BY 1, 2, 3;

/* 5d. Parcial de clientes: en destino deben venir con baja = 0.
       En origen con baja = 1 solo si ya no les queda agenda ni pedidos ahi.
       Revisar a mano los clientes de la operacion en estos dos resultados. */
EXEC dbo.sp_MovilClientes @sucursal = @rutaDestino, @fechaInicial = @desde;
EXEC dbo.sp_MovilClientes @sucursal = @rutaOrigen,  @fechaInicial = @desde;

/* ---------------------------------------------------------------------
   6. COMPLETAS: revisar a mano que los clientes de la operacion
      aparezcan en destino y ya no en origen (para el rango movido).
   --------------------------------------------------------------------- */
SELECT DISTINCT idCliente FROM dbo.agendaFusionTemporalMovimientos
WHERE idOperacion = @idOperacion ORDER BY idCliente;

EXEC dbo.sp_MovilesPedidosFull @ruta = @rutaDestino;
EXEC dbo.sp_MovilesPedidosFull @ruta = @rutaOrigen;
EXEC dbo.sp_MovilesVisitasFullIncrementalSucursalPibote @sucursal = @rutaDestino;
EXEC dbo.sp_MovilesVisitasFullIncrementalSucursalPibote @sucursal = @rutaOrigen;
EXEC dbo.sp_MovilClientesFull @sucursal = @rutaDestino;
EXEC dbo.sp_MovilClientesFull @sucursal = @rutaOrigen;

DROP TABLE IF EXISTS #parcialPedidos, #parcialVisitas;
