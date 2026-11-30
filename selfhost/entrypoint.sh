#!/bin/sh
# Starts the panel in its container.
#
# The panel needs two secrets. Unless both are given in the environment, they
# are made on the first start and kept beside the database, so the volume is
# all there is to back up:
#   SETUP_TOKEN  the setup key, asked once when the panel is first opened
#   APP_SECRET   encrypts the authenticator secret and the Telegram token at rest
set -eu

DATA=${PRISM_DATA:-/data}
KEYS="$DATA/secrets.env"

if [ ! -w "$DATA" ]; then
	echo "radar-prism: $DATA is not writable by uid $(id -u). Mount a volume there, or chown the directory to that uid." >&2
	exit 1
fi

if [ -z "${APP_SECRET:-}" ] || [ -z "${SETUP_TOKEN:-}" ]; then
	if [ ! -s "$KEYS" ]; then
		umask 077
		random() { head -c 32 /dev/urandom | base64 | tr -d '\n'; }
		{
			printf 'APP_SECRET=%s\n' "$(random)"
			printf 'SETUP_TOKEN=%s\n' "$(random | tr '+/' '-_' | tr -d '=')"
		} >"$KEYS.new"
		mv "$KEYS.new" "$KEYS"
		echo "radar-prism: first start. The setup key, asked once when the panel is first opened:"
		echo "radar-prism:   $(sed -n 's/^SETUP_TOKEN=//p' "$KEYS")"
		echo "radar-prism: to see it again: docker compose exec panel setup-key"
	fi
	APP_SECRET=$(sed -n 's/^APP_SECRET=//p' "$KEYS")
	SETUP_TOKEN=$(sed -n 's/^SETUP_TOKEN=//p' "$KEYS")
	export APP_SECRET SETUP_TOKEN
fi

mkdir -p "$DATA/db"
exec workerd serve --experimental /app/config.capnp -d "data=$DATA/db"
