pub mod auth;
pub mod db;
pub mod routes;
pub mod state;
pub mod ws;

use axum::{
    routing::{delete, get, post},
    Router,
};
use std::path::PathBuf;
use tower_http::{cors::CorsLayer, services::ServeDir};

use crate::state::AppState;

pub fn build_app(state: AppState, static_dir: Option<PathBuf>) -> Router {
    let mut app = Router::new()
        .route("/api/health", get(routes::health))
        .route("/api/auth/register", post(routes::register))
        .route("/api/auth/login", post(routes::login))
        .route("/api/auth/me", get(routes::me))
        .route(
            "/api/servers",
            get(routes::list_servers).post(routes::create_server),
        )
        .route("/api/servers/join", post(routes::join_server))
        .route("/api/servers/{server_id}", delete(routes::delete_server))
        .route(
            "/api/servers/{server_id}/channels",
            get(routes::list_channels).post(routes::create_channel),
        )
        .route("/api/channels/{channel_id}/messages", get(routes::list_messages))
        .route("/api/messages/{message_id}", delete(routes::delete_message))
        .route(
            "/api/channels/{channel_id}/livekit-token",
            post(routes::livekit_token),
        )
        .route("/ws", get(ws::ws_handler))
        .layer(CorsLayer::permissive())
        .with_state(state);

    if let Some(dir) = static_dir {
        if dir.is_dir() {
            app = app.fallback_service(ServeDir::new(dir));
        }
    }

    app
}
