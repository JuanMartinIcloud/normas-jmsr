"""Borra versiones antiguas (deployments) en Vercel para liberar espacio del plan gratuito (10 GB por cuenta).
- Con VERCEL_TOKEN: solo el proyecto normas-jmsr.
- Con VERCEL_TOKEN_AMCHAM (cuenta de iCloud): TODAS las webs de esa cuenta (normas-peru y las demas),
  porque todas comparten el mismo espacio. Autorizado por JuanMa el 11/12/2026.

Se conservan, en cada proyecto:
- la version publicada actualmente (production),
- las 3 versiones de produccion mas recientes y las 3 mas recientes de cualquier tipo,
- las que estan en curso de publicarse.
Modo «revisar» (por defecto) solo muestra que se borraria; «borrar» las borra.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import configurar_vercel as cv  # noqa: E402

# (secreto con la clave de Vercel, proyecto; None = todos los proyectos de esa cuenta)
CUENTAS = [("VERCEL_TOKEN", "normas-jmsr"), ("VERCEL_TOKEN_AMCHAM", None)]
CONSERVAR = 3


def versiones(proyecto_id):
    salida, desde = [], None
    while True:
        params = {"projectId": proyecto_id, "limit": 100}
        if desde:
            params["until"] = desde
        d = cv.pedir("GET", "/v6/deployments", params=params)
        salida += d.get("deployments", [])
        desde = (d.get("pagination") or {}).get("next")
        if not desde:
            return salida


def limpiar(p, modo):
    nombre = p["name"]
    todas = sorted(versiones(p["id"]), key=lambda d: d.get("created") or 0, reverse=True)
    publicada = ((p.get("targets") or {}).get("production") or {}).get("id")
    prod = [d for d in todas if d.get("target") == "production" and d.get("state") == "READY"]
    conservar = {publicada} | {d["uid"] for d in todas[:CONSERVAR]} | {d["uid"] for d in prod[:CONSERVAR]}
    conservar |= {d["uid"] for d in todas if d.get("state") in ("BUILDING", "QUEUED", "INITIALIZING")}
    borrar = [d for d in todas if d["uid"] not in conservar and d["uid"] != publicada]
    print(f"{nombre}: {len(todas)} versiones; se conservan {len(todas) - len(borrar)} "
          f"(la publicada: {'SI' if publicada in {d['uid'] for d in todas} else 'no listada'}); a borrar: {len(borrar)}")
    if modo == "borrar":
        import time
        for d in borrar:
            for _ in range(3):
                r = cv.requests.delete(f"{cv.API}/v13/deployments/{d['uid']}", headers=cv.H, timeout=60, params=dict(cv.EQUIPO))
                if r.status_code != 429:
                    break
                # Vercel permite unas 200 eliminaciones cada 10 minutos: se espera y se reintenta
                print("  Vercel pide esperar (limite de eliminaciones); se espera 10 minutos")
                time.sleep(610)
            if r.status_code >= 400 and r.status_code != 404:
                raise SystemExit(f"::error title=Vercel::DELETE respondio {r.status_code}: {r.text[:200]}")
        print(f"  borradas: {len(borrar)}")
    return len(borrar)


def proyectos_de_la_cuenta():
    """Todos los proyectos que ve la clave (cuenta personal o su equipo)."""
    alcances = [{}]
    equipos = cv.requests.get(f"{cv.API}/v2/teams", headers=cv.H, timeout=60)
    if equipos.status_code == 200:
        alcances += [{"teamId": t["id"], "_slug": t.get("slug")} for t in equipos.json().get("teams", [])]
    vistos = {}
    for alc in alcances:
        cv.EQUIPO.clear()
        if alc.get("teamId"):
            cv.EQUIPO["teamId"] = alc["teamId"]
        desde = None
        while True:
            params = {"limit": 100, **({"until": desde} if desde else {})}
            r = cv.requests.get(f"{cv.API}/v9/projects", headers=cv.H, timeout=60, params={**cv.EQUIPO, **params})
            if r.status_code != 200:
                break
            d = r.json()
            for p in d.get("projects", []):
                vistos.setdefault(p["id"], (dict(cv.EQUIPO), alc.get("_slug") or "cuenta personal", p))
            desde = (d.get("pagination") or {}).get("next")
            if not desde:
                break
    return list(vistos.values())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--modo", choices=["revisar", "borrar"], default="revisar")
    a = ap.parse_args()
    total = 0
    for secreto, unico in CUENTAS:
        clave = os.getenv(secreto, "").strip()
        if not clave:
            print(f"Falta el secreto {secreto}; se salta esa cuenta.")
            continue
        cv.H["Authorization"] = f"Bearer {clave}"
        if unico:
            cv.EQUIPO.clear()
            cv.PROYECTO = unico
            try:
                p = cv.buscar_proyecto()
            except SystemExit as e:
                print(f"{unico}: no se encontro con {secreto} ({e}); se salta.")
                continue
            total += limpiar(p, a.modo)
            continue
        lista = proyectos_de_la_cuenta()
        print(f"Cuenta de {secreto}: {len(lista)} webs")
        for equipo, slug, p in lista:
            cv.EQUIPO.clear()
            cv.EQUIPO.update(equipo)
            print(f"[{slug}] ", end="")
            total += limpiar(p, a.modo)
    print(f"Total {'borradas' if a.modo == 'borrar' else 'a borrar'}: {total}")

if __name__ == "__main__":
    main()
