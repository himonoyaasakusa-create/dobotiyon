// 複数クライアント相当の自動テスト
// 部屋作成→参加→開始→手番進行→切断時CPU代行→再接続復帰→回終了→次の回
import { spawn } from 'node:child_process';

const PORT = 3457;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'OK ' : 'NG '} ${name}`); if (!cond) failures++; };

const server = spawn('node', ['server.js'], {
  cwd: new URL('..', import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT), CPU_GRACE_MS: '800', CPU_TURN_MS: '60', DEAL_MS: '50', LINGER_MS: '100' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));

async function post(path, body) {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
class Client {
  constructor(name) { this.name = name; this.state = null; this.ctrl = null; }
  async connect() {
    this.ctrl = new AbortController();
    const r = await fetch(`${BASE}/api/events?code=${this.code}&token=${this.token}`, { signal: this.ctrl.signal });
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 2);
            if (line.startsWith('data: ')) this.state = JSON.parse(line.slice(6));
          }
        }
      } catch (_) { /* 切断 */ }
    })();
    await this.waitFor((s) => s && s.me, '接続');
  }
  disconnect() { if (this.ctrl) this.ctrl.abort(); }
  async waitFor(fn, label, timeout = 8000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (fn(this.state)) return this.state;
      await sleep(30);
    }
    throw new Error(`timeout: ${this.name} ${label} phase=${this.state?.phase}`);
  }
  act(body) { return post('/api/action', { code: this.code, token: this.token, ...body }); }
}

try {
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/healthz'); break; } catch (_) { await sleep(100); } }

  const host = new Client('ホスト');
  const created = await post('/api/create', { name: 'ホスト', seed: 42 });
  host.code = created.data.code; host.token = created.data.token;
  check('部屋作成', !!host.code);
  await host.connect();

  const guest = new Client('ゲスト');
  const joined = await post('/api/join', { code: host.code, name: 'ゲスト' });
  guest.code = host.code; guest.token = joined.data.token;
  await guest.connect();
  const guest2 = new Client('ゲスト2');
  const joined2 = await post('/api/join', { code: host.code, name: 'ゲスト2' });
  guest2.code = host.code; guest2.token = joined2.data.token;
  await guest2.connect();
  await host.waitFor((s) => s.players.length === 3, '3人参加');
  check('招待コードで3人参加', true);

  const clients = [host, guest, guest2];
  await host.act({ action: 'start', dealCount: 3 });
  await host.waitFor((s) => s.phase === 'playing', '対戦開始');
  check('ホスト開始・配布', host.state.me.hand.length === 3 && host.state.deckCount === 52 - 9 - 1);
  check('他人の手札が送られていない', host.state.players.every((p) => p.openHand === null && !('hand' in p)));

  // 切断→CPU代行→再接続復帰（ゲストの番で切断するまで進める）
  let disconnected = false, cpuSeen = false, rejoined = false;
  let steps = 0;
  while (host.state.phase === 'playing' && steps < 600) {
    steps++;
    const s = host.state;
    const current = clients[s.turnIndex];
    if (!disconnected && current === guest && steps > 3) {
      guest.disconnect();
      disconnected = true;
      await host.waitFor((st) => st.players[1].cpu === true, 'CPU代行切替');
      cpuSeen = true;
      // CPU代行で手番が進むのを待ってから再接続
      await sleep(400);
      await guest.connect();
      await host.waitFor((st) => st.players[1].cpu === false && st.players[1].connected, '再接続復帰');
      rejoined = true;
      continue;
    }
    if (current.state?.players[current.state.me.seat].cpu) { await sleep(80); continue; }
    const cs = current.state;
    if (!cs || cs.phase !== 'playing' || cs.turnIndex !== cs.me.seat) { await sleep(40); continue; }
    const playable = cs.me.playable;
    if (playable.length) {
      const idx = playable[0];
      const card = cs.me.hand[idx];
      const body = { action: 'play', cardIdx: idx };
      if (card.rank === 'Q' && cs.me.hand.length > 1) body.hiddenIdx = cs.me.hand.findIndex((_, i) => i !== idx);
      if (card.rank === '7') body.suit = card.suit;
      const remaining = cs.me.hand.length - (body.hiddenIdx != null ? 2 : 1);
      if (remaining === 1) await current.act({ action: 'reach' });
      const r = await current.act(body);
      if (r.status !== 200) { await current.act({ action: 'draw' }); }
    } else if (cs.deckCount > 0 || cs.pendingDraw > 0) {
      if (cs.afterDraw) await current.act({ action: 'pass' });
      else await current.act({ action: 'draw' });
    } else {
      await current.act({ action: 'pass' });
    }
    await sleep(15);
  }
  check('切断でCPU代行に切替', cpuSeen);
  check('再接続で本人の操作に復帰', rejoined);
  await host.waitFor((s) => s.phase === 'roundEnd' || s.phase === 'setEnd', '回終了');
  const loser = host.state.players[host.state.lastLoserIndex];
  check('回終了・黒碁石追加', loser.stones === 1);

  const dealerClient = clients[host.state.dealerIndex];
  const r = await dealerClient.act({ action: 'next', dealCount: 4 });
  check('次の回へ', r.status === 200);
  await host.waitFor((s) => s.phase === 'playing' && s.round === 2, '第2回開始');
  check('第2回・4枚配布', host.state.me.hand.length === 4);
} catch (e) {
  console.error('テスト失敗:', e.message);
  failures++;
} finally {
  server.kill();
}
console.log(failures === 0 ? '全テスト合格' : `${failures}件失敗`);
process.exit(failures ? 1 : 0);
