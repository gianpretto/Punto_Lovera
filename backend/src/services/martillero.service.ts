import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { db } from '../config/db';
import { auctions, auctionSanctions, bids, floorBidders, lots, users } from '../db/schema';
import { Errors } from '../utils/AppError';
import { getCurrentLot, ORDEN_LOTES } from './auction.service';
import { minNextBidOf, mismoEstadoDePuja } from './bid.service';

/**
 * Controles del martillero en vivo (pedido del cliente, nov 2026): corregir
 * el precio y quién va ganando, cambiar el incremento o fijar la próxima
 * oferta mínima, anular ofertas (ej. alguien que oferta en joda) y pasar al
 * siguiente lote. Las reservas de crédito se recalculan solas porque salen
 * de lots.leader_id / current_price (credit.service.ts).
 */

async function lotOfAuction(auctionId: string, lotId: string) {
  const [lot] = await db
    .select()
    .from(lots)
    .where(and(eq(lots.id, lotId), eq(lots.auctionId, auctionId)));
  if (!lot) throw Errors.notFound('Lote');
  if (lot.sold) throw Errors.badRequest('Este lote ya fue adjudicado');
  return lot;
}

export interface LiveLotChanges {
  currentPrice?: number;
  leaderId?: string | null;
  bidIncrement?: number;
  nextMinBid?: number | null;
}

export async function updateLiveLot(auctionId: string, lotId: string, changes: LiveLotChanges) {
  await lotOfAuction(auctionId, lotId);

  if (changes.leaderId) {
    // Solo alguien que ofertó (sin anular) en este lote puede quedar ganando
    const [bid] = await db
      .select({ id: bids.id })
      .from(bids)
      .where(
        and(eq(bids.lotId, lotId), eq(bids.userId, changes.leaderId), isNull(bids.floorBidderId), isNull(bids.voidedAt))
      )
      .limit(1);
    if (!bid) throw Errors.badRequest('Ese usuario no tiene ofertas válidas en este lote');
  }

  const set: Partial<typeof lots.$inferInsert> = { updatedAt: new Date() };
  if (changes.currentPrice !== undefined) set.currentPrice = String(changes.currentPrice);
  if (changes.leaderId !== undefined) {
    set.leaderId = changes.leaderId;
    // Elegir a un usuario (o a nadie) saca al postor de sala que iba ganando
    set.leaderFloorBidderId = null;
  }
  if (changes.bidIncrement !== undefined) set.bidIncrement = String(changes.bidIncrement);
  if (changes.nextMinBid !== undefined) set.nextMinBid = changes.nextMinBid === null ? null : String(changes.nextMinBid);

  const [updated] = await db.update(lots).set(set).where(eq(lots.id, lotId)).returning();
  return updated;
}

/**
 * Anula una oferta. Si era la que iba ganando, el lote vuelve a la mejor
 * oferta que queda sin anular (o al precio base, sin ganador).
 */
export async function voidBid(auctionId: string, bidId: string, reviewerId: string) {
  const [bid] = await db.select().from(bids).where(eq(bids.id, bidId));
  if (!bid) throw Errors.notFound('Oferta');
  const lot = await lotOfAuction(auctionId, bid.lotId);
  if (bid.voidedAt) throw Errors.badRequest('Esta oferta ya estaba anulada');

  return db.transaction(async (tx) => {
    await tx.update(bids).set({ voidedAt: new Date(), voidedById: reviewerId }).where(eq(bids.id, bidId));

    const [best] = await tx
      .select()
      .from(bids)
      .where(and(eq(bids.lotId, lot.id), isNull(bids.voidedAt)))
      .orderBy(desc(bids.amount), asc(bids.createdAt))
      .limit(1);

    // Se recalcula si la anulada era de quien va ganando (o no queda
    // ninguna). Si era de otro, el precio y el ganador no cambian.
    const eraDelQueGana = bid.floorBidderId
      ? lot.leaderFloorBidderId === bid.floorBidderId
      : lot.leaderId === bid.userId;
    if (eraDelQueGana || !best) {
      await tx
        .update(lots)
        .set({
          currentPrice: best ? best.amount : lot.startingPrice,
          leaderId: best && !best.floorBidderId ? best.userId : null,
          leaderFloorBidderId: best?.floorBidderId ?? null,
          nextMinBid: null,
          updatedAt: new Date(),
        })
        .where(eq(lots.id, lot.id));
    }
    return { bidId, lotId: lot.id };
  });
}

/**
 * Lote sin vender siguiente (o anterior) al que está en remate, en el orden
 * del catálogo (número y el "bis" después de su número).
 */
export async function adjacentLotId(auctionId: string, direccion: 1 | -1) {
  const current = await getCurrentLot(auctionId);
  if (!current) throw Errors.badRequest('No quedan lotes sin adjudicar');
  const pendientes = await db
    .select({ id: lots.id })
    .from(lots)
    .where(and(eq(lots.auctionId, auctionId), eq(lots.sold, false)))
    .orderBy(...ORDEN_LOTES);
  const i = pendientes.findIndex((l) => l.id === current.id);
  const otro = pendientes[i + direccion];
  if (!otro) {
    throw Errors.badRequest(direccion === 1 ? 'Este es el último lote sin adjudicar' : 'Este es el primer lote sin adjudicar');
  }
  return otro.id;
}

// ---------- Moderación (silenciar / expulsar, solo en ese remate) ----------

export type SanctionType = 'SILENCIADO' | 'EXPULSADO';

