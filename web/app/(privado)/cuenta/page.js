import { exigirUsuario } from "../../../lib/auth";
import { consultar } from "../../../lib/db";
import { asegurarTablas, avisosDe, estadoIA, cifradoDisponible, fechaHoraLima } from "../../../lib/privado";
import Cuenta from "./Cuenta";

export const dynamic = "force-dynamic";
export const metadata = { title: "Mi cuenta" };

export default async function MiCuenta() {
  const u = await exigirUsuario();
  await asegurarTablas();
  const [[datos], ia, avisos] = await Promise.all([
    consultar(`SELECT correo FROM usuarios WHERE id = $1`, [u.id]),
    estadoIA(u.id),
    avisosDe(u.id),
  ]);
  return (
    <main className="contenedor angosto-medio">
      <h1>Mi cuenta</h1>
      <p className="sub">{u.nombre} · usuario «{u.usuario}»</p>
      {u.debe_cambiar_clave && (
        <p className="ia-aviso">
          <strong>Estás usando una contraseña temporal.</strong> Crea una nueva para seguir usando el sistema.
        </p>
      )}
      <Cuenta
        correo={datos?.correo || ""}
        ia={ia ? { ultimos4: ia.ultimos4, desde: fechaHoraLima(ia.desde) } : null}
        cifrado={cifradoDisponible()}
        debeCambiar={Boolean(u.debe_cambiar_clave)}
        avisos={avisos.map((a) => ({
          id: String(a.id),
          fecha: fechaHoraLima(a.creado_en),
          detalle: a.detalle,
          por: a.por_usuario,
          visto: a.visto,
          correo: a.correo,
        }))}
      />
    </main>
  );
}
