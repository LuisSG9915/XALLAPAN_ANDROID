/* =====================================================================
   CAMBIO DE RUTA (sp_agendaCambioRutaPermanente) -> SINCRONIZACION MOVIL
   PROPUESTA PARA REVISION. NO SE HA EJECUTADO.

   Idea: los incrementales ahora tambien devuelven los renglones que
   ESTUVIERON en la ruta y ya no lo estan. Se devuelven con su ruta
   ACTUAL (o ruta = 0 si se eliminaron). El movil retira de su base local
   todo renglon cuya ruta no sea la suya.

   No cambia el contrato del API: mismas columnas, mismos tipos.
   ===================================================================== */


/* ---------------------------------------------------------------------
   1. sp_MovilesPedidos (incremental de pedidos por ruta)

   Antes: tomaba folios con cualquier cambio en el log y filtraba
          dp.ruta = @ruta. Un pedido que paso de 38 a 39 ya no salia
          para la 38 y se quedaba en el movil.
   Ahora: toma los folios cuyo log tiene ruta = @ruta (el renglon
          'Dato anterior' del cambio trae ruta 38), y devuelve:
          a) vigentes de la ruta (igual que antes)
          b) los que ahora estan en otra ruta (con su ruta actual)
          c) los eliminados (ruta = 0)
   --------------------------------------------------------------------- */
ALTER PROCEDURE [dbo].[sp_MovilesPedidos]
    @ruta INT,
    @fechaInicial DATETIME = NULL
AS
BEGIN
    SET NOCOUNT ON;

    IF @fechaInicial IS NULL
        SET @fechaInicial = '1900-01-01';

    WITH FoliosCambiados AS (
        SELECT DISTINCT folio
        FROM detalle_pedidos_Log
        WHERE fechaLog > @fechaInicial
          AND ruta = @ruta
    )

    /* a) Vigentes de la ruta */
    SELECT
        dp.id,
        dp.folio,
        dp.listaPrecio,
        dp.cliente,
        COUNT(dp.id) OVER(PARTITION BY dp.folio) AS numeroProductos,
        CAST(ISNULL(dp.cantPedido, 0) AS DECIMAL(18,3)) AS cantPedido,
        dp.fecha,
        dp.fechaEntrega,
        dp.ruta,
        dp.idVendedor,
        dp.estatus,
        dp.fueraAgenda,
        dp.observaciones,
        dp.no_venta,
        dp.idProducto,
        c.nombre AS nombreCliente,
        c.domicilio AS domicilioCliente
    FROM detalle_pedidos dp
    INNER JOIN FoliosCambiados fc ON fc.folio = dp.folio
    INNER JOIN cat_clientes_suc c ON c.id = dp.cliente
    WHERE ((dp.folio > 0
            AND CAST(dp.fechaEntrega AS DATE) = CAST(GETDATE() AS DATE))
           OR dp.estatus IN (7,8,3))
      AND dp.ruta = @ruta

    UNION ALL

    /* b) Estaban en la ruta y se cambiaron a otra */
    SELECT
        dp.id,
        dp.folio,
        dp.listaPrecio,
        dp.cliente,
        0 AS numeroProductos,
        CAST(ISNULL(dp.cantPedido, 0) AS DECIMAL(18,3)) AS cantPedido,
        dp.fecha,
        dp.fechaEntrega,
        dp.ruta,
        dp.idVendedor,
        dp.estatus,
        dp.fueraAgenda,
        dp.observaciones,
        dp.no_venta,
        dp.idProducto,
        c.nombre AS nombreCliente,
        c.domicilio AS domicilioCliente
    FROM detalle_pedidos dp
    INNER JOIN FoliosCambiados fc ON fc.folio = dp.folio
    INNER JOIN cat_clientes_suc c ON c.id = dp.cliente
    WHERE dp.ruta <> @ruta

    UNION ALL

    /* c) Estaban en la ruta y se eliminaron */
    SELECT
        l.id,
        l.folio,
        l.listaPrecio,
        l.cliente,
        0 AS numeroProductos,
        CAST(ISNULL(l.cantPedido, 0) AS DECIMAL(18,3)) AS cantPedido,
        l.fecha,
        l.fechaEntrega,
        0 AS ruta,
        l.idVendedor,
        l.estatus,
        l.fueraAgenda,
        l.observaciones,
        l.no_venta,
        l.idProducto,
        c.nombre AS nombreCliente,
        c.domicilio AS domicilioCliente
    FROM detalle_pedidos_Log l
    INNER JOIN cat_clientes_suc c ON c.id = l.cliente
    WHERE l.fechaLog > @fechaInicial
      AND l.ruta = @ruta
      AND l.tipoCambio = 'Dato eliminado'
      AND NOT EXISTS (SELECT 1 FROM detalle_pedidos d WHERE d.id = l.id);
