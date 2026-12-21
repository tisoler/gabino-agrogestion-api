-- Gabino Agrogestión - Migración 051
-- Unicidad scoped de variedades: por cultivo + alcance + nombre (activas).
-- Reglas (validadas en el servicio, esta es la red de seguridad):
--  * Dos asesores pueden tener la misma variedad en un cultivo global
--    (se distinguen por uid_propietario).
--  * Un asesor no puede repetir el nombre de una variedad global del mismo
--    cultivo, ni otra suya del mismo cultivo.
-- En Postgres los NULL de un índice único se tratan como distintos, por lo
-- que se coalescen uid/empresa.
-- Duplicados activos preexistentes: en bases reales ya hay variedades
-- repetidas en el mismo cultivo+alcance (ej. cultivo 9, "yams" global), así
-- que el índice no se puede crear sin limpiar antes. Se conserva la de menor
-- id activa y se desactivan las demás (activo = false; no se borran filas,
-- para no perder referencias desde campañas). Las desactivadas se pueden
-- reactivar luego de renombrarlas.
WITH duplicadas AS (
    SELECT "id",
           ROW_NUMBER() OVER (
               PARTITION BY
                   "id_cultivo",
                   COALESCE("uid_propietario", ''),
                   COALESCE("id_empresa", -1),
                   LOWER("nombre")
               ORDER BY "id"
           ) AS rn
    FROM "variedad"
    WHERE "activo" = true
)
UPDATE "variedad" v
SET "activo" = false
FROM duplicadas d
WHERE v."id" = d."id" AND d.rn > 1;

-- Se elimina antes de crear para que la migración sea re-ejecutable y para
-- reemplazar el índice si su definición cambió.
DROP INDEX IF EXISTS "uq_variedad_cultivo_alcance_nombre";

CREATE UNIQUE INDEX IF NOT EXISTS "uq_variedad_cultivo_alcance_nombre"
    ON "variedad"(
        "id_cultivo",
        COALESCE("uid_propietario", ''),
        COALESCE("id_empresa", -1),
        LOWER("nombre")
    )
    WHERE "activo" = true;
