-- Esquema de la base principal (Neon, PostgreSQL). En una base nueva lo ejecuta entero el flujo
-- "Reconstruir la base principal"; despues, src/db.py (asegurar_esquema) aplica solo las etapas que falten.

CREATE TABLE IF NOT EXISTS normas (
    id              BIGSERIAL PRIMARY KEY,
    fuente          TEXT        NOT NULL DEFAULT 'elperuano',
    fecha           DATE        NOT NULL,              -- fecha de publicacion
    tipo            TEXT,                              -- Ley, Decreto Supremo, Resolucion Ministerial...
    numero          TEXT,                              -- ej. 012-2026-MINSA
    entidad         TEXT,                              -- entidad emisora
    sector          TEXT,                              -- sector normalizado (Salud, Economia...)
    rubro           TEXT,                              -- rubro tematico
    sumilla         TEXT,
    url_pdf         TEXT,
    url_detalle     TEXT,
    extraordinaria  BOOLEAN     NOT NULL DEFAULT FALSE,
    hash_unico      TEXT        NOT NULL,              -- evita duplicados
    creado_en       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT normas_hash_unico UNIQUE (hash_unico)
);

CREATE INDEX IF NOT EXISTS idx_normas_fecha  ON normas (fecha DESC);
CREATE INDEX IF NOT EXISTS idx_normas_tipo   ON normas (tipo);
CREATE INDEX IF NOT EXISTS idx_normas_sector ON normas (sector);
CREATE INDEX IF NOT EXISTS idx_normas_rubro  ON normas (rubro);

-- Buscador de texto en espanol sobre sumilla, numero y entidad
CREATE INDEX IF NOT EXISTS idx_normas_busqueda ON normas
    USING GIN (to_tsvector('spanish',
        coalesce(sumilla,'') || ' ' || coalesce(numero,'') || ' ' || coalesce(entidad,'')));

