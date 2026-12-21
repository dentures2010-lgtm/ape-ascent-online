/*
  Wooden Guys multiplayer server.
  - Serves the game page (public/index.html) over HTTP.
  - Relays every player's head and hand positions to everyone else over a WebSocket at /ws.
  - Everyone who opens the same address is in the same world. No accounts, nothing is saved.
*/
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 16;
const SEND_EVERY_MS = 66;          // about 15 updates per second
const MAX_MSG_BYTES = 600;
const MIN_MSG_GAP_MS = 25;         // ignore anyone sending faster than about 40 per second
const INDEX = path.join(__dirname, 'public', 'index.html');

// Secret owner key. Set it as an environment variable called OWNER_KEY on your host.
// Whoever opens the game with ?owner=YOURKEY once gets the secret golden button. Nobody else can.
const OWNER_KEY = (process.env.OWNER_KEY || '').trim();
const OWNER_HASH = OWNER_KEY ? crypto.createHash('sha256').update(OWNER_KEY).digest() : null;
const failedAuth = new Map();     // ip -> number of wrong keys
setInterval(() => failedAuth.clear(), 10 * 60 * 1000);
function keyIsOwner(key) {
  if (!OWNER_HASH || typeof key !== 'string' || key.length > 100) return false;
  const h = crypto.createHash('sha256').update(key).digest();
  return crypto.timingSafeEqual(h, OWNER_HASH);
}

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return; }
  if (url === '/' || url === '/index.html') {
    fs.readFile(INDEX, (err, data) => {
      if (err) { res.writeHead(500); res.end('index.html is missing'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found');
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_MSG_BYTES });
const players = new Map();         // id -> { ws, num, state, lastMsg, alive, dirty }
let nextId = 1;

// ---- PvP: a waiting list, and matches of two players. The server keeps the health, so nobody can cheat their own.
const queue = [];                  // ids waiting for an opponent
const matches = new Map();         // id -> match (both fighters point at the same object)
// ---- leaderboard: best fighters by level. Kept in memory and saved to a file (Render may wipe the file when it restarts) ----
const LB_FILE = path.join(__dirname, 'leaderboard.json');
const board = new Map();           // client id -> { n, l, x, t }
try { const o = JSON.parse(fs.readFileSync(LB_FILE, 'utf8')); Object.keys(o).slice(0, 500).forEach(k => { const e = o[k]; if (e && typeof e.l === 'number') board.set(k, { c: Math.max(0, Math.min(3, e.c | 0)), l: e.l | 0, x: e.x | 0, t: e.t | 0 }); }); } catch (e) {}
let lbSaveT = null;
function lbSave() { if (lbSaveT) return; lbSaveT = setTimeout(() => { lbSaveT = null; try { fs.writeFileSync(LB_FILE, JSON.stringify(Object.fromEntries(board))); } catch (e) {} }, 4000); }
function lbList(cid) {
  return [...board.entries()].sort((a, b) => b[1].l - a[1].l || b[1].x - a[1].x || a[1].t - b[1].t).slice(0, 10).map(([k, e]) => ({ c: e.c, l: e.l, x: e.x, me: k === cid }));
}
function clamp(v, lo, hi) { v = Number(v); if (!Number.isFinite(v)) return lo; return Math.max(lo, Math.min(hi, v)); }
function leaveQueue(id) { const i = queue.indexOf(id); if (i >= 0) queue.splice(i, 1); }
function endMatch(m, winId, reason) {
  if (!m.active) return;
  m.active = false;
  for (const pid of [m.a, m.b]) {
    matches.delete(pid);
    const pl = players.get(pid);
    if (pl) send(pl.ws, { t: 'pvpend', win: winId, reason });
  }
}
function tryPair() {
  while (queue.length >= 2) {
    const a = queue.shift(), b = queue.shift();
    const pa = players.get(a), pb = players.get(b);
    if (!pa || !pb) { if (pa) queue.unshift(a); if (pb) queue.unshift(b); continue; }
    const m = { a, b, hp: { [a]: 100, [b]: 100 }, active: true, start: Date.now() + 3400, last: { [a]: 0, [b]: 0 } };
    matches.set(a, m); matches.set(b, m);
    send(pa.ws, { t: 'pvpstart', opp: b, num: pb.num, slot: 0 });
    send(pb.ws, { t: 'pvpstart', opp: a, num: pa.num, slot: 1 });
  }
}

function freeNumber() {
  const used = new Set([...players.values()].map(p => p.num));
  for (let n = 1; n <= MAX_PLAYERS; n++) if (!used.has(n)) return n;
  return 0;
}
function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(obj, exceptId) {
  const data = JSON.stringify(obj);
  for (const [id, p] of players) if (id !== exceptId && p.ws.readyState === 1) p.ws.send(data);
}
function cleanState(s, owner) {
  // 18 numbers: head xyz, head quaternion xyzw, left hand xyz, right hand xyz, flags, hat, face, outfit, colour
  // optionally 8 more: left hand quaternion xyzw, right hand quaternion xyzw (hand rotation)
  if (!Array.isArray(s) || (s.length !== 18 && s.length !== 26)) return null;
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const v = s[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    if (i < 3 || (i >= 7 && i < 13)) { const lim = (i === 1 || i === 8 || i === 11) ? 1600 : 500; if (Math.abs(v) > lim) return null; out.push(v); }   // positions (height goes higher: the arena, city and damp forest sit at 600 to 1200)
    else if (i < 7 || i >= 18) { if (Math.abs(v) > 1.01) return null; out.push(v); }        // quaternions
    else if (i === 13) out.push((v & (owner ? 31 : 27)) | (v & 224) | (v & 768) | (v & 3072) | (v & 61440) | (v & 196608));   // bits 5-7: the weapon in hand (0 to 13, the high bits are 16-17)                                        // flags: bit 4 (secret skin) only for the owner
    else out.push(Math.max(0, Math.min(31, v | 0)));                                          // cosmetics
  }
  return out;
}

// ---- Be the Monster: a lobby queue and a relay. The host's page runs the round; the server only groups players and passes messages along.
const btmQueue = [];               // ids waiting for a game
const btmRooms = new Map();        // id -> room { ids: Set, host }
let btmSince = 0;
function btmLeave(id, why) {
  const qi = btmQueue.indexOf(id); if (qi >= 0) btmQueue.splice(qi, 1);
  const room = btmRooms.get(id); if (!room) return;
  btmRooms.delete(id); room.ids.delete(id);
  if (id === room.host) {
    for (const o of room.ids) { btmRooms.delete(o); const pl = players.get(o); if (pl) send(pl.ws, { t: 'btmend', why: 'host' }); }
    room.ids.clear(); return;
  }
  for (const o of room.ids) { const pl = players.get(o); if (pl) send(pl.ws, { t: 'btmr', from: id, d: { k: 'left', id: String(id) } }); }
  if (room.ids.size === 0) return;
}
setInterval(() => {
  const now = Date.now();
  for (let i = btmQueue.length - 1; i >= 0; i--) if (!players.has(btmQueue[i])) btmQueue.splice(i, 1);
  if (btmQueue.length >= 2 && !btmSince) btmSince = now;
  if (btmQueue.length < 2) btmSince = 0;
  if (btmQueue.length >= 4 || (btmQueue.length >= 2 && now - btmSince >= 6000)) {
    const ids = btmQueue.splice(0, 4); btmSince = btmQueue.length >= 2 ? now : 0;
    const room = { ids: new Set(ids), host: ids[0] };
    for (const id of ids) { btmRooms.set(id, room); const pl = players.get(id); if (pl) send(pl.ws, { t: 'btmstart', ids: ids.map(String), host: String(ids[0]) }); }
  }
}, 1000);

wss.on('connection', (ws, req) => {
  const ip = ((req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket.remoteAddress || '?').trim();
  let authTries = 0;
  const num = freeNumber();
  if (!num) { send(ws, { t: 'full' }); ws.close(1013, 'full'); return; }
  const id = nextId++;
  const p = { ws, num, state: null, lastMsg: 0, alive: true, dirty: false, owner: false };
  players.set(id, p);
  send(ws, { t: 'hi', id, num, count: players.size });
  broadcast({ t: 'count', count: players.size }, id);

  ws.on('pong', () => { p.alive = true; });
  ws.on('message', (data) => {
    const now = Date.now();
    // Be the Monster control messages get their own, looser gap so a position update sent just before can't swallow them
    const raw = data.toString();
    if (/^\{"t":"btm/.test(raw)) {
      if (now - (p.lastBtm || 0) < 15) return;
      p.lastBtm = now;
    } else {
      if (now - p.lastMsg < MIN_MSG_GAP_MS) return;
      p.lastMsg = now;
    }
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m) return;
    if (m.t === 'auth') {
      if (p.owner || authTries++ >= 5 || (failedAuth.get(ip) || 0) >= 20) return;
      if (keyIsOwner(m.key)) { p.owner = true; send(ws, { t: 'owner' }); }
      else failedAuth.set(ip, (failedAuth.get(ip) || 0) + 1);
      return;
    }
    if (m.t === 'lb') {                                            // a player reports their colour and fighter level
      const cid = String(m.cid || '');
      if (!/^[A-Za-z0-9-]{8,40}$/.test(cid)) return;
      p.cid = cid;
      const col = Math.max(0, Math.min(3, m.col | 0));              // 0 blue, 1 pink, 2 purple, 3 orange
      const l = Math.max(1, Math.min(99999, m.lvl | 0)), x = Math.max(0, Math.min(10000000, m.xp | 0));
      if (board.size < 500 || board.has(cid)) { const old = board.get(cid); board.set(cid, { c: col, l, x, t: old ? old.t : Date.now() }); lbSave(); }
      send(ws, { t: 'lbd', list: lbList(cid) });
      return;
    }
    if (m.t === 'lbget') { send(ws, { t: 'lbd', list: lbList(p.cid) }); return; }
    if (m.t === 'btmq') { if (!btmRooms.has(id) && !btmQueue.includes(id)) btmQueue.push(id); return; }
    if (m.t === 'btmcancel' || m.t === 'btmleave') { btmLeave(id); return; }
    if (m.t === 'btmr') {
      const room = btmRooms.get(id); if (!room || !m.d || typeof m.d !== 'object') return;
      const txt = JSON.stringify(m.d); if (txt.length > 480) return;
      const data = JSON.stringify({ t: 'btmr', from: String(id), d: m.d });
      for (const o of room.ids) if (o !== id) { const pl = players.get(o); if (pl && pl.ws.readyState === 1) pl.ws.send(data); }
      return;
    }
    if (m.t === 'pvpq') { p.arm = Math.max(0, Math.min(3, m.arm | 0)); if (!matches.has(id) && !queue.includes(id)) { queue.push(id); tryPair(); } return; }
    if (m.t === 'pvpcancel') { leaveQueue(id); return; }
    if (m.t === 'pvpleave') {
      leaveQueue(id);
      const mt = matches.get(id);
      if (mt && mt.active) endMatch(mt, id === mt.a ? mt.b : mt.a, 'forfeit');
      return;
    }
    if (m.t === 'hit') {
      const mt = matches.get(id);
      if (!mt || !mt.active || now < mt.start) return;
      if (now - mt.last[id] < 180) return;                         // at most one punch every 180 ms
      mt.last[id] = now;
      const victim = id === mt.a ? mt.b : mt.a;
      const vp = players.get(victim);
      const dmg = Math.max(1, Math.round(clamp(m.dmg, 1, 70) * (1 - [0, 0.15, 0.3, 0.45][vp ? (vp.arm | 0) : 0])));   // armor cuts the damage
      mt.hp[victim] = Math.max(0, mt.hp[victim] - dmg);
      const pv = players.get(victim);
      if (pv) send(pv.ws, { t: 'pvphit', dmg, dx: clamp(m.dx, -1, 1), dz: clamp(m.dz, -1, 1) });
      const msg = { t: 'pvphp', a: mt.a, ha: mt.hp[mt.a], b: mt.b, hb: mt.hp[mt.b] };
      for (const pid of [mt.a, mt.b]) { const pl = players.get(pid); if (pl) send(pl.ws, msg); }
      if (mt.hp[victim] <= 0) endMatch(mt, id, 'ko');
      return;
    }
    if (m.t !== 'u') return;
    const st = cleanState(m.s, p.owner);
    if (st) { p.state = st; p.dirty = true; }
  });
  ws.on('close', () => {
    btmLeave(id);
    leaveQueue(id);
    const mt = matches.get(id);
    if (mt && mt.active) endMatch(mt, id === mt.a ? mt.b : mt.a, 'left');
    players.delete(id);
    broadcast({ t: 'leave', id });
    broadcast({ t: 'count', count: players.size });
  });
  ws.on('error', () => {});
});

// send each player a snapshot of everyone else, but only when something moved
setInterval(() => {
  let anyDirty = false;
  for (const p of players.values()) if (p.dirty) { anyDirty = true; break; }
  if (!anyDirty) return;
  for (const [id, me] of players) {
    const snap = {};
    for (const [oid, o] of players) if (oid !== id && o.state) snap[oid] = [o.num, ...o.state];
    if (Object.keys(snap).length) send(me.ws, { t: 's', p: snap });
  }
  for (const p of players.values()) p.dirty = false;
}, SEND_EVERY_MS);

// drop connections that stopped answering
setInterval(() => {
  for (const [id, p] of players) {
    if (!p.alive) { p.ws.terminate(); continue; }
    p.alive = false; try { p.ws.ping(); } catch (e) {}
  }
}, 25000);

server.listen(PORT, () => console.log('Wooden Guys server running on port ' + PORT));
