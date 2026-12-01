import { RnnoiseWorkletNode, loadRnnoise } from "./rnnoise/index.js";

const RENDER_SERVER_URL = "https://voicelight.onrender.com";
const DEFAULT_SERVER_URL =
  window.location.protocol.startsWith("http") &&
  !window.location.hostname.endsWith("tauri.localhost") &&
  window.location.hostname !== "localhost"
    ? window.location.origin
    : RENDER_SERVER_URL;

const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  {
    urls: "turn:openrelay.metered.ca:80",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
  {
    urls: "turn:openrelay.metered.ca:443",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
  {
    urls: "turn:openrelay.metered.ca:443?transport=tcp",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
];

const ICONS = {
  hash: `<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/></svg>`,
  speaker: `<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
  micOn: `<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>`,
  micOff: `<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>`,
  headsetOn: `<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>`,
  headsetOff: `<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>`,
  screen: `<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
  stop: `<svg class="icon-sm" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>`,
  trash: `<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`,
};

const state = {
  serverUrl: DEFAULT_SERVER_URL,
  token: localStorage.getItem("vl_token") || "",
  user: null,
  servers: [],
  activeServerId: null,
  channels: [],
  activeTextChannelId: null,
  messages: [],
  voiceStates: {},
  ws: null,
  wsReconnectTimer: null,
  stageExpanded: false,
  // Audio Settings
  inputDeviceId: localStorage.getItem("vl_input_device") || "",
  outputDeviceId: localStorage.getItem("vl_output_device") || "",
  inputVolume: parseFloat(localStorage.getItem("vl_input_vol") || "1.3"),
  outputVolume: parseFloat(localStorage.getItem("vl_output_vol") || "1.0"),
  aiNoiseEnabled: localStorage.getItem("vl_ai_noise") !== "false",
  noiseGateEnabled: localStorage.getItem("vl_noise_gate") === "true",
  gateThreshold: parseFloat(localStorage.getItem("vl_gate_threshold") || "0.006"),
  nativeCaptureEnabled: localStorage.getItem("vl_native_capture") === "true",
  peerVolumes: JSON.parse(localStorage.getItem("vl_peer_vols") || "{}"),
  // Voice & WebRTC
  activeVoiceChannelId: null,
  muted: false,
  mutedBeforeDeafen: false,
  deafened: false,
  localAudioStream: null,
  rawMicStream: null,
  audioCtx: null,
  rnnoiseNode: null,
  rnnoiseWasmBinary: null,
  remoteAudioCtx: null,
  inputGainNode: null,
  noiseGateTimer: null,
  localScreenStream: null,
  nativeCaptureTimer: null,
  nativeCaptureCanvas: null,
  testingMic: false,
  testAudioEl: null,
  peers: new Map(), // peerUserId -> { pc, polite, makingOffer, ignoreOffer, username, screenSenders: [], audioEl }
  useLiveKit: false,
  lkRoom: null,
  lkPeers: new Map(), // peerUserId -> { audioEl, rawAudioEl, sourceNode, gainNode }
  lkLocalScreenPub: null,
};

const $ = (id) => document.getElementById(id);

const authOverlay = $("auth-overlay");
const appEl = $("app");
const tabLogin = $("tab-login");
const tabRegister = $("tab-register");
const authForm = $("auth-form");
const authSubmit = $("auth-submit");
const authError = $("auth-error");
const usernameInput = $("username-input");
const passwordInput = $("password-input");

let authMode = "login";

function updateVoiceButtonsUI() {
  $("btn-mute").innerHTML = state.muted ? ICONS.micOff : ICONS.micOn;
  $("btn-mute").classList.toggle("muted", state.muted);
  $("btn-deafen").innerHTML = state.deafened ? ICONS.headsetOff : ICONS.headsetOn;
  $("btn-deafen").classList.toggle("muted", state.deafened);
  $("btn-screen").innerHTML = state.localScreenStream ? ICONS.stop : ICONS.screen;
  $("btn-screen").classList.toggle("active", Boolean(state.localScreenStream));
}

updateVoiceButtonsUI();

function unlockAudioPlayback() {
  if (state.audioCtx && state.audioCtx.state === "suspended") {
    state.audioCtx.resume().catch(() => {});
  }
  if (state.remoteAudioCtx && state.remoteAudioCtx.state === "suspended") {
    state.remoteAudioCtx.resume().catch(() => {});
  }
  for (const peer of state.peers.values()) {
    if (peer.audioEl && peer.audioEl.paused && peer.audioEl.srcObject) {
      peer.audioEl.play().catch(() => {});
    }
  }
  for (const peer of state.lkPeers.values()) {
    if (peer.audioEl && peer.audioEl.paused && peer.audioEl.srcObject) {
      peer.audioEl.play().catch(() => {});
    }
  }
  for (const v of document.querySelectorAll("#video-grid video")) {
    if (v.paused && v.srcObject) {
      v.play().catch(() => {});
    }
  }
}

document.addEventListener("pointerdown", unlockAudioPlayback, { passive: true });
document.addEventListener("keydown", unlockAudioPlayback, { passive: true });

function showToast(message, isError = false) {
  const el = document.createElement("div");
  el.className = "toast" + (isError ? " error" : "");
  el.textContent = message;
  $("toast-container").appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function playSound(kind) {
  if (state.deafened) return;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  try {
    if (!state.remoteAudioCtx) {
      state.remoteAudioCtx = new AudioCtx({ latencyHint: "interactive" });
    }
    const ctx = state.remoteAudioCtx;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    const notes = kind === "join" ? [523.25, 659.25] : [587.33, 440.0];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const t = now + idx * 0.085;
      const vol = Math.max(0.02, 0.12 * state.outputVolume);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(vol, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.15);
    });
  } catch {}
}

function setAuthMode(mode) {
  authMode = mode;
  tabLogin.classList.toggle("active", mode === "login");
  tabRegister.classList.toggle("active", mode === "register");
  authSubmit.textContent = mode === "login" ? "Đăng nhập" : "Tạo tài khoản";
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
    throw new Error("Phiên đăng nhập đã hết hạn");
  }
  if (!res.ok) {
    throw new Error(data.error || `Lỗi kết nối (${res.status})`);
  }
  return data;
}

authForm.onsubmit = async (e) => {
  e.preventDefault();
  authError.classList.add("hidden");
  authSubmit.disabled = true;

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
  } finally {
    authSubmit.disabled = false;
  }
};

