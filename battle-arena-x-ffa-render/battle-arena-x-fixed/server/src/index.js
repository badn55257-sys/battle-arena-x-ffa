'use strict';

// Battle Arena X protocol v6. FFA room service + client-predicted movement relay.
// The bundled game performs local movement prediction; this server relays compact
// state snapshots and validates room membership/rates. It is NOT authoritative
// physics or anti-cheat. See README for the exact gameplay boundary.

const http = require('node:http');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT || 8787);
const MAX_PLAYERS = 20;
const MAX_ROOMS = 500;
const TICK_MS = 50;
const MAX_MESSAGE_BYTES = 16 * 1024;
const rooms = new Map();
const clients = new Map();

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, protocol: 6, mode: 'ffa', maxPlayers: MAX_PLAYERS,
      rooms: rooms.size, players: clients.size, uptime: Math.floor(process.uptime()) }));
  }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Battle Arena X FFA server · protocol v6\n');
});
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });
server.on('upgrade', (req, socket, head) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path !== '/ws' && path !== '/') return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

const uid = () => crypto.randomBytes(9).toString('hex');
function roomCode() { return crypto.randomBytes(3).toString('hex').toUpperCase(); }
const send = (ws, data) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); };
function broadcast(room, data, except = null) {
  for (const player of room.players.values()) if (player.ws !== except) send(player.ws, data);
}
function safeName(value) {
  return String(value || 'Player').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 18) || 'Player';
}
function roomInfo(room) {
  return {
    code: room.code,
    mode: 'ffa',
    phase: room.phase,
    hostId: room.hostId,
    settings: room.settings,
    scores: [0, 0],
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, avatar: p.avatar, team: 0, ready: true,
      kills: p.kills, deaths: p.deaths, connected: true, signedIn: false
    }))
  };
}
function publishRoom(room) { broadcast(room, { t: 'room', room: roomInfo(room) }); }
function leave(player) {
  const room = player.room;
  if (!room) return;
  room.players.delete(player.id);
  player.room = null;
  if (!room.players.size) rooms.delete(room.code);
  else {
    if (room.hostId === player.id) room.hostId = room.players.keys().next().value;
    publishRoom(room);
  }
  send(player.ws, { t: 'left' });
}
function enter(player, room) {
  if (room.phase !== 'lobby') return send(player.ws, { t: 'err', msg: 'That match has already started.' });
  if (room.players.size >= MAX_PLAYERS) return send(player.ws, { t: 'err', msg: 'Room is full (20 players maximum).' });
  if (player.room) leave(player);
  player.room = room;
  player.state = null;
  room.players.set(player.id, player);
  if (!room.hostId) room.hostId = player.id;
  send(player.ws, { t: 'room', room: roomInfo(room) });
  publishRoom(room);
}
function createRoom(player, supplied = {}) {
  if (rooms.size >= MAX_ROOMS) return send(player.ws, { t: 'err', msg: 'Server is at room capacity.' });
  let code;
  do { code = roomCode(); } while (rooms.has(code));
  const settings = { ...supplied, mode: 'ffa', maxPlayers: MAX_PLAYERS,
    isPrivate: supplied.isPrivate !== false };
  const room = { code, settings, phase: 'lobby', hostId: null, players: new Map(), events: [], createdAt: Date.now() };
  rooms.set(code, room);
  enter(player, room);
}
function finiteArray(value, length, limit = 1e5) {
  return Array.isArray(value) && value.length === length && value.every(v => Number.isFinite(v) && Math.abs(v) <= limit);
}
function sanitizeState(state) {
  if (!state || typeof state !== 'object') return null;
  const pos = state.pos, vel = state.vel;
  if (!finiteArray(pos, 3, 10000) || !finiteArray(vel, 3, 500)) return null;
  const weapon = typeof state.weapon === 'string' ? state.weapon.slice(0, 24) : 'tac';
  const ammo = Array.isArray(state.ammo) && state.ammo.length === 2 && state.ammo.every(n => Number.isFinite(n) && n >= 0 && n <= 999)
    ? state.ammo : [0, 0];
  return {
    pos, vel, yaw: Number.isFinite(state.yaw) ? state.yaw : 0,
    pitch: Number.isFinite(state.pitch) ? state.pitch : 0,
    height: Number.isFinite(state.height) ? Math.max(0.2, Math.min(4, state.height)) : 1.7,
    timeSinceGround: Number.isFinite(state.timeSinceGround) ? Math.max(0, Math.min(60, state.timeSinceGround)) : 0,
    jumpQueued: Number.isFinite(state.jumpQueued) ? state.jumpQueued : 0,
    flags: Number.isInteger(state.flags) ? (state.flags & 31) : 16,
    hp: Number.isFinite(state.hp) ? Math.max(0, Math.min(1000, state.hp)) : 100,
    weapon, weaponIndex: Number.isInteger(state.weaponIndex) ? Math.max(0, Math.min(7, state.weaponIndex)) : 0,
    ammo, reloadMs: Number.isFinite(state.reloadMs) ? Math.max(0, Math.min(15000, state.reloadMs)) : 0,
    respawnMs: Number.isFinite(state.respawnMs) ? Math.max(0, Math.min(30000, state.respawnMs)) : 0,
    nades: Number.isFinite(state.nades) ? Math.max(0, Math.min(20, state.nades)) : 0,
    gloos: Number.isFinite(state.gloos) ? Math.max(0, Math.min(20, state.gloos)) : 0
  };
}
function packMe(state, now) {
  const s = state || { pos: [0, 0.05, 0], vel: [0, 0, 0], flags: 0, hp: 100, weaponIndex: 0, ammo: [0, 0] };
  return [s.pos[0], s.pos[1], s.pos[2], s.vel[0], s.vel[1], s.vel[2], s.height ?? 1.7,
    s.timeSinceGround ?? 0, s.jumpQueued ?? 0, s.flags ?? 16, s.hp ?? 100, s.weaponIndex ?? 0,
    s.ammo?.[0] ?? 0, s.ammo?.[1] ?? 0, s.reloadMs ?? 0, s.respawnMs ?? 0,
    s.nades ?? 0, s.gloos ?? 0];
}
function packRemote(p) {
  const s = p.state;
  if (!s) return [p.id, 0, 0, 0, 0, 0, 1.7, 0, 0, 100];
  return [p.id, s.pos[0], s.pos[1], s.pos[2], s.yaw, s.pitch, s.height, s.flags, s.weapon, s.hp];
}
function rateLimit(player, key, interval) {
  const now = Date.now();
  if (now - (player.rates[key] || 0) < interval) return false;
  player.rates[key] = now;
  return true;
}
function handle(player, msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
  if (msg.t === 'ping') return send(player.ws, { t: 'pong', c: msg.c, serverTime: Date.now() });
  if (msg.t === 'create') return createRoom(player, msg.settings || {});
  if (msg.t === 'quick') {
    const room = [...rooms.values()].find(r => r.phase === 'lobby' && r.players.size < MAX_PLAYERS && !r.settings.isPrivate);
    return room ? enter(player, room) : createRoom(player, { isPrivate: false });
  }
  if (msg.t === 'join') {
    const room = rooms.get(String(msg.code || '').toUpperCase());
    return room ? enter(player, room) : send(player.ws, { t: 'err', msg: 'Room not found.' });
  }
  if (msg.t === 'leave') return leave(player);
  const room = player.room;
  if (!room) return;
  if (msg.t === 'start') {
    if (room.hostId !== player.id) return send(player.ws, { t: 'err', msg: 'Only the host can start the match.' });
    if (room.players.size < 2) return send(player.ws, { t: 'err', msg: 'At least two players are required.' });
    room.phase = 'playing'; room.startedAt = Date.now();
    for (const p of room.players.values()) { p.state = null; p.kills = 0; p.deaths = 0; }
    return publishRoom(room);
  }
  if (msg.t === 'in') {
    if (!rateLimit(player, 'input', 20)) return;
    if (Array.isArray(msg.i)) { player.lastInput = msg.i.slice(-8); if (Number.isInteger(msg.s)) player.ack = Math.max(player.ack || 0, msg.s + msg.i.length - 1); }
    if (msg.st) player.state = sanitizeState(msg.st);
    return;
  }
  if (room.phase !== 'playing') return;
  if (msg.t === 'fire') {
    if (!rateLimit(player, 'fire', 45)) return;
    if (!finiteArray(msg.o, 3, 10000) || !finiteArray(msg.d, 3, 2)) return;
    const len = Math.hypot(...msg.d) || 1;
    const d = msg.d.map(v => v / len);
    // Visual-only event relay. Damage is deliberately not awarded by an unverified client claim.
    const endpoint = msg.o.map((v, i) => v + d[i] * 100);
    room.events.push({ k: 'shot', id: player.id, w: String(msg.w || 'tac'), o: msg.o, e: [endpoint] });
    if (room.events.length > 100) room.events.splice(0, room.events.length - 100);
    return;
  }
  if (['reload', 'switch', 'nade', 'gloo'].includes(msg.t)) {
    if (!rateLimit(player, msg.t, 120)) return;
    const event = msg.t === 'reload' ? { k: 'reload', id: player.id, w: player.state?.weapon || 'tac' }
      : msg.t === 'switch' ? null
      : msg.t === 'nade' ? { k: 'throw', id: player.id }
      : null;
    if (event) room.events.push(event);
  }
}

