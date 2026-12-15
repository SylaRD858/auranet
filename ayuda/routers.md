---
titulo: Conectar tu router MikroTik
resumen: Para que el sistema cree, corte y reconecte a los clientes solo.
grupo: Primeros pasos
para: admin, tecnicos
rutas: /routers, /routers/:id
orden: 4
---
Ve a **Ajuste de sistema → Routers** y toca **Nuevo router**.

![Conectar tu router MikroTik](/static/ayuda/img/routers.jpg)

1. **Nombre**, **IP o dominio** y **puerto API** del MikroTik (normalmente 8728).
2. **Usuario y contraseña de la API**: crea en el MikroTik un usuario solo para el sistema.
3. **Cómo se conectan los clientes**: PPPoE, colas simples por IP o amarre de MAC.
4. **Cómo cortar a los morosos**: por *address-list* (una lista de IP bloqueadas) o cambiando al *perfil de corte*.

Si el router no se ve desde internet, el sistema te da un **Código para Winbox** que lo conecta por un túnel. Copias ese código, lo pegas en la terminal del MikroTik y listo.

En la página de cada router ves **CPU, memoria, interfaces, tráfico en vivo** y los clientes conectados.

> Hasta que el router esté conectado, el sistema trabaja en **modo simulación**: anota los cortes y reconexiones pero no toca el router.

## Personalizado
Si tu router no es como ninguna de las opciones, elige **Personalizado** y decide cada cosa por separado:
- **Cómo entra el cliente**: PPPoE, IP fija con cola simple, o se elige en cada cliente.
- **Equipo del cliente**: ONU (fibra), antena, o se elige en cada cliente.
- **IP del cliente**: automática (la próxima libre del rango), la escribes tú, o **no asignar** (en PPPoE la da el pool del perfil del router; en IP fija con cola la IP siempre hace falta).

El **amarre de MAC** también va aparte: **Sin amarre**, o marca IP Binding, ARP fijo y/o reserva DHCP.

## Servidores de otras empresas
Si administras varias empresas, sus servidores salen **al final** de la página, cerrados. Toca el título para verlos; ahí se ve cuántos hay y si alguno está caído.