function logout() {
  leaveVoice();
  stopMicTest();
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
  $("boot-splash").classList.add("hidden");
  appEl.classList.add("hidden");
  authOverlay.classList.remove("hidden");
}

$("btn-logout").onclick = logout;

async function enterWorkspace() {
  $("boot-splash").classList.add("hidden");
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
    } else if (msg.type === "chat_message_deleted") {
      if (msg.channel_id === state.activeTextChannelId) {
        state.messages = state.messages.filter((m) => m.id !== msg.message_id);
        renderMessages();
      }
    } else if (msg.type === "voice_state") {
      const prevParts = state.voiceStates[msg.channel_id] || [];
      const nextParts = msg.participants || [];
      if (msg.channel_id === state.activeVoiceChannelId && state.user) {
        const prevIds = new Set(prevParts.map((p) => p.user_id));
        const nextIds = new Set(nextParts.map((p) => p.user_id));
        const someoneJoined = nextParts.some((p) => p.user_id !== state.user.id && !prevIds.has(p.user_id));
        const someoneLeft = prevParts.some((p) => p.user_id !== state.user.id && !nextIds.has(p.user_id));
        if (someoneJoined) playSound("join");
        else if (someoneLeft) playSound("leave");
      }
      state.voiceStates[msg.channel_id] = nextParts;
      renderChannels();
      if (msg.channel_id === state.activeVoiceChannelId) {
        await syncVoicePeers(nextParts);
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
  $("current-server-name").textContent = srv ? srv.name : "Máy chủ";
  $("btn-copy-invite").classList.toggle("hidden", !srv);
  $("btn-delete-server").classList.toggle("hidden", !(srv && state.user && srv.owner_id === state.user.id));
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
    $("active-channel-title").textContent = "# chưa có kênh chat";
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
      btn.innerHTML = `${ICONS.hash}<span>${escapeHtml(ch.name)}</span>`;
      btn.onclick = () => selectTextChannel(ch.id);
      textBox.appendChild(btn);
    } else {
      const btn = document.createElement("button");
      btn.className = "channel-item" + (ch.id === state.activeVoiceChannelId ? " active" : "");
      btn.innerHTML = `${ICONS.speaker}<span>${escapeHtml(ch.name)}</span>`;
      btn.onclick = () => joinVoiceChannel(ch);
      voiceBox.appendChild(btn);

      const parts = state.voiceStates[ch.id] || [];
      if (parts.length > 0) {
        const list = document.createElement("div");
        list.className = "voice-members";
        for (const p of parts) {
          const item = document.createElement("div");
          item.className = "voice-member-item";
          const row = document.createElement("div");
          row.className = "voice-member-row";
          const badges = [p.muted ? "Tắt mic" : "", p.screen_sharing ? "LIVE" : ""].filter(Boolean).join(" • ");
          row.innerHTML = `<span>${escapeHtml(p.username)}</span><span class="voice-badges ${p.screen_sharing ? "live" : ""}">${badges}</span>`;
          item.appendChild(row);
          if (state.user && p.user_id !== state.user.id && ch.id === state.activeVoiceChannelId) {
            item.appendChild(createPeerVolumeControl(p.user_id, p.username));
          }
          list.appendChild(item);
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
  $("chat-input").placeholder = ch ? `Nhắn tin vào #${ch.name}` : "Nhắn tin";
  $("chat-send-btn").disabled = false;

  const data = await api(`/api/channels/${channelId}/messages?limit=50`);
  state.messages = data.messages || [];
  renderMessages();
}

function renderMessages() {
  const list = $("messages-list");
  if (!state.activeTextChannelId) {
    list.innerHTML = `<div class="empty-state">Tạo hoặc tham gia một máy chủ để bắt đầu trò chuyện.</div>`;
    return;
  }
  if (state.messages.length === 0) {
    list.innerHTML = `<div class="empty-state">Chưa có tin nhắn nào. Hãy gửi lời chào!</div>`;
    return;
  }
  list.innerHTML = "";
  const srv = state.servers.find((s) => s.id === state.activeServerId);
  const isOwner = Boolean(srv && state.user && srv.owner_id === state.user.id);
  for (const m of state.messages) {
    const row = document.createElement("div");
    row.className = "msg-row";
    const time = new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const initial = (m.username || "?")[0].toUpperCase();
    row.innerHTML = `
      <div class="msg-avatar">${escapeHtml(initial)}</div>
      <div class="msg-content">
        <div class="msg-meta">
          <span class="msg-author">${escapeHtml(m.username)}</span>
          <span class="msg-time">${time}</span>
        </div>
        <div class="msg-body">${escapeHtml(m.content)}</div>
      </div>
    `;
    if (state.user && (m.user_id === state.user.id || isOwner)) {
      const delBtn = document.createElement("button");
      delBtn.className = "icon-btn danger-soft msg-delete-btn";
      delBtn.type = "button";
      delBtn.title = "Xóa tin nhắn";
      delBtn.innerHTML = ICONS.trash;
      delBtn.onclick = async () => {
        try {
          await api(`/api/messages/${m.id}`, { method: "DELETE" });
        } catch (err) {
          showToast(err.message, true);
        }
      };
      row.appendChild(delBtn);
    }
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
      showToast(err.message, true);
    }
  };
}

$("btn-create-server").onclick = () =>
  openModal("Tạo máy chủ", "Tên máy chủ (VD: Squad)", async (name) => {
    const data = await api("/api/servers", { method: "POST", body: JSON.stringify({ name }) });
    await loadServers();
    await selectServer(data.server.id);
    showToast(`Đã tạo máy chủ "${data.server.name}"`);
  });

$("btn-join-server").onclick = () =>
  openModal("Tham gia máy chủ", "Nhập mã mời 8 ký tự", async (invite_code) => {
    const data = await api("/api/servers/join", { method: "POST", body: JSON.stringify({ invite_code }) });
    await loadServers();
    await selectServer(data.server.id);
    showToast(`Đã tham gia "${data.server.name}"`);
  });

$("btn-copy-invite").onclick = async () => {
  const srv = state.servers.find((s) => s.id === state.activeServerId);
  if (!srv) return;
  try {
    await navigator.clipboard.writeText(srv.invite_code);
    showToast(`Đã sao chép mã mời: ${srv.invite_code}`);
  } catch {
    prompt("Mã mời (gửi cho bạn bè):", srv.invite_code);
  }
};

$("btn-delete-server").onclick = async () => {
  const srv = state.servers.find((s) => s.id === state.activeServerId);
  if (!srv) return;
  if (!confirm(`Bạn có chắc muốn xóa máy chủ "${srv.name}"? Toàn bộ kênh và tin nhắn sẽ bị xóa vĩnh viễn.`)) {
    return;
  }
  try {
    await api(`/api/servers/${srv.id}`, { method: "DELETE" });
    showToast(`Đã xóa máy chủ "${srv.name}"`);
    state.activeServerId = null;
    await loadServers();
  } catch (err) {
    showToast(err.message, true);
  }
};

$("btn-add-text").onclick = () =>
  openModal("Tạo kênh chat", "Tên kênh (VD: chung)", async (name) => {
    await api(`/api/servers/${state.activeServerId}/channels`, {
      method: "POST",
      body: JSON.stringify({ name, kind: "text" }),
    });
    await selectServer(state.activeServerId);
  });

$("btn-add-voice").onclick = () =>
  openModal("Tạo kênh voice", "Tên phòng voice", async (name) => {
    await api(`/api/servers/${state.activeServerId}/channels`, {
      method: "POST",
      body: JSON.stringify({ name, kind: "voice" }),
    });
    await selectServer(state.activeServerId);
  });

// ---------------- Audio Settings & Devices ----------------
async function applyOutputSettingsToAudio(audioEl) {
  if (!audioEl) return;
  audioEl.volume = Math.max(0, Math.min(1, state.outputVolume));
  audioEl.muted = state.deafened;
  if (state.outputDeviceId && typeof audioEl.setSinkId === "function") {
    try {
      await audioEl.setSinkId(state.outputDeviceId);
    } catch (err) {
      console.warn("setSinkId failed:", err);
    }
  }
}

async function refreshAudioDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const inSel = $("select-input-device");
  const outSel = $("select-output-device");
  inSel.innerHTML = "";
  outSel.innerHTML = "";

  const inputs = devices.filter((d) => d.kind === "audioinput");
  const outputs = devices.filter((d) => d.kind === "audiooutput");

  const defIn = document.createElement("option");
  defIn.value = "";
  defIn.textContent = "Mặc định hệ thống";
  inSel.appendChild(defIn);

  inputs.forEach((d, idx) => {
    const opt = document.createElement("option");
    opt.value = d.deviceId;
    opt.textContent = d.label || `Microphone ${idx + 1}`;
    inSel.appendChild(opt);
  });
  inSel.value = state.inputDeviceId;

  const defOut = document.createElement("option");
  defOut.value = "";
  defOut.textContent = "Mặc định hệ thống";
  outSel.appendChild(defOut);

  outputs.forEach((d, idx) => {
    const opt = document.createElement("option");
    opt.value = d.deviceId;
    opt.textContent = d.label || `Loa / Tai nghe ${idx + 1}`;
    outSel.appendChild(opt);
  });
  outSel.value = state.outputDeviceId;
}

function syncSettingsUI() {
  $("slider-input-vol").value = Math.round(state.inputVolume * 100);
  $("val-input-vol").textContent = `${Math.round(state.inputVolume * 100)}%`;
  $("slider-output-vol").value = Math.round(state.outputVolume * 100);
  $("val-output-vol").textContent = `${Math.round(state.outputVolume * 100)}%`;
  $("chk-ai-noise").checked = state.aiNoiseEnabled;
  $("chk-noise-gate").checked = state.noiseGateEnabled;
  const threshPct = Math.round(state.gateThreshold * 1000);
  $("slider-gate-threshold").value = threshPct;
  $("val-gate-threshold").textContent = `${(threshPct / 10).toFixed(1)}%`;
  $("mic-meter-threshold").style.left = `${Math.min(100, threshPct * 2)}%`;

  const isDesktop = Boolean(window.__TAURI__?.core?.invoke);
  $("desktop-settings-section").classList.toggle("hidden", !isDesktop);
  if (isDesktop) {
    $("chk-native-capture").checked = state.nativeCaptureEnabled;
    window.__TAURI__.core
      .invoke("get_app_version")
      .then((v) => ($("app-version-label").textContent = `v${v}`))
      .catch(() => {});
  }
}

$("btn-settings").onclick = async () => {
  syncSettingsUI();
  $("settings-modal").classList.remove("hidden");
  // Ensure mic is active so device labels & live meter work
  if (!state.localAudioStream) {
    await ensureLocalMic(true);
  }
  await refreshAudioDevices();
};

$("settings-close").onclick = () => {
  stopMicTest();
  $("settings-modal").classList.add("hidden");
  if (state.activeVoiceChannelId === null) {
    teardownMicPipeline();
  }
};

$("select-input-device").onchange = async (e) => {
  state.inputDeviceId = e.target.value;
  localStorage.setItem("vl_input_device", state.inputDeviceId);
  if (state.lkRoom) {
    await state.lkRoom.switchActiveDevice("audioinput", state.inputDeviceId || "default").catch(() => {});
  } else {
    await reacquireMicAndReplaceTracks();
  }
};

$("select-output-device").onchange = async (e) => {
  state.outputDeviceId = e.target.value;
  localStorage.setItem("vl_output_device", state.outputDeviceId);
  for (const peer of state.peers.values()) {
    await applyOutputSettingsToAudio(peer.audioEl);
  }
  for (const peer of state.lkPeers.values()) {
    await applyOutputSettingsToAudio(peer.audioEl);
  }
  if (state.testAudioEl) await applyOutputSettingsToAudio(state.testAudioEl);
};

$("slider-input-vol").oninput = (e) => {
  state.inputVolume = parseInt(e.target.value, 10) / 100;
  localStorage.setItem("vl_input_vol", String(state.inputVolume));
  $("val-input-vol").textContent = `${e.target.value}%`;
  if (state.inputGainNode && state.audioCtx) {
    state.inputGainNode.gain.setTargetAtTime(state.inputVolume, state.audioCtx.currentTime, 0.015);
  }
};

$("slider-output-vol").oninput = async (e) => {
  state.outputVolume = parseInt(e.target.value, 10) / 100;
  localStorage.setItem("vl_output_vol", String(state.outputVolume));
  $("val-output-vol").textContent = `${e.target.value}%`;
  for (const peer of state.peers.values()) {
    if (peer.audioEl) peer.audioEl.volume = state.outputVolume;
  }
  for (const peer of state.lkPeers.values()) {
    if (peer.audioEl) peer.audioEl.volume = state.outputVolume;
  }
  if (state.testAudioEl) state.testAudioEl.volume = state.outputVolume;
};

$("chk-ai-noise").onchange = async (e) => {
  state.aiNoiseEnabled = e.target.checked;
  localStorage.setItem("vl_ai_noise", String(state.aiNoiseEnabled));
  await reacquireMicAndReplaceTracks();
};

$("chk-noise-gate").onchange = (e) => {
  state.noiseGateEnabled = e.target.checked;
  localStorage.setItem("vl_noise_gate", String(state.noiseGateEnabled));
};

$("chk-native-capture").onchange = (e) => {
  state.nativeCaptureEnabled = e.target.checked;
  localStorage.setItem("vl_native_capture", String(state.nativeCaptureEnabled));
};

$("btn-check-update").onclick = async () => {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;
  const statusEl = $("update-status-text");
  const installBtn = $("btn-install-update");
  statusEl.textContent = "Đang kiểm tra bản cập nhật...";
  installBtn.classList.add("hidden");
  try {
    const newVer = await invoke("check_update");
    if (newVer) {
      statusEl.textContent = `Đã có bản mới v${newVer}!`;
      installBtn.classList.remove("hidden");
    } else {
      statusEl.textContent = "Bạn đang dùng phiên bản mới nhất.";
    }
  } catch (err) {
    statusEl.textContent = `Không kiểm tra được: ${err}`;
  }
};

$("btn-install-update").onclick = async () => {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;
  $("update-status-text").textContent = "Đang tải và cài đặt bản cập nhật...";
  $("btn-install-update").disabled = true;
  try {
    await invoke("install_update");
  } catch (err) {
    $("update-status-text").textContent = `Lỗi cập nhật: ${err}`;
    $("btn-install-update").disabled = false;
  }
};

$("slider-gate-threshold").oninput = (e) => {
  const val = parseInt(e.target.value, 10);
  state.gateThreshold = val / 1000;
  localStorage.setItem("vl_gate_threshold", String(state.gateThreshold));
  $("val-gate-threshold").textContent = `${(val / 10).toFixed(1)}%`;
  $("mic-meter-threshold").style.left = `${Math.min(100, val * 2)}%`;
};

function stopMicTest() {
  state.testingMic = false;
  $("btn-test-mic").textContent = "Nghe thử Mic";
  $("btn-test-mic").classList.remove("active");
  if (state.testAudioEl) {
    state.testAudioEl.pause();
    state.testAudioEl.srcObject = null;
    state.testAudioEl.remove();
    state.testAudioEl = null;
  }
}

$("btn-test-mic").onclick = async () => {
  if (state.testingMic) {
    stopMicTest();
    return;
  }
  const stream = await ensureLocalMic(true);
  if (!stream) return;
  const audio = document.createElement("audio");
  audio.autoplay = true;
  audio.srcObject = stream;
  await applyOutputSettingsToAudio(audio);
  audio.muted = false;
  $("remote-audio-bin").appendChild(audio);
  audio.play().catch(() => {});
  state.testAudioEl = audio;
  state.testingMic = true;
  $("btn-test-mic").textContent = "Dừng nghe thử";
  $("btn-test-mic").classList.add("active");
};

// ---------------- Stage Expand / Theater Mode ----------------
function setStageExpanded(expanded) {
  state.stageExpanded = expanded;
  $("voice-stage").classList.toggle("expanded", expanded);
  $("chat-panel").classList.toggle("hidden", expanded);
  $("btn-stage-expand").textContent = expanded ? "Hiện Chat" : "Toàn vùng";
  $("btn-toggle-stage-full").textContent = expanded ? "Hiện Chat" : "Mở rộng Stage";
}

$("btn-stage-expand").onclick = () => setStageExpanded(!state.stageExpanded);
$("btn-toggle-stage-full").onclick = () => setStageExpanded(!state.stageExpanded);

// ---------------- Voice & WebRTC P2P Mesh ----------------
function teardownMicPipeline() {
  if (state.noiseGateTimer) {
    clearInterval(state.noiseGateTimer);
    state.noiseGateTimer = null;
  }
  if (state.rnnoiseNode) {
    try {
      state.rnnoiseNode.destroy();
      state.rnnoiseNode.disconnect();
    } catch {}
    state.rnnoiseNode = null;
  }
  if (state.audioCtx) {
    state.audioCtx.close().catch(() => {});
    state.audioCtx = null;
  }
  state.inputGainNode = null;
  if (state.rawMicStream) {
    state.rawMicStream.getTracks().forEach((t) => t.stop());
    state.rawMicStream = null;
  }
  if (state.localAudioStream) {
    state.localAudioStream.getTracks().forEach((t) => t.stop());
    state.localAudioStream = null;
  }
  $("mic-meter-fill").style.width = "0%";
}

async function buildFilteredMicStream(rawStream, forceGraph = false) {
  if (
    !forceGraph &&
    !state.aiNoiseEnabled &&
    !state.noiseGateEnabled &&
    Math.abs(state.inputVolume - 1.0) < 0.01
  ) {
    return rawStream;
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return rawStream;

  let ctx;
  try {
    ctx = new AudioCtx({ sampleRate: 48000, latencyHint: "interactive" });
  } catch {
    ctx = new AudioCtx({ latencyHint: "interactive" });
  }
  if (ctx.state === "suspended") {
    await ctx.resume().catch(() => {});
  }

  const source = ctx.createMediaStreamSource(rawStream);

  // Cut low-frequency fan/desk hum below 85 Hz
  const highpass = ctx.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = 85;
  highpass.Q.value = 0.7;

  // Optional AI RNNoise node (requires 48kHz)
  let postFilterNode = highpass;
  if (state.aiNoiseEnabled && ctx.sampleRate === 48000 && ctx.audioWorklet) {
    try {
      if (!state.rnnoiseWasmBinary) {
        state.rnnoiseWasmBinary = await loadRnnoise({
          url: "./rnnoise/rnnoise.wasm",
          simdUrl: "./rnnoise/rnnoise.wasm",
        });
      }
      await ctx.audioWorklet.addModule("./rnnoise/workletProcessor.js");
      const rnnoise = new RnnoiseWorkletNode(ctx, {
        maxChannels: 1,
        wasmBinary: state.rnnoiseWasmBinary,
      });
      highpass.connect(rnnoise);
      state.rnnoiseNode = rnnoise;
      postFilterNode = rnnoise;
    } catch (err) {
      console.warn("RNNoise init failed, falling back to highpass+compressor:", err);
    }
  }

  // Gentle voice leveling
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -24;
  compressor.ratio.value = 4;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.15;

  // Input volume gain (0% - 300%)
  const inputGain = ctx.createGain();
  inputGain.gain.value = state.inputVolume;

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  const timeData = new Uint8Array(analyser.fftSize);

  const gateGain = ctx.createGain();
  gateGain.gain.value = state.noiseGateEnabled ? 0 : 1;

  const dest = ctx.createMediaStreamDestination();
  source.connect(highpass);
  postFilterNode.connect(compressor);
  compressor.connect(inputGain);
  inputGain.connect(analyser);
  inputGain.connect(gateGain);
  gateGain.connect(dest);

  let holdUntil = 0;
  const gateTimer = setInterval(() => {
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    analyser.getByteTimeDomainData(timeData);
    let sumSq = 0;
    for (let i = 0; i < timeData.length; i++) {
      const v = (timeData[i] - 128) / 128;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / timeData.length);
    const now = performance.now();

    if (!$("settings-modal").classList.contains("hidden")) {
      $("mic-meter-fill").style.width = `${Math.min(100, rms * 2000)}%`;
    }

    if (!state.noiseGateEnabled) {
      gateGain.gain.setTargetAtTime(1, ctx.currentTime, 0.015);
      return;
    }

    if (rms > state.gateThreshold) {
      holdUntil = now + 320;
      gateGain.gain.setTargetAtTime(1, ctx.currentTime, 0.015);
    } else if (now > holdUntil) {
      gateGain.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
    }
  }, 25);

  state.audioCtx = ctx;
  state.inputGainNode = inputGain;
  state.noiseGateTimer = gateTimer;
  return dest.stream;
}

async function ensureLocalMic(silent = false) {
  if (state.localAudioStream) return state.localAudioStream;
  try {
    const audioConstraints = {
      echoCancellation: true,
      noiseSuppression: !state.aiNoiseEnabled,
      autoGainControl: true,
    };
    if (state.inputDeviceId) {
      audioConstraints.deviceId = { exact: state.inputDeviceId };
    }
    const raw = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints,
      video: false,
    });
    state.rawMicStream = raw;
    const settingsOpen = !$("settings-modal").classList.contains("hidden");
    state.localAudioStream = await buildFilteredMicStream(raw, settingsOpen);
    state.localAudioStream.getAudioTracks().forEach((t) => (t.enabled = !state.muted));
    return state.localAudioStream;
  } catch (err) {
    if (!silent) {
      showToast(`Không mở được Mic (${err.name || err.message}) — chế độ chỉ nghe`, true);
    } else {
      showToast(`Không mở được Mic: ${err.message}`, true);
    }
    return null;
  }
}

