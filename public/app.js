'use strict';
const $ = (s) => document.querySelector(s);
const SUITS = ['spade', 'diamond', 'club', 'heart'];
const SYM = { spade: '♠', diamond: '♦', club: '♣', heart: '♥' };
const CALL = { spade: 'スペ！', club: 'ゲジ！', heart: 'バートル！', diamond: 'ダイヤン！' };
let code = null, token = null, state = null, source = null;
let selected = null, hiddenPick = null, soundOn = true, lastEventSeq = 0, lastRound = 0, wasMyTurn = false;

const params = new URLSearchParams(location.search);
if (params.get('room')) $('#codeInput').value = params.get('room').toUpperCase();
$('#nameInput').value = localStorage.getItem('dobotiyon-name') || '';

async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || '通信エラー'); e.inUse = data.inUse; throw e; }
  return data;
}
function saveSession() {
  localStorage.setItem('dobotiyon-name', $('#nameInput').value.trim());
  if (code && token) localStorage.setItem('dobotiyon-' + code, token);
}
function connect() {
  if (source) source.close();
  source = new EventSource(`/api/events?code=${encodeURIComponent(code)}&token=${encodeURIComponent(token)}`);
  source.onmessage = (e) => { const ns=JSON.parse(e.data); if(state&&ns.me&&state.me&&ns.me.hand&&state.me.hand&&ns.me.hand.length<state.me.hand.length){window.__drawnUntil=0;window.__drawnCount=1;} if(state&&ns.deckCount<state.deckCount&&ns.lastDrawSeat===ns.me.seat){const _dc=state.deckCount-ns.deckCount;try{const _old=(state.me.hand||[]).map(c=>c.suit+c.rank);window.__drawnKeys=window.__drawnKeys||[];for(const c of (ns.me.hand||[])){const k=c.suit+c.rank;const ix=_old.indexOf(k);if(ix>=0)_old.splice(ix,1);else window.__drawnKeys.push(k);}}catch(e){}window.__drawnCount=_dc;window.__drawnUntil=Date.now()+1800+120*(_dc-1);window.__riseDone=0;window.__riseAt=Date.now()+375+120*(_dc-1);setTimeout(()=>{try{render();}catch(e){}},395+120*(_dc-1));window.__drawHoldUntil=Date.now()+2150+120*(_dc-1);} else if(state&&ns.deckCount<state.deckCount&&ns.lastDrawSeat!=null&&ns.lastDrawSeat!==ns.me.seat&&Date.now()>(window.__drawHoldUntil||0)){window.__drawHoldUntil=Date.now()+700;} state=ns; render(); };
  source.onerror = () => { $('#status').textContent = '接続が切れました。再接続を試みています…（切断中はCPUが代行します）'; };
}
async function enter(data) {
  code = data.code; token = data.token; saveSession();
  $('#roomBox').hidden = false;
  $('#roomCode').textContent = code;
  $('#inviteLink').value = `${location.origin}${location.pathname}?room=${code}`;
  connect();
}
async function trySpectate(e) {
  if (e.inUse && confirm('使用中のため観戦しますか？')) {
    enter(await post('/api/spectate', { name: $('#nameInput').value.trim() || '観戦者' }));
    return true;
  }
  return false;
}
$('#createBtn').onclick = async () => {
  try { enter(await post('/api/create', { name: $('#nameInput').value.trim() || 'ホスト', token: localStorage.getItem('dobotiyon-3267') || undefined })); }
  catch (e) { if (!(await trySpectate(e))) $('#lobbyError').textContent = e.message; }
};
$('#joinBtn').onclick = async () => {
  const c = $('#codeInput').value.trim().toUpperCase();
  try {
    enter(await post('/api/join', { code: '3267', name: $('#nameInput').value.trim() || 'ゲスト', token: localStorage.getItem('dobotiyon-3267') || undefined }));
  } catch (e) { if (!(await trySpectate(e))) $('#lobbyError').textContent = e.message; }
};
$('#copyBtn').onclick = async () => {
  try { await navigator.clipboard.writeText($('#inviteLink').value); $('#copyBtn').textContent = 'コピーしました'; }
  catch (_) { $('#inviteLink').select(); document.execCommand('copy'); }
};
async function act(body) {
  if (body.action === 'play' || body.action === 'pass') { window.__drawnUntil = 0; window.__drawnCount = 1; window.__drawHoldUntil = 0; document.querySelectorAll('.drawClone').forEach(e => e.remove()); document.querySelectorAll('body > .fly').forEach(e => e.remove()); }
  try { await post('/api/action', { code, token, ...body }); }
  catch (e) { $('#status').textContent = e.message; }
}
$('#resetBtn').onclick = async () => {
  if (!confirm('部屋をリセットして全員退出しますか？')) return;
  await act({ action: 'reset' });
  localStorage.removeItem('dobotiyon-' + code);
  location.reload();
};
$('#addCpuBtn').onclick = () => act({ action: 'addCpu' });
$('#removeCpuBtn').onclick = () => act({ action: 'removeCpu' });
$('#startBtn').onclick = () => { unlockAudio(); act({ action: 'start', dealCount: Number($('#dealCount').value) }); };
$('#nextBtn').onclick = () => act({ action: 'next', dealCount: Number($('#nextDealCount').value) });
$('#menuBtn').onclick = async () => {
  if (!confirm('メインメニューに戻りますか？（全員退出します）')) return;
  await act({ action: 'reset' });
  localStorage.removeItem('dobotiyon-' + code);
  location.reload();
};
let localReachAt = 0;
$('#reachBtn').onclick = () => {
  // サーバー応答を待たず、押した瞬間に赤くして声を出す（体感ラグ対策）
  const btn = $('#reachBtn');
  btn.classList.add('declared');
  btn.textContent = 'リーチ宣言済み';
  btn.disabled = true;
  localReachAt = Date.now();
  speak('リーチ', state && state.me ? state.me.seat : 0);
  act({ action: 'reach' });
};
$('#drawBtn').onclick = () => act({ action: 'draw' });
$('#deckBtn').onclick = () => act({ action: 'draw' });
$('#passBtn').onclick = () => act({ action: 'pass' });
$('#soundBtn').onclick = () => {
  soundOn = !soundOn;
  $('#soundBtn').textContent = soundOn ? '音声 ON' : '音声 OFF';
  if (!soundOn && window.speechSynthesis) speechSynthesis.cancel();
};

