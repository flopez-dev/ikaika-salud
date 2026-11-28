#!/usr/bin/env python3
"""
Monta el vídeo del recorrido a partir del vídeo original de la clínica.

    python3 herramientas/montar_recorrido.py ~/Downloads/VideoIkaika.MOV

1. Recorta los TROZOS del original y los une con un fundido corto (incluido en el vídeo, así que
   al hacer scroll hacia arriba también se ve suave). Los cortes son «casados»: entre dos
   fotogramas casi iguales del mismo sitio (se buscan con correlación), nunca entre sitios
   distintos. Si después del corte el color cambia (balance de blancos del móvil), el trozo
   siguiente empieza corregido para igualar al anterior y vuelve a su color en ~1,5 s.
2. Codifica public/recorrido/d.mp4 (escritorio, nativo) y m.mp4 (móvil, recorte central 9:16),
   sin audio, con GOP corto para que el scrub vaya fluido.
3. Elige el fotograma de cada parada (el de menos movimiento cerca de lo indicado) y lo saca en
   public/recorrido/parada-N.webp (la 1 es el primer fotograma).
4. Mide cuánto se mueve la imagen en cada fotograma y escribe la «distancia» acumulada en
   src/lib/recorrido-curva.json: el scroll avanza a ritmo de esa distancia, no del tiempo, así
   que en un barrido rápido de cámara cada píxel de scroll avanza menos vídeo.

Solo usa la biblioteca estándar y ffmpeg.
"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
FPS = 30

# Trozos del original (segundos) y fundido con el anterior (segundos). El recorrido es el camino
# real; solo se quitan dos rodeos en los que la cámara se gira y vuelve al mismo encuadre:
TROZOS = [
    (0.0, 13.4, 0.0),  # fachada → recepción → pasillo → sala 1
    # Corte casado 13,3 ↔ 20,83 (mismo encuadre de la sala 1, la cámara gira igual): fuera el
    # giro a la pared vacía y la vuelta. Fundido centrado en el par.
    (20.73, 38.5, 0.2),  # sala 1 → pasillo → sala de la mesa → sala del lavabo → sala 3
    # Corte casado 38,2 ↔ 48,63 (mismo encuadre de la sala 3): fuera el giro a la mesa y la
    # vuelta. La cámara cambia de sentido, así que la parada de la sala 3 se pone justo aquí:
    # llega frenando, se para y sale. El fundido empieza en 38,2 y acaba en 48,63.
    (48.33, 65.5, 0.3),  # sala 3 → puerta → gimnasio → logo
]
# Fotogramas del corte casado de cada trozo con el anterior (para igualar el color).
CASADOS = [None, (13.3, 20.83), (38.2, 48.63)]
# Segundos que tarda el trozo en volver a su color tras el corte.
RAMPA_COLOR = 1.5
# Paradas: segundo del original (aproximado; se busca el fotograma más quieto cerca) o
# ("corte", n): el inicio del fundido del trozo n. Recepción, sala 1, sala 3, logo.
PARADAS: list = [4.0, 12.0, ("corte", 2), 62.27]
# Margen (s) en el que se busca el fotograma de menos movimiento alrededor de cada parada.
MARGEN_PARADA = 0.3

# Curva: peso de cada fotograma = 1 + K · movimiento, suavizado en ±SUAVIZADO fotogramas.
K = 0.3
SUAVIZADO = 15
PASO_CURVA = 3


def ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


def media_rgb(origen: Path, t: float) -> list[int]:
    """Color medio (R, G, B) del fotograma del segundo `t`."""
    datos = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(origen), "-frames:v", "1",
         "-vf", "scale=1:1:flags=area,format=rgb24", "-f", "rawvideo", "-"],
        check=True, capture_output=True,
    ).stdout
    return list(datos[:3])


def inicios_fundidos() -> list[float]:
    """Segundo del montaje en el que empieza el fundido de cada trozo (0 para el primero)."""
    inicios, duracion = [0.0], TROZOS[0][1] - TROZOS[0][0]
    for a, b, fundido in TROZOS[1:]:
        inicios.append(duracion - fundido)
        duracion = inicios[-1] + (b - a)
    return inicios


def montar(origen: Path, salida: Path) -> None:
    filtros = []
    for i, (a, b, _) in enumerate(TROZOS):
        color = ""
        if CASADOS[i]:
            antes, despues = (media_rgb(origen, t) for t in CASADOS[i])
            # Ganancia por canal que iguala el color al del trozo anterior en el fotograma
            # casado y se va a 1 en RAMPA_COLOR segundos.
            t0 = CASADOS[i][1] - a
            rampa = f"clip(({t0 + RAMPA_COLOR}-T)/{RAMPA_COLOR},0,1)"
            canales = [
                f"clip({c}(X,Y)*(1+({x / max(y, 1):.4f}-1)*{rampa}),0,255)"
                for c, x, y in zip("rgb", antes, despues)
            ]
            color = (
                f",format=gbrp,geq=r='{canales[0]}':g='{canales[1]}':b='{canales[2]}'"
                f":enable='lt(t,{t0 + RAMPA_COLOR})',format=yuv420p"
            )
        filtros.append(
            f"[0:v]trim=start={a}:end={b},setpts=PTS-STARTPTS,fps={FPS}{color}[t{i}]"
        )
    actual, inicios = "t0", inicios_fundidos()
    for i, (_, _, fundido) in enumerate(TROZOS[1:], start=1):
        filtros.append(
            f"[{actual}][t{i}]xfade=transition=fade:duration={fundido}"
            f":offset={inicios[i]:.3f}[x{i}]"
        )
        actual = f"x{i}"
    ffmpeg(
        "-i", str(origen), "-filter_complex", ";".join(filtros), "-map", f"[{actual}]",
        "-an", "-c:v", "libx264", "-crf", "12", "-preset", "medium", "-pix_fmt", "yuv420p",
        str(salida),
    )


def a_montaje(t: float) -> float:
    """Segundo del original → segundo del montaje."""
    inicio = 0.0
    for i, (a, b, fundido) in enumerate(TROZOS):
        if i:
            inicio -= fundido
        if a <= t <= b:
            return inicio + t - a
        inicio += b - a
    raise ValueError(f"{t} s no está en ningún trozo")


def movimiento(video: Path) -> list[float]:
    """Diferencia media entre cada fotograma y el anterior (0 para el primero)."""
    salida = subprocess.run(
        [
            "ffmpeg", "-v", "error", "-i", str(video), "-vf",
            "scale=212:116,format=gray,tblend=all_mode=difference,signalstats,"
            "metadata=print:key=lavfi.signalstats.YAVG:file=-",
            "-f", "null", "-",
        ],
        check=True, capture_output=True, text=True,
    ).stdout
    valores = [float(l.split("=")[1]) for l in salida.splitlines() if "YAVG=" in l]
    return [0.0, *valores]


def codificar(master: Path) -> None:
    destino = RAIZ / "public" / "recorrido"
    comun = ["-an", "-c:v", "libx264", "-preset", "slow", "-crf", "23", "-pix_fmt", "yuv420p",
             "-sc_threshold", "0", "-movflags", "+faststart"]
    ffmpeg("-i", str(master), "-vf", "unsharp=5:5:0.6:5:5:0.0", *comun,
           "-g", "8", "-keyint_min", "8", str(destino / "d.mp4"))
    ffmpeg("-i", str(master), "-vf", "crop=262:464,unsharp=5:5:0.6:5:5:0.0", *comun,
           "-g", "4", "-keyint_min", "4", str(destino / "m.mp4"))


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    origen = Path(sys.argv[1]).expanduser()
    with tempfile.TemporaryDirectory() as tmp:
        master = Path(tmp) / "master.mp4"
        montar(origen, master)
        mov = movimiento(master)
        total = len(mov)

        # Paradas: el fotograma con menos movimiento (media con el siguiente) cerca de lo indicado,
        # o el último fotograma limpio antes del fundido de un corte.
        margen = round(MARGEN_PARADA * FPS)
        quieto = lambda f: (mov[f] + mov[min(f + 1, total - 1)]) / 2
        inicios = inicios_fundidos()
        paradas = []
        for p in PARADAS:
            if isinstance(p, tuple):
                paradas.append(int(inicios[p[1]] * FPS) - 1)
                continue
            centro = round(a_montaje(p) * FPS)
            paradas.append(min(range(centro - margen, centro + margen + 1), key=quieto))

        for n, f in enumerate([0, *paradas], start=1):
            ffmpeg("-i", str(master), "-vf", f"select='eq(n\\,{f})'", "-fps_mode", "passthrough",
                   "-frames:v", "1", "-c:v", "libwebp", "-quality", "85",
                   str(RAIZ / "public" / "recorrido" / f"parada-{n}.webp"))
        codificar(master)

    # Distancia acumulada: cada fotograma pesa 1 + K · movimiento (suavizado).
    pesos = []
    for f in range(total):
        ventana = mov[max(1, f - SUAVIZADO): f + SUAVIZADO + 1] or [0.0]
        pesos.append(1 + K * sum(ventana) / len(ventana))
    acumulada = [0.0]
    for p in pesos[1:]:
        acumulada.append(acumulada[-1] + p)
    muestras = list(range(0, total, PASO_CURVA))
    if muestras[-1] != total - 1:
        muestras.append(total - 1)
    curva = {
        "fps": FPS,
        "total": total,
        "paradas": paradas,
        "paso": PASO_CURVA,
        # Distancia sin normalizar: el ritmo del scroll va en vh por cada 1000 unidades, así que
        # la velocidad no cambia si cambia el montaje.
        "distanciaTotal": round(acumulada[-1], 1),
        "distancia": [round(acumulada[f] / acumulada[-1], 5) for f in muestras],
    }
    (RAIZ / "src" / "lib" / "recorrido-curva.json").write_text(json.dumps(curva) + "\n")
    print(f"{total} fotogramas ({total / FPS:.2f} s); paradas en {paradas}")


if __name__ == "__main__":
    main()
