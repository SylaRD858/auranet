---
titulo: WiFi del cliente y archivo de la ONU
resumen: La clave del WiFi y el archivo para configurar una ONU nueva o reseteada.
grupo: Clientes
para: tecnicos, oficina, admin
rutas: /clientes/:id, /onus-remotas
orden: 5
---
En la ficha del cliente, la tarjeta **WiFi y ONU** muestra su **WiFi y su clave** (con botón **Copiar**).

## Si la ONU se reporta al sistema
Puedes **cambiarle el WiFi, reiniciarla** y ver su señal desde la ficha, sin ir a la casa.

## Si no se reporta (o es nueva o se reseteó)
1. Elige el **modelo** en la lista.
2. Toca **Descargar archivo**.
3. En la ONU, entra a *Update Configuration File* o *Restore* y sube ese archivo. Queda con su PPPoE, su WiFi y lista para reportarse.

Si al cliente le falta el WiFi, se le arma con tu formato al bajar el archivo.

## Enseñarle un modelo nuevo
En **ONU remotas** subes una vez el respaldo de configuración de cada marca o modelo. Desde ahí el sistema sabe armar el archivo de cualquier cliente con ese modelo.

> Si se cambia la ONU de un cliente, el sistema la detecta y se la asigna sola, con un aviso y un botón **Deshacer**. La vieja pasa a **revisión** en el inventario.
