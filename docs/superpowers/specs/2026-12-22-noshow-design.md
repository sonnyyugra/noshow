# No-show: cupos que no se pierden — diseño

Fecha: 2026-12-22. Entrega: hoy 23:59 (prueba técnica).

## Intención

Herramienta para la secretaria de admisión de un centro ambulatorio ficticio: ver la agenda del día por
profesional y box, registrar llegó / no asistió / canceló, y ofrecer cada cupo liberado a la persona
correcta de la lista de espera, dejando registro inmutable de cada oferta. La jefa ve cuántos cupos se
liberan, cuántos se recuperan, por qué se pierden y el historial de ofertas.

Es una prueba técnica: el evaluador revisa repo, README (decisiones y uso de IA), pruebas y, opcionalmente,
una demo desplegada. Lo que más pesa: reglas R1–R7 correctas y probadas con los casos de
`ejemplos_aceptacion.json`, y que se ejecute sin fricción.

## Objetivos

- Reglas R1–R7 implementadas tal como están escritas, con pruebas automáticas de CA1–CA5 y de los dos
  ejemplos adicionales del JSON.
- Interfaz web + API en un solo proceso, `npm start` y `npm test` sin instalar dependencias.
- Extras ("suma si"): panel de la jefa, recordatorios priorizados por riesgo, códigos N231 como clave de
  especialidad, URL desplegada.
- README listo para pegar en el formulario: cómo ejecutar, decisiones, qué quedó fuera, uso y validación de IA.

## No objetivos

- Login real (selector de secretaria), envío real de llamadas o mensajes, integración con ficha clínica.
- Alta/edición de pacientes o de la lista de espera, gestión de profesionales o boxes.
- Concurrencia multiusuario (un solo proceso Node).

## Anti-objetivos

- "Mejorar" las reglas: reordenar la lista de espera por riesgo, saltarse estados, etc. Se cumple la letra
  de R1–R7; las dudas se documentan en el README.
- Que el registro de ofertas se pueda borrar o reescribir por cualquier vía.
- Que el evaluador no pueda ejecutarlo (dependencias nativas, servicios externos).
- No entregar a tiempo. Orden de recorte: despliegue → recordatorios → panel. Nunca pruebas ni README.

## Enfoques considerados

| | Enfoque | A favor | En contra |
|---|---|---|---|
| **A (elegido)** | Node 22 sin dependencias: `node:http` + `node:sqlite` + `node:test`, HTML/JS plano | Cero instalación; reglas como restricciones de BD visibles; poco código | `node:sqlite` emite aviso experimental; Render gratis duerme (~50 s al despertar) |
| B | Next.js en Vercel + Postgres (Neon) | Calza con el ejemplo del formulario | Mucho andamiaje y BD externa que configurar; riesgo con ~5 h |
| C | Python FastAPI + SQLite | Equivalente a A | El autor trabaja a diario en Node; no aporta |

Elegido A por el usuario: mínimo de piezas y riesgo para el plazo.

## Datos de entrada (revisados)

- `agenda.csv`: 153 citas, 51 por día (16–18-12), todas de 30 min, todas de CEN-01 (lo dice LEEME). 8
  profesionales, cada uno con box y especialidad fijos (PROF-01/B1/Cardiología … PROF-08/B8/Salud mental).
  Sin choques de box ni de paciente. 5 canceladas (CIT-0052, 0092, 0097, 0146, 0148) sin hora de cancelación.
- `lista_espera.csv`: 40 personas, 38 de CEN-01, 2 de CEN-02 (PAC-070, PAC-018). Sin duplicados.
- `historial_asistencia.csv`: 396 filas, 2026-06-16 a 2026-12-15. Fila duplicada PAC-206 2026-11-02 asistio
  (inocua; se carga tal cual y se menciona en el README).
- Nombres de especialidad del paquete ≠ nombre oficial N231 ("Salud mental" = 48 Psiquiatría Adulto,
  "Traumatología" = 53 Traumatología y Ortopedia, etc.). **Se cruza siempre por código**; se muestra el
  nombre oficial cargado desde `codigos_n231/especialidad-subespecialidad_medica_v1.0.0.csv` (UTF-8 con BOM, `;`).
- Fecha de referencia: 2026-12-16 12:00.

## Decisiones de comportamiento

### Reloj simulado
- La app tiene una hora "ahora" persistida, inicial `2026-12-16 12:00`. La interfaz la muestra y permite
  avanzarla (no retroceder: se rechaza, para no generar registros con fechas incoherentes).
- Toda acción usa esa hora: `cancelada_en`, `ofrecida_en`, `respondida_en`, fecha de referencia de R7.
- Las fechas se manejan como texto local `AAAA-MM-DD HH:MM`, sin zonas horarias.
- Las funciones de reglas reciben la hora como parámetro (las pruebas la fijan).

