---
titulo: Correos desde el sistema (Gmail)
resumen: Enviar facturas, recibos, recordatorios, avisos de corte y avisos al personal con el Gmail de tu empresa.
grupo: Configuración
para: personal
rutas: /configuracion, /correos/plantillas
orden: 20
---
El sistema envía los correos con el **Gmail de tu empresa**. Es gratis, hasta unos 500 al día.

## Configurarlo
1. En tu cuenta de Google activa la **Verificación en 2 pasos**.
2. Entra a **myaccount.google.com/apppasswords**, crea una **contraseña de aplicación** (nombre: el sistema) y copia las 16 letras.
3. En **Configuración → Correos** pon tu Gmail y esa contraseña, marca **Enviar correos** y toca **Enviar un correo de prueba**.

## Qué se envía (cada uno se puede apagar)
- Al cliente: su **factura** cuando se genera, el **recibo** cuando paga, un **recordatorio** unos días antes de que venza, el aviso de **factura vencida** y el de **corte**. Solo a los clientes que tienen correo en su ficha. Cada aviso se envía una sola vez.
- Al personal: los mismos **avisos** que llegan al teléfono (pagos reportados, tickets, caídas…), a quien tenga su correo puesto en **Equipo**.
- El **acceso al portal** se envía desde la ficha del cliente con **Enviar por correo**.

Si Gmail rechaza la contraseña, sale un aviso en rojo en Configuración → Correos.

## Cambiar lo que dicen los correos
En **Ajustes → Plantillas de correo** eliges un correo (factura, recibo, recordatorio, vencida, corte, acceso al portal o aviso al personal) y cambias su **asunto**, **título** y **texto**. Toca una **variable** como `{nombre}` o `{monto}` para ponerla: se cambia sola por el dato de cada cliente. A la derecha ves cómo queda. Con **Volver a la original** regresas al texto que trae el sistema. El texto del **acceso al portal** también se usa al enviarlo por WhatsApp.

## Factura y recibo en PDF
Con **Adjuntar la factura y el recibo en PDF** (Configuración → Correos) el correo de la factura y el del recibo llevan el documento en PDF, con tu logo y los datos de Diseño de factura. En la factura también está el botón **Descargar PDF**.
