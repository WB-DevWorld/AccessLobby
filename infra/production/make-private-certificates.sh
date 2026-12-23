#!/usr/bin/env bash
# Makes the private certificates for three-server production, in a new folder.
#   make-private-certificates.sh <new folder> <sign-in host, such as accounts.example.com>
# ca.key is needed only to make new ones: keep it in the password manager,
# never on a server and never in Git. Each server gets one folder:
#   application/  servers 1 and 2   database/  servers 2 and 3   voter/  all three
# Browsers never see these. Valid for ten years.
set -euo pipefail
umask 077
[[ $# -eq 2 && ! -e "$1" && "$2" =~ ^[a-z0-9.-]+$ ]] || { echo "usage: $0 <new folder> <sign-in host>" >&2; exit 2; }
mkdir "$1" "$1/application" "$1/database" "$1/voter" && cd "$1"
openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj '/CN=AccessLobby private CA' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout ca.key -out ca.crt 2>/dev/null
issue() { # folder/name, then the names it is valid for
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj "/CN=$(basename "$1")" -CA ca.crt -CAkey ca.key \
    -addext 'basicConstraints=critical,CA:FALSE' -addext "subjectAltName=$2" -keyout "$1.key" -out "$1.crt" 2>/dev/null
  openssl verify -CAfile ca.crt "$1.crt"
}
issue database/server 'DNS:iam-db,DNS:identity-db,DNS:server-2,DNS:server-3'
issue voter/voter 'DNS:server-1,DNS:server-2,DNS:server-3'
issue application/sign-in "DNS:$2"
for folder in application database voter; do cp ca.crt "$folder/"; done
# Certificates are public, and the services read them as their own unprivileged users. The keys stay private.
chmod 0644 application/*.crt database/*.crt voter/*.crt
