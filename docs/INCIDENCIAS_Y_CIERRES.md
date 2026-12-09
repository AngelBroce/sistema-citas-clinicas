# 📋 Registro Limpio de Incidencias y Cierres de Bloque (MedPulse)

> **Propósito:** Mantener una bitácora ultra-compacta de bloques completados, decisiones técnicas e incidencias resueltas para evitar que Antigravity re-escanee el historial o reinterprete código en cada sesión (optimización de Context Caching y ahorro de tokens).

---

## ✅ Bloque 1: Infraestructura Base, Calendario Anti-Colisiones y Roles
- **Estado:** Cerrado y Verificado.
- **Nodos:** Nodo 1, Nodo 2, Nodo 3, Nodo 5.
- **Resumen Técnico:**
  - Esquema PostgreSQL con restricción `EXCLUDE USING gist` anti double-booking.
  - Asignación automática de citas (`POST /api/citas/asignar-automatica`) y soporte de Cédula Panameña (`8-XXXX-XXXXX`).
  - Calendario interactivo (`Calendar.astro`) y tabla reactiva (`Appointments.astro`) sincronizados con `medpulse_citas_v2`.

---

## ✅ Bloque 2: Optimización de Tokens, Context Caching, TOON MCP y GEMINI.md
- **Fecha:** 2026-10-28
- **Estado:** Cerrado y Activo.
- **Cambios Aplicados:**
  1. **Context Caching Activado:** Habilitado `contextCaching: true` y `contextCachingEnabled: true` en `~/.gemini/settings.json`, `~/.gemini/config/config.json` y `~/.gemini/antigravity-cli/settings.json`.
  2. **Servidor TOON MCP Integrado:** Añadido servidor `toon` (`npx -y git+https://github.com/kweinmeister/toon-mcp.git`) en `~/.gemini/config/mcp_config.json`, `~/.gemini/settings.json` y `.agents/mcp_config.json`.
  3. **Gema / Prompt Maestro Previo:** Creada plantilla lista para Gemini Gems en `docs/GEMA_MEDPULSE_ARCHITECT.md`.
  4. **Optimización de `GEMINI.md`:** Creado `GEMINI.md` acotado en la raíz del proyecto y depurados `~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md` y `~/.gemini/config/rules/prompt_maestro.md` eliminando texto redundante.

---

## ✅ Bloque 3: Módulo de Conexión por WhatsApp Empresarial (+507 6598-2118), Prompt IA de Respuestas Elegibles, NLU y Código QR
- **Fecha:** 2026-10-28
- **Estado:** Cerrado y Verificado en Vivo (`:4000` y `:4321`).
- **Nodos:** Nodo 3 (`AgendamientoService`), Nodo 4 (`ChatbotService`, `WhatsAppController`, `whatsapp.routes.ts`), Nodo 5 (`src/pages/whatsapp.astro`, `Layout.astro`).
- **Resumen Técnico:**
  1. **System Prompt de IA Clínica y Guardrails:** Sabe cómo responder con menú de opciones elegibles (`1, 2, 3, 4`) o lenguaje libre, y cómo NO responder (bloquea solicitudes de recetar medicamentos y bloquea citas ambulatorias en emergencias rojas).
  2. **Extractor Eficaz NLU:** Identifica automáticamente **Nombre del Paciente**, **Cédula Panameña** (`8-1234-56789`), **Fechas relativas** (`"hoy"` $\rightarrow$ fecha actual, `"mañana"` $\rightarrow$ fecha de mañana) y **Horas específicas** (`"a las 5"` $\rightarrow$ `17:00`, `"a las 7"` $\rightarrow$ `07:00`).
  3. **Validación de Horas Llenas / Fuera de Turno (`verificarSlotEspecifico`):** Si la hora solicitada ya fue reservada o está fuera de horario, avisa que está llena y sugiere opciones numeradas de horarios libres para elegir otra hora.
  4. **Generador de Código QR en Vivo:** Implementado con `@whiskeysockets/baileys` + `qrcode` en `GET /api/whatsapp/qr` y consola visual en `http://localhost:4321/whatsapp`.

