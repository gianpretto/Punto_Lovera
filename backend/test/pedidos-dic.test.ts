import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearPostor, startTestApp, type TestApp } from './helpers/app';

// Pedidos de dic 2026: roles (ADMIN = "Martillero", MARTILLERO =
// "Moderador"), campos opcionales del lote y archivar subastas.

let app: TestApp;
let A: string; // martillero (rol ADMIN)
let M: string; // moderador (rol MARTILLERO)
let U: string;
let auctionId: string;

const crear = async (extra: Record<string, unknown> = {}) =>
  (
    await app.api(
      'POST',
      '/subastas',
      {
        title: 'Remate dic',
        description: 'x',
        location: 'Morón',
        startsAt: new Date(Date.now() + 7 * 864e5).toISOString(),
        published: true,
        ...extra,
      },
      A
    )
  ).data.auction as { id: string };

beforeAll(async () => {
  app = await startTestApp();
  A = await app.login('admin@puntolovera.com', 'admin1234');
  U = await app.login('usuario@test.com', 'user1234');
  await crearPostor(app, 'moderador@test.com', 'postor1234', 0);
  // Por la API (y no por SQL) para que valga enseguida: el rol tiene caché
  const [{ id }] = await app.sql<{ id: string }>("SELECT id FROM users WHERE email = 'moderador@test.com'");
  await app.api('PATCH', `/admin/usuarios/${id}`, { role: 'MARTILLERO' }, A);
  M = await app.login('moderador@test.com', 'postor1234');
  auctionId = (await crear()).id;
});
afterAll(async () => {
  await app?.close();
});

describe('Lote sin base, incremento ni descripción', () => {
  it('se crea solo con número y título; la primera oferta mínima es el incremento', async () => {
    const res = await app.api('POST', `/subastas/${auctionId}/lotes`, { number: 1, title: 'Silla' }, A);
    expect(res.status).toBe(201);
    expect(res.data.lot.description).toBe('');
    expect(Number(res.data.lot.startingPrice)).toBe(0);
    expect(Number(res.data.lot.bidIncrement)).toBe(1000);
    await app.api('POST', `/subastas/${auctionId}/lotes`, { number: 2, title: 'Mesa', startingPrice: 500, bidIncrement: 50 }, A);

    await app.api('PATCH', `/subastas/${auctionId}`, { status: 'ACTIVA' }, A);
    const sala = app.room({ token: A });
    sala.emit('auction:join', { auctionId });
    const st = await sala.waitFor('auction:state');
    expect(st.lot.currentPrice).toBeNull();
    expect(st.lot.minNextBid).toBe(1000);

    const lotId = st.lot.id;
    expect((await app.api('POST', `/subastas/${auctionId}/lotes/${lotId}/pujas`, { amount: 999 }, U)).status).toBe(400);
    await app.sql("UPDATE users SET credit_balance = 1000000 WHERE email = 'usuario@test.com'");
    expect((await app.api('POST', `/subastas/${auctionId}/lotes/${lotId}/pujas`, { amount: 1000 }, U)).status).toBe(201);
  });

  it('editar otra cosa no toca la base ni el incremento', async () => {
    const { lots } = (await app.api('GET', `/subastas/${auctionId}`, null, A)).data.auction;
    const res = await app.api('PATCH', `/subastas/${auctionId}/lotes/${lots[1].id}`, { title: 'Mesa grande' }, A);
    expect(Number(res.data.lot.startingPrice)).toBe(500);
    expect(Number(res.data.lot.bidIncrement)).toBe(50);
    const sinBase = await app.api('PATCH', `/subastas/${auctionId}/lotes/${lots[1].id}`, { startingPrice: 0 }, A);
    expect(Number(sinBase.data.lot.currentPrice)).toBe(0);
  });
});

