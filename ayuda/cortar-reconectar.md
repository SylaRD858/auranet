---
titulo: Cortar y reconectar
resumen: Lo hace solo según la zona, o a mano cuando quieras.
grupo: Clientes
para: oficina, admin
rutas: /clientes/:id
orden: 3
---
## Solo
Cada día el sistema revisa los clientes. Al que llegó a su **día de corte** sin pagar, lo **suspende** en el router. Antes de cortar respeta:
- las **promesas de pago** vigentes → [Promesa de pago](/ayuda/promesa-pago),
- a los clientes marcados como **gratis**,
- lo que diga el **método de facturación** de su zona.

Cuando paga y queda al día, se **reconecta solo** (si está activado en Configuración → Cortes y reconexión).

## A mano
En la ficha del cliente: **Suspender** o **Activar servicio**. Si tiene varios servicios, cada uno tiene su botón.

## Página de suspendidos
El cliente cortado que intenta navegar ve una página con tus datos y cómo pagar. Se cambia en **Configuración → Página de suspendidos**.

> Si cobras la reconexión, el sistema se la suma a lo que debe cuando lo corta solo. → [Cobro de reconexión](/ayuda/reconexion)