### R1 — Transiciones (estricta)
```
agendada   → confirmada | cancelada | no_asistio
confirmada → llego | cancelada | no_asistio
llego      → atendida
atendida, cancelada, no_asistio → (ninguna)
```
Cualquier otro cambio se rechaza (HTTP 409 con el motivo). `agendada → llego` se rechaza porque R1 lo exige
así; se documenta como decisión. Sin restricciones horarias adicionales (p. ej. marcar no_asistio antes de
la hora no está prohibido por las reglas; se documenta).

### R2 — Liberación de cupo
- Al cancelar: si `inicio − ahora ≥ 60 min` se crea un cupo `abierto`; si no, no se crea y la respuesta dice
  por qué ("faltan 30 min, se requieren 60"). Exactamente 60 libera.
- `no_asistio` nunca libera.
- Las 5 canceladas de los datos se cargan como cupos liberados (sus citas son del 17–18 y la referencia es
  16-12 12:00, así que se cancelaron con ≥ 60 min), sin ofertas. `cancelada_en` = desconocido (NULL).

### R3 + R4 — Candidatos para un cupo
- Universo: lista de espera con `estado = esperando`, misma `especialidad_codigo` y mismo `centro_id` que el cupo.
- Excluidos, con motivo visible: tiene otra cita activa (no cancelada) que se solapa con el cupo
  (solape por intervalo usando duración); ya recibió una oferta de este cupo; otro centro (se muestra para
  explicar, p. ej. PAC-070).
- Orden: prioridad Alta > Media > Baja, luego `fecha_ingreso` ascendente. El riesgo de inasistencia se
  muestra como dato pero **no** altera el orden.
- Cada candidato trae su "por qué": posición, prioridad, días esperando.
- Tener ofertas pendientes en otro cupo no excluye (así lo implica el ejemplo de CIT-0068 con los archivos).

### R5 — Ofertas
- La secretaria inicia las ofertas de un cupo ("Ofrecer al primero") → se crea la oferta `pendiente` al
  primer candidato, con `ofrecida_en` y la secretaria elegida.
- Registrar respuesta (`acepta` | `rechaza` | `no_contesta`):
  - `rechaza` / `no_contesta` → se crea automáticamente la oferta pendiente al siguiente candidato (CA2:
    quedan 2 ofertas). Sin más candidatos → cupo `agotado`.
  - `acepta` → se valida de nuevo R4 (sigue esperando, sin choque horario); se crea una cita nueva
    `confirmada` en el mismo profesional/box/hora (`tipo_consulta_codigo = 1` Primera consulta,
    `origen_cupo_id`), la entrada de lista de espera pasa a `agendado` y el cupo a `recuperado`. Si la
    validación falla → 409 y la secretaria registra rechazo/no contesta.
- Inmutabilidad en la BD: trigger que aborta cualquier DELETE en `ofertas`, y cualquier UPDATE salvo pasar
  `respuesta`/`respondida_en` de NULL a un valor (una sola vez). No hay endpoint de borrado ni de reset.
- Un cupo `abierto` cuya hora de inicio ya pasó se muestra como **vencido** (calculado al leer) y no admite
  ofertas ni respuestas.

### R6 — Box
- Índice único `(box, fecha_hora)` sobre citas no canceladas.
  `ponytail:` cubre el caso de los datos (bloques alineados de 30 min); si hubiera duraciones distintas
  haría falta validar solape por intervalo en código.

### R7 — Riesgo de inasistencia
- `no_asistio` del historial + citas de la agenda en `no_asistio`, con fecha en
  `[fecha_ref − 90 días, fecha_ref]` (inclusive). `fecha_ref` = fecha del reloj simulado.
- ≥ 2 → marca «riesgo de inasistencia» en agenda, candidatos y recordatorios.
- Con los datos: 10 pacientes solo con historial; con la agenda del 16 entra PAC-239. PAC-052 (CA5) marcado.

### Recordatorios priorizados (extra)
Citas futuras `agendada`/`confirmada`: primero con riesgo (más inasistencias primero), luego `agendada`
antes que `confirmada`, luego por hora.

### Panel de la jefa (extra)
- Cupos liberados, recuperados, tasa de recuperación; perdidos por motivo: agotado, vencido; abiertos.
- Pérdidas sin cupo ofrecible: cancelaciones tardías (< 60 min) y no_asistio, contadas desde las citas.
- Historial de ofertas: cupo (cita, especialidad, hora), paciente, ofrecida_en, secretaria, respuesta, respondida_en.

## Modelo (SQLite)

- `centros(centro_id PK, nombre, codigo_deis, region_codigo, comuna_codigo)`
- `especialidades(codigo PK, nombre)` — lista N231 completa.
- `citas(cita_id PK, fecha_hora, duracion_min, profesional_id, box, especialidad_codigo, tipo_consulta_codigo,
  paciente_id, tipo_identificador, estado CHECK(...), centro_id DEFAULT 'CEN-01', cancelada_en, origen_cupo_id)`
  + índice único parcial R6.
