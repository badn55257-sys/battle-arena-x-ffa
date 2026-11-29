# Battle Arena X FFA smoke test

## HTTP

- `GET /health` → HTTP 200 and JSON with `ok:true`, `protocol:6`, `mode:"ffa"`, `maxPlayers:20`.
- `GET /` → server banner.

## Two-client gameplay test

1. Open the HTML in two separate browser profiles (or one normal and one private window).
2. Set both server addresses to `ws://localhost:8787/ws` (or the Render `wss://.../ws`).
3. Connect both clients. Confirm both show online status.
4. Client A creates a private FFA room. Copy the six-character code.
5. Client B joins using the code. Confirm the lobby shows two players and `FREE FOR ALL`.
6. Client A starts the match. Confirm both clients enter gameplay.
7. Move each character and verify the other client sees the remote avatar update.
8. Fire, reload and throw a grenade; verify visual events are seen by the other client.
9. Client B leaves; verify Client A's lobby/player list updates. Repeat with host disconnect to verify host migration.

## Capacity test

Use 20 independent WebSocket clients to join one room. The 21st must receive an error stating that the room is full. Start is rejected with fewer than two players and accepted by the host with at least two.

## Known unverified / intentionally unsupported

- Server-authoritative movement and collision validation.
- Hitscan raycasts against the real map, damage, kills/deaths, respawns and score/round end.
- Authoritative grenade trajectory/explosion and Gloo Wall physics/destruction.
- Reconnect/resume persistence, accounts, durable stats and anti-cheat.
