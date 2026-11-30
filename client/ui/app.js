const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const defaultServerUrl =
  window.location.protocol.startsWith("http") && !window.location.hostname.endsWith("tauri.localhost")
    ? window.location.origin
    : "http://127.0.0.1:3000";

const state = {
  serverUrl: localStorage.getItem("vl_server_url") || defaultServerUrl,
  token: localStorage.getItem("vl_token") || "",
  user: null,
  servers: [],
  activeServerId: null,
  channels: [],
  activeTextChannelId: null,
  messages: [],
  voiceStates: {}, // channelId -> VoiceParticipant[]
  ws: null,
  wsReconnectTimer: null,
  // Voice & WebRTC
  activeVoiceChannelId: null,
  muted: false,
  deafened: false,
  localAudioStream: null,
  localScreenStream: null,
  peers: new Map(), // peerUserId -> { pc, polite, makingOffer, ignoreOffer, username, screenSenders: [], audioEl }
};

const $ = (id) => document.getElementById(id);

const authOverlay = $("auth-overlay");
const appEl = $("app");
const tabLogin = $("tab-login");
const tabRegister = $("tab-register");
const authForm = $("auth-form");
const authSubmit = $("auth-submit");
const authError = $("auth-error");
const serverUrlInput = $("server-url-input");
const usernameInput = $("username-input");
const passwordInput = $("password-input");

let authMode = "login";
serverUrlInput.value = state.serverUrl;

function setAuthMode(mode) {
  authMode = mode;
  tabLogin.classList.toggle("active", mode === "login");
  tabRegister.classList.toggle("active", mode === "register");
  authSubmit.textContent = mode === "login" ? "Login" : "Create Account";
  authError.classList.add("hidden");
}

