# WhatsApp con IA — Implementation Plan
> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans.
**Goal:** Webhook de Meta, IA con Gemini y herramientas, bandeja de chats y configuración con tarifas.
**Architecture:** `src/whatsapp.js` (datos, webhook, IA, envío, tarifas) + rutas en `src/server.js` + vistas `whatsapp.ejs`, `whatsapp_config.ejs`.
**Spec:** docs/superpowers/specs/2026-12-15-whatsapp-ia-design.md

## Review Focus
- Mensaje repetido por Meta (reintentos): no se responde dos veces (wa_id único).
- Teléfono que no es de ningún cliente: no ve datos de nadie hasta dar código + PIN.
- Gemini responde 429: el cliente recibe aviso y el chat pasa a humano.
- Firma inválida o empresa equivocada: se rechaza.
- Respuesta de persona fuera de 24 h: error claro.

### Task 1: src/whatsapp.js + test/whatsapp.test.js (fetch simulado)
### Task 2: rutas, permiso whatsapp.atender, menú, configuración con tarifas y estimado
### Task 3: bandeja de chats; ayuda; pruebas en pantalla
