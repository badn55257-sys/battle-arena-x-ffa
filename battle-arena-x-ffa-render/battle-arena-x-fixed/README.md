# Battle Arena X — FFA multiplayer integration

This repository contains the original bundled game with a protocol-v6 compatibility patch, plus a Node.js WebSocket room/snapshot relay configured for **Free For All** and **20 players per room**.

## Project structure

```text
battle-arena-x-fixed/
├── battle-arena-x-optimized.html
├── render.yaml
├── README.md
├── server/
│   ├── package.json
│   └── src/index.js
└── tests/
    └── smoke-test.md
```

## What is implemented

- Protocol v6 hello/welcome and ping/pong.
- Private room creation, room-code join, public quick matchmaking, leave, host migration and host-only start.
- FFA room metadata in the exact shape the bundled lobby expects (`phase`, `hostId`, `players`, `settings`).
- Hard room cap of 20 players; start requires at least two players.
- Client-predicted movement state is sent with input batches and relayed back as the packed `snap` structure consumed by the bundled renderer.
- Remote-player position/rotation/height/weapon/health display data and visual shot/reload/grenade event relays.
- Health endpoint, payload limits, basic message validation and per-action rate limits.

## Important gameplay boundary

This is a compatible **client-predicted movement and visual-event relay**, not a server-authoritative competitive FPS backend. The supplied minified HTML exposes its local movement simulation but does not provide the complete map collision, weapon-stat, hitscan, grenade, Gloo Wall, damage, death/respawn and anti-cheat implementation as a reusable server module. The server therefore does not award kills or damage based on untrusted client claims, and it does not implement authoritative combat or round-end scoring. The client sends predicted position/velocity; a modified client can falsify them. Do not use this build for ranked play or describe combat as server-authoritative. Those features require extracting/reimplementing the game's simulation and weapon/map data, then validating it against the client.

The game source is a single minified HTML bundle. The patch adds compact local player state to its existing `in` packets. Keep the `flushInputs` patch if replacing the HTML file.

## Local run (Windows PowerShell)

Install Node.js 20 or newer, then:

```powershell
cd server
npm install
npm run check
npm start
```

Open `http://localhost:8787/health`; it should return `ok: true`, `protocol: 6`, `mode: "ffa"`, and `maxPlayers: 20`.

In the game, open **Settings → Multiplayer server** and enter:

```text
ws://localhost:8787/ws
```

Open the HTML in two separate browser profiles/windows. One player creates a private room; share the room code; the other player joins; the host starts the match. Browser camera/microphone permissions are not required.

## Deploy on Render

1. Push this entire folder to a GitHub repository, preserving the folder structure.
2. In Render choose **New + → Blueprint** and select the repository.
3. Render reads `render.yaml`; it creates a free Node web service with `rootDir: server`.
4. Wait until the service is Live.
5. Open `https://YOUR-SERVICE.onrender.com/health` and verify the JSON response.
6. In the game's **Settings → Multiplayer server**, enter `wss://YOUR-SERVICE.onrender.com/ws` (include `/ws`).
7. Host creates an FFA room and shares the code with friends. Up to 20 connections can join the same lobby.

Free Render instances may sleep when idle and take time to wake. A free instance is suitable for testing, not guaranteed low-latency production hosting. Do not put secrets in the HTML file.

## Testing checklist

- Health endpoint responds with protocol 6 / FFA / 20-player cap.
- Two different browser sessions connect and receive distinct player IDs.
- Host creates a room; the second client joins with the code.
- Both clients see the same lobby and player list; host can start, non-host cannot.
- Both clients enter the match and see each other's remote avatar movement.
- Fire/reload/grenade visual events are relayed.
- Third and subsequent clients can join up to 20; the 21st is rejected.
- Leaving removes a player; host disconnect transfers host status.

See `tests/smoke-test.md` for the manual protocol-level test plan. A successful health check proves the service is running, not that every in-game combat mechanic is complete.
