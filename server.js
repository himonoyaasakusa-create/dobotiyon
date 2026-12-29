'use strict';
/*
 * ドボチョン 招待対戦版サーバー
 * 依存パッケージなし（Node.js 標準モジュールのみ）。
 * 通信は POST（操作）+ Server-Sent Events（状態配信）。
 * 対戦状態はサーバーだけが保持し、手札は本人の接続にだけ送る。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const CPU_GRACE_MS = Number(process.env.CPU_GRACE_MS || 6000); // 切断後CPU代行までの猶予
const CPU_TURN_MS = Number(process.env.CPU_TURN_MS || 1700);    // CPUの手番の間隔（少しゆっくり）
const DEAL_MS = Number(process.env.DEAL_MS || 2600);           // 配札モーション時間
const LINGER_MS = Number(process.env.LINGER_MS || 3000);       // 終了時の余韻
const ROOM_TTL_MS = 6 * 60 * 60 * 1000;

const SUITS = ['spade', 'diamond', 'club', 'heart']; // 強さ順 ♠>♦>♣>♥
const SUIT_SYMBOL = { spade: '♠', diamond: '♦', club: '♣', heart: '♥' };
const RANKS = ['A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2']; // 強さ順
const WILD_CALL = { spade: 'スペ', club: 'ゲジ', heart: 'バートル', diamond: 'ダイヤン' };

const rooms = new Map();

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function makeDeck(rng) {
  const deck = [];
  for (const suit of SUITS) for (const rank of RANKS) deck.push({ suit, rank });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const cardText = (c) => SUIT_SYMBOL[c.suit] + c.rank;
const strength = (c) => (RANKS.length - RANKS.indexOf(c.rank)) * 10 + (SUITS.length - SUITS.indexOf(c.suit));
const id = (n) => crypto.randomBytes(n).toString('hex');
const roomCode = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[crypto.randomInt(chars.length)];
  return rooms.has(s) ? roomCode() : s;
};

function createRoom(hostName, seed) {
  const room = {
    // 既定の部屋コードは 3267（使用中の場合のみランダム）
    code: '3267',
    createdAt: Date.now(),
    rng: mulberry32(seed != null ? Number(seed) : crypto.randomInt(2 ** 31)),
    players: [],          // {id, token, name, hand, finished, stones, points, connected, cpu, disconnectedAt, reachDeclared, conns:Set}
    hostId: null,
    dealerIndex: 0,
    phase: 'lobby',       // lobby | dealing | playing | roundEnd | setEnd
    round: 0,
    dealCount: 3,
    deck: [],
    field: null,          // 場のカード
    effectiveSuit: null,  // ワイルド指定後の有効スート
    discardCount: 0,
    direction: 1,
    turnIndex: 0,
    afterDraw: false,     // 山札から引いた後、出せるカードを選べる状態
    drawnCard: null,
    pendingDraw: 0,       // ドロー2の累計（最大8）
    reverseStreak: 0,
    passStreak: 0,
    log: [],
    events: [],           // {seq, type, text, seat} 音声・表示用
    eventSeq: 0,
    lastLoserIndex: null,
    roundEndReason: null,
    stallOpen: false,
    cpuTimer: null,
    spectators: [],
    dealTimer: null,
  };
  rooms.set(room.code, room);
  const host = addPlayer(room, hostName);
  room.hostId = host.id;
  return { room, player: host };
}
function addPlayer(room, name) {
  const player = {
    id: id(6), token: id(16),
    name: String(name || 'プレイヤー').slice(0, 12) || 'プレイヤー',
    hand: [], finished: false, stones: 0, points: 0,
    connected: false, cpu: false, disconnectedAt: null,
    reachDeclared: false, conns: new Set(),
  };
  room.players.push(player);
  return player;
}
function log(room, text) {
  room.log.push(text);
  if (room.log.length > 60) room.log.splice(0, room.log.length - 60);
}
function emit(room, type, text, seat) {
  room.events.push({ seq: ++room.eventSeq, type, text, seat });
  if (room.events.length > 40) room.events.splice(0, room.events.length - 40);
}

/* ---------------- ゲーム進行 ---------------- */
const activePlayers = (room) => room.players.filter((p) => !p.finished);
function nextIndex(room, from) {
  const n = room.players.length;
  let i = from;
  for (let k = 0; k < n; k++) {
    i = (i + room.direction + n) % n;
    if (!room.players[i].finished) return i;
  }
  return from;
}
function isPlayable(room, card) {
  if (!room.field) return false;
  if (card.rank === '7') return card.suit === room.effectiveSuit; // ワイルドは同スートのみ
  return card.suit === room.effectiveSuit || card.rank === room.field.rank;
}
function playableCards(room, player) {
  if (room.pendingDraw > 0) {
    // ドロー2を受けている間は、重ねる2だけが出せる（最大8枚まで）
    return room.pendingDraw >= 8 ? [] : player.hand.filter((c) => c.rank === '2');
  }
  return player.hand.filter((c) => isPlayable(room, c));
}

