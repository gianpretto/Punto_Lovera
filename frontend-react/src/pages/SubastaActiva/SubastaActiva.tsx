import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import LivePlayer from "../../components/LivePlayer/LivePlayer";
import CamaraVivo from "../../components/CamaraVivo/CamaraVivo";
import CarruselFotos from "../../components/lotes/CarruselFotos";
import { useCamaraEspectador } from "../../services/camara";
import Boton from "../../components/ui/Boton";
import Etiqueta from "../../components/ui/Etiqueta";
import Aviso from "../../components/ui/Aviso";
import VisorLote from "../../components/lotes/VisorLote";
import TextoFormato from "../../components/ui/TextoFormato";
import {
  partirDescripcion,
  textoNumeroLote,
  type LoteCatalogo,
} from "../../components/lotes/lote";
import { useAuth } from "../../services/AuthContext";
import { api, ApiError, getToken, uploadUrl } from "../../services/api";
import { useAuctionRoom, type ChatMessage } from "../../services/useAuctionRoom";
import { useConfigCreditos } from "../../services/config";
import styles from "./SubastaActiva.module.scss";
import { registrarEvento } from '../../services/analytics';
import { NOMBRES_MARTILLEROS } from '../../content/martilleros';

// Sala en vivo (wireframes 620:14277 escritorio y 620:16312 / 620:16356
// celular, con el lenguaje visual del rediseño): video con el precio
// actual, panel para ofertar, lote en remate (abre el visor de fotos del
// catálogo), historial de ofertas y chat. Toda la lógica de la sala vive en
// useAuctionRoom; acá solo se presenta.

const pesos = (n: number) => `$ ${n.toLocaleString("es-AR")}`;

/** Cuánto tiempo queda visible el aviso de "¡Adjudicado!" */
const AVISO_ADJUDICADO_MS = 10_000;

type AvisoSala = { texto: string; donde: "puja" | "chat" };

