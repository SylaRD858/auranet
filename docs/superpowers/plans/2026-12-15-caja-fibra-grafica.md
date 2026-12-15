# Caja de fibra gráfica — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Abrir una NAP/mufa/OLT y conectar hilos tocando cuadros de cables, splitters y el splitter de la NAP, con potencia que se corta y sigue según las fusiones.

**Architecture:** El servidor (src/fibra.js) añade lados de cable por caja, splitters de caja y un cálculo de potencia por tramos; expone `cajas` (cables cercanos con lados) en `datos()`. El cliente (public/caja.js nuevo) dibuja la caja a pantalla completa en HTML+SVG y llama a rutas nuevas.

**Tech Stack:** Node 22 + node:sqlite, Express 5, JS de navegador sin frameworks, pruebas con `node --test` (lógica) y Playwright Python (pantalla).

**Spec:** docs/superpowers/specs/2026-12-15-caja-fibra-grafica-design.md

## Global Constraints
- Español en toda la interfaz; confirmaciones con `siNo()` propio, nunca `confirm()`.
- Fusiones viejas (lado_a y lado_b NULL) dan la misma potencia que antes.
- Umbral de detección 30 m; extremo de cable si la caja está a < 15 m de una punta.
- Pérdida por fusión 0.1 dB; splitter de caja `10/90`: salida 1 = rama chica, salida 2 = rama grande.
- Funciona en teléfono: toque-toque, sin arrastrar.

## Review Focus
- Cable de 48/96 hilos: tubos plegables; los tubos con fusiones o potencia se abren solos.
- Lazo de fusiones (A→B→A): la potencia no se cuelga (mejor dBm por punta, tope de vueltas).
- Borrar un splitter de caja o la caja: se borran sus fusiones.
- Tocar dos puntas del mismo lado del mismo hilo, o una punta ya ocupada: error claro.
- Cable que termina en la caja: un solo cuadro, no dos.

---

### Task 1: Modelo y potencia por tramos (src/fibra.js)

**Files:** Modify `src/fibra.js`; Test `test/fibra-caja.test.js`

**Interfaces — Produces:**
- `fibra_splitters (id, elemento_id, tipo, nombre)`; columnas `fibra_fusiones.lado_a`, `lado_b` (TEXT: 'ini'|'fin'|NULL).
- `ladosEn(cable, elemento) -> { pos, d, lados: ('ini'|'fin')[] }`
- `conectar({ elemento_id, a, b }) -> id` donde punta = `{t:'c',cable,hilo,lado}` | `{t:'s',id,puerto}` | `{t:'pon',n}` | `{t:'nap'}`
- `parear({ elemento_id, a:{cable,lado,desde}, b:{cable,lado,desde}, cantidad }) -> n`
- `guardarSplitterCaja(v) -> id`, `borrarSplitterCaja(id)`
- `datos()` añade `splitters`, `cajas: { [elementoId]: [{cable, pos, d, lados, hacia:{ini,fin}}] }`, `potencia.puntas: { [elementoId]: { 'c:<cable>:<hilo>:<lado>' | 's:<id>:<puerto>' | 'nap' : dBm } }`

- [ ] Tests: sangría — troncal 12h pasa por NAP (a mitad); OLT +5 dBm → h3; en NAP: h3 ini → splitter 10/90 entrada; salida 2 → h3 fin; salida 1 → nap. Esperado: `naps[nap].entrada ≈ 5-0.1-aten-0.1-10.6-0.1`; `hilos` de h3 después de la NAP restan 0.56 + 0.2; h1 sin fusiones sigue derecho.
- [ ] Test: fusión vieja sin lado da el mismo resultado que el algoritmo anterior (copiar caso existente).
- [ ] Test: `parear` 4 hilos desde 5 → 1 crea 4 fusiones; repetir da error "ya está".
- [ ] Test: lazo no cuelga.
- [ ] Implementar; `node --test test/` pasa; commit.

### Task 2: Rutas (src/server.js)
**Files:** Modify `src/server.js`
- `POST /fibra/conectar`, `/fibra/parear`, `/fibra/splitters`, `/fibra/splitters/:id/borrar` con `permiso('fibra.gestionar')` y `fibraJson`.
- [ ] curl en servidor de prueba devuelve `{ok:true}`; commit con Task 3.

### Task 3: Pantalla de la caja (public/caja.js) y enlace desde el mapa
**Files:** Create `public/caja.js`; Modify `public/fibra.js` (botón "Abrir caja", `window.fibraCaja` con D y recargar), `views/mapa.ejs` (script).
- Cuadros de cable a izquierda (los que entran) y derecha (los que salen), splitters al centro, splitter de la NAP abajo con puertos y clientes; OLT arriba con PON.
- Líneas SVG entre puntas; color del hilo de origen; clase `.vivo` parpadea si la punta tiene potencia.
- Tocar punta → marcada; tocar otra → `conectar`; tocar línea → `siNo` borrar.
- Botones: "＋ Splitter", "Parear" por cuadro.
- [ ] Playwright: abrir NAP de prueba, crear sangría con toques, ver parpadeo y dBm en NAP; captura en teléfono (390 px) y PC.
- [ ] Commit, push, hash al usuario.
