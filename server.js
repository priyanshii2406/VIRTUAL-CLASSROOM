require("dotenv").config();

const path = require("path");
const http = require("http");
const express = require("express");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: process.env.CORS_ORIGIN || true,
  },
});

app.use(express.static(path.join(__dirname, "public")));

function buildIceServers() {
  // Option A: provide full JSON via env
  // ICE_SERVERS_JSON='[{"urls":["stun:stun.l.google.com:19302"]},{"urls":"turn:your.turn:3478","username":"u","credential":"p"}]'
  if (process.env.ICE_SERVERS_JSON) {
    try {
      const parsed = JSON.parse(process.env.ICE_SERVERS_JSON);
      if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch {
      // fall through
    }
  }

  // Option B: simple env vars
  const stunUrl = process.env.STUN_URL || "stun:stun.l.google.com:19302";
  const servers = [{ urls: stunUrl }];

  const turnUrl = process.env.TURN_URL;
  const turnUsername = process.env.TURN_USERNAME;
  const turnCredential = process.env.TURN_CREDENTIAL;
  if (turnUrl && turnUsername && turnCredential) {
    servers.push({
      urls: turnUrl,
      username: turnUsername,
      credential: turnCredential,
    });
  }

  return servers;
}

app.get("/config", (_req, res) => {
  res.json({
    iceServers: buildIceServers(),
    maxStudentsPerRoom: Number(process.env.MAX_STUDENTS_PER_ROOM || 4),
  });
});

/**
 * In-memory rooms structure:
 * rooms[roomId] = {
 *   teacherId: socketId,
 *   participants: Map<socketId, { role: 'teacher'|'student', name?: string }>
 * }
 */
const rooms = new Map();

function getRoom(roomId) {
  return rooms.get(roomId);
}

function ensureRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, { teacherId: null, participants: new Map() });
  }
  return rooms.get(roomId);
}

function deleteRoomIfEmpty(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  if (room.participants.size === 0) rooms.delete(roomId);
}

function isTeacher(room, socketId) {
  return room && room.teacherId === socketId;
}

