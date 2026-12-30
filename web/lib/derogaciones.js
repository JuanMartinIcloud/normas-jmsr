import { ejecutarGuardado as consultarGuardado } from "./bases";

// Normas derogadas (las detecta src/derogaciones.py cada madrugada). No es fuente oficial: la pagina lo avisa.

// Opciones del filtro «Vigencia» (parametro v de la direccion)
export const VIGENCIAS = [
  { valor: "", texto: "Todas" },
  { valor: "vigentes", texto: "Vigentes (sin derogación detectada)" },
  { valor: "derogadas", texto: "Derogadas totalmente" },
  { valor: "parcial", texto: "Derogadas en parte" },
  { valor: "modificadas", texto: "Modificadas" },
  { valor: "derogan", texto: "Normas que derogan o modifican a otras" },
];

// Condicion para el WHERE de las normas (la tabla normas va sin alias)
export function condicionVigencia(v) {
  const total = `EXISTS (SELECT 1 FROM derogaciones d WHERE d.derogada_id = normas.id AND d.alcance = 'total')`;
  const parcial = `EXISTS (SELECT 1 FROM derogaciones d WHERE d.derogada_id = normas.id AND d.alcance = 'parcial')`;
  if (v === "vigentes") return `NOT ${total}`;
  if (v === "derogadas") return total;
  if (v === "parcial") return `${parcial} AND NOT ${total}`;
  if (v === "modificadas") return `EXISTS (SELECT 1 FROM derogaciones d WHERE d.derogada_id = normas.id AND d.alcance = 'modificacion')`;
  if (v === "derogan") return `EXISTS (SELECT 1 FROM derogaciones d WHERE d.norma_id = normas.id)`;
  return "";
}

// Para las normas mostradas: quien las derogo o modifico y a quien derogan o modifican ellas.
// { derogadaPor: {id: []}, deroga: {id: []} } (alcance: total | parcial | modificacion)
export async function derogacionesDe(ids) {
  const salida = { derogadaPor: {}, deroga: {} };
  const lista = (ids || []).map(Number).filter(Boolean);
  if (!lista.length) return salida;
  let filas = [];
  try {
    filas = await consultarGuardado(
      `SELECT d.norma_id::text AS norma_id, d.derogada_id::text AS derogada_id, d.alcance, d.articulos, d.accion,
              d.reemplazo, d.motivo, d.cita, d.derogada_cita,
              n.tipo AS n_tipo, n.numero AS n_numero, n.fecha::text AS n_fecha, n.url_detalle AS n_url, n.url_pdf AS n_pdf,
              x.tipo AS x_tipo, x.numero AS x_numero, x.fecha::text AS x_fecha, x.url_detalle AS x_url, x.url_pdf AS x_pdf
       FROM derogaciones d
       JOIN normas n ON n.id = d.norma_id
       LEFT JOIN normas x ON x.id = d.derogada_id
       WHERE d.derogada_id = ANY($1::bigint[]) OR d.norma_id = ANY($1::bigint[])
       ORDER BY n.fecha DESC, d.id`,
      [lista]
    );
  } catch (e) {
    return salida; // si la tabla todavia no existe o falla, la pagina sigue sin este dato
  }
  const ids2 = new Set(lista.map(String));
  for (const f of filas) {
    if (f.derogada_id && ids2.has(f.derogada_id)) (salida.derogadaPor[f.derogada_id] ||= []).push(f);
    if (ids2.has(f.norma_id)) (salida.deroga[f.norma_id] ||= []).push(f);
  }
  return salida;
}

// Avance de la revision (para el aviso junto al filtro)
export async function avanceDerogaciones() {
  try {
    const [f] = await consultarGuardado(
      `SELECT (SELECT count(*) FROM derogacion_revision)::int AS revisadas,
              (SELECT min(fecha)::text FROM derogacion_revision) AS desde,
              (SELECT count(*) FROM derogaciones)::int AS derogaciones`,
      [],
      "catalogos"
    );
    return f;
  } catch (e) {
    return null;
  }
}

export function nombreNorma(tipo, numero) {
  return [tipo, numero].filter(Boolean).join(" N° ");
}