tabLogin.onclick = () => setAuthMode("login");
tabRegister.onclick = () => setAuthMode("register");

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(`${state.serverUrl}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.token) {
    logout();
    throw new Error("Session expired");
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

authForm.onsubmit = async (e) => {
  e.preventDefault();
  authError.classList.add("hidden");
  state.serverUrl = serverUrlInput.value.trim().replace(/\/+$/, "");
  localStorage.setItem("vl_server_url", state.serverUrl);

  try {
    const endpoint = authMode === "login" ? "/api/auth/login" : "/api/auth/register";
    const data = await api(endpoint, {
      method: "POST",
      body: JSON.stringify({
        username: usernameInput.value.trim(),
        password: passwordInput.value,
      }),
    });
    state.token = data.token;
    state.user = data.user;
    localStorage.setItem("vl_token", state.token);
    await enterWorkspace();
  } catch (err) {
    authError.textContent = err.message;
    authError.classList.remove("hidden");
  }
};

function logout() {
  leaveVoice();
  if (state.wsReconnectTimer) clearTimeout(state.wsReconnectTimer);
  if (state.ws) {
    state.ws.onclose = null;
    state.ws.close();
    state.ws = null;
  }
  state.token = "";
  state.user = null;
  state.servers = [];
  state.activeServerId = null;
  state.channels = [];
  state.activeTextChannelId = null;
  state.messages = [];
  localStorage.removeItem("vl_token");
  appEl.classList.add("hidden");
  authOverlay.classList.remove("hidden");
}

$("btn-logout").onclick = logout;

async function enterWorkspace() {
  authOverlay.classList.add("hidden");
  appEl.classList.remove("hidden");
  $("current-username").textContent = state.user.username;
  $("user-avatar").textContent = state.user.username[0].toUpperCase();
  connectWs();
  await loadServers();
}

function connectWs() {
  if (!state.token) return;
  if (state.ws) {
    state.ws.onclose = null;
    state.ws.close();
  }
  const wsUrl = state.serverUrl.replace(/^http/i, "ws") + `/ws?token=${encodeURIComponent(state.token)}`;
  const ws = new WebSocket(wsUrl);
  state.ws = ws;

  ws.onopen = () => {
    $("ws-status").textContent = "Online";
    $("ws-status").className = "ws-pill online";
  };

  ws.onclose = () => {
    $("ws-status").textContent = "Offline";
    $("ws-status").className = "ws-pill offline";
    if (state.token) {
      state.wsReconnectTimer = setTimeout(connectWs, 2500);
    }
  };

  ws.onmessage = async (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "chat_message") {
      if (msg.message.channel_id === state.activeTextChannelId) {
        state.messages.push(msg.message);
        renderMessages();
      }
    } else if (msg.type === "voice_state") {
      state.voiceStates[msg.channel_id] = msg.participants || [];
      renderChannels();
      if (msg.channel_id === state.activeVoiceChannelId) {
        await syncVoicePeers(msg.participants || []);
        renderVoiceStage();
      }
    } else if (msg.type === "voice_joined") {
      state.voiceStates[msg.channel_id] = msg.peers || [];
      await syncVoicePeers(msg.peers || []);
      renderVoiceStage();
    } else if (msg.type === "rtc_signal") {
      await handleRtcSignal(msg);
    }
  };
}

function sendWs(obj) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(obj));
  }
}

async function loadServers() {
  const data = await api("/api/servers");
  state.servers = data.servers || [];
  renderServers();
  if (state.servers.length > 0) {
    const exists = state.servers.some((s) => s.id === state.activeServerId);
    await selectServer(exists ? state.activeServerId : state.servers[0].id);
  } else {
    state.activeServerId = null;
    state.channels = [];
    state.activeTextChannelId = null;
    renderChannels();
    renderMessages();
  }
}

function renderServers() {
  const list = $("server-list");
  list.innerHTML = "";
  for (const srv of state.servers) {
    const btn = document.createElement("button");
    btn.className = "rail-btn" + (srv.id === state.activeServerId ? " active" : "");
    btn.textContent = srv.name.slice(0, 2).toUpperCase();
    btn.title = srv.name;
    btn.onclick = () => selectServer(srv.id);
    list.appendChild(btn);
  }
}

async function selectServer(serverId) {
  state.activeServerId = serverId;
  renderServers();
  const srv = state.servers.find((s) => s.id === serverId);
  $("current-server-name").textContent = srv ? srv.name : "Server";
  $("btn-copy-invite").classList.toggle("hidden", !srv);
  $("btn-add-text").classList.toggle("hidden", !srv);
  $("btn-add-voice").classList.toggle("hidden", !srv);

  const data = await api(`/api/servers/${serverId}/channels`);
  state.channels = data.channels || [];
  Object.assign(state.voiceStates, data.voice_states || {});
  renderChannels();

  const firstText = state.channels.find((c) => c.kind === "text");
  if (firstText) {
    await selectTextChannel(firstText.id);
  } else {
    state.activeTextChannelId = null;
    $("active-channel-title").textContent = "# no-text-channel";
    $("chat-input").disabled = true;
    $("chat-send-btn").disabled = true;
    state.messages = [];
    renderMessages();
  }
}

function renderChannels() {
  const textBox = $("text-channels");
  const voiceBox = $("voice-channels");
  textBox.innerHTML = "";
  voiceBox.innerHTML = "";

  for (const ch of state.channels) {
    if (ch.kind === "text") {
      const btn = document.createElement("button");
      btn.className = "channel-item" + (ch.id === state.activeTextChannelId ? " active" : "");
      btn.textContent = `# ${ch.name}`;
      btn.onclick = () => selectTextChannel(ch.id);
      textBox.appendChild(btn);
    } else {
      const btn = document.createElement("button");
      btn.className = "channel-item" + (ch.id === state.activeVoiceChannelId ? " active" : "");
      btn.textContent = `🔊 ${ch.name}`;
      btn.onclick = () => joinVoiceChannel(ch);
      voiceBox.appendChild(btn);

      const parts = state.voiceStates[ch.id] || [];
      if (parts.length > 0) {
        const list = document.createElement("div");
        list.className = "voice-members";
        for (const p of parts) {
          const row = document.createElement("div");
          row.className = "voice-member-row";
          const badges = [p.muted ? "Muted" : "", p.screen_sharing ? "LIVE" : ""].filter(Boolean).join(" ");
          row.innerHTML = `<span>${escapeHtml(p.username)}</span><span class="voice-badges">${badges}</span>`;
          list.appendChild(row);
        }
        voiceBox.appendChild(list);
      }
    }
  }
}

async function selectTextChannel(channelId) {
  state.activeTextChannelId = channelId;
  renderChannels();
  const ch = state.channels.find((c) => c.id === channelId);
  $("active-channel-title").textContent = ch ? `# ${ch.name}` : "#";
  $("chat-input").disabled = false;
  $("chat-input").placeholder = ch ? `Message #${ch.name}` : "Message";
  $("chat-send-btn").disabled = false;

  const data = await api(`/api/channels/${channelId}/messages?limit=50`);
  state.messages = data.messages || [];
  renderMessages();
}

