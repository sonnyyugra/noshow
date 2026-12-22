// Interfaz sin framework: cada vista pide sus datos a la API y se vuelve a dibujar completa.
const SECRETARIAS = ['Carla Muñoz', 'Paula Soto'];
const DIAS = [['2026-12-16', 'Mié 16'], ['2026-12-17', 'Jue 17'], ['2026-12-18', 'Vie 18']];
const ESTADO = { agendada: 'Agendada', confirmada: 'Confirmada', llego: 'Llegó', atendida: 'Atendida', cancelada: 'Cancelada', no_asistio: 'No asistió' };
const ACCION = { confirmada: 'Confirmar', llego: 'Llegó', atendida: 'Atendida', cancelada: 'Cancelar', no_asistio: 'No asistió' };
const RESPUESTA = { acepta: 'Aceptó', rechaza: 'Rechazó', no_contesta: 'No contestó' };
const CUPO = { abierto: 'Abierto', vencido: 'Vencido', recuperado: 'Recuperado', agotado: 'Sin candidatos' };

const st = { vista: location.hash.slice(1) in { agenda: 1, cupos: 1, recordatorios: 1, panel: 1 } ? location.hash.slice(1) : 'agenda', dia: DIAS[0][0], cupo: null, ahora: '' };
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const fecha = (s) => (s ? `${s.slice(8, 10)}-${s.slice(5, 7)} ${s.slice(11, 16)}` : '—');
const chip = (clave, texto) => `<span class="chip c-${esc(clave)}">${esc(texto)}</span>`;
const riesgo = (x) => (x.riesgo ? `<span class="riesgo" title="${x.inasistencias} inasistencias en los últimos 90 días">Riesgo de inasistencia (${x.inasistencias})</span>` : '');

const guardado = {
  leer: () => { try { return localStorage.getItem('secretaria'); } catch { return null; } },
  escribir: (v) => { try { localStorage.setItem('secretaria', v); } catch { /* sin almacenamiento: no pasa nada */ } },
};

async function api(ruta, metodo = 'GET', cuerpo) {
  const r = await fetch(ruta, { method: metodo, headers: { 'content-type': 'application/json' }, body: cuerpo && JSON.stringify(cuerpo) });
  const datos = await r.json();
  if (!r.ok) throw new Error(datos.error ?? `Error ${r.status}`);
  return datos;
}

function aviso(texto, tipo = 'ok', boton = '') {
  const el = $('#aviso');
  el.className = tipo;
  el.innerHTML = texto ? `<span>${esc(texto)}</span>${boton}` : '';
}

const secretaria = () => $('#secretaria').value;

// ---------- Agenda ----------
function celdaCita(c) {
  const botones = c.siguientes.map((s) => `<button data-cita="${esc(c.cita_id)}" data-estado="${s}">${ACCION[s]}</button>`).join('');
  return `<div class="cita e-${c.estado}">
    <div class="cab"><span>${esc(c.paciente_id)}</span>${chip(c.estado, ESTADO[c.estado])}</div>
    <div class="id">${esc(c.cita_id)}${c.origen_cupo_id ? ', cupo recuperado' : ''}</div>
    ${riesgo(c)}
    ${botones ? `<div class="acciones">${botones}</div>` : ''}
  </div>`;
}

async function vistaAgenda() {
  const citas = await api(`/api/agenda?fecha=${st.dia}`);
  const profs = [...new Map(citas.map((c) => [c.profesional_id, c])).values()].sort((a, b) => a.profesional_id.localeCompare(b.profesional_id));
  const horas = [...new Set(citas.map((c) => c.fecha_hora.slice(11)))].sort();
  const dias = DIAS.map(([d, t]) => `<button data-dia="${d}" aria-pressed="${d === st.dia}">${t}</button>`).join('');
  const cab = profs.map((p) => `<th class="prof">${esc(p.profesional_id)}, box ${esc(p.box)}<small>${esc(p.especialidad)}</small></th>`).join('');
  const filas = horas.map((h) => `<tr><td>${h}</td>${profs.map((p) => `<td>${citas
    .filter((c) => c.profesional_id === p.profesional_id && c.fecha_hora.endsWith(h)).map(celdaCita).join('')}</td>`).join('')}</tr>`).join('');
  return `<div class="dias" role="group" aria-label="Día">${dias}</div>
    <div class="desliza"><table class="agenda"><thead><tr><th>Hora</th>${cab}</tr></thead><tbody>${filas}</tbody></table></div>`;
}

