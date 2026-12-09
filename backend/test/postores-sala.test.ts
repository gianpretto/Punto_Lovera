import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';

// Postores de sala (pedido del cliente, dic 2026): el martillero carga
// nombres en su panel y oferta a nombre de ellos. En el chat salen como
// "Pedro (sala)"; si gana uno, el lote queda vendido sin compra.

let app: TestApp;
let A: string;
let U: string;
let auctionId: string;
let lot1: { id: string; startingPrice: string; bidIncrement: string };

beforeAll(async () => {
  app = await startTestApp();
  A = await app.login('admin@puntolovera.com', 'admin1234');
  U = await app.login('usuario@test.com', 'user1234');
  auctionId = (await app.api('GET', '/subastas')).data.auctions[0].id;
  [lot1] = (await app.api('GET', `/subastas/${auctionId}`, null, A)).data.auction.lots;
  await app.api('PATCH', `/subastas/${auctionId}`, { status: 'ACTIVA' }, A);
  await app.api('PATCH', `/subastas/${auctionId}/lote-actual`, { lotId: lot1.id }, A);
});
afterAll(async () => {
  await app?.close();
});

describe('Postores de sala', () => {
  let pedro: string;
  let juan: string;

  it('solo el martillero/admin; la primera vez hay 4 postores', async () => {
    expect((await app.api('GET', `/subastas/${auctionId}/postores-sala`, null, U)).status).toBe(403);
    const res = await app.api('GET', `/subastas/${auctionId}/postores-sala`, null, A);
    expect(res.status).toBe(200);
    expect(res.data.postores.map((p: { name: string }) => p.name)).toEqual(['Postor 1', 'Postor 2', 'Postor 3', 'Postor 4']);
    // La segunda vez no se crean de nuevo
    expect((await app.api('GET', `/subastas/${auctionId}/postores-sala`, null, A)).data.postores).toHaveLength(4);
    pedro = res.data.postores[0].id;
  });

  it('se renombran y se agregan más (nombre obligatorio, máx. 40)', async () => {
    const ren = await app.api('PATCH', `/subastas/${auctionId}/postores-sala/${pedro}`, { name: '  Pedro ' }, A);
    expect(ren.data.postor.name).toBe('Pedro');
    expect((await app.api('POST', `/subastas/${auctionId}/postores-sala`, { name: '' }, A)).status).toBe(400);
    expect((await app.api('POST', `/subastas/${auctionId}/postores-sala`, { name: 'x'.repeat(41) }, A)).status).toBe(400);
    const nuevo = await app.api('POST', `/subastas/${auctionId}/postores-sala`, { name: 'Juan' }, A);
    expect(nuevo.status).toBe(201);
    juan = nuevo.data.postor.id;
    expect((await app.api('GET', `/subastas/${auctionId}/postores-sala`, null, A)).data.postores).toHaveLength(5);
  });

  it('ofertar a nombre de Pedro: oferta mínima, la sala ve "Pedro (sala)"', async () => {
    const sala = app.room({ token: U });
    sala.emit('auction:join', { auctionId });
    await sala.waitFor('auction:state');

    const res = await app.api('POST', `/subastas/${auctionId}/postores-sala/${pedro}/ofertar`, {}, A);
    expect(res.status).toBe(201);
    const base = Number(lot1.startingPrice);
    expect(res.data.lot.currentPrice).toBe(base);
    expect(res.data.lot.leaderFloorBidderId).toBe(pedro);
    expect(res.data.lot.leaderId).toBeNull();

    const msg = await sala.waitFor('chat:message', (m) => m.isOffer);
    expect(msg).toMatchObject({ user: 'Pedro (sala)', userId: null, staff: false });
    const bid = await sala.waitFor('bid:new');
    expect(bid).toMatchObject({ currentPrice: base, leaderId: null, minNextBid: base + Number(lot1.bidIncrement) });

    // El público ya ve el precio (hay oferta)
    const st = (await app.api('GET', `/subastas/${auctionId}`, null, U)).status;
    expect(st).toBe(200);

    // Pedro ya va ganando: no se le puede volver a ofertar
    expect((await app.api('POST', `/subastas/${auctionId}/postores-sala/${pedro}/ofertar`, {}, A)).status).toBe(400);
    // Un usuario común no puede ofertar a nombre de un postor de sala
    expect((await app.api('POST', `/subastas/${auctionId}/postores-sala/${juan}/ofertar`, {}, U)).status).toBe(403);
  });

  it('un usuario supera a Pedro, Juan lo supera, y anular la de Juan vuelve al usuario', async () => {
    const minima = Number(lot1.startingPrice) + Number(lot1.bidIncrement);
    const puja = await app.api('POST', `/subastas/${auctionId}/lotes/${lot1.id}/pujas`, { amount: minima }, U);
    expect(puja.status).toBe(201);

    const res = await app.api('POST', `/subastas/${auctionId}/postores-sala/${juan}/ofertar`, {}, A);
    expect(res.data.lot.currentPrice).toBe(minima + Number(lot1.bidIncrement));
    expect(res.data.lot.leaderFloorBidderId).toBe(juan);

    const { bids } = (await app.api('GET', `/subastas/${auctionId}/lotes/${lot1.id}/pujas`, null, A)).data;
    expect(bids[0].floorBidder.name).toBe('Juan');
    const anulada = await app.api('POST', `/subastas/${auctionId}/pujas/${bids[0].id}/anular`, {}, A);
    expect(anulada.status).toBe(200);
    expect(anulada.data.lot.leaderFloorBidderId).toBeNull();
    expect(anulada.data.lot.leaderId).toBeTruthy();
    expect(anulada.data.lot.currentPrice).toBe(minima);
  });

  it('si gana un postor de sala, el lote queda vendido sin compra en la plataforma', async () => {
    await app.api('POST', `/subastas/${auctionId}/postores-sala/${pedro}/ofertar`, {}, A);
    const sala = app.room({ token: U });
    sala.emit('auction:join', { auctionId });
    await sala.waitFor('auction:state');

    const cierre = await app.api('POST', `/compras/cerrar-lote/${lot1.id}`, {}, A);
    expect(cierre.status).toBe(201);
    expect(cierre.data.purchase).toBeNull();
    expect((await sala.waitFor('lot:sold')).winner).toBe('Pedro (sala)');
    // Y en los últimos adjudicados de la sala
    const { adjudicados } = await sala.waitFor('lot:change', (s) => s.adjudicados?.length > 0);
    expect(adjudicados[0]).toMatchObject({ lotId: lot1.id, winner: 'Pedro (sala)' });
    // El usuario no compró nada
    expect((await app.api('GET', '/compras/mias', null, U)).data.purchases).toHaveLength(0);
  });
});
