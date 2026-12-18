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