async function cambiarEstado(citaId, estado) {
  if (estado === 'cancelada' && !confirm(`¿Cancelar la cita ${citaId}?`)) return;
  const r = await api(`/api/citas/${citaId}/estado`, 'POST', { estado });
  if (estado !== 'cancelada') return aviso(`${citaId} quedó como «${ESTADO[estado]}».`);
  if (r.cupo) aviso(`${citaId} cancelada. ${r.liberacion.motivo}.`, 'ok', `<button class="primario" data-ir-cupo="${r.cupo.id}">Ofrecer el cupo</button>`);
  else aviso(`${citaId} cancelada. ${r.liberacion.motivo}.`, 'info');
}

// ---------- Cupos ----------
function listaCupos(cupos) {
  if (!cupos.length) return '<p class="tenue">Aún no hay cupos liberados. Se liberan al cancelar una cita con 60 minutos o más de anticipación.</p>';
  return `<div class="lista-cupos">${cupos.map((c) => `<button data-cupo="${c.id}" aria-pressed="${c.id === st.cupo}">
    <strong>${esc(c.especialidad)}</strong><span>${fecha(c.fecha_hora)}, box ${esc(c.box)}</span>
    <span>${chip(c.estado, CUPO[c.estado])} <span class="tenue">${c.ofertas.length} ofertas</span></span></button>`).join('')}</div>`;
}

function bloqueLlamada(cupo, pendiente, candidatos) {
  if (pendiente) {
    const botones = Object.entries(RESPUESTA).map(([k, t]) => `<button ${k === 'acepta' ? 'class="primario"' : ''} data-oferta="${pendiente.id}" data-respuesta="${k}">${t}</button>`).join('');
    return `<div class="llamar"><div><strong>Llamar a ${esc(pendiente.paciente_id)}</strong>
      <p class="tenue">Oferta registrada ${fecha(pendiente.ofrecida_en)} por ${esc(pendiente.secretaria)}. Registra qué respondió:</p></div>
      <div class="botones">${botones}</div></div>`;
  }
  if (cupo.estado === 'recuperado') return `<div class="llamar"><strong>Cupo recuperado: cita ${esc(cupo.cita_nueva_id)} confirmada.</strong></div>`;
  if (cupo.estado !== 'abierto') return `<div class="llamar"><strong>${CUPO[cupo.estado]}.</strong><p class="tenue">${cupo.estado === 'vencido' ? 'La hora del cupo ya pasó.' : 'Nadie de la lista de espera aceptó este cupo.'}</p></div>`;
  if (!candidatos.length) return '<div class="llamar"><strong>No hay candidatos en la lista de espera.</strong></div>';
  return `<div class="llamar"><button class="primario" data-ofrecer="${cupo.id}">Ofrecer a ${esc(candidatos[0].paciente_id)}</button></div>`;
}

