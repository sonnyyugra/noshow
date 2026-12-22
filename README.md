# No-show: cupos que no se pierden

Herramienta para la secretaria de admisión de un centro ambulatorio (ficticio): ve la agenda del día por
profesional y box, registra llegó / no asistió / canceló, y ofrece cada cupo liberado a la persona correcta
de la lista de espera, con un registro de ofertas que no se puede borrar. La jefa del centro tiene un panel
con cupos liberados, recuperados, por qué se pierden horas y el historial de ofertas.

**Demo:** https://noshow-fl4c.onrender.com/ — el plan gratuito duerme: el primer acceso tarda ~50 s. Cada despliegue o
reinicio vuelve a los datos originales.

## Cómo ejecutar

Requiere **Node 22.13 o superior** (usa `node:sqlite`, incluido en Node). **No hay dependencias que instalar.**

```bash
npm start        # http://localhost:3000
npm test         # 53 pruebas con node:test
```

- La base se crea en `data/noshow.db` y se carga desde los CSV en el primer arranque. Para empezar de cero:
  borrar ese archivo. `DB_PATH` y `PORT` se pueden cambiar por variable de entorno.
- La app parte con la hora de referencia **16-12-2026 12:00**. La hora se puede avanzar desde la cabecera
  (no retroceder) para probar cancelaciones de otros días.

Recorrido sugerido (CA1/CA2 en vivo): Agenda → 16-12 → CIT-0049 (PAC-052, marcado con riesgo) → **Cancelar**
→ "Ofrecer el cupo" → **Ofrecer a PAC-022** → **Rechazó** → la oferta pasa sola a PAC-014 → **Aceptó** → la
cita nueva aparece en la agenda y el panel muestra 1 recuperado.

## Arquitectura

Un solo proceso Node, sin frameworks:

| Archivo | Responsabilidad |
|---|---|
| `src/reglas.js` | Reglas puras R1–R4 y R7 (sin BD): transiciones, liberación, orden y filtros de la lista de espera, riesgo. |
| `src/db.js` | SQLite: esquema, carga de CSV, restricciones R5/R6 en la BD y operaciones (cancelar, ofrecer, responder, lecturas). |
| `src/server.js` | API JSON con `node:http` + archivos estáticos. |
| `public/` | Interfaz en HTML/JS plano (Agenda, Cupos liberados, Recordatorios, Panel de la jefa). |
| `test/` | Pruebas de reglas, BD, flujo completo y API. |

Las reglas críticas están **dos veces**: en el código y como restricción de la base, para que ningún camino
las pueda saltar:

- **R5:** triggers que abortan cualquier `DELETE` de una oferta y cualquier `UPDATE` que no sea registrar la
  respuesta una única vez. Un índice único impide dos ofertas pendientes para el mismo cupo.
- **R6:** índice único parcial `(box, fecha_hora)` sobre citas no canceladas.

### API

| Método | Ruta | Qué hace |
|---|---|---|
| GET/PUT | `/api/reloj` | Ver / avanzar la hora simulada `{ahora: "AAAA-MM-DD HH:MM"}` |
| GET | `/api/agenda?fecha=AAAA-MM-DD` | Citas del día con especialidad oficial, marca de riesgo y transiciones válidas |
| POST | `/api/citas/:id/estado` | `{estado}`; si es `cancelada`, responde si liberó cupo y por qué |
| GET | `/api/cupos` | Cupos liberados con estado y ofertas |
| GET | `/api/cupos/:id/candidatos` | Orden de la lista de espera con "por qué", y excluidos con motivo |
| POST | `/api/cupos/:id/ofertas` | `{secretaria}`: oferta al primer candidato |
| POST | `/api/ofertas/:id/respuesta` | `{respuesta: acepta\|rechaza\|no_contesta, secretaria}` |
| GET | `/api/recordatorios` | Citas que vienen, priorizadas por riesgo de inasistencia |
| GET | `/api/panel` | Indicadores de la jefa + historial de ofertas |

Errores de regla → `409 {error}`; entrada inválida → `400`; recurso inexistente → `404`.

## Modelo de priorización (R3 + R4)

