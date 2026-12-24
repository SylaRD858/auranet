---
titulo: Mapa de la red
resumen: Clientes, torres y antenas en el mapa.
grupo: Red y equipos
para: tecnicos, admin
rutas: /mapa
orden: 2
---
En **Mapa** ves los clientes con un color según cómo están (al día, con facturas vencidas o suspendidos), las torres, los AP y los enlaces.


- En el panel de la izquierda **enciendes o apagas** cada cosa.
- Toca un cliente para ver sus datos y **Cómo llegar**.
- Para ponerle la ubicación a un cliente: en su ficha, **Ubicarlo en el mapa**.
- **Buscar torre**: te dice cuál torre o AP le queda mejor a una casa nueva.

La parte de **fibra** del mapa tiene su propia guía. → [Mapa FTTH](/ayuda/mapa-ftth)

## Torres
Una **torre** junta en un solo punto del mapa los AP y enlaces que están montados en ella. El número en la esquina dice cuántos equipos tiene (en rojo si alguno está sin conexión).

- **Poner torre**: tocas el botón y luego el lugar en el mapa.
- **Agrupar AP cercanos**: junta solo en torres los AP y enlaces que están a menos de 30 m entre ellos.
- Al tocar la torre ves cada AP con sus clientes conectados; ahí los **agregas**, los **sacas** (✕), le cambias el nombre, la mueves (sus equipos se mueven con ella) o la borras (sus equipos quedan sueltos).
- Las líneas de los clientes salen desde la torre.

## El panel
El panel está dividido por tipo de red: **Clientes**, **Wireless** (torres, AP, enlaces y las líneas de cada cliente a su AP) y **Fibra** (cables, centrales, NAP…). Las OLT van con las **Centrales** de la fibra. Los **servidores (routers)** salen en Wireless y en Fibra porque sirven a las dos: si los apagas en una, se apagan en la otra.

Cada sección (**Clientes**, **Wireless**, **Fibra**, **Filtrar**…) se **encoge o se abre tocando su título**, y se queda como la dejaste. La casilla al lado del título prende o apaga **todo el paquete** de una vez.

## Antenas en una loma

Al buscar una antena con la cámara, el sistema calcula hacia arriba o hacia abajo hay que mirar. Para eso usa la altura del terreno donde está la antena (la loma) y la de donde estás tú. Esas alturas las saca solo de un servicio gratis de mapas. En la lista sale, por ejemplo, «↑ 6° hacia arriba».

Para que sea más exacto, en **Antenas → Editar** pon la **altura sobre el suelo**: qué tan alto está el equipo en la torre o el techo. Si no la pones, el sistema usa 18 m.