END
GO


/* ---------------------------------------------------------------------
   2. sp_MovilesVisitasFullIncrementalSucursalPiboteIncremental

   Antes: el log de agenda se unia por idCliente + ruta + fecha y el
          resultado se filtraba age.ruta = @sucursal. Una visita que paso
          de 38 a 39 ya no salia para la 38. Las alternas no se revisaban.
   Ahora: se toman los id de agenda que:
          1) tienen log de agenda con ruta = @sucursal (incluye el
             'Dato anterior' del cambio de ruta y los eliminados)
          2) tienen log de alterna en la misma fecha/cliente y la alterna
             o la agenda base es de @sucursal
          3) tienen visita registrada (igual que antes)
          Se devuelve la ruta EFECTIVA actual (vista). Si se eliminaron,
          ruta = 0. El movil retira todo lo que no sea de su ruta.
   --------------------------------------------------------------------- */
ALTER PROCEDURE [dbo].[sp_MovilesVisitasFullIncrementalSucursalPiboteIncremental]
    @sucursal INT,
    @fechaInicial DATETIME = NULL
AS
BEGIN
    SET NOCOUNT ON;

    IF @fechaInicial IS NULL
        SET @fechaInicial = '1900-01-01';

    DECLARE @hoy DATE = CAST(GETDATE() AS DATE);
    DECLARE @hasta4dias DATE = DATEADD(DAY, 4, @hoy);

    WITH AgendaCambiada AS (
        /* 1) Cambios en agenda que tocaron la ruta
              (incluye cambios de ruta y eliminados) */
        SELECT agel.id, agel.idCliente
        FROM cat_clientes_agenda_log agel
        WHERE agel.fechaLog > @fechaInicial
          AND agel.ruta = @sucursal
          AND agel.fecha >= @hoy
          AND agel.fecha < @hasta4dias

        UNION

        /* 2) Cambios en alternas que tocaron la ruta */
        SELECT a.id, a.idCliente
        FROM cat_clientes_agendaAlterna_log altl
        INNER JOIN cat_clientes_agenda a
            ON a.idCliente = altl.idCliente
           AND a.fecha = altl.fecha
        WHERE altl.fechaLog > @fechaInicial
          AND altl.fecha >= @hoy
          AND altl.fecha < @hasta4dias
          AND (altl.ruta = @sucursal OR a.ruta = @sucursal)

        UNION

        /* 3) Visitas registradas (igual que antes) */
        SELECT age.id, age.idCliente
        FROM c_cat_clientesAgendaAll age
        INNER JOIN detalle_visitas_log vl
            ON vl.idCliente = age.idCliente
        WHERE vl.fechaLog > @fechaInicial
          AND age.ruta = @sucursal
          AND vl.idRuta = @sucursal
          AND age.fecha >= @hoy
          AND age.fecha < @hasta4dias
          AND vl.tipo > 0
    )

    /* Ruta efectiva actual (misma regla que c_cat_clientesAgendaAll:
       la alterna manda sobre la agenda base). Puede ser otra ruta.
       Si la agenda ya no existe: ruta = 0, para que el movil la retire. */
    SELECT
        ac.id,
        ac.idCliente,
        ISNULL(alt.ruta, ISNULL(age.ruta, 0)) AS ruta,
        age.fecha,
        ISNULL(age.orden, 0) AS orden,
        1 AS tipo,
        CASE WHEN age.id IS NOT NULL AND EXISTS (
            SELECT 1
            FROM detalle_visitas v
            WHERE v.idCliente = age.idCliente
              AND v.tipo > 0
              AND v.fechaInicio >= age.fecha
              AND v.fechaInicio < DATEADD(DAY, 1, age.fecha)
        ) THEN 1 ELSE 0 END AS visitado
    FROM AgendaCambiada ac
    LEFT JOIN cat_clientes_agenda age
        ON age.id = ac.id
    LEFT JOIN cat_clientes_agendaAlterna alt
        ON alt.idCliente = age.idCliente
       AND alt.fecha = age.fecha;