async function reacquireMicAndReplaceTracks() {
  teardownMicPipeline();
  const stream = await ensureLocalMic(false);
  if (!stream) return;
  const newTrack = stream.getAudioTracks()[0];
  if (!newTrack) return;

  if (state.lkRoom && window.LivekitClient) {
    const micPub = state.lkRoom.localParticipant.getTrackPublication(
      window.LivekitClient.Track.Source.Microphone
    );
    if (micPub?.track) {
      await micPub.track.replaceTrack(newTrack).catch(() => {});
    }
  } else {
    for (const peer of state.peers.values()) {
      const audioSender = peer.pc.getSenders().find((s) => s.track && s.track.kind === "audio");
      if (audioSender) {
        await audioSender.replaceTrack(newTrack).catch(() => {});
      } else {
        peer.pc.addTrack(newTrack, stream);
      }
    }
  }
  if (state.testingMic && state.testAudioEl) {
    state.testAudioEl.srcObject = stream;
    state.testAudioEl.play().catch(() => {});
  }
}

async function connectLiveKitRoom(lkUrl, lkToken) {
  const { Room, RoomEvent, Track } = window.LivekitClient;
  const room = new Room({
    adaptiveStream: false,
    dynacast: true,
    audioCaptureDefaults: {
      deviceId: state.inputDeviceId || undefined,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  room.on(RoomEvent.TrackSubscribed, async (track, publication, participant) => {
    const peerKey = String(participant.identity);
    const peerName = participant.name || `User ${peerKey}`;
    if (track.kind === Track.Kind.Video) {
      const stream = new MediaStream([track.mediaStreamTrack]);
      upsertVideoTile(`peer-${peerKey}`, `${peerName} đang share màn hình`, stream, true);
      setStageExpanded(true);
    } else if (track.kind === Track.Kind.Audio) {
      let peer = state.lkPeers.get(peerKey);
      if (!peer) {
        peer = { audioEl: null, rawAudioEl: null, sourceNode: null, gainNode: null };
        state.lkPeers.set(peerKey, peer);
      }
      await setupPeerAudio(peerKey, peer, new MediaStream([track.mediaStreamTrack]));
    }
  });

  room.on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
    const peerKey = String(participant.identity);
    if (track.kind === Track.Kind.Video) {
      removeVideoTile(`peer-${peerKey}`);
    } else if (track.kind === Track.Kind.Audio) {
      const peer = state.lkPeers.get(peerKey);
      if (peer) {
        if (peer.sourceNode) {
          try { peer.sourceNode.disconnect(); } catch {}
        }
        if (peer.rawAudioEl) peer.rawAudioEl.remove();
        if (peer.audioEl) peer.audioEl.remove();
        state.lkPeers.delete(peerKey);
      }
    }
  });

  room.on(RoomEvent.LocalTrackPublished, (publication) => {
    if (publication.source === Track.Source.ScreenShare && publication.track) {
      const stream = new MediaStream([publication.track.mediaStreamTrack]);
      state.localScreenStream = stream;
      upsertVideoTile("local", `${state.user.username} (Bạn)`, stream, true);
      setStageExpanded(true);
      updateVoiceButtonsUI();
      $("btn-stage-share").textContent = "Dừng Share";
      sendWs({ type: "voice_update", screen_sharing: true });
    }
  });

  room.on(RoomEvent.LocalTrackUnpublished, (publication) => {
    if (publication.source === Track.Source.ScreenShare) {
      state.localScreenStream = null;
      state.lkLocalScreenPub = null;
      removeVideoTile("local");
      updateVoiceButtonsUI();
      $("btn-stage-share").textContent = "Share màn hình";
      if (state.activeVoiceChannelId !== null) {
        sendWs({ type: "voice_update", screen_sharing: false });
      }
    }
  });

  room.on(RoomEvent.ConnectionStateChanged, () => {
    renderVoiceStage();
  });

  await room.connect(lkUrl, lkToken);
  state.lkRoom = room;
  playSound("join");
  if (state.aiNoiseEnabled || state.noiseGateEnabled || Math.abs(state.inputVolume - 1.0) >= 0.01) {
    const filtered = await ensureLocalMic(false);
    const micTrack = filtered?.getAudioTracks()[0];
    if (micTrack) {
      await room.localParticipant
        .publishTrack(micTrack, { source: Track.Source.Microphone, dtx: true, red: true })
        .catch((err) => showToast(`Không mở được Mic (${err.message})`, true));
      return;
    }
  }
  await room.localParticipant.setMicrophoneEnabled(!state.muted).catch((err) => {
    showToast(`Không mở được Mic (${err.message}) — chế độ chỉ nghe`, true);
  });
}

async function joinVoiceChannel(channel) {
  if (state.activeVoiceChannelId === channel.id) return;
  if (state.activeVoiceChannelId !== null) {
    leaveVoice();
  }

  state.activeVoiceChannelId = channel.id;
  $("voice-bar").classList.remove("hidden");
  $("voice-channel-label").textContent = channel.name;
  $("voice-stage").classList.remove("hidden");
  $("btn-toggle-stage-full").classList.remove("hidden");
  setStageExpanded(false);
  renderChannels();

  let lkInfo = { enabled: false };
  try {
    lkInfo = await api(`/api/channels/${channel.id}/livekit-token`, { method: "POST" });
  } catch {}

  if (lkInfo.enabled && window.LivekitClient) {
    try {
      state.useLiveKit = true;
      await connectLiveKitRoom(lkInfo.url, lkInfo.token);
      sendWs({ type: "voice_join", channel_id: channel.id });
      return;
    } catch (err) {
      showToast(`Lỗi kết nối LiveKit: ${err.message}`, true);
      state.useLiveKit = false;
      state.lkRoom = null;
    }
  }

  state.useLiveKit = false;
  await ensureLocalMic(false);
  playSound("join");
  sendWs({ type: "voice_join", channel_id: channel.id });
}

function leaveVoice() {
  if (state.activeVoiceChannelId === null) return;
  sendWs({ type: "voice_leave" });
  state.activeVoiceChannelId = null;

  stopScreenShare(false);

  if (state.lkRoom) {
    state.lkRoom.disconnect().catch(() => {});
    state.lkRoom = null;
  }
  state.useLiveKit = false;
  for (const peer of state.lkPeers.values()) {
    if (peer.sourceNode) {
      try { peer.sourceNode.disconnect(); } catch {}
    }
    if (peer.rawAudioEl) peer.rawAudioEl.remove();
    if (peer.audioEl) peer.audioEl.remove();
  }
  state.lkPeers.clear();

  if (!state.testingMic) {
    teardownMicPipeline();
  }

  for (const peerId of Array.from(state.peers.keys())) {
    closePeer(peerId);
  }
  $("video-grid").innerHTML = "";
  $("participant-strip").innerHTML = "";
  $("voice-bar").classList.add("hidden");
  $("voice-stage").classList.add("hidden");
  $("btn-toggle-stage-full").classList.add("hidden");
  setStageExpanded(false);
  renderChannels();
}

$("btn-leave-voice").onclick = leaveVoice;

function applyMicEnabledState() {
  if (state.lkRoom) {
    state.lkRoom.localParticipant.setMicrophoneEnabled(!state.muted).catch(() => {});
  } else if (state.localAudioStream) {
    state.localAudioStream.getAudioTracks().forEach((t) => (t.enabled = !state.muted));
  }
  updateVoiceButtonsUI();
  sendWs({ type: "voice_update", muted: state.muted });
}

function setRemoteAudioMuted(muted) {
  for (const peer of state.peers.values()) {
    if (peer.audioEl) peer.audioEl.muted = muted;
  }
  for (const peer of state.lkPeers.values()) {
    if (peer.audioEl) peer.audioEl.muted = muted;
  }
}

$("btn-mute").onclick = () => {
  if (state.deafened && state.muted) {
    // Unmuting while deafened also turns deafen off (like Discord)
    state.deafened = false;
    state.muted = false;
    setRemoteAudioMuted(false);
  } else {
    state.muted = !state.muted;
  }
  applyMicEnabledState();
};

$("btn-deafen").onclick = () => {
  state.deafened = !state.deafened;
  if (state.deafened) {
    state.mutedBeforeDeafen = state.muted;
    state.muted = true;
  } else {
    state.muted = state.mutedBeforeDeafen;
  }
  setRemoteAudioMuted(state.deafened);
  applyMicEnabledState();
};

async function toggleScreenShare() {
  if (state.localScreenStream) {
    stopScreenShare(true);
  } else {
    await startScreenShare();
  }
}

$("btn-screen").onclick = toggleScreenShare;
$("btn-stage-share").onclick = toggleScreenShare;

function pickNativeCaptureSource() {
  return new Promise(async (resolve) => {
    const invoke = window.__TAURI__?.core?.invoke;
    const sources = await invoke("list_capture_sources");
    const list = $("capture-sources-list");
    list.innerHTML = "";

    const monitors = sources.filter((s) => s.kind === "monitor");
    const windows = sources.filter((s) => s.kind === "window");

    const addGroup = (label, items) => {
      if (items.length === 0) return;
      const head = document.createElement("div");
      head.className = "capture-group-title";
      head.textContent = label;
      list.appendChild(head);
      for (const s of items) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "capture-source-item";
        btn.innerHTML = `<span class="capture-source-title">${escapeHtml(s.title)}</span><span class="capture-source-sub">${escapeHtml(s.subtitle)}</span>`;
        btn.onclick = () => {
          $("capture-modal").classList.add("hidden");
          resolve(s);
        };
        list.appendChild(btn);
      }
    };

    addGroup("MÀN HÌNH", monitors);
    addGroup("ỨNG DỤNG / CỬA SỔ", windows);

    $("capture-cancel").onclick = () => {
      $("capture-modal").classList.add("hidden");
      resolve(null);
    };
    $("capture-modal").classList.remove("hidden");
  });
}

