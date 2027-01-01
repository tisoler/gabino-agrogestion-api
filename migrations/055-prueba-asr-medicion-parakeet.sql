-- 055-prueba-asr-medicion-parakeet.sql — Métricas de Parakeet en el laboratorio ASR.
--
-- Agrega las columnas del tercer motor (Parakeet local con hotwords) a la
-- tabla de mediciones creada en 054: texto, tiempo, identificación
-- (lote resuelto + puntaje) y WER contra el texto esperado/referencia.

ALTER TABLE "prueba_asr_medicion"
    ADD COLUMN IF NOT EXISTS "parakeet_texto" TEXT,
    ADD COLUMN IF NOT EXISTS "parakeet_ms" INTEGER,
    ADD COLUMN IF NOT EXISTS "parakeet_resuelto" BOOLEAN,
    ADD COLUMN IF NOT EXISTS "parakeet_id_lote" INTEGER,
    ADD COLUMN IF NOT EXISTS "parakeet_puntaje" NUMERIC(5,2),
    ADD COLUMN IF NOT EXISTS "wer_parakeet" NUMERIC(5,4);
