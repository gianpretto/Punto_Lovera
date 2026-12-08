import { useEffect, useState } from 'react';
import { api, uploadUrl } from './api';
import { makeCountdown, type Countdown, type Subasta } from '../interfaces/subasta';

// Subastas reales del backend (GET /api/subastas y /api/subastas/:id),
// adaptadas a la forma que ya usan las tarjetas del diseño (interfaces/subasta).

export type AuctionStatus = 'PROXIMA' | 'ACTIVA' | 'FINALIZADA' | 'CANCELADA';

export interface AuctionApi {
  id: string;
  title: string;
  description: string;
  location: string;
  coverImageUrl: string | null;
  startsAt: string;
  status: AuctionStatus;
  /** Transmisión habilitada (la clave de OBS nunca llega al navegador) */
  cameraOn?: boolean;
  /** Publicada (la ve el público). Las ocultas solo le llegan al admin. */
  published?: boolean;
}

/**
 * Estado a mostrar: cuando la cuenta regresiva llega a cero, una subasta
 * PROXIMA ya se muestra ACTIVA (el backend la pasa a ACTIVA en unos segundos).
 */
export function estadoEfectivo(a: Pick<AuctionApi, 'status' | 'startsAt'>, now: number): AuctionStatus {
  if (a.status === 'PROXIMA' && new Date(a.startsAt).getTime() <= now) return 'ACTIVA';
  return a.status;
}

export interface LotApi {
  id: string;
  number: number;
  /** "12 bis": lote agregado con el mismo número que otro */
  bis?: boolean;
  title: string;
  description: string;
  /** Precio base: solo le llega al martillero/admin (el público ve "SIN BASE") */
  startingPrice?: string;
  /** null para el público mientras nadie ofertó (sería la base) */
  currentPrice: string | null;
  leaderId?: string | null;
  bidIncrement?: string;
  sold: boolean;
  images: { url: string; position: number }[];
}

export interface AuctionDetailApi extends AuctionApi {
  lots: LotApi[];
}

/** Ficha de la subasta sin los lotes (GET /subastas/:id?lots=false) */
export interface AuctionSummaryApi extends AuctionApi {
  lotCount: number;
}