describe('Moderador: administra y modera, pero no conduce el remate', () => {
  it('no puede conducir (403)', async () => {
    expect((await app.api('GET', '/auth/me', null, M)).data.user.role).toBe('MARTILLERO');
    const { lots } = (await app.api('GET', `/subastas/${auctionId}`, null, A)).data.auction;
    const [bid] = await app.sql<{ id: string }>('SELECT id FROM bids WHERE lot_id = $1', [lots[0].id]);
    const base = `/subastas/${auctionId}`;
    const uuid = '00000000-0000-4000-8000-000000000000';
    const intentos: [string, string, unknown][] = [
      ['POST', `/compras/cerrar-lote/${lots[0].id}`, {}],
      ['PATCH', `${base}/lote-actual`, { lotId: lots[1].id }],
      ['POST', `${base}/siguiente-lote`, {}],
      ['POST', `${base}/lote-anterior`, {}],
      ['PATCH', `${base}/lotes/${lots[0].id}/vivo`, { currentPrice: 5 }],
      ['POST', `${base}/pujas/${bid.id}/anular`, {}],
      ['GET', `${base}/postores-sala`, null],
      ['POST', `${base}/postores-sala/${uuid}/ofertar`, {}],
      ['GET', `${base}/camara`, null],
      ['PATCH', base, { status: 'FINALIZADA' }],
    ];
    for (const [metodo, ruta, body] of intentos) {
      expect([ruta, (await app.api(metodo, ruta, body, M)).status]).toEqual([ruta, 403]);
    }
    const sala = app.room({ token: M });
    sala.emit('auction:join', { auctionId });
    await sala.waitFor('auction:state');
    sala.emit('cam:start', { auctionId });
    await sala.waitFor('cam:error');
  });

  it('sí administra y modera', async () => {
    const base = `/subastas/${auctionId}`;
    // El form manda el estado siempre: sin cambiarlo, pasa
    expect((await app.api('PATCH', base, { title: 'Remate dic 2', status: 'ACTIVA' }, M)).status).toBe(200);
    expect((await app.api('POST', `${base}/lotes`, { number: 9, title: 'Heladera' }, M)).status).toBe(201);
    expect((await app.api('GET', `${base}/sanciones`, null, M)).status).toBe(200);
    expect((await app.api('GET', `${base}/privados`, null, M)).status).toBe(200);
    expect((await app.api('GET', '/admin/usuarios', null, M)).status).toBe(200);
  });
});

describe('Archivar', () => {
  it('sale de todas las listas y el público no la ve; se puede desarchivar', async () => {
    const { id } = await crear({ title: 'Vieja' });
    const ids = async (ruta: string, token?: string) =>
      (await app.api('GET', ruta, null, token)).data.auctions.map((a: { id: string }) => a.id);

    expect((await app.api('PATCH', `/subastas/${id}`, { archived: true }, U)).status).toBe(403);
    expect((await app.api('PATCH', `/subastas/${id}`, { archived: true }, A)).status).toBe(200);
    expect(await ids('/subastas')).not.toContain(id);
    expect(await ids('/subastas?page=1&pageSize=24')).not.toContain(id);
    expect(await ids('/subastas?ocultas=1', A)).not.toContain(id);
    expect(await ids('/subastas?archivadas=1', A)).toEqual([id]);
    expect(await ids('/subastas?archivadas=1', U)).not.toContain(id);
    expect((await app.api('GET', `/subastas/${id}`)).status).toBe(404);
    expect((await app.api('GET', `/subastas/${id}`, null, A)).status).toBe(200);
    // Archivada no se publica ni se abre
    expect((await app.api('PATCH', `/subastas/${id}`, { published: true }, A)).status).toBe(400);
    expect((await app.api('PATCH', `/subastas/${id}`, { status: 'ACTIVA' }, A)).status).toBe(400);

    await app.api('PATCH', `/subastas/${id}`, { archived: false }, A);
    expect(await ids('/subastas?ocultas=1', A)).toContain(id);
    expect(await ids('/subastas')).not.toContain(id); // oculta hasta publicarla
  });

  it('no se archiva una subasta en vivo; finalizada y con ofertas, sí', async () => {
    expect((await app.api('PATCH', `/subastas/${auctionId}`, { archived: true }, A)).status).toBe(400);
    await app.api('PATCH', `/subastas/${auctionId}`, { status: 'FINALIZADA' }, A);
    expect((await app.api('PATCH', `/subastas/${auctionId}`, { archived: true }, A)).status).toBe(200);
  });
});
