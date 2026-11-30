use axum::{
    extract::{
        ws::{Message as WsMessage, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::StatusCode,
    response::IntoResponse,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::{
    auth::verify_token,
    state::{AppState, VoiceParticipant},
};

#[derive(Deserialize)]
pub struct WsQuery {
    pub token: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientEvent {
    ChatSend {
        channel_id: i64,
        content: String,
    },
    VoiceJoin {
        channel_id: i64,
    },
    VoiceLeave,
    VoiceUpdate {
        muted: Option<bool>,
        screen_sharing: Option<bool>,
    },
    RtcSignal {
        to_user_id: i64,
        channel_id: i64,
        data: Value,
    },
    Ping,
}

pub async fn ws_handler(
    State(state): State<AppState>,
    Query(query): Query<WsQuery>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    let Ok(claims) = verify_token(&query.token, &state.jwt_secret) else {
        return (StatusCode::UNAUTHORIZED, "Invalid token").into_response();
    };

    ws.on_upgrade(move |socket| handle_socket(state, claims.sub, claims.username, socket))
        .into_response()
}

async fn broadcast_voice_state(
    state: &AppState,
    server_id: i64,
    channel_id: i64,
    participants: Vec<VoiceParticipant>,
) {
    let Ok(members) = state.db.list_server_member_ids(server_id).await else {
        return;
    };
    let payload = json!({
        "type": "voice_state",
        "server_id": server_id,
        "channel_id": channel_id,
        "participants": participants,
    })
    .to_string();
    state.hub.broadcast_to_users(&members, &payload).await;
}

async fn handle_socket(state: AppState, user_id: i64, username: String, socket: WebSocket) {
    let (mut sender, mut receiver) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<WsMessage>();
    let conn_id = state.hub.register_conn(user_id, tx.clone()).await;

    let send_task = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if sender.send(msg).await.is_err() {
                break;
            }
        }
    });

    while let Some(Ok(msg)) = receiver.next().await {
        let WsMessage::Text(text) = msg else {
            if matches!(msg, WsMessage::Close(_)) {
                break;
            }
            continue;
        };

        let Ok(event) = serde_json::from_str::<ClientEvent>(&text) else {
            continue;
        };

        match event {
            ClientEvent::Ping => {
                let _ = tx.send(WsMessage::Text(json!({ "type": "pong" }).to_string().into()));
            }
            ClientEvent::ChatSend {
                channel_id,
                content,
            } => {
                let trimmed = content.trim();
                if trimmed.is_empty() || trimmed.len() > 2000 {
                    continue;
                }
                let Ok(Some(channel)) = state.db.get_channel(channel_id).await else {
                    continue;
                };
                if channel.kind != "text" {
                    continue;
                }
                if !state
                    .db
                    .is_server_member(channel.server_id, user_id)
                    .await
                    .unwrap_or(false)
                {
                    continue;
                }
                let Ok(saved) = state
                    .db
                    .create_message(channel_id, user_id, &username, trimmed)
                    .await
                else {
                    continue;
                };
                let Ok(members) = state.db.list_server_member_ids(channel.server_id).await else {
                    continue;
                };
                let payload = json!({
                    "type": "chat_message",
                    "message": saved,
                })
                .to_string();
                state.hub.broadcast_to_users(&members, &payload).await;
            }
            ClientEvent::VoiceJoin { channel_id } => {
                let Ok(Some(channel)) = state.db.get_channel(channel_id).await else {
                    continue;
                };
                if channel.kind != "voice" {
                    continue;
                }
                if !state
                    .db
                    .is_server_member(channel.server_id, user_id)
                    .await
                    .unwrap_or(false)
                {
                    continue;
                }

                let (prev, participants) = state
                    .hub
                    .join_voice(channel.server_id, channel_id, user_id, username.clone(), conn_id)
                    .await;

                if let Some((old_srv, old_ch, old_parts)) = prev {
                    if old_ch != channel_id {
                        broadcast_voice_state(&state, old_srv, old_ch, old_parts).await;
                    }
                }

                let joined_payload = json!({
                    "type": "voice_joined",
                    "server_id": channel.server_id,
                    "channel_id": channel_id,
                    "peers": participants,
                })
                .to_string();
                let _ = tx.send(WsMessage::Text(joined_payload.into()));

                broadcast_voice_state(&state, channel.server_id, channel_id, participants).await;
            }
            ClientEvent::VoiceLeave => {
                if let Some((srv_id, ch_id, parts)) = state.hub.leave_voice(user_id).await {
                    broadcast_voice_state(&state, srv_id, ch_id, parts).await;
                }
            }
            ClientEvent::VoiceUpdate {
                muted,
                screen_sharing,
            } => {
                if let Some((srv_id, ch_id, parts)) =
                    state.hub.update_voice_state(user_id, muted, screen_sharing).await
                {
                    broadcast_voice_state(&state, srv_id, ch_id, parts).await;
                }
            }
            ClientEvent::RtcSignal {
                to_user_id,
                channel_id,
                data,
            } => {
                if to_user_id == user_id {
                    continue;
                }
                if !state
                    .hub
                    .are_in_same_voice_channel(channel_id, user_id, to_user_id)
                    .await
                {
                    continue;
                }
                let payload = json!({
                    "type": "rtc_signal",
                    "from_user_id": user_id,
                    "from_username": username,
                    "channel_id": channel_id,
                    "data": data,
                })
                .to_string();
                state.hub.send_to_user(to_user_id, &payload).await;
            }
        }
    }

    if let Some((srv_id, ch_id, parts)) = state.hub.unregister_conn(user_id, conn_id).await {
        broadcast_voice_state(&state, srv_id, ch_id, parts).await;
    }
    send_task.abort();
}
