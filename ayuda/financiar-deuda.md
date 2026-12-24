---
titulo: Financiar la deuda de un cliente
resumen: Repartir lo que debe en pagos, con el recargo de la tabla o con aprobación del supervisor.
grupo: Cobros y dinero
para: oficina, cobradores, admin
rutas: /clientes, /cobros, /configuracion
orden: 5
---
En la ficha del cliente, en **Facturas**, toca **Financiar deuda**. También está en **Cargos extra y descuentos**, y en **Cobros en la calle** (botón **Financiar** de cada cliente).

1. Pon en cuántos **pagos (cuotas)**. El **recargo %** se llena solo, según la tabla.
2. El sistema calcula el total y cuánto es cada pago.
3. Toca **Financiar** y luego **Sí**.

Las facturas que debía quedan como **financiadas**: ya no cuentan para el corte. Cada pago sale en sus próximas facturas, junto con su internet.

## La tabla de recargos

Por defecto es así:

| Pagos | Recargo |
|---|---|
| 1 | 0 % |
| 2 a 3 | 5 % |
| 4 a 6 | 10 % |
| 7 a 9 | 15 % |
| 10 a 12 | 20 % |

Se cambia en **Configuración → Cortes y reconexión → Recargo al financiar deudas**.

## Cuando hace falta el supervisor

Si el que cobra pone **otro recargo** (por ejemplo 0 % en 5 pagos) o **más pagos** de los que tiene la tabla, el botón cambia a **Pedir aprobación**. Se escribe el motivo y se envía. El supervisor recibe un aviso. En la ficha del cliente toca **Aprobar** o **No aprobar**, y al que lo pidió le llega la respuesta.

Puede aprobar quien tenga el permiso **Aprobar financiamientos fuera de la tabla de recargos (supervisor)**, en **Roles y permisos**. El administrador ya lo tiene, y quien lo tiene financia directo con cualquier recargo.
