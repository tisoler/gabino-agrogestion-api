-- Gabino Agrogestión - Migración 045
-- Precio Soja snapshot para el EQ Soja del reporte de resumen de campaña.
-- Se fija la primera vez desde la pizarra (fallbacks: precio de venta de la
-- primera gruesa con precio) y luego solo cambia al refrescar o editar a mano.

ALTER TABLE "reporte"
    ADD COLUMN IF NOT EXISTS "precio_soja_qq" DECIMAL(14,4);
