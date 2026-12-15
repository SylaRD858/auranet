---
titulo: Importar clientes del router
resumen: Pasar al sistema de una vez los usuarios PPPoE y colas que ya tienes en el MikroTik.
grupo: Clientes
para: admin, oficina
rutas: /routers/:id/importar
orden: 2
---
Si ya tienes clientes funcionando en tu MikroTik, no hace falta registrarlos uno por uno.

## 1. Primero los planes
En la misma página, **Leer planes del router** trae:
- los **perfiles PPPoE** con su velocidad (el *rate-limit* del perfil),
- las **velocidades de las colas simples**, cada una **una sola vez** aunque la usen muchos clientes.

Los que ya tienen plan en el sistema salen como **ya existe**. Ponle nombre y precio a los nuevos y toca **Crear los planes marcados**. Así, al importar los clientes, cada uno sale con su plan.

## 2. Después los clientes

1. Ve a **Clientes → Importar del router** (o, en la página del router, **Importar clientes**).
2. Toca **Leer el router**. El sistema trae los **usuarios PPPoE** y las **colas simples** que todavía no son de ningún cliente.
3. Revisa cada fila:
   - **Nombre**: sale del comentario que tiene en el router. Corrígelo si hace falta.
   - **Plan**: se elige solo por el **perfil PPPoE** (o por la velocidad de la cola). Si dice *— Elige —*, ningún plan tiene ese perfil: elige uno.
   - **Zona** y **teléfono**.
4. Para cambiar muchos a la vez: filtra (por ejemplo **Sin plan**), márcalos y usa **Aplicar** arriba con la zona o el plan.
5. Pon **Pagados hasta**: no se les factura antes de esa fecha.
6. Toca **Importar los marcados** → **Sí, importar**.

> En el router **no se cambia nada**: cada cliente se queda con su usuario, su clave y su IP. Los usuarios **deshabilitados** entran como **suspendidos**. Los que ya son clientes no salen en la lista, así que puedes repetirlo sin duplicar.
