"""Prueba la web con un usuario de prueba temporal (se crea y se borra al terminar).

Entra, abre el buscador, el filtro de normas derogadas y modificadas y «Mi IA». No muestra ninguna clave. Al final borra el usuario de prueba y todo lo suyo.
"""
import hashlib
import os
import secrets
import sys

import psycopg2
import requests

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
import neon_urls  # noqa: E402

neon_urls.completar_entorno()
SITIO = os.getenv("SITIO_WEB", "https://normas-jmsr.vercel.app").rstrip("/")
NAV = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36"}
usuario = "prueba-" + secrets.token_hex(4)
clave = secrets.token_urlsafe(18)
print(f"::add-mask::{clave}")
sal = secrets.token_bytes(16)
h = hashlib.scrypt(clave.encode(), salt=sal, n=16384, r=8, p=1, dklen=64)
c = psycopg2.connect(os.environ["DATABASE_URL"], connect_timeout=60)
cur = c.cursor()
cur.execute("INSERT INTO usuarios (usuario, nombre, clave_hash, rol) VALUES (%s, 'Prueba automatica', %s, 'editor') RETURNING id",
            (usuario, f"scrypt${sal.hex()}${h.hex()}"))
uid = cur.fetchone()[0]
c.commit()
fallas = 0


def ver(nombre, ok, detalle=""):
    global fallas
    fallas += 0 if ok else 1
    print(f"[{'OK' if ok else 'FALLA'}] {nombre} {detalle}")


try:
    s = requests.Session()
    s.headers.update(NAV)
    r = s.post(SITIO + "/api/sesion", json={"accion": "ingresar", "usuario": usuario, "clave": clave}, timeout=60)
    ver("ingresar", r.status_code == 200, f"({r.status_code})")
    r = s.get(SITIO + "/", timeout=90, allow_redirects=False)
    ver("buscador", r.status_code == 200 and "Normas Legales del Per" in r.text and "Mi IA" in r.text and "Salir" in r.text,
        f"({r.status_code})")
    ver("filtro Vigencia en el formulario", 'name="v"' in r.text)
    r = s.get(SITIO + "/?v=derogadas", timeout=90, allow_redirects=False)
    ver("normas derogadas", r.status_code == 200 and "Sobre la vigencia" in r.text, f"({r.status_code}; recuadros: {r.text.count('class=\"derog total')})")
    r = s.get(SITIO + "/?v=derogan", timeout=90, allow_redirects=False)
    ver("normas que derogan o modifican", r.status_code == 200 and ("Esta norma deroga" in r.text or "No hay normas" in r.text), f"({r.status_code})")
    r = s.get(SITIO + "/?v=modificadas", timeout=90, allow_redirects=False)
    ver("normas modificadas", r.status_code == 200 and "Sobre la vigencia" in r.text, f"({r.status_code})")
    r = s.get(SITIO + "/?v=vigentes&q=agua", timeout=90, allow_redirects=False)
    ver("vigentes con busqueda", r.status_code == 200 and "resultado" in r.text, f"({r.status_code})")
    r = s.get(SITIO + "/cuenta", timeout=90, allow_redirects=False)
    ver("Mi IA", r.status_code == 200 and "Mi IA" in r.text and "Historial" not in r.text, f"({r.status_code})")
    ver("llave de cifrado activa", "Todavía no está activada la llave" not in r.text)
    r = s.post(SITIO + "/api/cuenta", json={"accion": "ia_conectar", "clave": "clave-falsa-de-prueba-1234567890"}, timeout=60)
    ver("clave de IA falsa rechazada", r.status_code == 400, f"({r.status_code}: {r.json().get('error', '')[:80]})")
    r = s.get(SITIO + "/proyectos", timeout=90, allow_redirects=False)
    ver("proyectos", r.status_code == 200, f"({r.status_code})")
    r = s.get(SITIO + "/areas", timeout=90, allow_redirects=False)
    ver("monitoreo por areas", r.status_code == 200, f"({r.status_code})")
    cur.execute("SELECT id FROM areas WHERE activa ORDER BY id LIMIT 1")
    area = cur.fetchone()[0]
    r = s.get(SITIO + f"/areas/{area}", timeout=90, allow_redirects=False)
    ver("reporte de un area", r.status_code == 200 and "documentos afectan" in r.text, f"({r.status_code})")
finally:
    for t, col in (("ingresos", "usuario_id"), ("ia_claves", "usuario_id"),
                   ("excel_descargas", "usuario_id")):
        try:
            cur.execute(f"DELETE FROM {t} WHERE {col} = %s", (uid,))
            c.commit()
        except psycopg2.Error:
            c.rollback()
    try:
        cur.execute("DELETE FROM intentos_ingreso WHERE clave = %s", (f"usuario:{usuario}",))
        c.commit()
    except psycopg2.Error:
        c.rollback()
    cur.execute("DELETE FROM usuarios WHERE id = %s", (uid,))
    c.commit()
    print("Usuario de prueba borrado.")
if fallas:
    raise SystemExit(f"::error::{fallas} prueba(s) fallaron")