function maybeCpuDeal(room) {
  const d = room.players[room.dealerIndex];
  if (d && (d.cpuSeat || d.cpuManual || !d.connected)) setTimeout(() => { if (room.phase === 'shuffle') startRound(room, 3); }, 1800);
}
function startRound(room, dealCount) {
  room.dealCount = Math.min(5, Math.max(3, Number(dealCount) || 3));
  room.round += 1;
  room.phase = 'dealing';
  room.direction = 1;
  room.pendingDraw = 0;
  room.reverseStreak = 0;
  room.passStreak = 0;
  room.afterDraw = false;
  room.drawnCard = null;
  room.stallOpen = false;
  room.roundEndReason = null;
  room.lastLoserIndex = null;
  for (const p of room.players) { p.hand = []; p.finished = false; p.reachDeclared = false; }
  const deck = makeDeck(room.rng);
  // 親から時計回りに1枚ずつ配る
  for (let k = 0; k < room.dealCount; k++) {
    for (let s = 0; s < room.players.length; s++) {
      room.players[(room.dealerIndex + s) % room.players.length].hand.push(deck.pop());
    }
  }
  room.field = deck.pop(); if (room.field.rank === 'A' && room.players.length > 2) room.direction = -1;
  room.usedSpecials = [];
  if (['2','7','Q'].includes(room.field.rank)) room.usedSpecials.push(room.field.rank + ':' + room.field.suit);
  room.effectiveSuit = room.field.suit;
  room.deck = deck;
  room.discardCount = 1;
  room.turnIndex = room.dealerIndex; // 親が最初に出す
  log(room, `第${room.round}回開始。親は${room.players[room.dealerIndex].name}、${room.dealCount}枚配布。場は${cardText(room.field)}`);
  emit(room, 'deal', '', room.dealerIndex);
  broadcast(room);
  clearTimeout(room.dealTimer);
  room.dealTimer = setTimeout(() => {
    if (room.phase !== 'dealing') return;
    room.phase = 'playing';
    broadcast(room);
    maybeCpu(room);
  }, DEAL_MS);
}

function endTurn(room) {
  room.afterDraw = false;
  room.drawnCard = null;
  if (room.phase !== 'playing') return;
  room.turnIndex = nextIndex(room, room.turnIndex);
  // 山札がなく出せるカードもない場合は自動で次の人へ
  let guard = 0;
  while (room.deck.length === 0 && room.pendingDraw === 0 && guard++ < 10) {
    const cur = room.players[room.turnIndex];
    if (!cur || cur.finished || playableCards(room, cur).length > 0) break;
    log(room, `${cur.name}は出せるカードがないため自動で次の番へ進みました。`);
    if (checkStall(room)) return;
    room.turnIndex = nextIndex(room, room.turnIndex);
  }
  broadcast(room);
  maybeCpu(room);
}

function drawCards(room, player, count) {
  room.lastDrawSeat = room.players.indexOf(player);
  let drawn = 0;
  while (drawn < count && room.deck.length > 0) {
    player.hand.push(room.deck.pop());
    drawn++;
  }
  if (player.hand.length !== 1) player.reachDeclared = false;
  return drawn;
}

function checkStall(room) {
  if (room.phase !== 'playing' || room.deck.length > 0 || room.pendingDraw > 0) return false;
  const act = activePlayers(room);
  if (act.length <= 1) return false;
  if (act.some((p) => p.hand.some((c) => isPlayable(room, c)))) return false;
  // 手詰まり: 手札が多い人が負け、同数なら強いカードを持つ人が負け
  room.stallOpen = true;
  const maxCount = Math.max(...act.map((p) => p.hand.length));
  const tied = act.filter((p) => p.hand.length === maxCount);
  let loser = tied[0];
  for (const p of tied) {
    const best = Math.max(...p.hand.map(strength), 0);
    const loserBest = Math.max(...loser.hand.map(strength), 0);
    if (best > loserBest) loser = p;
  }
  log(room, `手詰まり。全員の手札をオープンしました。${loser.name}の負けです。`);
  finishRound(room, room.players.indexOf(loser), 'stall');
  return true;
}

