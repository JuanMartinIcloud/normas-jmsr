import { Aviso, mensajeError } from "../../../lib/errores";
import { usuarioActual } from "../../../lib/auth";
import { guardarClaveIA, quitarClaveIA } from "../../../lib/privado";

export const dynamic = "force-dynamic";

// «Mi IA»: cada usuario conecta o quita su propia clave de Gemini
export async function POST(request) {
  const u = await usuarioActual();
  if (!u) return Response.json({ error: "Ingresa con tu usuario.", ingresar: true }, { status: 401 });
  const c = await request.json().catch(() => ({}));
  try {
    if (c.accion === "ia_conectar") await guardarClaveIA(u.id, c.clave);
    else if (c.accion === "ia_quitar") await quitarClaveIA(u.id);
    else throw new Aviso("Acción desconocida.");
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: mensajeError(e) }, { status: 400 });
  }
}
