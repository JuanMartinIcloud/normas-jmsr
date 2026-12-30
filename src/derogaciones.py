"""Normas derogadas y modificadas: que norma deroga o modifica a cual, si es total o parcial, que articulos y por que.

Como funciona (de la norma mas reciente a la mas antigua, hasta 2015):
1. Se buscan, en el texto completo de cada norma (o en su sumilla si no tiene texto), frases como «Derógase»,
   «Abrógase» o «Déjese sin efecto». Esa busqueda la hace la base de datos y solo devuelve esos pasajes.
2. La IA lee esos pasajes (varias normas por consulta) y anota que normas ANTERIORES deroga, si es total o
   parcial, que articulos, que la reemplaza, el motivo y la frase literal.
3. Cada norma derogada se busca en el sistema por su tipo y numero, y queda enlazada a la que la derogo.

Limites (la web los muestra): no detecta derogaciones tacitas (sin una frase expresa), ni las de normas
que no estan en el sistema; no es fuente oficial (confirmar en el SPIJ del Ministerio de Justicia).

    python src/derogaciones.py contar                         # cuantas normas faltan y cuantas mencionan derogaciones (sin IA)
    python src/derogaciones.py prueba 2026-11-01 2026-11-30   # procesa ese rango y muestra lo encontrado
    python src/derogaciones.py diario --max-consultas 200 --max-minutos 120
"""
import argparse
import os
import re
import time
import unicodedata
from datetime import date, timedelta

import psycopg2
from psycopg2.extras import execute_values

import bases
import db
import gemini

# Frases que indican una derogacion o una modificacion (para la base de datos, sin distinguir mayusculas)
# Modificacion: el verbo seguido de lo que se modifica (articulo, numeral, anexo, la norma...). Asi no entran las
# «modificaciones presupuestarias» ni «modificar el presupuesto», que son la mayoria de las normas y no cambian
# el texto de otra norma.
_MOD = (r"(modif[ií]c|sustit[uú]y|incorp[oó]r)[a-záéíóú]*\s+(el|los|la|las|un|una|al|a\s+la)?\s*"
        r"(art[ií]c|numeral|literal|inciso|anexo|disposici|p[aá]rrafo|cap[ií]tulo|t[ií]tulo|secci[oó]n|cuadro|"
        r"reglamento|texto|resoluci|decreto|ley|ordenanza|directiva|norma)")
PATRON_SQL = r"der[oóÓ]g|abrog|sin\s+efecto|" + _MOD
PATRON = re.compile(r"der[oó]g|abrog|sin\s+efecto|" + _MOD, re.I)
LOTE_LECTURA = 300      # normas que se leen de la base por vuelta
LOTE_IA = 10            # normas por consulta a la IA
MAX_EXTRACTO = 3000     # caracteres de pasajes por norma que se envian a la IA
ESPERA_TEXTO = 15       # dias: una norma reciente sin texto completo todavia espera al indexado
# Modelos: los Lite menos usados primero (el monitoreo por areas usa sobre todo los otros dos)
MODELOS = list(dict.fromkeys(gemini.LITE[2:] + gemini.LITE[:2] + gemini.RESERVA))
if os.getenv("DEROG_MODELOS", "").strip():
    MODELOS = [m.strip() for m in os.environ["DEROG_MODELOS"].split(",") if m.strip()]


class SinRespuesta(Exception):
    """La IA no respondio (cupo del dia agotado o saturada): se sigue en la proxima ejecucion."""


_conn = [None]


def conexion():
    """Conexion a la base principal, comprobada: si se corto (la tarea espera mucho a la IA), se abre otra."""
    c = _conn[0]
    if c is not None and not c.closed:
        try:
            with c.cursor() as cur:
                cur.execute("SELECT 1")
            c.commit()
            return c
        except psycopg2.Error:
            try:
                c.close()
            except psycopg2.Error:
                pass
    _conn[0] = db.conectar()
    return _conn[0]


def limpio(v):
    """La base de datos no acepta el caracter NUL (0x00)."""
    return v.replace("\x00", "").strip() if isinstance(v, str) else v


