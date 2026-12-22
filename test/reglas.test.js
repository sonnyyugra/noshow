import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ReglaError, TRANSICIONES, validarTransicion, evaluarLiberacion,
  clasificarCandidatos, contarInasistencias,
} from '../src/reglas.js';

const ej = JSON.parse(readFileSync('data/ejemplos_aceptacion.json', 'utf8'));
const cupoCardio = { especialidad_codigo: 3, centro_id: 'CEN-01', fecha_hora: '2026-12-17 10:00', duracion_min: 30 };
const base = { citasPorPaciente: {}, yaOfrecidos: new Set() };
const ESTADOS = ['agendada', 'confirmada', 'llego', 'atendida', 'cancelada', 'no_asistio'];

test('R1: transiciones válidas pasan', () => {
  for (const [desde, hacias] of Object.entries(TRANSICIONES)) for (const h of hacias) validarTransicion(desde, h);
});

test('R1: toda transición fuera de la tabla se rechaza', () => {
  for (const d of ESTADOS) for (const h of ESTADOS) {
    if (!TRANSICIONES[d].includes(h)) assert.throws(() => validarTransicion(d, h), ReglaError);
  }
});

test('R1: la tabla es exactamente la de la regla', () => {
  assert.deepEqual(TRANSICIONES, {
    agendada: ['confirmada', 'cancelada', 'no_asistio'],
    confirmada: ['llego', 'cancelada', 'no_asistio'],
    llego: ['atendida'],
    atendida: [], cancelada: [], no_asistio: [],
  });
});

test('CA4: atendida → no_asistio rechazado', () => {
  assert.equal(ej.CA4.esperado, 'rechazado');
  assert.throws(() => validarTransicion(ej.CA4.estado_actual, ej.CA4.intento), ReglaError);
});

test('R1: agendada → llego rechazado (decisión literal)', () => {
  assert.throws(() => validarTransicion('agendada', 'llego'), ReglaError);
});

test('CA3: cancelar 30 min antes no libera', () => {
  const r = evaluarLiberacion(ej.CA3.cita_inicio, ej.CA3.cancelada_en);
  assert.equal(r.libera, ej.CA3.esperado_cupo_liberado);
  assert.equal(r.faltan, 30);
});

test('R2: exactamente 60 min libera', () => {
  assert.equal(evaluarLiberacion('2026-12-17 11:00', '2026-12-17 10:00').libera, true);
});

test('R2: hora pasada no libera', () => {
  const r = evaluarLiberacion('2026-12-16 09:00', '2026-12-16 12:00');
  assert.equal(r.libera, false);
  assert.equal(r.faltan, -180);
  assert.ok(r.motivo.length > 0);
});

test('CA1: orden por prioridad y antigüedad', () => {
  const espera = ej.CA1.lista_espera.map(p => ({ ...p, especialidad_codigo: 3, centro_id: 'CEN-01' }));
  const { candidatos } = clasificarCandidatos({ cupo: cupoCardio, espera, ...base });
  assert.deepEqual(candidatos.map(c => c.paciente_id), ej.CA1.esperado_orden);
  assert.equal(candidatos[0].posicion, 1);
  assert.match(candidatos[0].porQue, /Alta/);
  assert.match(candidatos[0].porQue, /antes que PAC-014/);
  assert.match(candidatos[1].porQue, /PAC-031 tiene prioridad Media/);
  assert.match(candidatos[2].porQue, /Último/);
});

test('R4: otra especialidad no aparece ni como candidato ni como excluido', () => {
  const espera = [{ paciente_id: 'PAC-061', especialidad_codigo: 12, prioridad: 'Alta', fecha_ingreso: '2026-11-30', centro_id: 'CEN-01' }];
  const r = clasificarCandidatos({ cupo: cupoCardio, espera, ...base });
  assert.equal(r.candidatos.length + r.excluidos.length, 0);
});

test('R4: otro centro, solape y ya ofrecido quedan excluidos con motivo', () => {
  const espera = [
    { paciente_id: 'PAC-070', especialidad_codigo: 3, prioridad: 'Alta', fecha_ingreso: '2026-10-15', centro_id: 'CEN-02' },
    { paciente_id: 'PAC-060', especialidad_codigo: 3, prioridad: 'Alta', fecha_ingreso: '2026-11-24', centro_id: 'CEN-01' },
    { paciente_id: 'PAC-022', especialidad_codigo: 3, prioridad: 'Alta', fecha_ingreso: '2026-11-28', centro_id: 'CEN-01' },
    { paciente_id: 'PAC-014', especialidad_codigo: 3, prioridad: 'Alta', fecha_ingreso: '2026-12-01', centro_id: 'CEN-01' },
  ];
  const r = clasificarCandidatos({
    cupo: cupoCardio, espera,
    citasPorPaciente: { 'PAC-060': [{ cita_id: 'CIT-0086', fecha_hora: '2026-12-17 10:15', duracion_min: 30 }] },
    yaOfrecidos: new Set(['PAC-022']),
  });
  assert.deepEqual(r.candidatos.map(c => c.paciente_id), ['PAC-014']);
  assert.deepEqual(r.excluidos.map(e => e.paciente_id).sort(), ['PAC-022', 'PAC-060', 'PAC-070']);
  assert.match(r.excluidos.find(e => e.paciente_id === 'PAC-060').motivo, /CIT-0086/);
  assert.match(r.excluidos.find(e => e.paciente_id === 'PAC-070').motivo, /CEN-02/);
});

test('R4: una cita que termina justo cuando empieza el cupo no choca', () => {
  const espera = [{ paciente_id: 'PAC-014', especialidad_codigo: 3, prioridad: 'Alta', fecha_ingreso: '2026-12-01', centro_id: 'CEN-01' }];
  const r = clasificarCandidatos({
    cupo: cupoCardio, espera,
    citasPorPaciente: { 'PAC-014': [{ cita_id: 'CIT-X', fecha_hora: '2026-12-17 09:30', duracion_min: 30 }] },
    yaOfrecidos: new Set(),
  });
  assert.equal(r.candidatos.length, 1);
});

test('R7: ventana de 90 días inclusive', () => {
  assert.equal(contarInasistencias(ej.CA5.inasistencias_en_historial, '2026-12-16'), 2);
  assert.equal(contarInasistencias(['2026-09-17', '2026-09-16'], '2026-12-16'), 1);
  assert.equal(contarInasistencias(['2026-12-17'], '2026-12-16'), 0);
});
