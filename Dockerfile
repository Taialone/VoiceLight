# Multi-stage build for voicelight-server (lightweight, no Tauri/GUI deps)
FROM rust:1.85-slim-bookworm AS builder

WORKDIR /app
COPY Cargo.toml Cargo.lock* ./
COPY server ./server

# Build only the server crate without requiring client/src-tauri in the workspace
RUN sed -i 's/, "client\/src-tauri"//' Cargo.toml && \
    cargo build --release -p voicelight-server

FROM debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=builder /app/target/release/voicelight-server /usr/local/bin/voicelight-server
COPY client/ui ./client/ui

ENV VOICELIGHT_PORT=3000
ENV VOICELIGHT_DB=/data/voicelight.db

RUN mkdir -p /data
EXPOSE 3000

CMD ["sh", "-c", "VOICELIGHT_PORT=${PORT:-${VOICELIGHT_PORT:-3000}} voicelight-server"]
