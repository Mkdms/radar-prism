# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# The panel for a server of one's own. Everything is built here from source:
# the agents (Go), the pages (Vite) and the Worker bundle. The image that
# results holds workerd and what it serves, nothing else.
#
# Every image this starts from is named by its digest, so the same commit is
# always built on the same base, whatever its tag is pointed at later.

# The build runs on the building machine's own architecture, whichever one the
# image is for: its results (JavaScript, and agents that Go cross-compiles) are the same.
FROM --platform=$BUILDPLATFORM golang:1.27.4-bookworm@sha256:ce59b41415e2524ae99926fe1f37ce48ba8c194dcbd2a56a65436cdcefa2bd34 AS go

FROM --platform=$BUILDPLATFORM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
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
# The agent and its installer must come out as the ones release/signatures.json signs, or the build
# stops: an image is not published with an installer no server would accept. A build of other source
# is signed with a key of its own instead (docs/development.md); "--build-arg PRISM_RELEASE=0" signs
# with a key that is thrown away with this stage, which is enough to try an image out.
ARG PRISM_RELEASE=1
ENV PRISM_RELEASE=$PRISM_RELEASE
# The copy brought the workspace file back as the repository has it; keep the one the packages were installed with.
RUN cp /tmp/pnpm-workspace.yaml pnpm-workspace.yaml \
 && pnpm build \
 && pnpm build:selfhost
RUN mkdir /workerd \
 && cp node_modules/.pnpm/@cloudflare+workerd-linux-64@*/node_modules/@cloudflare/workerd-linux-64/bin/workerd /workerd/amd64 \
 && cp node_modules/.pnpm/@cloudflare+workerd-linux-arm64@*/node_modules/@cloudflare/workerd-linux-arm64/bin/workerd /workerd/arm64


FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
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
