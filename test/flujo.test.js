import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { abrirDb, setAhora, cambiarEstado, candidatosCupo, ofrecer, responder, estadoVisible } from '../src/db.js';
import { ReglaError } from '../src/reglas.js';

const ej = JSON.parse(readFileSync('data/ejemplos_aceptacion.json', 'utf8'));
const extra = ej.ejemplos_adicionales_con_los_archivos;
const S = 'Carla Muñoz';
const preparar = (ahora) => { const db = abrirDb(':memory:'); setAhora(db, ahora); return db; };
const cupoDe = (db, citaId) => db.prepare('SELECT * FROM cupos WHERE cita_id = ?').get(citaId);
const esRegla = (status = 409) => (e) => e instanceof ReglaError && e.status === status;

test('ejemplo CIT-0068: cancelada 09:00 → PAC-022, PAC-014, sin PAC-070', () => {
  const db = preparar(extra.cupo_cardiologia.si_se_cancela_antes_de);
  const { cupo, liberacion } = cambiarEstado(db, 'CIT-0068', 'cancelada');
  assert.equal(liberacion.libera, true);
  const r = candidatosCupo(db, cupo.id);
  assert.deepEqual(r.candidatos.slice(0, 2).map((c) => c.paciente_id),
    [extra.cupo_cardiologia.esperado_primero, extra.cupo_cardiologia.esperado_segundo]);
  assert.ok(!r.candidatos.some((c) => c.paciente_id === 'PAC-070'));
  assert.ok(r.excluidos.some((e) => e.paciente_id === 'PAC-070'));
});

test('ejemplo CIT-0088: PAC-061 primero, PAC-060 excluido por CIT-0086', () => {
  const db = preparar(extra.cupo_dermatologia.si_se_cancela_antes_de);
  const { cupo } = cambiarEstado(db, 'CIT-0088', 'cancelada');
  const r = candidatosCupo(db, cupo.id);
  assert.equal(r.candidatos[0].paciente_id, extra.cupo_dermatologia.esperado_primero);
  assert.match(r.excluidos.find((e) => e.paciente_id === 'PAC-060').motivo, /CIT-0086/);
});

test('candidatos: marca de riesgo en PAC-002 (Cardiología)', () => {
  const db = preparar('2026-12-17 09:00');
  const { cupo } = cambiarEstado(db, 'CIT-0068', 'cancelada');
  const p = candidatosCupo(db, cupo.id).candidatos.find((c) => c.paciente_id === 'PAC-002');
  assert.equal(p.riesgo, true);
});

test('CA3 de punta a punta: cancelar 30 min antes no crea cupo', () => {
  const db = preparar('2026-12-17 09:30');
  const r = cambiarEstado(db, 'CIT-0068', 'cancelada');
  assert.equal(r.cupo, null);
  assert.equal(r.liberacion.libera, false);
  assert.equal(r.cita.estado, 'cancelada');
  assert.equal(r.cita.cancelada_en, '2026-12-17 09:30');
});

test('cancelar con la hora pasada: se cancela sin cupo', () => {
  const db = preparar('2026-12-16 15:00');
  const r = cambiarEstado(db, 'CIT-0050', 'cancelada');
  assert.equal(r.cita.estado, 'cancelada');
  assert.equal(r.cupo, null);
});

test('no_asistio no libera cupo', () => {
  const db = preparar('2026-12-16 15:00');
  const r = cambiarEstado(db, 'CIT-0050', 'no_asistio');
  assert.equal(r.cupo, null);
  assert.equal(r.liberacion, null);
});

test('CA4 en BD: atendida → no_asistio rechazado y no cambia', () => {
  const db = preparar('2026-12-16 12:00');
  assert.throws(() => cambiarEstado(db, 'CIT-0001', 'no_asistio'), esRegla());
  assert.equal(db.prepare("SELECT estado FROM citas WHERE cita_id = 'CIT-0001'").get().estado, 'atendida');
});

test('cita inexistente → 404', () => {
  assert.throws(() => cambiarEstado(preparar('2026-12-16 12:00'), 'CIT-9999', 'cancelada'), esRegla(404));
});

test('CA2: PAC-022 rechaza → oferta a PAC-014, 2 ofertas registradas', () => {
  const db = preparar('2026-12-17 09:00');
  const { cupo } = cambiarEstado(db, 'CIT-0068', 'cancelada');
  const o1 = ofrecer(db, cupo.id, S);
  assert.equal(o1.paciente_id, ej.CA2.ofertas[0].paciente_id);
  const { siguiente } = responder(db, o1.id, 'rechaza', S);
  assert.equal(siguiente.paciente_id, ej.CA2.esperado_siguiente);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ofertas WHERE cupo_id = ?').get(cupo.id).n, ej.CA2.esperado_ofertas_registradas);
});

