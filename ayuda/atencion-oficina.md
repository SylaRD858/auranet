---
titulo: Atención en oficina
resumen: Una sola página para la secretaria: buscar cualquier cliente, cobrar, promesa, financiar, reportar avería, ver su servicio y hacer una venta nueva.
grupo: Cobros
para: oficina, secretarias, admin
rutas: /oficina, /roles
---

Es como **Cobros en la calle**, pero para la oficina. Está en **Páginas de trabajo → Atención en oficina**.

**Al entrar** salen los clientes que deben. En el buscador puedes encontrar a **cualquier cliente**, aunque esté al día, por nombre, código, cédula, teléfono, usuario PPPoE o IP.

**En cada cliente:**
- **Cobrar**: el pago se guarda ahí mismo. Si no debe y tiene adelanto, el sistema pregunta antes de guardar.
- **Promesa** y **Financiar**: solo salen si el cliente debe.
- **Reportar avería**: abre el ticket ya con el cliente puesto y, al guardarlo, vuelve a esta página.
- **Servicio**: muestra ahí mismo el plan, si está en línea, el usuario PPPoE, la IP, el router, la señal de la ONU o de la antena, y el botón **Revisar conexión**.
- **Ficha**: abre la ficha completa.

Arriba están **Nueva venta**, para una instalación nueva, y **Mi caja**, con lo cobrado.

Aquí no salen Llamar, WhatsApp ni Ir, porque el cliente está en la oficina. Cada persona ve solo los botones de lo que su rol le permite.

## Página de inicio por rol
En **Equipo → Roles y permisos**, al editar un rol, elige su **Página de inicio**. Por ejemplo, **Atención en oficina** para las secretarias y **Cobros en la calle** para los cobradores. Es lo primero que ven al entrar al sistema. Si el rol no tiene permiso para esa página, entra a la primera que sí tenga.

## Página de inicio de cada persona

Además del rol, en **Equipo** puedes editar a cada persona y elegir **Su página de inicio**: *Atención en oficina*, *Cobros en la calle*, *Trabajo técnico* u otra. Lo de la persona gana sobre lo del rol. Si no tiene acceso a esa página, le sale la primera del menú.

## Oficina o calle: cada quien la suya

**Atención en oficina** y **Cobros en la calle** tienen cada una su permiso en **Roles y permisos** (en Finanzas). A la secretaria se le da solo *Usar Atención en oficina* y al cobrador solo *Usar Cobros en la calle*. Así a cada uno le sale únicamente su página.

## Reenviar factura y Probar plan

En cada cliente de **Atención en oficina**, **Cobros en la calle** y **Trabajo técnico** hay dos botones que se abren ahí mismo, como **Servicio**:

- **Reenviar factura**: salen sus últimas facturas. Cada una se puede mandar por **Correo** (con el PDF, si el cliente tiene correo), por **WhatsApp** (como imagen) o **Ver**.
- **Probar plan**: el mismo formulario de la ficha para subirle la velocidad por un tiempo, ahora o programado para otro día. Al activarla vuelves a la misma página.

La ficha completa se abre desde **Servicio → Ver ficha completa**.