/* ---------- カード描画（本物のピップ配置） ---------- */
const PIPS = {
  '2': [[50, 18], [50, 82, 1]],
  '3': [[50, 18], [50, 50], [50, 82, 1]],
  '4': [[32, 18], [68, 18], [32, 82, 1], [68, 82, 1]],
  '5': [[32, 18], [68, 18], [50, 50], [32, 82, 1], [68, 82, 1]],
  '6': [[32, 18], [68, 18], [32, 50], [68, 50], [32, 78, 1], [68, 78, 1]],
  '7': [[32, 16], [68, 16], [50, 33], [32, 50], [68, 50], [32, 84, 1], [68, 84, 1]],
  '8': [[32, 16], [68, 16], [50, 33], [32, 50], [68, 50], [50, 67, 1], [32, 84, 1], [68, 84, 1]],
  '9': [[32, 15], [68, 15], [32, 38], [68, 38], [50, 50], [32, 62, 1], [68, 62, 1], [32, 85, 1], [68, 85, 1]],
  '10': [[32, 14], [68, 14], [50, 26], [32, 38], [68, 38], [32, 62, 1], [68, 62, 1], [50, 74, 1], [32, 86, 1], [68, 86, 1]],
};
const TAG = { A: 'リバース', '2': 'ドロー2', '7': 'ワイルド', Q: '隠して出せる' };
const SUIT_PATH={spade:'M50 4C50 4 12 40 12 62a19 19 0 0 0 32 14c-2 8-6 14-12 18h36c-6-4-10-10-12-18a19 19 0 0 0 32-14C88 40 50 4 50 4Z',heart:'M50 92C20 66 6 50 6 32A22 22 0 0 1 50 18a22 22 0 0 1 44 14c0 18-14 34-44 60Z',diamond:'M50 2 88 50 50 98 12 50Z',club:'M50 6a20 20 0 1 1-6 39 22 22 0 1 0 12 33c-1 6-4 12-8 16h4c-4-4-7-10-8-16a22 22 0 1 0-12-33A20 20 0 0 1 50 6Z'};
const suitSvg=(suit)=>'<svg viewBox="0 0 100 100" aria-hidden="true"><path d="'+SUIT_PATH[suit]+'" fill="currentColor"/></svg>';
function cardEl(card, opts = {}) {
  const el = document.createElement(opts.button ? 'button' : 'div');
  el.className = 'pcard rank-' + card.rank + ((card.suit === 'diamond' || card.suit === 'heart') ? ' red' : '');
  if (opts.button) el.type = 'button';
  const sym = SYM[card.suit]; const ssvg = suitSvg(card.suit);
  let inner = `<span class="idx">${card.rank}<small>${ssvg}</small></span><span class="idx br">${card.rank}<small>${ssvg}</small></span>`;
  if (card.rank === 'A') inner += `<span class="ace">${ssvg}</span>`;
  else if (['J', 'Q', 'K'].includes(card.rank)) {
    const crown = card.rank === 'K' ? '♛' : card.rank === 'Q' ? '♕' : '♞';
    inner += `<span class="face"><span>${crown}${card.rank}</span><span>${ssvg}</span><span class="flip">${crown}${card.rank}</span></span>`;
  } else {
    inner += (PIPS[card.rank] || []).map(([x, y, f]) => { const hx = x; return `<span class="pip${f ? ' flip' : ''}" style="left:${hx}%;top:${y}%">${ssvg}</span>`; }).join('');
  }
  if (TAG[card.rank]) inner += `<span class="tag">${TAG[card.rank]}</span>`;
  el.innerHTML = inner;
  el.setAttribute('aria-label', sym + card.rank);
  return el;
}
const sortHand = (hand) => { const arr = hand.map((c, i) => ({ c, i }));
  const _keys = (window.__drawnKeys || []).slice(); const last = [];
  for (const k of _keys) { const ix = arr.findIndex(x => x.c.suit + x.c.rank === k); if (ix >= 0) last.push(arr.splice(ix, 1)[0]); }
  window.__drawnKeys = last.map(x => x.c.suit + x.c.rank);
  arr.sort((a, b) => SUITS.indexOf(a.c.suit) - SUITS.indexOf(b.c.suit)
    || 'AKQJ1098765432'.indexOf(a.c.rank) - 'AKQJ1098765432'.indexOf(b.c.rank));
  arr.push(...last);
  return arr; };
function swapFieldNow(f){window.__fieldTok=(window.__fieldTok||0)+1;const fc=document.querySelector('#fieldCard');if(!fc)return;fc.dataset.k=f?f.suit+f.rank:'';fc.innerHTML='';if(f)fc.appendChild(cardEl(f));}

/* ---------- 音声（候補: Web Speech API + WebAudio合成） ---------- */
let audioCtx = null;
function speak(text, seat) {
  if (!soundOn) return;
  if (text === 'ハッ、シャ') { playClip('hassha.mp3?v=202612211749'); return; }
  if (text === 'リーチ') { playClip('reach.mp3?v=202612202155'); return; }
  if (!window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text + '！');
  u.lang = 'ja-JP';
  u.rate = 1.05;
  u.pitch = [1.0, 0.8, 1.25, 0.65, 1.45][seat % 5];
  const ja = speechSynthesis.getVoices().find((v) => v.lang && v.lang.startsWith('ja'));
  if (ja) u.voice = ja;
  speechSynthesis.speak(u);
}
let shakiinBuf = null;
fetch('shakiin.mp3?v=202612211522').then(r => r.arrayBuffer()).then(b => { const ctx = audioCtx || (audioCtx = new (window.AudioContext || window.webkitAudioContext)()); return ctx.decodeAudioData(b); }).then(buf => { shakiinBuf = buf; }).catch(() => {});
function qSound(times) {
  if (!soundOn) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    if (shakiinBuf) { const src = audioCtx.createBufferSource(); src.buffer = shakiinBuf; src.connect(audioCtx.destination); src.start(); }
    else new Audio('shakiin.mp3?v=202612211522').play();
  } catch (e) {}
}
function playEvents() {
  for (const ev of state.events) {
    if (ev.seq <= lastEventSeq) continue;
    lastEventSeq = ev.seq;
    if (ev.type === 'voice' || ev.type === 'dobotiyon') {
      // 自分のリーチは押した瞬間に再生済みなので、サーバー経由の分は二重に鳴らさない
      const mine = state.me && ev.seat === state.me.seat && ev.text === 'リーチ' && Date.now() - localReachAt < 5000;
      if (ev.text === 'リーチ') reachSeat = ev.seat;
      if (!mine) { if (ev.type === 'dobotiyon' && window.speechSynthesis) speechSynthesis.cancel(); speak(ev.text, ev.seat || 0); }
    }
    if (ev.type === 'q') { if (ev.text === '2') { qMotion(state.myHiddenCard || null, ev.seat); } else { document.querySelectorAll('#placedCard').forEach(x=>x.remove()); qSound(1); } }
  }
}

/* ---------- 配札モーション ---------- */
function dealAnimation() {
  const layer = $('#dealLayer');
  layer.innerHTML = '';
  const targets = [[50, 88], [12, 45], [50, 14], [88, 45], [88, 82]];
  const n = state.players.length, total = n * state.dealCount;
  for (let i = 0; i < total; i++) {
    const seat = (state.dealerIndex + (i % n) - state.me.seat + n) % n;
    const [tx, ty] = seat === 0 ? targets[0] : targets[Math.min(seat, 4)];
    const d = document.createElement('div');
    d.className = 'fly';
    d.style.setProperty('--tx', tx + '%');
    d.style.setProperty('--ty', ty + '%');
    d.style.setProperty('--rot', (Math.random() * 24 - 12) + 'deg');
    d.style.animationDelay = '0ms';
    setTimeout(()=>layer.appendChild(d), i * 90);
  }
  setTimeout(() => { layer.innerHTML = ''; }, total * 90 + 700);
}