function tablaCandidatos(candidatos, excluidos) {
  const filas = candidatos.map((c, i) => `<tr class="${i === 0 ? 'fila-siguiente' : ''}"><td>${c.posicion}</td><td><strong>${esc(c.paciente_id)}</strong> ${riesgo(c)}</td>
    <td>${esc(c.prioridad)}</td><td>${esc(c.fecha_ingreso)}</td><td>${esc(c.porQue)}</td></tr>`).join('');
  const fuera = excluidos.map((e) => `<tr><td>${esc(e.paciente_id)}</td><td>${esc(e.motivo)}</td></tr>`).join('');
  return `<h3>Orden de la lista de espera</h3>
    <p class="tenue">Prioridad clínica (Alta, Media, Baja) y, a igual prioridad, la fecha de ingreso más antigua. Solo misma especialidad y centro, sin otra cita a esa hora.</p>
    ${candidatos.length ? `<div class="desliza"><table><thead><tr><th>#</th><th>Paciente</th><th>Prioridad</th><th>En espera desde</th><th>Por qué</th></tr></thead><tbody>${filas}</tbody></table></div>` : '<p>Sin candidatos.</p>'}
    ${excluidos.length ? `<h3>No se les puede ofrecer</h3><div class="desliza"><table><thead><tr><th>Paciente</th><th>Motivo</th></tr></thead><tbody>${fuera}</tbody></table></div>` : ''}`;
}

async function detalleCupo(cupo) {
  const { candidatos, excluidos } = await api(`/api/cupos/${cupo.id}/candidatos`);
  const pendiente = cupo.ofertas.find((o) => !o.respuesta);
  const historial = cupo.ofertas.map((o) => `<li><div><strong>${esc(o.paciente_id)}</strong> ${chip(o.respuesta ?? 'pendiente', RESPUESTA[o.respuesta] ?? 'Esperando respuesta')}
    <p class="tenue">Ofrecido ${fecha(o.ofrecida_en)} por ${esc(o.secretaria)}${o.respondida_en ? `, respondió ${fecha(o.respondida_en)}` : ''}</p></div></li>`).join('');
  return `<section>
    <h2>${esc(cupo.especialidad)}, ${fecha(cupo.fecha_hora)}</h2>
    <p>${esc(cupo.profesional_id)}, box ${esc(cupo.box)}. Lo liberó la cancelación de ${esc(cupo.cita_id)}${cupo.liberado_en ? ` (${fecha(cupo.liberado_en)})` : ' (cancelada antes de la carga de datos)'}. ${chip(cupo.estado, CUPO[cupo.estado])}</p>
    ${bloqueLlamada(cupo, pendiente, candidatos)}
    <h3>Ofertas registradas</h3>
    ${historial ? `<ol class="turnos">${historial}</ol>` : '<p class="tenue">Todavía no se ofrece a nadie.</p>'}
    ${cupo.estado === 'abierto' ? tablaCandidatos(candidatos, excluidos) : ''}
  </section>`;
}

async function vistaCupos() {
  const cupos = await api('/api/cupos');
  if (!cupos.some((c) => c.id === st.cupo)) st.cupo = (cupos.find((c) => c.estado === 'abierto') ?? cupos[0])?.id ?? null;
  const actual = cupos.find((c) => c.id === st.cupo);
  return `<div class="cupos"><div>${listaCupos(cupos)}</div><div>${actual ? await detalleCupo(actual) : ''}</div></div>`;
}

// ---------- Recordatorios ----------
async function vistaRecordatorios() {
  const lista = await api('/api/recordatorios');
  const filas = lista.map((c) => `<tr><td>${fecha(c.fecha_hora)}</td><td><strong>${esc(c.paciente_id)}</strong> ${riesgo(c)}</td>
    <td>${esc(c.especialidad)}</td><td>${chip(c.estado, ESTADO[c.estado])}</td><td>${c.inasistencias}</td></tr>`).join('');
  return `<h2>A quién recordar primero</h2>
    <p class="tenue">Citas que vienen, ordenadas por inasistencias en los últimos 90 días, luego las sin confirmar y luego por hora.</p>
    <div class="desliza"><table><thead><tr><th>Cita</th><th>Paciente</th><th>Especialidad</th><th>Estado</th><th>Inasistencias</th></tr></thead><tbody>${filas}</tbody></table></div>`;
}

// ---------- Panel ----------
async function vistaPanel() {
  const p = await api('/api/panel');
  const ind = (n, t) => `<div class="indicador"><strong>${n}</strong>${t}</div>`;
  const filas = [...p.ofertas].reverse().map((o) => `<tr><td>${fecha(o.ofrecida_en)}</td><td>${esc(o.especialidad)}, ${fecha(o.fecha_hora)}</td>
    <td>${esc(o.paciente_id)}</td><td>${esc(o.secretaria)}</td><td>${chip(o.respuesta ?? 'pendiente', RESPUESTA[o.respuesta] ?? 'Esperando respuesta')}</td><td>${fecha(o.respondida_en)}</td></tr>`).join('');
  return `<h2>Recuperación de cupos</h2>
    <div class="indicadores">
      ${ind(p.liberados, 'cupos liberados')}${ind(p.recuperados, `recuperados (${p.tasaRecuperacion} %)`)}
      ${ind(p.abiertos, 'abiertos, por ofrecer')}${ind(p.agotados + p.vencidos, 'perdidos')}
    </div>
    <h3>Por qué se pierden horas</h3>
    <dl class="perdidas">
      <dt>${p.noAsistio}</dt><dd>citas en que la persona no llegó (no liberan cupo)</dd>
      <dt>${p.canceladasTardias}</dt><dd>cancelaciones con menos de 60 minutos (no liberan cupo)</dd>
      <dt>${p.agotados}</dt><dd>cupos en que nadie de la lista aceptó</dd>
      <dt>${p.vencidos}</dt><dd>cupos cuya hora pasó sin respuesta</dd>
    </dl>
    <h3>Historial de ofertas</h3>
    ${filas ? `<div class="desliza"><table><thead><tr><th>Ofrecido</th><th>Cupo</th><th>Paciente</th><th>Secretaria</th><th>Respuesta</th><th>Respondió</th></tr></thead><tbody>${filas}</tbody></table></div>` : '<p class="tenue">Sin ofertas todavía.</p>'}`;
}

// ---------- Marco ----------
const VISTAS = { agenda: vistaAgenda, cupos: vistaCupos, recordatorios: vistaRecordatorios, panel: vistaPanel };

async function dibujar() {
  document.querySelectorAll('nav button').forEach((b) => b.setAttribute('aria-current', b.dataset.vista === st.vista ? 'page' : 'false'));
  try {
    const [html, cupos] = await Promise.all([VISTAS[st.vista](), api('/api/cupos')]);
    $('#vista').innerHTML = html;
    const abiertos = cupos.filter((c) => c.estado === 'abierto').length;
    $('#n-cupos').innerHTML = abiertos ? `<span class="insignia">${abiertos}</span>` : '';
  } catch (e) {
    aviso(e.message, 'error');
  }
}

async function ponerHora(ahora) {
  const r = await api('/api/reloj', 'PUT', { ahora });
  st.ahora = r.ahora;
  $('#ahora').value = r.ahora.replace(' ', 'T');
  aviso(`Hora actual: ${fecha(r.ahora)}.`, 'info');
}

const sumar30 = (s) => new Date(Date.parse(`${s.replace(' ', 'T')}:00Z`) + 30 * 60000).toISOString().slice(0, 16).replace('T', ' ');

async function alHacerClic(e) {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  try {
    if (d.vista) { st.vista = d.vista; history.replaceState(null, '', `#${d.vista}`); aviso(''); }
    else if (d.dia) st.dia = d.dia;
    else if (d.cita) await cambiarEstado(d.cita, d.estado);
    else if (d.irCupo) { st.vista = 'cupos'; st.cupo = Number(d.irCupo); }
    else if (d.cupo) st.cupo = Number(d.cupo);
    else if (d.ofrecer) { const o = await api(`/api/cupos/${d.ofrecer}/ofertas`, 'POST', { secretaria: secretaria() }); aviso(`Oferta registrada para ${o.paciente_id}. Llámale y registra su respuesta.`); }
    else if (d.oferta) await responder(Number(d.oferta), d.respuesta);
    else if (b.id === 'aplicar-hora') await ponerHora($('#ahora').value.replace('T', ' '));
    else if (b.id === 'mas30') await ponerHora(sumar30(st.ahora));
    else return;
    await dibujar();
  } catch (err) {
    aviso(err.message, 'error');
    await dibujar();
  }
}

