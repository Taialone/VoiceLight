# VoiceLight

A lightweight Discord-like chat, voice, and screen-sharing app built with **Rust** (`axum` + `sqlx` + `Tauri 2`), **PostgreSQL / SQLite**, and **LiveKit SFU** (with automatic **WebRTC P2P Mesh** fallback).

---

## Project Structure

```text
VoiceLight/
├── Cargo.toml                  # Workspace: ["server", "client/src-tauri"], release profile (opt-level="s", lto=true)
├── Dockerfile                  # Multi-stage Linux build for voicelight-server + static client/ui
├── .github/workflows/
│   └── release.yml             # Builds signed Windows Tauri release + latest.json on tag v*
├── server/                     # Backend crate: voicelight-server
│   ├── Cargo.toml
│   ├── src/
│   │   ├── main.rs             # Reads env vars, connects Postgres/SQLite, configures LiveKit, serves on 0.0.0.0:$PORT
│   │   ├── lib.rs              # build_app(state, static_dir) Axum 0.8 router + ServeDir fallback
│   │   ├── db.rs               # sqlx dual-backend Db (SqlitePool / PgPool) & schema init
│   │   ├── auth.rs             # Argon2 password hashing, app JWT + LiveKit HS256 token signing, AuthUser extractor
│   │   ├── state.rs            # AppState (db, jwt_secret, hub, livekit) & WsHub (clients, voice_rooms)
│   │   ├── routes.rs           # REST API handlers (/api/health, auth, servers, channels, messages, livekit-token)
│   │   └── ws.rs               # WebSocket /ws?token= handler (chat_send, voice_join/leave/update, rtc_signal)
│   └── tests/
│       └── api_and_ws.rs       # Integration tests (auth, servers/channels, WS chat & signaling, LiveKit token)
└── client/
    ├── ui/                     # Vanilla HTML/CSS/JS frontend (shared by web & Tauri 2)
    │   ├── index.html          # Auth overlay, 3-column workspace, modals (server, capture picker, audio settings)
    │   ├── style.css           # Discord-inspired dark theme, fullscreen video stage, settings & sliders
    │   ├── app.js              # REST/WS client, LiveKit SFU + P2P fallback, per-member volume, audio pipeline
    │   └── livekit-client.umd.min.js  # Bundled LiveKit v2 browser SDK
    └── src-tauri/              # Desktop wrapper crate: voicelight-client
        ├── Cargo.toml          # tauri 2, tauri-plugin-updater 2, xcap 0.4, image 0.25
        ├── tauri.conf.json     # useHttpsScheme: true, autoplay policy flag, updater endpoints & pubkey
        ├── capabilities/default.json  # core:default, updater:default
        └── src/main.rs         # Native screen/window capture (xcap), updater commands & startup check
```

---

## Implemented Features & Behavior

### Backend (`voicelight-server`)
- **Database (`server/src/db.rs`)**:
  - Uses `DATABASE_URL` (PostgreSQL, e.g. Neon) if set; otherwise falls back to SQLite (`VOICELIGHT_DB`, default `voicelight.db`, WAL mode).
  - Tables: `meta`, `users`, `servers`, `server_members`, `channels` (`text` | `voice`), `messages`.
- **REST API (`server/src/routes.rs`)** *(Axum 0.8 `{param}` syntax)*:
  - `GET /api/health`
  - `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`
  - `GET /api/servers`, `POST /api/servers` (creates default `general` text + `General Voice`), `POST /api/servers/join`
  - `GET /api/servers/{server_id}/channels`, `POST /api/servers/{server_id}/channels`
  - `GET /api/channels/{channel_id}/messages?limit=50`
  - `POST /api/channels/{channel_id}/livekit-token` (returns `{ enabled: true, url, token, room }` if LiveKit env vars are set, or `{ enabled: false }`)
- **WebSocket (`server/src/ws.rs`)**:
  - `GET /ws?token=<jwt>` handles `chat_send`, `voice_join`, `voice_leave`, `voice_update` (`muted`, `screen_sharing`), `rtc_signal`, and `ping`; cleans up `voice_rooms` automatically on disconnect.

### Frontend & Desktop (`client/ui/` & `client/src-tauri/`)
- **Default Server URL**: Uses `window.location.origin` on web hosts, or `https://voicelight.onrender.com` in Tauri (`app.js`).
- **Voice & Screen Sharing**:
  - **LiveKit SFU (Primary)**: If `/api/channels/{id}/livekit-token` returns `enabled: true`, connects via `LivekitClient.Room` (`adaptiveStream`, `dynacast`).
  - **P2P WebRTC Mesh (Fallback)**: Perfect Negotiation (`polite = myUserId < peerUserId`), early ICE candidate buffering, STUN + OpenRelay TURN.
  - **Screen Share**: Standard `getDisplayMedia()` by default; optional native Rust `xcap` monitor/window capture (`1080p`, JPEG Q90, 30 fps) toggleable in Settings to avoid the WebView2 sharing banner.
- **Audio Controls**:
  - Input/Output device selection (`setSinkId`), Input Volume (`0–200%`), Output Volume (`0–100%`), per-member volume sliders (`0–200%` via WebAudio `GainNode`), optional Noise Gate + High-pass (`85 Hz`) + Compressor, live mic meter + Test Mic.
  - **Deafen** automatically mutes the mic and restores prior mute state on undeafen.
- **Auto-Update (`tauri-plugin-updater`)**:
  - Checks `https://github.com/Taialone/VoiceLight/releases/latest/download/latest.json` on startup and via the **Check for Updates** button in Settings.

---

## Environment Variables (Server)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `VOICELIGHT_PORT` | `3000` | HTTP/WS listen port |
| `DATABASE_URL` | *(unset)* | PostgreSQL URL (e.g. Neon). Falls back to SQLite if unset |
| `VOICELIGHT_DB` | `voicelight.db` | SQLite file path when `DATABASE_URL` is unset |
| `VOICELIGHT_SECRET` | *(auto-generated)* | JWT signing secret |
| `LIVEKIT_URL` | *(unset)* | LiveKit WebSocket URL (`wss://...livekit.cloud`) |
| `LIVEKIT_API_KEY` | *(unset)* | LiveKit API key |
| `LIVEKIT_API_SECRET` | *(unset)* | LiveKit API secret |

---

## Development, Testing & Release

- **Run server locally**: `cargo run -p voicelight-server`
- **Run server tests**: `cargo test -p voicelight-server`
- **Check JS syntax**: `node --check client/ui/app.js`
- **Check desktop client**: `cargo check -p voicelight-client`
- **Build release binaries**: `cargo build --release`
- **Publish desktop auto-update release**:
  1. Bump `version` in `client/src-tauri/tauri.conf.json` and `client/src-tauri/Cargo.toml`.
  2. Commit and push to `main` (triggers Render web deploy).
  3. Tag and push `vX.Y.Z` (`git tag vX.Y.Z && git push origin vX.Y.Z`) to trigger `.github/workflows/release.yml` (requires `TAURI_SIGNING_PRIVATE_KEY` in GitHub Secrets).
