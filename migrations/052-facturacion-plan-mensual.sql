-- Gabino Agrogestión - Migración 052
-- Plan de facturación por cuotas mensuales acumuladas (reemplaza al quintal
-- de pizarra como criterio de cálculo; la pizarra sigue existiendo como dato
-- de mercado para el widget, pero ya no interviene en los montos).
--
-- 1) facturacion_config.valor pasa a texto: además de números sueltos
--    (tarifa_base), ahora guarda el JSON de segmentos del plan
--    (clave `plan_segmentos`). El valor histórico de tarifa_base queda como
--    texto parseable a número ('30000.00').
-- 2) produccion_pago.meses: cantidad de meses devengados congelados al
--    pasar a pagado, para auditar el snapshot (monto = cuotas acumuladas).

ALTER TABLE "facturacion_config"
    ALTER COLUMN "valor" TYPE VARCHAR(2000) USING "valor"::text;

ALTER TABLE "produccion_pago"
    ADD COLUMN IF NOT EXISTS "meses" INTEGER;