/* ---------- 表示 ---------- */
function stonesHtml(p) {
  return '<span class="stones">' + [0, 1, 2].map((i) =>
    `<span class="${i < p.stones ? '' : 'off'}">●</span>`).join('') + '</span>';
}
function seatHtml(p) {
  const badges = [
    p.cpu ? '<span class="badge cpu">CPU代行中</span>' : (!p.connected ? '<span class="badge">切断中</span>' : ''),
    p.reach ? '<span class="badge reach">リーチ</span>' : '',
    p.finished ? '<span class="badge finished">上がり</span>' : '',
  ].join('');
  const open = p.openHand ? '<div>' + p.openHand.map((c) => SYM[c.suit] + c.rank).join(' ') + '</div>' : '';
  const backs = '<span class="backs">' + Array.from({ length: Math.min(p.handCount, 13) }, () => '<span class="back"></span>').join('') + '</span>';
  return `<div class="nm"${p.finished?' style="color:#6b7280"':''}>${escapeHtml(p.name)}${badges}</div>
    <div class="meta"${p.finished?' style="color:#6b7280"':''}>${backs} 手札${p.handCount}枚 ${stonesHtml(p)} ${p.points}pt</div>${open}`;
}
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function render() {
  if (!state || !state.me) return;
  if (state.phase === 'reset') { localStorage.removeItem('dobotiyon-' + code); location.reload(); return; }
  playEvents();
  const isSpec = !!state.me.spectator; const baseSeat = isSpec ? 0 : state.me.seat; const me = isSpec ? { name: '観戦者', cpu: false, cpuManual: false, finished: true, stones: 0, points: 0 } : state.players[state.me.seat];
  const myTurnVoice = state.phase === 'playing' && state.turnIndex === state.me.seat && !me.finished;
  if (myTurnVoice && !wasMyTurn) speak('あなたの番', state.me.seat);
  wasMyTurn = myTurnVoice;
  const marksEl = $('#usedMarks');
  if (state.usedSpecials && state.phase !== 'lobby' && state.phase !== 'dealing') {
    const used = new Set(state.usedSpecials);
    marksEl.innerHTML = ['2','7','Q'].map((r) =>
      '<span class="umGroup">' + SUITS.map((su) =>
        `<span class="um${used.has(r + ':' + su) ? ' used' : ''}">${SYM[su]}</span>`).join('') + '</span>').join('');
  } else marksEl.innerHTML = '';
  const inLobby = state.phase === 'lobby';
  $('#lobby').hidden = !inLobby;
  $('#game').hidden = inLobby;
  if (inLobby) {
    $('#roomBox').hidden = false;
    $('#lobbyPlayers').innerHTML = state.players.map((p) =>
      `<li>${escapeHtml(p.name)}${p.id === state.hostId ? '（ホスト）' : ''}${p.cpuSeat ? '（CPU）' : p.connected ? '' : '（接続待ち）'}</li>`).join('');
    const isHost = state.me.id === state.hostId;
    $('#hostBox').hidden = !isHost;
    $('#waitText').hidden = isHost;
    $('#startBtn').disabled = state.players.length < 2;
    $('#waitText').textContent = state.players.length < 2 ? '招待リンクを送って、2人以上集まるのを待っています…' : 'ホストの開始を待っています…';
    return;
  }
  if (state.phase === 'shuffle' || state.phase === 'dealing') document.querySelectorAll('#placedCard').forEach(x=>x.remove());
  if (state.phase === 'dealing' && state.round !== lastRound) { lastRound = state.round; dealAnimation();
    window.__flippedRound=state.round; window.__flipUntil = Date.now() + 3750; setTimeout(()=>{ if(!state.field) return; const deck=document.querySelector('#deckBtn'),fc=document.querySelector('#fieldCard'); if(!deck||!fc) return;
      const _tb=document.querySelector('#table');const _tr=_tb.getBoundingClientRect();const _sc=_tr.width/_tb.offsetWidth||1;const _rel=e=>{const r=e.getBoundingClientRect();return{left:(r.left-_tr.left)/_sc,top:(r.top-_tr.top)/_sc};};const dr=_rel(deck),_fr=_rel(fc),fr={left:_fr.left,top:_fr.top,width:fc.offsetWidth,height:fc.offsetHeight};
      document.querySelectorAll('#openFlip').forEach(x=>x.remove()); const el=document.createElement('div'); el.id='openFlip'; el.style.cssText=`position:absolute;left:${dr.left}px;top:${fr.top}px;width:${fr.width}px;height:${fr.height}px;z-index:40;pointer-events:none;transform-style:preserve-3d;will-change:transform`;
      const bk=document.createElement('div'); bk.className='fly'; bk.style.cssText='position:absolute;inset:0;backface-visibility:hidden;border-radius:6px';
      const fcEl=cardEl(state.field); fcEl.style.cssText='position:absolute;inset:0;width:100%;height:100%;backface-visibility:hidden;transform:rotateY(180deg)';
      el.appendChild(bk); el.appendChild(fcEl);
      _tb.appendChild(el);
      {const _dx=fr.left-dr.left,_t0=performance.now();const _step=()=>{const t=Math.min(1,(performance.now()-_t0)/1800);const e=t;const ang=Math.acos(Math.max(-1,Math.min(1,1-2*t)))*180/Math.PI;el.style.transform='translate('+(_dx*e)+'px,0px) rotateY('+ang+'deg)';if(t<1)requestAnimationFrame(_step);};requestAnimationFrame(_step);}
      setTimeout(()=>{if(state.field)swapFieldNow(state.field); const fc2=document.querySelector('#fieldCard'); if(fc2) fc2.style.visibility=''; el.remove(); window.__flipUntil=0;},1800);
    }, 1800);
  }

  // 相手の席（自分の次の人から順に 左・上・右・右下）
  const n = state.players.length;
  const pos = ['pos-left', 'pos-top', 'pos-right', 'pos-bottomright'];
  const fk0 = state.field ? state.field.suit + state.field.rank : '';
  if ($('#fieldCard').dataset.k && $('#fieldCard').dataset.k !== fk0 && state.phase === 'playing' && Date.now() > fieldHoldUntil) {
    fieldHoldUntil = Date.now() + (reachSeat >= 0 ? 820 : (state.field && state.field.rank === 'Q' ? 1450 : 360));
  }
  {const _exp=[window.__drawHoldUntil||0,fieldHoldUntil||0,window.__drawnUntil||0].filter(x=>x>Date.now());if(_exp.length&&!window.__holdTimer){window.__holdTimer=setTimeout(()=>{window.__holdTimer=null;try{render();}catch(e){}},Math.min(..._exp)-Date.now()+20);}}let displayTurn = (Date.now() < (window.__drawHoldUntil||0) && state.lastDrawSeat != null) ? state.lastDrawSeat : ((Date.now() < fieldHoldUntil && state.lastPlaySeat != null) ? state.lastPlaySeat : state.turnIndex);
  $('#seats').innerHTML = '';
  for (let k = 1; k < n; k++) {
    const p = state.players[(baseSeat + k) % n];
    const d = document.createElement('div');
    d.dataset.seat = p.seat;
    d.className = 'seat ' + (n === 2 ? 'pos-top' : pos[k - 1]) + (displayTurn === p.seat && state.phase === 'playing' ? ' turn' : '');
    d.innerHTML = seatHtml(p);
    $('#seats').appendChild(d);
  }
  $('#mySeat').classList.toggle('turn', state.phase === 'playing' && displayTurn === state.me.seat && !isSpec);
  $('#mySeat').innerHTML = isSpec ? `観戦中${state.spectatorCount ? `（観戦者${state.spectatorCount}人）` : ''}` : `${escapeHtml(me.name)}（あなた）${me.cpu ? '<span class="badge cpu">CPU代行中</span>' : ''} ${stonesHtml(me)} ${me.points}pt${state.spectatorCount ? ` <span class="badge">観戦者${state.spectatorCount}人</span>` : ''}`;
  $('#deckMark').textContent = SYM[state.effectiveSuit] || '♠';
  $('#deckCount').textContent = state.deckCount;
  const fk = state.field ? state.field.suit + state.field.rank : '';
  $('#fieldCard').style.visibility = (state.phase === 'dealing' || Date.now() < (window.__flipUntil||0)) ? 'hidden' : '';
  if ($('#fieldCard').dataset.k !== fk) {
    if ($('#fieldCard').dataset.k && state.phase === 'playing') {
      fieldHoldUntil = Math.max(fieldHoldUntil, Date.now() + (reachSeat >= 0 ? 820 : (state.field && state.field.rank === 'Q' ? 1450 : 360)));
      const f = state.field; const _tok=(window.__fieldTok=(window.__fieldTok||0)+1);
      setTimeout(() => { if(window.__fieldTok!==_tok) return; swapFieldNow(f); render(); }, Math.max(360, fieldHoldUntil - Date.now()));
    } else if (Date.now() > fieldHoldUntil) {
      $('#fieldCard').dataset.k = fk; $('#fieldCard').innerHTML = ''; if (state.field) $('#fieldCard').appendChild(cardEl(state.field));
    }
  }
  const wildShown = state.field && state.field.rank === '7' && state.phase === 'playing';
  $('#suitBadge').hidden = true;
  if (wildShown) $('#suitBadge').textContent = SYM[state.effectiveSuit];
  { const es=$('#edgeStones'); es.innerHTML=''; const n2=state.players.length; const cls=['es-bottom','es-left','es-top','es-right','es-bottomright'];
    for(let k=0;k<n2;k++){const p=state.players[(baseSeat+k)%n2];const d=document.createElement('div');d.className='es '+(n2===2&&k===1?'es-top':cls[k]);d.textContent='⚫️'.repeat(p.stones);es.appendChild(d);} }
  $('#direction').textContent = state.direction === 1 ? '↻ 時計回り' : '↺ 反時計回り';

  renderHand();
  const myTurn = state.phase === 'playing' && state.turnIndex === state.me.seat && !me.cpu;
  $('#reachBtn').disabled = !myTurn || state.me.reachDeclared;
  $('#reachBtn').classList.toggle('declared', !!state.me.reachDeclared);
  $('#reachBtn').textContent = state.me.reachDeclared ? 'リーチ宣言済み' : 'リーチ';
  $('#playBtn').disabled = !myTurn || selected == null;
  $('#drawBtn').disabled = !myTurn || state.afterDraw || (state.deckCount === 0 && state.pendingDraw === 0);
  $('#deckBtn').disabled = $('#drawBtn').disabled;
  const stuck = myTurn && state.deckCount === 0 && (!state.playable || state.playable.length === 0);
  $('#passBtn').textContent = stuck ? '相手の番へ' : '出さない'; $('#passBtn').style.display = (state.afterDraw || stuck) ? '' : 'none';
  $('#passBtn').disabled = !myTurn || (!state.afterDraw && state.deckCount > 0 && state.pendingDraw === 0);
  const roundOver = state.phase === 'roundEnd' || state.phase === 'setEnd';
  $('#nextBox').hidden = !roundOver;
  const sum = $('#summary'); $('#table').appendChild(sum);
  if (state.phase === 'setEnd') {
    const sorted = [...state.players].sort((a, b) => a.stones - b.stones || b.points - a.points);
    let rank = 0, prev = null;
    sum.innerHTML = '<h2>🏆 勝敗結果</h2>' + sorted.map((p, i) => {
      if (prev === null || p.stones !== prev) { rank = i + 1; prev = p.stones; }
      const lose = p.stones >= 3;
      return `<div class="sumRow${lose ? ' lose' : ''}"><span>${rank}位</span><span class="sumName">${escapeHtml(p.name)}</span><span class="sumStones">${'⚫️'.repeat(p.stones)}</span><span>${p.points}pt</span>${lose ? '<span class="sumLose">負け</span>' : ''}</div>`;
    }).join('');
    if (sum.hidden) { sum.hidden = false; sum.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  } else sum.hidden = true;
  $('#nextBtn').textContent = state.phase === 'setEnd' ? 'このメンバーで続ける' : '次へ';

  $('#cpuBtn').style.display = isSpec ? 'none' : ''; $('#cpuBtn').textContent = me.cpuManual ? 'CPU代行中（戻る）' : 'CPU代行'; if (isSpec) { $('#nextBox').hidden = true; }
  const turnName = state.players[displayTurn] ? state.players[displayTurn].name : '';
  $('#status').textContent =
    state.phase === 'dealing' ? 'トランプを配っています…' :
    roundOver ? (state.phase === 'setEnd' ? 'セット終了。勝った人は+100ポイントです。' : '回が終了しました。') :
    (myTurn && displayTurn === state.me.seat) ? (state.pendingDraw > 0 ? `ドロー2を受けています（累計${state.pendingDraw}枚）。2を重ねるか引いてください。`
      : state.afterDraw ? '引いたカードも他の出せるカードも出せます。出さない場合は「出さない」を押してください。'
      : 'あなたの番です。') :
    `${turnName}の番です${state.players[displayTurn] && state.players[displayTurn].cpu ? '（CPU代行中）' : ''}`;
  const logEl = $('#log');
  logEl.innerHTML = state.log.map((l) => `<li>${escapeHtml(l)}</li>`).join('');
  logEl.scrollTop = logEl.scrollHeight;
}

function recommend(hand, playable, myTurnNow) {
  if (!myTurnNow || !state.usedSpecials) return -1; // ホスト（私）だけ
  if (!playable.size) { $('#deckBtn').classList.add('recommended'); return -1; }
  $('#deckBtn').classList.remove('recommended');
  const n = state.players.length;
  const nextP = state.players[(state.me.seat + state.direction + n) % n];
  let best = -1, bestScore = -1e9;
  for (const i of playable) {
    const c = hand[i];
    let score = 0;
    const left = hand.length - (c.rank === 'Q' && hand.length > 1 ? 2 : 1);
    if (left === 0) score += 1000;
    score += (hand.length - left) * 10;
    if (c.rank === '2' && state.deckCount > 0) score += nextP && nextP.handCount <= 2 ? 60 : 25;
    if (c.rank === 'A') score += nextP && nextP.handCount === 1 ? 70 : 15;
    if (c.rank === '7') score -= hand.length > 2 ? 20 : 0;
    if (c.rank === 'Q') score += 20;
    score += hand.filter((h) => h.suit === c.suit).length * 3;
    if (score > bestScore) { bestScore = score; best = i; }
  }
  return best;
}
function renderHand() {
  const handEl = $('#hand');
  const hand = state.me.hand;
  const playable = new Set(state.me.playable);
  if (selected != null && !hand[selected]) { selected = null; hiddenPick = null; }
  if (state.afterDraw && state.turnIndex === state.me.seat && playable.has(hand.length - 1) && hand[hand.length - 1].rank !== 'Q') selected = hand.length - 1;
  const qSelected = selected != null && hand[selected] && hand[selected].rank === 'Q' && hand.length > 1;
  // 引いた直後も手札全体を横に並べ、全て見えるようにする
  const myTurnNow = state.phase === 'playing' && state.turnIndex === state.me.seat;
  handEl.className = ((qSelected) ? 'spread' : '') + (hand.length >= 5 ? ' narrow' : '');
  handEl.style.setProperty('--n', Math.max(1, hand.length));
  {const _dcnt=((state.afterDraw&&state.turnIndex===state.me.seat)||Date.now()<(window.__drawnUntil||0))?Math.min(hand.length,window.__drawnCount||1):0;handEl.style.transform='';}
  handEl.innerHTML = '';
  const recommendedIdx = recommend(hand, playable, myTurnNow);
  const sorted = sortHand(hand);
  sorted.forEach(({ c, i }, order) => {
    const el = cardEl(c, { button: true });
    if (!qSelected && order > 0) {
      // 重なり: 4枚以下は2/3、5枚以上は4/5（見える幅1/5にマーク・数字が入る）
      el.style.marginLeft = hand.length >= 5 ? 'calc(var(--card-w) * -0.8)' : 'calc(var(--card-w) * -0.66)';
    }
    {const _cnt=((state.afterDraw&&state.turnIndex===state.me.seat)||Date.now()<(window.__drawnUntil||0))?Math.min(sorted.length,window.__drawnCount||1):0;if(_cnt&&order>=sorted.length-_cnt&&sorted.length>1){if(order===sorted.length-1)el.style.marginLeft='calc(var(--card-w) * -0.5)';el.style.transform='translateY('+(i===selected?'-2px':'0px')+')';const _ra=(window.__riseAt||0)-120*(_cnt-1-(order-(sorted.length-_cnt)));if(Date.now()<_ra+700)el.style.visibility='hidden';}}
    if (playable.has(i)) el.classList.add('playable');
    if (i === recommendedIdx) el.classList.add('recommended');
    if (i === selected) el.classList.add('selected');
    if (i === hiddenPick) el.classList.add('hiddenPick');
    el.onclick = () => {
      if (qSelected && i !== selected) {
        hiddenPick = hiddenPick === i ? null : i; // 隠すカードの選択・変更・取り消し
      } else if (selected != null && hand[selected] && hand[selected].rank !== 'Q' && c.rank === 'Q' && playable.has(i)) {
        hiddenPick = selected; selected = i; // 隠すカードを先に選んでからQ
      } else if (selected === i && playable.has(i) && state.phase === 'playing' && state.turnIndex === state.me.seat) {
        document.querySelector('#playBtn').click(); return;
      } else {
        selected = selected === i ? null : i;
        if (!hand[selected] || hand[selected].rank !== 'Q') hiddenPick = null;
      }
      render();
    };
    handEl.appendChild(el);
  });
  if (!hand.length) handEl.textContent = '上がり';
}
$('#cpuBtn').onclick = () => act({ action: 'toggleCpu' });
$('#playBtn').onclick = () => {
  const card = state.me.hand[selected];
  if (!card) return;
  if (card.rank === '7' && state.me.hand.length > 1) { showWild(); return; }
  submitPlay(null);
};
function submitPlay(suit) {
  const body = { action: 'play', cardIdx: selected };
  if (hiddenPick != null) { body.hiddenIdx = hiddenPick; window.__myHiddenCard = state.me.hand[hiddenPick]; }
  if (suit) body.suit = suit;
  selected = null; hiddenPick = null;
  act(body);
}
function showWild() {
  const box = $('#wildButtons');
  box.innerHTML = '';
  for (const suit of SUITS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = SYM[suit] + ' ' + (suit === state.effectiveSuit ? 'ゾク！（変更なし）' : CALL[suit]);
    b.onclick = () => { $('#wildModal').hidden = true; submitPlay(suit); };
    box.appendChild(b);
  }
  $('#wildModal').hidden = false;
}
$('#wildBack').onclick = () => { $('#wildModal').hidden = true; };
document.addEventListener('pointerdown', () => {
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); } catch (e) {}
  if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(''); u.volume = 0; speechSynthesis.speak(u); }
}, { once: true });
let lastDiscard = -1, lastPashiAt = 0, prevField = null, fieldHoldUntil = 0, reachSeat = -1;
setInterval(() => {
  if (!state) return;
  const dc = state.discardCount;
  if (dc == null) return;
  // 上がりの1枚は同じ更新でroundEnd/setEndになるため、置いた時のパシッだけ鳴らす（Q2枚はqMotion側で鳴らす）
  if (lastDiscard >= 0 && dc > lastDiscard && dc - lastDiscard < 2 && dc > 1 && (state.phase === 'roundEnd' || state.phase === 'setEnd')) { if (soundOn) playPashi(); }
  if (lastDiscard >= 0 && dc > lastDiscard && state.field && dc - lastDiscard < 2 && state.phase === 'playing' && dc > 1) {
    const n=state.players.length;
    const player=state.lastPlaySeat!=null?state.lastPlaySeat:((state.turnIndex-(state.direction||1))%n+n)%n;
    const rel=((player-state.me.seat)%n+n)%n;
    const seatEl=rel===0?(document.querySelectorAll('#hand .pcard')[document.querySelectorAll('#hand .pcard').length-1]||document.querySelector('#hand')):document.querySelector('.seat[data-seat="'+((baseSeatOf()+rel)%state.players.length)+'"]');
    const fc=document.querySelector('#fieldCard');
    if(seatEl&&fc){
      const sr=seatEl.getBoundingClientRect(),fr=fc.getBoundingClientRect();
      const el=cardEl(state.field);el.style.cssText=`position:absolute;left:${sr.left+sr.width/2-fr.width/2}px;top:${sr.top+sr.height/2-fr.height/2}px;width:${fr.width}px;height:${fr.height}px;z-index:40;pointer-events:none;transition:all .35s ease`;
      document.body.appendChild(el);
      if(player===reachSeat){reachSeat=-1;fieldHoldUntil=Date.now()+820;
        el.style.transition='all .6s ease-out';
        requestAnimationFrame(()=>{el.style.left=fr.left+'px';el.style.top=(fr.top-46)+'px';el.style.transform='scale(1.85)';});
        setTimeout(()=>{el.style.transition='all .12s ease-in';el.style.top=fr.top+'px';el.style.transform='scale(1)';},620);
        el.id='placedCard';document.querySelectorAll('#placedCard').forEach(x=>{if(x!==el)x.remove();});{const _f=state.field;setTimeout(()=>{swapFieldNow(_f);if(soundOn)playPashi();el.remove();fieldHoldUntil=0;try{render();}catch(e){}},820);}
      }else{
        requestAnimationFrame(()=>{el.style.left=fr.left+'px';el.style.top=fr.top+'px';});
        fieldHoldUntil=Date.now()+360; el.id='placedCard'; document.querySelectorAll('#placedCard').forEach(x=>{if(x!==el)x.remove();}); {const _f=state.field;setTimeout(()=>{swapFieldNow(_f);if(soundOn)playPashi();el.remove();fieldHoldUntil=0;try{render();}catch(e){}},360);}
      }
    } else if(soundOn) playPashi();
  }
  lastDiscard = dc; prevField = state.field;
}, 150);
// 配札の「シャシャシャシャ」音
let lastDealPhase = '';
setInterval(() => {
  if (!state || !soundOn) return;
  if (state.phase === 'dealing' && lastDealPhase !== 'dealing') {
    try {
      const ctx = audioCtx || (audioCtx = new (window.AudioContext || window.webkitAudioContext)());
      for (let i = 0; i < 16; i++) {
        const t = ctx.currentTime + i * 0.09;
        const buf = ctx.createBuffer(1, ctx.sampleRate * 0.06, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let j = 0; j < d.length; j++) d[j] = (Math.random() * 2 - 1) * (1 - j / d.length);
        const src = ctx.createBufferSource(); src.buffer = buf;
        const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 3500; f.Q.value = 0.8;
        const g = ctx.createGain(); g.gain.value = 0.18;
        src.connect(f).connect(g).connect(ctx.destination); src.start(t);
      }
    } catch (e) {}
  }
  lastDealPhase = state.phase;
}, 200);

