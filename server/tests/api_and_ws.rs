use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};
use tower::ServiceExt;

use voicelight_server::{
    auth::LiveKitClaims,
    build_app,
    db::Db,
    state::{AppState, LiveKitConfig, WsHub},
};

async fn test_state() -> AppState {
    AppState {
        db: Db::open_in_memory().await.unwrap(),
        jwt_secret: "test_secret_key_for_voicelight".to_string(),
        hub: Arc::new(WsHub::new()),
        livekit: None,
    }
}

async fn json_request(
    app: &axum::Router,
    method: Method,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        builder = builder.header("Authorization", format!("Bearer {t}"));
    }
    let req = if let Some(b) = body {
        builder
            .header("Content-Type", "application/json")
            .body(Body::from(b.to_string()))
            .unwrap()
    } else {
        builder.body(Body::empty()).unwrap()
    };

    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let val: Value = serde_json::from_slice(&bytes).unwrap_or(json!({}));
    (status, val)
}

#[tokio::test]
async fn auth_register_login_and_me() {
    let app = build_app(test_state().await, None);

    // Register user
    let (status, reg) = json_request(
        &app,
        Method::POST,
        "/api/auth/register",
        None,
        Some(json!({ "username": "alice", "password": "secret123" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let token = reg["token"].as_str().unwrap().to_string();
    assert_eq!(reg["user"]["username"], "alice");

    // Duplicate register rejected
    let (status, _) = json_request(
        &app,
        Method::POST,
        "/api/auth/register",
        None,
        Some(json!({ "username": "alice", "password": "secret123" })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Wrong password rejected
    let (status, _) = json_request(
        &app,
        Method::POST,
        "/api/auth/login",
        None,
        Some(json!({ "username": "alice", "password": "wrongpassword" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Login succeeds
    let (status, login) = json_request(
        &app,
        Method::POST,
        "/api/auth/login",
        None,
        Some(json!({ "username": "alice", "password": "secret123" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(login["token"].as_str().is_some());

    // /api/auth/me works with token, fails without
    let (status, _) = json_request(&app, Method::GET, "/api/auth/me", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, me) = json_request(&app, Method::GET, "/api/auth/me", Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me["user"]["username"], "alice");
}

#[tokio::test]
async fn servers_channels_and_membership_guards() {
    let app = build_app(test_state().await, None);

    let (_, u1) = json_request(
        &app,
        Method::POST,
        "/api/auth/register",
        None,
        Some(json!({ "username": "alice", "password": "secret123" })),
    )
    .await;
    let t1 = u1["token"].as_str().unwrap();

    let (_, u2) = json_request(
        &app,
        Method::POST,
        "/api/auth/register",
        None,
        Some(json!({ "username": "bob", "password": "secret123" })),
    )
    .await;
    let t2 = u2["token"].as_str().unwrap();

    // Alice creates a server
    let (status, srv_res) = json_request(
        &app,
        Method::POST,
        "/api/servers",
        Some(t1),
        Some(json!({ "name": "Squad" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let server_id = srv_res["server"]["id"].as_i64().unwrap();
    let invite = srv_res["server"]["invite_code"].as_str().unwrap().to_string();
    assert_eq!(srv_res["channels"].as_array().unwrap().len(), 2);

    // Bob is denied before joining
    let (status, _) = json_request(
        &app,
        Method::GET,
        &format!("/api/servers/{server_id}/channels"),
        Some(t2),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Bob joins via invite code
    let (status, _) = json_request(
        &app,
        Method::POST,
        "/api/servers/join",
        Some(t2),
        Some(json!({ "invite_code": invite })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // Bob can now list and create channels
    let (status, ch_res) = json_request(
        &app,
        Method::POST,
        &format!("/api/servers/{server_id}/channels"),
        Some(t2),
        Some(json!({ "name": "gaming", "kind": "voice" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(ch_res["channel"]["kind"], "voice");
}

#[tokio::test]
async fn websocket_chat_and_voice_signaling() {
    let state = test_state().await;
    let app = build_app(state.clone(), None);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    // Seed two users and a server with text + voice channels via Db
    let alice = state.db.create_user("alice", "hash1").await.unwrap();
    let bob = state.db.create_user("bob", "hash2").await.unwrap();
    let (srv, channels) = state.db.create_server("Squad", alice.id).await.unwrap();
    state.db.join_server_by_invite(&srv.invite_code, bob.id).await.unwrap();

    let text_ch_id = channels.iter().find(|c| c.kind == "text").unwrap().id;
    let voice_ch_id = channels.iter().find(|c| c.kind == "voice").unwrap().id;

    let t_alice = voicelight_server::auth::create_token(alice.id, "alice", &state.jwt_secret).unwrap();
    let t_bob = voicelight_server::auth::create_token(bob.id, "bob", &state.jwt_secret).unwrap();

    let (mut ws_alice, _) = connect_async(format!("ws://{addr}/ws?token={t_alice}"))
        .await
        .unwrap();
    let (mut ws_bob, _) = connect_async(format!("ws://{addr}/ws?token={t_bob}"))
        .await
        .unwrap();

    // 1. Alice sends a chat message; Bob receives it and it's persisted
    ws_alice
        .send(WsMsg::Text(
            json!({ "type": "chat_send", "channel_id": text_ch_id, "content": "Hello Bob!" })
                .to_string()
                .into(),
        ))
        .await
        .unwrap();

    let bob_msg = tokio::time::timeout(std::time::Duration::from_secs(3), ws_bob.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let parsed: Value = serde_json::from_str(bob_msg.to_text().unwrap()).unwrap();
    assert_eq!(parsed["type"], "chat_message");
    assert_eq!(parsed["message"]["content"], "Hello Bob!");
    assert_eq!(parsed["message"]["username"], "alice");

    // Drain Alice's own chat_message echo
    let _ = ws_alice.next().await;

    let saved = state.db.list_messages(text_ch_id, 10).await.unwrap();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0].content, "Hello Bob!");

    // 2. Both join voice channel and exchange rtc_signal
    ws_alice
        .send(WsMsg::Text(
            json!({ "type": "voice_join", "channel_id": voice_ch_id }).to_string().into(),
        ))
        .await
        .unwrap();
    ws_bob
        .send(WsMsg::Text(
            json!({ "type": "voice_join", "channel_id": voice_ch_id }).to_string().into(),
        ))
        .await
        .unwrap();

    // Wait briefly for both joins to register
    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    assert!(
        state
            .hub
            .are_in_same_voice_channel(voice_ch_id, alice.id, bob.id)
            .await
    );

    ws_alice
        .send(WsMsg::Text(
            json!({
                "type": "rtc_signal",
                "to_user_id": bob.id,
                "channel_id": voice_ch_id,
                "data": { "description": { "type": "offer", "sdp": "v=0" } }
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();

    // Read Bob's messages until we see rtc_signal
    let mut got_signal = false;
    for _ in 0..5 {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(2), ws_bob.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let v: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
        if v["type"] == "rtc_signal" {
            assert_eq!(v["from_user_id"], alice.id);
            assert_eq!(v["data"]["description"]["type"], "offer");
            got_signal = true;
            break;
        }
    }
    assert!(got_signal, "Bob did not receive rtc_signal from Alice");

    // 3. Disconnecting Alice removes her from voice room
    ws_alice.close(None).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    assert!(
        !state
            .hub
            .are_in_same_voice_channel(voice_ch_id, alice.id, bob.id)
            .await
    );
}

#[tokio::test]
async fn livekit_token_generation() {
    let mut state = test_state().await;
    let alice = state.db.create_user("alice", "hash").await.unwrap();
    let (_, channels) = state.db.create_server("Squad", alice.id).await.unwrap();
    let voice_ch_id = channels.iter().find(|c| c.kind == "voice").unwrap().id;
    let t_alice =
        voicelight_server::auth::create_token(alice.id, "alice", &state.jwt_secret).unwrap();

    // 1. Disabled when livekit config is None
    let app_disabled = build_app(state.clone(), None);
    let (status, res) = json_request(
        &app_disabled,
        Method::POST,
        &format!("/api/channels/{voice_ch_id}/livekit-token"),
        Some(&t_alice),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(res["enabled"], false);

    // 2. Enabled returns valid signed LiveKit JWT
    state.livekit = Some(LiveKitConfig {
        url: "wss://example.livekit.cloud".to_string(),
        api_key: "API_TEST_KEY".to_string(),
        api_secret: "API_TEST_SECRET_LONG_ENOUGH".to_string(),
    });
    let app_enabled = build_app(state, None);
    let (status, res) = json_request(
        &app_enabled,
        Method::POST,
        &format!("/api/channels/{voice_ch_id}/livekit-token"),
        Some(&t_alice),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(res["enabled"], true);
    assert_eq!(res["url"], "wss://example.livekit.cloud");
    let lk_jwt = res["token"].as_str().unwrap();

    let decoded = jsonwebtoken::decode::<LiveKitClaims>(
        lk_jwt,
        &jsonwebtoken::DecodingKey::from_secret(b"API_TEST_SECRET_LONG_ENOUGH"),
        &jsonwebtoken::Validation::default(),
    )
    .unwrap();
    assert_eq!(decoded.claims.iss, "API_TEST_KEY");
    assert_eq!(decoded.claims.sub, alice.id.to_string());
    assert_eq!(decoded.claims.name, "alice");
    assert!(decoded.claims.video.room_join);
    assert_eq!(decoded.claims.video.room, format!("voicelight-ch-{voice_ch_id}"));
}

#[tokio::test]
async fn delete_server_and_message_permissions() {
    let state = test_state().await;
    let alice = state.db.create_user("alice", "hash1").await.unwrap();
    let bob = state.db.create_user("bob", "hash2").await.unwrap();
    let (srv, channels) = state.db.create_server("Squad", alice.id).await.unwrap();
    state.db.join_server_by_invite(&srv.invite_code, bob.id).await.unwrap();
    let text_ch_id = channels.iter().find(|c| c.kind == "text").unwrap().id;

    let msg_alice = state
        .db
        .create_message(text_ch_id, alice.id, "alice", "hi")
        .await
        .unwrap();
    let msg_bob = state
        .db
        .create_message(text_ch_id, bob.id, "bob", "hey")
        .await
        .unwrap();

    let t_alice =
        voicelight_server::auth::create_token(alice.id, "alice", &state.jwt_secret).unwrap();
    let t_bob = voicelight_server::auth::create_token(bob.id, "bob", &state.jwt_secret).unwrap();
    let app = build_app(state, None);

    // Bob cannot delete Alice's message
    let (status, _) = json_request(
        &app,
        Method::DELETE,
        &format!("/api/messages/{}", msg_alice.id),
        Some(&t_bob),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Bob can delete his own message
    let (status, _) = json_request(
        &app,
        Method::DELETE,
        &format!("/api/messages/{}", msg_bob.id),
        Some(&t_bob),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // Bob cannot delete Alice's server
    let (status, _) = json_request(
        &app,
        Method::DELETE,
        &format!("/api/servers/{}", srv.id),
        Some(&t_bob),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Alice (owner) can delete her server
    let (status, _) = json_request(
        &app,
        Method::DELETE,
        &format!("/api/servers/{}", srv.id),
        Some(&t_alice),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
}
