---
titulo: Inventario: equipos y materiales
resumen: ONU, routers, cable, conectores y lo que se le entrega a cada técnico.
grupo: Inventario
para: tecnicos, admin
rutas: /inventario
orden: 1
---
Ve a **Inventario**.

![Inventario: equipos y materiales](/static/ayuda/img/inventario.jpg)

- **Equipos**: cada ONU o router con su serie, dónde está (almacén, técnico o cliente) y su historial. Los que ya tenía la red se registran solos.
- **Entrada de equipos**: escanea con la **cámara** el código de barras de la caja o de la etiqueta de la ONU. O mejor: toca **Foto de las etiquetas** y toma una foto donde se vean las cajas (pueden ser varias, por ejemplo 10 apiladas con las etiquetas de frente). La IA lee el **SN / PON SN**, la **MAC** y el **modelo** de cada una y las agrega todas de una vez; revisa los datos y quita los que no van. Para esto hace falta la clave de Gemini (la misma de WhatsApp → Configuración).
- **Materiales**: cable, conectores, grapas… con **Avisar cuando queden** pocos.
- **Entregar a un técnico**: lo que se lleva queda a su nombre hasta que lo instala o lo devuelve.
- **Proveedores y precios**: quién te vende cada cosa y a cuánto.
- **En revisión**: las ONU que se retiran pasan aquí. Las marcas **Sirve** (vuelve al almacén) o **Dañada**.

## Antenas reemplazadas
Cuando a un cliente le cambias la antena y la nueva queda enlazada a él (en **Antenas**), la vieja pasa sola a **En revisión** en el inventario, con la nota "Reemplazada por la antena …". Desde ahí la marcas como **reparada** (vuelve al almacén) o la **das de baja**.
