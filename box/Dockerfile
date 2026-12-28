# What agents and checks run in. Add a tool's command here when adding its adapter.
FROM node:24-bookworm
ARG UID=1000
RUN npm install --global @anthropic-ai/claude-code@2.1.358 \
 && (getent passwd "$UID" || useradd --uid "$UID" --no-create-home agent) \
 && mkdir -p -m 1777 /loom /work /tmp/home && chmod 1777 /tmp/home
