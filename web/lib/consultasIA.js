import { createHash } from "node:crypto";
import { consultar } from "./db";
import { claveIAde, cifrar, descifrar, asegurarTablas } from "./privado";

// Guarda cada respuesta de la IA para no volver a gastar cupo si se repite la misma consulta
let tablaLista = false;

async function asegurarTabla() {
  if (tablaLista) return;
  await consultar(`CREATE TABLE IF NOT EXISTS consultas_ia (
    id         BIGSERIAL PRIMARY KEY,
    clave      TEXT UNIQUE NOT NULL,
    tipo       TEXT NOT NULL,
    entrada    JSONB,
    resultado  JSONB NOT NULL,
    modelo     TEXT,
    creado_en  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  // Respuestas privadas (hechas con la clave de IA propia de un usuario): de quien son
  await consultar(`ALTER TABLE consultas_ia ADD COLUMN IF NOT EXISTS usuario_id INTEGER`);
  tablaLista = true;
}

export function claveDe(tipo, datos) {
  return createHash("sha256").update(`${tipo}|${JSON.stringify(datos)}`).digest("hex");
}

// Si el usuario conecto su propia clave de IA, solo ve sus propias respuestas (guardadas cifradas a su nombre);
// nunca las de otros, y nadie mas ve las suyas.
async function privadaDe(clave, usuario) {
  if (!usuario || !(await claveIAde(usuario).catch(() => null))) return null;
  return claveDe(`privado-${usuario.id}`, clave);
}

export async function buscarGuardada(clave, usuario = null) {
  await asegurarTabla();
  const privada = await privadaDe(clave, usuario);
  if (privada) {
    await asegurarTablas();
    const [f] = await consultar(
      `SELECT resultado, modelo, creado_en::text AS creado_en FROM consultas_ia WHERE clave = $1 AND usuario_id = $2`,
      [privada, Number(usuario.id)]
    );
    if (!f) return null;
    try {
      return { ...f, resultado: JSON.parse(descifrar(usuario.id, f.resultado.cifrado)), propia: true };
    } catch (e) {
      return null;
    }
  }
  const filas = await consultar(
    `SELECT resultado, modelo, creado_en::text AS creado_en FROM consultas_ia WHERE clave = $1`,
    [clave]
  );
  return filas[0] || null;
}

// opciones: { usuario, propia } — propia = la respuesta se hizo con la clave del usuario: se guarda privada y cifrada
export async function guardarConsulta(clave, tipo, entrada, resultado, modelo, opciones = {}) {
  await asegurarTabla();
  const { usuario, propia } = opciones;
  if (propia && usuario) {
    await asegurarTablas();
    const privada = claveDe(`privado-${usuario.id}`, clave);
    await consultar(
      `INSERT INTO consultas_ia (clave, tipo, entrada, resultado, modelo, usuario_id)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6)
       ON CONFLICT (clave) DO UPDATE SET resultado = EXCLUDED.resultado, modelo = EXCLUDED.modelo, creado_en = now()`,
      [privada, tipo, JSON.stringify({ privado: true }), JSON.stringify({ cifrado: cifrar(usuario.id, JSON.stringify(resultado)) }), modelo, Number(usuario.id)]
    );
    return;
  }
  await consultar(
    `INSERT INTO consultas_ia (clave, tipo, entrada, resultado, modelo)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)
     ON CONFLICT (clave) DO UPDATE SET resultado = EXCLUDED.resultado, modelo = EXCLUDED.modelo, creado_en = now()`,
    [clave, tipo, JSON.stringify(entrada), JSON.stringify(resultado), modelo]
  );
}