wss.on('connection', ws => {
  const player = { id: uid(), session: uid(), ws, name: 'Player', avatar: 0, room: null,
    state: null, lastInput: [], rates: Object.create(null), kills: 0, deaths: 0 };
  clients.set(player.id, player);
  let welcomed = false;
  const helloTimer = setTimeout(() => { if (!welcomed) ws.close(1008, 'Protocol v6 hello required'); }, 10000);
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return send(ws, { t: 'err', msg: 'Invalid JSON.' }); }
    if (!welcomed) {
      if (msg.t !== 'hello' || msg.v !== 6) { send(ws, { t: 'err', msg: 'Protocol version 6 required.' }); return ws.close(1002, 'Protocol mismatch'); }
      welcomed = true; clearTimeout(helloTimer);
      player.name = safeName(msg.name); player.avatar = Number.isFinite(msg.avatar) ? Math.max(0, Math.min(7, msg.avatar)) : 0;
      send(ws, { t: 'welcome', id: player.id, session: player.session, signedIn: false, serverTime: Date.now() });
      return;
    }
    handle(player, msg);
  });
  ws.on('close', () => { clearTimeout(helloTimer); leave(player); clients.delete(player.id); });
  ws.on('error', () => {});
});

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.phase !== 'playing') continue;
    const members = [...room.players.values()];
    const events = room.events.splice(0, room.events.length);
    for (const player of members) {
      const others = members.filter(p => p.id !== player.id).map(packRemote);
      send(player.ws, { t: 'snap', time: now, ack: player.ack || 0, me: packMe(player.state, now), p: others, g: { w: [], n: [] }, ev: events });
    }
  }
}, TICK_MS).unref();

server.listen(PORT, '0.0.0.0', () => console.log(`Battle Arena X FFA protocol v6 listening on ${PORT}`));
