import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import Aviso from "../../components/ui/Aviso";
import { api, ApiError } from "../../services/api";
import type { ChatMessage } from "../../services/useAuctionRoom";
import styles from "./SubastaActiva.module.scss";

// Chat de la sala en vivo: público, privados con el martillero y, para el
// martillero/admin, moderación (silenciar / expulsar / responder en
// privado). Lo usan la sala (SubastaActiva) y el panel del martillero, con
// los mensajes y el envío de useAuctionRoom. El padre le pone key={auctionId}
// para que arranque vacío en cada remate.

interface Props {
  auctionId: string;
  messages: ChatMessage[];
  enviar: (text: string, opciones?: { privado?: boolean; paraUserId?: string }) => void;
  /** null = invitado (solo lee) */
  userId: string | null;
  esMartillero: boolean;
  silenciado?: boolean;
  expulsado?: boolean;
  /** Error del chat que mostrar (lo arma el padre con el onError del socket) */
  error: string | null;
  onError: (texto: string | null) => void;
  /** Se acaba de usar el chat (el padre ubica ahí el próximo error) */
  onAccion?: () => void;
  /** Se silenció o expulsó a alguien */
  onSancion?: () => void;
}

export default function ChatSala({
  auctionId,
  messages,
  enviar,
  userId,
  esMartillero,
  silenciado = false,
  expulsado = false,
  error,
  onError,
  onAccion,
  onSancion,
}: Props) {
  const [newMessage, setNewMessage] = useState("");
  // Usuario: el próximo mensaje va solo al martillero
  const [privado, setPrivado] = useState(false);
  // Martillero/admin: a quién le está contestando en privado
  const [respondiendoA, setRespondiendoA] = useState<{ userId: string; user: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // ---------- Moderación (martillero / admin, solo este remate)
  const [sancionados, setSancionados] = useState<Record<string, string[]>>({});
  const cargarSanciones = useCallback(() => {
    if (!esMartillero) return;
    api
      .get<{ sanctions: { userId: string; type: string }[] }>(`/subastas/${auctionId}/sanciones`)
      .then(({ sanctions }) => {
        const porUsuario: Record<string, string[]> = {};
        for (const s of sanctions) (porUsuario[s.userId] ??= []).push(s.type);
        setSancionados(porUsuario);
      })
      .catch(() => undefined);
  }, [auctionId, esMartillero]);
  useEffect(() => {
    cargarSanciones();
  }, [cargarSanciones]);

  const puedeModerar = (m: ChatMessage) => Boolean(m.id && m.userId && m.userId !== userId);

  /** "Privado", "Privado de Juan" o "Privado para Juan" según quién lo mire */
  const etiquetaPrivado = (m: ChatMessage) => {
    if (!esMartillero) return "Privado con el martillero";
    if (!m.staff) return `Privado de ${m.user}`;
    const destino = messages.find((x) => x.userId === m.privateUserId && !x.staff);
    return destino ? `Privado para ${destino.user}` : "Privado";
  };

  const sancionar = (m: ChatMessage, tipo: "SILENCIADO" | "EXPULSADO") => {
    if (!m.userId) return;
    const pregunta =
      tipo === "SILENCIADO"
        ? `¿Silenciar a ${m.user}? No va a poder escribir en el chat de este remate.`
        : `¿Expulsar a ${m.user}? No va a poder ofertar ni escribir en este remate.`;
    if (!window.confirm(pregunta)) return;
    onAccion?.();
    api
      .post(`/subastas/${auctionId}/sanciones`, { userId: m.userId, type: tipo })
      .then(() => {
        cargarSanciones();
        onSancion?.();
      })
      .catch((err) => onError(err instanceof ApiError ? err.message : "No se pudo aplicar la sanción."));
  };

  const sendMessage = () => {
    onAccion?.();
    if (!newMessage.trim()) return;
    if (!userId) {
      onError("Como invitado podés leer el chat, pero no escribir.");
      return;
    }
    if (silenciado || expulsado) return;
    onError(null);
    // El mensaje vuelve por el socket a toda la sala (incluido uno mismo);
    // los privados, solo a ese usuario y al martillero
    if (esMartillero && respondiendoA) {
      enviar(newMessage, { paraUserId: respondiendoA.userId });
    } else {
      enviar(newMessage, { privado: !esMartillero && privado });
    }
    setNewMessage("");
  };

  const onChatKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      sendMessage();
    }
  };

  const inputId = `mensaje-chat-${auctionId}`;

  return (
    <section className={styles.chat} aria-labelledby="titulo-chat">
      <h2 id="titulo-chat" className={styles.chatTitulo}>
        Chat en vivo <span className={styles.puntoVivo} aria-hidden="true" />
      </h2>
      <div className={styles.chatMensajes} ref={scrollRef} aria-live="polite" aria-relevant="additions">
        {messages.length === 0 && <p className={styles.vacio}>Todavía no hay mensajes.</p>}
        {messages.map((msg, i) => (
          <p
            className={`${styles.mensaje} ${msg.isOffer ? styles.mensajeOferta : ""} ${!msg.id ? styles.mensajeSistema : ""} ${msg.anulada ? styles.mensajeAnulado : ""} ${msg.staff ? styles.mensajeStaff : ""} ${msg.privateUserId ? styles.mensajePrivado : ""}`}
            key={msg.id ?? `local-${i}`}
          >
            {msg.privateUserId && <span className={styles.etiquetaPrivado}>{etiquetaPrivado(msg)}</span>}
            <span className={styles.mensajeUsuario}>
              {msg.user}
              {msg.staff && <span className={styles.insigniaStaff}>{msg.moderador ? 'Moderador' : 'Martillero'}</span>}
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
                    inputRef.current?.focus();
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
                      <button type="button" onClick={() => sancionar(msg, "SILENCIADO")}>
                        Silenciar
                      </button>
                    )}
                    <button type="button" onClick={() => sancionar(msg, "EXPULSADO")}>
                      Expulsar
                    </button>
                  </>
                )}
              </span>
            )}
          </p>
        ))}
      </div>
      {error && (
        <Aviso tipo="error" className={styles.avisoChat}>
          {error}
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
      {userId && !esMartillero && !silenciado && !expulsado && (
        <label className={styles.privadoSwitch}>
          <input type="checkbox" checked={privado} onChange={(e) => setPrivado(e.target.checked)} />
          Mensaje privado al martillero
        </label>
      )}
      <div className={styles.chatEntrada}>
        <label htmlFor={inputId} className={styles.oculto}>
          Tu mensaje
        </label>
        <input
          id={inputId}
          ref={inputRef}
          type="text"
          placeholder={
            expulsado
              ? "El martillero te expulsó de este remate"
              : silenciado
                ? "El martillero te silenció en este remate"
                : userId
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
          disabled={!userId || silenciado || expulsado}
        />
        <button
          type="button"
          className={styles.enviar}
          onClick={sendMessage}
          disabled={!userId || silenciado || expulsado}
          aria-label="Enviar mensaje"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <line x1="22" y1="2" x2="11" y2="13" />
            <polygon points="22 2 15 22 11 13 2 9 22 2" />
          </svg>
        </button>
      </div>
    </section>
  );
}
