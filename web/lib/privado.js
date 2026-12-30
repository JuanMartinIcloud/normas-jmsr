import { createCipheriv, createDecipheriv, randomBytes, hkdfSync } from "node:crypto";
import { consultar } from "./db";
import { Aviso } from "./errores";

// IA propia de cada usuario («Mi IA»):
// - Un usuario puede conectar su propia clave de API de Gemini. Se guarda CIFRADA y nunca se vuelve a mostrar
//   (solo sus 4 ultimos caracteres).
// - Lo que se procesa con su clave se guarda a su nombre y solo se le muestra a el.
// - La llave de cifrado (LLAVE_PRIVADA) esta en Vercel, no en la base de datos. La crea la tarea «Configurar Vercel».

let listo = false;
export async function asegurarTablas() {
  if (listo) return;
  await consultar(`CREATE TABLE IF NOT EXISTS ia_claves (
    usuario_id    INTEGER PRIMARY KEY,
    clave_cifrada TEXT NOT NULL,
    ultimos4      TEXT NOT NULL,
    creado_en     TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await consultar(`ALTER TABLE consultas_ia ADD COLUMN IF NOT EXISTS usuario_id INTEGER`).catch(() => {});
  listo = true;
}

// --------------------------------------------------------------------------- cifrado (AES-256-GCM)

export function cifradoDisponible() {
  return /^[0-9a-f]{64}$/i.test((process.env.LLAVE_PRIVADA || "").trim());
}

function llave(usuarioId) {
  const m = (process.env.LLAVE_PRIVADA || "").trim();
  if (!/^[0-9a-f]{64}$/i.test(m)) {
    throw new Aviso("Falta la llave de cifrado en Vercel (LLAVE_PRIVADA). Lanza la tarea «Configurar Vercel» en GitHub.");
  }
  return Buffer.from(hkdfSync("sha256", Buffer.from(m, "hex"), Buffer.alloc(0), `normas-jmsr:usuario:${Number(usuarioId)}`, 32));
}

export function cifrar(usuarioId, texto) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", llave(usuarioId), iv);
  const datos = Buffer.concat([c.update(String(texto), "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), datos.toString("base64")].join(".");
}

export function descifrar(usuarioId, cifrado) {
  const [v, iv, tag, datos] = String(cifrado || "").split(".");
  if (v !== "v1" || !iv || !tag) throw new Error("dato cifrado no valido");
  const d = createDecipheriv("aes-256-gcm", llave(usuarioId), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(datos, "base64")), d.final()]).toString("utf8");
}

// --------------------------------------------------------------------------- clave de IA propia

// Clave de Gemini del usuario (descifrada), o null si no conecto una
export async function claveIAde(usuario) {
  if (!usuario || !usuario.id || !cifradoDisponible()) return null;
  await asegurarTablas();
  const [f] = await consultar(`SELECT clave_cifrada FROM ia_claves WHERE usuario_id = $1`, [Number(usuario.id)]);
  if (!f) return null;
  try {
    return descifrar(usuario.id, f.clave_cifrada);
  } catch (e) {
    console.error("No se pudo descifrar la clave de IA de un usuario");
    return null;
  }
}

export async function estadoIA(usuarioId) {
  await asegurarTablas();
  const [f] = await consultar(`SELECT ultimos4, creado_en::text AS desde FROM ia_claves WHERE usuario_id = $1`, [Number(usuarioId)]);
  return f || null;
}

// Prueba la clave con Google antes de guardarla (sin gastar cupo: solo lista los modelos)
export async function probarClave(clave) {
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=5", {
    headers: { "x-goog-api-key": clave },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  if (!r) throw new Aviso("No se pudo comprobar la clave con Google. Intenta de nuevo en unos minutos.");
  if (r.status === 400 || r.status === 401 || r.status === 403) {
    throw new Aviso("Google rechazó esa clave. Revisa que la copiaste completa y que tenga acceso a la API de Gemini.");
  }
  if (!r.ok) throw new Aviso(`Google respondió con un error (${r.status}). Intenta de nuevo en unos minutos.`);
}

export async function guardarClaveIA(usuarioId, clave) {
  const k = String(clave || "").trim();
  if (!/^[A-Za-z0-9_.\-]{20,300}$/.test(k)) throw new Aviso("Esa no parece una clave de API de Google (debe ser un código largo, sin espacios).");
  await probarClave(k);
  await asegurarTablas();
  await consultar(
    `INSERT INTO ia_claves (usuario_id, clave_cifrada, ultimos4) VALUES ($1, $2, $3)
     ON CONFLICT (usuario_id) DO UPDATE SET clave_cifrada = EXCLUDED.clave_cifrada, ultimos4 = EXCLUDED.ultimos4, creado_en = now()`,
    [Number(usuarioId), cifrar(usuarioId, k), k.slice(-4)]
  );
}

export async function quitarClaveIA(usuarioId) {
  await asegurarTablas();
  await consultar(`DELETE FROM ia_claves WHERE usuario_id = $1`, [Number(usuarioId)]);
}

export function fechaHoraLima(t) {
  return new Date(t).toLocaleString("es-PE", { timeZone: "America/Lima", dateStyle: "short", timeStyle: "short" });
}
