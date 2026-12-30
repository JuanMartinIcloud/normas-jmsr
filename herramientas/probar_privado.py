"""Prueba «Mi IA» y «Revisar este mes» privado con un usuario temporal (se crea y se borra al terminar).

Conecta como clave «propia» del usuario de prueba la clave de Gemini del sistema, pide «Revisar este mes» y
comprueba que el pedido queda a nombre del usuario y que la tarea privada arranca y recibe la clave. Luego
detiene esa tarea (para no gastar cupo) y borra todo lo de prueba. Nunca muestra ninguna clave.
"""
import hashlib
import os
import secrets
import sys
import time

import psycopg2
import requests

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
import neon_urls  # noqa: E402

neon_urls.completar_entorno()
SITIO = os.getenv("SITIO_WEB", "https://normas-jmsr.vercel.app").rstrip("/")
NAV = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36"}
GH = {"Authorization": f"Bearer {os.environ['GITHUB_TOKEN']}", "Accept": "application/vnd.github+json"}
API = f"https://api.github.com/repos/{os.environ['GITHUB_REPOSITORY']}/actions"
usuario = "prueba-" + secrets.token_hex(4)
clave = secrets.token_urlsafe(18)
print(f"::add-mask::{clave}")
sal = secrets.token_bytes(16)
h = hashlib.scrypt(clave.encode(), salt=sal, n=16384, r=8, p=1, dklen=64)
c = psycopg2.connect(os.environ["DATABASE_URL"], connect_timeout=60)
c.autocommit = True
cur = c.cursor()
cur.execute("INSERT INTO usuarios (usuario, nombre, clave_hash, rol) VALUES (%s, 'Prueba automatica', %s, 'editor') RETURNING id",
            (usuario, f"scrypt${sal.hex()}${h.hex()}"))
uid = cur.fetchone()[0]
fallas = 0
pedido = None


def ver(nombre, ok, detalle=""):
    global fallas
    fallas += 0 if ok else 1
    print(f"[{'OK' if ok else 'FALLA'}] {nombre} {detalle}")


try:
    s = requests.Session()
    s.headers.update(NAV)
    r = s.post(SITIO + "/api/sesion", json={"accion": "ingresar", "usuario": usuario, "clave": clave}, timeout=60)
    ver("ingresar", r.status_code == 200, f"({r.status_code})")
    r = s.post(SITIO + "/api/cuenta", json={"accion": "ia_conectar", "clave": os.environ["GEMINI_API_KEY"]}, timeout=60)
    ver("conectar clave propia", r.status_code == 200, f"({r.status_code} {(r.json() if r.headers.get('content-type','').startswith('application/json') else {}).get('error', '')[:150]})")
    r = s.get(SITIO + "/cuenta", timeout=60)
    ver("Mi IA dice conectada", "Conectada" in r.text)
    cur.execute("SELECT clave_cifrada FROM ia_claves WHERE usuario_id = %s", (uid,))
    fila = cur.fetchone()
    ver("la clave se guarda cifrada (no legible)", bool(fila) and os.environ["GEMINI_API_KEY"] not in fila[0])
    cur.execute("SELECT id FROM areas WHERE activa ORDER BY id LIMIT 1")
    area = cur.fetchone()[0]
    r = s.get(SITIO + f"/areas/{area}?mes=2015-01", timeout=90)
    ver("reporte del area con IA propia", r.status_code == 200 and "Con tu IA" in r.text, f"({r.status_code})")
    desde = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 5))
    r = s.post(SITIO + "/api/areas/pedir", json={"area": area, "mes": "2015-01"}, timeout=60)
    d = r.json() if r.status_code == 200 else {}
    pedido = (d.get("pedido") or {}).get("id")
    ver("pedir «Revisar este mes»", r.status_code == 200 and d.get("alMomento") is True, f"({r.status_code}, al momento: {d.get('alMomento')})")
    cur.execute("SELECT usuario_id FROM area_pedidos WHERE id = %s", (pedido,))
    ver("el pedido queda a nombre del usuario (privado)", (cur.fetchone() or [None])[0] == uid)
    # La tarea privada debe arrancar y recibir la clave (se ve en area_pedidos: pasa a «en_curso» con su total)
    estado = None
    for _ in range(36):
        time.sleep(10)
        cur.execute("SELECT estado, total FROM area_pedidos WHERE id = %s", (pedido,))
        estado = cur.fetchone()
        if estado and estado[0] == "en_curso":
            break
    ver("la tarea privada arranco con la clave del usuario", bool(estado) and estado[0] in ("en_curso", "hecho"), f"({estado})")
    # Se detiene la tarea de prueba para no gastar cupo
    corr = requests.get(f"{API}/workflows/areas.yml/runs", headers=GH, params={"created": f">={desde}"}, timeout=60).json()
    for x in corr.get("workflow_runs", []):
        if x["status"] != "completed" and f"privado" in (x.get("display_title") or x.get("name") or ""):
            requests.post(f"{API}/runs/{x['id']}/cancel", headers=GH, timeout=60)
            print("Tarea de prueba detenida.")
finally:
    time.sleep(5)
    for sql in ("DELETE FROM area_revision_priv WHERE usuario_id = %s", "DELETE FROM area_cobertura_priv WHERE usuario_id = %s",
                "DELETE FROM area_pedidos WHERE usuario_id = %s", "DELETE FROM ia_claves WHERE usuario_id = %s",
                "DELETE FROM consultas_ia WHERE usuario_id = %s", "DELETE FROM ingresos WHERE usuario_id = %s",
                "DELETE FROM usuarios WHERE id = %s"):
        try:
            cur.execute(sql, (uid,))
        except psycopg2.Error as e:
            print(f"limpieza: {type(e).__name__}")
    print("Usuario de prueba y todo lo suyo borrados.")
if fallas:
    raise SystemExit(f"::error::{fallas} prueba(s) fallaron")
