# WhatsApp con IA (por empresa)

## Para qué
Que los clientes escriban al WhatsApp de la empresa y una IA conteste lo común con los datos reales de AuraNet:
cuánto debo, ya pagué (foto del comprobante), no tengo internet, mándame mi acceso. Lo que no sepa lo pasa a
una persona. Lista para que cualquier empresa la active sola, viendo las tarifas; AuraNet no cobra nada.

## Decisiones de Eucar
- IA: **Gemini, plan gratis** (Google AI Studio). Se avisa que en el plan gratis Google puede usar las conversaciones.
- Personas: **bandeja de chats dentro de AuraNet** (tomar el chat, contestar, devolverlo a la IA).
- Apagado por defecto. Cada empresa pone sus datos de Meta y su clave de Gemini.

## Cómo (decisiones mías)
- Plataforma oficial de Meta (WhatsApp Cloud API). Webhook por empresa: `/whatsapp/webhook/<0|idEmpresa>`,
  con token de verificación propio y firma `X-Hub-Signature-256` con el App Secret.
- La IA solo ve los datos del cliente cuyo teléfono coincide; si no coincide, pide código + PIN del portal.
  Herramientas: identificar_cliente, reportar_pago (usa la última foto), reportar_averia, enviar_acceso_portal,
  pasar_a_humano. Nunca da claves WiFi ni PPPoE.
- Si Gemini falla (límite gratis), contesta que una persona le escribirá y pasa el chat a humano.
- Ventana de 24 h: solo se responde dentro de ella (sin plantillas en esta versión).
- Tarifas a la vista: Meta, "Resto de Latinoamérica" (RD): servicio US$0.0113 desde el mensaje 1,001 del mes
  (1,000 gratis por número); marketing US$0.074. Contador del mes y costo estimado en la configuración.

## No objetivos
Plantillas y mensajes masivos, campañas, cobro de AuraNet por el servicio.
