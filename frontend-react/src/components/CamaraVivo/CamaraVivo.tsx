import { useEffect, useRef, useState, type ReactNode } from 'react';
import styles from './CamaraVivo.module.scss';

// Muestra un MediaStream (cámara del martillero por WebRTC) en un <video>.
// Los navegadores no dejan reproducir con sonido sin que el usuario haya
// tocado la página: si lo bloquean, arranca sin sonido y con un botón.
// Arriba a la derecha: silenciar y volumen (en iPhone el volumen lo maneja
// el teléfono: ahí solo sirve silenciar).

interface Props {
  stream: MediaStream | null;
  /** Lo que se ve sin video (cámara apagada) */
  placeholder: ReactNode;
  /** El propio martillero viéndose: siempre sin sonido (si no, se acopla) */
  vistaPrevia?: boolean;
  /** El martillero silenció su micrófono: se avisa sobre el video */
  martilleroSilenciado?: boolean;
  /** El martillero apagó solo la imagen: se tapa el video, el sonido sigue */
  sinImagen?: boolean;
}

export default function CamaraVivo({
  stream,
  placeholder,
  vistaPrevia = false,
  martilleroSilenciado = false,
  sinImagen = false,
}: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [silenciado, setSilenciado] = useState(vistaPrevia);
  // El navegador bloqueó el sonido al arrancar: botón grande para activarlo
  const [bloqueado, setBloqueado] = useState(false);
  const [volumen, setVolumen] = useState(1);
  // Los controles de sonido aparecen al mover el mouse o tocar la cámara y
  // se esconden solos a los 2,5 s
  const [controles, setControles] = useState(false);
  const ocultar = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mostrarControles = () => {
    setControles(true);
    clearTimeout(ocultar.current);
    ocultar.current = setTimeout(() => setControles(false), 2500);
  };
  useEffect(() => () => clearTimeout(ocultar.current), []);
  // Lo que eligió el usuario se respeta cuando el video se reconecta
  const silenciadoRef = useRef(silenciado);
  useEffect(() => {
    silenciadoRef.current = silenciado;
  }, [silenciado]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.srcObject = stream;
    if (!stream) return;
    v.muted = vistaPrevia || silenciadoRef.current;
    v.play().catch(() => {
      // Autoplay con sonido bloqueado: sin sonido y que el usuario lo active
      v.muted = true;
      setSilenciado(true);
      setBloqueado(true);
      v.play().catch(() => undefined);
    });
  }, [stream, vistaPrevia]);

  useEffect(() => {
    if (video.current) video.current.volume = volumen;
  }, [volumen]);

  const ponerSonido = (activo: boolean) => {
    const v = video.current;
    if (!v) return;
    v.muted = !activo;
    setSilenciado(!activo);
    setBloqueado(false);
    if (activo && volumen === 0) setVolumen(0.5);
    v.play().catch(() => undefined);
  };

  const cambiarVolumen = (valor: number) => {
    setVolumen(valor);
    if (valor > 0 && silenciado) ponerSonido(true);
    if (valor === 0 && !silenciado) ponerSonido(false);
  };

  const sinSonido = silenciado || volumen === 0;

  return (
    <div
      className={`${styles.camara} ${controles ? styles.conControles : ''}`}
      onPointerMove={mostrarControles}
      onPointerDown={mostrarControles}
      onPointerLeave={() => setControles(false)}
    >
      <video ref={video} className={styles.video} playsInline autoPlay muted={silenciado} hidden={!stream} />
      {!stream && placeholder}
      {stream && sinImagen && <div className={styles.sinImagen}>{placeholder}</div>}
      {stream && martilleroSilenciado && (
        <p className={styles.silenciado} role="status">
          Martillero silenciado
        </p>
      )}
      {stream && !vistaPrevia && (
        <div className={styles.volumen}>
          <button
            type="button"
            className={styles.parlante}
            onClick={() => ponerSonido(sinSonido)}
            aria-label={sinSonido ? 'Activar sonido' : 'Silenciar'}
            title={sinSonido ? 'Activar sonido' : 'Silenciar'}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path d="M11 5 6 9H2v6h4l5 4V5z" fill="currentColor" />
              {sinSonido ? (
                <path d="m23 9-6 6M17 9l6 6" />
              ) : (
                <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
              )}
            </svg>
          </button>
          <input
            type="range"
            className={styles.barra}
            min={0}
            max={1}
            step={0.05}
            value={sinSonido ? 0 : volumen}
            onChange={(e) => cambiarVolumen(Number(e.target.value))}
            aria-label="Volumen"
          />
        </div>
      )}
      {stream && !vistaPrevia && bloqueado && (
        <button type="button" className={styles.sonido} onClick={() => ponerSonido(true)}>
          🔇 Activar sonido
        </button>
      )}
    </div>
  );
}
