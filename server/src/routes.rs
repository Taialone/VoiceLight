use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;

use crate::{
    auth::{create_livekit_token, create_token, hash_password, verify_password, AuthUser},
    state::AppState,
};

pub struct ApiError(StatusCode, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

fn bad_request(msg: impl Into<String>) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg.into())
}

fn forbidden(msg: impl Into<String>) -> ApiError {
    ApiError(StatusCode::FORBIDDEN, msg.into())
}

fn not_found(msg: impl Into<String>) -> ApiError {
    ApiError(StatusCode::NOT_FOUND, msg.into())
}

fn internal_err(err: impl std::fmt::Display) -> ApiError {
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, err.to_string())
}

#[derive(Deserialize)]
pub struct AuthPayload {
    pub username: String,
    pub password: String,
}

#[derive(Deserialize)]
pub struct CreateServerPayload {
    pub name: String,
}

#[derive(Deserialize)]
pub struct JoinServerPayload {
    pub invite_code: String,
}

#[derive(Deserialize)]
pub struct CreateChannelPayload {
    pub name: String,
    pub kind: String,
}

#[derive(Deserialize)]
pub struct MessagesQuery {
    pub limit: Option<usize>,
}

pub async fn health() -> impl IntoResponse {
    Json(json!({ "status": "ok" }))
}

fn is_valid_username(username: &str) -> bool {
    let len = username.len();
    (3..=32).contains(&len)
        && username
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub async fn register(
    State(state): State<AppState>,
    Json(payload): Json<AuthPayload>,
) -> Result<impl IntoResponse, ApiError> {
    let username = payload.username.trim();
    if !is_valid_username(username) {
        return Err(bad_request(
            "Username must be 3-32 characters (letters, numbers, _ or -)",
        ));
    }
    if payload.password.len() < 6 {
        return Err(bad_request("Password must be at least 6 characters"));
    }

    if state
        .db
        .find_user_by_username(username)
        .await
        .map_err(internal_err)?
        .is_some()
    {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Username already taken".to_string(),
        ));
    }

    let password_hash = hash_password(&payload.password).map_err(internal_err)?;
    let user = state
        .db
        .create_user(username, &password_hash)
        .await
        .map_err(internal_err)?;
    let token = create_token(user.id, &user.username, &state.jwt_secret).map_err(internal_err)?;

    Ok((StatusCode::CREATED, Json(json!({ "token": token, "user": user }))))
}

pub async fn login(
    State(state): State<AppState>,
    Json(payload): Json<AuthPayload>,
) -> Result<impl IntoResponse, ApiError> {
    let username = payload.username.trim();
    let Some((user, hash)) = state
        .db
        .find_user_by_username(username)
        .await
        .map_err(internal_err)?
    else {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "Invalid username or password".to_string(),
        ));
    };

    if !verify_password(&payload.password, &hash) {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "Invalid username or password".to_string(),
        ));
    }

    let token = create_token(user.id, &user.username, &state.jwt_secret).map_err(internal_err)?;
    Ok(Json(json!({ "token": token, "user": user })))
}

pub async fn me(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<impl IntoResponse, ApiError> {
    let user = state
        .db
        .find_user_by_id(auth.user_id)
        .await
        .map_err(internal_err)?
        .ok_or_else(|| not_found("User not found"))?;
    Ok(Json(json!({ "user": user })))
}

pub async fn list_servers(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<impl IntoResponse, ApiError> {
    let servers = state
        .db
        .list_user_servers(auth.user_id)
        .await
        .map_err(internal_err)?;
    Ok(Json(json!({ "servers": servers })))
}

pub async fn create_server(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(payload): Json<CreateServerPayload>,
) -> Result<impl IntoResponse, ApiError> {
    let name = payload.name.trim();
    if name.is_empty() || name.len() > 64 {
        return Err(bad_request("Server name must be 1-64 characters"));
    }

    let (server, channels) = state
        .db
        .create_server(name, auth.user_id)
        .await
        .map_err(internal_err)?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "server": server, "channels": channels })),
    ))
}

pub async fn join_server(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(payload): Json<JoinServerPayload>,
) -> Result<impl IntoResponse, ApiError> {
    let code = payload.invite_code.trim();
    if code.is_empty() {
        return Err(bad_request("Invite code is required"));
    }

    let server = state
        .db
        .join_server_by_invite(code, auth.user_id)
        .await
        .map_err(internal_err)?
        .ok_or_else(|| not_found("Invalid invite code"))?;

    Ok(Json(json!({ "server": server })))
}