function renderMessages() {
  const list = $("messages-list");
  if (!state.activeTextChannelId) {
    list.innerHTML = `<div class="empty-state">Create or join a server to start chatting.</div>`;
    return;
  }
  if (state.messages.length === 0) {
    list.innerHTML = `<div class="empty-state">No messages yet. Say hello!</div>`;
    return;
  }
  list.innerHTML = "";
  for (const m of state.messages) {
    const row = document.createElement("div");
    row.className = "msg-row";
    const time = new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    row.innerHTML = `
      <div class="msg-meta">
        <span class="msg-author">${escapeHtml(m.username)}</span>
        <span class="msg-time">${time}</span>
      </div>
      <div class="msg-body">${escapeHtml(m.content)}</div>
    `;
    list.appendChild(row);
  }
  list.scrollTop = list.scrollHeight;
}

$("chat-form").onsubmit = (e) => {
  e.preventDefault();
  const input = $("chat-input");
  const content = input.value.trim();
  if (!content || !state.activeTextChannelId) return;
  sendWs({ type: "chat_send", channel_id: state.activeTextChannelId, content });
  input.value = "";
};

// ---------------- Modal Helpers ----------------
function openModal(title, placeholder, onSubmit) {
  $("modal-title").textContent = title;
  const input = $("modal-input");
  input.value = "";
  input.placeholder = placeholder;
  $("modal-backdrop").classList.remove("hidden");
  input.focus();

  $("modal-cancel").onclick = () => $("modal-backdrop").classList.add("hidden");
  $("modal-form").onsubmit = async (e) => {
    e.preventDefault();
    const val = input.value.trim();
    if (!val) return;
    try {
      await onSubmit(val);
      $("modal-backdrop").classList.add("hidden");
    } catch (err) {
      alert(err.message);
    }
  };
}

$("btn-create-server").onclick = () =>
  openModal("Create Server", "Server name (e.g. Squad)", async (name) => {
    const data = await api("/api/servers", { method: "POST", body: JSON.stringify({ name }) });
    await loadServers();
    await selectServer(data.server.id);
  });

$("btn-join-server").onclick = () =>
  openModal("Join Server", "Enter 8-char invite code", async (invite_code) => {
    const data = await api("/api/servers/join", { method: "POST", body: JSON.stringify({ invite_code }) });
    await loadServers();
    await selectServer(data.server.id);
  });

$("btn-copy-invite").onclick = async () => {
  const srv = state.servers.find((s) => s.id === state.activeServerId);
  if (!srv) return;
  try {
    await navigator.clipboard.writeText(srv.invite_code);
    $("btn-copy-invite").textContent = `Copied: ${srv.invite_code}`;
    setTimeout(() => { $("btn-copy-invite").textContent = "Invite"; }, 2200);
  } catch {
    prompt("Invite Code (share with friends):", srv.invite_code);
  }
};

$("btn-add-text").onclick = () =>
  openModal("Create Text Channel", "channel-name", async (name) => {
    await api(`/api/servers/${state.activeServerId}/channels`, {
      method: "POST",
      body: JSON.stringify({ name, kind: "text" }),
    });
    await selectServer(state.activeServerId);
  });

$("btn-add-voice").onclick = () =>
  openModal("Create Voice Channel", "Voice room name", async (name) => {
    await api(`/api/servers/${state.activeServerId}/channels`, {
      method: "POST",
      body: JSON.stringify({ name, kind: "voice" }),
    });
    await selectServer(state.activeServerId);
  });

// ---------------- Voice & WebRTC P2P Mesh ----------------
async function ensureLocalMic() {
  if (state.localAudioStream) return state.localAudioStream;
  try {
    state.localAudioStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    state.localAudioStream.getAudioTracks().forEach((t) => (t.enabled = !state.muted));
    return state.localAudioStream;
  } catch (err) {
    console.warn("No microphone available, joining listen-only:", err);
    return null;
  }
}

async function joinVoiceChannel(channel) {
  if (state.activeVoiceChannelId === channel.id) return;
  if (state.activeVoiceChannelId !== null) {
    leaveVoice();
  }
  await ensureLocalMic();
  state.activeVoiceChannelId = channel.id;
  $("voice-bar").classList.remove("hidden");
  $("voice-channel-label").textContent = channel.name;
  $("voice-stage").classList.remove("hidden");
  renderChannels();
  sendWs({ type: "voice_join", channel_id: channel.id });
}