// ゲーム開始時の音声アンロック
function unlockAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    g.gain.value = 0.0001; o.connect(g).connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.05);
  } catch (e) {}
  try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch (e) {}
}
document.addEventListener('pointerdown', unlockAudio, { once: true });
setInterval(()=>{try{const b=document.querySelector('#drawBtn');if(!b)return;const any=document.querySelector('#hand .pcard.playable');b.classList.toggle('yellow',!any&&!b.disabled);}catch(e){}},300);
// カードを出した瞬間の「パシっ」
async function playPashi() {
  if (!soundOn) return;
  lastPashiAt = Date.now();
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state !== 'running') await audioCtx.resume();
    const t = audioCtx.currentTime + 0.02, len = audioCtx.sampleRate * 0.12;
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = audioCtx.createBufferSource(); src.buffer = buf;
    const f = audioCtx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2500;
    const g = audioCtx.createGain(); g.gain.setValueAtTime(0.8, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    src.connect(f).connect(g).connect(audioCtx.destination); src.start(t);
  } catch (e) {}
}
// 復帰時の音声再開
document.addEventListener('visibilitychange', () => { if (!document.hidden) unlockAudio(); });
document.addEventListener('pointerdown', () => { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); });
window.addEventListener('pageshow', unlockAudio);
// Q選択時の案内
setInterval(() => { try { if (typeof selected !== 'undefined' && selected != null && state && state.hand && state.hand[selected] && state.hand[selected].rank === 'Q') document.querySelector('#status').textContent = '隠すカードを選んでください。'; } catch (e) {} }, 300);
// 隠すカードの表示
setInterval(() => { try { document.querySelectorAll('#hand .pcard .hideLabel').forEach(e => e.remove()); if (typeof hiddenPick !== 'undefined' && hiddenPick != null) { const el = document.querySelectorAll('#hand .pcard')[hiddenPick]; if (el) { const s = document.createElement('span'); s.className = 'hideLabel'; s.textContent = '隠すカード'; s.style.cssText = 'position:absolute;left:50%;bottom:6px;transform:translateX(-50%);background:#111;color:#fff;font-size:12px;border-radius:6px;padding:2px 8px;white-space:nowrap;z-index:6'; el.appendChild(s); } } } catch (e) {} }, 300);