pub async fn list_channels(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(server_id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    if !state
        .db
        .is_server_member(server_id, auth.user_id)
        .await
        .map_err(internal_err)?
    {
        return Err(forbidden("Not a member of this server"));
    }

    let channels = state.db.list_channels(server_id).await.map_err(internal_err)?;
    let voice_ids: Vec<i64> = channels
        .iter()
        .filter(|c| c.kind == "voice")
        .map(|c| c.id)
        .collect();
    let voice_states = state.hub.get_voice_states_for_channels(&voice_ids).await;

    Ok(Json(json!({
        "channels": channels,
        "voice_states": voice_states
    })))
}

pub async fn create_channel(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(server_id): Path<i64>,
    Json(payload): Json<CreateChannelPayload>,
) -> Result<impl IntoResponse, ApiError> {
    if !state
        .db
        .is_server_member(server_id, auth.user_id)
        .await
        .map_err(internal_err)?
    {
        return Err(forbidden("Not a member of this server"));
    }

    let name = payload.name.trim();
    if name.is_empty() || name.len() > 48 {
        return Err(bad_request("Channel name must be 1-48 characters"));
    }
    if payload.kind != "text" && payload.kind != "voice" {
        return Err(bad_request("Channel kind must be 'text' or 'voice'"));
    }

    let channel = state
        .db
        .create_channel(server_id, name, &payload.kind)
        .await
        .map_err(internal_err)?;

    Ok((StatusCode::CREATED, Json(json!({ "channel": channel }))))
}

pub async fn list_messages(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(channel_id): Path<i64>,
    Query(query): Query<MessagesQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let channel = state
        .db
        .get_channel(channel_id)
        .await
        .map_err(internal_err)?
        .ok_or_else(|| not_found("Channel not found"))?;

    if !state
        .db
        .is_server_member(channel.server_id, auth.user_id)
        .await
        .map_err(internal_err)?
    {
        return Err(forbidden("Not a member of this server"));
    }

    let limit = query.limit.unwrap_or(50).clamp(1, 100);
    let messages = state
        .db
        .list_messages(channel_id, limit)
        .await
        .map_err(internal_err)?;

    Ok(Json(json!({ "messages": messages })))
}

pub async fn livekit_token(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(channel_id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    let channel = state
        .db
        .get_channel(channel_id)
        .await
        .map_err(internal_err)?
        .ok_or_else(|| not_found("Channel not found"))?;

    if channel.kind != "voice" {
        return Err(bad_request("LiveKit tokens are only for voice channels"));
    }

    if !state
        .db
        .is_server_member(channel.server_id, auth.user_id)
        .await
        .map_err(internal_err)?
    {
        return Err(forbidden("Not a member of this server"));
    }

    let Some(ref cfg) = state.livekit else {
        return Ok(Json(json!({ "enabled": false })));
    };

    let room = format!("voicelight-ch-{channel_id}");
    let identity = auth.user_id.to_string();
    let token = create_livekit_token(
        &cfg.api_key,
        &cfg.api_secret,
        &identity,
        &auth.username,
        &room,
    )
    .map_err(internal_err)?;

    Ok(Json(json!({
        "enabled": true,
        "url": cfg.url,
        "token": token,
        "room": room
    })))
}

pub async fn delete_server(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(server_id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    let deleted = state
        .db
        .delete_server(server_id, auth.user_id)
        .await
        .map_err(internal_err)?;
    if !deleted {
        return Err(forbidden("Only the server owner can delete this server"));
    }
    Ok(Json(json!({ "deleted": true })))
}

pub async fn delete_message(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(message_id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    let Some((channel_id, msg_user_id, server_id, owner_id)) = state
        .db
        .get_message_with_server(message_id)
        .await
        .map_err(internal_err)?
    else {
        return Err(not_found("Message not found"));
    };

    if msg_user_id != auth.user_id && owner_id != auth.user_id {
        return Err(forbidden("You cannot delete this message"));
    }

    state
        .db
        .delete_message(message_id)
        .await
        .map_err(internal_err)?;

    if let Ok(members) = state.db.list_server_member_ids(server_id).await {
        let payload = json!({
            "type": "chat_message_deleted",
            "channel_id": channel_id,
            "message_id": message_id,
        })
        .to_string();
        state.hub.broadcast_to_users(&members, &payload).await;
    }

    Ok(Json(json!({ "deleted": true })))
}