---

## ✅ Bloque 4: Sincronización en Tiempo Real de Citas WhatsApp hacia Vistas Web (Admin, Médico, Secretaria y Paciente)
- **Fecha:** 2026-10-28
- **Estado:** Cerrado y Verificado (`GET /api/citas` $\leftrightarrow$ `medpulse_citas_v2`).
- **Nodos:** Nodo 3 (`citas.controller.ts`, `agendamiento.service.ts`), Nodo 4 (`chatbot.service.ts`), Nodo 5 (`Appointments.astro`, `Calendar.astro`, `whatsapp.astro`, `citas.astro`).
- **Incidencia Resuelta:**
  - Las citas creadas por WhatsApp se guardaban en la memoria del backend (`AgendamientoService.citas`), pero las vistas de Médico (`/doctor`, `/doctor/agenda`), Secretaria (`/secretaria`, `/secretaria/citas`) y Admin (`/citas`, `/dashboard`) leían únicamente `localStorage` o filtraban por el médico titular (`Dr. Roberto Mendoza`).
- **Solución Aplicada:**
  1. `Appointments.astro` y `Calendar.astro` ejecutan sincronización automática cada 4 segundos contra `GET /api/citas`, inyectando cualquier cita nueva de WhatsApp (tanto del simulador como de celulares reales por QR) en `medpulse_citas_v2` y `medpulse_custom_patients`.
  2. Se almacena y muestra directamente el **Nombre extraído** (`pacienteNombre`) y la **Cédula Panameña** (`pacienteDocumento`) en la tabla y en el calendario de todos los roles.
  3. Se asigna por defecto al médico activo del portal (`Dr. Roberto Mendoza`, `c0000000-0000-0000-0000-000000000001`) para que las citas de WhatsApp aparezcan de inmediato en la vista del Médico, además de Admin, Secretaria y Paciente.
  4. **Flujo de Aprobación (`PENDIENTE` $\rightarrow$ `CONFIRMADA`):** Las citas solicitadas por pacientes/WhatsApp ingresan siempre en estado **`PENDIENTE`** (etiqueta ámbar). Se habilitó el botón **`✓ Confirmar Cita`** tanto para **Administrador** (`/citas`, `/dashboard`) como para **Secretaria** (`/secretaria`, `/secretaria/citas`) y el endpoint `PATCH /api/citas/:id/estado` para pasarlas a **`CONFIRMADA`** manualmente.
  5. **Limpieza Total de Citas (`0 citas`):** Se vaciaron todas las citas semilla en [agendamiento.service.ts](../backend/src/services/agendamiento.service.ts) y [seeds.json](../frontend/src/data/seeds.json), se reseteó `localStorage` (`medpulse_reset_zero_v2`) y se añadió el botón **`🗑️ Eliminar todas las citas`** (`DELETE /api/citas`) para iniciar las pruebas desde cero.
  6. **Corrección de Login Administrador (`admin@medpulse.clinic`):** En [login.astro](../frontend/src/pages/login.astro) y [auth.controller.ts](../backend/src/controllers/auth.controller.ts), se unificó la respuesta `{ ok: true, success: true, data: { usuario } }`, se agregó el reconocimiento directo de `admin@medpulse.clinic` y se añadieron 4 botones de **Acceso Rápido en 1 Clic** en `/login`.

## ✅ Bloque 5: Rutas Dedicadas de Agendamiento para Admin y Secretaria + Protección GitHub
- **Fecha:** 2026-11-12
- **Estado:** Cerrado y Verificado (`npm run build` en backend y frontend + `git push origin main`).
- **Nodos:** Nodo 0 (`.gitignore`, `README.md`, `docs/INCIDENCIAS_Y_CIERRES.md`), Nodo 5 (`StaffBookingForm.astro`, `reservar.astro`, `secretaria/reservar.astro`, `Layout.astro`, `Calendar.astro`, `Appointments.astro`, `dashboard.astro`, `medicos.astro`, `pacientes.astro`, `secretaria/*`).
- **Incidencia Resuelta:**
  - Al pulsar **"Agendar cita"** desde el portal Administrador o Secretaria, los enlaces dirigían a `/paciente/reservar?mode=admin`, lo cual cambiaba el `Layout` lateral y la navegación al **Portal del Paciente**.