// 録音音声の再生
const clipBufs = {};
function playClip(url) { try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); const go = () => { const src = audioCtx.createBufferSource(); src.buffer = clipBufs[url]; src.connect(audioCtx.destination); src.start(); }; if (clipBufs[url]) go(); else fetch(url).then(r => r.arrayBuffer()).then(b => audioCtx.decodeAudioData(b)).then(buf => { clipBufs[url] = buf; go(); }).catch(() => {}); } catch (e) {} }
['hassha.mp3?v=202612211749','reach.mp3?v=202612202155'].forEach(u => fetch(u).then(r => r.arrayBuffer()).then(b => { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); return audioCtx.decodeAudioData(b); }).then(buf => { clipBufs[u] = buf; }).catch(() => {}));
// 次へ自動移行カウントダウン
let nextCount = null;
setInterval(() => { try { const b = document.querySelector('#nextBtn'); const vis = b && b.offsetParent !== null && state && state.phase === 'roundEnd'; if (!vis) { nextCount = null; return; } if (nextCount === null) nextCount = 19; if (nextCount > 19) { b.textContent = '次へ'; return; } b.textContent = '次へ（' + nextCount + '）'; if (nextCount <= 0) { nextCount = 999; b.click(); } else nextCount--; } catch (e) {} }, 1000);

