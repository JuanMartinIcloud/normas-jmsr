"use client";

import { useState } from "react";

async function pedir(cuerpo) {
  const r = await fetch("/api/cuenta", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cuerpo),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(d.error || "No se pudo completar.");
  return d;
}

export default function Cuenta({ correo, ia, cifrado, debeCambiar, avisos }) {
  const [msg, setMsg] = useState({});
  const [ocupado, setOcupado] = useState("");


  async function enviar(seccion, cuerpo, recargar = true) {
    setMsg({});
    setOcupado(seccion);
    try {
      await pedir(cuerpo);
      if (recargar) window.location.href = seccion === "clave" && debeCambiar ? "/" : "/cuenta";
      else setMsg({ [seccion]: "Listo." });
    } catch (e) {
      setMsg({ [seccion]: e.message });
    } finally {
      setOcupado("");
    }
  }

  return (
    <>
      <section className="panel">
        <h2>Contraseña</h2>
        <form
          className="filtros"
          onSubmit={(e) => {
            e.preventDefault();
            const d = Object.fromEntries(new FormData(e.currentTarget).entries());
            if (d.nueva !== d.repetir) return setMsg({ clave: "Las dos contraseñas nuevas no coinciden." });
            enviar("clave", { accion: "clave", actual: d.actual, nueva: d.nueva });
          }}
        >
          <label>{debeCambiar ? "Contraseña temporal" : "Contraseña actual"}<input name="actual" type="password" required autoComplete="current-password" /></label>
          <label>Contraseña nueva (mínimo 8)<input name="nueva" type="password" required minLength={8} autoComplete="new-password" /></label>
          <label>Repite la nueva<input name="repetir" type="password" required minLength={8} autoComplete="new-password" /></label>
          <div className="acciones"><button className="boton" type="submit" disabled={ocupado === "clave"}>Cambiar contraseña</button></div>
        </form>
        {msg.clave && <p className="ia-aviso">{msg.clave}</p>}
      </section>

      {!debeCambiar && (
        <>
          <section className="panel">
            <h2>Correo para avisos de seguridad</h2>
            <p className="sub">Si alguien restablece tu contraseña o entra a tu cuenta desde un equipo nuevo, te llega un aviso a este correo (y siempre aquí, abajo).</p>
            <form
              className="filtros"
              onSubmit={(e) => {
                e.preventDefault();
                enviar("correo", { accion: "correo", correo: new FormData(e.currentTarget).get("correo") });
              }}
            >
              <label className="ancho">Correo<input name="correo" type="email" defaultValue={correo} placeholder="tu@correo.com" /></label>
              <div className="acciones"><button className="boton" type="submit" disabled={ocupado === "correo"}>Guardar correo</button></div>
            </form>
            {msg.correo && <p className="ia-aviso">{msg.correo}</p>}
          </section>

          <section className="panel">
            <h2>Mi IA (Gemini)</h2>
            {ia ? (
              <p>
                <strong>Conectada:</strong> estás usando tu propia clave de Gemini (termina en «…{ia.ultimos4}», desde el {ia.desde}).
              </p>
            ) : (
              <p>Estás usando la IA gratuita del sistema.</p>
            )}
            <p className="sub">
              Si conectas tu propia clave de API de Gemini (de pago), las funciones de IA que uses en la web (búsqueda con IA,
              resumir resultados, unir documentos) usarán tu clave: más rápidas y sin los límites del plan gratuito. Lo que se
              procese con tu clave se guarda <strong>cifrado y solo lo ves tú</strong>: ni otros usuarios ni el administrador lo
              ven en la web. Tu clave tampoco se vuelve a mostrar nunca (solo sus 4 últimos caracteres). Google te cobra a ti
              lo que uses; puedes quitarla aquí cuando quieras, o anularla en Google.
            </p>
            {!cifrado ? (
              <p className="ia-aviso">Todavía no está activada la llave de cifrado del sistema. Pídele al administrador que la active.</p>
            ) : (
              <form
                className="filtros"
                onSubmit={(e) => {
                  e.preventDefault();
                  enviar("ia", { accion: "ia_conectar", clave: new FormData(e.currentTarget).get("clave") });
                }}
              >
                <label className="ancho">
                  {ia ? "Cambiar por otra clave" : "Pega aquí tu clave de API de Gemini"}
                  <input name="clave" type="password" required autoComplete="off" placeholder="Se crea en aistudio.google.com → Get API key" />
                </label>
                <div className="acciones">
                  <button className="boton" type="submit" disabled={ocupado === "ia"}>{ocupado === "ia" ? "Comprobando con Google…" : "Conectar mi clave"}</button>
                  {ia && (
                    <button className="boton sec" type="button" onClick={() => enviar("ia", { accion: "ia_quitar" })}>
                      Quitar mi clave
                    </button>
                  )}
                </div>
              </form>
            )}
            {msg.ia && <p className="ia-aviso">{msg.ia}</p>}
          </section>
        </>
      )}

      <section className="panel">
        <h2>Historial de seguridad</h2>
        <p className="sub">Cada vez que alguien restablece tu contraseña, cambia tu correo de avisos, conecta o quita tu IA, o entra a tu cuenta desde un equipo nuevo, queda anotado aquí.</p>
        {avisos.some((a) => !a.visto) && (
          <p>
            <button className="boton sec" type="button" onClick={() => enviar("vistos", { accion: "vistos" })}>
              Ya los revisé (marcar como vistos)
            </button>
          </p>
        )}
        {avisos.length === 0 ? (
          <p className="sub">Sin avisos.</p>
        ) : (
          <ul className="avisos">
            {avisos.map((a) => (
              <li key={a.id} className={a.visto ? "" : "nuevo"}>
                <span className="fecha">{a.fecha}</span> {a.detalle}
                {a.por && <span className="sub"> (por «{a.por}»)</span>}
                {a.correo && <span className="sub"> · correo: {a.correo}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
