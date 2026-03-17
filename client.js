/* global io */

const $ = (id) => document.getElementById(id);

const ui = {
  name: $("name"),
  roomId: $("roomId"),
  createRoom: $("createRoom"),
  joinRoom: $("joinRoom"),
  toggleCam: $("toggleCam"),
  toggleMic: $("toggleMic"),
  hangup: $("hangup"),
  startScreenShare: $("startScreenShare"),
  stopScreenShare: $("stopScreenShare"),
  localVideo: $("localVideo"),
  remoteVideos: $("remoteVideos"),
  participants: $("participants"),
  logs: $("logs"),
  connStatus: $("connStatus"),
  roomStatus: $("roomStatus"),
  roleBadge: $("roleBadge"),
};

function log(...args) {
  const line = `[${new Date().toLocaleTimeString()}] ${args.map(String).join(" ")}`;
  ui.logs.textContent = `${line}\n${ui.logs.textContent}`.slice(0, 8000);
  // eslint-disable-next-line no-console
  console.log(...args);
}

const socket = io();

const state = {
  roomId: null,
  role: null, // 'teacher'|'student'
  myName: null,
  teacherId: null,
  localStream: null,
  screenStream: null,
  camEnabled: false,
  micEnabled: false,
  peers: new Map(), // socketId -> { pc, stream, videoEl }
  participants: new Map(), // socketId -> {role, name}
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

function setConnStatus(text, good = false) {
  ui.connStatus.textContent = text;
  ui.connStatus.style.borderColor = good ? "rgba(39,215,151,0.6)" : "rgba(255,255,255,0.12)";
}

function setRoomStatus(text, good = false) {
  ui.roomStatus.textContent = text;
  ui.roomStatus.classList.toggle("muted", !good);
}

function setRole(role) {
  state.role = role;
  ui.roleBadge.textContent = `Role: ${role || "-"}`;
  const isTeacher = role === "teacher";
  ui.startScreenShare.disabled = !isTeacher || !state.roomId;
  ui.stopScreenShare.disabled = !isTeacher || !state.roomId || !state.screenStream;
}

function setInRoom(inRoom) {
  ui.hangup.disabled = !inRoom;
  ui.createRoom.disabled = inRoom;
  ui.joinRoom.disabled = inRoom;
  ui.roomId.disabled = inRoom;
  ui.name.disabled = inRoom;
}

function isTeacher() {
  return state.role === "teacher";
}

function renderParticipants() {
  ui.participants.innerHTML = "";
  const entries = [...state.participants.entries()];
  entries.sort((a, b) => {
    const ra = a[1].role === "teacher" ? 0 : 1;
    const rb = b[1].role === "teacher" ? 0 : 1;
    if (ra !== rb) return ra - rb;
    return (a[1].name || "").localeCompare(b[1].name || "");
  });

  for (const [id, meta] of entries) {
    const wrap = document.createElement("div");
    wrap.className = "participant";

    const left = document.createElement("div");
    left.className = "meta";
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = meta.name || id.slice(0, 6);
    const role = document.createElement("div");
    role.className = "role";
    role.textContent = `${meta.role}${id === socket.id ? " (you)" : ""}`;
    left.appendChild(name);
    left.appendChild(role);

    const actions = document.createElement("div");
    actions.className = "actions";

    if (isTeacher() && id !== socket.id && meta.role === "student") {
      const muteBtn = document.createElement("button");
      muteBtn.className = "miniBtn good";
      muteBtn.textContent = "Mute";
      muteBtn.onclick = async () => {
        socket.emit("teacher:force-mute", { targetSocketId: id }, (res) => {
          if (!res?.ok) log("force-mute failed:", res?.error);
        });
      };

      const kickBtn = document.createElement("button");
      kickBtn.className = "miniBtn danger";
      kickBtn.textContent = "Kick";
      kickBtn.onclick = async () => {
        socket.emit("teacher:kick", { targetSocketId: id }, (res) => {
          if (!res?.ok) log("kick failed:", res?.error);
        });
      };

      actions.appendChild(muteBtn);
      actions.appendChild(kickBtn);
    }

    wrap.appendChild(left);
    wrap.appendChild(actions);
    ui.participants.appendChild(wrap);
  }
}

async function fetchConfig() {
  try {
    const res = await fetch("/config");
    if (!res.ok) throw new Error(`config status ${res.status}`);
    const cfg = await res.json();
    if (cfg?.iceServers?.length) state.iceServers = cfg.iceServers;
    log("ICE servers:", JSON.stringify(state.iceServers));
  } catch (e) {
    log("Config fallback (default STUN).", e?.message || e);
  }
}

function updateLocalVideo() {
  ui.localVideo.srcObject = state.screenStream || state.localStream;
}

async function ensureLocalMedia() {
  if (state.localStream) return state.localStream;
  const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  // start muted/off by default
  for (const t of stream.getAudioTracks()) t.enabled = false;
  for (const t of stream.getVideoTracks()) t.enabled = false;
  state.localStream = stream;
  state.camEnabled = false;
  state.micEnabled = false;
  ui.toggleCam.textContent = "Camera: off";
  ui.toggleMic.textContent = "Mic: off";
  updateLocalVideo();
  return stream;
}

function setCamEnabled(enabled) {
  state.camEnabled = enabled;
  if (state.localStream) {
    for (const t of state.localStream.getVideoTracks()) t.enabled = enabled;
  }
  ui.toggleCam.textContent = `Camera: ${enabled ? "on" : "off"}`;
}

function setMicEnabled(enabled) {
  state.micEnabled = enabled;
  if (state.localStream) {
    for (const t of state.localStream.getAudioTracks()) t.enabled = enabled;
  }
  ui.toggleMic.textContent = `Mic: ${enabled ? "on" : "off"}`;
}

function getSendVideoTrack() {
  if (state.screenStream) {
    const t = state.screenStream.getVideoTracks()[0];
    if (t) return t;
  }
  return state.localStream?.getVideoTracks()[0] || null;
}

function getSendAudioTrack() {
  return state.localStream?.getAudioTracks()[0] || null;
}

function createRemoteVideoEl(peerId, label) {
  const card = document.createElement("div");
  card.className = "videoCard";
  card.dataset.peerId = peerId;

  const title = document.createElement("div");
  title.className = "videoTitle";
  title.textContent = label || peerId.slice(0, 6);

  const vid = document.createElement("video");
  vid.autoplay = true;
  vid.playsInline = true;

  card.appendChild(title);
  card.appendChild(vid);
  ui.remoteVideos.appendChild(card);

  return { card, vid, title };
}

function removeRemoteVideoEl(peerId) {
  const el = ui.remoteVideos.querySelector(`[data-peer-id="${peerId}"]`);
  if (el) el.remove();
}

async function createPeerConnection(peerId) {
  const pc = new RTCPeerConnection({
    iceServers: state.iceServers,
    iceCandidatePoolSize: 2,
  });

  const remoteStream = new MediaStream();
  const label = state.participants.get(peerId)?.name || peerId.slice(0, 6);
  const { vid } = createRemoteVideoEl(peerId, label);
  vid.srcObject = remoteStream;

  pc.ontrack = (ev) => {
    for (const track of ev.streams[0].getTracks()) remoteStream.addTrack(track);
  };

  pc.onicecandidate = (ev) => {
    if (ev.candidate) socket.emit("signal:ice", { to: peerId, candidate: ev.candidate });
  };

  pc.onconnectionstatechange = () => {
    log("pc", peerId, "state:", pc.connectionState);
  };

  // Add local tracks (audio always from localStream; video can be camera or screen via replaceTrack)
  const audioTrack = getSendAudioTrack();
  const videoTrack = getSendVideoTrack();
  if (audioTrack) pc.addTrack(audioTrack, state.localStream);
  if (videoTrack) pc.addTrack(videoTrack, state.screenStream || state.localStream);

  state.peers.set(peerId, { pc, stream: remoteStream, videoEl: vid });
  return pc;
}

async function ensurePeer(peerId) {
  if (state.peers.has(peerId)) return state.peers.get(peerId).pc;
  await ensureLocalMedia();
  return createPeerConnection(peerId);
}

async function makeOffer(to) {
  const pc = await ensurePeer(to);
  const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
  await pc.setLocalDescription(offer);
  socket.emit("signal:offer", { to, sdp: pc.localDescription });
}

async function handleOffer(from, sdp) {
  const pc = await ensurePeer(from);
  await pc.setRemoteDescription(sdp);
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  socket.emit("signal:answer", { to: from, sdp: pc.localDescription });
}

async function handleAnswer(from, sdp) {
  const peer = state.peers.get(from);
  if (!peer) return;
  await peer.pc.setRemoteDescription(sdp);
}

async function handleIce(from, candidate) {
  const peer = state.peers.get(from);
  if (!peer) return;
  try {
    await peer.pc.addIceCandidate(candidate);
  } catch (e) {
    log("addIceCandidate failed:", e?.message || e);
  }
}

async function closePeer(peerId) {
  const peer = state.peers.get(peerId);
  if (!peer) return;
  try {
    peer.pc.ontrack = null;
    peer.pc.onicecandidate = null;
    peer.pc.close();
  } catch {
    // ignore
  }
  state.peers.delete(peerId);
  removeRemoteVideoEl(peerId);
}

async function leaveRoom(reason) {
  if (reason) log("Leaving room:", reason);

  for (const peerId of [...state.peers.keys()]) await closePeer(peerId);
  state.participants.clear();
  renderParticipants();

  if (state.screenStream) {
    state.screenStream.getTracks().forEach((t) => t.stop());
    state.screenStream = null;
  }

  state.roomId = null;
  state.teacherId = null;
  setRole(null);
  setRoomStatus("No room", false);
  setInRoom(false);

  ui.startScreenShare.disabled = true;
  ui.stopScreenShare.disabled = true;
}

async function startScreenShare() {
  if (!isTeacher()) return log("Only teacher can screen share.");
  if (state.screenStream) return;

  state.screenStream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: false,
  });

  const track = state.screenStream.getVideoTracks()[0];
  if (!track) return;

  track.onended = () => {
    stopScreenShare().catch(() => {});
  };

  // Replace video sender track in each peer
  for (const { pc } of state.peers.values()) {
    const sender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
    if (sender) await sender.replaceTrack(track);
  }

  // Also show local preview as screen
  updateLocalVideo();

  socket.emit("teacher:screen-share-state", { active: true }, () => {});
  ui.stopScreenShare.disabled = false;
  ui.startScreenShare.disabled = true;
  log("Screen share started.");
}

