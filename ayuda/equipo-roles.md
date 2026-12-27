---
titulo: Empleados, roles y permisos
resumen: Un usuario para cada empleado, con lo que puede ver y hacer.
grupo: Equipo y permisos
para: admin
rutas: /equipo, /roles
orden: 1
---
## Empleados
En **Ajuste de sistema → Equipo** toca **Nuevo**. Pon su **nombre**, el **usuario para entrar**, una **contraseña** y su **rol**.

![Empleados, roles y permisos](/static/ayuda/img/equipo.jpg)

## Roles
En **Roles y permisos** decides qué puede hacer cada tipo de empleado. Vienen roles hechos (Administrador, Oficina, Cobrador, Técnico) y puedes crear otros.

Cada permiso se enciende o se apaga. Algunos importantes:
- **Registrar pagos** y **Anular pagos**: separados, para que un cobrador cobre pero no borre cobros.
- **Recibir cuadres de caja**: quien recibe el dinero de los cobradores.
- **Gestionar fibra**: dibujar en el mapa FTTH.
- **Ver finanzas** y **Registrar otros ingresos y gastos fijos**.
- **Zonas**: a un cobrador o técnico le puedes limitar las zonas que ve.

> Lo que un empleado no tiene permitido **no le aparece** en el menú. Si alguien dice "no veo tal cosa", revisa su rol.

Todo lo que hace cada quien queda en **Historial**. → [Historial](/ayuda/historial)

## Contraseñas guardadas

En todo el sistema, cuando una contraseña ya está guardada, su campo muestra ******** para que se vea que hay una. Si guardas sin tocarla, se queda la misma. Para cambiarla, toca el campo y escribe la nueva encima.

## Ver el sistema como otra persona

En **Equipo**, el botón **Ver como** de cada persona te deja mirar el sistema exactamente como lo ve ella: su menú, su página de inicio, sus permisos (también los personalizados) y solo sus zonas. Sirve para revisar qué puede hacer la secretaria o el cobrador.

Mientras estás en ese modo sale un aviso amarillo arriba y **no se guarda nada**: ni pagos ni cambios. Para volver a trabajar toca **Volver a mi usuario**.

## Cada quien ve solo lo que puede hacer

Lo que un rol no tiene permitido no le sale en la pantalla: ni en el menú, ni como botón, ni como enlace. Por ejemplo, si no puede ver las fichas, el nombre del cliente sale como texto y no se puede tocar. Y si no puede cambiar el servicio, al editar un cliente solo le salen sus datos personales.

El mapa completo es para quien tenga **Ver el mapa de la red**. Los cobradores no lo necesitan: en Cobros en la calle, el botón **Ir** abre Google Maps hasta la casa del cliente.
