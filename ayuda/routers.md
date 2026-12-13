---
titulo: Conectar tu router MikroTik
resumen: Para que AuraNet cree, corte y reconecte a los clientes solo.
grupo: Primeros pasos
para: admin, tecnicos
rutas: /routers, /routers/:id
orden: 4
---
Ve a **Ajuste de sistema → Routers** y toca **Nuevo router**.

![Conectar tu router MikroTik](/static/ayuda/img/routers.jpg)

1. **Nombre**, **IP o dominio** y **puerto API** del MikroTik (normalmente 8728).
2. **Usuario y contraseña de la API**: crea en el MikroTik un usuario solo para AuraNet.
3. **Cómo se conectan los clientes**: PPPoE, colas simples por IP o amarre de MAC.
4. **Cómo cortar a los morosos**: por *address-list* (una lista de IP bloqueadas) o cambiando al *perfil de corte*.

Si el router no se ve desde internet, AuraNet te da un **Código para Winbox** que lo conecta por un túnel. Copias ese código, lo pegas en la terminal del MikroTik y listo.

En la página de cada router ves **CPU, memoria, interfaces, tráfico en vivo** y los clientes conectados.

> Hasta que el router esté conectado, el sistema trabaja en **modo simulación**: anota los cortes y reconexiones pero no toca el router.