function finishRound(room, loserIndex, reason) {
  const loser = room.players[loserIndex];
  loser.stones += 1;
  room.lastLoserIndex = loserIndex;
  room.roundEndReason = reason;
  room.dealerIndex = loserIndex; // 負けた人が次の親
  const setOver = loser.stones >= 3;
  if (setOver) {
    for (const p of room.players) if (p !== loser) p.points += 100; loser.points -= (room.players.length - 1) * 100;
    room.phase = 'setEnd';
    log(room, `${loser.name}に黒碁石が3つ揃いました。${loser.name}の負け。勝った人は+100ポイント。`);
    emit(room, 'setEnd', '', loserIndex);
  } else {
    room.phase = 'roundEnd';
    log(room, `${loser.name}に黒碁石を1つ追加しました（${loser.stones}つ）。`);
    emit(room, 'stone', '', loserIndex);
  }
  broadcast(room);
}

function afterPlay(room, player, card, opts) {
  // 上がり判定と特殊効果（ワイルド以外は上がり時も発動）
  const finishedNow = player.hand.length === 0;
  if (finishedNow) {
    player.finished = true;
    emit(room, 'dobotiyon', card.rank === '2' ? 'ウン、ドボ' : card.rank === 'A' ? 'バク、ドン' : 'ドボチョン', room.players.indexOf(player));
    log(room, `${player.name}がドボチョン！上がりです。`);
  }
  if (card.rank === 'A' && activePlayers(room).length > 2) {
    room.direction *= -1;
    room.reverseStreak += 1;
    const call = room.reverseStreak >= 2 ? 'ガヤシン' : 'バクシン';
    if (!finishedNow) emit(room, 'voice', call, room.players.indexOf(player));
    log(room, `${player.name}のリバース。「${call}！」`);
  } else {
    room.reverseStreak = 0;
  }
  if (card.rank === '2' && room.deck.length > 0) {
    room.pendingDraw = Math.min(8, room.pendingDraw + 2);
    if (!finishedNow) emit(room, 'voice', 'ハッ、シャ', room.players.indexOf(player));
    log(room, `${player.name}のドロー2。「ハッ、シャ！」（累計${room.pendingDraw}枚）`);
  } else if (card.rank === '2') {
    log(room, '山札がないためドロー2は効力がありません。');
  }
  if (card.rank === '7' && !finishedNow) {
    const suit = SUITS.includes(opts.suit) ? opts.suit : card.suit;
    const unchanged = suit === room.effectiveSuitBefore;
    room.effectiveSuit = suit;
    const call = unchanged ? 'ゾク' : WILD_CALL[suit];
    if (!finishedNow) emit(room, 'voice', call, room.players.indexOf(player));
    log(room, `${player.name}のワイルド。マークは${SUIT_SYMBOL[suit]}「${call}！」`);
  }
  const act = activePlayers(room);
  if (act.length === 1) {
    finishRound(room, room.players.indexOf(act[0]), 'last');
    return;
  }
  if (checkStall(room)) return;
  endTurn(room);
}