- **Solución Aplicada:**
  1. Se extrajo el componente reutilizable [`StaffBookingForm.astro`](../frontend/src/components/StaffBookingForm.astro) (`role: 'admin' | 'secretaria'`) con detección dinámica de fecha actual (`hoyStr`) para evitar fechas mínimas obsoletas.
  2. Se habilitaron rutas dedicadas [`/reservar`](../frontend/src/pages/reservar.astro) (`role="admin"`) y [`/secretaria/reservar`](../frontend/src/pages/secretaria/reservar.astro) (`role="secretaria"`), manteniendo el sidebar y contexto de cada rol intactos tras agendar o regresar.
  3. Se actualizaron todos los enlaces de agendamiento en `Layout.astro`, `Calendar.astro`, `Appointments.astro`, `dashboard.astro`, `medicos.astro`, `pacientes.astro` y vistas de `secretaria/`, con redirección de respaldo en `paciente/reservar.astro` si se recibe `?mode=admin`.
  4. Se reforzó `.gitignore` bloqueando `.wa_auth_session/` y `.env.*` (excepto `.env.example`) antes de publicar en GitHub (`origin/main`).

## ✅ Bloque 6: Limpieza de Documentación, Pruebas Automatizadas y Middlewares RBAC
- **Fecha:** 2026-11-12
- **Estado:** Cerrado y Verificado (`tsc` + `tsx --test` 15/15 + `astro build`).
- **Nodos:** Nodo 0 (`README.md`, `GRAPH_INDEX.md`, `package.json`), Nodo 1 (`database/schemas/README.md`), Nodo 2 (`auth.middleware.ts`, `auth.controller.ts`, `auth.routes.ts`, `env.ts`), Nodo 3 (`citas.routes.ts`), Nodo 4 (`whatsapp.routes.ts`), Nodo 5 (`api.ts`, `Appointments.astro`).
- **Mejoras Aplicadas:**
  1. **Documentación portable y UTF-8:** Corregido mojibake y enlaces locales en `GRAPH_INDEX.md`, `INCIDENCIAS_Y_CIERRES.md` y `database/schemas/README.md`, y alineado el árbol real en `README.md`.
  2. **Limpieza del índice de Git (`dist/`):** Retirados del tracking de Git los compilados antiguos de `frontend/MedPulse_Astro/medpulse-astro/dist/` sin borrar archivos locales.
  3. **Suite de Pruebas Automatizadas (`backend/tests/`):** Añadidos tests para `AgendamientoService` (anti double-booking, slots, asignación automática), `TriajeService`, `ChatbotService` (NLU/guardrails/WhatsApp) y `AuthMiddleware` (HMAC-SHA256 y RBAC).
  4. **Seguridad Backend (HMAC + RBAC):** Creado `backend/src/middlewares/auth.middleware.ts`, emisión de tokens firmados desde `auth.controller.ts`, ruta `GET /api/auth/me`, protección de rutas administrativas (`DELETE /api/citas`, `/whatsapp/config`, `/whatsapp/qr/iniciar`) y envío de `Authorization: Bearer` desde `api.ts` / `Appointments.astro`.

