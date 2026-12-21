import { and, asc, count, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { db } from '../config/db';
import { auctions, bids, lotImages, lots } from '../db/schema';
import { reprogramarApertura } from './apertura.service';
import { removeUploadedFile } from '../middleware/upload.middleware';
import { Errors } from '../utils/AppError';

type AuctionStatus = (typeof auctions.$inferSelect)['status'];

/** Lista completa (admin y compatibilidad): por fecha de inicio. */
// Orden de los lotes: por número, y el "bis" justo después de su número
export const ORDEN_LOTES = [asc(lots.number), asc(lots.bis)];

// incluirOcultas: solo para el martillero/admin (las no publicadas)
// Las archivadas no salen en ninguna lista, salvo la de archivadas del admin
const filtro = (statuses: AuctionStatus[] | undefined, incluirOcultas: boolean, archivadas = false) =>
  and(
    archivadas ? isNotNull(auctions.archivedAt) : isNull(auctions.archivedAt),
    statuses?.length ? inArray(auctions.status, statuses) : undefined,
    incluirOcultas ? undefined : eq(auctions.published, true)
  );

export async function listAuctions(statuses?: AuctionStatus[], incluirOcultas = false, archivadas = false) {
  return db.query.auctions.findMany({
    where: filtro(statuses, incluirOcultas, archivadas),
    orderBy: (a, { asc }) => asc(a.startsAt),
    with: { lots: { columns: { id: true } } },
  });
}

/**
 * Una página de subastas para las listas públicas, en el orden de la web:
 * primero las en vivo, después las próximas (la más cercana primero) y al
 * final las terminadas (la más reciente primero). La base devuelve solo esa
 * página (LIMIT/OFFSET) y el total para el paginador.
 */
export async function listAuctionsPage(
  statuses: AuctionStatus[] | undefined,
  page: number,
  pageSize: number,
  incluirOcultas = false
) {
  const where = filtro(statuses, incluirOcultas);
  const [{ total }] = await db.select({ total: count() }).from(auctions).where(where);
  const pages = Math.max(1, Math.ceil(total / pageSize));

  const items = await db.query.auctions.findMany({
    where,
    orderBy: [
      sql`CASE ${auctions.status} WHEN 'ACTIVA' THEN 0 WHEN 'PROXIMA' THEN 1 WHEN 'FINALIZADA' THEN 2 ELSE 3 END`,
      sql`CASE WHEN ${auctions.status} IN ('FINALIZADA', 'CANCELADA') THEN NULL ELSE ${auctions.startsAt} END ASC NULLS LAST`,
      desc(auctions.startsAt),
      asc(auctions.id),
    ],
    limit: pageSize,
    offset: (page - 1) * pageSize,
    with: { lots: { columns: { id: true } } },
  });

  return { auctions: items, total, page, pageSize, pages };
}

export async function getAuctionById(id: string) {
  const auction = await db.query.auctions.findFirst({
    where: eq(auctions.id, id),
    with: {
      lots: {
        with: { images: true },
        orderBy: ORDEN_LOTES,
      },
    },
  });
  if (!auction) throw Errors.notFound('Subasta');
  return auction;
}

/** La subasta sin sus lotes (para el catálogo, que pide los lotes paginados aparte). */
export async function getAuctionSummary(id: string) {
  const auction = await db.query.auctions.findFirst({ where: eq(auctions.id, id) });
  if (!auction) throw Errors.notFound('Subasta');
  const [{ lotCount }] = await db.select({ lotCount: count() }).from(lots).where(eq(lots.auctionId, id));
  return { ...auction, lotCount };
}

/** Una página de lotes de una subasta (por número), con sus fotos. */
export async function listLotsPage(auctionId: string, page: number, pageSize: number, incluirOcultas = false) {
  const [auction] = await db
    .select({ id: auctions.id, published: auctions.published })
    .from(auctions)
    .where(eq(auctions.id, auctionId));
  if (!auction) throw Errors.notFound('Subasta');
  if (!auction.published && !incluirOcultas) throw Errors.notFound('Subasta');

  const [{ total }] = await db.select({ total: count() }).from(lots).where(eq(lots.auctionId, auctionId));
  const items = await db.query.lots.findMany({
    where: eq(lots.auctionId, auctionId),
    orderBy: ORDEN_LOTES,
    limit: pageSize,
    offset: (page - 1) * pageSize,
    with: { images: { orderBy: (i, { asc }) => asc(i.position) } },
  });
  return { lots: items, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

/**
 * Lote en remate ahora: el que eligió el martillero (si sigue sin vender)
 * o, si no eligió ninguno, el primer lote sin vender por número.
 */
export async function getCurrentLot(auctionId: string) {
  const [auction] = await db
    .select({ currentLotId: auctions.currentLotId })
    .from(auctions)
    .where(eq(auctions.id, auctionId));
  if (!auction) throw Errors.notFound('Subasta');

  if (auction.currentLotId) {
    const chosen = await db.query.lots.findFirst({
      where: and(eq(lots.id, auction.currentLotId), eq(lots.auctionId, auctionId)),
      with: { images: { orderBy: (i, { asc }) => asc(i.position) } },
    });
    if (chosen && !chosen.sold) return chosen;
  }

  const next = await db.query.lots.findFirst({
    where: and(eq(lots.auctionId, auctionId), eq(lots.sold, false)),
    orderBy: ORDEN_LOTES,
    with: { images: { orderBy: (i, { asc }) => asc(i.position) } },
  });
  return next ?? null;
}

export async function setCurrentLot(auctionId: string, lotId: string | null) {
  if (lotId) {
    const [lot] = await db
      .select()
      .from(lots)
      .where(and(eq(lots.id, lotId), eq(lots.auctionId, auctionId)));
    if (!lot) throw Errors.notFound('Lote');
    if (lot.sold) throw Errors.badRequest('Ese lote ya fue adjudicado');
  }
  const [updated] = await db
    .update(auctions)
    .set({ currentLotId: lotId, updatedAt: new Date() })
    .where(eq(auctions.id, auctionId))
    .returning();
  if (!updated) throw Errors.notFound('Subasta');
}

export async function createAuction(
  createdById: string,
  data: { title: string; description: string; location: string; startsAt: Date; coverImageUrl?: string; published?: boolean }
) {
  const [auction] = await db.insert(auctions).values({ ...data, createdById }).returning();
  reprogramarApertura();
  return auction;
}

export async function updateAuction(
  id: string,
  { archived, ...data }: Partial<{
    archived: boolean;
    title: string;
    description: string;
    location: string;
    startsAt: Date;
    coverImageUrl: string | null;
    status: AuctionStatus;
    published: boolean;
  }>
) {
  const before = await getAuctionById(id);
  if (archived && (data.status ?? before.status) === 'ACTIVA') {
    throw Errors.badRequest('No se puede archivar una subasta en vivo: finalizala primero');
  }
  const quedaArchivada = archived ?? before.archivedAt !== null;
  if (quedaArchivada && (data.published || data.status === 'ACTIVA')) {
    throw Errors.badRequest('La subasta está archivada: desarchivala primero');
  }
  // Al archivar queda oculta: el público no la ve, no se abre sola ni sale en
  // favoritos. Al desarchivar sigue oculta hasta que la publiquen de nuevo.
  const archivo =
    archived === undefined ? {} : archived ? { archivedAt: new Date(), published: false } : { archivedAt: null };
  const [auction] = await db
    .update(auctions)
    .set({ ...data, ...archivo, updatedAt: new Date() })
    .where(eq(auctions.id, id))
    .returning();
  // Si se cambió o quitó la portada, la imagen vieja (si era subida) ya no se usa
  if (data.coverImageUrl !== undefined && before.coverImageUrl !== data.coverImageUrl) {
    await removeUploadedFile(before.coverImageUrl);
  }
  if (data.startsAt !== undefined || data.status !== undefined || data.published !== undefined || archived !== undefined) {
    reprogramarApertura();
  }
  return auction;
}

/** Guarda la portada recién subida (POST /subastas/:id/portada). */
export async function setAuctionCover(id: string, url: string) {
  return updateAuction(id, { coverImageUrl: url });
}

export async function deleteAuction(id: string) {
  const auction = await getAuctionById(id);
  const lotIds = auction.lots.map((l) => l.id);

  // Una subasta con lotes vendidos u ofertas tiene historial (compras,
  // crédito retenido de quien va ganando): no se borra, se cancela.
  if (auction.lots.some((l) => l.sold)) {
    throw Errors.badRequest('No se puede borrar una subasta con lotes vendidos. Podés archivarla.');
  }
  if (lotIds.length > 0) {
    const [bid] = await db.select({ id: bids.id }).from(bids).where(inArray(bids.lotId, lotIds)).limit(1);
    if (bid) {
      throw Errors.badRequest('No se puede borrar una subasta que ya recibió ofertas. Podés archivarla.');
    }
  }

  const images = lotIds.length
    ? await db.select({ url: lotImages.url }).from(lotImages).where(inArray(lotImages.lotId, lotIds))
    : [];
  // Los lotes, fotos, pases y chat se borran en cascada (FK onDelete: cascade)
  await db.delete(auctions).where(eq(auctions.id, id));
  reprogramarApertura();
  await Promise.all([auction.coverImageUrl, ...images.map((i) => i.url)].map((url) => removeUploadedFile(url)));
}