def sin_tildes(s):
    s = unicodedata.normalize("NFD", s or "")
    return "".join(c for c in s if unicodedata.category(c) != "Mn")


# --------------------------------------------------------------------------- lectura

def pendientes(conn, limite, desde=None, hasta=None):
    cond, params = ["NOT EXISTS (SELECT 1 FROM derogacion_revision r WHERE r.norma_id = n.id)"], []
    if desde:
        cond.append("n.fecha >= %s")
        params.append(desde)
    if hasta:
        cond.append("n.fecha <= %s")
        params.append(hasta)
    with conn.cursor() as cur:
        cur.execute(f"""SELECT n.id, n.fecha, n.tipo, n.numero, n.entidad, n.sumilla, n.hash_unico
                        FROM normas n WHERE {' AND '.join(cond)}
                        ORDER BY n.fecha DESC, n.id DESC LIMIT %s""", params + [limite])
        return cur.fetchall()


def extractos(claves):
    """{clave: (estado, pasajes o None)} desde las bases de texto. Solo viajan los pasajes con derogaciones."""
    salida = {}
    if not claves:
        return salida
    for _, url in bases.bases_texto():
        try:
            c = psycopg2.connect(url, connect_timeout=60)
            cur = c.cursor()
            # Pasajes: hasta 8 apariciones de la frase, 350 caracteres antes y 650 despues de cada una
            cur.execute("""SELECT d.clave, d.estado,
                                  CASE WHEN d.estado = 'ok' AND d.texto ~* %(p)s THEN
                                       left((SELECT string_agg(substring(d.texto FROM greatest(1, x.pos - 350) FOR 1000), ' (...) '
                                                               ORDER BY x.pos)
                                             FROM (SELECT regexp_instr(d.texto, %(p)s, 1, k, 0, 'i') AS pos
                                                   FROM generate_series(1, 8) k) x
                                             WHERE x.pos > 0), %(max)s) END
                           FROM documentos d WHERE d.tipo = 'N' AND d.clave = ANY(%(k)s)""",
                        {"p": PATRON_SQL, "max": MAX_EXTRACTO, "k": list(claves)})
            for k, estado, pasajes in cur.fetchall():
                if k not in salida or salida[k][0] != "ok":
                    salida[k] = (estado, pasajes)
            c.close()
        except psycopg2.Error as e:
            print(f"  base de texto no disponible: {str(e)[:120]}")
    return salida


def clasificar(filas, hoy):
    """Separa: (candidatas [(fila, pasajes, lectura)], revisadas_sin_derogacion [(fila, lectura)], ids en espera)."""
    textos = extractos([f[6] for f in filas])
    candidatas, sin, espera = [], [], []
    for f in filas:
        estado, pasajes = textos.get(f[6], (None, None))
        sumilla = f[5] or ""
        if estado == "ok":
            if pasajes or PATRON.search(sumilla):
                candidatas.append((f, pasajes or "", "texto completo"))
            else:
                sin.append((f, "texto completo"))
            continue
        if estado is None and (hoy - f[1]).days < ESPERA_TEXTO:
            espera.append(f[0])   # todavia no tiene texto completo: se revisa cuando lo tenga
            continue
        if PATRON.search(sumilla):
            candidatas.append((f, "", "sumilla"))
        else:
            sin.append((f, "sumilla"))
    return candidatas, sin, espera


# --------------------------------------------------------------------------- IA

