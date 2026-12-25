'use strict';
/* SPERMA online PvP server (WebSocket). Run: npm install ws && node server.js */
const http = require('http');
const crypto = require('crypto');
const WebSocket = require('ws');

const PORT = process.env.PORT || 8080;
const MAPS = ['banya', 'basement', 'barn', 'toilet', 'desert'];
const DIRS = ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'];
const ROUNDS_TO_WIN = 3;
const ELO_WIN = 15, ELO_LOSE = -20, ELO_MIN = 0, ELO_MAX = 3000;

const queue = new Set();       // clients waiting for match
const rooms = new Map();       // roomId -> room
let nextId = 1;

function sid() { return 'c' + (nextId++) + '_' + crypto.randomBytes(3).toString('hex'); }
function roomCode() { return crypto.randomBytes(3).toString('hex').toUpperCase(); }
function send(c, obj) { if (c && c.ws && c.ws.readyState === 1) { try { c.ws.send(JSON.stringify(obj)); } catch (e) {} } }
function sendBoth(room, obj) { send(room.p1, obj); send(room.p2, obj); }
function newSeq() { const a = []; for (let i = 0; i < 5; i++) a.push(DIRS[Math.floor(Math.random() * 4)]); return a; }
function cleanName(n) { return String(n || 'ИГРОК').replace(/[<>]/g, '').trim().slice(0, 16) || 'ИГРОК'; }
function normLook(l) { if (!l || typeof l !== 'object') return null; return { skin: String(l.skin || '').slice(0, 40), hat: String(l.hat || '').slice(0, 40), banana: String(l.banana || '').slice(0, 40) }; }
function skinLum(v) {
  if (v == null) return null;
  const s = String(v).toLowerCase().trim();
  if (!s) return null;
  if (/^#[0-9a-f]{3,8}$/i.test(s)) {
    let h = s.slice(1); if (h.length === 3 || h.length === 4) h = h.slice(0, 3).split('').map(c => c + c).join('');
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    if ([r, g, b].some(x => Number.isNaN(x))) return null;
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }
  const known = { milk: 1, white: 1, light: 0.9, beige: 0.64, default: 0.64, tan: 0.52, wheat: 0.72, choco: 0.28, dark: 0.22, brown: 0.32, black: 0.1 };
  for (const k in known) if (s.includes(k)) return known[k];
  return null;
}
function pickFirst(p1, p2) {
  const a = skinLum(p1.skin || (p1.look && p1.look.skin)), b = skinLum(p2.skin || (p2.look && p2.look.skin));
  if (a != null && b != null && Math.abs(a - b) > 0.03) return a > b ? 'p1' : 'p2';
  return Math.random() < 0.5 ? 'p1' : 'p2';
}
function otherSide(side) { return side === 'p1' ? 'p2' : 'p1'; }
function otherClient(room, c) { return room.p1 === c ? room.p2 : room.p1; }
function detach(c, notify) {
  if (!c) return;
  queue.delete(c);
  const room = c.room;
  if (room) {
    const opp = otherClient(room, c);
    if (!room.ended && notify) send(opp, { type: 'opponent_left' });
    room.ended = true;
    rooms.delete(room.id);
    if (opp) { opp.room = null; opp.you = null; }
    c.room = null; c.you = null;
  }
}
function createRoom(p1, p2) {
  p1.room = p2.room = null; queue.delete(p1); queue.delete(p2);
  let id = roomCode(); while (rooms.has(id)) id = roomCode();
  const room = {
    id, p1, p2, map: MAPS[Math.floor(Math.random() * MAPS.length)], first: pickFirst(p1, p2),
    hp: { p1: 100, p2: 100 }, progress: { p1: 0, p2: 0 }, seqIndex: { p1: 0, p2: 0 },
    seqs: { p1: newSeq(), p2: newSeq() }, rounds: { p1: 0, p2: 0 }, ended: false
  };
  p1.room = p2.room = room; p1.you = 'p1'; p2.you = 'p2'; p1.opponent = p2; p2.opponent = p1;
  rooms.set(id, room);
  send(p1, { type: 'matched', room: id, you: 'p1' });
  send(p2, { type: 'matched', room: id, you: 'p2' });
  send(p1, { type: 'start', room: id, map: room.map, first: room.first, you: 'p1', seq: room.seqs.p1, opponentLook: normLook(p2.look) });
  send(p2, { type: 'start', room: id, map: room.map, first: room.first, you: 'p2', seq: room.seqs.p2, opponentLook: normLook(p1.look) });
  console.log('[room] created', id, 'map', room.map, 'first', room.first);
}
function endMatch(room, winnerSide) {
  if (!room || room.ended) return;
  room.ended = true;
  for (const side of ['p1', 'p2']) {
    const c = room[side]; if (!c) continue;
    const delta = side === winnerSide ? ELO_WIN : ELO_LOSE;
    send(c, { type: 'match_end', room: room.id, winner: winnerSide, you: side, eloDelta: delta, rounds: room.rounds });
    c.room = null; c.you = null;
  }
  rooms.delete(room.id);
  console.log('[room] end', room.id, 'winner', winnerSide, 'rounds', room.rounds.p1 + ':' + room.rounds.p2);
}
function onFind(c, m) {
  detach(c, true);
  c.look = normLook(m.look); c.skin = m.skin || (m.look && m.look.skin) || ''; c.name = cleanName(m.name);
  let opp = null;
  for (const q of queue) { if (q !== c && q.ws && q.ws.readyState === 1) { opp = q; break; } }
  if (!opp) { queue.add(c); send(c, { type: 'searching' }); console.log('[queue] waiting', queue.size); return; }
  queue.delete(opp);
  createRoom(opp, c);
}
function onMessage(c, m) {
  const type = m.type;
  if (type === 'find') { onFind(c, m); return; }
  if (type === 'leave') { detach(c, true); return; }
  if (type === 'ping') { send(c, { type: 'pong' }); return; }
  const room = c.room;
  if (!room || room.ended || !c.you) return;
  const me = c.you, opp = otherClient(room, c), oSide = otherSide(me);
  if (type === 'input') {
    const arrow = m.arrow;
    if (arrow === 'reset' || arrow == null) {
      room.progress[me] = 0; room.seqIndex[me] = 0;
      send(opp, { type: 'opponent_input', arrow: 'reset', correct: false, progress: 0, seqIndex: 0 });
      return;
    }
    if (!DIRS.includes(arrow)) return;
    const seq = room.seqs[me], idx = room.seqIndex[me] || 0;
    const correct = arrow === seq[idx];
    if (correct) { room.seqIndex[me] = Math.min(5, idx + 1); room.progress[me] = Math.min(100, (room.progress[me] || 0) + 20); }
    else { room.progress[me] = 0; room.seqIndex[me] = 0; }
    send(opp, { type: 'opponent_input', arrow, correct, progress: room.progress[me], seqIndex: room.seqIndex[me] });
    return;
  }
  if (type === 'fire') {
    room.progress[me] = 0; room.seqIndex[me] = 0; room.seqs[me] = newSeq();
    send(opp, { type: 'opponent_fire' });
    send(c, { type: 'seq', seq: room.seqs[me] });
    return;
  }
  if (type === 'hp') {
    const target = oSide; // client reports the opponent's remaining HP after his own hit
    let hp = Math.round(Number(m.hp));
    if (!Number.isFinite(hp)) return;
    hp = Math.max(0, Math.min(100, hp));
    if (hp > room.hp[target]) return; // HP never increases within a round
    room.hp[target] = hp;
    send(opp, { type: 'hp', hp }); // tell the damaged player his new HP
    if (hp <= 0) {
      room.rounds[me] = (room.rounds[me] || 0) + 1;
      if (room.rounds[me] >= ROUNDS_TO_WIN) { endMatch(room, me); return; }
      room.hp.p1 = 100; room.hp.p2 = 100; room.progress.p1 = 0; room.progress.p2 = 0; room.seqIndex.p1 = 0; room.seqIndex.p2 = 0;
      room.seqs.p1 = newSeq(); room.seqs.p2 = newSeq();
      send(room.p1, { type: 'round', hp: 100, seq: room.seqs.p1, rounds: room.rounds });
      send(room.p2, { type: 'round', hp: 100, seq: room.seqs.p2, rounds: room.rounds });
    }
    return;
  }
}
const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ ok: true, service: 'sperma-pvp', queue: queue.size, rooms: rooms.size }));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('SPERMA PvP WebSocket server');
});
const wss = new WebSocket.Server({ server, perMessageDeflate: false });
wss.on('connection', (ws) => {
  const c = { id: sid(), ws, alive: true, room: null, you: null, look: null, skin: '', name: 'ИГРОК', opponent: null };
  ws.isAlive = true;
  ws.on('pong', () => { c.alive = true; ws.isAlive = true; });
  ws.on('message', (raw) => {
    c.alive = true;
    let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    onMessage(c, m);
  });
  ws.on('close', () => detach(c, true));
  ws.on('error', () => detach(c, true));
});
const heartbeat = setInterval(() => {
  for (const c of queue) if (!c.ws || c.ws.readyState !== 1) queue.delete(c);
  for (const [id, r] of rooms) if ((!r.p1 || r.p1.ws.readyState !== 1) && (!r.p2 || r.p2.ws.readyState !== 1)) rooms.delete(id);
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { try { ws.terminate(); } catch (e) {} continue; }
    ws.isAlive = false; try { ws.ping(); } catch (e) {}
  }
}, 15000);
wss.on('close', () => clearInterval(heartbeat));
server.listen(PORT, '0.0.0.0', () => console.log('[sperma-pvp] WebSocket server listening on :' + PORT));
module.exports = { server, wss };
