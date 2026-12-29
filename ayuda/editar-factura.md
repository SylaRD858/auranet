---
titulo: Editar una factura
resumen: Cambiar los renglones, montos, fecha de suspensión o nota de una factura ya hecha, con el motivo guardado en el historial.
grupo: Facturación
para: admin, secretaria
rutas: /facturas, /clientes
---

## Dónde está

- En la ficha del cliente, en la parte de **Facturas**, toca el botón **⋯** de la factura y luego **Editar factura**.
- También al abrir una factura (**Ver factura**), arriba sale el botón **Editar**.

Solo lo ve quien tiene el permiso **Editar facturas** (en Equipo → Roles).

## Qué se puede cambiar

- **Renglones**: el concepto, la cantidad y el precio. Puedes quitar renglones o agregar nuevos con **Agregar renglón**. Para un descuento pon el precio en negativo (por ejemplo −200).
- **Fecha de suspensión** (vence).
- **Nota** que sale en la factura.

El total se calcula solo mientras escribes.

## Reglas

- Siempre hay que escribir **por qué** se edita. Queda en el historial del cliente con lo que cambió (antes → después).
- Si el cliente ya pagó una parte, el total **no puede quedar por debajo** de lo pagado. Si el nuevo total es igual a lo pagado, la factura queda **pagada**.
- Si quitas un cargo o descuento que venía de **Cargos** (una cuota, un cargo de una vez), ese cargo vuelve a quedar pendiente para la próxima factura.
- Las facturas **anuladas** o **financiadas** no se editan.
- Si la factura tiene **comprobante fiscal (NCF)**, el monto no se cambia (eso se corrige con una nota de crédito). Solo se puede cambiar la fecha y la nota.