function playCard(room, player, cardIdx, opts = {}) {
  const card = player.hand[cardIdx];
  if (!card) return 'カードがありません';
  if (room.pendingDraw > 0) {
    if (card.rank !== '2' || room.pendingDraw >= 8) return 'ドロー2を重ねるか、引いてください';
  } else if (!isPlayable(room, card)) {
    return 'そのカードは出せません';
  }
  let hidden = null;
  if (card.rank === 'Q' && opts.hiddenIdx != null && opts.hiddenIdx !== cardIdx) {
    hidden = player.hand[opts.hiddenIdx];
    if (!hidden) return '隠すカードがありません';
  }
  const handBefore = player.hand.length;
  room.effectiveSuitBefore = room.effectiveSuit;
  // 手札から取り除く（大きい添字から）
  const remove = hidden ? [cardIdx, opts.hiddenIdx].sort((a, b) => b - a) : [cardIdx];
  for (const i of remove) player.hand.splice(i, 1);
  room.field = card;
  if (card.rank !== '7' || player.hand.length === 0) room.effectiveSuit = card.suit;
  room.discardCount += hidden ? 2 : 1;
  room.lastPlaySeat = room.players.indexOf(player);
  room.usedSpecials = room.usedSpecials || [];
  if (['2','7','Q'].includes(card.rank)) room.usedSpecials.push(card.rank + ':' + card.suit);
  if (hidden && ['2','7','Q'].includes(hidden.rank)) room.usedSpecials.push(hidden.rank + ':' + hidden.suit);
  room.passStreak = 0;
  room.afterDraw = false;
  room.drawnCard = null;
  log(room, hidden
    ? `${player.name}が${cardText(card)}を下に1枚隠して合計2枚出しました。`
    : `${player.name}が${cardText(card)}を出しました。`);
  room.lastHidden = hidden ? { seat: room.players.indexOf(player), card: hidden } : null;
  if (card.rank === 'Q') emit(room, 'q', hidden ? '2' : '1', room.players.indexOf(player));
  // リーチ宣言の判定（Qで上がる場合は不要）
  const exempt = card.rank === 'Q' && player.hand.length === 0;
  if (!exempt) {
    if (handBefore === 2 && player.hand.length === 1 && !player.reachDeclared) {
      player.reachDeclared = true;
      emit(room, 'voice', 'リーチ', room.players.indexOf(player));
      log(room, `${player.name}がリーチを宣言しました。`);
    }
  }
  if (player.hand.length !== 1) player.reachDeclared = false;
  afterPlay(room, player, card, opts);
  return null;
}

function doDraw(room, player) {
  if (room.pendingDraw > 0) {
    const total = room.pendingDraw;
    room.pendingDraw = 0;
    room.reverseStreak = 0;
    const n = drawCards(room, player, total);
    log(room, `${player.name}が山札から${n}枚引きました。`);
    if (checkStall(room)) return null;
    endTurn(room);
    return null;
  }
  if (room.afterDraw) return 'すで引いています。出せるカードを出すか「出さない」を選んでください';
  if (room.deck.length === 0) return '山札がありません';
  const card = room.deck.pop();
  room.lastDrawSeat = room.players.indexOf(player);
  player.hand.push(card);
  if (player.hand.length !== 1) player.reachDeclared = false;
  room.reverseStreak = 0;
  log(room, `${player.name}が山札から1枚引きました。`);
  if (playableCards(room, player).length > 0) {
    room.afterDraw = true;      // 引いたカードも他の出せるカードも選択可能
    room.drawnCard = card;
    broadcast(room);
    maybeCpu(room);
  } else {
    if (checkStall(room)) return null;
    endTurn(room);
  }
  return null;
}
function doPass(room, player) {
  if (room.afterDraw) { // 「出さない」
    if (room.deck.length === 0 && playableCards(room, player).length > 0) return '山札が0枚のため、出せるカードを出してください';
    log(room, `${player.name}は出さずに番を終えました。`);
    if (checkStall(room)) return null;
    endTurn(room);
    return null;
  }
  if (room.pendingDraw > 0) {
    if (room.deck.length > 0) return 'ドロー2を重ねるか引いてください';
    room.pendingDraw = 0; // 山札なしのため免除
    log(room, `${player.name}は山札がないためパスしました。`);
    if (checkStall(room)) return null;
    endTurn(room);
    return null;
  }
  if (room.deck.length > 0) return '山札がある間はパスできません。引いてください';
  if (playableCards(room, player).length > 0) return '出せるカードがあります';
  room.passStreak += 1;
  room.reverseStreak = 0;
  log(room, `${player.name}がパスしました。`);
  if (checkStall(room)) return null;
  endTurn(room);
  return null;
}

