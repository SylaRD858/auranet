---
titulo: Mapa FTTH: cables, NAP, mufas y proyectos
resumen: Dibujar tu red de fibra con sus hilos y puertos.
grupo: Fibra (FTTH)
para: tecnicos, admin
rutas: /mapa
orden: 1
---
En **Mapa**, en el panel de la izquierda, está **Fibra (FTTH)**. Para dibujar hace falta el permiso *Gestionar fibra*.

![Mapa FTTH: cables, NAP, mufas y proyectos](/static/ayuda/img/ftth.jpg)

## Poner elementos
**Poner NAP, mufa, reserva, poste…**: eliges qué es y tocas el mapa (o usas **Mi ubicación**). Cada uno pide sus datos: puertos y splitter de la NAP, metros de la reserva, número y dueño del poste…

## Herramientas sobre el mapa
A la derecha del mapa tienes los botones para montar sin bajar al panel: **✎ Cable**, **N** (NAP), **M** (mufa), **＋** (central, reserva, poste, splitter…) y **●** (grabar el recorrido con el GPS). En el teléfono salen solo los iconos.

## Dibujar un cable
**Dibujar cable**: vas tocando el mapa punto por punto y luego **Terminar**. Elige el **tipo de fibra** y se ponen solos los hilos y el uso (troncal, distribución o drop).

## Hilos y fusiones
- En cada cable, cada **hilo** sale con su color y le marcas si está libre, reservado o dañado, y a dónde va.
- Las **fusiones**, los **splitters** y los **puertos de la NAP** se hacen en **Abrir la caja** (abajo).
- En **Editar** solo van los datos de la caja: tipo, nombre, puertos y el **splitter final** de la NAP. Una NAP de 8 puertos ya viene con su splitter 1x8; cámbialo solo si es otro.

## Proyectos
**Proyectos** sirve para diseñar un sector antes de montarlo: lo que dibujas sale **punteado**. Cuando lo montes, márcalo **Montado**. Arriba del panel eliges ver lo montado, todo, o un solo proyecto.

## Cuadro flotante
Al tocar una mufa, NAP o central se abre **por dentro**: fusiones, splitters, puertos y la potencia en cada punto.

## Abrir la caja (fusiones tocando)
En el cuadro flotante toca **Abrir la caja**. Se ve la caja como si la tuvieras en la mano:
- Cada cable que pasa por encima o cerca (hasta 30 m) sale solo, como un **cuadro con sus hilos de colores**. Un cable que pasa tiene dos cuadros: el que **entra** (a la izquierda, trae la luz) y el que **sale** (a la derecha).
- **Para fusionar**: toca un hilo y luego el otro hilo o puerto, o **arrastra** desde el punto de un hilo hasta el otro. Toca una línea para ver la potencia o **Quitarla**.
- **Sangría**: toca **＋ Agregar splitter** (en el centro de la caja) o **＋ Splitter** arriba, y elige el desbalanceado (ej. 10/90). Lleva el hilo que entra a la **Entrada** del splitter, el **10 %** al **splitter de la NAP** (abajo) y el **90 %** al mismo hilo del cable que sale. Así la potencia sigue hacia adelante, ya restando el splitter.
- **⇄ Parear**: une varios hilos de una vez, en orden (por ejemplo, del troncal los hilos 13 a 24 con los 1 a 12 del ramal).
- **Puertos de la NAP**: toca un puerto para poner el código del cliente, cambiarlo o **liberarlo**. Cada puerto muestra la potencia estimada que le llega a la ONU.
- En los hilos y líneas **con potencia corren unas rayitas en la dirección de la luz** (desde donde viene hacia donde va); los que no tienen potencia se quedan lisos. Todo cable que pasa por una caja **entra en ella**: la potencia llega por el lado que entra y **solo sigue por los hilos que fusiones**. Una caja **encima del cable** (a menos de 8 m) lo corta; una que solo está **cerca** (de 8 a 30 m, por ejemplo en la otra acera o la esquina) lo deja **pasar de largo** y sus hilos siguen derecho. Puedes cambiarlo con la casilla **Pasa de largo** en el cuadro del cable.

## La central (donde están las OLT)
En vez de poner cada OLT en el mapa, pones una **Central** (la **C**). En **Editar** eliges las **OLT del sistema** que están ahí (una o varias), con sus puertos PON y la potencia con la que salen. Así la central se une con sus ONU y esas OLT **ya no salen aparte** en el mapa.

Al abrir la central ves a la izquierda cada OLT con sus PON, en el medio el **ODF** (si lo usas: botón **＋ ODF**) y a la derecha los **cables que salen**, uno o muchos. Conectas el PON al frente del ODF y la parte de atrás al hilo del cable; el ODF resta 0.5 dB.

En la central el ODF se ve chico: solo sus puertos usados y uno libre (para seguir conectando arrastrando). Con **Abrir** ves todos sus puertos en cuadritos, cada uno con lo que entra por el frente (▶, el PON) y lo que sale por atrás (◀, el hilo del cable) y su potencia. Toca un puerto para conectarlo o desconectarlo eligiendo de la lista.

El ODF lleva el **código de colores** como los hilos: puerto 1 azul, 2 naranja, 3 verde… y se repite cada 12. Para conectar muchos de una vez usa **⇄ Parear**: sirve para los PON de la OLT, el frente o la parte de atrás del ODF y los hilos de los cables. Por ejemplo, PON 1 a 8 con el frente del ODF 1 a 8, y la parte de atrás del ODF 1 a 8 con los hilos 1 a 8 del cable. Antes de parear ves la lista con los colores de cada pareja. También puedes conectar el PON directo al hilo.

Los splitters y ODF del medio se **ordenan** con ▲ y ▼ en su título (por ejemplo, subir un splitter para tenerlo junto al PON).

Si en el sistema hay una sola OLT y una sola central, se unen solas.

## Las vistas del mapa
- **Lo montado**: lo que ya está en la calle. Lo que está en diseño no sale.
- **Todo**: lo montado y lo que está en diseño (con línea punteada).
- **Solo: un proyecto**: ese proyecto bien marcado, y lo montado **clarito de fondo**, porque el proyecto se conecta a esa red.

Si una NAP muestra un cable que no ves en el mapa, al lado dice por qué: **"en diseño, no se ve en esta vista"** o **"montado, no se ve en esta vista"**. Cambia la vista para verlo.

## Diseñar sin tocar la red montada
Lo que dibujas con la vista en **"Solo: un proyecto"** va a ese proyecto. Y aunque la vista esté en **"Lo montado"** o **"Todo"**, si el cable o la caja nueva **se conecta con algo de un proyecto en diseño** (a menos de 30 m de su caja o de la punta de su cable), se pone solo en ese proyecto.

Al guardar, debajo de **Proyecto** dice a dónde va: en azul **"Va al proyecto …"**, o en naranja **"⚠ Va a lo montado (tu red real)"**. Si es parte de un diseño, elige el proyecto ahí.

Cuando termines de montar en la calle, en **Proyectos** cambia el estado a **Montado**.