- `historial(paciente_id, fecha, estado_final)`
- `lista_espera(paciente_id, especialidad_codigo, prioridad, fecha_ingreso, centro_id, estado DEFAULT 'esperando',
  PK(paciente_id, especialidad_codigo))`
- `cupos(id PK, cita_id UNIQUE, liberado_en, estado CHECK(abierto|recuperado|agotado), cita_nueva_id)`
- `ofertas(id PK, cupo_id, paciente_id, ofrecida_en, secretaria, respuesta NULL|acepta|rechaza|no_contesta, respondida_en)`
  + triggers de inmutabilidad.
- `reloj(id = 1, ahora)`

Base en archivo (`DB_PATH`, por defecto `data/noshow.db`); se crea y se carga desde los CSV solo si está
vacía. En Render el disco es efímero: cada despliegue/reinicio arranca con los datos originales (se dice en el README).
Las pruebas usan `:memory:`.

## API (JSON)

| Método | Ruta | Qué hace |
|---|---|---|
| GET/PUT | `/api/reloj` | Ver / avanzar la hora simulada |
| GET | `/api/agenda?fecha=AAAA-MM-DD` | Citas del día con nombre oficial de especialidad, marca de riesgo y `siguientes` (transiciones válidas) |
| POST | `/api/citas/:id/estado` | `{estado}` → aplica R1; si cancela, informa si liberó cupo (R2). La secretaria solo se registra en ofertas |
| GET | `/api/cupos` | Cupos con estado (incluye vencido) y sus ofertas |
| GET | `/api/cupos/:id/candidatos` | Ranking R3/R4 con "por qué" + excluidos con motivo |
| POST | `/api/cupos/:id/ofertas` | `{secretaria}` → oferta pendiente al primer candidato |
| POST | `/api/ofertas/:id/respuesta` | `{respuesta, secretaria}` → registra y avanza (R5) |
| GET | `/api/recordatorios` | Lista priorizada |
| GET | `/api/panel` | Indicadores + historial de ofertas |

Errores de regla: 409 `{error}`; entrada inválida: 400.

## Interfaz

Una página, cabecera con selector de secretaria (2 nombres ficticios), hora simulada (avanzar) y pestañas:

```
[Secretaria: Carla Muñoz ▾]  Ahora: 16-12-2026 12:00 [Avanzar]   Agenda | Cupos | Recordatorios | Panel
Agenda  ◀ 16-12 ▶
        PROF-01·B1 Cardiología | PROF-02·B2 Cardiología | ... | PROF-08·B8 Psiquiatría Adulto
 09:00  CIT-0001 PAC-191 atendida | ...
 14:00  CIT-0049 PAC-052 ⚠ riesgo  agendada [Confirmar][Cancelar][No asistió]
```
- Agenda: grilla hora × profesional/box, botones solo con las transiciones válidas; al cancelar muestra si se
  liberó el cupo o por qué no.
- Cupos: lista → detalle con candidatos ordenados (por qué), excluidos (motivo), ofertas y botones
  Acepta / Rechaza / No contesta sobre la pendiente.
- Recordatorios y Panel: tablas simples.

## Pruebas (`node:test`)

- R1: matriz completa de transiciones (válidas pasan, el resto se rechaza); CA4.
- R2: CA3 (30 min → no libera), borde 60 min libera, no_asistio no libera.
- R3/R4: CA1 desde el JSON; ejemplos adicionales (CIT-0068 → PAC-022, PAC-014 sin PAC-070; CIT-0088 → PAC-061,
  PAC-060 excluido por CIT-0086).
- R5: CA2 de punta a punta en BD en memoria (2 ofertas); DELETE y UPDATE de oferta respondida fallan.
- R6: insertar cita en box/hora ocupados falla.
- R7: CA5 (PAC-052) y PAC-239 por la agenda.

## Estructura

```
package.json         scripts start/test, engines node >= 22.13
data/                copia de los archivos del desafío (+ codigos_n231/)
src/reglas.js        funciones puras: transiciones, liberación, candidatos, riesgo
src/db.js            esquema, carga de CSV, operaciones
src/server.js        router node:http + estáticos
public/index.html    interfaz (JS y CSS en la misma página o app.js)
test/*.test.js
README.md
```

## Despliegue

Render (web service gratuito) desde el repo de GitHub: start `npm start`, Node fijado con `engines`/`.node-version`,
puerto desde `PORT`. El usuario crea el repo y la cuenta; el push y la configuración se preparan aquí.

## Queda al constructor

Nombres de las secretarias, estilos, formato exacto de mensajes, numeración de citas nuevas (siguiente `CIT-####`),
organización interna de `db.js`.
