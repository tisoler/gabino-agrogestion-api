-- 053-maleza-peste.sql — Catálogo de malezas y pestes.
--
-- Diseño (mismo patrón que aseguradora/labor/insumo, pero solo global):
--  * `maleza_peste`: nombre común, categoría ('maleza' | 'peste' al inicio),
--    descripción libre (nombre científico / notas), alcance siempre global
--    (uid/empresa NULL) y borrado lógico (`activo`).
--  * Permisos API (Firestore, fuera de esta migración):
--    `lectura:maleza-peste` para leer; `escritura:maleza-peste` solo en
--    sys-admin y asesor-admin, que gestionan los globales (como Variedades).
--  * Semilla global (sin productor ni asesor) con malezas y pestes frecuentes
--    de la zona centro de Argentina (Córdoba / sur de Santa Fe / Entre Ríos).
--    Idempotente: no duplica si ya existe el nombre en el mismo ámbito/categoría.

CREATE TABLE IF NOT EXISTS "maleza_peste" (
    "id" SERIAL PRIMARY KEY,
    "nombre" VARCHAR(200) NOT NULL,
    "categoria" VARCHAR(20) NOT NULL,
    "descripcion" TEXT,
    "id_empresa" INTEGER REFERENCES "empresa"("id") ON DELETE SET NULL,
    "uid_propietario" VARCHAR(128),
    "activo" BOOLEAN NOT NULL DEFAULT TRUE,
    "created_at" TIMESTAMP NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMP NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "ix_maleza_peste_categoria"
  ON "maleza_peste" ("categoria");
CREATE INDEX IF NOT EXISTS "ix_maleza_peste_activo"
  ON "maleza_peste" ("activo");
CREATE INDEX IF NOT EXISTS "ix_maleza_peste_id_empresa"
  ON "maleza_peste" ("id_empresa");
CREATE INDEX IF NOT EXISTS "ix_maleza_peste_uid_propietario"
  ON "maleza_peste" ("uid_propietario");

INSERT INTO "maleza_peste" ("nombre", "categoria", "descripcion")
SELECT v.nombre, v.categoria, v.descripcion
FROM (VALUES
  -- Malezas frecuentes en la zona centro
  ('Yuyo colorado', 'maleza', 'Amaranthus hybridus / A. palmeri'),
  ('Rama negra', 'maleza', 'Conyza bonariensis / C. sumatrensis'),
  ('Raigrás', 'maleza', 'Lolium multiflorum (ryegrass)'),
  ('Sorgo de Alepo', 'maleza', 'Sorghum halepense'),
  ('Pasto cuaresma', 'maleza', 'Digitaria sanguinalis'),
  ('Capín', 'maleza', 'Echinochloa colona'),
  ('Pata de gallina', 'maleza', 'Eleusine indica'),
  ('Verdolaga', 'maleza', 'Portulaca oleracea'),
  ('Chamico', 'maleza', 'Datura ferox'),
  ('Abrojo', 'maleza', 'Xanthium cavanillesii'),
  ('Cadillo', 'maleza', 'Sida rhombifolia'),
  ('Lengua de vaca', 'maleza', 'Rumex crispus'),
  ('Cebollín', 'maleza', 'Cyperus rotundus'),
  ('Mijo silvestre', 'maleza', 'Setaria faberi'),
  ('Quinoa mansa', 'maleza', 'Chenopodium album'),
  ('Commelina', 'maleza', 'Commelina erecta (yerba del pollo)'),
  ('Nabillo', 'maleza', 'Raphanus sativus (nabo silvestre)'),
  ('Ortiga brava', 'maleza', 'Urtica urens'),
  -- Pestes frecuentes en la zona centro
  ('Oruga cogollera', 'peste', 'Spodoptera frugiperda'),
  ('Oruga medidora', 'peste', 'Rachiplusia nu'),
  ('Isoca bolillera', 'peste', 'Helicoverpa gelotopoeon'),
  ('Isoca de la alfalfa', 'peste', 'Colias lesbia'),
  ('Oruga cortadora', 'peste', 'Agrotis ipsilon'),
  ('Chinche verde', 'peste', 'Nezara viridula'),
  ('Chinche de la soja', 'peste', 'Piezodorus guildinii / Edessa meditabunda'),
  ('Trips', 'peste', 'Thrips tabaci / Caliothrips phaseoli'),
  ('Pulgón verde', 'peste', 'Myzus persicae'),
  ('Pulgón de la soja', 'peste', 'Aphis glycines'),
  ('Barrenador del tallo', 'peste', 'Diatraea saccharalis'),
  ('Gusano blanco', 'peste', 'Diloboderus abderus (larva: gusano blanco)'),
  ('Bicho torito', 'peste', 'Diloboderus abderus (adulto)'),
  ('Gorgojo de la alfalfa', 'peste', 'Hypera postica'),
  ('Arañuela roja', 'peste', 'Tetranychus urticae'),
  ('Langosta', 'peste', 'Schistocerca cancellata / Dichroplus spp.')
) AS v(nombre, categoria, descripcion)
WHERE NOT EXISTS (
  SELECT 1 FROM "maleza_peste" x
  WHERE lower(x."nombre") = lower(v.nombre)
    AND x."categoria" = v.categoria
    AND x."id_empresa" IS NULL
    AND x."uid_propietario" IS NULL
);
