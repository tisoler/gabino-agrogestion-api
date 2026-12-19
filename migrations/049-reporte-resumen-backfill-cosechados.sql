-- Gabino Agrogestión - Migración 049
-- Backfill: incluye en el resumen de campaña a las producciones que ya están
-- en estado cosechado (sup. cosechada > 0), igual que hace el backend al
-- pasar una producción a cosechado:
--  1) Crea el resumen activo del productor + campaña si no existe.
--  2) Completa el slot fina/gruesa vacío de filas existentes (no pisa el
--     ocupado por otra producción).
--  3) Inserta las filas de lotes que todavía no están en el resumen.
-- Idempotente: se puede correr más de una vez. Si en un lote hay dos
-- producciones cosechadas del mismo tipo, entra la de menor id y la otra
-- queda para resolver en edición (marca ⚠ en el editor de Resumen).

-- 1) Resúmenes faltantes
INSERT INTO "reporte" ("id_empresa", "campania", "tipo", "activo")
SELECT DISTINCT l."id_empresa", c."campania", 'resumen_campania', true
FROM "campania" c
JOIN "lote" l ON l."id" = c."id_lote"
JOIN "cultivo" cu ON cu."id" = c."id_cultivo"
WHERE c."activo" = true
  AND c."sup_cosechada" IS NOT NULL AND c."sup_cosechada" > 0
  AND LOWER(COALESCE(cu."tipo_cosecha", '')) IN ('fina', 'gruesa')
  AND NOT EXISTS (
      SELECT 1 FROM "reporte" r
      WHERE r."id_empresa" = l."id_empresa"
        AND r."campania" = c."campania"
        AND r."tipo" = 'resumen_campania'
        AND r."activo" = true
  );

-- 2) Completar slots vacíos (fina)
UPDATE "reporte_fila" f
SET "id_produccion_fina" = sub.id_produccion
FROM "reporte" r,
(
    SELECT c."id_lote", c."campania", l."id_empresa", MIN(c."id") AS id_produccion
    FROM "campania" c
    JOIN "lote" l ON l."id" = c."id_lote"
    JOIN "cultivo" cu ON cu."id" = c."id_cultivo"
    WHERE c."activo" = true
      AND c."sup_cosechada" IS NOT NULL AND c."sup_cosechada" > 0
      AND LOWER(COALESCE(cu."tipo_cosecha", '')) = 'fina'
    GROUP BY c."id_lote", c."campania", l."id_empresa"
) sub
WHERE f."id_reporte" = r."id"
  AND sub."id_lote" = f."id_lote"
  AND sub."campania" = r."campania"
  AND sub."id_empresa" = r."id_empresa"
  AND r."tipo" = 'resumen_campania' AND r."activo" = true
  AND f."id_produccion_fina" IS NULL;

-- 2b) Completar slots vacíos (gruesa)
UPDATE "reporte_fila" f
SET "id_produccion_gruesa" = sub.id_produccion
FROM "reporte" r,
(
    SELECT c."id_lote", c."campania", l."id_empresa", MIN(c."id") AS id_produccion
    FROM "campania" c
    JOIN "lote" l ON l."id" = c."id_lote"
    JOIN "cultivo" cu ON cu."id" = c."id_cultivo"
    WHERE c."activo" = true
      AND c."sup_cosechada" IS NOT NULL AND c."sup_cosechada" > 0
      AND LOWER(COALESCE(cu."tipo_cosecha", '')) = 'gruesa'
    GROUP BY c."id_lote", c."campania", l."id_empresa"
) sub
WHERE f."id_reporte" = r."id"
  AND sub."id_lote" = f."id_lote"
  AND sub."campania" = r."campania"
  AND sub."id_empresa" = r."id_empresa"
  AND r."tipo" = 'resumen_campania' AND r."activo" = true
  AND f."id_produccion_gruesa" IS NULL;

-- 3) Filas faltantes (un lote por fila, con la menor producción cosechada
--    de cada tipo; si hay duplicadas del mismo tipo queda la de menor id).
INSERT INTO "reporte_fila" (
    "id_reporte", "id_lote", "id_produccion_fina", "id_produccion_gruesa"
)
SELECT
    r."id",
    agg."id_lote",
    agg.fina,
    agg.gruesa
FROM "reporte" r
JOIN (
    SELECT
        c."campania",
        l."id_empresa",
        c."id_lote",
        MIN(c."id") FILTER (WHERE LOWER(COALESCE(cu."tipo_cosecha", '')) = 'fina') AS fina,
        MIN(c."id") FILTER (WHERE LOWER(COALESCE(cu."tipo_cosecha", '')) = 'gruesa') AS gruesa
    FROM "campania" c
    JOIN "lote" l ON l."id" = c."id_lote"
    JOIN "cultivo" cu ON cu."id" = c."id_cultivo"
    WHERE c."activo" = true
      AND c."sup_cosechada" IS NOT NULL AND c."sup_cosechada" > 0
      AND LOWER(COALESCE(cu."tipo_cosecha", '')) IN ('fina', 'gruesa')
    GROUP BY c."campania", l."id_empresa", c."id_lote"
) agg ON agg."campania" = r."campania" AND agg."id_empresa" = r."id_empresa"
WHERE r."tipo" = 'resumen_campania' AND r."activo" = true
  AND NOT EXISTS (
      SELECT 1 FROM "reporte_fila" f
      WHERE f."id_reporte" = r."id" AND f."id_lote" = agg."id_lote"
  );
