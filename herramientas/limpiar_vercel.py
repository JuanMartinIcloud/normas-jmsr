"""Borra versiones antiguas (deployments) de las webs normas-jmsr y normas-peru en Vercel para liberar espacio
del plan gratuito. Nunca toca la version que esta publicada ni otras webs de la cuenta.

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

# (proyecto, secreto con la clave de Vercel de la cuenta donde esta)
PROYECTOS = [("normas-jmsr", "VERCEL_TOKEN"), ("normas-peru", "VERCEL_TOKEN_AMCHAM")]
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--modo", choices=["revisar", "borrar"], default="revisar")
    a = ap.parse_args()
    for nombre, secreto in PROYECTOS:
        clave = os.getenv(secreto, "").strip()
        if not clave:
            print(f"{nombre}: falta el secreto {secreto}; se salta.")
            continue
        cv.H["Authorization"] = f"Bearer {clave}"
        cv.EQUIPO.clear()
        cv.PROYECTO = nombre
        try:
            p = cv.buscar_proyecto()
        except SystemExit as e:
            print(f"{nombre}: no se encontro con este token ({e}); se salta.")
            continue
        equipo = cv.pedir("GET", f"/v2/teams/{cv.EQUIPO['teamId']}") if cv.EQUIPO.get("teamId") else {}
        print(f"{nombre}: cuenta/equipo de Vercel: {equipo.get('slug') or 'cuenta personal'}")
        todas = sorted(versiones(p["id"]), key=lambda d: d.get("created") or 0, reverse=True)
        publicada = ((p.get("targets") or {}).get("production") or {}).get("id")
        prod = [d for d in todas if d.get("target") == "production" and d.get("state") == "READY"]
        conservar = {publicada} | {d["uid"] for d in todas[:CONSERVAR]} | {d["uid"] for d in prod[:CONSERVAR]}
        conservar |= {d["uid"] for d in todas if d.get("state") in ("BUILDING", "QUEUED", "INITIALIZING")}
        borrar = [d for d in todas if d["uid"] not in conservar]
        print(f"{nombre}: {len(todas)} versiones; se conservan {len(todas) - len(borrar)} "
              f"(incluida la publicada {'SI' if publicada in {d['uid'] for d in todas} else 'no listada'}); "
              f"a borrar: {len(borrar)}")
        if a.modo == "borrar":
            hechos = 0
            for d in borrar:
                if d["uid"] == publicada:
                    continue
                cv.pedir("DELETE", f"/v13/deployments/{d['uid']}")
                hechos += 1
            print(f"  borradas: {hechos}")


if __name__ == "__main__":
    main()
