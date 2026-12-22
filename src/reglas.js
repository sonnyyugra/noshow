// Reglas de negocio puras (sin BD). Fechas como texto local 'AAAA-MM-DD HH:MM'.

export class ReglaError extends Error {
  constructor(mensaje, status = 409) {
    super(mensaje);
    this.status = status;
  }
}

// R1: única fuente de verdad de los cambios de estado permitidos.
export const TRANSICIONES = {
  agendada: ['confirmada', 'cancelada', 'no_asistio'],
  confirmada: ['llego', 'cancelada', 'no_asistio'],
  llego: ['atendida'],
  atendida: [],
  cancelada: [],
  no_asistio: [],
};

export function validarTransicion(desde, hacia) {
  if (!TRANSICIONES[desde]?.includes(hacia)) {
    throw new ReglaError(`No se puede pasar de "${desde}" a "${hacia}"`);
  }
}

// ponytail: se interpreta como UTC solo para restar; nunca se muestra ni se convierte de zona.
const aMs = (s) => Date.parse(s.replace(' ', 'T') + (s.length === 10 ? 'T00:00Z' : ':00Z'));

// 'AAAA-MM-DD HH:MM' real (rechaza 2026-13-45 99:99 comparando ida y vuelta).
export function esFechaHora(s) {
  if (typeof s !== 'string' || s.length !== 16) return false;
  const t = aMs(s);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 16).replace('T', ' ') === s;
}

export function minutosEntre(desde, hasta) {
  return Math.round((aMs(hasta) - aMs(desde)) / 60000);
}

// R2: un cupo se libera si faltan 60 minutos o más para el inicio.
export const MINUTOS_LIBERACION = 60;

export function evaluarLiberacion(inicio, ahora) {
  const faltan = minutosEntre(ahora, inicio);
  const libera = faltan >= MINUTOS_LIBERACION;
  const motivo = libera
    ? `Cupo liberado: faltan ${faltan} min para la cita`
    : `No se libera cupo: faltan ${faltan} min y se requieren al menos ${MINUTOS_LIBERACION}`;
  return { libera, faltan, motivo };
}

export function seSolapan(a, b) {
  const ia = aMs(a.fecha_hora), ib = aMs(b.fecha_hora);
  return ia < ib + b.duracion_min * 60000 && ib < ia + a.duracion_min * 60000;
}

// R3: Alta > Media > Baja, luego ingreso más antiguo.
export const PRIORIDAD = { Alta: 0, Media: 1, Baja: 2 };

const compararEspera = (a, b) =>
  PRIORIDAD[a.prioridad] - PRIORIDAD[b.prioridad]
  || a.fecha_ingreso.localeCompare(b.fecha_ingreso)
  || a.paciente_id.localeCompare(b.paciente_id);

function motivoExclusion(p, { cupo, citasPorPaciente, yaOfrecidos }) {
  if (p.centro_id !== cupo.centro_id) return `Espera en otro centro (${p.centro_id})`;
  if (yaOfrecidos.has(p.paciente_id)) return 'Ya se le ofreció este cupo';
  const choque = (citasPorPaciente[p.paciente_id] ?? []).find((c) => seSolapan(c, cupo));
  if (choque) return `Tiene ${choque.cita_id} a esa hora (${choque.fecha_hora})`;
  return null;
}

// Explica la posición frente al siguiente de la lista.
function porQue(p, siguiente) {
  if (!siguiente) return `Prioridad ${p.prioridad}, espera desde ${p.fecha_ingreso}. Último de la lista`;
  if (siguiente.prioridad !== p.prioridad) {
    return `Prioridad ${p.prioridad}; ${siguiente.paciente_id} tiene prioridad ${siguiente.prioridad}`;
  }
  return `Prioridad ${p.prioridad}; ingresó antes que ${siguiente.paciente_id} (${p.fecha_ingreso} frente a ${siguiente.fecha_ingreso})`;
}

// R3 + R4: candidatos ordenados con su "por qué" y excluidos con motivo.
export function clasificarCandidatos({ cupo, espera, citasPorPaciente, yaOfrecidos }) {
  const aptos = [];
  const excluidos = [];
  const ctx = { cupo, citasPorPaciente, yaOfrecidos };
  for (const p of [...espera].sort(compararEspera)) {
    if (p.especialidad_codigo !== cupo.especialidad_codigo) continue;
    const motivo = motivoExclusion(p, ctx);
    if (motivo) excluidos.push({ ...p, motivo });
    else aptos.push(p);
  }
  const candidatos = aptos.map((p, i) => ({ ...p, posicion: i + 1, porQue: porQue(p, aptos[i + 1]) }));
  return { candidatos, excluidos };
}

// R7: inasistencias en [fechaRef − 90 días, fechaRef], ambos extremos incluidos.
export const VENTANA_RIESGO_DIAS = 90;
export const UMBRAL_RIESGO = 2;

export function contarInasistencias(fechas, fechaRef) {
  const fin = aMs(fechaRef.slice(0, 10));
  const inicio = fin - VENTANA_RIESGO_DIAS * 86400000;
  return fechas.filter((f) => {
    const t = aMs(f.slice(0, 10));
    return t >= inicio && t <= fin;
  }).length;
}
