---
titulo: Fiscal (DGII): NCF, 606, 607, 608, IT-1, IR-17 e IR-3
resumen: Facturas con NCF y los archivos e informes del mes listos para presentar en la Oficina Virtual de la DGII.
grupo: Finanzas
para: admin, oficina
rutas: /fiscal, /clientes
---

Esta parte es para las empresas que facturan con **RNC y comprobantes fiscales (NCF)**. Viene apagada, y cada empresa del sistema la enciende con sus propios datos.

## 1. Encenderla
En **Finanzas → Fiscal (DGII) → Ajustes y NCF**:
1. Marca **La empresa factura con RNC y NCF** y pon el **RNC**.
2. Revisa los impuestos: **ITBIS 18%**, y el **ISC** u **otros** si tu servicio los lleva. Marca si los precios de los planes **ya incluyen** los impuestos. Confirma con tu contable qué impuestos lleva tu servicio.
3. Toca **Guardar ajustes**.
4. En **Rangos de NCF autorizados**, pon cada rango que te dio la DGII: tipo, desde, hasta y fecha de vencimiento.

Desde ese momento, cada factura nueva lleva su NCF:
- **B01 (Crédito Fiscal)** al cliente que tiene RNC (9 dígitos) en su ficha.
- **B02 (Consumo)** a los demás.
- En la ficha del cliente, en **Comprobante fiscal**, puedes fijarle uno: B01, B02, B14 (Regímenes Especiales) o B15 (Gubernamental).

La factura sale como "Factura de Crédito Fiscal" o "Factura de Consumo", con el NCF, la fecha de validez y el desglose: subtotal, ITBIS y total. Te avisa cuando quedan pocos NCF o el rango está por vencer. Si un rango se acaba, las facturas salen sin NCF. Cuando pongas el rango nuevo, toca **Ponerles NCF**.

## 2. El mes, listo para declarar
En **Resumen del mes** (con las flechas cambias de mes):
- **IT-1 (ITBIS)**: ventas gravadas, ITBIS cobrado, ITBIS pagado en compras y lo que queda a pagar o a favor. Vence el 20.
- **606, 607 y 608**: el botón **TXT** baja el archivo listo para subirlo en la Oficina Virtual (Envío de archivos). Vencen el 15.
- **IR-17**: lo que les retuviste a proveedores (ISR e ITBIS). Vence el 10.
- **IR-3 y TSS**: lo que se les retuvo a los empleados y lo que paga la empresa. El IR-3 vence el 10.

**607 Ventas:** todas las facturas con NCF del mes (no anuladas), con cuánto se cobró en efectivo, por banco, con tarjeta o si sigue a crédito.

**606 Compras:** salen de **Inventario → Compras y gastos**, de las que tienen el **NCF del proveedor**. Toca una para decir qué tipo de gasto es, cómo se pagó, si es de servicios o de bienes, y si le retuviste ITBIS o ISR. Las que tengan datos por corregir (sin RNC, NCF raro) no entran en el TXT hasta que se arreglen.

**608 Anulados:** las facturas con NCF que se anularon. Elige el motivo de cada una.

## 3. Nómina con TSS e ISR
En **Ajustes y NCF → Nómina de ley**, marca **Descontar TSS (AFP y SFS) e ISR**. Funciona aunque la empresa no tenga RNC. Desde ahí, al pagar en **Sueldos y comisiones**, a cada uno se le descuenta:
- **AFP 2.87%** y **SFS 3.04%**, con los topes de la TSS.
- **ISR**, según la escala de la DGII del año. En 2026: exento hasta RD$ 416,220 al año. Desde 2027 cambia por la Ley 30-26.

La pestaña **Nómina** muestra a cada empleado con bruto, descuentos, neto y lo que paga la empresa (AFP 7.10%, SFS 7.09%, riesgos laborales e INFOTEP 1%), y los totales para el IR-3 y la TSS. A alguien en particular se le pueden quitar los descuentos desde su sueldo. La cédula sale de su ficha en Equipo.

## Importante
- El sistema prepara los datos y los archivos. La declaración la presentas tú, o tu contable, en la Oficina Virtual de la DGII. Revisa los montos antes de enviar.
- **Facturación electrónica (e-CF):** viene después. Cuando una empresa tenga su certificado digital y la DGII la autorice, el sistema emitirá E31/E32 firmados. Quien emite 100% electrónico ya no envía el 607 ni el 608. El 606 sí.