test('no_contesta también pasa al siguiente', () => {
  const db = preparar('2026-12-17 09:00');
  const { cupo } = cambiarEstado(db, 'CIT-0068', 'cancelada');
  const { siguiente } = responder(db, ofrecer(db, cupo.id, S).id, 'no_contesta', S);
  assert.equal(siguiente.paciente_id, 'PAC-014');
});

test('acepta: cita nueva confirmada en el mismo box y hora, cupo recuperado, espera agendado', () => {
  const db = preparar('2026-12-17 09:00');
  const { cupo } = cambiarEstado(db, 'CIT-0068', 'cancelada');
  const r = responder(db, ofrecer(db, cupo.id, S).id, 'acepta', S);
  assert.equal(r.siguiente, null);
  assert.equal(r.cupo.estado, 'recuperado');
  const nueva = db.prepare('SELECT * FROM citas WHERE cita_id = ?').get(r.cupo.cita_nueva_id);
  assert.equal(nueva.cita_id, 'CIT-0154');
  assert.deepEqual([nueva.paciente_id, nueva.fecha_hora, nueva.box, nueva.profesional_id, nueva.estado, nueva.tipo_consulta_codigo, nueva.origen_cupo_id],
    ['PAC-022', '2026-12-17 10:00', 'B1', 'PROF-01', 'confirmada', 1, cupo.id]);
  assert.equal(db.prepare("SELECT estado FROM lista_espera WHERE paciente_id = 'PAC-022'").get().estado, 'agendado');
});

test('no se puede iniciar ofertas si ya hay una pendiente', () => {
  const db = preparar('2026-12-17 09:00');
  const { cupo } = cambiarEstado(db, 'CIT-0068', 'cancelada');
  ofrecer(db, cupo.id, S);
  assert.throws(() => ofrecer(db, cupo.id, S), esRegla());
});

test('responder dos veces la misma oferta → ReglaError', () => {
  const db = preparar('2026-12-17 09:00');
  const { cupo } = cambiarEstado(db, 'CIT-0068', 'cancelada');
  const o1 = ofrecer(db, cupo.id, S);
  responder(db, o1.id, 'rechaza', S);
  assert.throws(() => responder(db, o1.id, 'acepta', S), esRegla());
});

test('cupo vencido: ofrecer o responder → ReglaError', () => {
  const db = preparar('2026-12-16 12:00');
  const cupo = cupoDe(db, 'CIT-0052'); // 2026-12-17 09:00
  const o1 = ofrecer(db, cupo.id, S);
  setAhora(db, '2026-12-17 09:00');
  assert.equal(estadoVisible({ ...cupo, fecha_hora: '2026-12-17 09:00' }, '2026-12-17 09:00'), 'vencido');
  assert.throws(() => responder(db, o1.id, 'acepta', S), esRegla());
  setAhora(db, '2026-12-17 11:30');
  assert.throws(() => ofrecer(db, cupoDe(db, 'CIT-0097').id, S), /vencido/);
});

test('acepta con paciente ya agendado por otro cupo → ReglaError y nada cambia', () => {
  const db = preparar('2026-12-16 12:00');
  const o1 = ofrecer(db, cupoDe(db, 'CIT-0052').id, S);
  const o2 = ofrecer(db, cupoDe(db, 'CIT-0092').id, S);
  assert.deepEqual([o1.paciente_id, o2.paciente_id], ['PAC-022', 'PAC-022']);
  responder(db, o1.id, 'acepta', S);
  const citas = db.prepare('SELECT COUNT(*) n FROM citas').get().n;
  assert.throws(() => responder(db, o2.id, 'acepta', S), esRegla());
  assert.equal(db.prepare('SELECT COUNT(*) n FROM citas').get().n, citas);
  assert.equal(db.prepare('SELECT respuesta FROM ofertas WHERE id = ?').get(o2.id).respuesta, null);
  assert.equal(cupoDe(db, 'CIT-0092').estado, 'abierto');
});

test('cupo sin candidatos queda agotado', () => {
  const db = preparar('2026-12-17 09:00');
  const { cupo } = cambiarEstado(db, 'CIT-0090', 'cancelada'); // Medicina interna: PAC-065, PAC-001 en CEN-01
  const o1 = ofrecer(db, cupo.id, S);
  const { siguiente: o2 } = responder(db, o1.id, 'rechaza', S);
  const r = responder(db, o2.id, 'no_contesta', S);
  assert.equal(r.siguiente, null);
  assert.equal(r.cupo.estado, 'agotado');
  assert.throws(() => ofrecer(db, cupo.id, S), esRegla());
});

test('iniciar ofertas en cupo sin candidatos → agotado y error "Sin candidatos"', () => {
  const db = preparar('2026-12-17 09:00');
  db.exec("UPDATE lista_espera SET estado = 'agendado' WHERE especialidad_codigo = 30");
  const { cupo } = cambiarEstado(db, 'CIT-0090', 'cancelada');
  assert.throws(() => ofrecer(db, cupo.id, S), /Sin candidatos/);
  assert.equal(cupoDe(db, 'CIT-0090').estado, 'agotado');
});
