# Portal del cliente v1 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans.

**Goal:** Portal del cliente con acceso por teléfono + PIN, reportar pago con comprobante, reportar avería y Mi WiFi.
**Architecture:** Módulo nuevo `src/portal.js` (PIN, pagos reportados, averías) + rutas en `src/server.js` + vistas `portal.ejs`, `portal_entrar.ejs`, `pagos_reportados.ejs`.
**Spec:** docs/superpowers/specs/2026-12-15-portal-cliente-design.md

## Global Constraints
- Español; confirmaciones con diálogo propio; nada de datos reales en el repositorio.
- Multiempresa: el inicio de sesión busca en la principal y en cada empresa (como hoy).
- Fotos guardadas en DATA_DIR/comprobantes/<empresa|0>/, servidas solo al personal con pagos.registrar.

## Review Focus
- Teléfono repetido en dos clientes: entra el que tenga ese PIN.
- Cliente que cambió su contraseña: el lote de PIN no se la pisa.
- Foto enorme del teléfono: se reduce en el navegador antes de subir; tope 6 MB en el servidor.
- Confirmar dos veces el mismo pago reportado: el segundo da error.
- Cliente de otra empresa no ve fotos ni reportes de otra.

### Task 1: src/portal.js + pruebas (test/portal.test.js)
- `nuevoPin(id) -> '123456'`, `pinsFaltantes() -> n`, `buscarAcceso(base, dato, clave) -> cliente|null`,
  `reportarPago(c, v) -> id`, `confirmar(id, uid) -> {pago_id}`, `rechazar(id, motivo, uid)`, `reportarAveria(c, v) -> ticket`.
- [ ] pruebas: PIN de 6 dígitos y entra por teléfono; lote respeta contraseña propia; confirmar registra el pago una vez.

### Task 2: rutas, inicio de sesión por teléfono, ficha (enviar acceso), configuración (lote)
### Task 3: vistas del portal y de Pagos reportados; manual de ayuda; probar en teléfono y PC.