async function stopScreenShare() {
  if (!state.screenStream) return;
  const old = state.screenStream;
  state.screenStream = null;

  old.getTracks().forEach((t) => t.stop());

  const camTrack = state.localStream?.getVideoTracks()[0] || null;
  for (const { pc } of state.peers.values()) {
    const sender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
    if (sender) await sender.replaceTrack(camTrack);
  }

  updateLocalVideo();
  socket.emit("teacher:screen-share-state", { active: false }, () => {});
  ui.stopScreenShare.disabled = true;
  ui.startScreenShare.disabled = !isTeacher() || !state.roomId;
  log("Screen share stopped.");
}

socket.on("connect", () => {
  setConnStatus("Connected", true);
  log("socket connected", socket.id);
});

socket.on("disconnect", () => {
  setConnStatus("Disconnected", false);
  log("socket disconnected");
  leaveRoom("socket disconnected").catch(() => {});
});

socket.on("room:participant-joined", async ({ socketId, role, name }) => {
  state.participants.set(socketId, { role, name });
  renderParticipants();

  // Simple offer rule to avoid glare:
  // - teacher initiates offers to everyone
  // - students initiate offers only to students with "lower" socketId
  if (!state.roomId) return;

  const shouldOffer =
    (isTeacher() && socketId !== socket.id) ||
    (!isTeacher() && role === "student" && socketId < socket.id);

  if (shouldOffer) {
    log("Creating offer to", socketId);
    await makeOffer(socketId);
  }
});

