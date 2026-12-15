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

## Conectarlo con Meta y tu mismo número (coexistencia) — recomendado
En **Ajustes → WhatsApp con IA** elige **Plataforma oficial de Meta** y toca **Conectar mi WhatsApp Business**. Se abre una ventana de Meta: entras con tu Facebook, eliges tu portafolio comercial (o lo creas ahí) y al final escaneas un código desde la app **WhatsApp Business** del teléfono.
- Tu número tiene que estar en la app **WhatsApp Business** (versión 2.24.17 o más nueva). Si está en el WhatsApp normal, pásalo gratis desde whatsapp.com/business.
- Sigues usando la app en tu teléfono. Lo que contestes desde ahí sale en la bandeja y la IA se calla en ese chat. Lo que contestas desde la app es gratis.
- WhatsApp Web y otros dispositivos vinculados se desconectan.
- Para quitarlo: en la app, **Ajustes → Cuenta → Plataforma de negocios → Desconectar**.
- Es oficial: no hay riesgo de bloqueo por usar el sistema.

**Una sola vez, el dueño del sistema** registra la app de Meta del sistema como **Tech Provider** (tarjeta "App de Meta del sistema" en la empresa principal, con todos los enlaces). Las empresas solo tocan el botón.

## Conectarlo con código QR (alternativa)
En **Ajustes → WhatsApp con IA** elige **Con código QR**, toca **Conectar** y escanea el código desde tu teléfono en **WhatsApp → Dispositivos vinculados → Vincular un dispositivo**, igual que WhatsApp Web. Tu teléfono sigue funcionando normal. Es gratis.
- **No es oficial**: WhatsApp puede bloquear el número si lo ve como un robot. Por eso el sistema solo contesta a quien escribe, espera y muestra "escribiendo…", ignora grupos y estados, y nunca manda mensajes masivos.
- Si le contestas a un cliente desde el teléfono, la IA se calla en ese chat.
- **Pausar** detiene la conexión sin desvincular; **Desvincular** la quita (también puedes hacerlo desde el teléfono).
- Si el teléfono pasa muchos días apagado o sin internet, WhatsApp desvincula los dispositivos y hay que volver a escanear.

## Conectarlo con la plataforma oficial de Meta
Sigue los pasos de la pantalla: crear la app en Meta, copiar el **Phone number ID**, el **token permanente** y la **App Secret**, pegar en Meta la **URL del webhook** y el **token de verificación** que te da el sistema, y poner tu **clave de Gemini** (gratis en aistudio.google.com). Con **Guardar y probar la IA** ves si Gemini contesta.

## Lo que cuesta
El sistema no cobra nada. Por **código QR** no hay costo de mensajes. Con la **plataforma de Meta**, Meta cobra los mensajes que envías: en República Dominicana, los primeros **1,000 del mes son gratis** y después **US$ 0.0113** cada uno. Gemini en su plan gratis no cuesta (Google puede usar esas conversaciones para mejorar sus modelos). En la pantalla ves el estimado según tus clientes y lo que llevas este mes.
