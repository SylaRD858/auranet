---
titulo: Registro de conexiones (Ley 53-07)
resumen: Quién tuvo cada IP y cuándo, para contestar a las autoridades. No guarda lo que se navega.
grupo: Red
para: admin
rutas: /registro-conexiones, /clientes
---

La Ley 53-07 pide a los proveedores de internet guardar los **datos de conexión** de sus clientes, entre 90 días y 2 años. Cuando la Fiscalía o la Policía investigan algo, casi siempre preguntan: *"¿Quién tenía la IP tal, el día tal, a tal hora?"*.

**Qué se anota (solo esto):** el cliente, el usuario PPPoE o si tiene IP fija, la IP, la MAC del equipo, el router, la hora en que se conectó y la hora en que se desconectó.

**Qué NO se anota:** las páginas que visita, sus búsquedas, sus mensajes o cualquier otra cosa que pase por la conexión.

**Cómo funciona:**
- Cada minuto, al leer los routers, el sistema anota quién está conectado. Solo lee el router, no le cambia nada.
- Los clientes PPPoE se anotan al conectarse y al desconectarse.
- Los de IP fija se anotan cuando el router ve su equipo. Si pasan 20 minutos sin verlo, se dan por desconectados.
- Los routers en modo simulación no se anotan.
- Lo más viejo se borra solo. Puedes guardar 90 días, 6 meses, 1 año o 2 años.

**Para buscar:** entra a **Estadísticas → Registro de conexiones**.
1. Pon la **IP**, la **fecha** y la **hora**, y toca **Buscar**. Sale el cliente que la tenía en ese momento, con 5 minutos de margen.
2. Si pones solo la fecha, sale todo lo de ese día.
3. En **Buscar por cliente o por fechas** buscas por nombre, código, usuario o MAC.
4. Toca **PDF** o **Excel (CSV)** para descargar lo que estás viendo.

Desde la ficha del cliente, en **Historial**, el botón **Registro de conexiones** muestra solo las de ese cliente.

**Quién lo ve:** solo quien tenga el permiso **"Ver y descargar el registro de conexiones"**. Cada búsqueda y cada descarga queda anotada en el historial del sistema, con quién la hizo.

**Ojo:** si todos tus clientes salen a internet por la misma IP pública, el registro dice qué cliente tenía cada IP **de tu red**. Para saber quién usó la IP pública en un momento dado hace falta además repartir los puertos en el MikroTik. Eso se hará cuando tengas el servicio dedicado.
