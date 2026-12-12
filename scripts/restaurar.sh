#!/bin/bash
# Restaura AuraNet desde una copia de seguridad (archivo auranet-AAAA-MM-DD_HH-MM.db.gz de Google Drive).
# Antes: instalar-servidor.sh y, si se usan routers por VPN, instalar-vpn.sh (ver RECUPERACION.md).
# Uso: sudo bash restaurar.sh /ruta/auranet-2026-12-11_03-00.db.gz
# Solo caracteres ASCII en este archivo.
set -euo pipefail
exec > >(tee -a /var/log/auranet-restaurar.log) 2>&1

COPIA="${1:-}"
DATA="${AURANET_DATA:-/var/lib/auranet}"
DB=$DATA/auranet.db

[ "$(id -u)" = 0 ] || { echo "Corre este script con sudo"; exit 1; }
[ -n "$COPIA" ] && [ -f "$COPIA" ] || { echo "Uso: sudo bash restaurar.sh /ruta/auranet-....db.gz"; exit 1; }
systemctl cat auranet >/dev/null 2>&1 || { echo "AuraNet no esta instalado: corre primero instalar-servidor.sh"; exit 1; }
command -v sqlite3 >/dev/null || { apt-get update -q; DEBIAN_FRONTEND=noninteractive apt-get install -y -q sqlite3; }

# 1) Probar la copia antes de tocar nada
TMP=$(mktemp /tmp/auranet-restaurar-XXXXXX.db)
trap 'rm -f "$TMP"' EXIT
case "$COPIA" in
  *.gz) gunzip -c "$COPIA" > "$TMP" ;;
  *) cp "$COPIA" "$TMP" ;;
esac
OK=$(sqlite3 "$TMP" 'PRAGMA integrity_check;' 2>&1 | head -1)
[ "$OK" = "ok" ] || { echo "La copia esta danada: $OK"; exit 1; }
CLIENTES=$(sqlite3 "$TMP" 'SELECT COUNT(*) FROM clientes;')
ROUTERS=$(sqlite3 "$TMP" 'SELECT COUNT(*) FROM routers;')
echo "Copia buena: $CLIENTES clientes, $ROUTERS routers"

# 2) Guardar la base actual por si acaso y poner la copia
systemctl stop auranet
if [ -f "$DB" ]; then
  cp "$DB" "$DB.antes-de-restaurar-$(date +%Y%m%d-%H%M%S)"
  echo "La base anterior quedo guardada junto a la nueva (.antes-de-restaurar-...)"
fi
rm -f "$DB-wal" "$DB-shm"
cp "$TMP" "$DB"
chown auranet:auranet "$DB"
chmod 600 "$DB"

# 2b) Empresas: cada una tiene su base aparte (auranet-FECHA-empresaN.db.gz junto a la principal).
#     Se ponen con el nombre de archivo que la base principal tiene registrado para cada empresa.
BASE="${COPIA%.db.gz}"; BASE="${BASE%.db}"
for ID in $(sqlite3 "$DB" "SELECT id FROM empresas" 2>/dev/null || true); do
  ARCH=$(sqlite3 "$DB" "SELECT archivo FROM empresas WHERE id = $ID")
  CE="${BASE}-empresa${ID}.db.gz"
  if [ -f "$CE" ]; then
    [ -f "$DATA/$ARCH" ] && cp "$DATA/$ARCH" "$DATA/$ARCH.antes-de-restaurar-$(date +%Y%m%d-%H%M%S)"
    rm -f "$DATA/$ARCH-wal" "$DATA/$ARCH-shm"
    gunzip -c "$CE" > "$DATA/$ARCH"; chown auranet:auranet "$DATA/$ARCH"; chmod 600 "$DATA/$ARCH"
    echo "Empresa $ID restaurada ($ARCH)"
  else
    echo "OJO: no encontre la copia de la empresa $ID ($CE). Descargala de Drive y pon el archivo en la misma carpeta."
  fi
done

# 3) Arrancar. Al iniciar, AuraNet vuelve a dar de alta en la VPN a todos los routers con sus claves.
systemctl start auranet
sleep 4
PORT=$(systemctl show auranet -p Environment | tr ' ' '\n' | grep '^PORT=' | cut -d= -f2)
curl -fsS "http://127.0.0.1:${PORT:-3300}/api/salud" && echo
echo
echo "=============================================="
echo " AuraNet restaurado: $CLIENTES clientes, $ROUTERS routers"
echo " Si la IP publica del servidor es la misma de antes, los routers"
echo " se conectan solos a la VPN en uno o dos minutos."
echo "=============================================="
