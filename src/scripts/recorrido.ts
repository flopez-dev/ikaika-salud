/**
 * Recorrido controlado por el scroll.
 *
 * Ritmo: la sección se divide en un tramo por parada (el primero es el del titular). Cada tramo
 * tiene una `lectura` (el texto de la parada visible y la cámara quieta en su fotograma) y un
 * `trayecto` (la cámara avanza hasta la parada siguiente, arrancando y frenando suave). El
 * trayecto no avanza el vídeo a velocidad constante sino a ritmo de lo que se mueve la imagen
 * (src/lib/curva.ts): en un barrido rápido de cámara, cada píxel de scroll avanza menos vídeo.
 * El ritmo cambia entre móvil y escritorio (src/lib/recorrido.ts).
 *
 * Todo lo que se mueve depende de la posición del scroll, no del tiempo: los textos entran
 * (escalonados) y salen y la imagen se acerca un poco a mitad de cada tramo. Así todo sigue al
 * dedo, se puede invertir a mitad y nada se queda a medias. En táctil el vídeo va pegado al
 * scroll; con rueda, un suavizado corto por tiempo reparte cada golpe de rueda.
 *
 * Imagen: el vídeo real de la clínica en un <video>, servido como Blob (siempre buscable, aunque
 * el servidor no admita rangos) y puesto con `currentTime`, con un solo seek pendiente a la vez
 * para que un gesto rápido no lo congele. `m.mp4` (recortado en vertical) en móvil y `d.mp4` en
 * escritorio. Hasta que el vídeo pinta su primer fotograma se ve la foto de la parada (el mismo
 * fotograma); si falla o tarda más de 20 s, las fotos de las paradas se relevan con el scroll.
 *
 * Con movimiento reducido no se descarga el vídeo: cada parada enseña su foto, y solo hay
 * fundidos (sin desplazamientos ni zoom).
 */
import { distanciaEn, duracion, fps, tiempoEn, total } from '../lib/curva';

const CONSULTA_MOVIL = '(max-width: 1023px)';
/** Constante de tiempo del suavizado con rueda (ms): ~3τ para alcanzar el objetivo. */
const TAU_RUEDA = 130;
/** Tiempo máximo para bajar el vídeo antes de quedarse con las fotos (ms). */
const TIMEOUT_VIDEO = 20_000;
/** Fracción del trayecto en la que la cámara acelera (al salir) y frena (al llegar). */
const FRENADA = 0.15;
/** Fracción del trayecto (al final del anterior) en la que entra el texto de una parada. */
const ENTRADA_TEXTO = 0.25;
/** Fracción del trayecto en la que se va el texto: más rápido que la entrada. */
const SALIDA_TEXTO = 0.12;
/** Desfase entre los elementos de un panel al entrar, en fracción de la entrada. */
const ESCALONADO = 0.18;
/** Fracción del trayecto en la que una foto releva a la anterior cuando no hay vídeo. */
const RELEVO_FOTO = 0.2;
/** Acercamiento máximo de la imagen a mitad de cada tramo. */
const ZOOM = 0.03;

const limitar = (x: number) => Math.min(Math.max(x, 0), 1);
const salida = (x: number) => 1 - (1 - x) ** 3;

/** Avance de la cámara en un trayecto: lineal, con aceleración y frenada suaves en los bordes. */
const avanceCamara = (x: number) => {
  const v = 1 / (1 - FRENADA);
  if (x < FRENADA) return (v * x * x) / (2 * FRENADA);
  if (x > 1 - FRENADA) return 1 - (v * (1 - x) ** 2) / (2 * FRENADA);
  return v * (x - FRENADA / 2);
};

interface Tramo {
  lectura: number;
  trayecto: number;
}

