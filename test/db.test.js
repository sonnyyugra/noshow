import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirDb, getAhora, setAhora, inasistenciasPorPaciente } from '../src/db.js';
import { ReglaError } from '../src/reglas.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const nueva = () => abrirDb(':memory:');
const contar = (db, tabla) => db.prepare(`SELECT COUNT(*) AS n FROM ${tabla}`).get().n;

test('carga: 153 citas, 40 en espera, 396 historial, 2 centros', () => {
  const db = nueva();
  assert.equal(contar(db, 'citas'), 153);
  assert.equal(contar(db, 'lista_espera'), 40);
  assert.equal(contar(db, 'historial'), 396);
  assert.equal(contar(db, 'centros'), 2);
});

test('carga: nombre oficial N231 para código 48 y 53', () => {
  const db = nueva();
  const nombre = (c) => db.prepare('SELECT nombre FROM especialidades WHERE codigo = ?').get(c).nombre;
  assert.equal(nombre(48), 'Psiquiatría Adulto');
  assert.equal(nombre(53), 'Traumatología y Ortopedia');
});

test('carga: códigos como número y centro CEN-01 en citas', () => {
  const db = nueva();
  const c = db.prepare("SELECT * FROM citas WHERE cita_id = 'CIT-0068'").get();
  assert.equal(c.especialidad_codigo, 3);
  assert.equal(c.centro_id, 'CEN-01');
  assert.equal(c.duracion_min, 30);
});

test('carga: 5 canceladas quedan como cupos abiertos sin ofertas', () => {
  const db = nueva();
  const cupos = db.prepare('SELECT cita_id, estado, liberado_en FROM cupos ORDER BY cita_id').all();
  assert.deepEqual(cupos.map((c) => c.cita_id), ['CIT-0052', 'CIT-0092', 'CIT-0097', 'CIT-0146', 'CIT-0148']);
  assert.ok(cupos.every((c) => c.estado === 'abierto' && c.liberado_en === null));
  assert.equal(contar(db, 'ofertas'), 0);
});

test('carga: abrir dos veces la misma BD no duplica datos', () => {
  const ruta = join(mkdtempSync(join(tmpdir(), 'noshow-')), 'x.db');
  abrirDb(ruta).close();
  const db = abrirDb(ruta);
  assert.equal(contar(db, 'citas'), 153);
  assert.equal(contar(db, 'cupos'), 5);
});

test('R6: no se inserta otra cita activa en B1 2026-12-17 10:00', () => {
  const db = nueva();
  assert.throws(() => db.prepare(`INSERT INTO citas (cita_id, fecha_hora, duracion_min, profesional_id, box, especialidad_codigo,
    tipo_consulta_codigo, paciente_id, tipo_identificador, estado) VALUES ('X','2026-12-17 10:00',30,'PROF-01','B1',3,1,'PAC-1',7,'agendada')`).run());
});

test('R6: sí se puede usar el box de una cita cancelada', () => {
  const db = nueva();
  db.prepare(`INSERT INTO citas (cita_id, fecha_hora, duracion_min, profesional_id, box, especialidad_codigo,
    tipo_consulta_codigo, paciente_id, tipo_identificador, estado) VALUES ('X','2026-12-17 09:00',30,'PROF-01','B1',3,1,'PAC-1',7,'agendada')`).run();
});

test('R5: oferta no se borra ni se cambia una vez respondida', () => {
  const db = nueva();
  const cupo = db.prepare("SELECT id FROM cupos WHERE cita_id = 'CIT-0052'").get();
  const { lastInsertRowid: id } = db.prepare(`INSERT INTO ofertas (cupo_id, paciente_id, ofrecida_en, secretaria)
    VALUES (?, 'PAC-022', '2026-12-16 12:00', 'Carla Muñoz')`).run(cupo.id);
  assert.throws(() => db.prepare("UPDATE ofertas SET paciente_id = 'PAC-014' WHERE id = ?").run(id), /oferta/);
  db.prepare("UPDATE ofertas SET respuesta = 'rechaza', respondida_en = '2026-12-16 12:05' WHERE id = ?").run(id);
  assert.throws(() => db.prepare("UPDATE ofertas SET respuesta = 'acepta' WHERE id = ?").run(id), /oferta/);
  assert.throws(() => db.prepare('DELETE FROM ofertas WHERE id = ?').run(id), /borrar/);
  assert.equal(db.prepare('SELECT respuesta FROM ofertas WHERE id = ?').get(id).respuesta, 'rechaza');
});

test('CA5: PAC-052 con 2 inasistencias al 16-12', () => {
  assert.equal(inasistenciasPorPaciente(nueva(), '2026-12-16').get('PAC-052'), 2);
});

test('R7: PAC-239 cuenta la inasistencia de la agenda del 16-12', () => {
  assert.equal(inasistenciasPorPaciente(nueva(), '2026-12-16').get('PAC-239'), 2);
});

test('reloj: inicia 2026-12-16 12:00, avanza, no retrocede, valida formato', () => {
  const db = nueva();
  assert.equal(getAhora(db), '2026-12-16 12:00');
  assert.equal(setAhora(db, '2026-12-17 09:00'), '2026-12-17 09:00');
  assert.equal(getAhora(db), '2026-12-17 09:00');
  assert.throws(() => setAhora(db, '2026-12-16 08:00'), (e) => e instanceof ReglaError && e.status === 409);
  assert.throws(() => setAhora(db, '17-12-2026'), (e) => e instanceof ReglaError && e.status === 400);
  assert.throws(() => setAhora(db, '2026-13-45 99:99'), (e) => e instanceof ReglaError && e.status === 400);
});
