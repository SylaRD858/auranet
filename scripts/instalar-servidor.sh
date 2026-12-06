#!/bin/bash
# Instala AuraNet en un servidor que ya tiene Node y Caddy (por ejemplo la maquina de AuraSport).
# No toca las otras apps: crea su propio usuario, servicio, puerto y sitio en Caddy.
# Uso: curl -fsSL https://raw.githubusercontent.com/SylaRD858/auranet/main/scripts/instalar-servidor.sh | sudo bash
# Solo caracteres ASCII en este archivo.
set -euo pipefail
exec > >(tee -a /var/log/auranet-instalar.log) 2>&1

REPO="${AURANET_REPO:-https://github.com/SylaRD858/auranet.git}"
DIR=/opt/auranet
DATA=/var/lib/auranet
PORT="${AURANET_PORT:-3300}"
ENVF=/etc/auranet.env

command -v node >/dev/null || { echo "Falta Node en esta maquina"; exit 1; }
command -v npm >/dev/null || { echo "Falta npm en esta maquina"; exit 1; }
command -v caddy >/dev/null || { echo "Falta Caddy en esta maquina"; exit 1; }
NODEV=$(node -p 'process.versions.node')
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' || { echo "Node $NODEV es viejo; hace falta 22.13 o mas nuevo"; exit 1; }
if ss -ltn | grep -q ":$PORT "; then
  systemctl is-active --quiet auranet || { echo "El puerto $PORT esta ocupado por otra app"; exit 1; }
fi

# 1) Paquetes pequenos
command -v git >/dev/null || { apt-get update -q; DEBIAN_FRONTEND=noninteractive apt-get install -y -q git; }
command -v sqlite3 >/dev/null || { apt-get update -q; DEBIAN_FRONTEND=noninteractive apt-get install -y -q sqlite3; }

# 2) Usuario, codigo y dependencias
id auranet >/dev/null 2>&1 || useradd -r -m -d $DATA -s /usr/sbin/nologin auranet
mkdir -p $DATA/respaldos
[ -d $DIR/.git ] || git clone --depth 1 "$REPO" $DIR
git config --system --add safe.directory $DIR || true
chown -R auranet:auranet $DIR $DATA
cd $DIR && sudo -u auranet -H npm ci --omit=dev --no-audit --no-fund --loglevel=error

# 3) Claves (se crean una sola vez)
if [ ! -f $ENVF ]; then
  echo "SESSION_SECRET=$(head -c 32 /dev/urandom | base64 | tr -d '/+=')" > $ENVF
  echo "SETUP_CODE=$(head -c 6 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 8)" >> $ENVF
  chmod 600 $ENVF
fi

# 4) Servicio propio con limite de memoria
cat > /etc/systemd/system/auranet.service <<EOF
[Unit]
Description=AuraNet
After=network.target

[Service]
User=auranet
WorkingDirectory=$DIR
EnvironmentFile=$ENVF
Environment=PORT=$PORT
Environment=DB_PATH=$DATA/auranet.db
Environment=TRUST_PROXY=1
Environment=NODE_ENV=production
Environment=TZ=America/Santo_Domingo
ExecStart=$(command -v node) --disable-warning=ExperimentalWarning --max-old-space-size=150 src/server.js
Restart=always
RestartSec=3
MemoryMax=200M

[Install]
WantedBy=multi-user.target
EOF

# 5) Actualizacion automatica desde GitHub y respaldos
cat > /usr/local/bin/auranet-actualizar <<'EOF'
#!/bin/bash
cd /opt/auranet || exit 1
ANTES=$(git rev-parse HEAD)
LOCK=$(sha1sum package-lock.json 2>/dev/null)
sudo -u auranet git fetch --depth 1 origin main -q && sudo -u auranet git reset --hard origin/main -q
DESPUES=$(git rev-parse HEAD)
if [ "$ANTES" != "$DESPUES" ]; then
  if [ "$LOCK" != "$(sha1sum package-lock.json 2>/dev/null)" ]; then
    sudo -u auranet -H npm ci --omit=dev --no-audit --no-fund --loglevel=error
  fi
  systemctl restart auranet
  echo "$(date -Is) actualizado a $DESPUES" >> /var/log/auranet-actualizar.log
fi
EOF
cat > /usr/local/bin/auranet-respaldo <<'EOF'
#!/bin/bash
DB=/var/lib/auranet/auranet.db
[ -f $DB ] || exit 0
sudo -u auranet sqlite3 $DB ".backup /var/lib/auranet/respaldos/auranet-$(date +%Y%m%d-%H).db"
find /var/lib/auranet/respaldos -name 'auranet-*.db' -mtime +7 -delete
EOF
chmod +x /usr/local/bin/auranet-actualizar /usr/local/bin/auranet-respaldo
# Esta maquina no tiene cron: se usan temporizadores de systemd
cat > /etc/systemd/system/auranet-actualizar.service <<'EOF'
[Unit]
Description=Actualizar AuraNet desde GitHub
[Service]
Type=oneshot
ExecStart=/usr/local/bin/auranet-actualizar
EOF
cat > /etc/systemd/system/auranet-actualizar.timer <<'EOF'
[Unit]
Description=Revisar actualizaciones de AuraNet cada 5 minutos
[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
[Install]
WantedBy=timers.target
EOF
cat > /etc/systemd/system/auranet-respaldo.service <<'EOF'
[Unit]
Description=Respaldo de la base de AuraNet
[Service]
Type=oneshot
ExecStart=/usr/local/bin/auranet-respaldo
EOF
cat > /etc/systemd/system/auranet-respaldo.timer <<'EOF'
[Unit]
Description=Respaldo de AuraNet cada hora
[Timer]
OnCalendar=*:17
Persistent=true
[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now auranet auranet-actualizar.timer auranet-respaldo.timer
sleep 3
curl -fsS http://127.0.0.1:$PORT/api/salud && echo

# 6) Sitio nuevo en Caddy (no toca los sitios que ya existen)
IP=$(curl -fsS https://ifconfig.me || curl -fsS https://api.ipify.org)
DOMINIO="${AURANET_DOMINIO:-auranet.$(echo $IP | tr '.' '-').sslip.io}"
CF=/etc/caddy/Caddyfile
if ! grep -q "^$DOMINIO" $CF; then
  cp $CF $CF.antes-auranet
  printf '\n%s {\n\treverse_proxy 127.0.0.1:%s\n}\n' "$DOMINIO" "$PORT" >> $CF
  if caddy validate --config $CF --adapter caddyfile >/dev/null 2>&1; then
    caddy reload --config $CF --adapter caddyfile || systemctl reload caddy
  else
    echo "La configuracion de Caddy no es valida; se restaura la anterior"
    cp $CF.antes-auranet $CF
    exit 1
  fi
fi

echo
echo "=============================================="
echo " AuraNet instalado"
echo " Direccion: https://$DOMINIO"
echo " Codigo de instalacion: $(grep SETUP_CODE $ENVF | cut -d= -f2)"
echo "=============================================="
