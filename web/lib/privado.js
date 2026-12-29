import { createCipheriv, createDecipheriv, randomBytes, hkdfSync } from "node:crypto";
import { consultar } from "./db";
import { Aviso } from "./errores";
import { correoConfigurado, enviarCorreo } from "./correo";
import { after } from "next/server";

// IA propia de cada usuario y avisos de seguridad.
// - Un usuario puede conectar su propia clave de API de Gemini. Se guarda CIFRADA y nunca se vuelve a mostrar
//   (solo sus 4 ultimos caracteres).
// - Lo que se procesa con su clave se guarda cifrado y solo se le muestra a el (ni otros usuarios ni el
//   administrador lo ven en la web).
// - La llave de cifrado (LLAVE_PRIVADA) esta en Vercel, NO en la base de datos: con la base sola no se puede leer
//   nada. Cada usuario tiene su propia llave, derivada de esa. (La crea la tarea «Configurar Vercel».)
// - Si alguien restablece la contraseña de un usuario, o entra a su cuenta desde un equipo nuevo, el usuario
//   recibe un aviso (en la web y por correo, si tiene correo).

let listo = false;
export async function asegurarTablas() {
  if (listo) return;
  await consultar(`ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS correo TEXT`);
  await consultar(`ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS debe_cambiar_clave BOOLEAN NOT NULL DEFAULT FALSE`);
  await consultar(`CREATE TABLE IF NOT EXISTS ia_claves (
    usuario_id    INTEGER PRIMARY KEY,
    clave_cifrada TEXT NOT NULL,
    ultimos4      TEXT NOT NULL,
    creado_en     TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await consultar(`CREATE TABLE IF NOT EXISTS avisos_seguridad (
    id          BIGSERIAL PRIMARY KEY,
    usuario_id  INTEGER NOT NULL,
    tipo        TEXT NOT NULL,
    detalle     TEXT NOT NULL,
    por_usuario TEXT,
    visto       BOOLEAN NOT NULL DEFAULT FALSE,
    correo      TEXT,
    creado_en   TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await consultar(`CREATE INDEX IF NOT EXISTS idx_avisos_usuario ON avisos_seguridad (usuario_id, creado_en DESC)`);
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
  if (!/^[A-Za-z0-9_\-]{20,200}$/.test(k)) throw new Aviso("Esa no parece una clave de API de Google (debe ser un código largo, sin espacios).");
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

// --------------------------------------------------------------------------- avisos de seguridad

function html(texto) {
  return String(texto).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

// Anota un aviso para el usuario y, si tiene correo y el correo esta configurado, se lo envia.
// El correo se envia despues de responder (after): un servidor de correo lento nunca demora ni impide entrar.
// correoExtra: otra direccion que tambien debe enterarse (por ejemplo, el correo anterior cuando se cambia).
export async function avisar(usuarioId, tipo, detalle, porUsuario = null, correoExtra = null) {
  try {
    await asegurarTablas();
    const [u] = await consultar(`SELECT nombre, correo FROM usuarios WHERE id = $1`, [Number(usuarioId)]);
    const destinos = [...new Set([u && u.correo, correoExtra].filter(Boolean))];
    const puede = destinos.length > 0 && correoConfigurado();
    const [fila] = await consultar(
      `INSERT INTO avisos_seguridad (usuario_id, tipo, detalle, por_usuario, correo) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [Number(usuarioId), tipo, detalle, porUsuario,
       !destinos.length ? "sin correo" : puede ? "enviando" : "correo no configurado en el sistema"]
    );
    if (!puede) return;
    after(async () => {
      let estado = "enviado";
      try {
        await enviarCorreo({
          para: destinos,
          asunto: "Aviso de seguridad de tu cuenta (normas-jmsr)",
          html: `<p>Hola ${html((u && u.nombre) || "")}:</p><p>${html(detalle)}</p>
                 <p>Si tú no lo autorizaste, entra a la web y cambia tu contraseña en <strong>Mi cuenta</strong>.</p>`,
        });
      } catch (e) {
        console.error(e);
        estado = "no se pudo enviar";
      }
      await consultar(`UPDATE avisos_seguridad SET correo = $2 WHERE id = $1`, [fila.id, estado]).catch(() => {});
    });
  } catch (e) {
    console.error(e); // un aviso que falla nunca debe impedir la accion
  }
}

export async function avisosDe(usuarioId, limite = 30) {
  await asegurarTablas();
  return consultar(
    `SELECT id, tipo, detalle, por_usuario, visto, correo, creado_en FROM avisos_seguridad
     WHERE usuario_id = $1 ORDER BY creado_en DESC LIMIT $2`,
    [Number(usuarioId), limite]
  );
}

export async function marcarVistos(usuarioId) {
  await asegurarTablas();
  await consultar(`UPDATE avisos_seguridad SET visto = TRUE WHERE usuario_id = $1 AND NOT visto`, [Number(usuarioId)]);
}

export async function avisosSinVer(usuarioId) {
  try {
    await asegurarTablas();
    const [f] = await consultar(`SELECT count(*)::int AS n FROM avisos_seguridad WHERE usuario_id = $1 AND NOT visto`, [Number(usuarioId)]);
    return f.n;
  } catch (e) {
    return 0;
  }
}

export function fechaHoraLima(t) {
  return new Date(t).toLocaleString("es-PE", { timeZone: "America/Lima", dateStyle: "short", timeStyle: "short" });
}