1. Universo: personas **en espera** de la **misma especialidad** (por código N231).
2. Se excluyen, mostrando el motivo: otro centro (p. ej. PAC-070 en CEN-02), otra cita que se **solapa** con
   el cupo (por intervalo con la duración; p. ej. PAC-060 con CIT-0086), o ya recibió oferta de este cupo.
3. Orden: prioridad **Alta > Media > Baja**; a igual prioridad, **fecha de ingreso más antigua**; desempate
   estable por `paciente_id`.
4. Cada candidato explica su posición frente al siguiente ("Prioridad Alta; ingresó antes que PAC-014
   (2026-11-28 frente a 2026-12-01)").

El riesgo de inasistencia se muestra en la lista pero **no cambia el orden**: R3 no lo incluye y alterar el
orden clínico por comportamiento pasado sería una decisión de política, no técnica.

## Decisiones

- **Reloj simulado:** las reglas dependen de "ahora" (R2, R7). La app guarda una hora, parte en la de
  referencia y solo avanza, para que no haya registros con fechas incoherentes. Las pruebas fijan la hora.
- **R1 estricta:** `agendada → llego` se rechaza porque la regla exige pasar por `confirmada`. En la vida real
  alguien puede llegar sin confirmar; se dejó así por apego a la regla y se señala aquí.
- **R2:** exactamente 60 minutos libera ("60 o más"). Cancelar con la hora ya pasada se permite (R1 lo admite)
  pero no libera. `no_asistio` nunca libera.
- **Canceladas de los datos:** las 5 citas canceladas del CSV no traen hora de cancelación. Son del 17–18-12 y
  la referencia es 16-12 12:00, así que se cancelaron con más de 60 min: se cargan como cupos liberados.
- **Ofertas (R5):** la secretaria inicia la primera oferta; al registrar *rechaza* o *no contesta*, se crea sola
  la oferta al siguiente (CA2: quedan 2 registradas). Sin más candidatos el cupo queda "sin candidatos".
- **Al aceptar:** se vuelve a validar R4; se crea una cita `confirmada` (primera consulta) en el mismo
  profesional, box y hora; la persona sale de la lista de espera y el cupo queda recuperado. Si entretanto la
  persona ya fue agendada por otro cupo, se rechaza y la secretaria registra otra respuesta.
- **Ofertas pendientes en varios cupos:** no excluyen a un candidato (lo exige el ejemplo de CIT-0068 con los
  archivos, donde PAC-022 va primera aunque haya otros cupos de Cardiología abiertos).
- **Cupo vencido:** un cupo abierto cuya hora llegó se muestra vencido y no admite ofertas ni respuestas.
- **R7:** cuenta `no_asistio` del historial **y** de la agenda (la mañana del 16 ya ocurrió) en la ventana
  `[fecha de referencia − 90 días, fecha de referencia]`, ambos extremos incluidos.
- **Recordatorios:** primero quienes tienen más inasistencias, luego las citas sin confirmar, luego por hora.
- **N231:** la especialidad se cruza siempre por **código** y se muestra el nombre oficial cargado de la lista
  del Minsal (los nombres del paquete difieren: "Salud mental" es el código 48, *Psiquiatría Adulto*).
- **Sin botón de reinicio:** borraría ofertas, lo que contradice R5. Para empezar de cero se borra la BD.
- **Sin dependencias:** `node:http`, `node:sqlite` y `node:test` bastan; menos superficie y nada que instalar.
  Costo: `node:sqlite` aún es experimental en Node 22 (se silencia el aviso en `npm start`).

## Casos límite y cómo se validaron

Los casos de `ejemplos_aceptacion.json` se leen **directo del archivo** en las pruebas (no se copiaron valores).

| Regla / caso | Prueba |
|---|---|
| CA1 orden PAC-022, PAC-014, PAC-031 | `reglas.test.js` › CA1 |
| CA2 rechazo → PAC-014, 2 ofertas | `flujo.test.js` › CA2 (BD real) y `api.test.js` › flujo por API |
| CA3 cancelar 30 min antes no libera | `reglas.test.js` › CA3 y `flujo.test.js` › CA3 de punta a punta |
| CA4 atendida → no_asistio rechazado | `reglas.test.js` › CA4, `flujo.test.js` (estado no cambia), `api.test.js` (409) |
| CA5 PAC-052 con riesgo al 16-12 | `db.test.js` › CA5 y `api.test.js` › agenda |
| Ejemplos con los archivos (CIT-0068, CIT-0088) | `flujo.test.js` |
| R1 matriz completa 6×6 | `reglas.test.js` |
| R2 borde exacto 60 min, hora pasada, no_asistio | `reglas.test.js`, `flujo.test.js` |
| R4 otro centro, solape, cita contigua no choca | `reglas.test.js` |
| R5 no se borra, no se responde dos veces | `db.test.js` (triggers), `flujo.test.js` |
| R6 box ocupado / box de cita cancelada libre | `db.test.js` |
| R7 borde de 90 días, PAC-239 por la agenda | `reglas.test.js`, `db.test.js` |
| Aceptar con paciente ya agendado, cupo vencido, cupo sin candidatos | `flujo.test.js` |
| Entrada inválida (JSON malo, estado desconocido, fecha mala, reloj hacia atrás, 404) | `api.test.js` |

## Hallazgos en los datos

- Nombres de especialidad del paquete ≠ nombres oficiales N231 → se usa el código.
- `historial_asistencia.csv` trae una fila duplicada (PAC-206, 2026-11-02, asistio). Es inocua para R7 y se
  cargó tal cual.
- 5 citas canceladas sin hora de cancelación (ver Decisiones).
- PAC-239 solo queda en riesgo si se cuenta su inasistencia de la mañana del 16-12 en la agenda.
- PAC-002 está en la lista de espera de Cardiología **y** tiene riesgo: se marca, pero conserva su lugar.

## Qué quedó fuera

- Login real (se elige la secretaria en una lista), envío de llamadas o mensajes, ficha clínica (fuera de alcance).
- Alta y edición de pacientes, lista de espera, profesionales o boxes.
- Concurrencia multiusuario: un solo proceso; las operaciones de oferta corren en transacción.
- Restricciones horarias extra (p. ej. impedir marcar "no asistió" antes de la hora): las reglas no las piden.
- R6 con duraciones distintas: el índice cubre bloques alineados (todos los datos son de 30 min); con
  duraciones variables habría que validar solape por intervalo en código.
- Persistencia en la demo: el disco de Render es efímero.

## Uso de IA y cómo se validó

Usé **Claude Code (Claude Opus 5.5)** como par de trabajo durante todo el desarrollo:

1. **Análisis del requerimiento y de los datos.** La IA leyó el enunciado y los archivos, y con un script
   cruzó los datos: encontró que la agenda no trae `centro_id` (el LEEME aclara que todo es CEN-01), la
   diferencia de nombres con N231, la fila duplicada, las canceladas sin hora y el caso de PAC-239.
2. **Diseño y plan.** Se escribió un diseño (`docs/superpowers/specs/`) con cada decisión ambigua explícita,
   y un plan por tareas (`docs/superpowers/plans/`). Yo revisé y aprobé el diseño, y elegí el stack entre tres
   alternativas (Node sin dependencias, Next.js + Postgres, FastAPI).
3. **Implementación con pruebas primero.** Cada tarea partió con pruebas que fallaban; los casos de aceptación
   se leen del JSON del desafío para no transcribir resultados a mano.
4. **Revisión visual.** La interfaz se revisó con capturas de Chrome sin cabeza en escritorio y en ancho de
   celular.

Qué se corrigió en el camino gracias a esa validación:

- Una prueba de "abrir dos veces la BD" usaba `:memory:` y no probaba nada (cada apertura es una BD nueva);
  se cambió a un archivo temporal.
- La explicación "por qué" del orden repetía las columnas; se cambió a una comparación con el siguiente.
- En pantallas angostas la grilla de cupos desbordaba la página; se corrigió el CSS.

La IA no decidió sola las reglas de negocio ambiguas: cada una quedó escrita en el diseño, la revisé y está
listada en **Decisiones** para que el evaluador pueda discrepar.