export function iniciarRecorrido(raiz: HTMLElement): void {
  const escena = raiz.querySelector<HTMLElement>('.escena');
  const zoom = raiz.querySelector<HTMLElement>('[data-zoom]');
  const video = raiz.querySelector<HTMLVideoElement>('[data-video]');
  const pista = raiz.querySelector<HTMLElement>('[data-pista]');
  const paneles = [...raiz.querySelectorAll<HTMLElement>('[data-panel]')];
  const fotos = [...raiz.querySelectorAll<HTMLImageElement>('[data-foto]')];
  if (!escena || !zoom || !video || paneles.length === 0) return;

  const reducido = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const movil = window.matchMedia(CONSULTA_MOVIL);
  const tactil = window.matchMedia('(pointer: coarse)');
  const todos: { movil: Tramo[]; escritorio: Tramo[] } = JSON.parse(raiz.dataset.tramos ?? '{}');
  const tiempos: number[] = JSON.parse(raiz.dataset.tiempos ?? '[]');
  const distancias = [...tiempos, duracion].map(distanciaEn);
  const n = paneles.length;
  const piezas = paneles.map((p) => [...p.querySelectorAll<HTMLElement>('.card-body > *')]);

  // ---------- geometría (se recalcula al cambiar el tamaño) ----------
  let tramos: Tramo[] = todos.escritorio;
  /** Inicio de cada tramo y final del último, en unidades de ritmo (vh). */
  let inicios: number[] = [0];
  let arriba = 0;
  let pxPorUnidad = 1;
  const medir = () => {
    tramos = movil.matches ? todos.movil : todos.escritorio;
    inicios = [0];
    for (const t of tramos) inicios.push(inicios[inicios.length - 1] + t.lectura + t.trayecto);
    arriba = raiz.getBoundingClientRect().top + window.scrollY;
    pxPorUnidad = Math.max(raiz.offsetHeight - escena.offsetHeight, 1) / inicios[n];
    previo.clear();
  };

  /** Posición del scroll, en unidades de ritmo (vh) desde el principio de la sección. */
  const posicion = (scrollY: number) =>
    Math.min(Math.max((scrollY - arriba) / pxPorUnidad, 0), inicios[n]);

  /** Tramo en el que cae una posición. */
  const tramoDe = (s: number) => {
    let i = 0;
    while (i < n - 1 && s >= inicios[i + 1]) i++;
    return i;
  };

  /** Segundo del vídeo para una posición: avanza la distancia del tramo, no el tiempo. */
  const tiempoPara = (s: number) => {
    const i = tramoDe(s);
    const { lectura, trayecto } = tramos[i];
    const local = s - inicios[i];
    if (local <= lectura) return tiempos[i];
    const desde = distancias[i];
    const hasta = distancias[i + 1];
    return tiempoEn(
      desde + avanceCamara(Math.min((local - lectura) / trayecto, 1)) * (hasta - desde),
    );
  };

  /** Cuánto ha entrado (0..1) y cuánto queda (0..1) del panel j. */
  const visibilidad = (s: number, j: number) => {
    const inicio = inicios[j];
    const fin = inicio + tramos[j].lectura;
    const e = j === 0 ? 1 : ENTRADA_TEXTO * tramos[j - 1].trayecto;
    const x = SALIDA_TEXTO * tramos[j].trayecto;
    const entra = j === 0 ? 1 : limitar((s - (inicio - e)) / e);
    const queda = j === n - 1 ? 1 : 1 - limitar((s - fin) / x);
    return { entra, queda };
  };

  /** Opacidad (0..1) de la foto de la parada k cuando no hay vídeo: relevo a mitad de trayecto. */
  const opacidadFoto = (s: number, k: number) => {
    const llegada = k === 0 ? 0 : inicios[k] - tramos[k - 1].trayecto / 2;
    const ida = k === n - 1 ? 0 : inicios[k + 1] - tramos[k].trayecto / 2;
    const relevoLlega = k === 0 ? 1 : RELEVO_FOTO * tramos[k - 1].trayecto;
    const relevoSale = k === n - 1 ? 1 : RELEVO_FOTO * tramos[k].trayecto;
    const llega = k === 0 ? 1 : limitar((s - (llegada - relevoLlega / 2)) / relevoLlega);
    const sale = k === n - 1 ? 1 : 1 - limitar((s - (ida - relevoSale / 2)) / relevoSale);
    return Math.min(llega, sale);
  };

  // ---------- escritura de estilos (solo si cambian) ----------
  const previo = new Map<HTMLElement, string>();
  const estilo = (el: HTMLElement, clave: string, aplicar: () => void) => {
    if (previo.get(el) === clave) return;
    previo.set(el, clave);
    aplicar();
  };
  const r3 = (x: number) => Math.round(x * 1000) / 1000;

  const pintarPaneles = (s: number) => {
    paneles.forEach((panel, j) => {
      const { entra, queda } = visibilidad(s, j);
      const visible = entra > 0 && queda > 0;
      const activo = entra * queda > 0.5;
      // El panel (en escritorio, la tarjeta) aparece en la primera mitad de la entrada, a la
      // vez que su primera pieza: así no se ve una tarjeta vacía esperando al texto.
      const opacidad = Math.min(queda, limitar(entra * 2));
      estilo(panel, `${r3(opacidad)}|${r3(queda)}|${visible}|${activo}`, () => {
        panel.style.opacity = String(r3(opacidad));
        panel.style.transform =
          reducido || queda === 1 ? '' : `translateY(${r3((queda - 1) * 12)}px)`;
        panel.style.visibility = visible ? 'visible' : 'hidden';
        panel.inert = !visible;
        panel.toggleAttribute('data-activo', activo);
      });
      // Entrada escalonada: cada pieza empieza un poco después que la anterior.
      const m = piezas[j].length;
      piezas[j].forEach((pieza, k) => {
        const p = limitar(entra * (1 + (m - 1) * ESCALONADO) - k * ESCALONADO);
        estilo(pieza, String(r3(p)), () => {
          pieza.style.opacity = p === 1 ? '' : String(r3(p));
          pieza.style.transform =
            reducido || p === 1 ? '' : `translateY(${r3((1 - salida(p)) * 10)}px)`;
        });
      });
    });
    if (pista) {
      const p = 1 - limitar(s / (0.3 * tramos[0].lectura));
      estilo(pista, String(r3(p)), () => {
        pista.style.opacity = String(r3(p));
      });
    }
  };

  /** Con el vídeo pintando, las fotos (su mismo fotograma) se apartan. */
  const pintarFotos = (s: number, conVideo: boolean) => {
    fotos.forEach((foto, k) => {
      const o = conVideo ? 0 : opacidadFoto(s, k);
      estilo(foto, String(r3(o)), () => {
        foto.style.opacity = String(r3(o));
        foto.toggleAttribute('data-visible', o > 0.5);
      });
    });
  };

  const pintarZoom = (s: number) => {
    if (reducido) return;
    const i = tramoDe(s);
    const u = limitar((s - inicios[i]) / (inicios[i + 1] - inicios[i]));
    const z = 1 + ZOOM * Math.sin(Math.PI * u);
    estilo(zoom, String(r3(z)), () => {
      zoom.style.transform = z === 1 ? '' : `scale(${r3(z)})`;
    });
  };

  // ---------- vídeo, servido como Blob ----------
  let listo = false;
  let tocado = false;
  let actual = 0;
  /** Último instante con imagen: pedir justo `duration` puede dejar el vídeo en negro. */
  const finVideo = (total - 1) / fps;
  /** Pide el instante `t` solo cuando el seek anterior ha terminado (no se acumulan). */
  const sincronizarVideo = (t: number) => {
    const destino = Math.min(t, finVideo);
    if (video.seeking || Math.abs(video.currentTime - destino) < 0.5 / fps) return;
    video.currentTime = destino;
  };
  /** iOS no pinta un fotograma buscado hasta que el vídeo se ha reproducido una vez. */
  const primar = () => {
    if (video.readyState < 1) return;
    video
      .play()
      .then(() => video.pause())
      .catch(() => {});
  };
  const alPrimerToque = () => {
    if (tocado) return;
    tocado = true;
    primar();
  };
  window.addEventListener('touchstart', alPrimerToque, { once: true, passive: true });
  window.addEventListener('pointerdown', alPrimerToque, { once: true, passive: true });

  let conVideo = false;
  video.addEventListener('seeked', () => {
    raiz.dataset.fotograma = String(Math.round(video.currentTime * fps));
    // La foto hace de póster hasta que el vídeo ha pintado un fotograma de verdad (el primer
    // seek terminado), para no enseñar un vídeo en blanco en iOS.
    if (conVideo && !listo) {
      listo = true;
      video.classList.replace('opacity-0', 'opacity-100');
      raiz.dataset.listo = '';
    }
    despertar();
  });
  const sinVideo = () => {
    conVideo = false;
    listo = false;
    video.classList.replace('opacity-100', 'opacity-0');
    video.removeAttribute('src');
    raiz.removeAttribute('data-listo');
    despertar();
  };
  const cargarVideo = (url: string) => {
    const control = new AbortController();
    const aviso = setTimeout(() => control.abort(), TIMEOUT_VIDEO);
    fetch(url, { signal: control.signal })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.blob();
      })
      .then((blob) => {
        clearTimeout(aviso);
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.addEventListener(
          'loadedmetadata',
          () => {
            conVideo = true;
            // Un primer seek al punto actual: su `seeked` revela el vídeo.
            video.currentTime = Math.min(actual, finVideo);
            despertar();
          },
          { once: true },
        );
        video.addEventListener(
          'loadeddata',
          () => {
            if (tocado) primar();
          },
          { once: true },
        );
        video.addEventListener('error', sinVideo, { once: true });
        video.src = URL.createObjectURL(blob);
      })
      .catch(() => {
        clearTimeout(aviso);
        sinVideo();
      });
  };

  // ---------- bucle: solo corre con la sección en pantalla ----------
  let visible = false;
  let pendiente = 0;
  let antes = 0;
  const paso = (ahora: number) => {
    pendiente = 0;
    if (!visible) return;
    const s = posicion(window.scrollY);
    pintarPaneles(s);
    pintarFotos(s, listo);
    pintarZoom(s);
    if (reducido) return;
    const t = tiempoPara(s);
    if (tactil.matches) {
      actual = t;
    } else {
      // Suavizado por tiempo: igual a 60 que a 120 Hz.
      const dt = antes ? Math.min(ahora - antes, 100) : 16;
      actual += (t - actual) * (1 - Math.exp(-dt / TAU_RUEDA));
      if (Math.abs(t - actual) < 0.001) actual = t;
    }
    antes = actual === t ? 0 : ahora;
    // Si el vídeo aún está buscando, su `seeked` vuelve a despertar el bucle.
    if (conVideo) sincronizarVideo(actual);
    if (actual !== t) pendiente = requestAnimationFrame(paso);
  };
  function despertar() {
    if (!pendiente) pendiente = requestAnimationFrame(paso);
  }

  new IntersectionObserver((entradas) => {
    visible = entradas.some((e) => e.isIntersecting);
    if (visible) despertar();
  }).observe(raiz);
  window.addEventListener('scroll', despertar, { passive: true });

  let anchoPrevio = window.innerWidth;
  window.addEventListener('resize', () => {
    // En móvil la barra de direcciones cambia el alto al hacer scroll: solo cuenta el ancho.
    if (window.innerWidth === anchoPrevio && tactil.matches) return;
    anchoPrevio = window.innerWidth;
    medir();
    despertar();
  });
  new ResizeObserver(() => {
    medir();
    despertar();
  }).observe(raiz);

  medir();
  actual = tiempoPara(posicion(window.scrollY));
  despertar();
  if (reducido) return;
  const url = movil.matches ? raiz.dataset.videoMovil : raiz.dataset.videoEscritorio;
  if (url) cargarVideo(url);
}