socket.on("room:participant-left", async ({ socketId }) => {
  state.participants.delete(socketId);
  renderParticipants();
  await closePeer(socketId);
});

socket.on("room:ended", async () => {
  await leaveRoom("room ended (teacher left)");
});

socket.on("room:kicked", async () => {
  await leaveRoom("kicked by teacher");
});

socket.on("teacher:force-mute", () => {
  setMicEnabled(false);
  log("Muted by teacher (client enforced).");
});

socket.on("teacher:screen-share-state", ({ active }) => {
  log("Teacher screen share:", active ? "active" : "inactive");
});

socket.on("signal:offer", async ({ from, sdp }) => {
  log("offer from", from);
  await handleOffer(from, sdp);
});

socket.on("signal:answer", async ({ from, sdp }) => {
  log("answer from", from);
  await handleAnswer(from, sdp);
});

socket.on("signal:ice", async ({ from, candidate }) => {
  await handleIce(from, candidate);
});

ui.toggleCam.onclick = async () => {
  await ensureLocalMedia();
  setCamEnabled(!state.camEnabled);
};

ui.toggleMic.onclick = async () => {
  await ensureLocalMedia();
  setMicEnabled(!state.micEnabled);
};

ui.hangup.onclick = async () => {
  // simplest approach: reload to fully reset socket + peers
  location.reload();
};

