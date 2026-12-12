# Recuperar AuraNet si se pierde el servidor

Qué hay guardado y dónde:

| Qué | Dónde | Cada cuánto |
|---|---|---|
| El programa (todo el código) | GitHub: `SylaRD858/auranet` | Con cada cambio |
| Base de datos completa: clientes, planes, facturas, pagos, tickets, usuarios, antenas, ajustes y claves de la VPN de los routers | Google Drive, carpeta **AuraNet · copias de seguridad** (archivos `auranet-…db.gz`) | Cada 6 horas (3, 9, 15 y 21 h) |
| Configuración de cada router (IP, colas, PPPoE, firewall, DHCP…) | La misma carpeta (archivos `auranet-…-routers.json.gz`) | Cada noche a las 3 a. m. |

Lo único que no se guarda en la copia son las claves propias del servidor (sesiones, certificado de la VPN). No hace falta: se crean nuevas al instalar.

## Antes de que pase: IP pública reservada

Los routers entran a AuraNet por la VPN apuntando a la **IP pública** del servidor. Si esa IP es **reservada** en Oracle, una máquina nueva puede usar la misma y los routers se conectan solos.

Oracle Cloud → **Networking → Virtual cloud networks →** la red de la máquina → **Subnets →** la subred → **IP administration** (o en la máquina: **Attached VNICs → IPv4 addresses**). En la IP pública: menú **⋯ → Reserve IP address**. La IP no cambia y es gratis.

## Si el servidor se perdió

1. **Máquina nueva** en Oracle (Always Free, Ubuntu), en la misma red. En **Security list** abre los puertos 80 y 443 (web) y **TCP 1194** (VPN).
2. **Asigna la IP reservada:** en la VNIC de la máquina nueva, quita la IP pública temporal y asigna la reservada.
3. **Instala Node 22.13+ y Caddy**, y luego:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/SylaRD858/auranet/main/scripts/instalar-servidor.sh | sudo bash
   curl -fsSL https://raw.githubusercontent.com/SylaRD858/auranet/main/scripts/instalar-vpn.sh -o instalar-vpn.sh && sudo bash instalar-vpn.sh
   ```
4. **Baja la copia más reciente** de Google Drive (`auranet-…db.gz`, la de fecha más nueva) y súbela al servidor, por ejemplo:
   ```bash
   scp auranet-2026-12-11_09-00.db.gz ubuntu@IP:/tmp/
   ```
5. **Restaura:**
   ```bash
   curl -fsSL https://raw.githubusercontent.com/SylaRD858/auranet/main/scripts/restaurar.sh -o restaurar.sh
   sudo bash restaurar.sh /tmp/auranet-2026-12-11_09-00.db.gz
   ```
   El script revisa que la copia esté sana antes de tocar nada, guarda la base que hubiera y arranca AuraNet.
6. **Listo.** Entra con tus usuarios de siempre. Al arrancar, AuraNet vuelve a dar de alta en la VPN a todos los routers con sus claves, y si la IP es la misma, en uno o dos minutos aparecen conectados.

Si la IP **no** es la misma (no estaba reservada), en cada router hay que pegar otra vez el código de conexión. Está en AuraNet, en **Routers**, botón **Código** de cada router.

## Qué se puede perder

- Lo hecho después de la última copia: como mucho **6 horas** (pagos o tickets de ese rato).
- Los teléfonos tienen que volver a activar las notificaciones push.

## Empresas

Cada empresa (por ejemplo SmarTinez) tiene su propia base de datos. En cada copia se guarda un archivo aparte por empresa:
`auranet-FECHA-empresaN.db.gz`, junto al de la principal (`auranet-FECHA.db.gz`).

Para restaurar, descarga de Drive **la principal y los de cada empresa de la misma fecha**, ponlos en la misma carpeta
y corre `restaurar.sh` con el de la principal: el script pone también los de las empresas.