/* ---------------- CPU代行 ---------------- */
function cpuAct(room) {
  if (room.phase !== 'playing') return;
  const player = room.players[room.turnIndex];
  if (!player || !player.cpu || player.finished) return;
  const playable = playableCards(room, player);
  if (room.pendingDraw > 0) {
    if (playable.length && room.rng() < 0.8) {
      cpuPlay(room, player, playable[0]);
    } else {
      doDraw(room, player);
    }
    return;
  }
  if (!playable.length) {
    if (room.deck.length > 0 && !room.afterDraw) doDraw(room, player);
    else doPass(room, player);
    return;
  }
  if (room.afterDraw && room.deck.length > 0 && room.rng() < 0.15) { doPass(room, player); return; }
  // 強いカードを温存しつつ、特殊カードは適度に使う
  const sorted = [...playable].sort((a, b) => strength(a) - strength(b));
  const card = sorted[Math.floor(room.rng() * Math.min(2, sorted.length))];
  cpuPlay(room, player, card);
}
function cpuPlay(room, player, card) {
  const idx = player.hand.indexOf(card);
  const opts = {};
  if (card.rank === 'Q' && player.hand.length > 1) {
    // 一番弱い不要カードを隠す
    let best = -1, bestStr = Infinity;
    player.hand.forEach((c, i) => { if (i !== idx && strength(c) < bestStr) { bestStr = strength(c); best = i; } });
    if (best >= 0) opts.hiddenIdx = best;
  }
  if (card.rank === '7') {
    const counts = {};
    for (const c of player.hand) counts[c.suit] = (counts[c.suit] || 0) + 1;
    opts.suit = SUITS.reduce((a, s) => ((counts[s] || 0) > (counts[a] || 0) ? s : a), card.suit);
  }
  const remaining = player.hand.length - (opts.hiddenIdx != null ? 2 : 1);
  if (remaining === 1) {
    player.reachDeclared = true;
    emit(room, 'voice', 'リーチ', room.players.indexOf(player));
    log(room, `${player.name}（CPU代行）がリーチ宣言。`);
  }
  playCard(room, player, idx, opts);
}
function maybeCpu(room) {
  clearTimeout(room.cpuTimer);
  if (room.phase !== 'playing') return;
  const player = room.players[room.turnIndex];
  if (player && player.cpu && !player.finished) {
    room.cpuTimer = setTimeout(() => cpuAct(room), CPU_TURN_MS);
  }
}

/* ---------------- 切断検知と復帰 ---------------- */
function refreshPresence(room) {
  const now = Date.now();
  let changed = false;
  for (const p of room.players) {
    if (p.cpuSeat) { p.connected = true; p.cpu = true; continue; }
    const connected = p.conns.size > 0;
    if (connected !== p.connected) { p.connected = connected; changed = true; }
    if (connected) {
      if (p.cpu && !p.cpuManual) { p.cpu = false; log(room, `${p.name}が戻りました。本人の操作に戻ります。`); changed = true; }
      p.disconnectedAt = null;
    } else if (room.phase !== 'lobby') {
      if (!p.disconnectedAt) p.disconnectedAt = now;
      if (!p.cpu && now - p.disconnectedAt >= CPU_GRACE_MS) {
        p.cpu = true;
        log(room, `${p.name}が抜けたため、CPUが代行します。`);
        changed = true;
      }
    }
  }
  if (changed) { broadcast(room); maybeCpu(room); }
}
setInterval(() => {
  for (const [code, room] of rooms) {
    if (Date.now() - room.createdAt > ROOM_TTL_MS && room.players.every((p) => p.conns.size === 0)) {
      rooms.delete(code);
    } else {
      refreshPresence(room);
    }
  }
}, 1000).unref();

/* ---------------- 状態配信（手札は本人だけ） ---------------- */
function viewFor(room, me) {
  return {
    code: room.code,
    phase: room.phase,
    round: room.round,
    dealCount: room.dealCount,
    direction: room.direction,
    turnIndex: room.turnIndex,
    dealerIndex: room.dealerIndex,
    hostId: room.hostId,
    myHiddenCard: room.lastHidden && me && room.players.indexOf(me) === room.lastHidden.seat ? room.lastHidden.card : null,
    spectatorCount: room.spectators.filter((x) => x.conns.size > 0).length,
    usedSpecials: me && me.id === room.hostId ? (room.usedSpecials || []) : null,
    deckCount: room.deck.length,
    discardCount: room.discardCount,
    lastPlaySeat: room.lastPlaySeat,
    lastDrawSeat: room.lastDrawSeat,
    field: room.field,
    effectiveSuit: room.effectiveSuit,
    pendingDraw: room.pendingDraw,
    afterDraw: room.afterDraw,
    drawnCard: room.players[room.turnIndex] === me ? room.drawnCard : null,
    stallOpen: room.stallOpen,
    lastLoserIndex: room.lastLoserIndex,
    roundEndReason: room.roundEndReason,
    lingerMs: LINGER_MS,
    log: room.log.slice(-30),
    events: room.events.slice(-12),
    me: me ? {
      id: me.id,
      seat: room.players.indexOf(me),
      hand: me.hand,
      reachDeclared: me.reachDeclared, spectator: !!me.spectator,
      playable: room.phase === 'playing' && room.players[room.turnIndex] === me
        ? playableCards(room, me).map((c) => me.hand.indexOf(c)) : [],
    } : null,
    players: room.players.map((p, i) => ({
      id: p.id, seat: i, name: p.name,
      handCount: p.hand.length,
      finished: p.finished, stones: p.stones, points: p.points,
      connected: p.connected, cpu: p.cpu, cpuSeat: !!p.cpuSeat, cpuManual: !!p.cpuManual,
      reach: p.hand.length === 1 && !p.finished && room.phase === 'playing',
      openHand: room.stallOpen && !p.finished ? p.hand : null,
    })),
  };
}
function broadcast(room) {
  for (const p of [...room.players, ...room.spectators]) {
    const data = `data: ${JSON.stringify(viewFor(room, p))}\n\n`;
    for (const res of p.conns) { try { res.write(data); } catch (_) { /* 切断済み */ } }
  }
}