let tiltOn=false;
function setForce(v){document.body.classList.toggle('forceLandscape',!!v&&window.innerHeight>=window.innerWidth)}
window.addEventListener('deviceorientation',e=>{if(e.gamma==null)return;const g=Math.abs(e.gamma);if(g>50&&!tiltOn){tiltOn=true;setForce(true)}else if(g<25&&tiltOn){tiltOn=false;setForce(false)}});
let _rzT=null;
function onOrient(){if(window.innerWidth>window.innerHeight)document.body.classList.remove('forceLandscape');else if(tiltOn)setForce(true);clearTimeout(_rzT);_rzT=setTimeout(()=>{try{if(code&&token&&(!source||source.readyState===2))connect();if(state)render();}catch(e){}},250);}
window.addEventListener('resize',onOrient);
window.addEventListener('orientationchange',onOrient);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)onOrient();});
document.addEventListener('pointerdown',async()=>{try{if(typeof DeviceOrientationEvent!=='undefined'&&DeviceOrientationEvent.requestPermission)await DeviceOrientationEvent.requestPermission()}catch(e){}},{once:true});

// 30秒放置で5秒カウントダウン後にCPU代行
let idleSince = Date.now(), idleTurnKey = '';
document.addEventListener('pointerdown', () => { idleSince = Date.now(); }, true);
setInterval(() => { try {
  if (!state || !state.me || state.me.spectator || state.phase !== 'playing' || state.turnIndex !== state.me.seat) { idleSince = Date.now(); idleTurnKey=''; return; }
  const key = state.round + ':' + state.turnIndex + ':' + state.log.length;
  if (key !== idleTurnKey) { idleTurnKey = key; idleSince = Date.now(); return; }
  const sec = Math.floor((Date.now() - idleSince) / 1000);
  if (sec >= 30 && sec < 35) document.querySelector('#status').textContent = '放置のためCPU代行まで ' + (35 - sec);
  if (sec >= 35) { idleSince = Date.now(); act({ action: 'toggleCpu' }); }
} catch (e) {} }, 500);

// Qで隠して出すモーション：重なり→左右→戻る→左右入れ替え→戻る（離れる時だけ軽いシャカ音）
function shakaLight() {
  if (!soundOn) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t = audioCtx.currentTime, len = audioCtx.sampleRate * 0.035;
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = audioCtx.createBufferSource(); src.buffer = buf;
    const f = audioCtx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 6500; f.Q.value = 1.2;
    const g = audioCtx.createGain(); g.gain.value = 0.25;
    src.connect(f).connect(g).connect(audioCtx.destination); src.start(t);
  } catch (e) {}
}
function baseSeatOf(){return state.me&&state.me.spectator?0:(state.me?state.me.seat:0);}
function qMotion(hiddenCard, seat) { document.querySelectorAll('#placedCard').forEach(x=>x.remove()); fieldHoldUntil=Date.now()+1250;
  const table = document.querySelector('#table'); if (!table || !state.field) { if (soundOn) playPashi(); return; }
  const layer = document.createElement('div'); layer.className='qLayer';
  const n = state.players.length, rel = state.me.spectator ? seat : (seat - state.me.seat + n) % n;
  const dirs = [[0,40,0],[-100,0,-90],[0,-40,0],[100,0,90],[100,40,45]];
  const [dx, dy, rot] = n === 2 && rel === 1 ? dirs[2] : dirs[Math.min(rel,4)];
  let cx=innerWidth/2,cy=innerHeight/2;const seatEl=rel===0?(document.querySelector('#hand .pcard')||document.querySelector('#mySeat')):document.querySelector('.seat[data-seat="'+((baseSeatOf()+rel)%state.players.length)+'"]');if(seatEl){const r=seatEl.getBoundingClientRect();cx=r.left+r.width/2;cy=r.top+r.height/2;}
  layer.style.cssText = `position:fixed;left:${cx}px;top:${cy}px;width:0;height:0;z-index:20;pointer-events:none;transform:rotate(${rot}deg)`;
  const mk = (html, z) => { const d = document.createElement('div'); d.innerHTML = html; d.style.cssText = `position:absolute;left:50%;top:50%;width:88px;height:125px;margin:-62px 0 0 -44px;transition:transform .06s;z-index:${z}`; layer.appendChild(d); return d; };
  const back = mk(hiddenCard ? '' : '<div style="width:100%;height:100%;background:repeating-linear-gradient(45deg,#7f1d1d 0 6px,#991b1b 6px 12px);border:3px solid #fff;border-radius:8px;box-sizing:border-box"></div>', 1); if (hiddenCard) { const el = cardEl(hiddenCard); el.style.width='88px'; el.style.height='125px'; back.appendChild(el); }
  const q = mk('', 2); const qel = cardEl(state.field); qel.style.width='88px'; qel.style.height='125px'; q.appendChild(qel);
  document.body.appendChild(layer);
  const move = (qx, bx, fast) => { const tr = fast ? 'transform .06s' : 'transform .18s'; q.style.transition = tr; back.style.transition = tr; q.style.transform = `translateX(${qx}px)`; back.style.transform = `translateX(${bx}px)`; };
  setTimeout(() => { shakaLight(); move(50, -50, true); }, 50);
  setTimeout(() => move(0, 0), 250);
  setTimeout(() => { shakaLight(); move(-50, 50, true); }, 500);
  setTimeout(() => move(0, 0), 700);
  setTimeout(() => { const fc=document.querySelector('#fieldCard'); if(fc){const fr=fc.getBoundingClientRect(); layer.style.transition='all .35s ease'; layer.style.left=(fr.left+fr.width/2)+'px'; layer.style.top=(fr.top+fr.height/2)+'px'; layer.style.transform='rotate(0deg)';} }, 950);
  {const _qf=state.field;setTimeout(() => { swapFieldNow(_qf); layer.remove(); if (soundOn) playPashi(); fieldHoldUntil=0; try{render();}catch(e){} }, 1450);}
}

