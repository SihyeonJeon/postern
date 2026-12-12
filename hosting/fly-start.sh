#!/bin/sh
set -eu
install -d -m 0700 -o node -g node /data/duel
exec setpriv --reuid=node --regid=node --init-groups -- "$@"
