---
titulo: Grabar un recorrido con el GPS
resumen: Trazar el cable caminando o en el vehículo.
grupo: Fibra (FTTH)
para: tecnicos
rutas: /mapa
orden: 2
---
En el panel de Fibra toca **Grabar recorrido con el GPS**. Dale permiso de ubicación al sistema en el celular.

1. Camina o maneja por donde va el cable. La línea roja se va trazando sola. Solo se guardan los puntos con buena señal de GPS.
2. Al pasar por un poste, una reserva, una mufa o una NAP, toca **Marcar aquí** y elige qué es.
3. **Pausar** si te desvías. **Seguir** para continuar.
4. **Terminar**: eliges el tipo de fibra y se guarda el cable con todo lo que marcaste.

> La pantalla se queda encendida mientras grabas. Hazlo al aire libre: bajo techo el GPS no es preciso.

## El GPS antes de grabar

Al abrir el mapa sale siempre tu ubicación: un **punto azul**, con un círculo que muestra qué tan preciso está el GPS. Así el GPS ya está listo cuando vas a grabar.

Al tocar **Grabar**, el sistema espera a que el GPS esté preciso y quieto antes de poner el primer punto. Mientras tanto, la barra dice «Esperando que el GPS se quede quieto…»: quédate en el punto de inicio unos segundos. Así no se graban los saltos que da el GPS al calibrarse. Durante el recorrido también se ignoran los saltos imposibles.

## Buscar un corte: cuántos metros hay hasta donde tocas

Toca un cable en el mapa. En su ventanita sale un **punto rojo** donde tocaste, con los metros **desde el inicio** y **hasta el final** del cable, siguiendo su recorrido. Si tienes el GPS encendido y estás cerca del cable (a menos de 300 m), también sale **cuánto llevas desde el inicio** y **cuánto te falta hasta el punto rojo**, y hacia qué lado caminar. Si el cable tiene puestos sus metros reales (con reservas), la cuenta usa esos metros y no solo la línea del mapa. Así puedes comparar con la distancia que marca la OTDR o el localizador.

## Buscar el corte con la OTDR

Toca el cable y luego **Buscar corte (OTDR)**:

1. Elige en qué punta está conectada la OTDR. Si una punta está en la central (OLT), ya sale marcada.
2. Sube una **foto de la pantalla de la OTDR**. El sistema la lee con la IA (Gemini) y pone la distancia del corte. También te muestra los eventos que leyó, por si quieres usar otro. Si no tienes foto, escribe los km a mano.
3. Toca **Marcar en el mapa**. Sale un punto rojo sobre el recorrido del cable, con un círculo de unos metros para buscar antes y después, y el botón **Cómo llegar**.

Revisa que el número sea el mismo de la pantalla antes de salir. Si la OTDR marca más de lo que mide el cable, el aviso te dice que el corte puede estar en el cable que sigue.
