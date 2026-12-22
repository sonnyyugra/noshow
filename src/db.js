// Persistencia SQLite: esquema, carga inicial desde los CSV del desafío y operaciones.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ReglaError, contarInasistencias, esFechaHora, minutosEntre, validarTransicion, evaluarLiberacion,
  clasificarCandidatos, seSolapan, UMBRAL_RIESGO, TRANSICIONES, MINUTOS_LIBERACION,
} from './reglas.js';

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

export function riesgoDe(inasistencias, pacienteId) {
  const n = inasistencias.get(pacienteId) ?? 0;
  return { inasistencias: n, riesgo: n >= UMBRAL_RIESGO };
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

// ---------- Operaciones: estados, cupos y ofertas ----------

export const RESPUESTAS = ['acepta', 'rechaza', 'no_contesta'];
const noExiste = (que, id) => new ReglaError(`No existe ${que} ${id}`, 404);

function exigirSecretaria(secretaria) {
  if (typeof secretaria !== 'string' || !secretaria.trim()) throw new ReglaError('Seleccione la secretaria', 400);
}

function obtenerCita(db, id) {
  const c = db.prepare('SELECT * FROM citas WHERE cita_id = ?').get(id);
  if (!c) throw noExiste('la cita', id);
  return c;
}

const SQL_CUPO = `SELECT cu.*, c.fecha_hora, c.duracion_min, c.especialidad_codigo, c.centro_id, c.box,
  c.profesional_id, c.paciente_id AS paciente_original, e.nombre AS especialidad
  FROM cupos cu JOIN citas c ON c.cita_id = cu.cita_id LEFT JOIN especialidades e ON e.codigo = c.especialidad_codigo`;

function obtenerCupo(db, id) {
  const c = db.prepare(`${SQL_CUPO} WHERE cu.id = ?`).get(id);
  if (!c) throw noExiste('el cupo', id);
  return c;
}

const obtenerOferta = (db, id) => db.prepare('SELECT * FROM ofertas WHERE id = ?').get(id);

// Un cupo abierto cuya hora ya llegó se muestra como vencido (no se guarda: depende del reloj).
export function estadoVisible(cupo, ahora) {
  return cupo.estado === 'abierto' && minutosEntre(ahora, cupo.fecha_hora) <= 0 ? 'vencido' : cupo.estado;
}

function exigirCupoAbierto(db, cupoId, ahora) {
  const cupo = obtenerCupo(db, cupoId);
  const estado = estadoVisible(cupo, ahora);
  if (estado !== 'abierto') throw new ReglaError(`El cupo está ${estado}`);
  return cupo;
}

// R1 + R2
export function cambiarEstado(db, citaId, estado) {
  return transaccion(db, () => {
    const cita = obtenerCita(db, citaId);
    validarTransicion(cita.estado, estado);
    if (estado !== 'cancelada') {
      db.prepare('UPDATE citas SET estado = ? WHERE cita_id = ?').run(estado, citaId);
      return { cita: obtenerCita(db, citaId), cupo: null, liberacion: null };
    }
    const ahora = getAhora(db);
    db.prepare('UPDATE citas SET estado = ?, cancelada_en = ? WHERE cita_id = ?').run(estado, ahora, citaId);
    const liberacion = evaluarLiberacion(cita.fecha_hora, ahora);
    let cupo = null;
    if (liberacion.libera) {
      const { lastInsertRowid } = db.prepare('INSERT INTO cupos (cita_id, liberado_en) VALUES (?, ?)').run(citaId, ahora);
      cupo = obtenerCupo(db, lastInsertRowid);
    }
    return { cita: obtenerCita(db, citaId), cupo, liberacion };
  });
}

function citasActivasPorPaciente(db) {
  const porPaciente = {};
  for (const c of db.prepare("SELECT cita_id, paciente_id, fecha_hora, duracion_min FROM citas WHERE estado <> 'cancelada'").all()) {
    (porPaciente[c.paciente_id] ??= []).push(c);
  }
  return porPaciente;
}

// R3 + R4 desde la BD, con la marca de riesgo (R7) como dato informativo.
export function candidatosCupo(db, cupoId) {
  const cupo = obtenerCupo(db, cupoId);
  const ahora = getAhora(db);
  const espera = db.prepare("SELECT * FROM lista_espera WHERE estado = 'esperando' AND especialidad_codigo = ?")
    .all(cupo.especialidad_codigo);
  const yaOfrecidos = new Set(db.prepare('SELECT paciente_id FROM ofertas WHERE cupo_id = ?').all(cupoId).map((o) => o.paciente_id));
  const r = clasificarCandidatos({ cupo, espera, citasPorPaciente: citasActivasPorPaciente(db), yaOfrecidos });
  const inas = inasistenciasPorPaciente(db, ahora.slice(0, 10));
  const marcar = (p) => ({ ...p, ...riesgoDe(inas, p.paciente_id) });
  return { cupo: { ...cupo, estado: estadoVisible(cupo, ahora) }, candidatos: r.candidatos.map(marcar), excluidos: r.excluidos.map(marcar) };
}

// Crea la oferta pendiente al primer candidato; sin candidatos marca el cupo agotado y devuelve null.
function crearSiguienteOferta(db, cupoId, secretaria, ahora) {
  const [primero] = candidatosCupo(db, cupoId).candidatos;
  if (!primero) {
    db.prepare("UPDATE cupos SET estado = 'agotado' WHERE id = ?").run(cupoId);
    return null;
  }
  const { lastInsertRowid } = db.prepare('INSERT INTO ofertas (cupo_id, paciente_id, ofrecida_en, secretaria) VALUES (?, ?, ?, ?)')
    .run(cupoId, primero.paciente_id, ahora, secretaria.trim());
  return obtenerOferta(db, lastInsertRowid);
}

export function ofrecer(db, cupoId, secretaria) {
  exigirSecretaria(secretaria);
  const ahora = getAhora(db);
  exigirCupoAbierto(db, cupoId, ahora);
  if (db.prepare('SELECT 1 FROM ofertas WHERE cupo_id = ? AND respuesta IS NULL').get(cupoId)) {
    throw new ReglaError('El cupo ya tiene una oferta pendiente');
  }
  // Fuera de transacción a propósito: si no hay candidatos, el cupo queda agotado aunque se informe el error.
  const oferta = crearSiguienteOferta(db, cupoId, secretaria, ahora);
  if (!oferta) throw new ReglaError('Sin candidatos: el cupo queda agotado');
  return oferta;
}

function siguienteCitaId(db) {
  const { n } = db.prepare('SELECT MAX(CAST(substr(cita_id, 5) AS INTEGER)) AS n FROM citas').get();
  return `CIT-${String(n + 1).padStart(4, '0')}`;
}

function aceptar(db, oferta, cupo, ahora) {
  const entrada = db.prepare("SELECT 1 FROM lista_espera WHERE paciente_id = ? AND especialidad_codigo = ? AND estado = 'esperando'")
    .get(oferta.paciente_id, cupo.especialidad_codigo);
  if (!entrada) throw new ReglaError(`${oferta.paciente_id} ya no está en espera de ${cupo.especialidad}: registre rechazo o no contesta`);
  const choque = (citasActivasPorPaciente(db)[oferta.paciente_id] ?? []).find((c) => seSolapan(c, cupo));
  if (choque) throw new ReglaError(`${oferta.paciente_id} ya tiene ${choque.cita_id} a esa hora: registre rechazo o no contesta`);
  db.prepare("UPDATE ofertas SET respuesta = 'acepta', respondida_en = ? WHERE id = ?").run(ahora, oferta.id);
  const citaId = siguienteCitaId(db);
  db.prepare(`INSERT INTO citas (cita_id, fecha_hora, duracion_min, profesional_id, box, especialidad_codigo,
      tipo_consulta_codigo, paciente_id, tipo_identificador, estado, centro_id, origen_cupo_id)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, 7, 'confirmada', ?, ?)`)
    .run(citaId, cupo.fecha_hora, cupo.duracion_min, cupo.profesional_id, cupo.box, cupo.especialidad_codigo,
      oferta.paciente_id, cupo.centro_id, cupo.id);
  db.prepare("UPDATE lista_espera SET estado = 'agendado' WHERE paciente_id = ? AND especialidad_codigo = ?")
    .run(oferta.paciente_id, cupo.especialidad_codigo);
  db.prepare("UPDATE cupos SET estado = 'recuperado', cita_nueva_id = ? WHERE id = ?").run(citaId, cupo.id);
  return { oferta: obtenerOferta(db, oferta.id), siguiente: null, cupo: obtenerCupo(db, cupo.id) };
}

// R5: registra la respuesta (una vez) y, si no acepta, pasa al siguiente candidato.
export function responder(db, ofertaId, respuesta, secretaria) {
  if (!RESPUESTAS.includes(respuesta)) throw new ReglaError(`Respuesta inválida: ${respuesta}`, 400);
  exigirSecretaria(secretaria);
  return transaccion(db, () => {
    const oferta = obtenerOferta(db, ofertaId);
    if (!oferta) throw noExiste('la oferta', ofertaId);
    if (oferta.respuesta) throw new ReglaError('La oferta ya fue respondida');
    const ahora = getAhora(db);
    const cupo = exigirCupoAbierto(db, oferta.cupo_id, ahora);
    if (respuesta === 'acepta') return aceptar(db, oferta, cupo, ahora);
    db.prepare('UPDATE ofertas SET respuesta = ?, respondida_en = ? WHERE id = ?').run(respuesta, ahora, ofertaId);
    const siguiente = crearSiguienteOferta(db, cupo.id, secretaria, ahora);
    return { oferta: obtenerOferta(db, ofertaId), siguiente, cupo: obtenerCupo(db, cupo.id) };
  });
}

// ---------- Lecturas para la interfaz ----------

const SQL_CITA = `SELECT c.*, e.nombre AS especialidad FROM citas c
  LEFT JOIN especialidades e ON e.codigo = c.especialidad_codigo`;

const inasistenciasAhora = (db) => inasistenciasPorPaciente(db, getAhora(db).slice(0, 10));

export function agenda(db, fecha) {
  const inas = inasistenciasAhora(db);
  return db.prepare(`${SQL_CITA} WHERE substr(c.fecha_hora, 1, 10) = ?
      ORDER BY c.fecha_hora, c.profesional_id, c.estado = 'cancelada' DESC`).all(fecha)
    .map((c) => ({ ...c, ...riesgoDe(inas, c.paciente_id), siguientes: TRANSICIONES[c.estado] }));
}

export function listarCupos(db) {
  const ahora = getAhora(db);
  const ofertas = db.prepare('SELECT * FROM ofertas ORDER BY id').all();
  return db.prepare(`${SQL_CUPO} ORDER BY c.fecha_hora, cu.id`).all()
    .map((cu) => ({ ...cu, estado: estadoVisible(cu, ahora), ofertas: ofertas.filter((o) => o.cupo_id === cu.id) }));
}

// Citas futuras por confirmar o confirmadas: más inasistencias primero, luego sin confirmar, luego por hora.
export function recordatorios(db) {
  const inas = inasistenciasAhora(db);
  const pendiente = (c) => (c.estado === 'agendada' ? 0 : 1);
  return db.prepare(`${SQL_CITA} WHERE c.estado IN ('agendada', 'confirmada') AND c.fecha_hora > ?`).all(getAhora(db))
    .map((c) => ({ ...c, ...riesgoDe(inas, c.paciente_id) }))
    .sort((a, b) => b.inasistencias - a.inasistencias || pendiente(a) - pendiente(b) || a.fecha_hora.localeCompare(b.fecha_hora));
}

export function panel(db) {
  const cupos = listarCupos(db);
  const cuenta = (estado) => cupos.filter((c) => c.estado === estado).length;
  const liberados = cupos.length;
  const recuperados = cuenta('recuperado');
  const canceladasTardias = db.prepare("SELECT fecha_hora, cancelada_en FROM citas WHERE estado = 'cancelada' AND cancelada_en IS NOT NULL")
    .all().filter((c) => minutosEntre(c.cancelada_en, c.fecha_hora) < MINUTOS_LIBERACION).length;
  const ofertas = db.prepare(`SELECT o.*, cu.cita_id, c.fecha_hora, c.box, e.nombre AS especialidad
      FROM ofertas o JOIN cupos cu ON cu.id = o.cupo_id JOIN citas c ON c.cita_id = cu.cita_id
      LEFT JOIN especialidades e ON e.codigo = c.especialidad_codigo ORDER BY o.id`).all();
  return {
    ahora: getAhora(db), liberados, recuperados,
    tasaRecuperacion: liberados ? Math.round((recuperados * 100) / liberados) : 0,
    agotados: cuenta('agotado'), vencidos: cuenta('vencido'), abiertos: cuenta('abierto'),
    canceladasTardias, noAsistio: db.prepare("SELECT COUNT(*) AS n FROM citas WHERE estado = 'no_asistio'").get().n,
    ofertas,
  };
}
