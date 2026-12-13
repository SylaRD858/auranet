#!/bin/bash
# Una sola vez en servidores ya instalados: la VPN acepta los usuarios de routers de empresas (e3r1) y repetidos (r1x2).
# Uso: sudo bash /opt/auranet/scripts/arreglar-vpn-usuarios.sh
set -e
for f in /usr/local/sbin/auranet-vpn /usr/local/sbin/auranet-vpn-auth; do
  python3 - "$f" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
s = s.replace('^r[0-9]{1,6}$', '^(e[0-9]{1,6})?r[0-9]{1,6}(x[0-9]{1,3})?$')
open(p, 'w').write(s)
PY
done
grep -c 'e\[0-9\]{1,6})?r' /usr/local/sbin/auranet-vpn /usr/local/sbin/auranet-vpn-auth
systemctl restart auranet
echo "VPN arreglada"
