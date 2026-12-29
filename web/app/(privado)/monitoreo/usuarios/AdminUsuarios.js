"use client";

import { useState } from "react";

export default function AdminUsuarios({ lista, yo }) {
  const [msg, setMsg] = useState("");
  const [restablecer, setRestablecer] = useState(null); // usuario al que se le restablece la contraseña
  const [temporal, setTemporal] = useState(null);

  async function pedir(cuerpo) {
    setMsg("");
    const r = await fetch("/api/monitoreo/usuarios", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cuerpo),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) {
      setMsg(d.error || "No se pudo completar.");
      return false;
    }
    window.location.reload();
    return true;
  }

  async function crear(e) {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.currentTarget).entries());
    await pedir({ accion: "crear", ...d });
  }

  async function confirmarRestablecer(e) {
    e.preventDefault();
    setMsg("");
    const miClave = new FormData(e.currentTarget).get("mi_clave");
    const r = await fetch("/api/monitoreo/usuarios", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accion: "restablecer", id: restablecer.id, mi_clave: miClave }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) {
      setMsg(d.error || "No se pudo completar.");
      return;
    }
    setRestablecer(null);
    setTemporal({ usuario: d.usuario, clave: d.temporal });
  }

  async function cambiarCorreo(x) {
    const correo = window.prompt(`Correo de ${x.nombre} para avisos de seguridad (vacío para quitarlo):`, x.correo || "");
    if (correo === null) return;
    const miClave = window.prompt("Para confirmar, escribe TU contraseña de administrador (el usuario recibirá un aviso):");
    if (miClave) await pedir({ accion: "correo", id: x.id, correo, mi_clave: miClave });
  }

  return (
    <>
      <div className="envoltura-tabla">
        <table className="tabla-mon">
          <thead><tr><th>Nombre</th><th>Usuario</th><th>Rol</th><th>Correo (avisos)</th><th>IA propia</th><th>Estado</th><th>Desde</th><th>Último ingreso</th><th>Último uso</th><th>Ingresos (30 días)</th><th></th></tr></thead>
          <tbody>
            {lista.map((x) => (
              <tr key={x.id}>
                <td>{x.nombre}</td><td>{x.usuario}</td><td>{x.rol === "admin" ? "Administrador" : "Editor"}</td>
                <td>
                  {x.correo || "—"}{" "}
                  <button type="button" className="enlace-btn" onClick={() => cambiarCorreo(x)}>cambiar</button>
                </td>
                <td>{x.ia_propia ? "Conectada (privada)" : "—"}</td>
                <td>{x.activo ? "Activo" : "Desactivado"}{x.debe_cambiar_clave ? " · debe cambiar su contraseña" : ""}</td><td>{x.creado}</td>
                <td>{x.ultimo_ingreso || "—"}</td><td>{x.ultimo_uso || "—"}</td><td>{x.ingresos_30}</td>
                <td>
                  <button type="button" className="enlace-btn" onClick={() => { setTemporal(null); setRestablecer(x); }} disabled={x.id === yo} title={x.id === yo ? "Tu propia contraseña se cambia en «Mi cuenta»" : ""}>Restablecer contraseña</button>
                  {x.id !== yo && (
                    <>
                      {" · "}
                      <button type="button" className="enlace-btn" onClick={() => pedir({ accion: "activo", id: x.id, activo: !x.activo })}>
                        {x.activo ? "Desactivar" : "Activar"}
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {restablecer && (
        <form className="panel" onSubmit={confirmarRestablecer}>
          <p>
            Vas a restablecer la contraseña de <strong>{restablecer.nombre}</strong> ({restablecer.usuario}). Se creará una
            contraseña temporal que verás una sola vez; {restablecer.id === yo ? "" : "deberá cambiarla al entrar y "}
            {restablecer.id === yo ? "" : "recibirá un aviso de que lo hiciste."}
          </p>
          <label>
            Para confirmar, escribe TU contraseña de administrador
            <input name="mi_clave" type="password" required autoComplete="current-password" />
          </label>
          <div className="acciones">
            <button className="boton" type="submit">Restablecer</button>
            <button className="boton sec" type="button" onClick={() => setRestablecer(null)}>Cancelar</button>
          </div>
        </form>
      )}
      {temporal && (
        <div className="panel">
          <p>
            Contraseña temporal de <strong>{temporal.usuario}</strong>: <code className="temporal">{temporal.clave}</code>
          </p>
          <p className="sub">Dásela al usuario. No se volverá a mostrar. Al entrar, el sistema le pedirá crear una nueva.</p>
          <button className="boton sec" type="button" onClick={() => window.location.reload()}>Listo</button>
        </div>
      )}
      <h2 className="seccion">Crear usuario</h2>
      <form className="filtros" onSubmit={crear}>
        <label>Nombre<input name="nombre" required /></label>
        <label>Usuario<input name="usuario" required placeholder="Ej.: maria.lopez" /></label>
        <label>Contraseña inicial<input name="clave" type="password" required minLength={8} /></label>
        <label>
          Rol
          <select name="rol" defaultValue="editor">
            <option value="editor">Editor</option>
            <option value="admin">Administrador</option>
          </select>
        </label>
        <div className="acciones"><button className="boton" type="submit">Crear usuario</button></div>
      </form>
      {msg && <p className="ia-aviso">{msg}</p>}
    </>
  );
}