## ✅ Bloque 7: Parte 5 — Persistencia Dual PostgreSQL + Desanidación de `frontend/` + Spec Kit Global
- **Fecha:** 2026-11-12
- **Estado:** Cerrado y Verificado (`tsc` + `tsx --test` 15/15 + `astro build` + `git push origin main`).
- **Nodos:** Nodo 0 (`start-dev.mjs`, `package.json`, `README.md`, `GEMINI.md`, `GRAPH_INDEX.md`), Nodo 3 (`agendamiento.service.ts`), Nodo 5 (`frontend/`).
- **Solución Aplicada:**
  1. **5A — Monorepo Simplificado (`frontend/`):** Reubicada toda la aplicación Astro desde `frontend/MedPulse_Astro/medpulse-astro/` a `frontend/` y actualizadas todas las referencias en scripts, `GEMINI.md`, `README.md`, `GRAPH_INDEX.md` y `docs/`.
  2. **5B — Persistencia Dual PostgreSQL (`citas`):** Conectado `AgendamientoService` a `pool.query` (`SELECT/INSERT/UPDATE/DELETE` en `citas`, propagación de error `23P01` anti double-booking físico) manteniendo respaldo automático en memoria si PostgreSQL no está disponible en local.
  3. **GitHub Spec Kit Global:** Instaladas 10 skills `speckit*` desde `github/spec-kit` en `~/.gemini/config/skills/` e integradas en las directivas globales de seguimiento para todos los proyectos.

## ✅ Bloque 8: Migración a Supabase (RLS), Despliegue en Vercel, Seguridad, Solo WhatsApp y Auditoría E2E
- **Fecha:** 2026-11-19
- **Estado:** Cerrado y Verificado (`tsx --test` 17/17 + `astro check` 0 errores + `astro build` 28 páginas + Chrome headless E2E `90/90`).
- **Nodos:** Nodo 0 (`docs/INCIDENCIAS_Y_CIERRES.md`), Nodo 1 (`database/schemas/schema.sql`, `database/seeds/01_initial_seeds.sql`), Nodo 2 (`backend/src/controllers/auth.controller.ts`, `backend/src/config/db.ts`), Nodo 3 (`backend/src/services/agendamiento.service.ts`), Nodo 4 (`backend/src/services/chatbot.service.ts`, `backend/src/routes/whatsapp.routes.ts`), Nodo 5 (`frontend/src/data/api.ts`, `frontend/src/styles/global.css`, `frontend/src/layouts/Layout.astro`, `frontend/src/pages/login.astro`, `frontend/src/pages/*whatsapp*`, `frontend/src/pages/*asistente*`, `frontend/src/components/Appointments.astro`, `frontend/public/favicon.*`).
- **Cambios y Correcciones Aplicadas:**
  1. **Base de Datos en Supabase (`medpulse-clinic`, ref `dthusourhdbrfvrldxjs`):** Migrado el esquema completo (`18` tablas en `public`, motor `PostgreSQL 17.12`), rol dedicado `medpulse_app`, políticas **Row Level Security (RLS)** habilitadas en las 18 tablas (`get_advisors(security)` $\rightarrow$ `0` alertas), semillas adaptadas a Panamá (`USD $`, cédulas panameñas) y `2` citas semilla (`CIT-2026-0001`, `CIT-2026-0002`).
  2. **Cuentas Permanentes de Prueba (`MedPulse2026!`):** Preservados `6` usuarios con hash `scrypt` (`juan.perez@gmail.com`, `maria.gomez@gmail.com`, `dr.mendoza@gmail.com`, `dra.silva@gmail.com`, `recepcion@medpulse.clinic`, `admin@medpulse.clinic`).
  3. **Endurecimiento de Seguridad y Aislamiento de Portales:** Eliminadas contraseñas hardcodeadas y bypasses offline en `/login`; exigencia estricta de JWT/HMAC en `AUTH_STRICT=true`, protección RBAC (`ADMINISTRADOR`) en `/api/whatsapp/simular`, `/api/whatsapp/reiniciar` y `/api/db/init`; guarda de sesión y aislamiento 1:1 por rol en `Layout.astro`; desactivación automática de Baileys en entorno serverless (`VERCEL` / `DISABLE_BAILEYS`).
  4. **Modo Solo WhatsApp (`+507 6598-2118`):** Eliminados los cuadros y formularios de chat web en `/whatsapp`, `/secretaria/whatsapp`, `/asistente` y `/paciente/asistente`, dejando únicamente el código QR oficial, enlace directo `wa.me/50765982118` y tabla de monitoreo de citas WhatsApp.
  5. **UI, Etiquetas (`<label>`), Favicon y Moneda:** Corregidos `.form-grid` (`minmax(0, 1fr)`, `align-items: start`), flujo vertical de `<label>` en `global.css`, separación de `.input-hint` fuera de `</label>` en `login.astro`, íconos `favicon.svg` + `favicon.ico` para eliminar errores 404 en consola, y tarifa clínica unificada en `USD $`.
  6. **Despliegue Unificado en Vercel:**
     - **Frontend:** `https://medpulse-frontend-two.vercel.app` (`medpulse-frontend`, Astro estático, conectado a la API mediante `PUBLIC_API_URL`).
     - **Backend:** `https://medpulse-backend-omega.vercel.app` (`medpulse-backend`, Node 22 / Express, conectado al pooler IPv4 de Supabase y CORS restringido al dominio productivo).
