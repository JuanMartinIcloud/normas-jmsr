import { nombreNorma } from "../lib/derogaciones";

// Recuadro bajo cada norma: quien la derogo o modifico (que articulos, por que y con que frase) y a quien deroga o
// modifica ella.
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

function buscar(tipo, numero) {
  return `/?q=${encodeURIComponent(numero || "")}&tipo=${encodeURIComponent(tipo || "")}`;
}

function Detalle({ d }) {
  const modif = d.alcance === "modificacion";
  return (
    <>
      {d.motivo && <div className="derog-det">Motivo: {d.motivo}</div>}
      {d.reemplazo && <div className="derog-det">{modif ? "Qué cambió" : "La reemplaza"}: {d.reemplazo}</div>}
      {d.cita && <div className="derog-cita">«{d.cita}»</div>}
    </>
  );
}

function Lista({ titulo, filas, clase }) {
  if (!filas.length) return null;
  return (
    <div className={`derog ${clase}`}>
      <strong>{titulo}</strong>
      <ul>
        {filas.map((d, i) => (
          <li key={i}>
            {d.alcance === "total" ? "Toda la norma" : d.articulos || "Una parte"}: {d.accion || ""} por{" "}
            <a href={buscar(d.n_tipo, d.n_numero)}>{nombreNorma(d.n_tipo, d.n_numero)}</a> (publicada el {fechaCorta(d.n_fecha)})
            <Enlace url={d.n_url} pdf={d.n_pdf} />
            <Detalle d={d} />
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function Derogacion({ derogadaPor = [], deroga = [] }) {
  if (!derogadaPor.length && !deroga.length) return null;
  const totales = derogadaPor.filter((d) => d.alcance === "total");
  const parciales = derogadaPor.filter((d) => d.alcance === "parcial");
  const modificaciones = derogadaPor.filter((d) => d.alcance === "modificacion");
  return (
    <>
      <Lista titulo="Derogada" filas={totales} clase="total" />
      <Lista titulo="Derogada en parte" filas={parciales} clase="parcial" />
      <Lista titulo="Modificada" filas={modificaciones} clase="modif" />
      {deroga.length > 0 && (
        <div className="derog info">
          <strong>Esta norma deroga o modifica</strong>
          <ul>
            {deroga.map((d, i) => (
              <li key={`d${i}`}>
                {d.derogada_id ? (
                  <a href={buscar(d.x_tipo, d.x_numero)}>{nombreNorma(d.x_tipo, d.x_numero)}</a>
                ) : (
                  <span>{d.derogada_cita}</span>
                )}
                {d.derogada_id && d.x_fecha && <> (publicada el {fechaCorta(d.x_fecha)})</>}
                {!d.derogada_id && <span className="derog-nota"> (no está en el sistema)</span>}
                {" — "}
                {d.alcance === "modificacion"
                  ? `la modifica: ${d.articulos || "algunas disposiciones"}`
                  : d.alcance === "parcial"
                  ? `la deroga en parte: ${d.articulos || "algunas disposiciones"}`
                  : "la deroga toda"}
                <Detalle d={d} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