export async function listSanctions(auctionId: string) {
  return db.query.auctionSanctions.findMany({
    where: eq(auctionSanctions.auctionId, auctionId),
    orderBy: (s, { desc }) => desc(s.createdAt),
    with: { user: { columns: { firstName: true, lastName: true } } },
  });
}

export async function addSanction(auctionId: string, userId: string, type: SanctionType, createdById: string) {
  const [target] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  if (!target) throw Errors.notFound('Usuario');
  if (target.role !== 'USER') throw Errors.badRequest('No se puede sancionar al martillero ni a un administrador');

  const [sanction] = await db
    .insert(auctionSanctions)
    .values({ auctionId, userId, type, createdById })
    .onConflictDoNothing()
    .returning();
  // Ya estaba sancionado así: se devuelve la existente
  if (!sanction) {
    const [existing] = await db
      .select()
      .from(auctionSanctions)
      .where(
        and(eq(auctionSanctions.auctionId, auctionId), eq(auctionSanctions.userId, userId), eq(auctionSanctions.type, type))
      );
    return existing;
  }
  return sanction;
}

export async function removeSanction(auctionId: string, sanctionId: string) {
  const [removed] = await db
    .delete(auctionSanctions)
    .where(and(eq(auctionSanctions.id, sanctionId), eq(auctionSanctions.auctionId, auctionId)))
    .returning();
  if (!removed) throw Errors.notFound('Sanción');
  return removed;
}

export async function hasSanction(auctionId: string, userId: string, type: SanctionType) {
  const [row] = await db
    .select({ id: auctionSanctions.id })
    .from(auctionSanctions)
    .where(
      and(eq(auctionSanctions.auctionId, auctionId), eq(auctionSanctions.userId, userId), eq(auctionSanctions.type, type))
    );
  return Boolean(row);
}

// ---------- Postores de sala (pedido del cliente, dic 2026) ----------
// El martillero carga nombres en su panel y oferta a nombre de ellos con un
// botón (siempre la oferta mínima). Las ofertas quedan registradas con el
// martillero como autor (bids.user_id) y el postor (bids.floor_bidder_id);
// en el chat salen como "Pedro (sala)". Si gana un postor de sala, el lote
// queda vendido sin compra en la plataforma.

/** Al abrir el panel por primera vez, la subasta arranca con 4 postores */
const POSTORES_INICIALES = 4;

export const nombrePostorSala = (name: string) => `${name} (sala)`;

export async function listFloorBidders(auctionId: string) {
  let lista = await db
    .select()
    .from(floorBidders)
    .where(eq(floorBidders.auctionId, auctionId))
    .orderBy(asc(floorBidders.createdAt), asc(floorBidders.name));
  if (lista.length === 0) {
    const base = Date.now();
    lista = await db
      .insert(floorBidders)
      .values(
        Array.from({ length: POSTORES_INICIALES }, (_, i) => ({
          auctionId,
          name: `Postor ${i + 1}`,
          // createdAt distinto para que queden en orden
          createdAt: new Date(base + i),
        }))
      )
      .returning();
  }
  return lista;
}

export async function addFloorBidder(auctionId: string, name: string) {
  const [postor] = await db.insert(floorBidders).values({ auctionId, name }).returning();
  return postor;
}

async function floorBidderOf(auctionId: string, postorId: string) {
  const [postor] = await db
    .select()
    .from(floorBidders)
    .where(and(eq(floorBidders.id, postorId), eq(floorBidders.auctionId, auctionId)));
  if (!postor) throw Errors.notFound('Postor');
  return postor;
}

export async function renameFloorBidder(auctionId: string, postorId: string, name: string) {
  await floorBidderOf(auctionId, postorId);
  const [postor] = await db.update(floorBidders).set({ name }).where(eq(floorBidders.id, postorId)).returning();
  return postor;
}

/**
 * Oferta de un postor de sala en el lote en remate: la oferta mínima del
 * momento (precio + incremento, o la base si nadie ofertó). Mismo control
 * de concurrencia que las pujas de los usuarios (bid.service.ts).
 */
export async function placeFloorBid(auctionId: string, postorId: string, martilleroId: string) {
  const postor = await floorBidderOf(auctionId, postorId);
  for (let intento = 0; intento < 3; intento++) {
    const lot = await getCurrentLot(auctionId);
    if (!lot) throw Errors.badRequest('No hay ningún lote en remate');
    const [auction] = await db.select({ status: auctions.status }).from(auctions).where(eq(auctions.id, auctionId));
    if (auction?.status !== 'ACTIVA') throw Errors.badRequest('La subasta no está abierta');
    if (lot.leaderFloorBidderId === postor.id) throw Errors.badRequest(`${postor.name} ya va ganando este lote`);

    const amount = minNextBidOf(lot);
    const result = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(lots)
        .set({
          currentPrice: String(amount),
          leaderId: null,
          leaderFloorBidderId: postor.id,
          nextMinBid: null,
          updatedAt: new Date(),
        })
        .where(and(eq(lots.id, lot.id), eq(lots.sold, false), ...mismoEstadoDePuja(lot)))
        .returning();
      if (!updated) return null; // alguien ofertó justo antes: reintentar
      const [bid] = await tx
        .insert(bids)
        .values({ lotId: lot.id, userId: martilleroId, floorBidderId: postor.id, amount: String(amount) })
        .returning();
      return { bid, lot: updated, postor };
    });
    if (result) return result;
  }
  throw Errors.conflict('Hubo mucha actividad en este lote, probá de nuevo');
}
