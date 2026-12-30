"use client";

import { useState } from "react";

export default function Cuenta({ ia, cifrado }) {
  const [msg, setMsg] = useState("");
  const [ocupado, setOcupado] = useState(false);

  async function enviar(cuerpo) {
    setMsg("");
    setOcupado(true);
    try {
      const r = await fetch("/api/cuenta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.error) throw new Error(d.error || "No se pudo completar.");
      window.location.reload();
    } catch (e) {
      setMsg(e.message);
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section className="panel">
      {ia ? (
        <p>
          <strong>Conectada:</strong> estás usando tu propia clave de Gemini (termina en «…{ia.ultimos4}», desde el {ia.desde}).
        </p>
      ) : (
        <p>Estás usando la IA gratuita del sistema.</p>
      )}
      <p className="sub">
        Si pegas aquí tu propia clave de Gemini (de pago), la IA de la web usará tu clave: búsqueda con IA, resumir
        resultados, unir documentos y «Revisar este mes». Lo que se procese con tu clave solo lo ves tú, entrando con tu
        usuario. Tu clave no se vuelve a mostrar (solo sus 4 últimos caracteres). Google te cobra a ti lo que uses.
      </p>
      {!cifrado ? (
        <p className="ia-aviso">Todavía no está activada la llave de cifrado del sistema. Avísale al administrador.</p>
      ) : (
        <form
          className="filtros"
          onSubmit={(e) => {
            e.preventDefault();
            enviar({ accion: "ia_conectar", clave: new FormData(e.currentTarget).get("clave") });
          }}
        >
          <label className="ancho">
            {ia ? "Cambiar por otra clave" : "Pega aquí tu clave de Gemini"}
            <input name="clave" type="password" required autoComplete="off" placeholder="Se crea en aistudio.google.com → Get API key" />
          </label>
          <div className="acciones">
            <button className="boton" type="submit" disabled={ocupado}>{ocupado ? "Comprobando con Google…" : "Conectar mi clave"}</button>
            {ia && (
              <button className="boton sec" type="button" disabled={ocupado} onClick={() => enviar({ accion: "ia_quitar" })}>
                Quitar mi clave
              </button>
            )}
          </div>
        </form>
      )}
      {msg && <p className="ia-aviso">{msg}</p>}
    </section>
  );
}
