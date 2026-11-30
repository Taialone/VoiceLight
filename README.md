# VoiceLight

A lightweight Discord-like app built with **Rust** (`axum` + `rusqlite` + `Tauri 2`) and **WebRTC P2P Mesh** for small friend groups (2–8 people per voice room).

## Architecture (Minimal Resource Usage)
- **Server (`server/`)**: Single Rust binary using Axum + SQLite (`bundled`, WAL mode) + Argon2 + JWT + WebSocket signaling. Handles auth, servers, channels, chat history, and WebRTC signaling—no heavy media transcoding on the server.
- **Desktop Client (`client/src-tauri/` + `client/ui/`)**: Tauri 2 (system WebView2, no bundled Chromium/Node/Electron) + vanilla HTML/CSS/JS with WebRTC P2P Mesh (`getUserMedia` + `getDisplayMedia` capped at 1080p@30fps).

## Quick Start

### 1. Start the Server
```powershell
cargo run -p voicelight-server
```
Environment variables (optional):
- `VOICELIGHT_PORT` (default: `3000`)
- `VOICELIGHT_DB` (default: `voicelight.db`)
- `VOICELIGHT_SECRET` (auto-generated and stored in SQLite if omitted)

### 2. Start the Desktop Client
```powershell
cargo run -p voicelight-client
```
Or open `http://127.0.0.1:3000` directly in a modern browser (the server serves `client/ui` as a static fallback).

### 3. Build Lightweight Release Binaries
```powershell
cargo build --release
```
Release binaries (with `opt-level = "s"`, LTO, and stripped symbols) will be in `target/release/voicelight-server.exe` and `target/release/voicelight-client.exe`.

## Connecting with Friends
- **Same Wi-Fi / LAN**: Run the server on one PC and have friends connect to `http://<HOST_LAN_IP>:3000`.
- **Over the Internet (Easiest & Secure)**: Use **Tailscale** or **ZeroTier** so all friends share a virtual private network, then connect to `http://<HOST_TAILSCALE_IP>:3000`.
- **Public VPS / Domain**: Put the server behind a reverse proxy (Caddy/Nginx) with HTTPS/WSS (`https://your-domain.com`), because browsers/WebView2 require a secure context (`https://` or `localhost`) for `getUserMedia` / `getDisplayMedia` on non-local hosts.
