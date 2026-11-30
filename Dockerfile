# syntax=docker/dockerfile:1

# The panel for a server of one's own. Everything is built here from source:
# the agents (Go), the pages (Vite) and the Worker bundle. The image that
# results holds workerd and what it serves, nothing else.

# The build runs on the building machine's own architecture, whichever one the
# image is for: its results (JavaScript, and agents that Go cross-compiles) are the same.
FROM --platform=$BUILDPLATFORM golang:1.27.4-bookworm AS go

FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS build
COPY --from=go /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:$PATH \
    CI=1 \
    WRANGLER_SEND_METRICS=false
WORKDIR /src
# Go checks the module proxy's certificate against the system's roots, which the slim image leaves out.
RUN apt-get update \
 && apt-get install --yes --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm install --global pnpm@12.11.2

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY worker/package.json worker/
COPY web/package.json web/
# workerd comes from the lockfile like every other package. It is fetched for
# both architectures the image is published for, since this stage runs on one of them only.
RUN printf '\nsupportedArchitectures:\n  os: [linux]\n  cpu: [x64, arm64]\n' >> pnpm-workspace.yaml \
 && cp pnpm-workspace.yaml /tmp/pnpm-workspace.yaml \
 && pnpm install --frozen-lockfile

COPY . .
# The copy brought the workspace file back as the repository has it; keep the one the packages were installed with.
RUN cp /tmp/pnpm-workspace.yaml pnpm-workspace.yaml \
 && pnpm build \
 && pnpm build:selfhost
RUN mkdir /workerd \
 && cp node_modules/.pnpm/@cloudflare+workerd-linux-64@*/node_modules/@cloudflare/workerd-linux-64/bin/workerd /workerd/amd64 \
 && cp node_modules/.pnpm/@cloudflare+workerd-linux-arm64@*/node_modules/@cloudflare/workerd-linux-arm64/bin/workerd /workerd/arm64


FROM debian:bookworm-slim
ARG TARGETARCH
# The certificate roots are for the panel's own outgoing connections: Telegram and webhooks.
RUN apt-get update \
 && apt-get install --yes --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin prism \
 && install -d -o prism -g prism -m 700 /data
COPY --from=build --chmod=0755 /workerd/$TARGETARCH /usr/local/bin/workerd
COPY --from=build /src/dist/selfhost /app
COPY --chmod=0755 selfhost/entrypoint.sh /usr/local/bin/prism-panel
COPY --chmod=0755 selfhost/setup-key.sh /usr/local/bin/setup-key

USER prism
WORKDIR /app
VOLUME /data
EXPOSE 8787
# Answers once the panel is serving. The image has no HTTP client, so bash opens the socket itself.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/8787 && printf 'GET /api/state HTTP/1.0\\r\\nHost: localhost\\r\\n\\r\\n' >&3 && grep -q '^HTTP/1.[01] 200' <&3"]
ENTRYPOINT ["prism-panel"]
