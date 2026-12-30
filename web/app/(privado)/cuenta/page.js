import { exigirUsuario } from "../../../lib/auth";
import { estadoIA, cifradoDisponible, fechaHoraLima } from "../../../lib/privado";
import Cuenta from "./Cuenta";

export const dynamic = "force-dynamic";
export const metadata = { title: "Mi IA" };

export default async function MiIA() {
  const u = await exigirUsuario();
  const ia = await estadoIA(u.id);
  return (
    <main className="contenedor angosto-medio">
      <h1>Mi IA</h1>
      <p className="sub">{u.nombre} · usuario «{u.usuario}»</p>
      <Cuenta ia={ia ? { ultimos4: ia.ultimos4, desde: fechaHoraLima(ia.desde) } : null} cifrado={cifradoDisponible()} />
    </main>
  );
}
