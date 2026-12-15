# Caja de fibra gráfica (NAP, mufa, OLT)

## Para qué
Eucar trabaja en la calle con el teléfono. Hoy las fusiones se anotan con formularios
(cable, hilo, cable, hilo). Quiere abrir la NAP/mufa y **ver la caja**: los cables que
pasan, sus hilos de colores, y conectar tocando, como lo hace con la mano.

## Lo que pidió (sus palabras resumidas)
- Los cables que pasan por encima o cerca de la caja se detectan solos; cada cable que
  pasa muestra el lado que **entra** y el que **sale**.
- Cada cable es un **cuadro con una línea de color por hilo** (código TIA, por tubos).
- Las fusiones se hacen **pareando**: toco un hilo y toco otro. Dos hilos por un lado,
  dos por otro, un hilo a un **splitter desbalanceado**, una rama al **splitter de la
  NAP** (abajo) y la otra al hilo por donde sigue la potencia.
- Si entra otro cable para seguir en otra dirección, parear fibra a fibra rápido.
- Los hilos con potencia **parpadean**; los que no tienen, se quedan lisos.

## Objetivos / no objetivos
- Sí: cortar un hilo en una caja y que la potencia de más adelante reste ese corte.
- Sí: splitters como piezas dentro de la caja (entrada + salidas), balanceados y
  desbalanceados, varios por caja.
- Sí: pareo en lote (desde hilo X del cable A al hilo Y del cable B, cuántos).
- No: cambiar el dibujo de cables en el mapa ni el cálculo de pérdidas por km.
- Anti-objetivo: romper las fusiones ya guardadas o la potencia que hoy ya se ve bien.

## Enfoques considerados
1. **Cuadros + puntas tocables (elegido).** Pantalla completa sobre el mapa; cada
   extremo de cable es un cuadro con sus hilos; splitters en el centro; el splitter de
   la NAP abajo con sus puertos y clientes. Toque-toque crea la fusión. Funciona igual en
   teléfono y PC, sin arrastrar (arrastrar en teléfono choca con el desplazamiento).
2. Arrastrar líneas de un hilo a otro: más "natural" en PC, malo en teléfono.
3. Seguir con formularios pero con mejor aspecto: no es lo que pidió.

## Cómo se construye (decisiones mías)
- **Lados del cable en una caja:** posición de la caja a lo largo del cable. Si está a
  menos de 15 m de una punta, el cable termina ahí (un solo extremo); si no, tiene lado
  `ini` (hacia el comienzo del dibujo) y `fin`. Cada lado se nombra por el siguiente
  elemento en esa dirección ("hacia NAP-05") y el que trae potencia dice "entra".
- **Detección:** cables a ≤ 30 m de la caja (distancia a la línea, no solo a los
  vértices), más cualquier cable que ya tenga fusiones ahí.
- **Fusiones:** columnas nuevas `lado_a`, `lado_b` en `fibra_fusiones`. Una punta es
  un hilo de cable con lado (`cable>0`), una salida PON (`cable=0` en OLT), la entrada
  del splitter de la NAP (`cable=0` en NAP) o un puerto de un splitter de la caja
  (`cable=-id`, `hilo=0` entrada, `1..n` salidas). Cada punta tiene una sola fusión.
- **Splitters de caja:** tabla nueva `fibra_splitters (id, elemento_id, tipo, nombre)`.
  Tipo `1xN` o `10/90` (salida 1 = rama chica, salida 2 = rama grande).
- **Potencia:** la luz viaja por un hilo en una dirección; en cada caja donde ese hilo
  tiene fusión con lado explícito, se **corta** y sigue solo por las fusiones (pérdida
  0.1 dB por fusión + la del splitter). Fusiones viejas (sin lado) se comportan como
  antes: no cortan.
- **Pareo en lote:** botón en cada cuadro: otro extremo, desde qué hilo y cuántos;
  salta hilos ya ocupados con error claro.
- El cuadro flotante actual sigue, con un botón grande "Abrir caja".

## Lo que queda al constructor
Colores, tamaños y orden de los cuadros; tubos plegables en cables de muchos hilos.