export default function SubastaActiva() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, loading, refreshUser } = useAuth();
  const [searchParams] = useSearchParams();
  // Pase de invitado (link temporal del martillero): mirar sin cuenta
  const pase = user ? null : searchParams.get("pase");
  const invitado = !user && Boolean(pase);
  const aquiMismo = `/subastas/${id}/activa`;

  // Errores de puja y de chat: se muestran junto a lo último que se usó
  const [aviso, setAviso] = useState<AvisoSala | null>(null);
  const ultimaAccion = useRef<"puja" | "chat">("puja");

  // Con sesión se puja/chatea; sin sesión se mira como espectador
  const {
    state,
    messages,
    error,
    authRequired,
    sanciones,
    placeBid,
    sendMessage: emitMessage,
    socket,
  } = useAuctionRoom(
    id,
    user ? getToken() : null,
    {
      onError: (message) => {
        // "Ya vas ganando" (doble click antes de que el botón se ponga gris):
        // no se muestra, el botón gris y "✓ Vas ganando" ya lo dicen
        if (/^Ya vas ganando/i.test(message)) return;
        setAviso({ texto: message, donde: ultimaAccion.current });
      },
    },
    pase,
  );

  // Ingresar al remate (diagrama): sin cuenta ni pase → registrarse
  useEffect(() => {
    if (!loading && !user && !pase)
      navigate(`/registro?volver=${encodeURIComponent(aquiMismo)}`);
  }, [loading, user, pase, navigate, aquiMismo]);

  const lot = state?.lot ?? null;
  const auction = state?.auction ?? null;
  const esMartillero = user?.role === "MARTILLERO" || user?.role === "ADMIN";
  const paseVencido = invitado && authRequired;
  const minNextBid = lot?.minNextBid ?? 0;
  const increment = lot?.bidIncrement ?? 0;
  const { silenciado, expulsado } = sanciones;

  // Modo de créditos que eligió el admin: todo el monto (CREDITO), un % de
  // garantía (GARANTIA) o nada (SIN_CREDITO). Mientras carga, como siempre.
  const configCreditos = useConfigCreditos();
  const modoCredito = configCreditos?.modo ?? "CREDITO";
  const porcentajeGarantia = configCreditos?.porcentajeGarantia ?? 100;
  const factorCredito =
    modoCredito === "SIN_CREDITO"
      ? 0
      : modoCredito === "GARANTIA"
        ? porcentajeGarantia / 100
        : 1;
  const usaCredito = factorCredito > 0;
  /** Crédito que tiene que tener disponible para ofertar ese monto */
  const creditoNecesario = (monto: number) => Math.ceil(monto * factorCredito);

  const [currentBid, setCurrentBid] = useState(0);
  // Crédito para pujar: lo disponible (saldo - reservas). Si ya va ganando
  // este lote, su reserva en este lote se reemplaza con la nueva puja, así
  // que también cuenta para la validación.
  const userCredits = user?.availableCredit ?? 0;
  const vaGanando = Boolean(user && lot?.leaderId === user.id);
  const reservadoEnEsteLote =
    vaGanando && lot ? creditoNecesario(lot.currentPrice ?? 0) : 0;
  const creditoParaEsteLote = userCredits + reservadoEnEsteLote;
  // Visor de fotos del lote: en qué foto se abrió (null = cerrado)
  const [visorFoto, setVisorFoto] = useState<number | null>(null);
  const cerrarVisor = useCallback(() => setVisorFoto(null), []);
  const [newMessage, setNewMessage] = useState("");
  // Usuario: el próximo mensaje va solo al martillero
  const [privado, setPrivado] = useState(false);
  // Martillero/admin: a quién le está contestando en privado
  const [respondiendoA, setRespondiendoA] = useState<{ userId: string; user: string } | null>(null);
  const [reenvio, setReenvio] = useState<"idle" | "enviando" | "enviado">(
    "idle",
  );

  // "Te superaron": iba ganando este lote y otro ofertó más
  const [superado, setSuperado] = useState(false);
  const liderAnterior = useRef<{
    lotId: string | null;
    leaderId: string | null;
  }>({ lotId: null, leaderId: null });
  useEffect(() => {
    const previo = liderAnterior.current;
    const mismoLote = previo.lotId === (lot?.id ?? null);
    if (!mismoLote) setSuperado(false);
    else if (
      user &&
      previo.leaderId === user.id &&
      lot?.leaderId &&
      lot.leaderId !== user.id
    )
      setSuperado(true);
    else if (vaGanando) setSuperado(false);
    liderAnterior.current = {
      lotId: lot?.id ?? null,
      leaderId: lot?.leaderId ?? null,
    };
  }, [lot?.id, lot?.leaderId, user, vaGanando]);

  // Cada puja o cambio de lote puede reservar/liberar crédito: refrescamos
  // el saldo disponible del usuario
  useEffect(() => {
    if (user) refreshUser();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lot?.id, lot?.currentPrice]);

  // Cambió el lote en remate: cerrar el visor y limpiar el aviso de puja
  useEffect(() => {
    setVisorFoto(null);
    setAviso((a) => (a?.donde === "puja" ? null : a));
  }, [lot?.id]);

  // Otro remate u otro lote: la oferta que estaba armando no sirve más,
  // arranca de la oferta mínima del lote nuevo
  const minimaRef = useRef(minNextBid);
  useEffect(() => {
    minimaRef.current = minNextBid;
  });
  useEffect(() => {
    setCurrentBid(minimaRef.current);
  }, [id, lot?.id]);

  // Otro remate: sin avisos ni "te superaron" del anterior
  useEffect(() => {
    setAviso(null);
    setSuperado(false);
    setNewMessage("");
  }, [id]);

  // ---------- Moderación del chat (martillero / admin, solo este remate)
  const [sancionados, setSancionados] = useState<Record<string, string[]>>({});
  const cargarSanciones = useCallback(() => {
    if (!id || !esMartillero) return;
    api
      .get<{ sanctions: { userId: string; type: string }[] }>(
        `/subastas/${id}/sanciones`,
      )
      .then(({ sanctions }) => {
        const porUsuario: Record<string, string[]> = {};
        for (const s of sanctions)
          (porUsuario[s.userId] ??= []).push(s.type);
        setSancionados(porUsuario);
      })
      .catch(() => undefined);
  }, [id, esMartillero]);
  useEffect(() => {
    cargarSanciones();
  }, [cargarSanciones]);

  const puedeModerar = (m: ChatMessage) =>
    Boolean(m.id && m.userId && m.userId !== user?.id);

  /** "Privado", "Privado de Juan" o "Privado para Juan" según quién lo mire */
  const etiquetaPrivado = (m: ChatMessage) => {
    if (!esMartillero) return "Privado con el martillero";
    if (!m.staff) return `Privado de ${m.user}`;
    const destino = messages.find((x) => x.userId === m.privateUserId && !x.staff);
    return destino ? `Privado para ${destino.user}` : "Privado";
  };

  const sancionar = (m: ChatMessage, tipo: "SILENCIADO" | "EXPULSADO") => {
    if (!id || !m.userId) return;
    const pregunta =
      tipo === "SILENCIADO"
        ? `¿Silenciar a ${m.user}? No va a poder escribir en el chat de este remate.`
        : `¿Expulsar a ${m.user}? No va a poder ofertar ni escribir en este remate.`;
    if (!window.confirm(pregunta)) return;
    ultimaAccion.current = "chat";
    api
      .post(`/subastas/${id}/sanciones`, { userId: m.userId, type: tipo })
      .then(cargarSanciones)
      .catch((err) =>
        setAviso({
          texto:
            err instanceof ApiError ? err.message : "No se pudo aplicar la sanción.",
          donde: "chat",
        }),
      );
  };

  // Si alguien pujó y la oferta que estaba armando quedó por debajo del
  // mínimo, la subimos al mínimo nuevo
  useEffect(() => {
    setCurrentBid((v) => (v < minNextBid ? minNextBid : v));
  }, [minNextBid]);

  // Cambió el precio: el error de puja anterior (p. ej. "la oferta mínima
  // es ...") ya no aplica
  useEffect(() => {
    setAviso((a) => (a?.donde === "puja" ? null : a));
  }, [lot?.currentPrice]);

  // Último "¡Adjudicado!" (lo agrega useAuctionRoom al recibir lot:sold)
  const adjudicacion = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m.id && m.user === "Martillero" && m.text.startsWith("¡Adjudicado"))
        return { clave: i, texto: m.text };
    }
    return null;
  }, [messages]);
  const [adjudicacionVisible, setAdjudicacionVisible] = useState<number | null>(
    null,
  );
  useEffect(() => {
    if (!adjudicacion) return;
    setAdjudicacionVisible(adjudicacion.clave);
    const t = setTimeout(
      () => setAdjudicacionVisible(null),
      AVISO_ADJUDICADO_MS,
    );
    return () => clearTimeout(t);
  }, [adjudicacion]);

  // Últimos lotes adjudicados del remate (los manda el backend con el
  // estado de la sala; se actualiza solo después de cada lot:sold)
  const adjudicados = state?.adjudicados ?? [];
  const miNombre = user ? `${user.firstName} ${user.lastName}` : null;

  const scrollRef = useRef<HTMLDivElement>(null);
  // Toda la sala (fotos, cámara, chat y barra de oferta) va a pantalla completa
  const escenarioRef = useRef<HTMLDivElement>(null);
  const puedePantallaCompleta = typeof document !== "undefined" && document.fullscreenEnabled;
  const pantallaCompleta = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    else escenarioRef.current?.requestFullscreen?.().catch(() => undefined);
  };

  // Cámara del martillero: por WebRTC (casi sin demora) o, con OBS/rtsp, HLS
  const videoHls = auction?.videoMode === "obs" || auction?.videoMode === "rtsp";
  const camara = useCamaraEspectador(videoHls ? null : socket, id);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const formattedBid = currentBid.toLocaleString("es-AR");

  const onBidInputChange = (value: string) => {
    const numericValue = value.replace(/[^0-9]/g, "");
    setCurrentBid(numericValue ? parseInt(numericValue, 10) : 0);
  };

  const increaseBid = () => setCurrentBid((v) => v + increment);
  const decreaseBid = () =>
    setCurrentBid((v) => (v - increment >= minNextBid ? v - increment : v));

  const onlyNumbers = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !/[0-9]/.test(event.key)
    ) {
      event.preventDefault();
    }
  };

  const errorPuja = (texto: string) => setAviso({ texto, donde: "puja" });

  const reenviarVerificacion = () => {
    if (!user) return;
    setReenvio("enviando");
    api
      .post("/auth/resend-verification", { email: user.email })
      .then(() => setReenvio("enviado"))
      .catch((err) => {
        setReenvio("idle");
        errorPuja(
          err instanceof ApiError
            ? err.message
            : "No se pudo reenviar el mail.",
        );
      });
    // Por si ya lo verificó en otra pestaña: el próximo click ya lo toma
    refreshUser();
  };

  const placeOffer = () => {
    const amount = currentBid;
    ultimaAccion.current = "puja";
    setAviso(null);

    // Las reglas de ingreso (sesión, mail verificado, datos y crédito) se
    // muestran antes en el panel; acá se vuelven a validar por las dudas.
    if (!user) {
      navigate(`/registro?volver=${encodeURIComponent(aquiMismo)}`);
      return;
    }
    if (!user.emailVerified) {
      errorPuja(
        "Verificá tu mail para poder ofertar: revisá tu casilla (y la carpeta de spam).",
      );
      refreshUser();
      return;
    }
    if (!user.profileComplete) {
      navigate(`/datos?volver=${encodeURIComponent(aquiMismo)}`);
      return;
    }
    if (usaCredito && creditoParaEsteLote <= 0) {
      navigate("/creditos");
      return;
    }

    if (!lot) {
      errorPuja("No hay ningún lote en remate en este momento.");
      return;
    }

    // Va ganando: el botón está gris, no hay nada que avisar
    if (vaGanando) return;

    if (!amount || amount <= 0) {
      errorPuja("Ingresá un monto válido.");
      return;
    }

    if (usaCredito && creditoNecesario(amount) > creditoParaEsteLote) {
      errorPuja(
        modoCredito === "GARANTIA"
          ? `Para esta oferta necesitás una garantía de ${pesos(creditoNecesario(amount))} (${porcentajeGarantia} % de la oferta); tenés ${pesos(creditoParaEsteLote)} disponibles.`
          : `No tenés crédito suficiente para esta oferta (disponible: ${pesos(creditoParaEsteLote)}).`,
      );
      return;
    }

    if (amount < minNextBid) {
      errorPuja(`La oferta mínima es ${pesos(minNextBid)}.`);
      return;
    }

    // La confirmación llega por el socket (bid:new + mensaje en el chat)
    placeBid(lot.id, amount);
    registrarEvento('oferta');
  };

  const sendMessage = () => {
    ultimaAccion.current = "chat";
    if (!newMessage.trim()) return;
    if (!user) {
      setAviso({
        texto: "Como invitado podés leer el chat, pero no escribir.",
        donde: "chat",
      });
      return;
    }
    if (silenciado || expulsado) return;
    setAviso((a) => (a?.donde === "chat" ? null : a));
    // El mensaje vuelve por el socket a toda la sala (incluido uno mismo);
    // los privados, solo a ese usuario y al martillero
    if (esMartillero && respondiendoA) {
      emitMessage(newMessage, { paraUserId: respondiendoA.userId });
    } else {
      emitMessage(newMessage, { privado: !esMartillero && privado });
    }
    setNewMessage("");
  };

  const onChatKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      sendMessage();
    }
  };

  // ---------- Datos para mostrar

  const imagenes = lot ? lot.images.map(uploadUrl) : [];
  const loteVisor: LoteCatalogo | null = lot
    ? {
        id: lot.id,
        numero: lot.number,
        numeroTexto: textoNumeroLote(lot.number, lot.bis),
        titulo: lot.title,
        ...partirDescripcion(lot.description),
        etiqueta: lot.currentPrice != null ? `PRECIO ACTUAL ${pesos(lot.currentPrice)}` : "SIN BASE",
        imagenes,
      }
    : null;
  const descripcion = lot ? partirDescripcion(lot.description) : null;

  /** Texto del estado de la sala cuando no hay lote para mostrar */
  const mensajeSala = paseVencido
    ? "Este link de invitado venció o fue revocado."
    : !state
      ? (error ?? "Conectando con la sala…")
      : auction?.status === "FINALIZADA"
        ? "La subasta finalizó. ¡Gracias por participar!"
        : auction?.status === "CANCELADA"
          ? "La subasta fue cancelada."
          : "No quedan lotes en remate.";

  const pastilla =
    auction?.status === "ACTIVA" || !auction
      ? { texto: "En vivo", activa: true }
      : auction.status === "PROXIMA"
        ? { texto: "Próximamente", activa: false }
        : {
            texto: auction.status === "FINALIZADA" ? "Finalizada" : "Cancelada",
            activa: false,
          };

  /** Qué le falta al usuario para poder ofertar (reglas de ingreso) */
  const renderRequisito = () => {
    // Martillero / admin: no ofertan (los controles quedan grises)
    if (esMartillero) return null;
    if (expulsado) {
      return (
        <Requisito
          titulo="El martillero te expulsó de este remate"
          texto="Ya no podés ofertar ni escribir en el chat de esta subasta."
        >
          <Boton variante="contorno" to="/subastas">
            Ver otras subastas
          </Boton>
        </Requisito>
      );
    }
    if (paseVencido) {
      return (
        <Requisito
          titulo="El link de invitado ya no es válido"
          texto="Pedile un link nuevo al martillero o creá tu cuenta para participar."
        >
          <Boton
            variante="verde"
            flecha
            to={`/registro?volver=${encodeURIComponent(aquiMismo)}`}
          >
            Crear mi cuenta
          </Boton>
        </Requisito>
      );
    }
    if (!user) {
      return (
        <Requisito
          titulo="Estás mirando como invitado"
          texto="Podés ver la transmisión y leer el chat. Para ofertar necesitás una cuenta."
        >
          <Boton
            variante="verde"
            flecha
            to={`/registro?volver=${encodeURIComponent(aquiMismo)}`}
          >
            Crear cuenta para ofertar
          </Boton>
        </Requisito>
      );
    }
    if (!user.emailVerified) {
      return (
        <Requisito
          titulo="Verificá tu mail para ofertar"
          texto="Te mandamos un link de confirmación: revisá tu casilla (y la carpeta de spam)."
        >
          {reenvio === "enviado" ? (
            <p className={styles.requisitoOk} role="status">
              Listo, te reenviamos el mail. Cuando confirmes tu cuenta vas a
              poder ofertar.
            </p>
          ) : (
            <Boton
              variante="verde"
              onClick={reenviarVerificacion}
              disabled={reenvio === "enviando"}
            >
              {reenvio === "enviando" ? "Reenviando…" : "Reenviar el mail"}
            </Boton>
          )}
        </Requisito>
      );
    }
    if (!user.profileComplete) {
      return (
        <Requisito
          titulo="Completá tus datos para ofertar"
          texto="Antes de tu primera oferta necesitamos tus datos personales."
        >
          <Boton
            variante="verde"
            flecha
            to={`/datos?volver=${encodeURIComponent(aquiMismo)}`}
          >
            Completar mis datos
          </Boton>
        </Requisito>
      );
    }
    if (
      modoCredito === "GARANTIA" &&
      lot &&
      creditoParaEsteLote < creditoNecesario(minNextBid)
    ) {
      return (
        <Requisito
          titulo="Necesitás crédito de garantía"
          texto={`Para ofertar tenés que tener disponible el ${porcentajeGarantia} % de la oferta (${pesos(creditoNecesario(minNextBid))} para la oferta mínima).`}
        >
          <Boton variante="verde" flecha to="/creditos">
            Cargar crédito
          </Boton>
        </Requisito>
      );
    }
    if (modoCredito === "CREDITO" && creditoParaEsteLote <= 0) {
      return (
        <Requisito
          titulo="No tenés crédito disponible"
          texto="Cargá crédito para poder ofertar en este remate."
        >
          <Boton variante="verde" flecha to="/creditos">
            Cargar crédito
          </Boton>
        </Requisito>
      );
    }
    return null;
  };

  const requisito = renderRequisito();
  // Si ya va ganando el lote no puede volver a ofertar (no tiene sentido
  // subirse el precio a uno mismo): el botón queda gris hasta que lo superen
  // El monto sí se puede ir armando aunque vaya ganando (para contraofertar
  // rápido apenas lo superen); solo el botón OFERTAR queda gris
  const puedeArmarOferta = !requisito && Boolean(lot) && !esMartillero;
  const puedeOfertar = puedeArmarOferta && !vaGanando;

  return (
    <div className={styles.pagina}>
      <div className={styles.contenedor}>
        {/* ---------- Cabecera */}
        <header className={styles.cabecera}>
          <nav className={styles.migas} aria-label="Ubicación">
            <Link to="/">Inicio</Link> / <Link to="/subastas">Subastas</Link> /{" "}
            {id && (
              <Link to={`/subastas/${id}`} target="_blank" rel="noopener noreferrer">
                {auction?.title ?? "Catálogo"}
              </Link>
            )}
          </nav>

          {/* Cabecera compacta: el video y el panel para ofertar tienen que
              entrar juntos en la pantalla sin bajar */}
          <div className={styles.cabeceraFila}>
            <div className={styles.cabeceraTexto}>
              <div className={styles.filaTitulo}>
                <span
                  className={`${styles.pastilla} ${pastilla.activa ? styles.pastillaVivo : ""}`}
                >
                  {pastilla.activa && (
                    <span className={styles.puntoVivo} aria-hidden="true" />
                  )}
                  {pastilla.texto}
                </span>
                <h1 className={styles.titulo}>
                  {auction?.title ?? "Sala en vivo"}
                </h1>
              </div>
              {auction?.location && (
                <p className={styles.ubicacion}>
                  <img
                    src="/assets/figma/icono-ubicacion.svg"
                    alt=""
                    width={14}
                    height={14}
                  />
                  {auction.location}
                </p>
              )}
            </div>

            <div className={styles.cabeceraAcciones}>
              {esMartillero && (
                <Boton
                  variante="oscuro"
                  to={`/subastas/${id}/martillero`}
                  flecha
                >
                  Panel del martillero
                </Boton>
              )}
              {/* En otra pestaña: así no se sale de la sala en vivo */}
              {id && (
                <Boton variante="contorno" href={`/subastas/${id}`}>
                  Ver catálogo
                </Boton>
              )}
            </div>
          </div>
        </header>

        {/* ---------- Escenario (pedido del cliente, nov 2026): descripción
            del lote | fotos del lote en carrusel | cámara del martillero y
            chat; abajo la barra para ofertar. En el celular: cámara → fotos
            → ofertar → chat → descripción. */}
        <div className={styles.escenario} ref={escenarioRef}>
          <aside className={styles.descripcion} aria-labelledby="titulo-lote">
            {lot ? (
              <>
                <p className={styles.loteEtiquetas}>
                  <span>Lote {textoNumeroLote(lot.number, lot.bis)}</span>
                </p>
                <h2 id="titulo-lote" className={styles.loteTitulo}>
                  {lot.title}
                </h2>
                {descripcion?.resumen && (
                  <p className={styles.loteResumen}>
                    <TextoFormato texto={descripcion.resumen} />
                  </p>
                )}
                {descripcion?.detalle.map((parrafo, i) => (
                  <p key={i} className={styles.loteDetalle}>
                    <TextoFormato texto={parrafo} />
                  </p>
                ))}
              </>
            ) : (
              <p className={styles.salaMensaje} role="status">
                {mensajeSala}
              </p>
            )}
          </aside>

          <section className={styles.video} aria-label="Fotos del lote en remate">
            {lot && (
              <CarruselFotos
                key={lot.id}
                imagenes={imagenes}
                titulo={lot.title}
                onAbrir={setVisorFoto}
              />
            )}

              {adjudicacion && adjudicacionVisible === adjudicacion.clave && (
                <p className={styles.adjudicado} role="status">
                  <img
                    src="/assets/figma/icono-martillo.svg"
                    alt=""
                    width={18}
                    height={18}
                  />
                  {adjudicacion.texto}
                </p>
              )}

              {lot && (
                <p className={styles.seVende}>
                  <span className={styles.seVendeLote}>Lote {textoNumeroLote(lot.number, lot.bis)}</span>
                  <span>
                    {lot.currentPrice != null ? (
                      <>
                        Se vende en <strong>{pesos(lot.currentPrice)}</strong>
                      </>
                    ) : (
                      <strong>Sin base</strong>
                    )}
                  </span>
                </p>
              )}
              {puedePantallaCompleta && (
                <button
                  type="button"
                  className={styles.pantallaCompleta}
                  onClick={pantallaCompleta}
                  aria-label="Pantalla completa"
                  title="Pantalla completa"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
                  </svg>
                </button>
              )}
            </section>

            {/* ---------- Cámara del martillero (arriba del chat) */}
            <section className={styles.camara} aria-label="Cámara del martillero">
              {videoHls ? (
                id && (
                  <LivePlayer
                    auctionId={id}
                    pantallaCompletaDe={escenarioRef}
                    camaraPrendida={Boolean(auction?.cameraOn)}
                    token={user ? getToken() : null}
                    pase={pase}
                    placeholder={<CamaraApagada />}
                  />
                )
              ) : (
                <CamaraVivo stream={camara.stream} placeholder={<CamaraApagada />} />
              )}
              <p className={styles.martilleros}>
                {/* Con la cámara prendida: quién está transmitiendo */}
                <span className={styles.martillerosLabel}>
                  {camara.nombre ? 'Martillero' : 'Martilleros'}
                </span>
                <span>{camara.nombre ?? NOMBRES_MARTILLEROS}</span>
              </p>
            </section>

            {/* ---------- Panel para ofertar (barra debajo del video) */}
            <section
              className={styles.ofertar}
              aria-labelledby="titulo-ofertar"
            >
              <div className={styles.ofertarInfo}>
                <div className={styles.ofertarCabecera}>
                  {/* El título del lote ya está en la descripción: acá solo para lectores de pantalla */}
                  <h2 id="titulo-ofertar" className={styles.oculto}>
                    {lot ? `Lote ${textoNumeroLote(lot.number, lot.bis)} · ${lot.title}` : "Lote en remate"}
                  </h2>
                  {vaGanando && (
                    <span
                      className={`${styles.estadoPuja} ${styles.ganando}`}
                      role="status"
                    >
                      ✓ Vas ganando
                    </span>
                  )}
                  {!vaGanando && superado && (
                    <span
                      className={`${styles.estadoPuja} ${styles.superado}`}
                      role="status"
                    >
                      Te superaron
                    </span>
                  )}
                </div>

                {lot ? (
                  <dl className={styles.precios}>
                    <div>
                      <dt>Precio actual</dt>
                      <dd className={styles.precioActual}>
                        {lot.currentPrice != null ? pesos(lot.currentPrice) : "Sin base"}
                      </dd>
                    </div>
                    <div>
                      <dt>Oferta mínima</dt>
                      <dd>{pesos(minNextBid)}</dd>
                    </div>
                    <div>
                      <dt>Incremento</dt>
                      <dd>{pesos(increment)}</dd>
                    </div>
                  </dl>
                ) : (
                  <p className={styles.salaMensaje} role="status">
                    {mensajeSala}
                  </p>
                )}
              </div>

              <div className={styles.ofertarAccion}>
                {requisito}

                {!requisito && lot && (
                  <div className={styles.pujaFila}>
                    <div className={styles.selector}>
                      <button
                        type="button"
                        className={`${styles.paso} ${styles.pasoMenos}`}
                        onClick={decreaseBid}
                        disabled={
                          !puedeArmarOferta || currentBid - increment < minNextBid
                        }
                        aria-label={`Bajar ${pesos(increment)}`}
                      >
                        −
                      </button>
                      <div className={styles.monto}>
                        <label
                          htmlFor="monto-oferta"
                          className={styles.montoLabel}
                        >
                          Tu oferta
                        </label>
                        <div className={styles.montoCampo}>
                          <span aria-hidden="true">$</span>
                          <input
                            id="monto-oferta"
                            type="text"
                            inputMode="numeric"
                            autoComplete="off"
                            className={styles.montoInput}
                            value={formattedBid}
                            style={{
                              width: `${Math.max(formattedBid.length, 1) + 0.5}ch`,
                            }}
                            onChange={(e) => onBidInputChange(e.target.value)}
                            onKeyDown={onlyNumbers}
                            disabled={!puedeArmarOferta}
                          />
                        </div>
                      </div>
                      <button
                        type="button"
                        className={`${styles.paso} ${styles.pasoMas}`}
                        onClick={increaseBid}
                        disabled={!puedeArmarOferta}
                        aria-label={`Subir ${pesos(increment)}`}
                      >
                        +
                      </button>
                    </div>
                    <button
                      type="button"
                      className={styles.botonOfertar}
                      onClick={placeOffer}
                      disabled={!puedeOfertar}
                    >
                      Ofertar
                      <span aria-hidden="true">→</span>
                    </button>
                  </div>
                )}

                {user && !esMartillero && usaCredito && !expulsado && (
                  <p className={styles.creditos}>
                    Tus créditos: <strong>{pesos(userCredits)}</strong>
                    {vaGanando && lot && (
                      <span>
                        {" "}
                        · {pesos(reservadoEnEsteLote)} reservados en este lote
                      </span>
                    )}
                  </p>
                )}
              </div>

              {aviso?.donde === "puja" && (
                <Aviso tipo="error" className={styles.aviso}>
                  {aviso.texto}
                </Aviso>
              )}
            </section>

          {/* ---------- Chat, debajo de la cámara */}
          <aside className={styles.lateral}>
            <section className={styles.chat} aria-labelledby="titulo-chat">
              <h2 id="titulo-chat" className={styles.chatTitulo}>
                Chat en vivo{" "}
                <span className={styles.puntoVivo} aria-hidden="true" />
              </h2>
              <div
                className={styles.chatMensajes}
                ref={scrollRef}
                aria-live="polite"
                aria-relevant="additions"
              >
                {messages.length === 0 && (
                  <p className={styles.vacio}>Todavía no hay mensajes.</p>
                )}
                {messages.map((msg, i) => (
                  <p
                    className={`${styles.mensaje} ${msg.isOffer ? styles.mensajeOferta : ""} ${!msg.id ? styles.mensajeSistema : ""} ${msg.anulada ? styles.mensajeAnulado : ""} ${msg.staff ? styles.mensajeStaff : ""} ${msg.privateUserId ? styles.mensajePrivado : ""}`}
                    key={msg.id ?? `local-${i}`}
                  >
                    {msg.privateUserId && (
                      <span className={styles.etiquetaPrivado}>
                        {etiquetaPrivado(msg)}
                      </span>
                    )}
                    <span className={styles.mensajeUsuario}>
                      {msg.user}
                      {msg.staff && <span className={styles.insigniaStaff}>Martillero</span>}
                    </span>
                    <span className={styles.mensajeTexto}>
                      {msg.text}
                      {msg.anulada && " (anulada)"}
                    </span>
                    <span className={styles.mensajeHora}>{msg.time}</span>
                    {esMartillero && puedeModerar(msg) && !msg.staff && (
                      <span className={styles.moderar}>
                        <button
                          type="button"
                          onClick={() => {
                            setRespondiendoA({ userId: msg.userId!, user: msg.user });
                            document.getElementById("mensaje-chat")?.focus();
                          }}
                        >
                          Responder en privado
                        </button>
                        {sancionados[msg.userId!]?.includes("EXPULSADO") ? (
                          <span>Expulsado</span>
                        ) : (
                          <>
                            {sancionados[msg.userId!]?.includes("SILENCIADO") ? (
                              <span>Silenciado</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => sancionar(msg, "SILENCIADO")}
                              >
                                Silenciar
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => sancionar(msg, "EXPULSADO")}
                            >
                              Expulsar
                            </button>
                          </>
                        )}
                      </span>
                    )}
                  </p>
                ))}
              </div>
              {aviso?.donde === "chat" && (
                <Aviso tipo="error" className={styles.avisoChat}>
                  {aviso.texto}
                </Aviso>
              )}
              {esMartillero && respondiendoA && (
                <p className={styles.respondiendo}>
                  Respondiendo en privado a <strong>{respondiendoA.user}</strong>
                  <button type="button" onClick={() => setRespondiendoA(null)} aria-label="Dejar de responder en privado">
                    ✕
                  </button>
                </p>
              )}
              {user && !esMartillero && !silenciado && !expulsado && (
                <label className={styles.privadoSwitch}>
                  <input type="checkbox" checked={privado} onChange={(e) => setPrivado(e.target.checked)} />
                  Mensaje privado al martillero
                </label>
              )}
              <div className={styles.chatEntrada}>
                <label htmlFor="mensaje-chat" className={styles.oculto}>
                  Tu mensaje
                </label>
                <input
                  id="mensaje-chat"
                  type="text"
                  placeholder={
                    expulsado
                      ? "El martillero te expulsó de este remate"
                      : silenciado
                        ? "El martillero te silenció en este remate"
                        : user
                          ? respondiendoA
                            ? `Mensaje privado para ${respondiendoA.user}…`
                            : privado
                              ? "Mensaje privado al martillero…"
                              : "Tu mensaje…"
                          : "Solo lectura como invitado"
                  }
                  value={newMessage}
                  maxLength={500}
                  onChange={(e) => setNewMessage(e.target.value)}
                  onKeyDown={onChatKeyDown}
                  disabled={!user || silenciado || expulsado}
                />
                <button
                  type="button"
                  className={styles.enviar}
                  onClick={sendMessage}
                  disabled={!user || silenciado || expulsado}
                  aria-label="Enviar mensaje"
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    aria-hidden="true"
                  >
                    <line x1="22" y1="2" x2="11" y2="13" />
                    <polygon points="22 2 15 22 11 13 2 9 22 2" />
                  </svg>
                </button>
              </div>
            </section>
          </aside>
        </div>

        {/* ---------- Debajo: últimos lotes adjudicados */}
        <div className={styles.inferior}>
          <section
            className={styles.historial}
            aria-labelledby="titulo-historial"
          >
            <Etiqueta className={styles.etiquetaSeccion}>
              Últimos adjudicados
            </Etiqueta>
            <h2 id="titulo-historial" className={styles.oculto}>
              Últimos adjudicados
            </h2>
            {adjudicados.length === 0 ? (
              <p className={styles.vacio}>
                Todavía no se adjudicó ningún lote.
              </p>
            ) : (
              <ol className={styles.historialLista}>
                {adjudicados.map((a, i) => (
                  <li
                    key={a.lotId}
                    className={`${styles.historialItem} ${styles.adjudicadoItem} ${i === 0 ? styles.historialPrimero : ""}`}
                  >
                    <span className={styles.historialQuien}>
                      Lote {textoNumeroLote(a.number, a.bis)} · {a.title}
                    </span>
                    <span className={styles.historialQuien}>
                      {a.winner}
                      {miNombre === a.winner && (
                        <span className={styles.vos}> (vos)</span>
                      )}
                    </span>
                    <span className={styles.historialMonto}>
                      ${a.amount.toLocaleString("es-AR")}
                    </span>
                    <span className={styles.historialHora}>
                      {a.soldAt
                        ? new Date(a.soldAt).toLocaleTimeString("es-AR", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : ""}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </div>

      {visorFoto !== null && loteVisor && (
        <VisorLote lote={loteVisor} fotoInicial={visorFoto} onCerrar={cerrarVisor} />
      )}
    </div>
  );
}

/** Recuadro de la cámara cuando el martillero no está transmitiendo. */
function CamaraApagada() {
  return (
    <div className={styles.sinVideo}>
      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.2} aria-hidden="true">
        <path d="M15 10l4.55-2.28A1 1 0 0 1 21 8.62v6.76a1 1 0 0 1-1.45.9L15 14" />
        <rect x="3" y="6" width="12" height="12" rx="1" />
      </svg>
      <p className={styles.sinVideoTitulo}>La cámara está apagada</p>
    </div>
  );
}

/** Lo que le falta al usuario para ofertar, con el botón para resolverlo. */
function Requisito({
  titulo,
  texto,
  children,
}: {
  titulo: string;
  texto: string;
  children: React.ReactNode;
}) {
  return (
    <div className={styles.requisito}>
      <div>
        <p className={styles.requisitoTitulo}>{titulo}</p>
        <p className={styles.requisitoTexto}>{texto}</p>
      </div>
      <div className={styles.requisitoAccion}>{children}</div>
    </div>
  );
}
