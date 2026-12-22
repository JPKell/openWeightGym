#!/bin/sh
# Serve the control node's console over HTTPS on the home network, with no outside service,
# so browsers give its pages the microphone. Run it on compute, from anywhere:
#
#   scripts/front-https.sh
#
# A home certificate authority (CA) on compute signs a certificate for the control node.
# nginx there answers https://front.home.arpa and passes it to the console on 127.0.0.1:8440.
# The CA's key never leaves compute: whoever holds it can make certificates every trusting
# device accepts, though only for *.home.arpa and LAN addresses. Each phone and computer
# must trust CA_DIR/home-ca.crt once; the script says how when it ends.
#
# Once HTTPS answers, the console stops listening on the LAN in plain HTTP and its sign-in
# cookie travels only over HTTPS (KEEP_HTTP=1 leaves the console as it is). Run the script
# again before the certificate runs out: it signs a new one 30 days ahead and reloads nginx.
# It needs sudo without a password on the control node.
set -eu

FRONT="${FRONT:-192.168.1.10}"            # the control node, as ssh reaches it
IP="${IP:-$FRONT}"                       # its LAN address; reserve it in the router so it never moves
NAME="${NAME:-front.home.arpa}"          # the name the router's DNS gives that address
LAN="${LAN:-192.168.1.0/255.255.255.0}"   # the addresses the CA may sign for, beside *.home.arpa
WHERE="${WHERE:-weightroom}"             # the console's folder there, under the home folder
CA_DIR="${CA_DIR:-$HOME/ca}"
case "$NAME" in *.home.arpa) ;; *) echo 'NAME must end in .home.arpa: the CA may sign nothing else'; exit 2;; esac
case "$WHERE" in *[!a-zA-Z0-9_/-]*|/*|*..*) echo 'WHERE must be a simple relative folder'; exit 2;; esac

mkdir -p "$CA_DIR"
cd "$CA_DIR"
umask 077
if [ ! -f home-ca.key ]; then
  echo "Making the home CA in $CA_DIR"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout home-ca.key -out home-ca.crt -days 3650 -subj "/CN=Home LAN CA" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -addext "nameConstraints=critical,permitted;DNS:home.arpa,permitted;IP:$LAN"
fi
# 825 days is the longest Apple devices accept from a CA someone added themselves.
if ! openssl x509 -in "$NAME.crt" -noout -checkend 2592000 >/dev/null 2>&1; then
  echo "Signing a certificate for $NAME and $IP"
  printf 'subjectAltName=DNS:%s,IP:%s\nextendedKeyUsage=serverAuth\n' "$NAME" "$IP" > "$NAME.ext"
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout "$NAME.key" -out "$NAME.csr" -subj "/CN=$NAME"
  openssl x509 -req -in "$NAME.csr" -CA home-ca.crt -CAkey home-ca.key -CAcreateserial \
    -out "$NAME.crt" -days 825 -extfile "$NAME.ext"
  rm "$NAME.csr" "$NAME.ext"
fi

echo "Putting nginx and the certificate on $FRONT"
ssh "$FRONT" 'dpkg -s nginx >/dev/null 2>&1 || { sudo apt-get update && sudo apt-get install -y nginx; }
              sudo install -d -m 700 /etc/nginx/tls'
ssh "$FRONT" "sudo sh -c 'umask 077; cat > /etc/nginx/tls/$NAME.key'" < "$NAME.key"
ssh "$FRONT" "sudo sh -c 'cat > /etc/nginx/tls/$NAME.crt'" < "$NAME.crt"
# A browser keeps at most six HTTP/1.1 connections to one site, and every open console tab holds a live
# stream on one of them, so a sixth tab can wait for another to close (QA-044). HTTP/2 shares one connection.
# nginx 1.25.1 moved it from the listen line to its own directive; older releases take the listen flag.
VERSION=$(ssh "$FRONT" 'sudo nginx -v 2>&1' | sed -n 's|.*nginx/\([0-9][0-9.]*\).*|\1|p')
if [ -n "$VERSION" ] && [ "$(printf '%s\n%s\n' 1.25.1 "$VERSION" | sort -V | head -n 1)" = 1.25.1 ]; then
  LISTEN="listen $IP:443 ssl;"; HTTP2="http2 on;"
else
  LISTEN="listen $IP:443 ssl http2;"; HTTP2=""
fi
# A site that fails nginx's check is taken out again, so a later restart or reboot still starts nginx.
ssh "$FRONT" "sudo tee /etc/nginx/sites-available/front-tls >/dev/null
              sudo ln -sf ../sites-available/front-tls /etc/nginx/sites-enabled/front-tls
              sudo nginx -t || { sudo rm /etc/nginx/sites-enabled/front-tls; exit 1; }
              sudo systemctl reload-or-restart nginx" <<EOF
# Written by scripts/front-https.sh on compute. Run that again rather than editing this.
server {
    $LISTEN   # the LAN address only: Tailscale Serve holds 443 on its own address
    $HTTP2
    server_name $NAME;
    ssl_certificate     /etc/nginx/tls/$NAME.crt;
    ssl_certificate_key /etc/nginx/tls/$NAME.key;
    client_max_body_size 200m;   # audio and image uploads; nginx allows 1m by default

    location / {
        proxy_pass http://127.0.0.1:8440;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;                   # the console compares a form's Origin with Host
        proxy_set_header X-Forwarded-For \$remote_addr; # uvicorn believes these from 127.0.0.1 only,
        proxy_set_header X-Forwarded-Proto https;       # so the console logs the real address
        proxy_buffering off;                            # streamed chat answers
        proxy_read_timeout 1h;
    }
}
EOF

echo "Checking https://$NAME from here"
PROTOCOL=$(curl -fsS -o /dev/null -w '%{http_version}' --cacert home-ca.crt --resolve "$NAME:443:$IP" "https://$NAME/")
case "$PROTOCOL" in 2*) echo "HTTPS answers over HTTP/2";;
  *) echo "HTTPS answers over HTTP/$PROTOCOL: this curl may lack HTTP/2; check a browser's protocol column";; esac

if [ "${KEEP_HTTP:-0}" != 1 ]; then
  ssh "$FRONT" "$WHERE/.venv/bin/python - $WHERE/settings/weightroom.toml" <<'EOF'
# Only host and secure change, wherever they live (the TOML or its .env); checked against the settings as they were.
import pathlib, subprocess, sys
path = pathlib.Path(sys.argv[1])
sys.path.insert(0, str(path.resolve().parent.parent))
from loadcoach.suite_settings import read_file
from weightroom.settings_file import save_settings, set_toml_value
before = read_file(path)
text = set_toml_value(set_toml_value(path.read_text(), "host", "127.0.0.1"), "secure", True)
if before.get("host") != "127.0.0.1" or before.get("secure") is not True:
    save_settings(path, text, "https")
    if read_file(path) != {**before, "host": "127.0.0.1", "secure": True}:
        sys.exit(f"{path} is not shaped as expected; its backup is beside it. Set host = \"127.0.0.1\" and secure = true by hand")
    subprocess.run(["systemctl", "--user", "restart", "weightroom.service"], check=True)
    print("Console now listens on 127.0.0.1 only and keeps its cookie to HTTPS; the old settings are beside", path.name, "as .before-https-*")
EOF
fi

cat <<EOF

Done: https://$NAME (and https://$IP) reach the console.
Still to do by hand:
  - Router DNS: an A record $NAME -> $IP, and a fixed address for the control node.
  - Trust $CA_DIR/home-ca.crt once on each device (the .crt only, never the .key):
      iPhone:  AirDrop it, Settings > Profile Downloaded > Install,
               then General > About > Certificate Trust Settings > turn it on
      Android: Settings > Security > Encryption & credentials > Install a certificate > CA certificate
      Mac:     open it in Keychain Access (System), set Trust to Always Trust
      Chrome on Linux: chrome://certificate-manager > Local certificates > Custom > Import
      Firefox: Settings > Certificates > View Certificates > Authorities > Import
EOF
