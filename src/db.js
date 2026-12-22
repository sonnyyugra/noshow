// Persistencia SQLite: esquema, carga inicial desde los CSV del desafío y operaciones.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ReglaError, contarInasistencias, esFechaHora, minutosEntre } from './reglas.js';

const RAIZ = join(import.meta.dirname, '..');
export const AHORA_INICIAL = '2026-12-16 12:00';

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS centros (
  centro_id TEXT PRIMARY KEY, nombre TEXT NOT NULL, codigo_deis TEXT, region_codigo INTEGER, comuna_codigo INTEGER);
CREATE TABLE IF NOT EXISTS especialidades (codigo INTEGER PRIMARY KEY, nombre TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS citas (
  cita_id TEXT PRIMARY KEY, fecha_hora TEXT NOT NULL, duracion_min INTEGER NOT NULL,
  profesional_id TEXT NOT NULL, box TEXT NOT NULL, especialidad_codigo INTEGER NOT NULL,
  tipo_consulta_codigo INTEGER NOT NULL, paciente_id TEXT NOT NULL, tipo_identificador INTEGER NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('agendada','confirmada','llego','atendida','cancelada','no_asistio')),
  centro_id TEXT NOT NULL DEFAULT 'CEN-01', cancelada_en TEXT, origen_cupo_id INTEGER);
