-- Gabino Agrogestión - Migración 050
-- Un solo reporte de detalle activo por productor + campaña + tipo de cosecha
-- (igual que el resumen de la migración 048). Dedupe previo: conserva el más
-- reciente (mayor id) por (empresa, campaña, tipo_cosecha) y desactiva el resto.

UPDATE "reporte" r
SET "activo" = false
FROM (
    SELECT "id_empresa", "campania", "tipo_cosecha", MAX("id") AS max_id
    FROM "reporte"
    WHERE "tipo" = 'detalle_asesoramiento' AND "activo" = true
      AND "tipo_cosecha" IN ('fina', 'gruesa')
    GROUP BY "id_empresa", "campania", "tipo_cosecha"
    HAVING COUNT(*) > 1
) d
WHERE r."tipo" = 'detalle_asesoramiento'
  AND r."activo" = true
  AND r."id_empresa" = d."id_empresa"
  AND r."campania" = d."campania"
  AND r."tipo_cosecha" = d."tipo_cosecha"
  AND r."id" <> d.max_id;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_reporte_detalle_empresa_campania_tipo"
    ON "reporte"("id_empresa", "campania", "tipo_cosecha")
    WHERE "tipo" = 'detalle_asesoramiento' AND "activo" = true
      AND "tipo_cosecha" IN ('fina', 'gruesa');

-- Backfill (idempotente): incluye a las producciones ya cosechadas en su
-- detalle, igual que el mecanismo al pasar a cosechado.
-- 1) Detalles faltantes por productor + campaña + tipo.
INSERT INTO "reporte" (
    "id_empresa", "campania", "tipo", "tipo_cosecha",
    "asesoramiento_porcentaje", "aplica_iva", "activo"
)
SELECT DISTINCT
    l."id_empresa", c."campania", 'detalle_asesoramiento',
    LOWER(cu."tipo_cosecha"), 0.015, false, true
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
        AND r."tipo" = 'detalle_asesoramiento'
        AND r."tipo_cosecha" = LOWER(cu."tipo_cosecha")
        AND r."activo" = true
  );

-- 2) Completar filas existentes sin producción (no pisa una ya elegida).
UPDATE "reporte_fila" f
SET "id_produccion" = sub.id_produccion,
    "porcentaje_asesoramiento" = COALESCE(
        f."porcentaje_asesoramiento", r."asesoramiento_porcentaje", 0.015
    )
FROM "reporte" r,
(
    SELECT c."id_lote", c."campania", l."id_empresa",
           LOWER(cu."tipo_cosecha") AS tipo_cosecha,
           MIN(c."id") AS id_produccion
    FROM "campania" c
    JOIN "lote" l ON l."id" = c."id_lote"
    JOIN "cultivo" cu ON cu."id" = c."id_cultivo"
    WHERE c."activo" = true
      AND c."sup_cosechada" IS NOT NULL AND c."sup_cosechada" > 0
      AND LOWER(COALESCE(cu."tipo_cosecha", '')) IN ('fina', 'gruesa')
    GROUP BY c."id_lote", c."campania", l."id_empresa", LOWER(cu."tipo_cosecha")
) sub
WHERE f."id_reporte" = r."id"
  AND sub."id_lote" = f."id_lote"
  AND sub."campania" = r."campania"
  AND sub."id_empresa" = r."id_empresa"
  AND sub.tipo_cosecha = r."tipo_cosecha"
  AND r."tipo" = 'detalle_asesoramiento' AND r."activo" = true
  AND f."id_produccion" IS NULL;

-- 3) Filas faltantes por lote (menor id cosechado del tipo si hay duplicadas).
INSERT INTO "reporte_fila" (
    "id_reporte", "id_lote", "id_produccion",
    "id_produccion_fina", "id_produccion_gruesa",
    "porcentaje_asesoramiento"
)
SELECT
    r."id",
    agg."id_lote",
    agg.id_produccion,
    NULL,
    NULL,
    COALESCE(r."asesoramiento_porcentaje", 0.015)
FROM "reporte" r
JOIN (
    SELECT
        c."campania",
        l."id_empresa",
        LOWER(cu."tipo_cosecha") AS tipo_cosecha,
        c."id_lote",
        MIN(c."id") AS id_produccion
    FROM "campania" c
    JOIN "lote" l ON l."id" = c."id_lote"
    JOIN "cultivo" cu ON cu."id" = c."id_cultivo"
    WHERE c."activo" = true
      AND c."sup_cosechada" IS NOT NULL AND c."sup_cosechada" > 0
      AND LOWER(COALESCE(cu."tipo_cosecha", '')) IN ('fina', 'gruesa')
    GROUP BY c."campania", l."id_empresa", LOWER(cu."tipo_cosecha"), c."id_lote"
) agg ON agg."campania" = r."campania"
     AND agg."id_empresa" = r."id_empresa"
     AND agg.tipo_cosecha = r."tipo_cosecha"
WHERE r."tipo" = 'detalle_asesoramiento' AND r."activo" = true
  AND NOT EXISTS (
      SELECT 1 FROM "reporte_fila" f
      WHERE f."id_reporte" = r."id" AND f."id_lote" = agg."id_lote"
  );