- **Verificación Productiva y Limpieza Final:**
  - `backend`: `npm test` (`17/17` exitosos en `4` suites).
  - `frontend`: `astro check` (`0` errores, `0` advertencias) y `astro build` (`28` páginas estáticas).
  - Auditoría E2E en Chrome headless contra producción (`1280x800` escritorio y `390x844` móvil): **`90/90` validaciones aprobadas** (`0` fallos de layout/desbordamiento/etiquetas, `0` `pageerror`, `0` `console.error`, `0` errores HTTP inesperados).
  - Limpieza final de citas QA temporales en Supabase (`usuarios: 6`, `citas: 2`: `CIT-2026-0001`, `CIT-2026-0002`) y comprobación `200 OK` de `/api/health`, `/api/db/status`, `/favicon.ico` y `/favicon.svg`.
  - **Ajuste Panel Administrador (Control Global sin Agendamiento):** Retirados los botones/enlaces de agendar citas (`actionHref`, barra móvil inferior, `Appointments.astro`, `Calendar.astro`, `dashboard.astro`, `pacientes.astro`, `medicos.astro`) del portal Admin y redirigido `/reservar` a `/citas`, conservando intacto el agendamiento para **Paciente** (`/paciente/reservar`) y **Secretaria** (`/secretaria/reservar`).
  - **Enlace de Vercel en GitHub/README + Contención Responsiva Móvil (`360px`/`390px`):** Añadidos enlaces de producción y guía de acceso QA del equipo en `README.md` y homepage de GitHub; corregido el desbordamiento de recuadros y tarjetas en móvil en `global.css`, `login.astro`, `dashboard.astro`, `whatsapp.astro`, `secretaria/whatsapp.astro`, `paciente/reservar.astro`, `paciente/perfil.astro` y `secretaria/index.astro`.