END
GO


/* ---------------------------------------------------------------------
   3. sp_MovilClientes (incremental de clientes)

   Antes: solo devolvia altas/cambios. Un cliente que salia de la ruta
          (cambio de ruta en catalogo, pedidos movidos, suspendido) se
          quedaba en el movil para siempre.
   Ahora: igual que antes + columna baja.
          baja = 1 -> cliente que estuvo en la ruta (log de catalogo o de
          pedidos con ruta = @sucursal) y ya no pertenece a ella:
          suspendido, o sin catalogo, sin agenda en ventana y sin pedidos
          pendientes en la ruta. Misma regla que sp_MovilClientesFull.

   Requiere: MovilClientesDto.Baja en el API (ya agregado, tolera que la
   columna no exista). Unico cambio respecto al actual: paso 5 y la
   columna baja del resultado final.
   --------------------------------------------------------------------- */
ALTER PROCEDURE [dbo].[sp_MovilClientes]
    @sucursal INT,
    @fechaInicial DATETIME = NULL
AS
BEGIN
    SET NOCOUNT ON;

DECLARE @hoy DATE = CONVERT(DATE, GETDATE());
DECLARE @finVentana DATE = DATEADD(DAY, 4, @hoy);
SET @fechaInicial = ISNULL(@fechaInicial, CONVERT(DATETIME, '19000101', 112));

DECLARE @finVentanaAnterior DATE = DATEADD(DAY, 4, CONVERT(DATE, @fechaInicial));
DECLARE @inicioVentanaNueva DATE = CASE WHEN @finVentanaAnterior > @hoy THEN @finVentanaAnterior ELSE @hoy END;

DROP TABLE IF EXISTS #CambiosCatalogo, #AgendaVentana, #CambiosPedidos, #Clientes, #Bajas;

-- 1. Materializar una sola vez los cambios de catalogo
SELECT DISTINCT l.id
INTO #CambiosCatalogo
FROM dbo.Cat_clientes_suc_Log AS l
WHERE l.fechaLog > @fechaInicial
  AND l.id IS NOT NULL
OPTION (RECOMPILE);

CREATE CLUSTERED INDEX IX_CambiosCatalogo ON #CambiosCatalogo (id);

-- Tabla colectora de clientes candidatos (ajusta a BIGINT si tus IDs son BIGINT)
CREATE TABLE #Clientes (
    id INT NOT NULL
);

-- 2. Rama 1: Clientes de la ruta con cambio en catalogo
INSERT INTO #Clientes (id)
SELECT c.id
FROM dbo.cat_clientes_suc AS c
INNER JOIN #CambiosCatalogo AS l ON l.id = c.id
WHERE c.ruta = @sucursal
  AND c.suspendido = 0
OPTION (RECOMPILE);

