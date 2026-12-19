-- Gabino Agrogestión - Migración 046
-- Alcance triple en aseguradoras (global / asesor / empresa), igual que
-- labor/insumo/costo/cultivo. Las existentes (La Dulce, La Segunda) quedan
-- globales (NULL, NULL). La unicidad pasa a scoped por alcance: se quita el
-- UNIQUE global de nombre y se agrega el parcial por alcance, igual que en
-- la migración 003.

ALTER TABLE "aseguradora"
    ADD COLUMN IF NOT EXISTS "id_empresa" INTEGER REFERENCES "empresa"("id") ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS "uid_propietario" VARCHAR(128);

CREATE INDEX IF NOT EXISTS "idx_aseguradora_empresa" ON "aseguradora"("id_empresa");
CREATE INDEX IF NOT EXISTS "idx_aseguradora_uid" ON "aseguradora"("uid_propietario");

ALTER TABLE "aseguradora" DROP CONSTRAINT IF EXISTS "uq_aseguradora_nombre";

-- Unicidad scoped (red de seguridad ante carreras; la validación fina va en
-- el servicio). En Postgres los NULL de un índice único se tratan como
-- distintos entre sí, por lo que se incluye el caso global.
CREATE UNIQUE INDEX IF NOT EXISTS "uq_aseguradora_alcance_nombre"
    ON "aseguradora"(
        COALESCE("id_empresa", -1),
        COALESCE("uid_propietario", ''),
        LOWER("nombre")
    )
    WHERE "activo" = true;