async function startNativeScreenStream() {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return null;

  const picked = await pickNativeCaptureSource();
  if (!picked) throw new Error("cancelled");

  await invoke("start_native_capture", { kind: picked.kind, id: picked.id });
  const canvas = document.createElement("canvas");
  canvas.width = 1920;
  canvas.height = 1080;
  canvas.style.cssText =
    "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0.01;pointer-events:none;";
  document.body.appendChild(canvas);
  state.nativeCaptureCanvas = canvas;
  const ctx = canvas.getContext("2d");

  const stream = canvas.captureStream(30);
  const [videoTrack] = stream.getVideoTracks();

  let busy = false;
  state.nativeCaptureTimer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const buf = await invoke("get_native_frame");
      if (buf && buf.byteLength > 0) {
        const bmp = await createImageBitmap(new Blob([buf], { type: "image/jpeg" }));
        if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
          canvas.width = bmp.width;
          canvas.height = bmp.height;
        }
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
        videoTrack?.requestFrame?.();
      }
    } catch {} finally {
      busy = false;
    }
  }, 33);

  return stream;
}

async function startScreenShare() {
  try {
    if (state.lkRoom && window.LivekitClient) {
      const { Track, VideoPresets } = window.LivekitClient;
      if (state.nativeCaptureEnabled && window.__TAURI__?.core?.invoke) {
        const stream = await startNativeScreenStream();
        const [videoTrack] = stream.getVideoTracks();
        if (videoTrack) videoTrack.contentHint = "detail";
        state.lkLocalScreenPub = await state.lkRoom.localParticipant.publishTrack(videoTrack, {
          source: Track.Source.ScreenShare,
          simulcast: false,
          screenShareEncoding: { maxBitrate: 4_500_000, maxFramerate: 30 },
        });
      } else {
        const pub = await state.lkRoom.localParticipant.setScreenShareEnabled(
          true,
          {
            audio: true,
            resolution: VideoPresets.h1080.resolution,
          },
          {
            simulcast: false,
            screenShareEncoding: { maxBitrate: 4_500_000, maxFramerate: 30 },
          }
        );
        if (pub?.track?.mediaStreamTrack) {
          pub.track.mediaStreamTrack.contentHint = "detail";
        }
      }
      return;
    }

    let stream = null;
    if (state.nativeCaptureEnabled && window.__TAURI__?.core?.invoke) {
      stream = await startNativeScreenStream();
    } else {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 30, max: 30 } },
        audio: true,
      });
    }
    state.localScreenStream = stream;
    updateVoiceButtonsUI();
    $("btn-stage-share").textContent = "Dừng Share";

    const [videoTrack] = stream.getVideoTracks();
    if (videoTrack) {
      videoTrack.onended = () => stopScreenShare(true);
    }

    upsertVideoTile("local", `${state.user.username} (Bạn)`, stream, true);
    setStageExpanded(true);

    for (const peer of state.peers.values()) {
      for (const track of stream.getTracks()) {
        const sender = peer.pc.addTrack(track, stream);
        peer.screenSenders.push(sender);
      }
    }
    sendWs({ type: "voice_update", screen_sharing: true });
  } catch (err) {
    if (err?.message !== "cancelled") {
      showToast("Đã hủy hoặc không thể share màn hình", true);
    }
  }
}

