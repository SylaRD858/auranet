#!/bin/bash
# Servidor VPN (OpenVPN) para conectar los MikroTik con AuraNet. Sirve para RouterOS 6 y 7.
# Cada router recibe una IP fija 10.99.0.X. No toca las otras apps.
# Uso: sudo bash instalar-vpn.sh            (instala, sin abrir puertos)
#      sudo ABRIR_PUERTO=1 bash instalar-vpn.sh   (ademas abre TCP 1194 en el firewall de la maquina)
# Solo caracteres ASCII en este archivo.
set -euo pipefail
exec > >(tee -a /var/log/auranet-vpn.log) 2>&1

PUERTO=1194
D=/etc/openvpn/server/auranet
ENVF=/etc/auranet.env

DEBIAN_FRONTEND=noninteractive apt-get install -y -q openvpn openssl >/dev/null || { apt-get update -q; DEBIAN_FRONTEND=noninteractive apt-get install -y -q openvpn openssl; }
mkdir -p $D/ccd
chmod 700 $D

# 1) Certificados propios (una sola vez)
cd $D
if [ ! -f ca.crt ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -subj "/CN=AuraNet CA" -keyout ca.key -out ca.crt 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -subj "/CN=auranet-vpn" -keyout server.key -out server.csr 2>/dev/null
  printf 'basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n' > ext.cnf
  openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 7300 -extfile ext.cnf -out server.crt 2>/dev/null
  openssl dhparam -dsaparam -out dh.pem 2048 2>/dev/null
  rm -f server.csr ext.cnf
  chmod 600 *.key
fi
touch $D/usuarios
chmod 600 $D/usuarios

# 2) Configuracion (cifrado compatible con RouterOS 6: AES-CBC + SHA1, solo TCP)
cat > /etc/openvpn/server/auranet.conf <<EOF
port $PUERTO
proto tcp-server
dev tun-auranet
dev-type tun
topology subnet
server 10.99.0.0 255.255.255.0 nopool
ca $D/ca.crt
cert $D/server.crt
key $D/server.key
dh $D/dh.pem
cipher AES-256-CBC
data-ciphers AES-256-CBC:AES-128-CBC:AES-256-GCM:AES-128-GCM
auth SHA1
tls-cipher DEFAULT:@SECLEVEL=0
tls-version-min 1.0
verify-client-cert none
username-as-common-name
script-security 2
auth-user-pass-verify /usr/local/sbin/auranet-vpn-auth via-file
client-config-dir $D/ccd
ccd-exclusive
keepalive 10 60
persist-key
persist-tun
status /run/openvpn-server/status-auranet.log 10
status-version 2
verb 3
EOF

# 3) Verificacion de usuario y clave de cada router
cat > /usr/local/sbin/auranet-vpn-auth <<'EOF'
#!/bin/bash
# $1 = archivo con usuario (linea 1) y clave (linea 2)
U=$(sed -n 1p "$1"); P=$(sed -n 2p "$1")
[[ "$U" =~ ^(e[0-9]{1,6})?r[0-9]{1,6}(x[0-9]{1,3})?$ ]] || exit 1
L=$(grep "^$U " /etc/openvpn/server/auranet/usuarios) || exit 1
SAL=$(echo "$L" | cut -d' ' -f2); H=$(echo "$L" | cut -d' ' -f3)
[ "$(printf '%s%s' "$SAL" "$P" | sha256sum | cut -d' ' -f1)" = "$H" ] && exit 0
exit 1
EOF
chmod 755 /usr/local/sbin/auranet-vpn-auth

# 4) Ayudante que usa AuraNet (con sudo, solo este programa)
cat > /usr/local/sbin/auranet-vpn <<'EOF'
#!/bin/bash
# auranet-vpn agregar USUARIO IP   (la clave llega por la entrada estandar)
# auranet-vpn quitar USUARIO
# auranet-vpn estado
set -euo pipefail
D=/etc/openvpn/server/auranet
case "${1:-}" in
  agregar)
    U="$2"; IP="$3"
    [[ "$U" =~ ^(e[0-9]{1,6})?r[0-9]{1,6}(x[0-9]{1,3})?$ ]] || { echo "usuario invalido" >&2; exit 2; }
    [[ "$IP" =~ ^10\.99\.0\.([0-9]{1,3})$ ]] && [ "${BASH_REMATCH[1]}" -ge 2 ] && [ "${BASH_REMATCH[1]}" -le 249 ] || { echo "ip invalida" >&2; exit 2; }
    read -r P
    [[ "$P" =~ ^[A-Za-z0-9]{12,64}$ ]] || { echo "clave invalida" >&2; exit 2; }
    SAL=$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
    H=$(printf '%s%s' "$SAL" "$P" | sha256sum | cut -d' ' -f1)
    { grep -v "^$U " $D/usuarios || true; echo "$U $SAL $H"; } > $D/usuarios.nuevo
    mv $D/usuarios.nuevo $D/usuarios; chmod 600 $D/usuarios
    echo "ifconfig-push $IP 255.255.255.0" > $D/ccd/$U
    echo ok ;;
  quitar)
    U="$2"
    [[ "$U" =~ ^(e[0-9]{1,6})?r[0-9]{1,6}(x[0-9]{1,3})?$ ]] || { echo "usuario invalido" >&2; exit 2; }
    { grep -v "^$U " $D/usuarios || true; } > $D/usuarios.nuevo
    mv $D/usuarios.nuevo $D/usuarios; chmod 600 $D/usuarios
    rm -f $D/ccd/$U
    echo ok ;;
  estado)
    F=/run/openvpn-server/status-auranet.log
    [ -f $F ] || exit 0
    awk -F, '$1=="CLIENT_LIST" && $2!="UNDEF" {print $2, $4, $9}' $F ;;
  *) echo "uso: auranet-vpn agregar|quitar|estado" >&2; exit 2 ;;