-- Punto de control: que dias ya se descargaron (permite reanudar el historico)
CREATE TABLE IF NOT EXISTS descargas (
    fecha       DATE PRIMARY KEY,
    estado      TEXT        NOT NULL,                  -- ok | vacio | error
    cantidad    INTEGER     NOT NULL DEFAULT 0,
    detalle     TEXT,
    actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Proyectos de ley del Congreso (periodo 2021 en adelante, desde su portal oficial)
CREATE TABLE IF NOT EXISTS proyectos_ley (
    id                 BIGSERIAL PRIMARY KEY,
    periodo            TEXT NOT NULL,            -- ej. 2021 (periodo parlamentario 2021-2026)
    camara             TEXT NOT NULL DEFAULT 'C',-- C = Congreso, D = Diputados, S = Senado
    numero             TEXT NOT NULL,            -- ej. 14864/2025-CR
    num_pley           INTEGER,
    fecha_presentacion DATE,
    titulo             TEXT,
    autor              TEXT,
    proponente         TEXT,
    estado             TEXT,
    rubro              TEXT,
    url                TEXT,
    actualizado        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (periodo, camara, numero)
);

CREATE INDEX IF NOT EXISTS idx_proy_fecha  ON proyectos_ley (fecha_presentacion DESC);
CREATE INDEX IF NOT EXISTS idx_proy_estado ON proyectos_ley (estado);
CREATE INDEX IF NOT EXISTS idx_proy_rubro  ON proyectos_ley (rubro);

-- ---------------------------------------------------------------------------
-- Etapa 3: resumenes diarios con IA.
-- Este mismo bloque lo ejecuta src/db.py automaticamente (asegurar_esquema),
-- asi que no hace falta correrlo a mano. Se puede repetir sin riesgo.
-- ---------------------------------------------------------------------------

-- Cuando aparecio cada proyecto en la base y cuando cambio de estado por ultima vez.
-- A los proyectos que ya existian se les pone como "aparicion" su fecha de presentacion.
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS creado_en TIMESTAMPTZ;
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS estado_cambiado_en TIMESTAMPTZ;
UPDATE proyectos_ley
   SET creado_en = COALESCE(fecha_presentacion::timestamp AT TIME ZONE 'America/Lima', actualizado)
 WHERE creado_en IS NULL;
ALTER TABLE proyectos_ley ALTER COLUMN creado_en SET DEFAULT now();
ALTER TABLE proyectos_ley ALTER COLUMN creado_en SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_proy_creado        ON proyectos_ley (creado_en DESC);
CREATE INDEX IF NOT EXISTS idx_proy_estado_cambio ON proyectos_ley (estado_cambiado_en DESC);

-- Un resumen por dia de publicacion
CREATE TABLE IF NOT EXISTS resumenes (
    fecha          DATE PRIMARY KEY,                   -- dia que se resume (fecha de publicacion)
    datos          JSONB       NOT NULL,               -- resumen estructurado (ver src/resumen.py)
    modelo         TEXT,                               -- modelo de Gemini que lo escribio
    n_normas       INTEGER     NOT NULL DEFAULT 0,
    n_proyectos    INTEGER     NOT NULL DEFAULT 0,     -- proyectos nuevos incluidos
    n_cambios      INTEGER     NOT NULL DEFAULT 0,     -- proyectos que cambiaron de estado
    ventana_desde  TIMESTAMPTZ,                        -- rango usado para "proyectos nuevos" y "cambios"
    ventana_hasta  TIMESTAMPTZ,
    creado_en      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Etapa 4: busqueda dentro del contenido.
-- Tambien la ejecuta src/db.py automaticamente. Se puede repetir sin riesgo.
-- ---------------------------------------------------------------------------

-- Proyectos: sumilla extensa del expediente del Congreso (explica que propone el proyecto)
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS sumilla TEXT;
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS sumilla_revisada BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_proy_busqueda ON proyectos_ley
    USING GIN (to_tsvector('spanish', coalesce(titulo,'') || ' ' || coalesce(sumilla,'')));


-- ---------------------------------------------------------------------------
-- Etapa 6: monitoreo empresarial (reportes para AmCham).
-- Tambien la ejecuta src/db.py automaticamente. Se puede repetir sin riesgo.
-- ---------------------------------------------------------------------------

-- Seguimiento de cada expediente del Congreso (dictamenes, remisiones al Senado, autografas...)
CREATE TABLE IF NOT EXISTS seguimientos (
    id           BIGINT PRIMARY KEY,          -- seguimientoPleyId del Congreso
    proyecto_id  INTEGER NOT NULL REFERENCES proyectos_ley(id) ON DELETE CASCADE,
    fecha        TIMESTAMPTZ NOT NULL,
    camara       CHAR(1),                     -- C Congreso, D Diputados, S Senado
    estado       TEXT,
    comisiones   TEXT,
    detalle      TEXT,
    creado_en    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_seg_fecha    ON seguimientos (fecha DESC);
CREATE INDEX IF NOT EXISTS idx_seg_proyecto ON seguimientos (proyecto_id);
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS camara_actual CHAR(1);
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS seguimiento_revisado TIMESTAMPTZ;

-- Analisis con IA de cada norma (tipo N) y proyecto de ley (tipo P)
CREATE TABLE IF NOT EXISTS analisis (
    id                BIGSERIAL PRIMARY KEY,
    tipo              CHAR(1) NOT NULL,
    ref_id            BIGINT NOT NULL,        -- normas.id o proyectos_ley.id
    fecha             DATE NOT NULL,          -- publicacion o presentacion
    relevante         BOOLEAN NOT NULL,
    resumen           TEXT,
    cambios           TEXT,
    comentario        TEXT,
    sector            TEXT,
    calificacion      TEXT,                   -- Favorable | Desfavorable | Para seguimiento
    impacto           TEXT,                   -- Alto | Moderado | Bajo
    comites           TEXT[],
    acciones          JSONB,                  -- [{comite, accion}]
    accion_directorio TEXT,
    lectura           TEXT,                   -- texto completo | sumilla
    modelo            TEXT,
    excluido          BOOLEAN NOT NULL DEFAULT FALSE,
    excluido_por      TEXT,
    excluido_en       TIMESTAMPTZ,
    creado_en         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tipo, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_analisis_fecha ON analisis (tipo, fecha DESC);

-- Usuarios del modulo de monitoreo
CREATE TABLE IF NOT EXISTS usuarios (
    id          SERIAL PRIMARY KEY,
    usuario     TEXT UNIQUE NOT NULL,
    nombre      TEXT,
    clave_hash  TEXT NOT NULL,
    rol         TEXT NOT NULL DEFAULT 'editor',   -- admin | editor
    activo      BOOLEAN NOT NULL DEFAULT TRUE,
    creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ajustes internos (clave de sesiones, avance del analisis historico, correo...)
CREATE TABLE IF NOT EXISTS configuracion (
    clave       TEXT PRIMARY KEY,
    valor       TEXT,
    actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Informe diario: aprobacion y envio
CREATE TABLE IF NOT EXISTS informes (
    fecha        DATE PRIMARY KEY,
    estado       TEXT NOT NULL DEFAULT 'borrador',   -- borrador | aprobado | enviado
    aprobado_por TEXT,
    aprobado_en  TIMESTAMPTZ,
    enviado_en   TIMESTAMPTZ,
    ejecutivo    JSONB,                              -- resumen ejecutivo generado por la IA
    actualizado  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Busqueda: proyectos hallados por su texto completo (clave periodo|camara|numero)
CREATE INDEX IF NOT EXISTS idx_proy_clave ON proyectos_ley ((periodo || '|' || camara || '|' || numero));

-- Etapa 7: puntaje de impacto (1 a 10) y version de los criterios de calificacion.
ALTER TABLE analisis ADD COLUMN IF NOT EXISTS puntaje SMALLINT;
ALTER TABLE analisis ADD COLUMN IF NOT EXISTS criterio SMALLINT;   -- version de los criterios usada (ver CRITERIO en src/monitoreo.py)
CREATE INDEX IF NOT EXISTS idx_analisis_criterio ON analisis (criterio) WHERE relevante;

-- Etapa 8: proposiciones convertidas en ley y vinculo entre camaras (ver src/leyes.py).
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS ley_tipo      TEXT;    -- Ley | Resolución Legislativa ...
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS ley_numero    TEXT;    -- numero de la ley publicada
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS ley_fecha     DATE;    -- publicacion en El Peruano
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS ley_docs      JSONB;   -- {"ley": {id, fecha, url}, "erratas": [{id, fecha, url}]}
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS enlace_id     INTEGER; -- la misma iniciativa en la otra camara
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS enlace_numero TEXT;
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS enlace_camara CHAR(1);
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS enlace_estado TEXT;
CREATE INDEX IF NOT EXISTS idx_proy_ley ON proyectos_ley (ley_numero) WHERE ley_numero IS NOT NULL;

-- Etapa 9: limpieza de columnas de versiones anteriores (el texto completo esta en las bases de texto)
-- e indice para buscar normas por su numero (lo usa src/leyes.py).
DROP INDEX IF EXISTS idx_normas_texto;
ALTER TABLE normas DROP COLUMN IF EXISTS texto_tsv;
ALTER TABLE normas DROP COLUMN IF EXISTS texto_estado;
ALTER TABLE normas DROP COLUMN IF EXISTS texto_base;
ALTER TABLE normas DROP COLUMN IF EXISTS texto_r2_key;
ALTER TABLE proyectos_ley DROP COLUMN IF EXISTS texto_estado;
ALTER TABLE proyectos_ley DROP COLUMN IF EXISTS texto_base;
ALTER TABLE proyectos_ley DROP COLUMN IF EXISTS comision;
CREATE INDEX IF NOT EXISTS idx_normas_numero ON normas (numero);

-- Etapa 10: tabla vacia de una version anterior (los textos estan en las bases de texto, tabla "documentos").
DROP TABLE IF EXISTS textos;

-- Etapa 11: analisis a pedido (meses que alguien abre en el monitoreo, resultados de busquedas guardadas
-- y documentos pasados a mano a "impacto empresarial"). Los atiende src/monitoreo.py (modo pedidos).
CREATE TABLE IF NOT EXISTS analisis_pedidos (
    id         BIGSERIAL PRIMARY KEY,
    tipo       CHAR(1) NOT NULL,                  -- M = mes, N = norma, P = proyecto de ley
    ref        TEXT    NOT NULL,                  -- 'AAAA-MM' o el id de la norma o del proyecto
    forzar     BOOLEAN NOT NULL DEFAULT FALSE,    -- pasado a mano a "impacto empresarial"
    pedido_por TEXT,
    estado     TEXT    NOT NULL DEFAULT 'pendiente',   -- pendiente | hecho
    creado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    hecho_en   TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pedidos_pendientes ON analisis_pedidos (tipo, ref) WHERE estado = 'pendiente';
-- Documentos pasados a mano a "impacto empresarial": la IA no los vuelve a sacar del reporte
ALTER TABLE analisis ADD COLUMN IF NOT EXISTS manual BOOLEAN NOT NULL DEFAULT FALSE;

-- Etapa 12: registro de cada consulta a la IA (modelo y resultado), para medir el cupo gratuito real.
CREATE TABLE IF NOT EXISTS uso_ia (
    id        BIGSERIAL PRIMARY KEY,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    origen    TEXT,
    modelo    TEXT NOT NULL,
    resultado TEXT NOT NULL,      -- ok | cupo (429) | error
    http      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_uso_ia_fecha ON uso_ia (creado_en);

-- Etapa 13: normas cuyo rubro ya reviso la IA (src/clasificar_ia.py): no se le vuelve a preguntar.
ALTER TABLE normas ADD COLUMN IF NOT EXISTS rubro_ia BOOLEAN NOT NULL DEFAULT FALSE;

-- Etapa 14: control de calidad diario (src/control.py): resultado de cada comprobacion.
CREATE TABLE IF NOT EXISTS control_calidad (
    fecha     DATE PRIMARY KEY,
    ok        BOOLEAN NOT NULL,
    resultado JSONB NOT NULL,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Etapa 15: proyectos de ley cuyo rubro ya reviso la IA (src/clasificar_ia.py): no se le vuelve a preguntar y
-- la descarga diaria no le borra el rubro que puso la IA.
ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS rubro_ia BOOLEAN NOT NULL DEFAULT FALSE;

-- Etapa 16: monitoreo por areas (sistema normas-jmsr).
-- areas: las areas que se pueden monitorear (la lista base y las que agregan los usuarios con «Otra área»).
CREATE TABLE IF NOT EXISTS areas (
    id          SERIAL PRIMARY KEY,
    nombre      TEXT NOT NULL UNIQUE,
    descripcion TEXT NOT NULL,
    activa      BOOLEAN NOT NULL DEFAULT TRUE,
    origen      TEXT NOT NULL DEFAULT 'base',          -- base | usuario
    sinonimos   TEXT[] NOT NULL DEFAULT '{}',          -- otros nombres con que la pidieron
    creada_por  TEXT,
    creada_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- area_cobertura: para cada documento (N = norma, P = proyecto), las areas para las que ya se reviso.
-- Una sola fila por documento (no una por documento y area), para que ocupe poco espacio.
CREATE TABLE IF NOT EXISTS area_cobertura (
    tipo     CHAR(1)   NOT NULL,
    ref_id   BIGINT    NOT NULL,
    fecha    DATE      NOT NULL,
    areas    INTEGER[] NOT NULL DEFAULT '{}',
    PRIMARY KEY (tipo, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_area_cob_fecha ON area_cobertura (fecha);
-- area_revision: solo los documentos que SI afectan a un area, con su analisis para esa area.
CREATE TABLE IF NOT EXISTS area_revision (
    tipo         CHAR(1)  NOT NULL,
    ref_id       BIGINT   NOT NULL,
    area_id      INTEGER  NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
    fecha        DATE     NOT NULL,
    calificacion TEXT     NOT NULL,
    puntaje      SMALLINT NOT NULL,
    impacto      TEXT     NOT NULL,
    resumen      TEXT,
    cambios      TEXT,
    comentario   TEXT,
    lectura      TEXT,
    modelo       TEXT,
    creado_en    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tipo, ref_id, area_id)
);
CREATE INDEX IF NOT EXISTS idx_area_rev_area_fecha ON area_revision (area_id, fecha);
-- area_pedidos: un area y un mes pedidos desde la web («Revisar este mes»), con su avance
CREATE TABLE IF NOT EXISTS area_pedidos (
    id           SERIAL PRIMARY KEY,
    area_id      INTEGER NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
    mes          TEXT    NOT NULL,                     -- AAAA-MM
    estado       TEXT    NOT NULL DEFAULT 'pendiente', -- pendiente | en_curso | hecho
    total        INTEGER,
    hechos       INTEGER NOT NULL DEFAULT 0,
    estimado_min INTEGER,
    creado_por   TEXT,
    creado_en    TIMESTAMPTZ NOT NULL DEFAULT now(),
    empezado_en  TIMESTAMPTZ,
    hecho_en     TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_area_pedidos_abiertos ON area_pedidos (area_id, mes) WHERE estado <> 'hecho';

-- ---------------------------------------------------------------------------
-- Etapa 17: descarga en Excel (normas, proyectos y seguimientos) con «solo los cambios».
-- modificado_en cambia solo cuando cambia algun dato del documento (no cuando la tarea lo vuelve a
-- guardar igual), asi la descarga de cambios trae solo lo nuevo y lo que de verdad cambio.
-- ---------------------------------------------------------------------------
ALTER TABLE normas ADD COLUMN IF NOT EXISTS modificado_en TIMESTAMPTZ;
UPDATE normas SET modificado_en = creado_en WHERE modificado_en IS NULL;
ALTER TABLE normas ALTER COLUMN modificado_en SET DEFAULT now();
ALTER TABLE normas ALTER COLUMN modificado_en SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_normas_modificado ON normas (modificado_en);

ALTER TABLE proyectos_ley ADD COLUMN IF NOT EXISTS modificado_en TIMESTAMPTZ;
UPDATE proyectos_ley SET modificado_en = creado_en WHERE modificado_en IS NULL;
ALTER TABLE proyectos_ley ALTER COLUMN modificado_en SET DEFAULT now();
ALTER TABLE proyectos_ley ALTER COLUMN modificado_en SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_proy_modificado ON proyectos_ley (modificado_en);

CREATE INDEX IF NOT EXISTS idx_seg_creado ON seguimientos (creado_en);

-- Columnas de control interno que no cuentan como «cambio» del documento
CREATE OR REPLACE FUNCTION marcar_modificado() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - TG_ARGV) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV) THEN
        NEW.modificado_en := now();
    ELSE
        NEW.modificado_en := OLD.modificado_en;
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS normas_modificado ON normas;
CREATE TRIGGER normas_modificado BEFORE UPDATE ON normas FOR EACH ROW
    EXECUTE FUNCTION marcar_modificado('modificado_en', 'rubro_ia');
DROP TRIGGER IF EXISTS proyectos_modificado ON proyectos_ley;
CREATE TRIGGER proyectos_modificado BEFORE UPDATE ON proyectos_ley FOR EACH ROW
    EXECUTE FUNCTION marcar_modificado('modificado_en', 'actualizado', 'seguimiento_revisado', 'sumilla_revisada', 'rubro_ia');

-- Cada descarga de Excel de cada usuario: la siguiente «solo cambios» empieza donde termino la anterior
CREATE TABLE IF NOT EXISTS excel_descargas (
    id          BIGSERIAL PRIMARY KEY,
    usuario_id  INTEGER     NOT NULL,
    completa    BOOLEAN     NOT NULL,
    desde       TIMESTAMPTZ,
    hasta       TIMESTAMPTZ NOT NULL,
    normas      INTEGER     NOT NULL DEFAULT 0,
    proyectos   INTEGER     NOT NULL DEFAULT 0,
    seguimientos INTEGER    NOT NULL DEFAULT 0,
    creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_excel_usuario ON excel_descargas (usuario_id, hasta DESC);

-- ---------------------------------------------------------------------------
-- Etapa 18: segunda opinion con Flash. Momento en que los Flash revisaron el documento (NULL = todavia no).
-- ---------------------------------------------------------------------------
ALTER TABLE area_cobertura ADD COLUMN IF NOT EXISTS segunda_en TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- Etapa 19: normas derogadas (src/derogaciones.py). La IA lee lo que dicen las normas («Derógase…»,
-- «Déjese sin efecto…») y anota que norma derogan, si es total o parcial, que articulos y por que.
-- No es fuente oficial: la web lo dice y recomienda confirmar en el SPIJ.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS derogaciones (
    id              BIGSERIAL PRIMARY KEY,
    norma_id        BIGINT  NOT NULL,          -- la norma que deroga (normas.id)
    fecha           DATE    NOT NULL,          -- fecha de publicacion de la norma que deroga
    derogada_id     BIGINT,                    -- la norma derogada, si esta en el sistema (normas.id)
    derogada_tipo   TEXT,                      -- como la cita la norma que deroga
    derogada_numero TEXT,
    derogada_cita   TEXT,                      -- nombre completo, tal como lo menciona
    alcance         TEXT    NOT NULL,          -- total | parcial
    articulos       TEXT,                      -- si es parcial: que articulos, numerales o anexos
    accion          TEXT,                      -- deroga | deja sin efecto | abroga | sustituye
    reemplazo       TEXT,                      -- que la reemplaza (si lo dice)
    motivo          TEXT,                      -- explicacion breve
    cita            TEXT,                      -- frase literal de la norma que deroga
    modelo          TEXT,
    creado_en       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_derog_derogada ON derogaciones (derogada_id) WHERE derogada_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_derog_norma ON derogaciones (norma_id);
-- Normas ya revisadas (una fila por norma; candidata = su texto o sumilla menciona una derogacion)
CREATE TABLE IF NOT EXISTS derogacion_revision (
    norma_id    BIGINT PRIMARY KEY,
    fecha       DATE    NOT NULL,
    candidata   BOOLEAN NOT NULL DEFAULT FALSE,
    lectura     TEXT,                          -- texto completo | sumilla
    revisado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_derog_rev_fecha ON derogacion_revision (fecha);
-- Para hallar la norma citada por su numero (sin espacios ni simbolos: «012-2019-EM» -> «0122019EM»)
CREATE INDEX IF NOT EXISTS idx_normas_numero_limpio ON normas (regexp_replace(upper(numero), '[^0-9A-Z]', '', 'g'));

-- ---------------------------------------------------------------------------
-- Etapa 20: buscar la norma citada aunque su numero en El Peruano traiga algo mas («300-2026-MDMM y Acuerdo N° 284»)
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS idx_normas_numero_limpio;
CREATE INDEX IF NOT EXISTS idx_normas_numero_clave ON normas
    (regexp_replace(upper(regexp_replace(numero, '\s+y\s+.*$', '', 'i')), '[^0-9A-Z]', '', 'g'));

-- ---------------------------------------------------------------------------
-- Etapa 21: tambien normas MODIFICADAS (derogaciones.alcance = 'modificacion'). Lo ya revisado se vuelve a
-- revisar para buscar tambien las modificaciones.
-- ---------------------------------------------------------------------------
TRUNCATE derogaciones;
TRUNCATE derogacion_revision;
ALTER TABLE derogacion_revision ADD COLUMN IF NOT EXISTS version SMALLINT NOT NULL DEFAULT 2;

-- ---------------------------------------------------------------------------
-- Etapa 22: «Revisar este mes» con la IA propia de un usuario (su clave de Gemini). Lo que se revisa con su
-- clave queda solo para el: area_cobertura_priv y area_revision_priv (como las compartidas, con usuario_id).
-- ---------------------------------------------------------------------------
ALTER TABLE area_pedidos ADD COLUMN IF NOT EXISTS usuario_id INTEGER;   -- NULL = pedido normal (para todos)
DROP INDEX IF EXISTS idx_area_pedidos_abiertos;
CREATE UNIQUE INDEX IF NOT EXISTS idx_area_pedidos_abiertos_u ON area_pedidos (area_id, mes, (coalesce(usuario_id, 0)))
    WHERE estado <> 'hecho';
CREATE TABLE IF NOT EXISTS area_cobertura_priv (
    usuario_id INTEGER   NOT NULL,
    tipo       CHAR(1)   NOT NULL,
    ref_id     BIGINT    NOT NULL,
    fecha      DATE      NOT NULL,
    areas      INTEGER[] NOT NULL DEFAULT '{}',
    PRIMARY KEY (usuario_id, tipo, ref_id)
);
CREATE TABLE IF NOT EXISTS area_revision_priv (
    usuario_id   INTEGER  NOT NULL,
    tipo         CHAR(1)  NOT NULL,
    ref_id       BIGINT   NOT NULL,
    area_id      INTEGER  NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
    fecha        DATE     NOT NULL,
    calificacion TEXT     NOT NULL,
    puntaje      SMALLINT NOT NULL,
    impacto      TEXT     NOT NULL,
    resumen      TEXT,
    cambios      TEXT,
    comentario   TEXT,
    lectura      TEXT,
    modelo       TEXT,
    creado_en    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (usuario_id, tipo, ref_id, area_id)
);
CREATE INDEX IF NOT EXISTS idx_area_rev_priv ON area_revision_priv (usuario_id, area_id, fecha);