function stopScreenShare(notifyServer) {
  if (state.nativeCaptureTimer) {
    clearInterval(state.nativeCaptureTimer);
    state.nativeCaptureTimer = null;
    window.__TAURI__?.core?.invoke("stop_native_capture").catch(() => {});
  }
  if (state.nativeCaptureCanvas) {
    state.nativeCaptureCanvas.remove();
    state.nativeCaptureCanvas = null;
  }
  if (state.lkRoom) {
    if (state.lkLocalScreenPub?.track) {
      state.lkRoom.localParticipant.unpublishTrack(state.lkLocalScreenPub.track).catch(() => {});
      state.lkLocalScreenPub = null;
    } else {
      state.lkRoom.localParticipant.setScreenShareEnabled(false).catch(() => {});
    }
  }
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
  updateVoiceButtonsUI();
  $("btn-stage-share").textContent = "Share màn hình";
  if (notifyServer && state.activeVoiceChannelId !== null) {
    sendWs({ type: "voice_update", screen_sharing: false });
  }
}

async function syncVoicePeers(participants) {
  if (state.useLiveKit) return;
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

function getPeerVolume(userId) {
  const v = state.peerVolumes[String(userId)];
  return typeof v === "number" && !Number.isNaN(v) ? Math.max(0, Math.min(2, v)) : 1.0;
}

function setPeerVolume(userId, vol) {
  const key = String(userId);
  const clamped = Math.max(0, Math.min(2, vol));
  state.peerVolumes[key] = clamped;
  localStorage.setItem("vl_peer_vols", JSON.stringify(state.peerVolumes));
  const peer = state.peers.get(userId) || state.peers.get(key) || state.lkPeers.get(key);
  if (peer?.gainNode && state.remoteAudioCtx) {
    peer.gainNode.gain.setTargetAtTime(clamped, state.remoteAudioCtx.currentTime, 0.015);
  }
}

function createPeerVolumeControl(userId, username) {
  const wrap = document.createElement("span");
  wrap.className = "peer-vol-wrap";
  const volPct = Math.round(getPeerVolume(userId) * 100);
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.max = "200";
  slider.value = String(volPct);
  slider.className = "peer-vol-slider";
  slider.title = `Âm lượng của ${username}`;
  const valSpan = document.createElement("span");
  valSpan.className = "peer-vol-val";
  valSpan.textContent = `${volPct}%`;
  slider.oninput = (e) => {
    const pct = parseInt(e.target.value, 10);
    valSpan.textContent = `${pct}%`;
    setPeerVolume(userId, pct / 100);
  };
  wrap.appendChild(slider);
  wrap.appendChild(valSpan);
  return wrap;
}

async function setupPeerAudio(peerId, peer, stream) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let outStream = stream;

  if (AudioCtx) {
    if (!state.remoteAudioCtx) {
      state.remoteAudioCtx = new AudioCtx({ latencyHint: "interactive" });
    }
    if (state.remoteAudioCtx.state === "suspended") {
      await state.remoteAudioCtx.resume().catch(() => {});
    }
    // Keep muted dummy audio attached to raw WebRTC stream so Chromium/WebView2 pumps audio frames
    if (!peer.rawAudioEl) {
      const dummy = document.createElement("audio");
      dummy.muted = true;
      dummy.autoplay = true;
      dummy.playsInline = true;
      $("remote-audio-bin").appendChild(dummy);
      peer.rawAudioEl = dummy;
    }
    peer.rawAudioEl.srcObject = stream;
    peer.rawAudioEl.play().catch(() => {});

    if (peer.sourceNode) {
      try { peer.sourceNode.disconnect(); } catch {}
    }
    const src = state.remoteAudioCtx.createMediaStreamSource(stream);
    const gain = state.remoteAudioCtx.createGain();
    gain.gain.value = getPeerVolume(peerId);
    const dest = state.remoteAudioCtx.createMediaStreamDestination();
    src.connect(gain);
    gain.connect(dest);
    peer.sourceNode = src;
    peer.gainNode = gain;
    outStream = dest.stream;
  }

  if (!peer.audioEl) {
    const audio = document.createElement("audio");
    audio.autoplay = true;
    audio.playsInline = true;
    $("remote-audio-bin").appendChild(audio);
    peer.audioEl = audio;
  }
  peer.audioEl.srcObject = outStream;
  await applyOutputSettingsToAudio(peer.audioEl);
  peer.audioEl.play().catch((err) => {
    console.warn("Audio autoplay blocked:", err);
    showToast("Trình duyệt chặn tự phát âm thanh — bấm vào màn hình để nghe", true);
  });
}

