import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { abrirDb } from '../src/db.js';
import { crearServidor } from '../src/server.js';

let srv, url;
before(async () => {
  srv = crearServidor(abrirDb(':memory:'));
  await new Promise((r) => srv.listen(0, r));
  url = `http://127.0.0.1:${srv.address().port}`;
});
after(() => srv.close());

const pedir = async (ruta, metodo = 'GET', cuerpo) => {
  const opts = { method: metodo, headers: { 'content-type': 'application/json' } };
  if (cuerpo !== undefined) opts.body = typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo);
  const r = await fetch(url + ruta, opts);
  const tipo = r.headers.get('content-type') ?? '';
  return { status: r.status, tipo, body: tipo.includes('json') ? await r.json() : await r.text() };
};

test('GET /api/agenda?fecha=2026-12-16 → 51 citas, PAC-052 con riesgo y transiciones', async () => {
  const { status, body } = await pedir('/api/agenda?fecha=2026-12-16');
  assert.equal(status, 200);
  assert.equal(body.length, 51);
  const c = body.find((x) => x.cita_id === 'CIT-0049');
  assert.equal(c.paciente_id, 'PAC-052');
  assert.equal(c.riesgo, true);
  assert.deepEqual(c.siguientes, ['confirmada', 'cancelada', 'no_asistio']);
  assert.equal(body.find((x) => x.cita_id === 'CIT-0008').especialidad, 'Psiquiatría Adulto');
});

test('GET /api/agenda con fecha inválida → 400', async () => {
  assert.equal((await pedir('/api/agenda?fecha=ayer')).status, 400);
});

test('POST estado atendida→no_asistio → 409 con motivo', async () => {
  const r = await pedir('/api/citas/CIT-0001/estado', 'POST', { estado: 'no_asistio' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /atendida/);
});

test('POST estado en cita inexistente → 404', async () => {
  assert.equal((await pedir('/api/citas/CIT-9999/estado', 'POST', { estado: 'cancelada' })).status, 404);
});

test('POST estado desconocido → 400; JSON malformado → 400', async () => {
  assert.equal((await pedir('/api/citas/CIT-0049/estado', 'POST', { estado: 'borrada' })).status, 400);
  assert.equal((await pedir('/api/citas/CIT-0049/estado', 'POST', '{malo')).status, 400);
});

test('PUT /api/reloj hacia atrás → 409; formato malo → 400', async () => {
  assert.equal((await pedir('/api/reloj', 'PUT', { ahora: '2026-12-15 08:00' })).status, 409);
  assert.equal((await pedir('/api/reloj', 'PUT', { ahora: 'mañana' })).status, 400);
  assert.equal((await pedir('/api/reloj')).body.ahora, '2026-12-16 12:00');
});

test('GET /api/panel → 5 liberados al inicio, 0 recuperados', async () => {
  const { body } = await pedir('/api/panel');
  assert.equal(body.liberados, 5);
  assert.equal(body.recuperados, 0);
  assert.equal(body.noAsistio, 9);
  assert.deepEqual(body.ofertas, []);
});

test('GET /api/recordatorios → futuras, riesgo primero', async () => {
  const { body } = await pedir('/api/recordatorios');
  assert.ok(body.length > 0);
  assert.ok(body.every((c) => c.fecha_hora > '2026-12-16 12:00' && ['agendada', 'confirmada'].includes(c.estado)));
  assert.equal(body[0].riesgo, true);
  const primeraSinRiesgo = body.findIndex((c) => !c.riesgo);
  assert.ok(body.slice(primeraSinRiesgo).every((c) => !c.riesgo));
});

test('flujo por API: cancelar CIT-0049, ofrecer, rechazar, ver en panel', async () => {
  const c = await pedir('/api/citas/CIT-0049/estado', 'POST', { estado: 'cancelada' });
  assert.equal(c.status, 200);
  assert.equal(c.body.liberacion.libera, true);
  const cupoId = c.body.cupo.id;
  const cand = await pedir(`/api/cupos/${cupoId}/candidatos`);
  assert.equal(cand.body.candidatos[0].paciente_id, 'PAC-022');
  assert.equal((await pedir(`/api/cupos/${cupoId}/ofertas`, 'POST', {})).status, 400);
  const o = await pedir(`/api/cupos/${cupoId}/ofertas`, 'POST', { secretaria: 'Carla Muñoz' });
  assert.equal(o.status, 201);
  assert.equal((await pedir(`/api/ofertas/${o.body.id}/respuesta`, 'POST', { respuesta: 'quizas', secretaria: 'Carla Muñoz' })).status, 400);
  const r = await pedir(`/api/ofertas/${o.body.id}/respuesta`, 'POST', { respuesta: 'rechaza', secretaria: 'Carla Muñoz' });
  assert.equal(r.body.siguiente.paciente_id, 'PAC-014');
  const cupos = await pedir('/api/cupos');
  assert.equal(cupos.body.find((x) => x.id === cupoId).ofertas.length, 2);
  const panel = await pedir('/api/panel');
  assert.equal(panel.body.liberados, 6);
  assert.equal(panel.body.ofertas.length, 2);
});

test('GET / sirve el HTML; ruta desconocida → 404', async () => {
  const r = await pedir('/');
  assert.equal(r.status, 200);
  assert.match(r.tipo, /text\/html/);
  assert.equal((await pedir('/api/nada')).status, 404);
  assert.equal((await pedir('/../package.json')).status, 404);
});

test('id no numérico en la URL → 404, no 500', async () => {
  assert.equal((await pedir('/api/cupos/abc/candidatos')).status, 404);
  assert.equal((await pedir('/api/ofertas/abc/respuesta', 'POST', { respuesta: 'rechaza', secretaria: 'Carla Muñoz' })).status, 404);
});

test('URL mal codificada → 400, no 500', async () => {
  assert.equal((await pedir('/api/citas/%E0%A4%A/estado', 'POST', { estado: 'cancelada' })).status, 400);
});
