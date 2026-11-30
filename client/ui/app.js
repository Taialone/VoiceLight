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
];

const state = {
  serverUrl: DEFAULT_SERVER_URL,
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
  stageExpanded: false,
  // Voice & WebRTC
  activeVoiceChannelId: null,
  muted: false,
  deafened: false,
  localAudioStream: null,
  rawMicStream: null,
  audioCtx: null,
  noiseGateTimer: null,
  localScreenStream: null,
  nativeCaptureTimer: null,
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
const usernameInput = $("username-input");
const passwordInput = $("password-input");

let authMode = "login";

function showToast(message, isError = false) {
  const el = document.createElement("div");
  el.className = "toast" + (isError ? " error" : "");
  el.textContent = message;
  $("toast-container").appendChild(el);
  setTimeout(() => el.remove(), 3200);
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
  $("current-server-name").textContent = srv ? srv.name : "Máy chủ";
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
          const badges = [p.muted ? "Tắt mic" : "", p.screen_sharing ? "LIVE" : ""].filter(Boolean).join(" • ");
          row.innerHTML = `<span>${escapeHtml(p.username)}</span><span class="voice-badges ${p.screen_sharing ? "live" : ""}">${badges}</span>`;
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
function buildFilteredMicStream(rawStream) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return rawStream;

  const ctx = new AudioCtx({ latencyHint: "interactive" });
  const source = ctx.createMediaStreamSource(rawStream);

  // Cut low-frequency fan/desk hum below 85 Hz
  const highpass = ctx.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = 85;
  highpass.Q.value = 0.7;

  // Gentle voice leveling
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -24;
  compressor.ratio.value = 4;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.15;

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  const timeData = new Uint8Array(analyser.fftSize);

  const gateGain = ctx.createGain();
  gateGain.gain.value = 0;

  const dest = ctx.createMediaStreamDestination();
  source.connect(highpass);
  highpass.connect(compressor);
  compressor.connect(analyser);
  compressor.connect(gateGain);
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
    if (rms > 0.015) {
      holdUntil = now + 260; // 260ms hangover avoids chopping word endings
      gateGain.gain.setTargetAtTime(1, ctx.currentTime, 0.015);
    } else if (now > holdUntil) {
      gateGain.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
    }
  }, 25);

  state.audioCtx = ctx;
  state.noiseGateTimer = gateTimer;
  return dest.stream;
}

async function ensureLocalMic() {
  if (state.localAudioStream) return state.localAudioStream;
  try {
    const raw = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    state.rawMicStream = raw;
    state.localAudioStream = buildFilteredMicStream(raw);
    state.localAudioStream.getAudioTracks().forEach((t) => (t.enabled = !state.muted));
    return state.localAudioStream;
  } catch (err) {
    showToast("Không tìm thấy mic — vào chế độ chỉ nghe", false);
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
  $("btn-toggle-stage-full").classList.remove("hidden");
  setStageExpanded(false);
  renderChannels();
  sendWs({ type: "voice_join", channel_id: channel.id });
}

function leaveVoice() {
  if (state.activeVoiceChannelId === null) return;
  sendWs({ type: "voice_leave" });
  state.activeVoiceChannelId = null;

  stopScreenShare(false);

  if (state.noiseGateTimer) {
    clearInterval(state.noiseGateTimer);
    state.noiseGateTimer = null;
  }
  if (state.audioCtx) {
    state.audioCtx.close().catch(() => {});
    state.audioCtx = null;
  }
  if (state.rawMicStream) {
    state.rawMicStream.getTracks().forEach((t) => t.stop());
    state.rawMicStream = null;
  }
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
  $("btn-toggle-stage-full").classList.add("hidden");
  setStageExpanded(false);
  renderChannels();
}

$("btn-leave-voice").onclick = leaveVoice;

$("btn-mute").onclick = () => {
  state.muted = !state.muted;
  if (state.localAudioStream) {
    state.localAudioStream.getAudioTracks().forEach((t) => (t.enabled = !state.muted));
  }
  $("btn-mute").classList.toggle("muted", state.muted);
  $("btn-mute").textContent = state.muted ? "Mở Mic" : "Mic";
  sendWs({ type: "voice_update", muted: state.muted });
};

$("btn-deafen").onclick = () => {
  state.deafened = !state.deafened;
  $("btn-deafen").classList.toggle("muted", state.deafened);
  $("btn-deafen").textContent = state.deafened ? "Mở Loa" : "Loa";
  for (const peer of state.peers.values()) {
    if (peer.audioEl) peer.audioEl.muted = state.deafened;
  }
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
  const ctx = canvas.getContext("2d");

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
      }
    } catch {} finally {
      busy = false;
    }
  }, 33);

  return canvas.captureStream(30);
}

async function startScreenShare() {
  try {
    let stream = null;
    if (window.__TAURI__?.core?.invoke) {
      stream = await startNativeScreenStream();
    } else {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 30, max: 30 } },
        audio: true,
      });
    }
    state.localScreenStream = stream;
    $("btn-screen").classList.add("active");
    $("btn-screen").textContent = "Dừng";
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
    showToast("Đã hủy hoặc không thể share màn hình", true);
  }
}

function stopScreenShare(notifyServer) {
  if (state.nativeCaptureTimer) {
    clearInterval(state.nativeCaptureTimer);
    state.nativeCaptureTimer = null;
    window.__TAURI__?.core?.invoke("stop_native_capture").catch(() => {});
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
  $("btn-screen").classList.remove("active");
  $("btn-screen").textContent = "Share";
  $("btn-stage-share").textContent = "Share màn hình";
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
      upsertVideoTile(`peer-${peerId}`, `${peer.username} đang share màn hình`, stream, false);
      setStageExpanded(true);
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
  tile.querySelector("video").srcObject = stream;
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
    const status = [p.muted ? "Tắt mic" : "Đang bật mic", p.screen_sharing ? "LIVE" : ""]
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
