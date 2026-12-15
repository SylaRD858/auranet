---
titulo: WhatsApp con IA
resumen: Conectar el WhatsApp de la empresa para que una IA conteste a los clientes y tu equipo atienda desde la bandeja.
grupo: Configuración
para: personal
rutas: /whatsapp, /whatsapp/configuracion
orden: 25
---
Tus clientes escriben a tu WhatsApp y una **IA (Google Gemini)** les contesta con sus datos reales: cuánto deben, sus facturas, si su servicio está activo o cortado. Además puede:
- **Recibir un pago**: el cliente manda la foto del comprobante y el monto, y queda en **Pagos reportados** para que lo confirmes.
- **Reportar una avería**: crea el ticket.
- **Mandar el acceso al portal** (solo al teléfono registrado del cliente).
- **Pasar el chat a una persona** cuando no sabe o el cliente lo pide. Te llega un aviso.

Si el número que escribe no es de ningún cliente, la IA no le da datos de nadie hasta que diga su **código y el PIN** de su portal. Nunca da claves de WiFi ni PPPoE.

## La bandeja (menú WhatsApp)
Ves todos los chats. **Tomar el chat** calla a la IA y contestas tú; **Devolver a la IA** la vuelve a encender en ese chat. WhatsApp solo deja escribirle a un cliente durante las **24 horas** después de su último mensaje.

## Conectarlo (Ajustes → WhatsApp con IA)
Sigue los pasos de la pantalla: crear la app en Meta, copiar el **Phone number ID**, el **token permanente** y la **App Secret**, pegar en Meta la **URL del webhook** y el **token de verificación** que te da AuraNet, y poner tu **clave de Gemini** (gratis en aistudio.google.com). Con **Guardar y probar la IA** ves si Gemini contesta.

## Lo que cuesta
AuraNet no cobra nada. Meta cobra los mensajes que envías: en República Dominicana, los primeros **1,000 del mes son gratis** y después **US$ 0.0113** cada uno. Gemini en su plan gratis no cuesta (Google puede usar esas conversaciones para mejorar sus modelos). En la pantalla ves el estimado según tus clientes y lo que llevas este mes.
