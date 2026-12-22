import { readFileSync } from 'node:fs';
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

describe('Las ofertas arrancan en cero', () => {
  it('el martillero marca el paso con el incremento; la base no cuenta', async () => {
    const { id } = await crear();
    const { lot } = (
      await app.api('POST', `/subastas/${id}/lotes`, { number: 1, title: 'Horno', startingPrice: 700000 }, A)
    ).data;
    await app.api('PATCH', `/subastas/${id}`, { status: 'ACTIVA' }, A);
    const incremento = async (bidIncrement: number) =>
      (await app.api('PATCH', `/subastas/${id}/lotes/${lot.id}/vivo`, { bidIncrement }, A)).data.lot;
    const ofertar = async (amount: number) =>
      (await app.api('POST', `/subastas/${id}/lotes/${lot.id}/pujas`, { amount }, U)).status;

    expect((await incremento(100000)).minNextBid).toBe(100000);
    expect(await ofertar(99999)).toBe(400);
    expect(await ofertar(100000)).toBe(201);
    expect((await incremento(50000)).minNextBid).toBe(150000);
  });
});

describe('Migración 0017: lotes que ya tenían la base como precio', () => {
  it('pone en cero solo los que no tienen ofertas ni se vendieron', async () => {
    const { id } = await crear();
    const ids: string[] = [];
    for (const number of [1, 2, 3])
      ids.push((await app.api('POST', `/subastas/${id}/lotes`, { number, title: `L${number}`, startingPrice: 10000 }, A)).data.lot.id);
    await app.sql('UPDATE lots SET current_price = 10000 WHERE auction_id = $1', [id]);
    await app.sql('UPDATE lots SET sold = true WHERE id = $1', [ids[1]]);
    await app.sql('UPDATE lots SET leader_id = (SELECT id FROM users LIMIT 1) WHERE id = $1', [ids[2]]);
    await app.sql(readFileSync('src/db/migrations/0017_ofertas_desde_cero.sql', 'utf8'));
    const filas = await app.sql<{ p: string; b: string }>(
      'SELECT current_price AS p, starting_price AS b FROM lots WHERE auction_id = $1 ORDER BY number',
      [id]
    );
    expect(filas.map((f) => Number(f.p))).toEqual([0, 10000, 10000]);
    expect(filas.map((f) => Number(f.b))).toEqual([10000, 10000, 10000]);
  });
});

describe('Bajar el martillo: conteo 3, 2, 1 a mano', () => {
  it('avanza de a uno, lo ve la sala y se corta con una oferta', async () => {
    const { id } = await crear();
    const { lot } = (await app.api('POST', `/subastas/${id}/lotes`, { number: 1, title: 'Cafetera' }, A)).data;
    const contar = (valor: number | null) => app.api('POST', `/subastas/${id}/conteo`, { valor }, A);
    expect((await contar(3)).status).toBe(400); // todavía no está abierta
    await app.api('PATCH', `/subastas/${id}`, { status: 'ACTIVA' }, A);

    const sala = app.room({ token: U });
    sala.emit('auction:join', { auctionId: id });
    expect((await sala.waitFor('auction:state')).conteo).toBeNull();

    expect((await contar(2)).status).toBe(400); // no se saltea pasos
    for (const n of [3, 2]) {
      expect((await contar(n)).status).toBe(200);
      expect(await sala.waitFor('lot:count', (c) => c.conteo === n)).toEqual({ lotId: lot.id, precio: null, conteo: n });
    }
    // El que entra en el medio lo ve
    const tarde = app.room({ token: A });
    tarde.emit('auction:join', { auctionId: id });
    expect((await tarde.waitFor('auction:state')).conteo).toBe(2);

    // Entra una oferta: hay que empezar de nuevo
    expect((await app.api('POST', `/subastas/${id}/lotes/${lot.id}/pujas`, { amount: 1000 }, U)).status).toBe(201);
    expect((await contar(1)).status).toBe(400);
    for (const n of [3, 2, 1]) expect((await contar(n)).status).toBe(200);
    expect((await sala.waitFor('lot:count', (c) => c.conteo === 1)).precio).toBe(1000);
    // Cancelar
    expect((await contar(null)).status).toBe(200);
    expect((await contar(2)).status).toBe(400);

    // Si el precio ya no es el que vio el martillero, no se adjudica
    expect((await app.api('POST', `/compras/cerrar-lote/${lot.id}`, { monto: 900 }, A)).status).toBe(400);
    expect((await app.api('POST', `/compras/cerrar-lote/${lot.id}`, { monto: 1000 }, A)).status).toBe(201);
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
      ['POST', `${base}/conteo`, { valor: 3 }],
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