io.on("connection", (socket) => {
  socket.data.roomId = null;
  socket.data.role = null;
  socket.data.name = null;

  socket.on("room:create", ({ roomId, name }, cb) => {
    try {
      if (!roomId || typeof roomId !== "string") throw new Error("roomId required");

      const room = ensureRoom(roomId);
      if (room.teacherId && room.teacherId !== socket.id) {
        return cb && cb({ ok: false, error: "Room already has a teacher" });
      }

      room.teacherId = socket.id;
      room.participants.set(socket.id, { role: "teacher", name: name || "Teacher" });

      socket.data.roomId = roomId;
      socket.data.role = "teacher";
      socket.data.name = name || "Teacher";

      socket.join(roomId);

      const others = [...room.participants.entries()]
        .filter(([id]) => id !== socket.id)
        .map(([id, meta]) => ({ socketId: id, ...meta }));

      cb && cb({ ok: true, roomId, role: "teacher", participants: others });

      socket.to(roomId).emit("room:participant-joined", {
        socketId: socket.id,
        role: "teacher",
        name: socket.data.name,
      });
    } catch (e) {
      cb && cb({ ok: false, error: e.message || "Failed to create room" });
    }
  });

  socket.on("room:join", ({ roomId, name }, cb) => {
    try {
      if (!roomId || typeof roomId !== "string") throw new Error("roomId required");

      const room = getRoom(roomId);
      if (!room || !room.teacherId) {
        return cb && cb({ ok: false, error: "Room not found (no teacher yet)" });
      }

      const maxStudents = Number(process.env.MAX_STUDENTS_PER_ROOM || 4);
      const studentCount = [...room.participants.values()].filter((p) => p.role === "student").length;
      if (studentCount >= maxStudents) {
        return cb && cb({ ok: false, error: "Room is full" });
      }

      room.participants.set(socket.id, { role: "student", name: name || "Student" });
      socket.data.roomId = roomId;
      socket.data.role = "student";
      socket.data.name = name || "Student";

      socket.join(roomId);

      const participants = [...room.participants.entries()]
        .filter(([id]) => id !== socket.id)
        .map(([id, meta]) => ({ socketId: id, ...meta }));

      cb && cb({ ok: true, roomId, role: "student", teacherId: room.teacherId, participants });

      socket.to(roomId).emit("room:participant-joined", {
        socketId: socket.id,
        role: "student",
        name: socket.data.name,
      });
    } catch (e) {
      cb && cb({ ok: false, error: e.message || "Failed to join room" });
    }
  });

  // Signaling: forward SDP/ICE between peers
  socket.on("signal:offer", ({ to, sdp }) => {
    io.to(to).emit("signal:offer", { from: socket.id, sdp });
  });

  socket.on("signal:answer", ({ to, sdp }) => {
    io.to(to).emit("signal:answer", { from: socket.id, sdp });
  });

  socket.on("signal:ice", ({ to, candidate }) => {
    io.to(to).emit("signal:ice", { from: socket.id, candidate });
  });

  // Teacher-only controls
  socket.on("teacher:kick", ({ targetSocketId }, cb) => {
    const roomId = socket.data.roomId;
    const room = getRoom(roomId);
    if (!roomId || !room || !isTeacher(room, socket.id)) {
      return cb && cb({ ok: false, error: "Not allowed" });
    }
    if (!targetSocketId || targetSocketId === socket.id) {
      return cb && cb({ ok: false, error: "Invalid target" });
    }

    const targetMeta = room.participants.get(targetSocketId);
    if (!targetMeta) return cb && cb({ ok: false, error: "Target not in room" });

    io.to(targetSocketId).emit("room:kicked", { roomId });
    io.sockets.sockets.get(targetSocketId)?.leave(roomId);
    io.sockets.sockets.get(targetSocketId)?.disconnect(true);

    cb && cb({ ok: true });
  });

  socket.on("teacher:force-mute", ({ targetSocketId }, cb) => {
    const roomId = socket.data.roomId;
    const room = getRoom(roomId);
    if (!roomId || !room || !isTeacher(room, socket.id)) {
      return cb && cb({ ok: false, error: "Not allowed" });
    }
    if (!targetSocketId || targetSocketId === socket.id) {
      return cb && cb({ ok: false, error: "Invalid target" });
    }
    if (!room.participants.has(targetSocketId)) {
      return cb && cb({ ok: false, error: "Target not in room" });
    }
    io.to(targetSocketId).emit("teacher:force-mute");
    cb && cb({ ok: true });
  });

  // Teacher-only screen share intent broadcast (clients enforce too)
  socket.on("teacher:screen-share-state", ({ active }, cb) => {
    const roomId = socket.data.roomId;
    const room = getRoom(roomId);
    if (!roomId || !room || !isTeacher(room, socket.id)) {
      return cb && cb({ ok: false, error: "Not allowed" });
    }
    socket.to(roomId).emit("teacher:screen-share-state", { active: !!active });
    cb && cb({ ok: true });
  });

  socket.on("disconnect", () => {
    const roomId = socket.data.roomId;
    if (!roomId) return;

    const room = getRoom(roomId);
    if (!room) return;

    const wasTeacher = room.teacherId === socket.id;

    room.participants.delete(socket.id);
    socket.to(roomId).emit("room:participant-left", { socketId: socket.id });

    if (wasTeacher) {
      room.teacherId = null;
      socket.to(roomId).emit("room:ended", { roomId });

      // disconnect remaining participants from room
      for (const [id] of room.participants) {
        io.sockets.sockets.get(id)?.leave(roomId);
        io.to(id).emit("room:ended", { roomId });
      }
      room.participants.clear();
    }

    deleteRoomIfEmpty(roomId);
  });
});

app.get("/health", (_req, res) => res.json({ ok: true }));

const port = Number(process.env.PORT || 3000);
server.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`Server running on http://localhost:${port}`);
});

