import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { usuarioActual } from "../../lib/auth";
import { volverSeguro } from "../../lib/volver";
import BotonSalir from "./monitoreo/BotonSalir";
import { avisosSinVer } from "../../lib/privado";

// Todas las paginas del sitio (salvo "Ingresar") exigen haber ingresado con usuario y contraseña.
// (middleware.js ya desvia a quien no tiene cookie de sesion; aqui se verifica la firma y que el usuario
// exista y este activo)
export default async function LayoutPrivado({ children }) {
  let u = null;
  try {
    u = await usuarioActual();
  } catch (e) {
    console.error(e);
    return (
      <main className="contenedor angosto">
        <p className="ia-aviso">El sistema no está disponible en este momento. Intenta de nuevo en unos minutos.</p>
      </main>
    );
  }
  if (!u) redirect(`/ingresar?volver=${encodeURIComponent(volverSeguro((await headers()).get("x-ruta")))}`);
  // Contraseña temporal (la restablecio el administrador): debe crear una nueva antes de seguir
  const ruta = (await headers()).get("x-ruta") || "";
  if (u.debe_cambiar_clave && !ruta.startsWith("/cuenta")) redirect("/cuenta");
  const nuevos = await avisosSinVer(u.id);
  // Barra con el nombre del usuario y el boton "Salir", visible en TODAS las paginas (antes solo
  // aparecia dentro de Herramientas, y un editor no tenia como cerrar su sesion)
  return (
    <>
      <div className="sesion-barra">
        {u.nombre || u.usuario} · <a href="/cuenta">Mi cuenta</a>
        {nuevos > 0 && (
          <a className="aviso-nuevo" href="/cuenta">
            {" "}({nuevos} {nuevos === 1 ? "aviso nuevo" : "avisos nuevos"})
          </a>
        )}{" "}
        · <BotonSalir />
      </div>
      {children}
    </>
  );
}