## ✅ Bloque 9: Sincronización Real de Catálogos en Supabase + Corrección UI/UX Integral
- **Fecha:** 2026-12-08
- **Estado:** Cerrado y Verificado (`tsc` + `tsx --test` 18/18 + `astro check` 0 errores + `astro build` 28 páginas + Auditoría E2E Producción).
- **Nodos:** Nodo 2 (`backend/src/routes/index.ts`), Nodo 3 (`backend/src/services/agendamiento.service.ts`, `backend/src/controllers/citas.controller.ts`, `backend/src/controllers/catalogos.controller.ts`, `backend/src/routes/catalogos.routes.ts`, `backend/tests/agendamiento.test.ts`), Nodo 5 (`frontend/src/styles/global.css`, `frontend/src/layouts/Layout.astro`, `frontend/src/pages/login.astro`, `frontend/src/pages/medicos.astro`, `frontend/src/pages/horarios.astro`, `frontend/src/pages/especialidades.astro`, `frontend/src/pages/consultorios.astro`, `frontend/src/pages/paciente/reservar.astro`, `frontend/src/pages/paciente/citas.astro`, `frontend/src/pages/paciente/index.astro`, `frontend/src/pages/doctor/index.astro`, `frontend/src/pages/doctor/horarios.astro`, `frontend/src/pages/secretaria/index.astro`, `frontend/src/pages/secretaria/citas.astro`, `frontend/src/pages/secretaria/medicos.astro`, `frontend/src/components/StaffBookingForm.astro`, `frontend/src/components/Appointments.astro`).
- **Incidencias Resueltas:**
  1. **Doble barra vertical en inicio (`/login`):** Reemplazado `overflow-x: hidden` por `overflow-x: clip` en `global.css` (`html, body`) y `login.astro` (`.login-container`), dejando una única barra de desplazamiento.
  2. **Modal sin diseño en `/medicos` y `/pacientes`:** Promovidos `.ticket-modal-overlay`, `.ticket-modal-card`, `.ticket-modal-header`, `.ticket-close-btn`, `.ticket-modal-body` y `.ticket-modal-footer` a `global.css` con estilo dark glassmorphism centrado y cierre estilizado.
  3. **Botones duplicados y múltiples botones de Cerrar Sesión:** Añadida prop `hideHeaderAction` en `Layout.astro` para evitar repetir el CTA del hero en `/paciente`, `/paciente/citas`, `/secretaria`, `/secretaria/citas` y `/doctor`; eliminados `#btn-logout-aside` y `.btn-logout-mobile` para mantener un único botón `#btn-header-logout`.
  4. **Persistencia real y propagación global en Supabase:** Creado `/api/catalogos` (`GET`, `POST/PATCH/DELETE /horarios`, `POST/PATCH /especialidades`, `POST/PATCH /consultorios`, `POST/PATCH /medicos`) y sincronización directa de `horarios_medicos` y `duracion_cita_min` en `AgendamientoService`, reservas (`/paciente/reservar`, `StaffBookingForm.astro`), agenda de médico (`/doctor/horarios`), directorio de recepción (`/secretaria/medicos`) y `Appointments.astro`.
  5. **Regla estricta de Especialidades:** Solo especialidades activas con $\ge 1$ médico activo se exponen en reservas; backend (`400`) y UI (`/especialidades`) impiden activar una especialidad sin médicos asignados.

## ✅ Bloque 10: Endurecimiento de Validaciones QA, Seguridad Login y Selector de Portales
- **Fecha:** 2026-12-08
- **Estado:** Cerrado y Verificado (`tsc` + `tsx --test` 18/18 + `astro check` 0 errores + `astro build` 28 páginas + E2E QA Producción).
- **Nodos:** Nodo 2 (`backend/src/utils/security.ts`, `backend/src/controllers/auth.controller.ts`), Nodo 3 (`backend/src/controllers/catalogos.controller.ts`, `backend/src/controllers/citas.controller.ts`), Nodo 5 (`frontend/src/data/validators.ts`, `frontend/src/layouts/Layout.astro`, `frontend/src/pages/login.astro`, `frontend/src/pages/medicos.astro`, `frontend/src/pages/horarios.astro`, `frontend/src/pages/especialidades.astro`, `frontend/src/pages/consultorios.astro`, `frontend/src/pages/usuarios.astro`, `frontend/src/pages/pacientes.astro`, `frontend/src/pages/secretaria/pacientes.astro`, `frontend/src/components/StaffBookingForm.astro`, `frontend/src/pages/doctor/horarios.astro`, `frontend/src/pages/paciente/perfil.astro`).
- **Incidencias Resueltas:**
  1. **Seguridad Login (`/login`):** Retirado el panel visible de acceso rápido y contraseñas de prueba.
  2. **Selector de Portales en `Layout.astro`:** Corregida la restauración en `/` para ejecutarse únicamente en recarga real (`F5` / `type === 'reload'`) y no redirigir al hacer clic en *Selector de portales*.
  3. **Validación en Vivo + Backend:** Aplicados sanitizadores y reglas estrictas en Médicos (nombres, CMP, teléfono, tarifa `$1–$9,999.99` sin `e`), Horarios (duración `10–180 min` y selectores `a.m./p.m.` cada 15 min), Especialidades, Consultorios (selectores de Piso y validación de nombre/sede), Usuarios (protección para impedir auto-revocación de rol Administrador y edición persistente en tablas de perfil), Agendar Cita en Recepción, Registro de Pacientes (sin opción `Otro`, contacto y teléfono de emergencia separados), Bloqueos de Agenda Médica y Mi Perfil Médico.

