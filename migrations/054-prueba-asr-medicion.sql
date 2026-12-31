-- 054-prueba-asr-medicion.sql — Métricas del laboratorio ASR (Whisper vs TinyASR).
--
-- Una fila por comparación: textos de ambos motores, tiempos, identificación
-- (lote resuelto + puntaje) y WER contra el texto esperado/referencia.
-- Sin audio: los audios de borrador ya viven en Spaces.

CREATE TABLE IF NOT EXISTS "prueba_asr_medicion" (
    "id" SERIAL PRIMARY KEY,
    "id_usuario" VARCHAR(128),
    "origen" VARCHAR(20) NOT NULL,
    "id_monitoreo" INTEGER,
    "texto_esperado" TEXT,
    "whisper_texto" TEXT,
    "whisper_ms" INTEGER,
    "whisper_resuelto" BOOLEAN,
    "whisper_id_lote" INTEGER,
    "whisper_puntaje" NUMERIC(5,2),
    "wer_whisper" NUMERIC(5,4),
    "tiny_texto" TEXT,
    "tiny_ms" INTEGER,
    "tiny_resuelto" BOOLEAN,
    "tiny_id_lote" INTEGER,
    "tiny_puntaje" NUMERIC(5,2),
    "wer_tiny" NUMERIC(5,4),
    "created_at" TIMESTAMP NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "ix_prueba_asr_medicion_created"
  ON "prueba_asr_medicion" ("created_at");
CREATE INDEX IF NOT EXISTS "ix_prueba_asr_medicion_usuario"
  ON "prueba_asr_medicion" ("id_usuario");