async function responder(ofertaId, respuesta) {
  const r = await api(`/api/ofertas/${ofertaId}/respuesta`, 'POST', { respuesta, secretaria: secretaria() });
  if (respuesta === 'acepta') return aviso(`${r.oferta.paciente_id} aceptó. Se creó la cita ${r.cupo.cita_nueva_id}, confirmada.`);
  if (r.siguiente) return aviso(`${r.oferta.paciente_id}: ${RESPUESTA[respuesta].toLowerCase()}. El cupo pasa a ${r.siguiente.paciente_id}.`);
  aviso(`${r.oferta.paciente_id}: ${RESPUESTA[respuesta].toLowerCase()}. No quedan candidatos: el cupo se pierde.`, 'info');
}

async function iniciar() {
  const sel = $('#secretaria');
  sel.innerHTML = SECRETARIAS.map((s) => `<option>${esc(s)}</option>`).join('');
  sel.value = SECRETARIAS.includes(guardado.leer()) ? guardado.leer() : SECRETARIAS[0];
  sel.addEventListener('change', () => guardado.escribir(sel.value));
  document.addEventListener('click', alHacerClic);
  const { ahora } = await api('/api/reloj');
  st.ahora = ahora;
  $('#ahora').value = ahora.replace(' ', 'T');
  await dibujar();
}

iniciar();