// シャッフルモーション→配る枚数選択
let shuffleShown = false;
setInterval(() => {
  try {
    if (!state || state.phase !== 'shuffle') { shuffleShown = false; return; }
    if (shuffleShown) return; shuffleShown = true;
    const table = document.querySelector('#table'); if (!table) return;
    const layer = document.createElement('div');
    layer.style.cssText = 'position:absolute;inset:0;z-index:30;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:rgba(11,90,56,.55)';
    const _cb='position:absolute;left:0;top:0;width:64px;height:92px;background:repeating-linear-gradient(45deg,#7f1d1d 0 6px,#991b1b 6px 12px);border:3px solid #fff;border-radius:8px;box-shadow:0 2px 5px rgba(0,0,0,.35)';
    layer.innerHTML = '<div id="shufPile" style="position:relative;width:64px;height:92px">' +
      '<div style="'+_cb+';transform:translate(-4px,6px);z-index:1"></div>' +
      [0,1,2,3,4,5,6].map(i=>'<div class="shufM" style="'+_cb+';z-index:2;opacity:0"></div>').join('') +
      '<div style="'+_cb+';transform:translate(4px,-6px);z-index:3"></div>' +
      '</div><div style="color:#fff;font-weight:800;font-size:20px">シャッフル中…</div><div id="dealPick" style="display:none;gap:12px"></div>';
    document.body.appendChild(layer);
    const pile=layer.querySelector('#shufPile');
    pile.animate([{transform:'translateX(0)'},{transform:'translateX(-8px)',offset:.5},{transform:'translateX(0)'}],{duration:260,iterations:7,easing:'linear'});
    layer.querySelectorAll('.shufM').forEach((c,i)=>{
      c.animate([
        {transform:'translate(0,0)',opacity:1,zIndex:2,offset:0},
        {transform:'translate(86px,0)',opacity:1,zIndex:2,offset:.2},
        {transform:'translate(86px,-8px)',opacity:1,zIndex:4,offset:.21},
        {transform:'translate(4px,-12px)',opacity:1,zIndex:4,offset:1}
      ],{duration:245,delay:i*260,easing:'linear',fill:'forwards'});
    });
    let _sk=0; const _siv=setInterval(()=>{ shakaLight(); if(++_sk>=7) clearInterval(_siv); },260);
    setTimeout(showPick,1900);
    function showPick() {
      const box = layer.querySelector('#dealPick'); box.style.display = 'flex';
      const mine = state.me && (state.me.seat === state.dealerIndex || state.me.id === state.hostId);
      if (!mine) { box.innerHTML = '<span style="color:#fff;font-weight:700">親が配る枚数を選んでいます…</span>'; return; }
      box.innerHTML = '<span style="color:#fff;font-weight:800;align-self:center">配る枚数</span>' + [3,4,5].map(n=>`<button data-n="${n}" style="font-size:20px;font-weight:800;padding:10px 22px;border-radius:999px;border:0;background:#f2c14e">${n}枚</button>`).join('');
      box.querySelectorAll('button').forEach(b => b.onclick = () => { layer.remove(); act({action:'deal', dealCount:Number(b.dataset.n)}); });
    }
    const chk = setInterval(() => { if (!state || state.phase !== 'shuffle') { layer.remove(); clearInterval(chk); } }, 300);
  } catch (e) {}
}, 300);
document.querySelector('#menuBtn').onclick = () => { const ov=document.createElement('div'); ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:300;display:flex;align-items:center;justify-content:center'; ov.innerHTML='<div style="background:#fff;color:#111;border-radius:14px;padding:22px;text-align:center;max-width:80vw"><p style="margin:0 0 16px;font-weight:700">ゲームを終了します。よろしいですか？</p><button id="quitYes" style="margin-right:10px;padding:10px 22px;border-radius:999px;border:none;background:#b91c1c;color:#fff;font-weight:700">はい</button><button id="quitNo" style="padding:10px 22px;border-radius:999px;border:1px solid #999;background:#fff;color:#111;font-weight:700">いいえ</button></div>'; document.body.appendChild(ov); ov.querySelector('#quitNo').onclick=()=>ov.remove(); ov.querySelector('#quitYes').onclick=()=>{ try { localStorage.removeItem('dobotiyon-3267'); sessionStorage.clear(); } catch(e){} location.href = location.pathname; }; };
document.body.appendChild(document.querySelector('#menuBtn'));
function reviveAudio(){try{if(!audioCtx||audioCtx.state==='closed')audioCtx=new(window.AudioContext||window.webkitAudioContext)();if(audioCtx.state!=='running')audioCtx.resume();}catch(e){}}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)reviveAudio();});
window.addEventListener('pageshow',reviveAudio);
window.addEventListener('focus',reviveAudio);
document.addEventListener('pointerdown',reviveAudio,true);
let prevDeck=null;
setInterval(()=>{try{document.querySelectorAll('.drawClone').forEach(e=>{if(Date.now()-(+e.dataset.t||0)>1600){e.remove();try{render();}catch(_){}}});if(!state||state.deckCount==null)return;if(prevDeck!=null&&state.deckCount<prevDeck&&state.phase==='playing'){const n=state.players.length;const drawer=state.lastDrawSeat!=null?state.lastDrawSeat:state.turnIndex;document.querySelectorAll('#placedCard').forEach(x=>x.remove());if(Date.now()>(window.__drawHoldUntil||0))window.__drawHoldUntil=Date.now()+(drawer===state.me.seat?2150+120*(prevDeck-state.deckCount-1):700); if(drawer===state.me.seat&&state.turnIndex===state.me.seat){const _dc=prevDeck-state.deckCount;window.__drawnCount=_dc;window.__drawnUntil=Date.now()+1800+120*(_dc-1);window.__riseDone=0;window.__riseAt=Date.now()+375+120*(_dc-1);setTimeout(()=>{try{render();}catch(e){}},395+120*(_dc-1)); setTimeout(()=>{try{render();}catch(e){}},1820+120*(_dc-1));}try{render();}catch(e){}const rel=((drawer-state.me.seat)%n+n)%n;const seatEl=rel===0?(document.querySelectorAll('#hand .pcard')[document.querySelectorAll('#hand .pcard').length-1]||document.querySelector('#hand')):document.querySelector('.seat[data-seat="'+drawer+'"]');const deck=document.querySelector('#deckBtn');const main=document.querySelector('#game');if(seatEl&&deck&&main){const ctr=el=>{let x=el.offsetWidth/2,y=el.offsetHeight/2;while(el&&el!==main){x+=el.offsetLeft;y+=el.offsetTop;el=el.offsetParent;}return[x,y];};const[sx,sy]=ctr(deck),[tx,ty]=ctr(seatEl);for(let i=0;i<Math.min(prevDeck-state.deckCount,8);i++){const d=document.createElement('div');d.className='fly';d.style.cssText='animation:none;position:absolute;left:0;top:0;width:88px;height:125px;z-index:15;pointer-events:none;border-radius:6px';main.appendChild(d);if(rel===0){document.body.appendChild(d);d.style.position='fixed';d.style.zIndex='80';const dr=deck.getBoundingClientRect(),sr=seatEl.getBoundingClientRect();d.style.width=sr.width+'px';d.style.height=sr.height+'px';const line0=Math.max(...[...document.querySelectorAll('#hand .pcard')].map(e=>e.getBoundingClientRect().bottom)),y0=dr.top+dr.height/2-sr.height/2,x0=dr.left+dr.width/2-sr.width/2;d.style.transform='translate('+x0+'px,'+y0+'px)';const _t0=performance.now()+i*120;const _fly=()=>{const t=performance.now()-_t0;if(t<0){requestAnimationFrame(_fly);return;}const p=Math.min(1,t/600);const cards=document.querySelectorAll('#hand .pcard');const _cnt2=Math.min(prevDeck-state.deckCount,state.me.hand.length);const last=cards[cards.length-_cnt2+i]||cards[cards.length-1];const line=cards.length?Math.max(...[...cards].map(e=>e.getBoundingClientRect().bottom)):line0;const lr=last?last.getBoundingClientRect():sr;const x1=lr.left;const x=x0+(x1-x0)*Math.min(1,t/375);const y=y0+(line-y0)*p;d.style.transform='translate('+x+'px,'+y+'px)';d.style.clipPath='inset(0 0 '+Math.max(0,y+sr.height-line)+'px 0)';if(p<1)requestAnimationFrame(_fly);};requestAnimationFrame(_fly);setTimeout(()=>d.remove(),620+i*120);const _cnt=Math.min(prevDeck-state.deckCount,state.me.hand.length);if(i<_cnt&&state.me.hand.length>1){const _idx=state.me.hand.length-_cnt+i;const _cards0=document.querySelectorAll('#hand .pcard');const c=_cards0[_cards0.length-_cnt+i].cloneNode(true);c.classList.remove('selected');c.classList.add('drawClone');c.dataset.t=Date.now();if(state.me.playable.includes(_idx))c.classList.add('playable');const _el0=_cards0[_cards0.length-_cnt+i];const _sc=sr.width/_el0.offsetWidth;c.dataset.sc=_sc;c.style.cssText='position:fixed;left:'+sr.left+'px;top:'+(line0-sr.height)+'px;width:'+_el0.offsetWidth+'px;height:'+_el0.offsetHeight+'px;z-index:90;pointer-events:none;margin:0;visibility:hidden;transform-origin:0 0';document.body.appendChild(c);const _delay=Math.max(0,((window.__riseAt||Date.now()+375)-120*(_cnt-1-i))-Date.now());const _r0=performance.now()+_delay;const _rise=()=>{const t=performance.now()-_r0;const p=t<0?0:Math.min(1,t/700);const e=1-Math.pow(1-p,3);const cards=document.querySelectorAll('#hand .pcard');const last=cards[cards.length-_cnt+i];if(last){const r=last.getBoundingClientRect();const line=Math.max(...[...cards].map(x=>x.getBoundingClientRect().bottom));const sel=selected===_idx;c.classList.toggle('selected',sel);c.style.visibility='';if(t<0){c.style.left=r.left+'px';c.style.top=(line-r.height)+'px';}c.style.transform='translateY('+(r.height*(1-e)+(sel?-2*e:0))+'px) scale('+(c.dataset.sc||1)+')';c.style.clipPath='inset(0 0 '+(r.height*(1-e))+'px 0)';}if(p<1)requestAnimationFrame(_rise);};requestAnimationFrame(_rise);setTimeout(()=>{c.remove();try{render();}catch(e){}},_delay+880);}}else{d.animate([{transform:'translate('+(sx-44)+'px,'+(sy-62)+'px)'},{transform:'translate('+(tx-44)+'px,'+(ty-62)+'px)'}],{duration:450,delay:i*120,easing:'ease',fill:'forwards'});setTimeout(()=>d.remove(),600+i*120);}}}}if(window.__drawHoldUntil&&Date.now()<window.__drawHoldUntil&&!window.__drawHoldTimer){window.__drawHoldTimer=setTimeout(()=>{window.__drawHoldTimer=null;try{render();}catch(e){}},window.__drawHoldUntil-Date.now()+30);}prevDeck=state.deckCount;}catch(e){}},200);

