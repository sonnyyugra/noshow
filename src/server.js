// API JSON + archivos estáticos con node:http, sin dependencias.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as datos from './db.js';
import { ReglaError, TRANSICIONES, esFechaHora } from './reglas.js';

const PUBLICO = join(import.meta.dirname, '..', 'public');
const ESTATICOS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};
const LIMITE_CUERPO = 10_000;

function exigirFecha(fecha) {
  if (!esFechaHora(`${fecha} 00:00`)) throw new ReglaError('Fecha inválida: use AAAA-MM-DD', 400);
  return fecha;
}

function exigirEstado(estado) {
  if (!(estado in TRANSICIONES)) throw new ReglaError(`Estado desconocido: ${estado}`, 400);
  return estado;
}

const RUTAS = [
  ['GET', 'api/reloj', (db) => ({ ahora: datos.getAhora(db) })],
  ['PUT', 'api/reloj', (db, p, b) => ({ ahora: datos.setAhora(db, b.ahora) })],
  ['GET', 'api/agenda', (db, p, b, q) => datos.agenda(db, exigirFecha(q.get('fecha')))],
  ['POST', 'api/citas/:id/estado', (db, p, b) => datos.cambiarEstado(db, p.id, exigirEstado(b.estado))],
  ['GET', 'api/cupos', (db) => datos.listarCupos(db)],
  ['GET', 'api/cupos/:id/candidatos', (db, p) => datos.candidatosCupo(db, Number(p.id))],
  ['POST', 'api/cupos/:id/ofertas', (db, p, b) => datos.ofrecer(db, Number(p.id), b.secretaria), 201],
  ['POST', 'api/ofertas/:id/respuesta', (db, p, b) => datos.responder(db, Number(p.id), b.respuesta, b.secretaria)],
  ['GET', 'api/recordatorios', (db) => datos.recordatorios(db)],
  ['GET', 'api/panel', (db) => datos.panel(db)],
];

function coincidir(patron, segmentos) {
  const partes = patron.split('/');
  if (partes.length !== segmentos.length) return null;
  const params = {};
  for (let i = 0; i < partes.length; i++) {
    if (partes[i].startsWith(':')) params[partes[i].slice(1)] = decodeURIComponent(segmentos[i]);
    else if (partes[i] !== segmentos[i]) return null;
  }
  return params;
}

async function leerJson(req) {
  let texto = '';
  for await (const trozo of req) {
    texto += trozo;
    if (texto.length > LIMITE_CUERPO) throw new ReglaError('Cuerpo demasiado grande', 413);
  }
  if (!texto) return {};
  let valor;
  try { valor = JSON.parse(texto); } catch { throw new ReglaError('JSON inválido', 400); }
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) throw new ReglaError('Se espera un objeto JSON', 400);
  return valor;
}

function enviar(res, status, cuerpo, tipo = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': tipo });
  res.end(tipo.startsWith('application/json') ? JSON.stringify(cuerpo) : cuerpo);
}

function aRespuestaDeError(e) {
  if (e instanceof ReglaError) return [e.status, e.message];
  if (e instanceof URIError) return [400, 'URL inválida'];
  // Restricciones de la BD (R5/R6) que el flujo no alcanzó a validar antes.
  if (e.code === 'ERR_SQLITE_ERROR' && String(e.message).includes('constraint')) return [409, 'Conflicto con la agenda: box u horario ocupado'];
  if (e.code === 'ERR_SQLITE_ERROR' && String(e.message).includes('oferta')) return [409, e.message];
  console.error(e);
  return [500, 'Error interno'];
}

async function atender(db, req, res) {
  const url = new URL(req.url, 'http://localhost');
  const estatico = req.method === 'GET' && ESTATICOS[url.pathname];
  if (estatico) return enviar(res, 200, await readFile(join(PUBLICO, estatico[0])), estatico[1]);
  const segmentos = url.pathname.split('/').filter(Boolean);
  for (const [metodo, patron, fn, status = 200] of RUTAS) {
    const params = req.method === metodo && coincidir(patron, segmentos);
    if (params) {
      const cuerpo = ['POST', 'PUT'].includes(metodo) ? await leerJson(req) : {};
      return enviar(res, status, fn(db, params, cuerpo, url.searchParams));
    }
  }
  enviar(res, 404, { error: 'No encontrado' });
}

export function crearServidor(db) {
  return createServer((req, res) => {
    atender(db, req, res).catch((e) => {
      const [status, error] = aRespuestaDeError(e);
      enviar(res, status, { error });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const puerto = Number(process.env.PORT ?? 3000);
  crearServidor(datos.abrirDb()).listen(puerto, () => console.log(`No-show escuchando en http://localhost:${puerto}`));
}