export interface LotsPage {
  lots: LotApi[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
}

// Texto del pill de estado, igual que en el diseño ("PRÓXIMA" con tilde)
const ESTADO: Record<AuctionStatus, string> = {
  PROXIMA: 'PRÓXIMA',
  ACTIVA: 'ACTIVA',
  FINALIZADA: 'FINALIZADA',
  CANCELADA: 'CANCELADA',
};

/** "Miércoles 11/11/25", como en el diseño */
export function formatFecha(iso: string) {
  const d = new Date(iso);
  const dia = d.toLocaleDateString('es-AR', { weekday: 'long' });
  const fecha = d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' });
  return `${dia.charAt(0).toUpperCase()}${dia.slice(1)} ${fecha}`;
}

export function formatHora(iso: string) {
  return new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function countdownTo(iso: string, now: number): Countdown {
  let s = Math.max(0, Math.floor((new Date(iso).getTime() - now) / 1000));
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  return makeCountdown(d, h, m, s - m * 60);
}

export function toSubasta(a: AuctionApi, now: number): Subasta {
  return {
    id: a.id,
    estado: ESTADO[estadoEfectivo(a, now)],
    titulo: a.title,
    ubicacion: a.location,
    descripcion: a.description,
    fecha: formatFecha(a.startsAt),
    hora: formatHora(a.startsAt),
    countdown: countdownTo(a.startsAt, now),
  };
}

/** Reloj que avanza cada segundo (para las cuentas regresivas). */
export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export interface AuctionsPage {
  auctions: AuctionApi[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
}

/**
 * Una página de subastas, paginada en el backend
 * (GET /subastas?status=...&page=N&pageSize=M). Orden de la web: en vivo,
 * próximas (la más cercana primero) y terminadas (la más reciente primero).
 * Mientras carga otra página deja la anterior a la vista (no parpadea).
 */
export function useAuctionsPage(statuses: AuctionStatus[], page: number, pageSize: number) {
  const [data, setData] = useState<AuctionsPage | null>(null);
  const [error, setError] = useState(false);
  const status = statuses.join(',');

  useEffect(() => {
    let cancel = false;
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (status) query.set('status', status);
    api
      .get<AuctionsPage>(`/subastas?${query}`)
      .then((r) => {
        if (cancel) return;
        setData(r);
        setError(false);
      })
      .catch(() => !cancel && setError(true));
    return () => {
      cancel = true;
    };
  }, [status, page, pageSize]);

  return { data, error };
}

/**
 * La subasta que está en vivo ahora (o null). Para el aviso de la barra
 * negra del header: se vuelve a preguntar cada minuto y al cambiar de página.
 */
export function useSubastaEnVivo(clave: string) {
  const [enVivo, setEnVivo] = useState<AuctionApi | null>(null);
  useEffect(() => {
    let cancel = false;
    const pedir = () =>
      api
        .get<AuctionsPage>('/subastas?status=ACTIVA&page=1&pageSize=1')
        .then((r) => !cancel && setEnVivo(r.auctions[0] ?? null))
        .catch(() => undefined);
    pedir();
    const t = setInterval(pedir, 60_000);
    return () => {
      cancel = true;
      clearInterval(t);
    };
  }, [clave]);
  return enVivo;
}

/** Las primeras `cantidad` subastas de esos estados (en el orden de la web). */
export function useAuctions(statuses: AuctionStatus[], cantidad = 6) {
  const { data, error } = useAuctionsPage(statuses, 1, cantidad);
  return error ? [] : (data?.auctions ?? null);
}

export function useAuction(id: string | undefined) {
  const [auction, setAuction] = useState<AuctionSummaryApi | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [vuelta, setVuelta] = useState(0);

  useEffect(() => {
    if (!id) return;
    let cancel = false;
    api
      .get<{ auction: AuctionSummaryApi }>(`/subastas/${id}?lots=false`)
      .then(({ auction }) => !cancel && setAuction(auction))
      .catch((err) => !cancel && setError(err instanceof Error ? err.message : 'No se pudo cargar la subasta'));
    return () => {
      cancel = true;
    };
  }, [id, vuelta]);

  // Cuando llega la hora, el backend la pasa a ACTIVA: se vuelve a pedir
  // cada 5 s (hasta 2 minutos) para tener el estado real.
  const proxima = auction?.status === 'PROXIMA' ? auction.startsAt : null;
  useEffect(() => {
    if (!proxima) return;
    const falta = new Date(proxima).getTime() - Date.now();
    if (falta > 24 * 60 * 60 * 1000) return; // muy lejos: no hace falta
    let intervalo: ReturnType<typeof setInterval> | undefined;
    let fin: ReturnType<typeof setTimeout> | undefined;
    const arranque = setTimeout(() => {
      intervalo = setInterval(() => setVuelta((v) => v + 1), 5000);
      fin = setTimeout(() => clearInterval(intervalo), 120_000);
    }, Math.max(0, falta) + 2000);
    return () => {
      clearTimeout(arranque);
      clearInterval(intervalo);
      clearTimeout(fin);
    };
  }, [proxima]);

  return { auction, error };
}

/**
 * Una página del catálogo de bienes (GET /subastas/:id/lotes?page=N&pageSize=M),
 * por número de lote y con sus fotos. Deja la página anterior a la vista
 * mientras carga la siguiente.
 */
export function useAuctionLots(id: string | undefined, page: number, pageSize: number) {
  const [data, setData] = useState<LotsPage | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancel = false;
    api
      .get<LotsPage>(`/subastas/${id}/lotes?page=${page}&pageSize=${pageSize}`)
      .then((r) => !cancel && setData(r))
      .catch(() => !cancel && setData({ lots: [], total: 0, page, pageSize, pages: 1 }));
    return () => {
      cancel = true;
    };
  }, [id, page, pageSize]);

  return data;
}

export function lotImages(lot: LotApi): string[] {
  return [...lot.images].sort((a, b) => a.position - b.position).map((i) => uploadUrl(i.url));
}
