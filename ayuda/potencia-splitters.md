---
titulo: Potencia, OLT y splitters
resumen: Cómo calcula el sistema la potencia que llega a cada NAP.
grupo: Fibra (FTTH)
para: tecnicos, admin
rutas: /mapa
orden: 3
---
1. Pon tu **OLT** en el mapa con la **potencia con la que sale** cada PON (ej.: +5 dBm).
2. En **Salidas de los PON**, conecta cada puerto al hilo del cable que sale.
3. En las **mufas**, anota las fusiones. Si pasan por un splitter, elígelo: balanceado (1x2 a 1x64) o **desbalanceado** 1x2 (10/90, 20/80…). En un desbalanceado son dos fusiones, una por cada rama.
4. En cada **NAP**, elige el **hilo que entra** a su splitter.

El sistema va restando lo que pierde la fibra por distancia, cada fusión y cada splitter, y te dice cuánto **llega** a cada NAP y cuánto **sale** a sus puertos:
- **verde**: −24 dBm o mejor,
- **naranja**: hasta −27,
- **rojo**: llega mal.

> Es una estimación con pérdidas típicas. Si al medir en la calle ves otra cosa, revisa las fusiones o el tipo de fibra.
