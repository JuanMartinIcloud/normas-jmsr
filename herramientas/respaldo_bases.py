"""Respaldo de las 8 bases: crea en cada proyecto de Neon una rama "respaldo-AAAA-MM-DD" (copia exacta e
instantanea de la base en este momento). No cambia la base que usa el sistema (la rama por defecto).

Para volver atras: en Neon, en el proyecto de la base, Branches > respaldo-... > "Restore" (o pedirselo a Claude).
Se guardan los 3 respaldos mas recientes de cada base; los anteriores se borran para no llenar el plan gratuito.
"""
import datetime
import os
import sys

import requests

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
import neon_urls  # noqa: E402

GUARDAR = 3
clave = os.environ["NEON_API_KEY"].strip()
cab = {"Authorization": f"Bearer {clave}", "Accept": "application/json", "Content-Type": "application/json"}
nombre = "respaldo-" + (os.getenv("ETIQUETA") or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d-%H%M"))

org = neon_urls.organizaciones(clave)[0]
params = {"org_id": org["id"]} if org else {}
proyectos = [p for p in neon_urls._pedir("/projects", clave, **params).get("projects", []) if p["name"] in neon_urls.NUMEROS]
faltan = set(neon_urls.NUMEROS) - {p["name"] for p in proyectos}
if faltan:
    print(f"::warning::No se encontraron estas bases en Neon: {', '.join(sorted(faltan))}")

errores = 0
for p in sorted(proyectos, key=lambda x: x["name"]):
    ramas = neon_urls._pedir(f"/projects/{p['id']}/branches", clave)["branches"]
    base = next((b for b in ramas if b.get("default")), None)
    if not base:
        print(f"[FALLA] {p['name']}: no tiene rama principal")
        errores += 1
        continue
    r = requests.post(f"{neon_urls.API}/projects/{p['id']}/branches", headers=cab, timeout=120,
                      json={"branch": {"name": nombre, "parent_id": base["id"]}})
    if r.status_code >= 400:
        print(f"[FALLA] {p['name']}: Neon respondio {r.status_code}: {r.text[:200]}")
        errores += 1
        continue
    print(f"[OK] {p['name']}: respaldo «{nombre}» creado")
    viejos = sorted([b for b in ramas if b["name"].startswith("respaldo-") and not b.get("default")],
                    key=lambda b: b["created_at"], reverse=True)[GUARDAR - 1:]
    for b in viejos:
        d = requests.delete(f"{neon_urls.API}/projects/{p['id']}/branches/{b['id']}", headers=cab, timeout=120)
        print(f"       se borro el respaldo antiguo «{b['name']}»" if d.status_code < 400
              else f"       no se pudo borrar «{b['name']}» ({d.status_code})")

if errores:
    raise SystemExit(f"::error::{errores} base(s) sin respaldo")
print(f"Listo: {len(proyectos)} bases respaldadas como «{nombre}».")
