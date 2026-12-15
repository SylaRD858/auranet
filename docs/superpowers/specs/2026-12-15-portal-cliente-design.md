# Portal del cliente v1

## Para qué
Que el cliente vea su cuenta y resuelva lo común sin llamar: cuánto debe, reportar un pago con la foto del
comprobante, reportar una avería y ver su WiFi. Los clientes de Eucar no tienen cédula: se entra con el
**teléfono o el código** y un **PIN de 6 números** que genera AuraNet.

## Decisiones (aprobadas por Eucar)
- Acceso: teléfono (o código / usuario PPPoE) + PIN. El PIN se guarda visible para el personal (como la clave
  WiFi) para poder reenviarlo; si el cliente pone su propia contraseña, deja de mostrarse.
- Ficha del cliente: "Enviar acceso por WhatsApp" (abre WhatsApp con el mensaje listo; gratis) y "Nuevo PIN".
- Configuración: generar PIN a todos los que no tienen (una vez). Clientes nuevos e importados ya salen con PIN.
- Portal: estado + deuda, botones Reportar pago / Reportar avería, Mi WiFi (solo ver), facturas, pagos,
  consumo, WhatsApp de la empresa y cuentas para transferir (Formas de pago de la factura).
- Reportar pago: elige facturas, monto, referencia y foto; queda "por confirmar" y avisa al personal. El pago
  solo se registra cuando alguien lo confirma (Pagos reportados), con el mismo flujo de cobro de siempre.
- Reportar avería: crea un ticket del cliente; el portal muestra sus tickets y su estado.

## Enfoques
1. Ampliar el portal actual (/mi-cuenta) y el inicio de sesión que ya busca clientes en todas las empresas (elegido).
2. Portal aparte con su propia sesión: duplicaría el inicio de sesión y la búsqueda multiempresa.

## No objetivos
Pago en línea con tarjeta, cambiar el WiFi desde el portal, IA de WhatsApp (va aparte).