INSTR = """Eres un abogado peruano experto en normas legales. Recibes varias normas publicadas en El Peruano, cada una
con su sumilla y pasajes de su texto donde aparecen palabras como «deróguese», «abróguese», «déjese sin efecto»,
«modifíquese», «sustitúyase» o «incorpórese».
Para CADA norma, indica que normas ANTERIORES deroga, abroga o deja sin efecto (total o parcialmente) y cuales
MODIFICA (cambia, sustituye o le agrega articulos, numerales, literales, disposiciones o anexos).

Reglas:
- Solo normas identificadas por su tipo y numero (ej. Decreto Supremo N° 012-2019-EM) o por su nombre propio
  (ej. Codigo Procesal Civil, Ley General de Mineria). IGNORA las formulas genericas como «deróganse las normas
  que se opongan a la presente».
- Cuenta tambien cuando se deja sin efecto una resolucion (o parte de ella), aunque sea administrativa, si la
  nombra con tipo y numero. NO cuentes cuando solo se da por concluida una designacion o encargatura sin dejar
  sin efecto la resolucion, ni cuando se la cita como antecedente o base legal (Visto, Considerando).
- MODIFICACIONES: cuenta cuando la norma cambia el TEXTO de otra norma identificada (modifica, sustituye o
  incorpora articulos, numerales, literales, disposiciones o anexos). NO cuentes las modificaciones del presupuesto
  («modificación presupuestaria», «modifícase el Presupuesto Institucional»), ni de cuadros de personal, ni de
  contratos, ni cuando solo se menciona que una norma fue modificada antes («modificado por...»).
- efecto: "deroga" (deroga, abroga o deja sin efecto) o "modifica".
- alcance: si deroga: "total" si deja sin efecto toda la norma; "parcial" si solo algunos articulos, numerales,
  literales, disposiciones o anexos. Si modifica: "parcial".
- articulos: que articulos, numerales, disposiciones o anexos deroga o modifica (ej. "Artículos 5 y 7; Anexo II").
  Vacio si deroga toda la norma.
- accion: la palabra que usa la norma: "deroga", "abroga", "deja sin efecto", "modifica", "sustituye" o "incorpora".
- reemplazo: si deroga, que la reemplaza segun el texto (ej. "el nuevo Reglamento aprobado por el artículo 1 de esta
  norma"); si modifica, en pocas palabras QUE cambio (ej. "se amplía el plazo de 30 a 60 días"). Vacio si no se sabe.
- motivo: una frase breve y clara de por que (ej. "se aprueba un nuevo reglamento que sustituye al anterior").
- cita: copia LITERAL la frase que deroga o modifica (maximo 300 caracteres).
- fecha: la fecha de la norma derogada o modificada solo si el texto la menciona (AAAA-MM-DD); si no, vacio.
- Si la norma no deroga ni modifica ninguna norma identificada, su lista va vacia. No inventes nada que no este en el texto.
Responde con TODAS las normas recibidas, usando su id."""

ESQUEMA = {
    "type": "OBJECT",
    "properties": {"normas": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {
        "id": {"type": "STRING"},
        "derogaciones": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {
            "tipo": {"type": "STRING"}, "numero": {"type": "STRING"}, "nombre": {"type": "STRING"},
            "fecha": {"type": "STRING"}, "efecto": {"type": "STRING", "enum": ["deroga", "modifica"]},
            "alcance": {"type": "STRING", "enum": ["total", "parcial"]},
            "articulos": {"type": "STRING"}, "accion": {"type": "STRING"}, "reemplazo": {"type": "STRING"},
            "motivo": {"type": "STRING"}, "cita": {"type": "STRING"}},
            "required": ["tipo", "numero", "efecto", "alcance", "accion", "motivo", "cita"]}}},
        "required": ["id", "derogaciones"]}}},
    "required": ["normas"],
}


def preguntar(grupo):
    """grupo: [(fila, pasajes, lectura)]. Devuelve ({id: [derogaciones]}, modelo)."""
    partes = []
    for f, pasajes, _ in grupo:
        partes.append(f"=== id: {f[0]}\nNorma: {f[2] or ''} N° {f[3] or ''} — {f[4] or ''} (publicada el {f[1]})\n"
                      f"Sumilla: {f[5] or ''}\n" + (f"Pasajes del texto:\n{pasajes}\n" if pasajes else ""))
    try:
        datos, modelo = gemini.generar_json(INSTR, "\n".join(partes), ESQUEMA, MODELOS, 8192)
    except gemini.ErrorGemini as e:
        raise SinRespuesta(str(e)[:300]) from e
    salida = {}
    for n in (datos or {}).get("normas") or []:
        if isinstance(n, dict) and str(n.get("id", "")).strip():
            salida[str(n["id"]).strip()] = [d for d in n.get("derogaciones") or [] if isinstance(d, dict)]
    return salida, modelo


