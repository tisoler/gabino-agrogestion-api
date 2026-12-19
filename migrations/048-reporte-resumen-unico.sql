-- Gabino Agrogestión - Migración 048
-- Un solo reporte de resumen activo por productor + campaña.
-- Dedupe previo: conserva el más reciente (mayor id) por (empresa, campaña)
-- y desactiva el resto (activo=false); sus filas no se tocan.

UPDATE "reporte" r
SET "activo" = false
FROM (
    SELECT "id_empresa", "campania", MAX("id") AS max_id
    FROM "reporte"
    WHERE "tipo" = 'resumen_campania' AND "activo" = true
    GROUP BY "id_empresa", "campania"
    HAVING COUNT(*) > 1
) d
WHERE r."tipo" = 'resumen_campania'
  AND r."activo" = true
  AND r."id_empresa" = d."id_empresa"
  AND r."campania" = d."campania"
  AND r."id" <> d.max_id;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_reporte_resumen_empresa_campania"
    ON "reporte"("id_empresa", "campania")
    WHERE "tipo" = 'resumen_campania' AND "activo" = true;
