# AuraNet: gestión de mi red (versión 0.1)

Sistema para manejar clientes, planes, pagos y cortes PPPoE en los MikroTik. Equipo y clientes entran por la misma página.

## Qué trae esta versión

- **Un solo portal.** El administrador, el equipo y los clientes entran en `/login`. El sistema reconoce quién es cada uno.
- **Roles con permisos.** A cada miembro del equipo le aparece solo lo que su rol permite: el menú, los botones de cada página y las tarjetas del inicio. Si alguien escribe a mano la dirección de una página sin permiso, el sistema la bloquea (también en las acciones, no solo en lo que se ve).
  - Roles iniciales: Administrador (todo), Finanzas, Técnico y Secretaria. Se editan en *Roles y permisos*.
- **Clientes**: ficha completa, búsqueda, filtros (activos, suspendidos, morosos, retirados) y clave del portal.
- **Activar y suspender** desde la lista o la ficha. *Forzar activación* quita cualquier corte que haya en el router, también los que dejó WispHub (usuario deshabilitado, perfil cambiado o IP en una lista de morosos).
- **Tres formas de corte** por router: address-list, deshabilitar el usuario PPPoE o cambiarlo a un perfil de corte.
- **Facturación por zonas**: cada router tiene una o varias zonas y cada zona tiene su método de facturación (día en que se genera la factura, día de corte y con cuántas facturas pendientes se suspende). Un cliente puede tener un método propio. Las facturas se generan solas en el día de cada método (se enciende en Facturación) o a mano por zona.
- **Pagos**: se aplican a las facturas más viejas primero; lo que sobra queda como saldo a favor. Recibo imprimible, anulación y reconexión automática al pagar.
- **Corte automático** de morosos según los días de gracia. Viene **apagado**; se enciende en Configuración.
- **Reportes**: ingresos por mes, por método de pago y por quien cobró.
- **Historial** de todo lo que hace cada usuario.
- **Portal del cliente**: estado del servicio, su plan, sus pagos y cambio de contraseña.
- **Modo simulación** por router: permite probar todo sin tocar la red.
- **Ancho de banda.** Cada minuto lee cada MikroTik conectado: el tráfico de cada cliente PPPoE, las interfaces del router (WAN, LAN, VLAN), la CPU, la memoria y quién está conectado.
  - Gráficas de 24 horas, 7 días, 30 días y 12 meses, para toda la red, por router, por interfaz y **por cliente**.
  - En la ficha del cliente: velocidad **en vivo** (cada 2 segundos), consumo de hoy y del mes, pico y cuánto usa de su plan, más el historial de conexiones con IP, MAC y caídas.
  - Ranking de los clientes que más consumen.
  - Se guarda por minuto (3 días), por hora (400 días) y por día (siempre).
- **Estadísticas generales**: clientes nuevos y retirados por mes, cortes, ingresos, clientes por plan, zona y router, y los clientes que más se desconectan.
- El **portal del cliente** también le muestra su consumo.

## Probarlo en tu PC

Necesitas Node.js 20 o más nuevo.

```bash
npm install
npm run demo     # datos de prueba (opcional)
npm start        # abre http://localhost:3000
```

Usuarios de prueba (solo con `npm run demo`): `admin/admin123`, `finanzas/finanzas123`, `tecnico/tecnico123`, `secretaria/secretaria123`.
Para entrar como cliente: usuario = cédula, clave = cédula.

Sin `npm run demo` el sistema no trae ningún usuario: la primera vez abre **/instalar** para que crees el administrador.

## Conectar un MikroTik por VPN (recomendado)

Funciona igual que en WispHub: en **Routers → Agregar router** eliges "VPN" y el sistema te da un código. Lo pegas en la terminal de Winbox y listo.
- La VPN es OpenVPN por TCP 1194, que funciona en RouterOS 6 y 7. Cada router recibe una IP fija 10.99.0.X.
- No hace falta que el router tenga IP pública ni abrir puertos en el router.
- El servidor VPN se instala una vez con `sudo ABRIR_PUERTO=1 bash scripts/instalar-vpn.sh`. Además hay que abrir **TCP 1194** en la lista de seguridad de Oracle.

## Conectar un MikroTik con IP pública directa

1. En el router, crea un usuario solo para el sistema:
   ```
   /user group add name=sistema policy=read,write,api,!ftp,!ssh,!telnet,!winbox,!web,!policy
   /user add name=auranet group=sistema password=UNA_CLAVE_FUERTE
   /ip service set api address=IP_DEL_SERVIDOR/32 disabled=no
   ```
2. En *Routers MikroTik*, agrégalo con modo simulación encendido. Pulsa **Probar**.
3. Si la prueba conecta, apaga la simulación.
4. Los planes deben usar el **nombre exacto del perfil PPPoE** que tienes en el router (por ejemplo `PLAN-10M`).

Si eliges cortar por **address-list**, el router necesita una regla de firewall que bloquee o redirija la lista (por defecto `morosos`). Puedes seguir usando la que dejó WispHub si la lista tiene el mismo nombre.

## En el servidor (Oracle, junto a AuraSport)

Instalación, una sola vez:
```bash
curl -fsSL https://raw.githubusercontent.com/SylaRD858/auranet/main/scripts/instalar-servidor.sh | sudo bash
```
- Corre como servicio `auranet` en el puerto 3300, detrás de Caddy, con su propia dirección `auranet.<ip>.sslip.io`.
- **Se actualiza solo**: cada 5 minutos revisa GitHub; si hay cambios, los baja y se reinicia.
- Respaldo de la base cada hora (con temporizadores de systemd) en `/var/lib/auranet/respaldos` (guarda 7 días).
- Las claves están en `/etc/auranet.env`. El código para /instalar se ve con `sudo grep SETUP_CODE /etc/auranet.env`.
- Ver si está vivo: `systemctl status auranet` · Registro: `journalctl -u auranet -n 50`.

El servidor tiene que poder llegar a la API de tus MikroTik. Lo más seguro es una VPN (WireGuard) entre Oracle y tus routers, en lugar de abrir el puerto 8728 a internet.

## Estructura

```
src/server.js      rutas y control de acceso
src/permisos.js    lista de permisos y menú (agregar un permiso nuevo = una línea aquí)
src/mikrotik.js    comandos al MikroTik por la API
src/servicios.js   activar, suspender, pagos, corte automático
src/db.js          base de datos SQLite
views/             páginas
```

## Próximas fases

Averías y tickets, inventario de equipos, mapa de clientes, OLT Hioso y antenas Ubiquiti, mensajes por WhatsApp y SMS, facturas con NCF y página de aviso de corte.