setInterval(()=>{try{let b=document.querySelector('#backSelBtn');const show=typeof selected!=='undefined'&&selected!=null;if(show&&!b){b=document.createElement('button');b.id='backSelBtn';b.textContent='戻す';b.style.cssText='position:fixed;left:170px;bottom:28px;z-index:90;padding:12px 22px;border-radius:999px;background:transparent;color:#f5b921;font-weight:800;border:2px solid #f5b921';b.onclick=()=>{selected=null;hiddenPick=null;try{render();}catch(e){}};document.body.appendChild(b);}if(b){b.style.display=show?'block':'none';if(show){const h=document.querySelector('#hand');if(h){const r=h.getBoundingClientRect();b.style.left=(r.right-b.offsetWidth-8)+'px';b.style.top=(r.bottom-52)+'px';b.style.bottom='auto';}}}}catch(e){}},300);

setInterval(()=>{try{const fc=document.querySelector('#fieldCard');if(fc&&Date.now()<(window.__flipUntil||0))fc.style.visibility='hidden';}catch(e){}},100);
// 長押し中だけ拡大して上下左右にずらせる。離すと戻る。
(function(){const g=document.querySelector('main');if(!g)return;let t=null,sx=0,sy=0,dx=0,dy=0,zoom=false;
const tr=()=>{g.style.transform='translate('+dx+'px,'+dy+'px) scale(1.8)';};
g.addEventListener('pointerdown',e=>{sx=e.clientX;sy=e.clientY;dx=0;dy=0;t=setTimeout(()=>{zoom=true;g.style.transition='transform .18s';tr();},350);});
g.addEventListener('pointermove',e=>{if(!zoom)return;dx=e.clientX-sx;dy=e.clientY-sy;g.style.transition='none';tr();});
const off=e=>{clearTimeout(t);if(zoom){zoom=false;g.style.transition='transform .18s';g.style.transform='';if(e){e.preventDefault();e.stopPropagation();}setTimeout(()=>{g.style.transition='';},200);}};
g.addEventListener('pointerup',off,true);g.addEventListener('pointercancel',off,true);
g.addEventListener('click',e=>{if(g.dataset.zoomed){e.preventDefault();e.stopPropagation();delete g.dataset.zoomed;}},true);
const _off=off;g.addEventListener('pointerup',()=>{if(zoom)g.dataset.zoomed='1';},true);
document.addEventListener('contextmenu',e=>{if(zoom)e.preventDefault();});
})();
