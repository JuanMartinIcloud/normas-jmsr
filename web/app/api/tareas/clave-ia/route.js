import { timingSafeEqual } from "node:crypto";
import { consultar } from "../../../../lib/db";
import { claveTareas } from "../../../../lib/busquedas";
import { claveIAde } from "../../../../lib/privado";

export const dynamic = "force-dynamic";

// Solo para la tarea de GitHub que procesa un «Revisar este mes» privado: entrega la clave de Gemini del dueño
// del pedido (la web es la unica que puede descifrarla). Exige la clave de tareas del sistema.
export async function POST(request) {
  const clave = request.headers.get("x-clave-tareas") || "";
  if (!/^[0-9a-f]{48}$/.test(clave)) return Response.json({ error: "No autorizado" }, { status: 401 });
  const buena = Buffer.from(await claveTareas());
  if (buena.length !== 48 || !timingSafeEqual(buena, Buffer.from(clave))) {
    return Response.json({ error: "No autorizado" }, { status: 401 });
  }
  const c = await request.json().catch(() => ({}));
  const [p] = await consultar(
    `SELECT usuario_id FROM area_pedidos WHERE id = $1 AND usuario_id IS NOT NULL AND estado <> 'hecho'`,
    [Number(c.pedido) || 0]
  );
  if (!p) return Response.json({ error: "Pedido no encontrado" }, { status: 404 });
  return Response.json({ clave: (await claveIAde({ id: p.usuario_id })) || "" });
}
