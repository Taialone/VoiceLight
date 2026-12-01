use axum::extract::ws::Message as WsMessage;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{mpsc, RwLock};

use crate::db::Db;

#[derive(Clone)]
pub struct LiveKitConfig {
    pub url: String,
    pub api_key: String,
    pub api_secret: String,
}

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub jwt_secret: String,
    pub hub: Arc<WsHub>,
    pub livekit: Option<LiveKitConfig>,
}

#[derive(Debug, Clone, Serialize)]
pub struct VoiceParticipant {
    pub user_id: i64,
    pub username: String,
    pub muted: bool,
    pub screen_sharing: bool,
}

struct ClientConn {
    conn_id: u64,
    tx: mpsc::UnboundedSender<WsMessage>,
}

pub struct WsHub {
    next_conn_id: AtomicU64,
    clients: RwLock<HashMap<i64, Vec<ClientConn>>>,
    // channel_id -> user_id -> participant
    voice_rooms: RwLock<HashMap<i64, HashMap<i64, VoiceParticipant>>>,
    // user_id -> (server_id, channel_id, conn_id)
    user_voice: RwLock<HashMap<i64, (i64, i64, u64)>>,
}

impl WsHub {
    pub fn new() -> Self {
        Self {
            next_conn_id: AtomicU64::new(1),
            clients: RwLock::new(HashMap::new()),
            voice_rooms: RwLock::new(HashMap::new()),
            user_voice: RwLock::new(HashMap::new()),
        }
    }

    pub async fn register_conn(&self, user_id: i64, tx: mpsc::UnboundedSender<WsMessage>) -> u64 {
        let conn_id = self.next_conn_id.fetch_add(1, Ordering::Relaxed);
        let mut clients = self.clients.write().await;
        clients
            .entry(user_id)
            .or_default()
            .push(ClientConn { conn_id, tx });
        conn_id
    }

    /// Unregisters a connection and removes the user from any voice room tied to that connection.
    /// Returns `Some((server_id, channel_id, remaining_participants))` if voice state changed.
    pub async fn unregister_conn(
        &self,
        user_id: i64,
        conn_id: u64,
    ) -> Option<(i64, i64, Vec<VoiceParticipant>)> {
        {
            let mut clients = self.clients.write().await;
            if let Some(list) = clients.get_mut(&user_id) {
                list.retain(|c| c.conn_id != conn_id);
                if list.is_empty() {
                    clients.remove(&user_id);
                }
            }
        }

        let should_leave = {
            let uv = self.user_voice.read().await;
            matches!(uv.get(&user_id), Some((_, _, cid)) if *cid == conn_id)
        };

        if should_leave {
            self.leave_voice(user_id).await
        } else {
            None
        }
    }

    pub async fn send_to_user(&self, user_id: i64, payload: &str) {
        let clients = self.clients.read().await;
        if let Some(list) = clients.get(&user_id) {
            for client in list {
                let _ = client.tx.send(WsMessage::Text(payload.into()));
            }
        }
    }

    pub async fn broadcast_to_users(&self, user_ids: &[i64], payload: &str) {
        let clients = self.clients.read().await;
        for uid in user_ids {
            if let Some(list) = clients.get(uid) {
                for client in list {
                    let _ = client.tx.send(WsMessage::Text(payload.into()));
                }
            }
        }
    }

    pub async fn join_voice(
        &self,
        server_id: i64,
        channel_id: i64,
        user_id: i64,
        username: String,
        conn_id: u64,
    ) -> (
        Option<(i64, i64, Vec<VoiceParticipant>)>,
        Vec<VoiceParticipant>,
    ) {
        let prev = self.leave_voice(user_id).await;

        let mut rooms = self.voice_rooms.write().await;
        let room = rooms.entry(channel_id).or_default();
        room.insert(
            user_id,
            VoiceParticipant {
                user_id,
                username,
                muted: false,
                screen_sharing: false,
            },
        );
        let mut participants: Vec<VoiceParticipant> = room.values().cloned().collect();
        participants.sort_by_key(|p| p.user_id);

        let mut uv = self.user_voice.write().await;
        uv.insert(user_id, (server_id, channel_id, conn_id));

        (prev, participants)
    }

    pub async fn leave_voice(&self, user_id: i64) -> Option<(i64, i64, Vec<VoiceParticipant>)> {
        let (server_id, channel_id, _) = {
            let mut uv = self.user_voice.write().await;
            uv.remove(&user_id)?
        };

        let mut rooms = self.voice_rooms.write().await;
        let mut participants = Vec::new();
        if let Some(room) = rooms.get_mut(&channel_id) {
            room.remove(&user_id);
            participants = room.values().cloned().collect();
            participants.sort_by_key(|p| p.user_id);
            if room.is_empty() {
                rooms.remove(&channel_id);
            }
        }
        Some((server_id, channel_id, participants))
    }

    pub async fn update_voice_state(
        &self,
        user_id: i64,
        muted: Option<bool>,
        screen_sharing: Option<bool>,
    ) -> Option<(i64, i64, Vec<VoiceParticipant>)> {
        let (server_id, channel_id, _) = {
            let uv = self.user_voice.read().await;
            *uv.get(&user_id)?
        };

        let mut rooms = self.voice_rooms.write().await;
        let room = rooms.get_mut(&channel_id)?;
        let participant = room.get_mut(&user_id)?;
        if let Some(m) = muted {
            participant.muted = m;
        }
        if let Some(s) = screen_sharing {
            participant.screen_sharing = s;
        }
        let mut participants: Vec<VoiceParticipant> = room.values().cloned().collect();
        participants.sort_by_key(|p| p.user_id);
        Some((server_id, channel_id, participants))
    }

    pub async fn are_in_same_voice_channel(
        &self,
        channel_id: i64,
        user_a: i64,
        user_b: i64,
    ) -> bool {
        let rooms = self.voice_rooms.read().await;
        let Some(room) = rooms.get(&channel_id) else {
            return false;
        };
        room.contains_key(&user_a) && room.contains_key(&user_b)
    }

    pub async fn get_voice_states_for_channels(
        &self,
        channel_ids: &[i64],
    ) -> HashMap<i64, Vec<VoiceParticipant>> {
        let rooms = self.voice_rooms.read().await;
        let mut out = HashMap::new();
        for &cid in channel_ids {
            if let Some(room) = rooms.get(&cid) {
                let mut participants: Vec<VoiceParticipant> = room.values().cloned().collect();
                participants.sort_by_key(|p| p.user_id);
                out.insert(cid, participants);
            }
        }
        out
    }
}