# --------------------------------------------------------------------------- busqueda de la norma derogada

def _tipo(t):
    t = sin_tildes(t).lower()
    t = re.sub(r"\bn[°ºo]\.?\s*$|\bnro\.?\s*$|\bnumero\s*$", "", t)
    return re.sub(r"\s+", " ", t).strip()


def variantes_numero(numero):
    """«12-2019-EM» -> {"122019EM", "0122019EM", ...} (con y sin ceros a la izquierda en el primer grupo)."""
    n = sin_tildes(numero or "").upper()
    n = re.sub(r"^\s*(N[°ºO]\.?|NRO\.?|NUMERO)\s*", "", n)
    grupos = re.findall(r"[0-9]+|[A-Z]+", n)
    if not grupos:
        return []
    salida = {"".join(grupos)}
    if grupos[0].isdigit():
        base = grupos[0].lstrip("0") or "0"
        for ancho in range(len(base), 5):
            salida.add(base.zfill(ancho) + "".join(grupos[1:]))
    return [s for s in salida if len(s) >= 2]


def buscar_norma(cur, d, fecha, propia):
    """id de la norma derogada en el sistema, o None."""
    claves = variantes_numero(d.get("numero"))
    if not claves:
        return None
    cur.execute("""SELECT id, tipo, fecha FROM normas
                   WHERE regexp_replace(upper(regexp_replace(numero, '\\s+y\\s+.*$', '', 'i')), '[^0-9A-Z]', '', 'g') = ANY(%s)
                     AND fecha <= %s AND id <> %s
                   ORDER BY fecha DESC LIMIT 20""", (claves, fecha, propia))
    filas = cur.fetchall()
    t = _tipo(d.get("tipo"))
    if t:
        filas = [x for x in filas if x[1] and (_tipo(x[1]) == t or _tipo(x[1]).startswith(t) or t.startswith(_tipo(x[1])))]
    elif len(filas) != 1:
        return None
    return filas[0][0] if filas else None


# --------------------------------------------------------------------------- guardar

def guardar(conn, candidatas, respuestas, modelo, sin):
    """Guarda lo encontrado y marca como revisadas las normas respondidas. Devuelve (derogaciones, enlazadas)."""
    filas_derog, revisadas = [], []
    with conn.cursor() as cur:
        for f, _, lectura in candidatas:
            lista = respuestas.get(str(f[0]))
            if lista is None:
                continue   # la IA no respondio por esta norma: queda pendiente
            revisadas.append((f[0], f[1], True, lectura))
            for d in lista:
                if not limpio(d.get("numero")) and not limpio(d.get("nombre")):
                    continue
                d["numero"] = re.sub(r"^\s*(N[°ºo]\.?|Nro\.?|N[uú]mero)\s*", "", limpio(d.get("numero")) or "", flags=re.I)
                # alcance: total | parcial (derogaciones) | modificacion
                if str(d.get("efecto", "")).lower().startswith("modif") or re.match(r"(modif|sustit|incorp)", str(d.get("accion", "")).lower()):
                    alcance = "modificacion"
                else:
                    alcance = "parcial" if str(d.get("alcance", "")).lower().startswith("parc") else "total"
                cita_nombre = limpio(d.get("nombre")) or " ".join(x for x in [limpio(d.get("tipo")), "N°", limpio(d.get("numero"))] if x)
                filas_derog.append((f[0], f[1], buscar_norma(cur, d, f[1], f[0]), limpio(d.get("tipo")), limpio(d.get("numero")),
                                    cita_nombre[:300], alcance, ((limpio(d.get("articulos")) or "")[:500] or None) if alcance != "total" else None,
                                    (limpio(d.get("accion")) or "deroga")[:40], (limpio(d.get("reemplazo")) or None),
                                    (limpio(d.get("motivo")) or None), (limpio(d.get("cita")) or "")[:600], modelo))
        revisadas += [(f[0], f[1], False, lectura) for f, lectura in sin]
        ids = [r[0] for r in revisadas if r[2]]
        if ids:
            cur.execute("DELETE FROM derogaciones WHERE norma_id = ANY(%s)", (ids,))
        if filas_derog:
            execute_values(cur, """INSERT INTO derogaciones (norma_id, fecha, derogada_id, derogada_tipo, derogada_numero,
                                   derogada_cita, alcance, articulos, accion, reemplazo, motivo, cita, modelo) VALUES %s""",
                           filas_derog)
        if revisadas:
            execute_values(cur, """INSERT INTO derogacion_revision (norma_id, fecha, candidata, lectura) VALUES %s
                                   ON CONFLICT (norma_id) DO UPDATE SET candidata = EXCLUDED.candidata,
                                   lectura = EXCLUDED.lectura, revisado_en = now()""", revisadas)
    conn.commit()
    return filas_derog, len(revisadas)