function leaveVoice() {
  if (state.activeVoiceChannelId === null) return;
  sendWs({ type: "voice_leave" });
  state.activeVoiceChannelId = null;

  stopScreenShare(false);

  if (state.localAudioStream) {
    state.localAudioStream.getTracks().forEach((t) => t.stop());
    state.localAudioStream = null;
  }

  for (const peerId of Array.from(state.peers.keys())) {
    closePeer(peerId);
  }
  $("video-grid").innerHTML = "";
  $("participant-strip").innerHTML = "";
  $("voice-bar").classList.add("hidden");
  $("voice-stage").classList.add("hidden");
  renderChannels();
}

$("btn-leave-voice").onclick = leaveVoice;

$("btn-mute").onclick = () => {
  state.muted = !state.muted;
  if (state.localAudioStream) {
    state.localAudioStream.getAudioTracks().forEach((t) => (t.enabled = !state.muted));
  }
  $("btn-mute").classList.toggle("muted", state.muted);
  $("btn-mute").textContent = state.muted ? "Unmute" : "Mic";
  sendWs({ type: "voice_update", muted: state.muted });
};

$("btn-deafen").onclick = () => {
  state.deafened = !state.deafened;
  $("btn-deafen").classList.toggle("muted", state.deafened);
  $("btn-deafen").textContent = state.deafened ? "Deaf" : "Audio";
  for (const peer of state.peers.values()) {
    if (peer.audioEl) peer.audioEl.muted = state.deafened;
  }
};

$("btn-screen").onclick = async () => {
  if (state.localScreenStream) {
    stopScreenShare(true);
  } else {
    await startScreenShare();
  }
};

async function startScreenShare() {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 30, max: 30 } },
      audio: true,
    });
    state.localScreenStream = stream;
    $("btn-screen").classList.add("active");
    $("btn-screen").textContent = "Stop";

    const [videoTrack] = stream.getVideoTracks();
    if (videoTrack) {
      videoTrack.onended = () => stopScreenShare(true);
    }

    upsertVideoTile("local", `${state.user.username} (You)`, stream, true);

    for (const peer of state.peers.values()) {
      for (const track of stream.getTracks()) {
        const sender = peer.pc.addTrack(track, stream);
        peer.screenSenders.push(sender);
      }
    }
    sendWs({ type: "voice_update", screen_sharing: true });
  } catch (err) {
    console.warn("Screen share cancelled or failed:", err);
  }
}

function stopScreenShare(notifyServer) {
  if (!state.localScreenStream) return;
  for (const peer of state.peers.values()) {
    for (const sender of peer.screenSenders) {
      try { peer.pc.removeTrack(sender); } catch {}
    }
    peer.screenSenders = [];
  }
  state.localScreenStream.getTracks().forEach((t) => t.stop());
  state.localScreenStream = null;
  removeVideoTile("local");
  $("btn-screen").classList.remove("active");
  $("btn-screen").textContent = "Share";
  if (notifyServer && state.activeVoiceChannelId !== null) {
    sendWs({ type: "voice_update", screen_sharing: false });
  }
}

async function syncVoicePeers(participants) {
  const activeIds = new Set(participants.map((p) => p.user_id));

  for (const peerId of Array.from(state.peers.keys())) {
    if (!activeIds.has(peerId)) {
      closePeer(peerId);
    }
  }

  for (const p of participants) {
    if (p.user_id === state.user.id) continue;
    if (!state.peers.has(p.user_id)) {
      createPeerConnection(p.user_id, p.username);
    }
  }
}

