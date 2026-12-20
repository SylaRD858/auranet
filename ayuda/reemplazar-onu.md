---
titulo: Reemplazar la ONU de un cliente
resumen: Cambiarle la ONU desde su ficha y decidir qué pasa con la vieja.
grupo: Red y equipos
para: tecnicos, admin
rutas: /clientes
orden: 5
---
Cuando le cambias la ONU a un cliente (también si tiene dos servicios), hazlo desde su ficha, en **Fibra (ONU)**:

1. En la ONU que vas a cambiar, toca **Reemplazar esta ONU**.
2. Elige la **ONU nueva** en la lista. Salen las ONU de la OLT que no tienen cliente; primero las de la misma OLT.
3. Toca **Asignar**.
4. El sistema pregunta qué hacer con la **ONU vieja**:
   - **A revisión**: queda en el inventario para probarla o repararla.
   - **Sacarla del inventario**: está dañada y se da de baja.
5. Toca **Listo, reemplazar**.

La ONU nueva queda con el cliente y entra al inventario como instalada. La vieja queda como elegiste.

Si la ONU vieja también se reportaba por TR-069, cuando la nueva llame al sistema recibe el WiFi que tenía la vieja.

Si la ONU nueva todavía no sale en la lista, espera a que la OLT la registre o toca **Leer la OLT ahora**.

## De qué servicio es cada ONU

Debajo del nombre de cada ONU sale su **servicio** y su **usuario PPPoE** (por ejemplo, «Casa 2 · PPPoE eucarcasa2»).

- Si la ONU también se reporta por TR-069, el sistema lo deduce solo y dice «según su ONU remota».
- Si dice **No se sabe de qué servicio es**, elígelo en la lista que sale debajo. También puedes cambiarlo ahí si quedó mal.
- Al reemplazar una ONU, la nueva se queda con el servicio de la vieja. Al vincular otra ONU, el sistema pregunta de qué servicio es.
