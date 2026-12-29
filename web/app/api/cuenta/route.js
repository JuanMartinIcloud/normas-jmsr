import { Aviso, mensajeError } from "../../../lib/errores";
import { usuarioActual, verificarUsuario, cifrarClave, iniciarSesion, bloqueado, anotarFallo, limpiarFallos } from "../../../lib/auth";
import { consultar } from "../../../lib/db";
import { asegurarTablas, guardarClaveIA, quitarClaveIA, marcarVistos, avisar } from "../../../lib/privado";


export const dynamic = "force-dynamic";

// «Mi cuenta»: cada usuario cambia su contraseña y su correo, conecta o quita su clave de IA y ve sus avisos
export async function POST(request) {
  const u = await usuarioActual();
  if (!u) return Response.json({ error: "Ingresa con tu usuario.", ingresar: true }, { status: 401 });
  const c = await request.json().catch(() => ({}));
  try {
    await asegurarTablas();
    if (c.accion === "clave") {
      // Mismo limite de intentos que al ingresar (10 fallos en 15 minutos)
      const claves = [`usuario:${u.usuario}`];
      if (await bloqueado(claves)) throw new Aviso("Demasiados intentos fallidos. Espera 15 minutos e intenta de nuevo.");
      if (!(await verificarUsuario(u.usuario, String(c.actual || "").slice(0, 200)))) {
        await anotarFallo(claves);
        throw new Aviso("La contraseña actual no es correcta.");
      }
      await limpiarFallos(claves);
      const nueva = String(c.nueva || "");
      if (nueva.length < 8) throw new Aviso("La contraseña nueva debe tener al menos 8 caracteres.");
      if (nueva === String(c.actual || "")) throw new Aviso("La contraseña nueva debe ser distinta de la actual.");
      await consultar(`UPDATE usuarios SET clave_hash = $2, debe_cambiar_clave = FALSE WHERE id = $1`, [u.id, await cifrarClave(nueva)]);
      await iniciarSesion(u); // la sesion anterior deja de valer al cambiar la contraseña: se abre una nueva
      await avisar(u.id, "clave_cambiada", "Se cambió la contraseña de tu cuenta.", u.usuario);
    } else if (c.accion === "correo") {
      const correo = String(c.correo || "").trim().toLowerCase();
      if (correo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo)) throw new Aviso("Ese correo no parece válido.");
      const [antes] = await consultar(`SELECT correo FROM usuarios WHERE id = $1`, [u.id]);
      await consultar(`UPDATE usuarios SET correo = $2 WHERE id = $1`, [u.id, correo || null]);
      // Se avisa tambien al correo anterior (por si no fuiste tu quien lo cambio)
      await avisar(u.id, "correo_cambiado", `Se cambió el correo de avisos de tu cuenta a «${correo || "ninguno"}».`, u.usuario, antes && antes.correo);
    } else if (c.accion === "ia_conectar") {
      await guardarClaveIA(u.id, c.clave);
      await avisar(u.id, "ia_conectada", "Se conectó una clave de IA (Gemini) a tu cuenta.", u.usuario);
    } else if (c.accion === "ia_quitar") {
      await quitarClaveIA(u.id);
      await avisar(u.id, "ia_quitada", "Se quitó la clave de IA (Gemini) de tu cuenta.", u.usuario);
    } else if (c.accion === "vistos") {
      await marcarVistos(u.id);
    } else {
      throw new Aviso("Acción desconocida.");
    }
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: mensajeError(e) }, { status: 400 });
  }
}