/* ---------------- HTTP ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json' };
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 65536) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (_) { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}
function auth(room, token) {
  return room ? room.players.find((p) => p.token === token) || room.spectators.find((p) => p.token === token) || null : null;
}

async function handleAction(room, player, body) {
  const action = body.action;
  if (action === 'reset') {
    room.phase = 'reset';
    broadcast(room);
    rooms.delete(room.code);
    return null;
  }
  if (action === 'toggleCpu') {
    player.cpuManual = !player.cpuManual;
    player.cpu = player.cpuManual;
    log(room, player.cpuManual ? `${player.name}の席をCPUが代行します。` : `${player.name}が操作に戻りました。`);
    broadcast(room); maybeCpu(room);
    return null;
  }
  if (action === 'addCpu' || action === 'removeCpu') {
    if (room.phase !== 'lobby') return '対戦中は変更できません';
    if (player.id !== room.hostId) return 'ホストだけが変更できます';
    if (action === 'addCpu') {
      if (room.players.length >= 5) return '満員です（5人まで）';
      const cpu = addPlayer(room, 'CPU' + (room.players.filter((p) => p.cpuSeat).length + 1));
      cpu.cpuSeat = true; cpu.cpu = true; cpu.connected = true; cpu.token = null;
      log(room, `${cpu.name}を追加しました。`);
    } else {
      const idx = room.players.map((p, i) => (p.cpuSeat ? i : -1)).filter((i) => i >= 0).pop();
      if (idx == null) return 'CPUがいません';
      log(room, `${room.players[idx].name}を外しました。`);
      room.players.splice(idx, 1);
    }
    broadcast(room);
    return null;
  }
  if (action === 'start') {
    if (room.phase !== 'lobby') return 'すでに開始しています';
    if (player.id !== room.hostId) return '開始できるのはホストだけです';
    if (room.players.length < 2) return '2人以上で開始できます';
    room.dealerIndex = room.players.indexOf(player);
    room.phase = 'shuffle'; broadcast(room); maybeCpuDeal(room);
    return null;
  }
  if (action === 'next') {
    if (room.phase !== 'roundEnd' && room.phase !== 'setEnd') return '次の回へ進めません';
    const dealer = room.players[room.dealerIndex];
    if (room.phase === 'setEnd') for (const p of room.players) p.stones = 0; // ポイントは引き継ぐ
    room.phase = 'shuffle'; broadcast(room); maybeCpuDeal(room);
    return null;
  }
  if (action === 'deal') {
    if (room.phase !== 'shuffle') return '配る段階ではありません';
    if (room.players.indexOf(player) !== room.dealerIndex && player.id !== room.hostId) return '親が枚数を決めます';
    startRound(room, body.dealCount);
    return null;
  }
  if (room.phase !== 'playing') return '対戦中ではありません';
  const current = room.players[room.turnIndex];
  if (action === 'reach') {
    if (player !== current) return '自分の番ではありません';
    player.reachDeclared = true;
    emit(room, 'voice', 'リーチ', room.players.indexOf(player));
    log(room, `${player.name}がリーチ宣言。`);
    broadcast(room);
    return null;
  }
  if (player !== current) return '自分の番ではありません';
  if (player.cpu) return 'CPU代行中です';
  if (action === 'play') return playCard(room, player, Number(body.cardIdx), { hiddenIdx: body.hiddenIdx != null ? Number(body.hiddenIdx) : null, suit: body.suit });
  if (action === 'draw') return doDraw(room, player);
  if (action === 'pass') return doPass(room, player);
  return '不明な操作です';
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'POST' && url.pathname === '/api/create') {
      const body = await readBody(req);
      const existing = rooms.get('3267');
      if (existing) {
        const returning = auth(existing, body.token);
        if (returning) return sendJson(res, 200, { code: existing.code, playerId: returning.id, token: returning.token, rejoined: true });
        if (existing.phase === 'lobby' && existing.players.length < 5) {
          const player = addPlayer(existing, body.name);
          log(existing, `${player.name}が参加しました。`); broadcast(existing);
          return sendJson(res, 200, { code: existing.code, playerId: player.id, token: player.token });
        }
        if (!existing.players.some(pl => !pl.cpuSeat && pl.connected)) rooms.delete('3267');
        else return sendJson(res, 409, { error: '使用中のため観戦しますか？', inUse: true });
      }
      const { room, player } = createRoom(body.name, body.seed);
      return sendJson(res, 200, { code: room.code, playerId: player.id, token: player.token });
    }
    if (req.method === 'POST' && url.pathname === '/api/join') {
      const body = await readBody(req);
      const room = rooms.get(String(body.code || '').toUpperCase());
      if (!room) return sendJson(res, 404, { error: '部屋が見つかりません' });
      const returning = auth(room, body.token);
      if (returning) { // 再接続: 同じ席に戻る
        broadcast(room);
        return sendJson(res, 200, { code: room.code, playerId: returning.id, token: returning.token, rejoined: true });
      }
      if (room.phase !== 'lobby') return sendJson(res, 409, { error: '使用中のため観戦しますか？', inUse: true });
      if (room.players.length >= 5) return sendJson(res, 409, { error: '使用中のため観戦しますか？', inUse: true });
      const player = addPlayer(room, body.name);
      log(room, `${player.name}が参加しました。`);
      broadcast(room);
      return sendJson(res, 200, { code: room.code, playerId: player.id, token: player.token });
    }
    if (req.method === 'POST' && url.pathname === '/api/spectate') {
      const body = await readBody(req);
      const room = rooms.get('3267');
      if (!room) return sendJson(res, 404, { error: '部屋が見つかりません' });
      const spec = { id: id(6), token: id(16), name: String(body.name || '観戦者').slice(0, 12), hand: [], finished: true, stones: 0, points: 0, connected: true, cpu: false, reachDeclared: false, conns: new Set(), spectator: true };
      room.spectators.push(spec); broadcast(room);
      return sendJson(res, 200, { code: room.code, playerId: spec.id, token: spec.token, spectator: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/action') {
      const body = await readBody(req);
      const room = rooms.get(String(body.code || '').toUpperCase());
      const player = auth(room, body.token);
      if (!room || !player || player.spectator) return sendJson(res, 404, { error: '部屋またはプレイヤーが見つかりません' });
      const error = await handleAction(room, player, body);
      return sendJson(res, error ? 400 : 200, error ? { error } : { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      const room = rooms.get(String(url.searchParams.get('code') || '').toUpperCase());
      const player = auth(room, url.searchParams.get('token'));
      if (!room || !player) return sendJson(res, 404, { error: '部屋またはプレイヤーが見つかりません' });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache',
        Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
      });
      res.write(`data: ${JSON.stringify(viewFor(room, player))}\n\n`);
      player.conns.add(res);
      refreshPresence(room); broadcast(room);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) { /* noop */ } }, 25000);
      req.on('close', () => {
        clearInterval(ping);
        player.conns.delete(res);
        refreshPresence(room); broadcast(room);
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/healthz') return sendJson(res, 200, { ok: true });
    // 静的ファイル
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.join(__dirname, 'public', path.normalize(file));
    if (!full.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('見つかりません');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    return fs.createReadStream(full).pipe(res);
  } catch (e) {
    return sendJson(res, 500, { error: 'サーバーエラー' });
  }
});
if (require.main === module) {
  server.listen(PORT, () => console.log(`ドボチョン招待対戦版: http://localhost:${PORT}`));
}
module.exports = { server, rooms };
setInterval(() => { for (const room of rooms.values()) if (room.phase === 'playing') maybeCpu(room); }, 4000);
