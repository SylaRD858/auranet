---
titulo: OLT y ONU remotas
resumen: Ver las ONU de la OLT y las que se reportan al sistema.
grupo: Red y equipos
para: tecnicos, admin
rutas: /olt, /olt/instalar, /onus-remotas
orden: 4
---
## Instalar una OLT (asistente)
En **OLT → Instalar OLT** el sistema te lleva paso a paso:
1. **Router**: eliges el router donde está la OLT (si es nuevo, agrégalo primero en **Routers** con el código para Winbox). Pon la IP de la OLT (de fábrica 192.168.0.88).
2. **Puertos**: el sistema lee el router y te propone el **puerto de clientes** (donde está el servidor PPPoE y se ven los equipos de tus clientes) y el **puerto de gestión** (donde responde la OLT). Puedes cambiarlos. Si tus clientes vienen en **VLAN**, márcalo y pon el número (si ya existe, la detecta).
3. **Cambios**: te muestra exactamente qué falta en el router (la IP de gestión y, en un router nuevo, el bridge, la VLAN, el rango de IP y el servidor PPPoE). **Nada se aplica hasta que tocas Sí, aplicar.** Si ya está todo, no cambia nada.
4. **Probar**: hace ping a la OLT desde el router.
5. **Guardar**: prueba leerla por **SNMP**; si no contesta, te pide el usuario y la contraseña de su página web. Puedes ponerla en una **Central del mapa**. Al final, un botón **enlaza las ONU** que coinciden por nombre con un cliente.

## OLT
En **OLT** registras la tuya (marca, IP de administración, SNMP). El sistema lee sus **ONU**, con la potencia y el estado de cada una.

## ONU remotas
Las ONU que se **reportan al sistema** (por TR-069) aparecen en **ONU remotas**. Desde ahí, y desde la ficha del cliente, puedes cambiar el WiFi, reiniciarlas y ver su señal.

Ahí también están los **archivos de configuración** por modelo, para cuando una ONU es nueva o se resetea. → [WiFi y archivo de la ONU](/ayuda/wifi-onu)

## ONU repetidas y quitar una ONU de la lista

La OLT recuerda cada ONU en todos los puertos donde se conectó. Por ejemplo, si la configuras en el PON 3 y después la instalas en un cliente del PON 1, la OLT la tiene en los dos.

- **Solo:** cuando el sistema ve la misma ONU en línea en un puerto, quita de la lista la del otro puerto. Si esa tenía cliente, el cliente pasa a la que está en línea.
- **Al darla de baja:** si reemplazas una ONU y eliges **Sacarla del inventario**, o la das de baja en el Inventario, también sale de la lista de la OLT.
- **A mano:** en una ONU caída, toca **Quitar de la lista**, en la página de la ONU o en la ficha del cliente, y confirma con **Sí, quitar**. Una ONU en línea no se puede quitar.

Esto la quita de la lista del sistema. En la OLT sigue guardada. Si quieres borrarla también de la OLT, hazlo en la página de la OLT. Si una ONU quitada vuelve a estar en línea, reaparece sola.

## Clientes de fibra sin ONU

Un cliente puesto como **ONU (fibra)** no se puede guardar sin elegir su ONU. La ONU sale en la OLT apenas se conecta a la fibra, aunque todavía no tenga el PPPoE puesto. El orden es:

1. Conecta la ONU a la fibra.
2. En el cliente, toca **Buscar la ONU en la OLT**, elígela y guarda (marca "Actualizar también en el MikroTik" para que se cree su usuario PPPoE).
3. Ponle el usuario y la clave PPPoE a la ONU.

En la página **OLT** sale una lista **Clientes de fibra sin ONU** con los que quedaron sin vincular, cada uno con su botón **Vincular**.

## Pasar un cliente de antena a fibra

Edita el cliente y cambia **Equipo del cliente** a **ONU (fibra)**, elige su ONU y guarda. Al guardar, la antena vieja se le quita sola, y su historial se queda. Si una antena sigue saliendo en su ficha, en la tarjeta **Antena** toca **Quitar del cliente**.

## ONU cruzadas

La OLT a veces les cambia el número (PON / ONU) a las ONU cuando se reinician. El sistema reconoce cada ONU por su **MAC**, así que el cliente sigue con su equipo aunque cambie de número. Si de antes quedaron clientes con la ONU de otro, en la página **OLT** sale la tarjeta **ONU cruzadas**: dice qué tiene cada uno y dónde está su ONU de verdad (por la MAC que se le guardó al vincularla). Con **Corregir todas** se arreglan de una vez.
