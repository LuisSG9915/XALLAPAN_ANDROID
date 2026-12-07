/* =====================================================================
   sp_MovilClientes: CLIENTES QUE LLEGAN O SALEN POR AGENDA ALTERNA
   PROPUESTA PARA REVISION. NO SE HA EJECUTADO.

   Problema (visto con la operacion 26 -> 17 del 26/11/2026):
     sp_agendaCambioRutaTemporal solo inserta en cat_clientes_agendaAlterna.
     El incremental de clientes no revisaba cat_clientes_agendaAlterna_Log,
     asi que el movil destino recibia las visitas (parcial de visitas OK)
     pero no los datos del cliente. Al revertir, el destino tampoco
     recibia la baja del cliente.

   Cambios respecto a la version actual (todo lo demas igual):
     3d. NUEVO. Visitas en ventana cuyo cliente/fecha tiene cambio en el
         log de alterna -> el cliente se envia como alta/cambio.
     5.  Candidatos a baja: tambien los del log de alterna con
         ruta = @sucursal (cubre la reversion del cambio temporal).
         La regla de baja no cambia: sin catalogo en la ruta, sin agenda
         efectiva en ventana y sin pedidos pendientes en la ruta.

   Sin cambio de contrato: mismas columnas y tipos.
   ===================================================================== */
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

-- 3d. NUEVO. Visitas en ventana con cambios en el log de agenda alterna
--     (cambio de ruta temporal y su reversion)
INSERT INTO #Clientes (id)
SELECT a.idCliente
FROM #AgendaVentana AS a
WHERE NOT EXISTS (SELECT 1 FROM #Clientes AS ex WHERE ex.id = a.idCliente)
  AND EXISTS (
      SELECT 1
      FROM dbo.cat_clientes_agendaAlterna_Log AS l
      WHERE l.idCliente = a.idCliente
        AND l.fecha >= CAST(a.fecha AS DATE)
        AND l.fecha < DATEADD(DAY, 1, CAST(a.fecha AS DATE))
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

    UNION

    -- NUEVO: estuvieron en la ruta por agenda alterna
    SELECT l.idCliente
    FROM dbo.cat_clientes_agendaAlterna_Log AS l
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
