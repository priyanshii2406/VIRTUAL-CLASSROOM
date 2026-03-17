# WebRTC Classroom (Mesh) — Teacher + Students

Chrome-first demo app using **WebRTC (mesh)** for video chat and **Socket.IO** for signaling.

## Features

- **Teacher creates room**, students join room
- **Mesh WebRTC** (good for ~3–4 students)
- **Teacher-only**: screen share, kick, force-mute (client-enforced)
- **STUN/TURN support** (configure in `.env`)
- **Multi-room**: multiple classes can run at the same time

## Run locally

1) Install dependencies:

```bash
npm install
```

2) Create `.env` (optional):

- Copy `.env.example` to `.env`
- Add TURN details if you have a TURN server

3) Start the server:

```bash
npm start
```

4) Open in Chrome:

- Teacher: open `http://localhost:3000`, enter room ID, click **Create room**
- Students: open the same URL (other tabs/windows/devices), enter same room ID, click **Join room**

## TURN server (recommended for real networks)

For LAN-only tests, STUN may be enough. For real-world networks, add a TURN server (e.g., **coturn**) and set:

- `TURN_URL`
- `TURN_USERNAME`
- `TURN_CREDENTIAL`

Or set `ICE_SERVERS_JSON`.

## Notes / limitations

- Mesh does not scale well beyond small rooms.
- “Force mute” is **client-enforced** (teacher sends a command; student’s browser disables its mic track).
- Chrome-only assumption (no Safari/iOS tuning).