function createPeerConnection(peerId, peerUsername) {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  const peer = {
    pc,
    username: peerUsername,
    polite: state.user.id < peerId,
    makingOffer: false,
    ignoreOffer: false,
    screenSenders: [],
    audioEl: null,
  };
  state.peers.set(peerId, peer);

  if (state.localAudioStream) {
    for (const track of state.localAudioStream.getTracks()) {
      pc.addTrack(track, state.localAudioStream);
    }
  }
  if (state.localScreenStream) {
    for (const track of state.localScreenStream.getTracks()) {
      peer.screenSenders.push(pc.addTrack(track, state.localScreenStream));
    }
  }

  pc.onicecandidate = ({ candidate }) => {
    if (candidate && state.activeVoiceChannelId !== null) {
      sendWs({
        type: "rtc_signal",
        to_user_id: peerId,
        channel_id: state.activeVoiceChannelId,
        data: { candidate },
      });
    }
  };

  pc.onnegotiationneeded = async () => {
    try {
      peer.makingOffer = true;
      await pc.setLocalDescription();
      if (state.activeVoiceChannelId !== null) {
        sendWs({
          type: "rtc_signal",
          to_user_id: peerId,
          channel_id: state.activeVoiceChannelId,
          data: { description: pc.localDescription },
        });
      }
    } catch (err) {
      console.error("negotiation error:", err);
    } finally {
      peer.makingOffer = false;
    }
  };

  pc.ontrack = ({ track, streams }) => {
    const stream = streams[0] || new MediaStream([track]);
    if (track.kind === "video") {
      upsertVideoTile(`peer-${peerId}`, `${peer.username}'s Screen`, stream, false);
      track.onended = () => removeVideoTile(`peer-${peerId}`);
    } else if (track.kind === "audio") {
      if (!peer.audioEl) {
        const audio = document.createElement("audio");
        audio.autoplay = true;
        audio.muted = state.deafened;
        $("remote-audio-bin").appendChild(audio);
        peer.audioEl = audio;
      }
      peer.audioEl.srcObject = stream;
    }
  };

  return peer;
}

async function handleRtcSignal(msg) {
  if (msg.channel_id !== state.activeVoiceChannelId) return;
  const peerId = msg.from_user_id;
  let peer = state.peers.get(peerId);
  if (!peer) {
    peer = createPeerConnection(peerId, msg.from_username || `User ${peerId}`);
  }
  const { pc } = peer;
  const { description, candidate } = msg.data || {};

  try {
    if (description) {
      const offerCollision =
        description.type === "offer" && (peer.makingOffer || pc.signalingState !== "stable");
      peer.ignoreOffer = !peer.polite && offerCollision;
      if (peer.ignoreOffer) return;

      await pc.setRemoteDescription(description);
      if (description.type === "offer") {
        await pc.setLocalDescription();
        sendWs({
          type: "rtc_signal",
          to_user_id: peerId,
          channel_id: state.activeVoiceChannelId,
          data: { description: pc.localDescription },
        });
      }
    } else if (candidate) {
      try {
        await pc.addIceCandidate(candidate);
      } catch (err) {
        if (!peer.ignoreOffer) throw err;
      }
    }
  } catch (err) {
    console.error("RTC signal error:", err);
  }
}

function closePeer(peerId) {
  const peer = state.peers.get(peerId);
  if (!peer) return;
  peer.pc.close();
  if (peer.audioEl) peer.audioEl.remove();
  removeVideoTile(`peer-${peerId}`);
  state.peers.delete(peerId);
}

function upsertVideoTile(tileId, label, stream, muted) {
  let tile = document.getElementById(`tile-${tileId}`);
  if (!tile) {
    tile = document.createElement("div");
    tile.id = `tile-${tileId}`;
    tile.className = "video-tile";
    tile.onclick = () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else tile.requestFullscreen?.();
    };
    const video = document.createElement("video");
    video.autoplay = true;
    video.playsInline = true;
    video.muted = muted;
    const tag = document.createElement("div");
    tag.className = "video-label";
    tile.appendChild(video);
    tile.appendChild(tag);
    $("video-grid").appendChild(tile);
  }
  tile.querySelector("video").srcObject = stream;
  tile.querySelector(".video-label").textContent = label;
}

function removeVideoTile(tileId) {
  const tile = document.getElementById(`tile-${tileId}`);
  if (tile) tile.remove();
}

function renderVoiceStage() {
  const strip = $("participant-strip");
  strip.innerHTML = "";
  const parts = state.voiceStates[state.activeVoiceChannelId] || [];
  for (const p of parts) {
    const chip = document.createElement("div");
    chip.className = "participant-chip";
    const status = [p.muted ? "Muted" : "Live", p.screen_sharing ? "Sharing" : ""]
      .filter(Boolean)
      .join(" • ");
    chip.textContent = `${p.username} (${status})`;
    strip.appendChild(chip);
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Boot: try resuming saved session
(async function init() {
  if (!state.token) return;
  try {
    const data = await api("/api/auth/me");
    state.user = data.user;
    await enterWorkspace();
  } catch {
    logout();
  }
})();