def reenlazar(conn, limite=2000):
    """Derogaciones de normas que no estaban en el sistema: se vuelven a buscar (pudieron llegar despues)."""
    with conn.cursor() as cur:
        cur.execute("""SELECT id, norma_id, fecha, derogada_tipo, derogada_numero FROM derogaciones
                       WHERE derogada_id IS NULL AND derogada_numero IS NOT NULL AND derogada_numero <> ''
                       ORDER BY creado_en LIMIT %s""", (limite,))
        n = 0
        for i, propia, fecha, tipo, numero in cur.fetchall():
            x = buscar_norma(cur, {"tipo": tipo, "numero": numero}, fecha, propia)
            if x:
                cur.execute("UPDATE derogaciones SET derogada_id = %s WHERE id = %s", (x, i))
                n += 1
    conn.commit()
    return n


# --------------------------------------------------------------------------- modos

def procesar(conn, max_consultas, minutos, desde=None, hasta=None, mostrar=False):
    fin = time.time() + minutos * 60
    hoy = date.today()
    consultas = revisadas = candidatas_total = derog = modif = enlazadas = 0
    saltar = set()   # normas que la IA no respondio en esta ejecucion (para no repetirlas en bucle)
    motivo_fin = "no quedan normas por revisar en el rango"
    while True:
        if time.time() > fin - 120:
            motivo_fin = "se acabo el tiempo de esta ejecucion"
            break
        filas = [f for f in pendientes(conexion(), LOTE_LECTURA + len(saltar), desde, hasta) if f[0] not in saltar]
        if not filas:
            break
        candidatas, sin, espera = clasificar(filas, hoy)
        saltar.update(espera)   # recientes sin texto completo: se revisan otra noche
        # Las que no mencionan derogaciones quedan revisadas de inmediato
        if sin:
            _, n = guardar(conexion(), [], {}, None, sin)
            revisadas += n
        parar = False
        for i in range(0, len(candidatas), LOTE_IA):
            if consultas >= max_consultas:
                motivo_fin, parar = f"se llego al maximo de {max_consultas} consultas", True
                break
            if time.time() > fin - 120:
                motivo_fin, parar = "se acabo el tiempo de esta ejecucion", True
                break
            grupo = candidatas[i:i + LOTE_IA]
            try:
                respuestas, modelo = preguntar(grupo)
            except SinRespuesta as e:
                motivo_fin, parar = f"la IA no respondio ({str(e)[:200]})", True
                break
            consultas += 1
            filas_d, n = guardar(conexion(), grupo, respuestas, modelo, [])
            for f, _, _ in grupo:
                if str(f[0]) not in respuestas:
                    saltar.add(f[0])
            revisadas += n
            candidatas_total += len(grupo)
            derog += sum(1 for x in filas_d if x[6] != "modificacion")
            modif += sum(1 for x in filas_d if x[6] == "modificacion")
            enlazadas += sum(1 for x in filas_d if x[2])
            if mostrar:
                for x in filas_d:
                    f = next(g[0] for g in grupo if g[0][0] == x[0])
                    print(f"  {f[2]} {f[3]} ({f[1]}) {x[8]} [{x[6]}{': ' + x[7] if x[7] else ''}] {x[5]}"
                          f" -> {'enlazada a la norma ' + str(x[2]) if x[2] else 'no esta en el sistema'}\n"
                          f"      motivo: {x[10]}\n      cita: {x[11][:200]}")
        if parar:
            break
    with conexion().cursor() as cur:
        cur.execute("""SELECT count(*), max(fecha) FROM normas n
                       WHERE NOT EXISTS (SELECT 1 FROM derogacion_revision r WHERE r.norma_id = n.id)""")
        falta, desde_falta = cur.fetchone()
    print(f"Normas revisadas: {revisadas} ({candidatas_total} mencionaban derogaciones y las leyo la IA en {consultas} consultas)")
    print(f"Derogaciones encontradas: {derog}; modificaciones encontradas: {modif} ({enlazadas} enlazadas a la norma "
          f"derogada o modificada; el resto no esta en el sistema)")
    print(f"Termino porque {motivo_fin}.")
    if saltar:
        print(f"Quedan para otra noche: {len(saltar)} normas (recientes sin texto completo todavia, o que la IA no respondio)")
    print("Historia: completa" if not falta else
          f"Historia: faltan {falta} normas por revisar (se sigue hacia atras desde las publicadas el {desde_falta})")


