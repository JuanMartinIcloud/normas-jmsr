import { redirect } from "next/navigation";
import { usuarioActual, exigirUsuario } from "../../../../lib/auth";
import { consultar } from "../../../../lib/db";
import AdminUsuarios from "./AdminUsuarios";
import { asegurarTablas } from "../../../../lib/privado";
import { correoConfigurado } from "../../../../lib/correo";

export const metadata = { title: "Usuarios · Monitoreo empresarial" };

export default async function Usuarios() {
  await exigirUsuario();
  const u = await usuarioActual();
  if (!u || u.rol !== "admin") redirect("/monitoreo");
  await asegurarTablas(); // columnas correo y debe_cambiar_clave, tabla ia_claves
  // ultimo_uso e ingresos los crea el registro de uso de lib/auth.js (ya existen: esta pagina exige sesion)
  const lista = await consultar(
    `SELECT id, usuario, nombre, rol, activo, creado_en::date::text AS creado, correo, debe_cambiar_clave,
            EXISTS (SELECT 1 FROM ia_claves k WHERE k.usuario_id = usuarios.id) AS ia_propia,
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
      <p className="sub">
        La contraseña de un usuario no se puede ver: si la olvida, usa «Restablecer contraseña». Se crea una temporal que
        el usuario debe cambiar al entrar, y él recibe un aviso. Si un usuario conectó su propia IA, lo que procesa con
        ella es privado: tampoco se ve aquí.
      </p>
      {!correoConfigurado() && (
        <p className="ia-aviso">El envío de correos no está configurado en el sistema: los avisos de seguridad se mostrarán solo dentro de la web.</p>
      )}
      <AdminUsuarios lista={lista} yo={u.id} />
    </>
  );
}
