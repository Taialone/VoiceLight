use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use voicelight_server::{
    build_app,
    db::Db,
    state::{AppState, LiveKitConfig, WsHub},
};

#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("VOICELIGHT_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3000);

    let db = match std::env::var("DATABASE_URL") {
        Ok(url) if !url.trim().is_empty() => {
            println!("Connecting to PostgreSQL database...");
            Db::connect_postgres(url.trim())
                .await
                .expect("failed to connect to PostgreSQL")
        }
        _ => {
            let db_path =
                std::env::var("VOICELIGHT_DB").unwrap_or_else(|_| "voicelight.db".to_string());
            Db::open_sqlite(&db_path)
                .await
                .expect("failed to open SQLite database")
        }
    };

    let jwt_secret = match std::env::var("VOICELIGHT_SECRET") {
        Ok(s) if !s.is_empty() => s,
        _ => db
            .get_or_create_jwt_secret()
            .await
            .expect("failed to initialize jwt_secret"),
    };

    let livekit = match (
        std::env::var("LIVEKIT_URL").ok().filter(|s| !s.trim().is_empty()),
        std::env::var("LIVEKIT_API_KEY").ok().filter(|s| !s.trim().is_empty()),
        std::env::var("LIVEKIT_API_SECRET").ok().filter(|s| !s.trim().is_empty()),
    ) {
        (Some(url), Some(api_key), Some(api_secret)) => {
            println!("LiveKit SFU enabled: {}", url.trim());
            Some(LiveKitConfig {
                url: url.trim().to_string(),
                api_key: api_key.trim().to_string(),
                api_secret: api_secret.trim().to_string(),
            })
        }
        _ => None,
    };

    let state = AppState {
        db,
        jwt_secret,
        hub: Arc::new(WsHub::new()),
        livekit,
    };

    let static_dir = PathBuf::from("client/ui");
    let app = build_app(state, Some(static_dir));

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    println!("VoiceLight server listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind TCP listener");
    axum::serve(listener, app)
        .await
        .expect("server exited with error");
}