esac
EOF
chmod 755 /usr/local/sbin/auranet-vpn
echo 'auranet ALL=(root) NOPASSWD: /usr/local/sbin/auranet-vpn' > /etc/sudoers.d/auranet-vpn
chmod 440 /etc/sudoers.d/auranet-vpn
visudo -cf /etc/sudoers.d/auranet-vpn >/dev/null || { rm -f /etc/sudoers.d/auranet-vpn; echo "sudoers invalido"; exit 1; }

# 5) Arrancar la VPN
systemctl enable openvpn-server@auranet
systemctl restart openvpn-server@auranet || true
sleep 3
if ! systemctl is-active --quiet openvpn-server@auranet; then
  journalctl -u openvpn-server@auranet -n 8 --no-pager -o cat
  echo "La VPN no arranco"; exit 1
fi
echo "VPN activa"

# 6) Avisar a AuraNet la direccion del servidor
IP=$(curl -fsS https://ifconfig.me || curl -fsS https://api.ipify.org)
grep -q '^VPN_SERVIDOR=' $ENVF && sed -i "s/^VPN_SERVIDOR=.*/VPN_SERVIDOR=$IP/" $ENVF || echo "VPN_SERVIDOR=$IP" >> $ENVF
grep -q '^VPN_PUERTO=' $ENVF || echo "VPN_PUERTO=$PUERTO" >> $ENVF
systemctl restart auranet

# 7) Firewall de la maquina (solo si se pide)
if [ "${ABRIR_PUERTO:-0}" = "1" ]; then
  if ! iptables -C INPUT -p tcp -m state --state NEW --dport $PUERTO -j ACCEPT 2>/dev/null; then
    N=$(iptables -L INPUT --line-numbers -n | awk '$2=="REJECT" {print $1; exit}')
    if [ -n "$N" ]; then iptables -I INPUT "$N" -p tcp -m state --state NEW --dport $PUERTO -j ACCEPT
    else iptables -A INPUT -p tcp -m state --state NEW --dport $PUERTO -j ACCEPT; fi
  fi
  if command -v netfilter-persistent >/dev/null; then netfilter-persistent save >/dev/null 2>&1; elif [ -d /etc/iptables ]; then iptables-save > /etc/iptables/rules.v4; fi
  echo "Puerto TCP $PUERTO abierto en la maquina"
fi

echo "VPN lista: $IP:$PUERTO (TCP)"