## ✅ Bloque 11: Pulido de Triaje IA y Chatbot WhatsApp con Persistencia Supabase
- **Fecha:** 2026-12-08
- **Estado:** Cerrado y Verificado (`tsc` + `tsx --test` 23/23 + Verificación en vivo `medpulse-backend-omega.vercel.app`).
- **Nodos:** Nodo 4 (`backend/src/services/triaje.service.ts`, `backend/src/services/chatbot.service.ts`, `backend/src/controllers/triaje.controller.ts`, `backend/tests/triaje.test.ts`, `backend/tests/chatbot.test.ts`).
- **Incidencias Resueltas:**
  1. **Normalización de tildes y extracción automática (`TriajeService`):** Reconoce síntomas con tildes (`presión alta`, `palpitación`, `niño`, `erupción`), extrae temperatura (`fiebre de 39`) y duración (`hace N días`) del texto, corrige `especialidadId` de Dermatología a `6` y amplía frases naturales de alarma roja.
  2. **Persistencia en Supabase (`ChatbotService`):** Guarda y rehidrata conversaciones y mensajes en `conversaciones_chatbot` y `mensajes_chatbot`, usa zona horaria `America/Panama` para fechas relativas, resuelve médicos y horarios dinámicos desde `AgendamientoService`, amplía guardrails contra recetas/dosis y limpia formato Markdown a `*negrita*` nativo de WhatsApp.

## ✅ Bloque 12: Control de Sesión Única Activa (Anti-Sesiones Concurrentes)
- **Fecha:** 2026-12-08
- **Estado:** Cerrado y Verificado (`tsc` + `tsx --test` 24/24 + `astro check` 0 errores + E2E 2 navegadores simultáneos `6/6 PASS` en producción).
- **Nodos:** Nodo 1 (`database/schemas/schema.sql`, migración Supabase `add_single_active_session_columns`), Nodo 2 (`backend/src/middlewares/auth.middleware.ts`, `backend/src/controllers/auth.controller.ts`, `backend/src/routes/auth.routes.ts`, `backend/tests/auth.test.ts`), Nodo 5 (`frontend/src/data/api.ts`, `frontend/src/layouts/Layout.astro`, `frontend/src/pages/login.astro`).
- **Incidencia Resuelta:**
  - Dos usuarios podían iniciar y mantener sesiones activas simultáneamente con la misma cuenta (por ejemplo `admin@medpulse.clinic`) en navegadores o dispositivos distintos.
- **Solución Aplicada:**
  1. Añadidas columnas `sesion_activa_id` y `sesion_actualizada_en` en `public.usuarios` (Supabase) para registrar un identificador único de sesión (`sid`) por token HMAC-SHA256 en cada inicio de sesión/registro.
  2. Al detectar un segundo login sobre la misma cuenta, `registrarSesionActiva` sobrescribe `sesion_activa_id` (y devuelve `sesionReemplazada: true`), invalidando al instante cualquier petición de la sesión previa con `401 SESSION_REPLACED`.
  3. Creados endpoints `GET /api/auth/sesion` y `POST /api/auth/logout`, revocación inmediata al desactivar cuentas o cambiar roles en `guardarUsuarioAdmin`, e interceptor global + verificación periódica/al recuperar foco en `Layout.astro` para expulsar automáticamente al primer navegador hacia `/login` mostrando el motivo.


