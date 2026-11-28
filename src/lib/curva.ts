/**
 * Curva del recorrido: la «distancia» que recorre la imagen (0 al principio, 1 al final),
 * medida por herramientas/montar_recorrido.py a partir de cuánto se mueve cada fotograma. El
 * scroll avanza a ritmo de esta distancia y no del tiempo, así que en un barrido rápido de
 * cámara cada píxel de scroll avanza menos vídeo y el movimiento se ve igual de fluido.
 */
import curva from './recorrido-curva.json';

export const { fps, total, paradas: fotogramasParadas, distanciaTotal } = curva;
export const duracion = (total - 1) / fps;

const d = curva.distancia;
/** Segundo de la muestra k (la última es el último fotograma). */
const segundo = (k: number) => Math.min(k * curva.paso, total - 1) / fps;

/** Distancia (0..1) en el segundo `t` del vídeo. */
export const distanciaEn = (t: number): number => {
  const f = Math.min(Math.max(t * fps, 0), total - 1) / curva.paso;
  const k = Math.min(Math.floor(f), d.length - 2);
  const a = segundo(k);
  const b = segundo(k + 1);
  return d[k] + ((t - a) / (b - a)) * (d[k + 1] - d[k]);
};

/** Segundo del vídeo en el que se alcanza la distancia `x` (0..1). */
export const tiempoEn = (x: number): number => {
  if (x <= 0) return 0;
  if (x >= 1) return duracion;
  let lo = 0;
  let hi = d.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (d[m] <= x) lo = m;
    else hi = m;
  }
  const a = segundo(lo);
  const b = segundo(hi);
  return a + ((x - d[lo]) / (d[hi] - d[lo])) * (b - a);
};
