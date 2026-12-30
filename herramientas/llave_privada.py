"""Crea en Vercel la llave de cifrado LLAVE_PRIVADA de una web (para «Mi IA») si todavia no existe, y la vuelve
a publicar. La llave se crea al azar y solo queda en Vercel: no se imprime ni se guarda en otro lado. Nunca se
reemplaza una que ya exista (lo cifrado con ella dejaria de poder leerse).

    VERCEL_TOKEN=... VERCEL_PROYECTO=normas-peru python herramientas/llave_privada.py
"""
import os
import secrets

import requests

API = "https://api.vercel.com"
PROYECTO = os.environ["VERCEL_PROYECTO"]
H = {"Authorization": f"Bearer {os.environ['VERCEL_TOKEN'].strip()}", "Content-Type": "application/json"}


def pedir(metodo, ruta, params=None, **kw):
    r = requests.request(metodo, API + ruta, headers=H, params=params or {}, timeout=60, **kw)
    if r.status_code >= 400:
        raise SystemExit(f"::error title=Vercel::{metodo} {ruta.split('?')[0]} respondio {r.status_code}: {r.text[:200]}")
    return r.json() if r.text else {}


equipo = {}
r = requests.get(f"{API}/v9/projects/{PROYECTO}", headers=H, timeout=60)
if r.status_code != 200:
    for t in requests.get(f"{API}/v2/teams", headers=H, timeout=60).json().get("teams", []):
        r = requests.get(f"{API}/v9/projects/{PROYECTO}", headers=H, params={"teamId": t["id"]}, timeout=60)
        if r.status_code == 200:
            equipo = {"teamId": t["id"]}
            break
if r.status_code != 200:
    raise SystemExit(f"::error::No encontre el proyecto {PROYECTO} con este token ({r.status_code})")
proyecto = r.json()
existentes = {e.get("key") for e in pedir("GET", f"/v9/projects/{proyecto['id']}/env", equipo).get("envs", [])}
if "LLAVE_PRIVADA" in existentes:
    print(f"{PROYECTO}: LLAVE_PRIVADA ya existe (no se cambia)")
    raise SystemExit(0)
llave = secrets.token_hex(32)
print(f"::add-mask::{llave}")
pedir("POST", f"/v10/projects/{proyecto['id']}/env", equipo,
      json={"key": "LLAVE_PRIVADA", "value": llave, "type": "sensitive", "target": ["production", "preview"]})
print(f"{PROYECTO}: LLAVE_PRIVADA creada")
enlace = proyecto.get("link") or {}
if enlace.get("repoId"):
    d = pedir("POST", "/v13/deployments", equipo, json={
        "name": proyecto["name"], "project": proyecto["id"], "target": "production",
        "gitSource": {"type": "github", "repoId": enlace["repoId"], "ref": enlace.get("productionBranch") or "main"}})
    print(f"Nueva publicacion lanzada ({d.get('readyState') or d.get('status')})")
