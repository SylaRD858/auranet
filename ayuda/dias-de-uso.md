---
titulo: Días de uso (clientes nuevos)
resumen: A un cliente que se instala a mitad de mes, su primera factura le rebaja los días que todavía no tenía el servicio.
grupo: Facturación
para: admin, oficina
rutas: /facturacion, /clientes
---

# Días de uso

Se enciende en **Facturación**, con el botón **Días de uso**.

Cuando está encendido, a los clientes que se instalan **después del día 10** (lo puedes cambiar ahí mismo), la **primera mensualidad** se calcula por los días que lo usan. Los que se instalan del 1 al 10 pagan el mes entero.

1. El precio de su plan se divide entre los días del mes. Así sale cuánto vale el día.
2. Se cuentan los días del mes que pasaron antes de instalarle.
3. Esos días salen rebajados en la factura, en un renglón **Días sin uso**.

**Ejemplo:** plan de RD$ 1,550 en enero (31 días) = RD$ 50 el día. Si se instaló el 12 de enero (después del 10), no usó 11 días: se le rebajan RD$ 550 y paga RD$ 1,000.

- La fecha que cuenta es la de la **instalación** (cuando el técnico la cierra). Si no tiene instalación, se usa el día en que se registró el cliente.
- Solo pasa en la primera mensualidad. Las siguientes salen completas.
- Si se instaló antes de que empiece el mes que cobra la factura, paga el mes completo.
- Con **Ver cómo sale la factura**, en la ficha, puedes ver el rebajo antes de generarla.
