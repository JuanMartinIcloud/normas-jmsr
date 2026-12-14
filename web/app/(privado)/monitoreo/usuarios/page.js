import { redirect } from "next/navigation";
import { usuarioActual, exigirUsuario } from "../../../../lib/auth";
import { consultar } from "../../../../lib/db";
import AdminUsuarios from "./AdminUsuarios";

export const metadata = { title: "Usuarios · Monitoreo empresarial" };

export default async function Usuarios() {
  await exigirUsuario();
  const u = await usuarioActual();
  if (!u || u.rol !== "admin") redirect("/monitoreo");
  // ultimo_uso e ingresos los crea el registro de uso de lib/auth.js (ya existen: esta pagina exige sesion)
  const lista = await consultar(
    `SELECT id, usuario, nombre, rol, activo, creado_en::date::text AS creado,
            to_char(ultimo_uso AT TIME ZONE 'America/Lima', 'DD/MM/YYYY HH24:MI') AS ultimo_uso,
            (SELECT to_char(max(i.creado_en) AT TIME ZONE 'America/Lima', 'DD/MM/YYYY HH24:MI')
               FROM ingresos i WHERE i.usuario_id = usuarios.id) AS ultimo_ingreso,
            (SELECT count(*) FROM ingresos i WHERE i.usuario_id = usuarios.id
                AND i.creado_en > now() - interval '30 days')::int AS ingresos_30
     FROM usuarios ORDER BY creado_en`
  );
  return (
    <>
      <h1>Usuarios</h1>
      <p className="sub">Quienes pueden entrar al sistema (buscador y monitoreo). Los editores pueden quitar ítems y aprobar o enviar el informe; el administrador además gestiona usuarios y destinatarios.</p>
      <AdminUsuarios lista={lista} yo={u.id} />
    </>
  );
}
