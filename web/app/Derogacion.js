import { nombreNorma } from "../lib/derogaciones";

// Recuadro bajo cada norma: quien la derogo (y que articulos, por que y con que frase) y a quien deroga ella.
function fechaCorta(f) {
  return f ? f.split("-").reverse().join("/") : "";
}

function Enlace({ url, pdf }) {
  if (!url && !pdf) return null;
  return (
    <>
      {" "}
      {url && <a href={url} target="_blank" rel="noopener noreferrer">Ver</a>}
      {url && pdf && " · "}
      {pdf && <a href={pdf} target="_blank" rel="noopener noreferrer">PDF</a>}
    </>
  );
}

export default function Derogacion({ derogadaPor = [], deroga = [] }) {
  if (!derogadaPor.length && !deroga.length) return null;
  const total = derogadaPor.some((d) => d.alcance === "total");
  return (
    <div className={`derog ${total ? "total" : derogadaPor.length ? "parcial" : "info"}`}>
      {derogadaPor.length > 0 && (
        <>
          <strong>{total ? "Derogada" : "Derogada en parte"}</strong>
          <ul>
            {derogadaPor.map((d, i) => (
              <li key={`p${i}`}>
                {d.alcance === "parcial" ? `${d.articulos || "Una parte"}: ` : "Toda la norma: "}
                {d.accion || "derogada"} por{" "}
                <a href={`/?q=${encodeURIComponent(d.n_numero || "")}&tipo=${encodeURIComponent(d.n_tipo || "")}`}>
                  {nombreNorma(d.n_tipo, d.n_numero)}
                </a>{" "}
                (publicada el {fechaCorta(d.n_fecha)})
                <Enlace url={d.n_url} pdf={d.n_pdf} />
                {d.motivo && <div className="derog-det">Motivo: {d.motivo}</div>}
                {d.reemplazo && <div className="derog-det">La reemplaza: {d.reemplazo}</div>}
                {d.cita && <div className="derog-cita">«{d.cita}»</div>}
              </li>
            ))}
          </ul>
        </>
      )}
      {deroga.length > 0 && (
        <>
          <strong>Esta norma deroga</strong>
          <ul>
            {deroga.map((d, i) => (
              <li key={`d${i}`}>
                {d.derogada_id ? (
                  <a href={`/?q=${encodeURIComponent(d.x_numero || "")}&tipo=${encodeURIComponent(d.x_tipo || "")}`}>
                    {nombreNorma(d.x_tipo, d.x_numero)}
                  </a>
                ) : (
                  <span>{d.derogada_cita}</span>
                )}
                {d.derogada_id && d.x_fecha && <> (publicada el {fechaCorta(d.x_fecha)})</>}
                {!d.derogada_id && <span className="derog-nota"> (no está en el sistema)</span>}
                {" — "}
                {d.alcance === "parcial" ? `en parte: ${d.articulos || "algunas disposiciones"}` : "toda la norma"}
                {d.motivo && <div className="derog-det">Motivo: {d.motivo}</div>}
                {d.reemplazo && <div className="derog-det">La reemplaza: {d.reemplazo}</div>}
                {d.cita && <div className="derog-cita">«{d.cita}»</div>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
