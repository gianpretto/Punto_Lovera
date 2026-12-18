import { and, asc, eq, gte, lte } from 'drizzle-orm';
import { db } from '../config/db';
import { auctions } from '../db/schema';
import { broadcastRoomState } from './realtime.service';

/**
 * Cuando la cuenta regresiva llega a cero, la subasta pasa a ACTIVA
 * (pedido del cliente, nov 2026). Solo las publicadas. Además se sigue
 * abriendo sola si el martillero empieza a transmitir antes (live.service).
 * La sala abierta se entera por 'lot:change'.
 */
// Una subasta que quedó "próxima" con el horario vencido hace mucho (ej. se
// suspendió y nadie la actualizó) no se abre sola: la resuelve el admin.
const VENTANA_MS = 12 * 60 * 60 * 1000;

export async function abrirSubastasEnHorario() {
  const ahora = Date.now();
  const abiertas = await db
    .update(auctions)
    .set({ status: 'ACTIVA', updatedAt: new Date() })
    .where(
      and(
        eq(auctions.status, 'PROXIMA'),
        eq(auctions.published, true),
        lte(auctions.startsAt, new Date(ahora)),
        gte(auctions.startsAt, new Date(ahora - VENTANA_MS))
      )
    )
    .returning({ id: auctions.id });
  for (const { id } of abiertas) await broadcastRoomState(id).catch(() => undefined);
  return abiertas.map((a) => a.id);
}

// Antes se revisaba la base cada 15 s: eso no dejaba dormir a Neon (que se
// suspende tras unos minutos sin consultas) y gastaba la cuota de cómputo
// las 24 h. Ahora se calcula cuándo abre la próxima subasta y se programa
// un timer para ese momento; se recalcula cuando se crea, edita o borra una
// subasta (reprogramarApertura). Por las dudas se vuelve a mirar cada 6 h.
const RESYNC_MAX_MS = 6 * 60 * 60 * 1000;

let activa = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let generacion = 0;

/** Horario de la próxima subasta publicada PROXIMA que se abriría sola (o null). */
async function proximaApertura(): Promise<Date | null> {
  const [proxima] = await db
    .select({ startsAt: auctions.startsAt })
    .from(auctions)
    .where(
      and(
        eq(auctions.status, 'PROXIMA'),
        eq(auctions.published, true),
        gte(auctions.startsAt, new Date(Date.now() - VENTANA_MS))
      )
    )
    .orderBy(asc(auctions.startsAt))
    .limit(1);
  return proxima?.startsAt ?? null;
}

async function programar() {
  const mia = ++generacion;
  clearTimeout(timer);
  try {
    // Las que ya tendrían que estar abiertas (ej. el server estaba caído)
    await abrirSubastasEnHorario();
    const cuando = await proximaApertura();
    if (mia !== generacion || !activa) return;
    const espera = cuando ? Math.max(0, cuando.getTime() - Date.now()) : RESYNC_MAX_MS;
    timer = setTimeout(() => void programar(), Math.min(espera, RESYNC_MAX_MS));
  } catch (err) {
    console.error('No se pudo programar la apertura de subastas:', err);
    if (mia === generacion && activa) timer = setTimeout(() => void programar(), 60_000);
  }
  timer?.unref?.();
}

/** Lo arranca server.ts (los tests llaman a abrirSubastasEnHorario directo). */
export function iniciarAperturaAutomatica() {
  activa = true;
  void programar();
}

/** Se cambió una subasta (alta, horario, estado, publicada, baja): recalcular. */
export function reprogramarApertura() {
  if (activa) void programar();
}

/** Para los tests: corta el timer. */
export function detenerAperturaAutomatica() {
  activa = false;
  generacion++;
  clearTimeout(timer);
}
