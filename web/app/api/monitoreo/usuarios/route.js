import { Aviso, mensajeError } from "../../../../lib/errores";
import { randomInt } from "node:crypto";
import { usuarioActual, crearUsuario, cifrarClave, verificarUsuario, bloqueado, anotarFallo, limpiarFallos } from "../../../../lib/auth";
import { asegurarTablas, avisar } from "../../../../lib/privado";
import { consultar } from "../../../../lib/db";

export const dynamic = "force-dynamic";

// Contraseña temporal facil de dictar (sin letras que se confundan: 0/O, 1/l/I)
function temporal() {
  const letras = "abcdefghjkmnpqrstuvwxyz23456789";
  let t = "";
  for (let i = 0; i < 10; i++) t += letras[randomInt(letras.length)];
  return `${t.slice(0, 5)}-${t.slice(5)}`;
}

// El administrador confirma con SU contraseña (por si dejo la computadora abierta), con limite de intentos
async function confirmarAdmin(u, clave) {
  const claves = [`usuario:${u.usuario}`];
  if (await bloqueado(claves)) throw new Aviso("Demasiados intentos fallidos. Espera 15 minutos e intenta de nuevo.");
  if (!(await verificarUsuario(u.usuario, String(clave || "").slice(0, 200)))) {
    await anotarFallo(claves);
    throw new Aviso("Tu contraseña de administrador no es correcta.");
  }
  await limpiarFallos(claves);
}

// Solo el administrador: crear usuario, activar/desactivar, restablecer contraseña, correo del usuario
export async function POST(request) {
  const u = await usuarioActual();
  if (!u || u.rol !== "admin") return Response.json({ error: "Solo el administrador puede hacer esto." }, { status: 403 });
  const c = await request.json().catch(() => ({}));
  try {
    if (c.accion === "crear") {
      await crearUsuario({ usuario: c.usuario, nombre: c.nombre, clave: c.clave, rol: c.rol });
    } else if (c.accion === "activo") {
      if (Number(c.id) === u.id) throw new Aviso("No puedes desactivar tu propia cuenta.");
      await consultar(`UPDATE usuarios SET activo = $2 WHERE id = $1`, [Number(c.id), Boolean(c.activo)]);
    } else if (c.accion === "restablecer") {
      // El administrador confirma con SU contraseña (por si dejo la computadora abierta). Se crea una contraseña
      // temporal que se muestra una sola vez; el usuario debe cambiarla al entrar y recibe un aviso.
      await confirmarAdmin(u, c.mi_clave);
      await asegurarTablas();
      const [x] = await consultar(`SELECT id, usuario FROM usuarios WHERE id = $1`, [Number(c.id)]);
      if (!x) throw new Aviso("Ese usuario no existe.");
      if (x.id === u.id) throw new Aviso("Para cambiar tu propia contraseña usa «Mi cuenta».");
      const t = temporal();
      await consultar(`UPDATE usuarios SET clave_hash = $2, debe_cambiar_clave = TRUE WHERE id = $1`, [x.id, await cifrarClave(t)]);
      await avisar(
        x.id,
        "clave_restablecida",
        `El administrador «${u.nombre || u.usuario}» restableció la contraseña de tu cuenta y te dio una temporal. ` +
          "Al entrar con ella, el sistema te pedirá crear una nueva.",
        u.usuario
      );
      return Response.json({ ok: true, temporal: t, usuario: x.usuario });
    } else if (c.accion === "correo") {
      // Cambiar el correo de avisos de OTRO usuario tambien exige la contraseña del administrador, y se le avisa
      // al usuario (a su correo anterior y al nuevo)
      await confirmarAdmin(u, c.mi_clave);
      await asegurarTablas();
      const correo = String(c.correo || "").trim().toLowerCase();
      if (correo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo)) throw new Aviso("Ese correo no parece válido.");
      const [antes] = await consultar(`SELECT correo FROM usuarios WHERE id = $1`, [Number(c.id)]);
      if (!antes) throw new Aviso("Ese usuario no existe.");
      await consultar(`UPDATE usuarios SET correo = $2 WHERE id = $1`, [Number(c.id), correo || null]);
      await avisar(Number(c.id), "correo_cambiado",
        `El administrador «${u.nombre || u.usuario}» cambió el correo de avisos de tu cuenta a «${correo || "ninguno"}».`,
        u.usuario, antes.correo);
    } else {
      throw new Aviso("Acción desconocida.");
    }
    return Response.json({ ok: true });
  } catch (e) {
    const msg = /duplicate key/i.test(String(e.message)) ? "Ese usuario ya existe." : mensajeError(e);
    return Response.json({ error: msg }, { status: 400 });
  }
}
