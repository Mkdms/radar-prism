#!/bin/sh
# Prints the setup key: docker compose exec panel setup-key
# It opens first-run setup once. After the administrator exists it opens nothing.
set -eu

KEYS="${PRISM_DATA:-/data}/secrets.env"
if [ -n "${SETUP_TOKEN:-}" ]; then
	echo "$SETUP_TOKEN"
elif [ -s "$KEYS" ]; then
	sed -n 's/^SETUP_TOKEN=//p' "$KEYS"
else
	echo "setup-key: no key yet. It is made when the panel first starts." >&2
	exit 1
fi