-- 3. Rama 2: Agenda (se lee c_cat_clientesAgendaAll UNA sola vez para la ventana de 4 dias)
SELECT a.id, a.idCliente, a.fecha
INTO #AgendaVentana
FROM dbo.c_cat_clientesAgendaAll AS a
WHERE a.ruta = @sucursal
  AND a.fecha >= @hoy
  AND a.fecha < @finVentana
OPTION (RECOMPILE);

-- 3a. Visitas que acaban de entrar a la ventana
INSERT INTO #Clientes (id)
SELECT a.idCliente
FROM #AgendaVentana AS a
WHERE a.fecha >= @finVentanaAnterior;

-- 3b. Visitas en ventana cuyo cliente cambio en catalogo (y no entro por Rama 1)
INSERT INTO #Clientes (id)
SELECT a.idCliente
FROM #AgendaVentana AS a
INNER JOIN #CambiosCatalogo AS l ON l.id = a.idCliente
WHERE NOT EXISTS (SELECT 1 FROM #Clientes AS ex WHERE ex.id = a.idCliente);

-- 3c. Visitas en ventana con cambios en el log de agenda
INSERT INTO #Clientes (id)
SELECT a.idCliente
FROM #AgendaVentana AS a
WHERE NOT EXISTS (SELECT 1 FROM #Clientes AS ex WHERE ex.id = a.idCliente)
  AND EXISTS (
      SELECT 1
      FROM dbo.cat_clientes_agenda_Log AS l
      WHERE l.id = a.id
        AND l.fechaLog > @fechaInicial
  )
OPTION (RECOMPILE);

-- 4. Rama 3: Pedidos (dividida por condicion para eliminar OR + EXISTS)

-- 4a. Pedidos que acaban de entrar a la ventana nueva
INSERT INTO #Clientes (id)
SELECT p.cliente
FROM dbo.detalle_pedidos AS p
WHERE p.ruta = @sucursal
  AND p.folio > 0
  AND p.fechaEntrega >= @inicioVentanaNueva
  AND p.fechaEntrega < @finVentana
OPTION (RECOMPILE);

-- Solo se ejecuta si la ultima sincronizacion fue hace mas de 4 dias
IF @finVentanaAnterior < @hoy
BEGIN
    INSERT INTO #Clientes (id)
    SELECT p.cliente
    FROM dbo.detalle_pedidos AS p
    WHERE p.ruta = @sucursal
      AND p.folio > 0
      AND p.fechaEntrega >= @finVentanaAnterior
      AND p.fechaEntrega < @hoy
      AND p.estatus IN (3, 4, 5, 7, 8, 10)
    OPTION (RECOMPILE);
END;

-- 4b. Pedidos con cambio en log: invertimos el orden partiendo del delta del log
SELECT DISTINCT l.id
INTO #CambiosPedidos
FROM dbo.detalle_pedidos_Log AS l
WHERE l.fechaLog > @fechaInicial
  AND l.id IS NOT NULL
OPTION (RECOMPILE);

CREATE CLUSTERED INDEX IX_CambiosPedidos ON #CambiosPedidos (id);

INSERT INTO #Clientes (id)
SELECT p.cliente
FROM #CambiosPedidos AS l
INNER JOIN dbo.detalle_pedidos AS p ON p.id = l.id
WHERE p.ruta = @sucursal
  AND p.folio > 0
  AND p.fechaEntrega < @finVentana
  AND (p.fechaEntrega >= @hoy OR p.estatus IN (3, 4, 5, 7, 8, 10))
OPTION (RECOMPILE);

-- 4c. Pedidos cuyo cliente cambio en catalogo (solo si aun no estaba en #Clientes)
INSERT INTO #Clientes (id)
SELECT p.cliente
FROM #CambiosCatalogo AS l
INNER JOIN dbo.detalle_pedidos AS p ON p.cliente = l.id
WHERE NOT EXISTS (SELECT 1 FROM #Clientes AS ex WHERE ex.id = l.id)
  AND p.ruta = @sucursal
  AND p.folio > 0
  AND p.fechaEntrega < @finVentana
  AND (p.fechaEntrega >= @hoy OR p.estatus IN (3, 4, 5, 7, 8, 10))
OPTION (RECOMPILE);

-- 5. NUEVO. Bajas: estuvieron en la ruta y ya no pertenecen a ella
WITH Candidatos AS (
    SELECT l.id
    FROM dbo.Cat_clientes_suc_Log AS l
    WHERE l.fechaLog > @fechaInicial
      AND l.ruta = @sucursal

    UNION

    SELECT l.cliente
    FROM dbo.detalle_pedidos_Log AS l
    WHERE l.fechaLog > @fechaInicial
      AND l.ruta = @sucursal
)
SELECT c.id
INTO #Bajas
FROM Candidatos AS x
INNER JOIN dbo.cat_clientes_suc AS c ON c.id = x.id
OUTER APPLY (
    SELECT TOP (1) 1 AS si
    FROM dbo.c_cat_clientesAgendaAll AS a
    WHERE a.idCliente = c.id
      AND a.ruta = @sucursal
      AND a.fecha >= @hoy
      AND a.fecha < @finVentana
) AS ag
OUTER APPLY (
    SELECT TOP (1) 1 AS si
    FROM dbo.detalle_pedidos AS p
    WHERE p.cliente = c.id
      AND p.ruta = @sucursal
      AND p.folio > 0
      AND p.fechaEntrega < @finVentana
      AND (p.fechaEntrega >= @hoy OR p.estatus IN (1, 3, 4, 5, 7, 8, 10))
) AS pe
WHERE c.suspendido = 1
   OR (c.ruta <> @sucursal AND ag.si IS NULL AND pe.si IS NULL)
OPTION (RECOMPILE);

-- 6. Resultado final (altas/cambios con baja = 0, bajas con baja = 1)
SELECT
    c.id, c.nombre,
    CAST(c.longitud AS FLOAT) AS longitud,
    CAST(c.latitud AS FLOAT) AS latitud,
    c.idGrupo, c.credito,
    CAST(0 AS BIT) AS facturacionMovil,
    c.fecha_act, c.listaPrecio, c.domicilio, c.idEmpresa, c.referencia,
    CAST(0 AS BIT) AS baja
FROM dbo.cat_clientes_suc AS c
WHERE c.suspendido = 0
  AND EXISTS (SELECT 1 FROM #Clientes AS r WHERE r.id = c.id)
  AND NOT EXISTS (SELECT 1 FROM #Bajas AS b WHERE b.id = c.id)

UNION ALL

SELECT
    c.id, c.nombre,
    CAST(c.longitud AS FLOAT) AS longitud,
    CAST(c.latitud AS FLOAT) AS latitud,
    c.idGrupo, c.credito,
    CAST(0 AS BIT) AS facturacionMovil,
    c.fecha_act, c.listaPrecio, c.domicilio, c.idEmpresa, c.referencia,
    CAST(1 AS BIT) AS baja
FROM dbo.cat_clientes_suc AS c
INNER JOIN #Bajas AS b ON b.id = c.id;

DROP TABLE IF EXISTS #CambiosCatalogo, #AgendaVentana, #CambiosPedidos, #Clientes, #Bajas;

END
GO


/* ---------------------------------------------------------------------
   4. sp_MovilesPedidosFull, sp_MovilesVisitasFullIncrementalSucursalPibote
      y sp_MovilClientesFull
   Sin cambios. El movil ahora toma su respuesta como la lista completa
   y retira lo que ya no venga (ver PedidosSyncTask,
   VisitasIncrementalSucursalPiboteSyncTask y ClientesSyncTask).
   --------------------------------------------------------------------- */