-- R6: dos citas activas no ocupan el mismo box a la misma hora.
-- ponytail: cubre bloques alineados de 30 min (los datos); con duraciones distintas validar solape por intervalo.
CREATE UNIQUE INDEX IF NOT EXISTS citas_box_hora ON citas(box, fecha_hora) WHERE estado <> 'cancelada';
CREATE TABLE IF NOT EXISTS historial (paciente_id TEXT NOT NULL, fecha TEXT NOT NULL, estado_final TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lista_espera (
  paciente_id TEXT NOT NULL, especialidad_codigo INTEGER NOT NULL,
  prioridad TEXT NOT NULL CHECK (prioridad IN ('Alta','Media','Baja')), fecha_ingreso TEXT NOT NULL,
  centro_id TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'esperando' CHECK (estado IN ('esperando','agendado')),
  PRIMARY KEY (paciente_id, especialidad_codigo));
CREATE TABLE IF NOT EXISTS cupos (
  id INTEGER PRIMARY KEY, cita_id TEXT NOT NULL UNIQUE REFERENCES citas(cita_id), liberado_en TEXT,
  estado TEXT NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto','recuperado','agotado')), cita_nueva_id TEXT);
CREATE TABLE IF NOT EXISTS ofertas (
  id INTEGER PRIMARY KEY, cupo_id INTEGER NOT NULL REFERENCES cupos(id), paciente_id TEXT NOT NULL,
  ofrecida_en TEXT NOT NULL, secretaria TEXT NOT NULL,
  respuesta TEXT CHECK (respuesta IN ('acepta','rechaza','no_contesta')), respondida_en TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS ofertas_una_pendiente ON ofertas(cupo_id) WHERE respuesta IS NULL;
-- R5: las ofertas no se borran; solo se registra la respuesta, una vez.
CREATE TRIGGER IF NOT EXISTS ofertas_sin_borrado BEFORE DELETE ON ofertas
BEGIN SELECT RAISE(ABORT, 'Las ofertas no se pueden borrar'); END;
CREATE TRIGGER IF NOT EXISTS ofertas_inmutables BEFORE UPDATE ON ofertas
WHEN OLD.respuesta IS NOT NULL OR NEW.respuesta IS NULL OR NEW.respondida_en IS NULL
  OR NEW.cupo_id IS NOT OLD.cupo_id OR NEW.paciente_id IS NOT OLD.paciente_id
  OR NEW.ofrecida_en IS NOT OLD.ofrecida_en OR NEW.secretaria IS NOT OLD.secretaria
BEGIN SELECT RAISE(ABORT, 'Una oferta solo admite registrar su respuesta, una vez'); END;
CREATE TABLE IF NOT EXISTS reloj (id INTEGER PRIMARY KEY CHECK (id = 1), ahora TEXT NOT NULL);
`;

// ponytail: split simple; los archivos del desafío no traen campos entre comillas ni comas internas.
export function leerCsv(ruta, sep = ',') {
  const [cabecera, ...filas] = readFileSync(ruta, 'utf8').replace('﻿', '').trim().split('\n');
  const campos = cabecera.trimEnd().split(sep);
  return filas.map((f) => {
    const valores = f.trimEnd().split(sep);
    return Object.fromEntries(campos.map((c, i) => [c, valores[i]]));
  });
}

export function transaccion(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function cargarDatos(db, dir) {
  const ins = (sql, filas, map) => {
    const st = db.prepare(sql);
    for (const f of filas) st.run(...map(f));
  };
  ins('INSERT INTO centros VALUES (?,?,?,?,?)', leerCsv(join(dir, 'centros.csv')),
    (f) => [f.centro_id, f.nombre, f.codigo_deis, Number(f.region_codigo), Number(f.comuna_codigo)]);
  ins('INSERT INTO especialidades VALUES (?,?)',
    leerCsv(join(dir, 'codigos_n231', 'especialidad-subespecialidad_medica_v1.0.0.csv'), ';'),
    (f) => [Number(f['Código']), f.Valor]);
  ins(`INSERT INTO citas (cita_id, fecha_hora, duracion_min, profesional_id, box, especialidad_codigo,
      tipo_consulta_codigo, paciente_id, tipo_identificador, estado) VALUES (?,?,?,?,?,?,?,?,?,?)`,
  leerCsv(join(dir, 'agenda.csv')),
  (f) => [f.cita_id, f.fecha_hora, Number(f.duracion_min), f.profesional_id, f.box, Number(f.especialidad_codigo),
    Number(f.tipo_consulta_codigo), f.paciente_id, Number(f.tipo_identificador), f.estado]);
  ins('INSERT INTO historial VALUES (?,?,?)', leerCsv(join(dir, 'historial_asistencia.csv')),
    (f) => [f.paciente_id, f.fecha, f.estado_final]);
  ins('INSERT INTO lista_espera (paciente_id, especialidad_codigo, prioridad, fecha_ingreso, centro_id) VALUES (?,?,?,?,?)',
    leerCsv(join(dir, 'lista_espera.csv')),
    (f) => [f.paciente_id, Number(f.especialidad_codigo), f.prioridad, f.fecha_ingreso, f.centro_id]);
  // Las canceladas de los datos son del 17–18-12 y la referencia es 16-12 12:00: se cancelaron con ≥ 60 min.
  db.exec("INSERT INTO cupos (cita_id) SELECT cita_id FROM citas WHERE estado = 'cancelada' ORDER BY cita_id");
  db.prepare('INSERT INTO reloj VALUES (1, ?)').run(AHORA_INICIAL);
}

export function abrirDb(ruta = process.env.DB_PATH ?? join(RAIZ, 'data', 'noshow.db'), dir = join(RAIZ, 'data')) {
  const db = new DatabaseSync(ruta);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(ESQUEMA);
  if (db.prepare('SELECT COUNT(*) AS n FROM citas').get().n === 0) transaccion(db, () => cargarDatos(db, dir));
  return db;
}

export const getAhora = (db) => db.prepare('SELECT ahora FROM reloj WHERE id = 1').get().ahora;

export function setAhora(db, ahora) {
  if (!esFechaHora(ahora)) throw new ReglaError('Hora inválida: use AAAA-MM-DD HH:MM', 400);
  if (minutosEntre(getAhora(db), ahora) < 0) throw new ReglaError('El reloj solo avanza');
  db.prepare('UPDATE reloj SET ahora = ? WHERE id = 1').run(ahora);
  return ahora;
}

// R7: inasistencias por paciente (historial + agenda) en la ventana de la fecha de referencia.
export function inasistenciasPorPaciente(db, fechaRef) {
  const filas = db.prepare(`
    SELECT paciente_id, fecha FROM historial WHERE estado_final = 'no_asistio'
    UNION ALL
    SELECT paciente_id, substr(fecha_hora, 1, 10) FROM citas WHERE estado = 'no_asistio'`).all();
  const fechas = new Map();
  for (const f of filas) fechas.set(f.paciente_id, [...(fechas.get(f.paciente_id) ?? []), f.fecha]);
  const conteo = new Map();
  for (const [p, fs] of fechas) conteo.set(p, contarInasistencias(fs, fechaRef));
  return conteo;
}