def contar(conn):
    with conn.cursor() as cur:
        cur.execute("""SELECT count(*), count(*) FILTER (WHERE EXISTS (SELECT 1 FROM derogacion_revision r WHERE r.norma_id = n.id)),
                              min(fecha), max(fecha) FROM normas n""")
        total, hechas, primera, ultima = cur.fetchone()
        cur.execute("SELECT count(*), count(*) FILTER (WHERE derogada_id IS NOT NULL) FROM derogaciones")
        d, e = cur.fetchone()
    print(f"Normas en el sistema: {total} ({primera} a {ultima}); ya revisadas: {hechas}")
    print(f"Derogaciones guardadas: {d} ({e} enlazadas)")
    # Muestra: cuantas normas de los ultimos 60 dias mencionan derogaciones (para estimar el trabajo)
    hoy = date.today()
    filas = pendientes(conn, 3000, hoy - timedelta(days=75), hoy - timedelta(days=15))
    cand, sin, espera = clasificar(filas, hoy)
    if filas:
        print(f"Muestra (normas de hace 15 a 75 dias): {len(filas)} normas; {len(cand)} mencionan derogaciones "
              f"({100 * len(cand) // max(1, len(filas))}%); {sum(1 for c in cand if c[2] == 'sumilla')} solo por la sumilla")
        estim = (total - hechas) * len(cand) / len(filas) / LOTE_IA
        print(f"Estimado para toda la historia: unas {int(estim)} consultas a la IA")
        for f, pasajes, lectura in cand[:3]:
            print(f"  ejemplo: {f[2]} {f[3]} ({f[1]}) [{lectura}] {len(pasajes)} caracteres de pasajes")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("modo", choices=["contar", "prueba", "diario"])
    ap.add_argument("desde", nargs="?")
    ap.add_argument("hasta", nargs="?")
    ap.add_argument("--max-consultas", type=int, default=200)
    ap.add_argument("--max-minutos", type=int, default=120)
    a = ap.parse_args()
    conn = conexion()
    if a.modo == "contar":
        contar(conn)
        return
    gemini.verificar_clave()
    n = reenlazar(conn)
    if n:
        print(f"Derogaciones de normas que antes no estaban en el sistema, ahora enlazadas: {n}")
    if a.modo == "prueba":
        # La prueba rehace el rango desde cero (para ver el resultado con los ultimos cambios)
        with conn.cursor() as cur:
            cur.execute("DELETE FROM derogaciones WHERE fecha BETWEEN %s AND %s", (a.desde, a.hasta))
            cur.execute("DELETE FROM derogacion_revision WHERE fecha BETWEEN %s AND %s", (a.desde, a.hasta))
        conn.commit()
        procesar(conn, a.max_consultas, a.max_minutos, a.desde, a.hasta, mostrar=True)
    else:
        procesar(conn, a.max_consultas, a.max_minutos)


if __name__ == "__main__":
    main()