ui.startScreenShare.onclick = async () => {
  try {
    await startScreenShare();
  } catch (e) {
    log("startScreenShare failed:", e?.message || e);
  }
};

ui.stopScreenShare.onclick = async () => {
  try {
    await stopScreenShare();
  } catch (e) {
    log("stopScreenShare failed:", e?.message || e);
  }
};

ui.createRoom.onclick = async () => {
  const roomId = ui.roomId.value.trim();
  const name = ui.name.value.trim() || "Teacher";
  if (!roomId) return log("Room ID required");

  await fetchConfig();
  await ensureLocalMedia();

  socket.emit("room:create", { roomId, name }, async (res) => {
    if (!res?.ok) return log("Create failed:", res?.error);
    state.roomId = res.roomId;
    state.myName = name;
    state.teacherId = socket.id;

    setInRoom(true);
    setRole("teacher");
    setRoomStatus(`Room: ${roomId}`, true);

    state.participants.set(socket.id, { role: "teacher", name });
    for (const p of res.participants || []) state.participants.set(p.socketId, { role: p.role, name: p.name });
    renderParticipants();

    // Teacher makes offers to all existing participants
    for (const p of res.participants || []) {
      log("Creating offer to", p.socketId);
      await makeOffer(p.socketId);
    }
  });
};

ui.joinRoom.onclick = async () => {
  const roomId = ui.roomId.value.trim();
  const name = ui.name.value.trim() || "Student";
  if (!roomId) return log("Room ID required");

  await fetchConfig();
  await ensureLocalMedia();

  socket.emit("room:join", { roomId, name }, async (res) => {
    if (!res?.ok) return log("Join failed:", res?.error);
    state.roomId = res.roomId;
    state.myName = name;
    state.teacherId = res.teacherId;

    setInRoom(true);
    setRole("student");
    setRoomStatus(`Room: ${roomId}`, true);

    state.participants.set(socket.id, { role: "student", name });
    for (const p of res.participants || []) state.participants.set(p.socketId, { role: p.role, name: p.name });
    renderParticipants();

    // Offer rule: students only offer to students with lower socketId (to avoid glare)
    for (const p of res.participants || []) {
      const shouldOffer = p.role === "student" && p.socketId < socket.id;
      if (shouldOffer) {
        log("Creating offer to", p.socketId);
        await makeOffer(p.socketId);
      }
    }
  });
};

// initial UI state
setConnStatus("Connecting...", false);
setRoomStatus("No room", false);
setInRoom(false);
setRole(null);

