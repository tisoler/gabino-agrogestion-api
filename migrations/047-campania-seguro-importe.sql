-- Gabino Agrogestión - Migración 047
-- Seguro en la producción: tipo de cálculo (prima|costo_ha|kg_ha), valor
-- ingresado e id de la fila de costos varios generada ("Seguro" global).

ALTER TABLE "campania"
    ADD COLUMN IF NOT EXISTS "seguro_tipo" VARCHAR(20),
    ADD COLUMN IF NOT EXISTS "seguro_valor" DECIMAL(14,4),
    ADD COLUMN IF NOT EXISTS "id_importe_seguro" INTEGER REFERENCES "campania_costo"("id") ON DELETE SET NULL;
