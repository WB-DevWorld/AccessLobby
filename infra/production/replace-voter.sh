#!/bin/sh
# Only when a server was rebuilt and its voter's volume is gone; a server that
# merely stopped needs nothing. Run on a server whose voter works:
#   sh replace-voter.sh server-3
# Then deploy the new voter with VOTER_STATE=existing (docs/runbooks/three-server-production.md).
set -eu
case "${1:-}" in server-[123]) lost=$1 ;; *) echo "usage: $0 server-1|server-2|server-3 (the rebuilt one)" >&2; exit 2 ;; esac
voter=$(docker ps --filter label=com.docker.compose.service=voter --filter status=running --format '{{.ID}}')
[ "$(printf '%s\n' "$voter" | grep -c .)" = 1 ] || { echo "Expected one running voter here" >&2; exit 1; }
here=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$voter" | sed -n 's/^ETCD_NAME=//p')
[ "$here" != "$lost" ] || { echo "Run this on another server than $lost" >&2; exit 1; }
tls=/etc/accesslobby/tls
ctl() { docker exec "$voter" etcdctl "--endpoints=https://$1:2379" --cacert=$tls/ca.crt --cert=$tls/voter.crt --key=$tls/voter.key --command-timeout=5s $2; }
if ctl "$lost" "endpoint health" >/dev/null 2>&1; then
  echo "The voter on $lost still works: nothing was changed." >&2; exit 1
fi
# "id, started, server-3, https://server-3:2380, ..."; a voter that never started has no name, so match the address.
id=$(ctl "$here" "member list" | grep -F "https://$lost:2380" | cut -d, -f1)
[ -z "$id" ] || ctl "$here" "member remove $id"
# The voters refuse a new member until the ones left have been in touch for five seconds without a break,
# for instance right after one of them returned. Stopping here would leave the job half done.
tries=0
until ctl "$here" "member add $lost --peer-urls=https://$lost:2380" >/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -lt 12 ] || { echo "The voters still refuse it: check that the other two servers run, then run this again" >&2; exit 1; }
  sleep 5
done
echo "Next: deploy the voter on $lost with VOTER_STATE=existing."
