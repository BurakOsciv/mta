const dgram = require('dgram');

function readEyeString(buf, state) {
  if (state.offset >= buf.length) return null;
  const len = buf[state.offset];
  state.offset += 1;
  if (len === 0) return '';
  const strLen = len - 1;
  if (state.offset + strLen > buf.length) return null;
  const str = buf.toString('utf8', state.offset, state.offset + strLen);
  state.offset += strLen;
  return str;
}

function parseEyeResponse(buf) {
  if (!buf || buf.length < 10) return null;
  if (buf.toString('ascii', 0, 4) !== 'EYE1') return null;

  const state = { offset: 4 };
  const game = readEyeString(buf, state);
  const port = readEyeString(buf, state);
  const serverName = readEyeString(buf, state);
  const gameType = readEyeString(buf, state);
  const mapName = readEyeString(buf, state);
  const version = readEyeString(buf, state);
  const passworded = readEyeString(buf, state);
  const playerCountStr = readEyeString(buf, state);
  const maxPlayersStr = readEyeString(buf, state);

  if (serverName === null) return null;

  const rules = {};
  let guard = 0;
  while (state.offset < buf.length && guard < 100) {
    guard++;
    const key = readEyeString(buf, state);
    if (!key) break;
    const val = readEyeString(buf, state);
    if (val === null) break;
    rules[key] = val;
  }

  const players = [];
  let pGuard = 0;
  while (state.offset < buf.length && pGuard < 4096) {
    pGuard++;
    const flags = buf[state.offset];
    state.offset += 1;
    const p = { name: '', team: '', skin: '', score: '', ping: '', time: '' };
    if (flags & 0x01) p.name = readEyeString(buf, state) || '';
    if (flags & 0x02) p.team = readEyeString(buf, state) || '';
    if (flags & 0x04) p.skin = readEyeString(buf, state) || '';
    if (flags & 0x08) p.score = readEyeString(buf, state) || '';
    if (flags & 0x10) p.ping = readEyeString(buf, state) || '';
    if (flags & 0x20) p.time = readEyeString(buf, state) || '';
    if (p.name || p.ping || p.score) players.push(p);
  }

  return {
    online: true,
    game: game || 'mta',
    port: parseInt(port, 10) || 0,
    serverName,
    gameType: gameType || '',
    mapName: mapName || '',
    version: version || '',
    passworded: passworded === '1',
    playerCount: parseInt(playerCountStr, 10) || players.length,
    maxPlayers: parseInt(maxPlayersStr, 10) || 0,
    rules,
    players
  };
}

function queryMtaServer({ host = '127.0.0.1', gamePort = 22003, timeoutMs = 1200 } = {}) {
  const asePort = (parseInt(gamePort, 10) || 22003) + 123;
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = dgram.createSocket('udp4');
    let done = false;

    const finish = (val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      resolve(val);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on('error', () => finish(null));
    socket.on('message', (msg) => {
      const parsed = parseEyeResponse(msg);
      if (parsed) parsed.latencyMs = Date.now() - start;
      finish(parsed);
    });

    socket.send(Buffer.from('s'), asePort, host, (err) => {
      if (err) finish(null);
    });
  });
}

module.exports = { queryMtaServer, parseEyeResponse };
