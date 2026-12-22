import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import styles from './FotoZoom.module.scss';

// Foto a pantalla completa con zoom libre: rueda del mouse (hacia donde está
// el cursor), pellizco en el celular, doble toque, botones − / + y arrastrar
// para moverse. Sin librerías. Para que arranque de cero en cada foto, usarla
// con key={foto}.

const MAX = 6;
const PASO = 1.5;
const DOBLE_TOQUE_MS = 300;

type Vista = { s: number; x: number; y: number };
type Punto = { x: number; y: number };
const INICIAL: Vista = { s: 1, x: 0, y: 0 };

interface Props {
  src: string;
  alt: string;
  /** Tocar afuera de la foto (sin zoom) */
  onFondo: () => void;
}

export default function FotoZoom({ src, alt, onFondo }: Props) {
  const caja = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const [vista, setVista] = useState<Vista>(INICIAL);
  const actual = useRef<Vista>(INICIAL);
  const dedos = useRef(new Map<number, Punto>());
  const gesto = useRef({ movio: false, enFondo: false, ultimoToque: 0 });

  /** Aplica una vista sin dejar que la foto se vaya de la pantalla */
  const aplicar = useCallback((v: Vista) => {
    const c = caja.current;
    const i = img.current;
    if (!c || !i) return;
    const s = Math.min(MAX, Math.max(1, v.s));
    const topeX = Math.max(0, (i.offsetWidth * s - c.clientWidth) / 2);
    const topeY = Math.max(0, (i.offsetHeight * s - c.clientHeight) / 2);
    const nueva = {
      s,
      x: Math.min(topeX, Math.max(-topeX, v.x)),
      y: Math.min(topeY, Math.max(-topeY, v.y)),
    };
    actual.current = nueva;
    setVista(nueva);
  }, []);

  /** Zoom dejando quieto el punto p (relativo al centro de la pantalla) */
  const zoomEn = useCallback(
    (s: number, p: Punto = { x: 0, y: 0 }) => {
      const v = actual.current;
      const k = Math.min(MAX, Math.max(1, s)) / v.s;
      aplicar({ s: v.s * k, x: p.x - (p.x - v.x) * k, y: p.y - (p.y - v.y) * k });
    },
    [aplicar],
  );

  const relativo = (clientX: number, clientY: number): Punto => {
    const r = caja.current!.getBoundingClientRect();
    return { x: clientX - r.left - r.width / 2, y: clientY - r.top - r.height / 2 };
  };

  // La rueda con listener propio: React la registra pasiva y no deja frenar
  // el scroll (ni el zoom de la página con el touchpad)
  useEffect(() => {
    const c = caja.current;
    if (!c) return;
    const rueda = (e: WheelEvent) => {
      e.preventDefault();
      // deltaMode 1 = líneas (Firefox); con ctrlKey es el pellizco del touchpad
      const delta = e.deltaY * (e.deltaMode === 1 ? 33 : 1) * (e.ctrlKey ? 4 : 1);
      zoomEn(actual.current.s * Math.exp(-Math.max(-300, Math.min(300, delta)) * 0.002), relativo(e.clientX, e.clientY));
    };
    const reajustar = () => aplicar(actual.current);
    c.addEventListener('wheel', rueda, { passive: false });
    window.addEventListener('resize', reajustar);
    return () => {
      c.removeEventListener('wheel', rueda);
      window.removeEventListener('resize', reajustar);
    };
  }, [aplicar, zoomEn]);

  const bajar = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (dedos.current.size === 0) {
      gesto.current.movio = false;
      gesto.current.enFondo = e.target === caja.current;
    } else gesto.current.movio = true; // dos dedos: no es un toque
    dedos.current.set(e.pointerId, relativo(e.clientX, e.clientY));
    caja.current?.setPointerCapture(e.pointerId);
  };

  const mover = (e: PointerEvent) => {
    const antes = dedos.current.get(e.pointerId);
    if (!antes) return;
    const ahora = relativo(e.clientX, e.clientY);
    const v = actual.current;
    const otro = [...dedos.current].find(([id]) => id !== e.pointerId)?.[1];
    if (otro) {
      // Pellizco: la distancia entre los dedos hace el zoom y el medio lo mueve
      const k = Math.hypot(ahora.x - otro.x, ahora.y - otro.y) / Math.max(1, Math.hypot(antes.x - otro.x, antes.y - otro.y));
      const medioAntes = { x: (antes.x + otro.x) / 2, y: (antes.y + otro.y) / 2 };
      const medio = { x: (ahora.x + otro.x) / 2, y: (ahora.y + otro.y) / 2 };
      const s = Math.min(MAX, Math.max(1, v.s * k));
      const r = s / v.s;
      aplicar({ s, x: medio.x - (medioAntes.x - v.x) * r, y: medio.y - (medioAntes.y - v.y) * r });
    } else {
      // Un temblor de pocos píxeles no es arrastrar
      if (!gesto.current.movio && Math.hypot(ahora.x - antes.x, ahora.y - antes.y) < 6) return;
      gesto.current.movio = true;
      aplicar({ s: v.s, x: v.x + ahora.x - antes.x, y: v.y + ahora.y - antes.y });
    }
    dedos.current.set(e.pointerId, ahora);
  };

  const soltar = (e: PointerEvent) => {
    if (!dedos.current.delete(e.pointerId) || e.type === 'pointercancel') return;
    if (gesto.current.movio || gesto.current.enFondo) return;
    // Doble toque / doble clic: acerca ahí, o vuelve a la foto entera
    if (e.timeStamp - gesto.current.ultimoToque < DOBLE_TOQUE_MS) {
      gesto.current.ultimoToque = 0;
      zoomEn(actual.current.s > 1 ? 1 : 2.5, relativo(e.clientX, e.clientY));
    } else gesto.current.ultimoToque = e.timeStamp;
  };

  return (
    <>
      <div
        ref={caja}
        className={`${styles.caja} ${vista.s > 1 ? styles.conZoom : ''}`}
        onPointerDown={bajar}
        onPointerMove={mover}
        onPointerUp={soltar}
        onPointerCancel={soltar}
        onClick={(e) => {
          e.stopPropagation();
          if (gesto.current.enFondo && !gesto.current.movio && actual.current.s === 1) onFondo();
        }}
      >
        <img
          ref={img}
          src={src}
          alt={alt}
          draggable={false}
          style={{ transform: `translate(${vista.x}px, ${vista.y}px) scale(${vista.s})` }}
        />
      </div>
      <div className={styles.botones} onClick={(e) => e.stopPropagation()}>
        <button type="button" onClick={() => zoomEn(actual.current.s / PASO)} disabled={vista.s <= 1} aria-label="Alejar">
          −
        </button>
        <button type="button" onClick={() => zoomEn(actual.current.s * PASO)} disabled={vista.s >= MAX} aria-label="Acercar">
          +
        </button>
      </div>
    </>
  );
}