function createPeerConnection(peerId, peerUsername) {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  const peer = {
    pc,
    username: peerUsername,
    polite: state.user.id < peerId,
    makingOffer: false,
    ignoreOffer: false,
    pendingCandidates: [],
    screenSenders: [],
    audioEl: null,
    rawAudioEl: null,
    sourceNode: null,
    gainNode: null,
  };
  state.peers.set(peerId, peer);

  if (state.localAudioStream) {
    for (const track of state.localAudioStream.getTracks()) {
      pc.addTrack(track, state.localAudioStream);
    }
  } else {
    // Allow receiving remote audio even when joining listen-only without a mic
    pc.addTransceiver("audio", { direction: "recvonly" });
  }

  if (state.localScreenStream) {
    for (const track of state.localScreenStream.getTracks()) {
      peer.screenSenders.push(pc.addTrack(track, state.localScreenStream));
    }
  }

  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === "failed" && !peer.polite) {
      pc.restartIce?.();
    }
    renderVoiceStage();
  };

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

  pc.ontrack = async ({ track, streams }) => {
    if (track.kind === "video") {
      const videoStream = new MediaStream([track]);
      upsertVideoTile(`peer-${peerId}`, `${peer.username} đang share màn hình`, videoStream, true);
      setStageExpanded(true);
      track.onended = () => removeVideoTile(`peer-${peerId}`);
    } else if (track.kind === "audio") {
      const stream = streams[0] || new MediaStream([track]);
      await setupPeerAudio(peerId, peer, stream);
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
      while (peer.pendingCandidates.length > 0) {
        const cand = peer.pendingCandidates.shift();
        await pc.addIceCandidate(cand).catch(() => {});
      }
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
      if (!pc.remoteDescription) {
        peer.pendingCandidates.push(candidate);
        return;
      }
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
  if (peer.sourceNode) {
    try { peer.sourceNode.disconnect(); } catch {}
  }
  if (peer.rawAudioEl) peer.rawAudioEl.remove();
  if (peer.audioEl) peer.audioEl.remove();
  removeVideoTile(`peer-${peerId}`);
  state.peers.delete(peerId);
}

async function toggleTileFullscreen(tile) {
  try {
    if (document.fullscreenElement === tile) {
      await document.exitFullscreen();
    } else {
      await tile.requestFullscreen();
    }
  } catch {
    showToast("Trình duyệt không hỗ trợ toàn màn hình cho khung này", true);
  }
}

function upsertVideoTile(tileId, label, stream, muted) {
  let tile = document.getElementById(`tile-${tileId}`);
  if (!tile) {
    tile = document.createElement("div");
    tile.id = `tile-${tileId}`;
    tile.className = "video-tile";

    const video = document.createElement("video");
    video.autoplay = true;
    video.playsInline = true;
    video.muted = muted;
    video.ondblclick = () => toggleTileFullscreen(tile);

    const actions = document.createElement("div");
    actions.className = "video-actions";

    const focusBtn = document.createElement("button");
    focusBtn.className = "video-act-btn";
    focusBtn.type = "button";
    focusBtn.textContent = "Tiêu điểm";
    focusBtn.onclick = (e) => {
      e.stopPropagation();
      tile.classList.toggle("focused");
    };

    const fsBtn = document.createElement("button");
    fsBtn.className = "video-act-btn";
    fsBtn.type = "button";
    fsBtn.textContent = "Toàn màn hình";
    fsBtn.onclick = (e) => {
      e.stopPropagation();
      toggleTileFullscreen(tile);
    };

    actions.appendChild(focusBtn);
    actions.appendChild(fsBtn);

    const tag = document.createElement("div");
    tag.className = "video-label";

    tile.appendChild(video);
    tile.appendChild(actions);
    tile.appendChild(tag);
    $("video-grid").appendChild(tile);
  }
  const video = tile.querySelector("video");
  video.muted = true;
  video.srcObject = stream;
  video.play().catch(() => {});
  tile.querySelector(".video-label").textContent = label;
}

function removeVideoTile(tileId) {
  const tile = document.getElementById(`tile-${tileId}`);
  if (tile) {
    if (document.fullscreenElement === tile) {
      document.exitFullscreen().catch(() => {});
    }
    tile.remove();
  }
}

function renderVoiceStage() {
  const strip = $("participant-strip");
  strip.innerHTML = "";
  const parts = state.voiceStates[state.activeVoiceChannelId] || [];
  for (const p of parts) {
    const chip = document.createElement("div");
    chip.className = "participant-chip";
    const peer = state.peers.get(p.user_id);
    const iceState = state.useLiveKit
      ? state.lkRoom
        ? ` • ${state.lkRoom.state}`
        : ""
      : peer
      ? ` • ${peer.pc.iceConnectionState}`
      : "";
    const status = [p.muted ? "Tắt mic" : "Đang bật mic", p.screen_sharing ? "LIVE" : ""]
      .filter(Boolean)
      .join(" • ");

    const label = document.createElement("span");
    label.textContent = `${p.username} (${status}${iceState})`;
    chip.appendChild(label);

    if (p.user_id !== state.user.id) {
      chip.appendChild(createPeerVolumeControl(p.user_id, p.username));
    }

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

// Boot: try resuming saved session without flashing login form
(async function init() {
  if (!state.token) {
    $("boot-splash").classList.add("hidden");
    authOverlay.classList.remove("hidden");
    return;
  }
  try {
    const data = await api("/api/auth/me");
    state.user = data.user;
    await enterWorkspace();
  } catch {
    logout();
  }
})();
