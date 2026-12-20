// شلم آنلاین — منطق خالص بازی (قانون‌های نادر، 2026-12-20)
// Pure game logic: no I/O. The Durable Object in index.js owns state.

export class GameError extends Error {}

export const SUITS = ["spades", "hearts", "diamonds", "clubs"];
export const RANKS = ["A", "K", "Q", "J", "10", "9", "8", "7", "6", "5", "4", "3", "2"];
export const TARGET = 1165;
export const THOUSAND = 1000;
export const TOTAL_POINTS = 165;

export function cardPoints(card) {
  if (card.rank === "A" || card.rank === "10") return 10;
  if (card.rank === "5") return 5;
  return 0;
}

// Strength of a rank in each mode; higher wins.
// normal: A highest … 2 lowest. nares: 2 highest … A lowest.
// as-nares: A highest, then 2 … K lowest.
export function rankStrength(rank, mode) {
  if (mode === "nares") {
    if (rank === "A") return 0;
    return 15 - Number(rank === "K" ? 13 : rank === "Q" ? 12 : rank === "J" ? 11 : rank);
  }
  if (mode === "as-nares") {
    if (rank === "A") return 14;
    return 15 - Number(rank === "K" ? 13 : rank === "Q" ? 12 : rank === "J" ? 11 : rank);
  }
  return 14 - RANKS.indexOf(rank); // normal: A=14 … 2=2
}

export function buildDeck() {
  const deck = [];
  for (const suit of SUITS)
    for (const rank of RANKS) deck.push({ id: `${suit}-${rank}`, suit, rank });
  return deck;
}

function shuffled(deck, rng = Math.random) {
  const d = [...deck];
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

export function sortHand(hand, mode = "normal") {
  const suitOrder = Object.fromEntries(SUITS.map((s, i) => [s, i]));
  return [...hand].sort(
    (a, b) =>
      suitOrder[a.suit] - suitOrder[b.suit] ||
      rankStrength(b.rank, mode) - rankStrength(a.rank, mode),
  );
}

export function createRoom(code) {
  return {
    code,
    status: "lobby", // lobby | playing | finished
    phase: "lobby", // lobby|bidding|exchange|ground|mode|playing|handEnd|finished
    players: [], // {id,name,seat,connected,left}
    hostId: null,
    chat: [],
    scores: [0, 0],
    history: [], // score rows
    handNumber: 0,
    dealerSeat: null,
    hands: {}, // playerId -> cards (never sent to others)
    ground: [],
    groundCardIds: [], // کارت‌های زمین که وارد دست حاکم شده‌اند (فقط خودش می‌بیند)
    discard: [],
    bidding: null, // {turnSeat,current:{seat,amount,kind}|null,passed:[seats],bids:[...]}
    hakemSeat: null,
    contract: null, // {amount,kind: normal|shalam|sarshalam}
    mode: null, // normal|nares|as-nares
    trump: null,
    leaderSeat: null,
    turnSeat: null,
    trick: [], // [{seat,card}]
    lastTrick: null, // {plays:[{seat,card}],winnerSeat}
    captured: [[], []], // cards won per team (incl. discard at end)
    tricksWon: [0, 0],
    lastResult: null,
    nextHandAt: null,
    notice: null,
    winnerTeam: null,
    lastActivityAt: Date.now(),
  };
}

export function playerById(room, id) {
  return room.players.find((p) => p.id === id) || null;
}
export function playerAtSeat(room, seat) {
  return room.players.find((p) => p.seat === seat && !p.left) || null;
}
export const teamOfSeat = (seat) => seat % 2;
const nextSeat = (seat) => (seat + 1) % 4;

export const BOT_NAMES = ["بات کریم 🤖", "بات جعفر 🤖", "بات اصغر 🤖", "بات ممد 🤖"];

export function addOrReconnectPlayer(room, { id, name }) {
  let player = playerById(room, id);
  if (player && !player.isBot) {
    player.name = name || player.name;
    player.connected = true;
    player.left = false;
    if (!room.hostId) room.hostId = id;
    return player;
  }
  const taken = new Set(room.players.filter((p) => !p.left).map((p) => p.seat));
  let seat = [0, 1, 2, 3].find((s) => !taken.has(s));
  if (seat === undefined && room.phase === "lobby") {
    // اتاق با بات پر شده ولی بازیکن واقعی اومده: جاش رو به بازیکن می‌ده.
    const bot = room.players.find((p) => p.isBot && !p.left);
    if (bot) {
      seat = bot.seat;
      room.players = room.players.filter((p) => p !== bot);
    }
  }
  if (seat === undefined) throw new GameError("اتاق پر است؛ شلم چهارنفره است.");
  player = { id, name, seat, connected: true, left: false, isBot: false };
  room.players.push(player);
  if (!room.hostId || playerById(room, room.hostId)?.isBot) room.hostId = id;
  return player;
}

function requireHostLobby(room, player) {
  if (player.id !== room.hostId)
    throw new GameError("فقط سازنده‌ی اتاق می‌تواند بات بیاورد یا حذف کند.");
  if (room.phase !== "lobby")
    throw new GameError("بات فقط قبل از شروع بازی اضافه یا حذف می‌شود.");
}

export function addBot(room, host, seatWanted = null) {
  requireHostLobby(room, host);
  const taken = new Set(room.players.filter((p) => !p.left).map((p) => p.seat));
  let seat = seatWanted;
  if (seat === null || seat === undefined) seat = [0, 1, 2, 3].find((s) => !taken.has(s));
  if (![0, 1, 2, 3].includes(seat) || taken.has(seat))
    throw new GameError("این صندلی خالی نیست.");
  const usedNames = new Set(room.players.map((p) => p.name));
  const name = BOT_NAMES.find((n) => !usedNames.has(n)) || `بات ${seat + 1} 🤖`;
  room.botCounter = (room.botCounter || 0) + 1;
  const bot = {
    id: `bot-${room.botCounter}-${seat}`,
    name, seat, connected: true, left: false, isBot: true,
  };
  room.players.push(bot);
  return bot;
}

export function removeBot(room, host, seat) {
  requireHostLobby(room, host);
  const bot = playerAtSeat(room, seat);
  if (!bot?.isBot) throw new GameError("روی این صندلی بات نیست.");
  room.players = room.players.filter((p) => p !== bot);
}

export function fillBots(room, host) {
  requireHostLobby(room, host);
  while (room.players.filter((p) => !p.left).length < 4) addBot(room, host);
}

export function startGame(room, rng = Math.random) {
  const active = room.players.filter((p) => !p.left);
  if (active.length !== 4)
    throw new GameError("بازی وقتی شروع می‌شود که هر ۴ صندلی پر باشد؛ بازیکن یا بات.");
  room.scores = [0, 0];
  room.history = [];
  room.handNumber = 0;
  room.winnerTeam = null;
  room.lastResult = null;
  room.status = "playing";
  room.dealerSeat = Math.floor(rng() * 4); // دیلر دست اول شانسی
  dealHand(room, rng);
}

export function backToLobby(room) {
  room.status = "lobby";
  room.phase = "lobby";
  room.hands = {};
  room.ground = [];
  room.groundCardIds = [];
  room.discard = [];
  room.bidding = null;
  room.trick = [];
  room.lastTrick = null;
  room.nextHandAt = null;
  room.winnerTeam = null;
}

function dealHand(room, rng = Math.random) {
  room.handNumber += 1;
  const deck = shuffled(buildDeck(), rng);
  room.hands = {};
  for (let seat = 0; seat < 4; seat++) {
    const p = playerAtSeat(room, seat);
    room.hands[p.id] = sortHand(deck.slice(seat * 12, seat * 12 + 12));
  }
  room.ground = deck.slice(48, 52);
  room.groundCardIds = [];
  room.discard = [];
  room.hakemSeat = null;
  room.contract = null;
  room.mode = null;
  room.trump = null;
  room.trick = [];
  room.lastTrick = null;
  room.captured = [[], []];
  room.tricksWon = [0, 0];
  room.leaderSeat = null;
  room.turnSeat = null;
  room.nextHandAt = null;
  room.phase = "bidding";
  room.bidding = {
    turnSeat: nextSeat(room.dealerSeat),
    current: null,
    passed: [],
    bids: [],
  };
}

function requireTurn(room, player) {
  if (room.bidding.turnSeat !== player.seat) throw new GameError("الان نوبت خواندن تو نیست.");
}

function finishBidding(room) {
  const { seat, amount, kind } = room.bidding.current;
  room.hakemSeat = seat;
  room.contract = { amount, kind };
  const hakem = playerAtSeat(room, seat);
  if (kind === "sarshalam") {
    // سرشلم: زمین را می‌بیند ولی عوض نمی‌کند.
    room.phase = "ground";
  } else {
    // کارت‌های زمین اول وسط میز به حاکم نشان داده می‌شوند و بعد از قاطی‌شدن
    // با دستش هم با نشان طلایی معلوم‌اند؛ فقط خود حاکم این شناسه‌ها را می‌بیند.
    room.groundCardIds = room.ground.map((c) => c.id);
    room.hands[hakem.id] = sortHand([...room.hands[hakem.id], ...room.ground]);
    room.ground = [];
    room.phase = "exchange";
  }
  room.bidding = null;
}

function doBid(room, player, action, rng) {
  if (room.phase !== "bidding") throw new GameError("الان وقت خواندن نیست.");
  requireTurn(room, player);
  const b = room.bidding;

  if (action.kind === "pass") {
    b.passed.push(player.seat);
    b.bids.push({ seat: player.seat, kind: "pass" });
    // سه نفر اول پاس بدهند (بدون هیچ خواندنی) => پخش دوباره با همان دیلر
    if (!b.current && b.passed.length === 3) {
      room.notice = "سه نفر اول پاس دادند؛ دست با همان دیلر دوباره پخش شد.";
      room.handNumber -= 1; // dealHand دوباره اضافه می‌کند
      dealHand(room, rng);
      return;
    }
    if (b.current && b.passed.length === 3) return finishBidding(room);
  } else {
    let amount, kind;
    if (action.kind === "sarshalam") {
      amount = 170; kind = "sarshalam";
    } else if (action.kind === "shalam") {
      amount = 165; kind = "shalam";
    } else {
      amount = Number(action.amount);
      kind = "normal";
      if (!Number.isInteger(amount) || amount % 5 !== 0 || amount < 100 || amount > 160)
        throw new GameError("عدد باید مضرب ۵ و بین پایه (۱۰۰) تا ۱۶۰ باشد.");
    }
    if (b.current && amount <= b.current.amount)
      throw new GameError("فقط عدد بالاتر از خوانده‌ی قبلی می‌شود خواند.");
    b.current = { seat: player.seat, amount, kind };
    b.bids.push({ seat: player.seat, kind, amount });
    if (kind === "sarshalam") return finishBidding(room); // آخرین خواندن
  }

  // نوبت نفر بعدی که پاس نداده
  let s = nextSeat(player.seat);
  while (b.passed.includes(s)) s = nextSeat(s);
  b.turnSeat = s;
}

function doDiscard(room, player, action) {
  if (room.phase !== "exchange") throw new GameError("الان وقت زمین گذاشتن نیست.");
  if (player.seat !== room.hakemSeat) throw new GameError("فقط حاکم زمین می‌گذارد.");
  const ids = action.cards || [];
  if (ids.length !== 4 || new Set(ids).size !== 4)
    throw new GameError("دقیقاً ۴ کارت برای زمین انتخاب کن.");
  const hand = room.hands[player.id];
  const chosen = ids.map((id) => hand.find((c) => c.id === id));
  if (chosen.some((c) => !c)) throw new GameError("این کارت‌ها در دستت نیست.");
  room.discard = chosen;
  room.hands[player.id] = sortHand(hand.filter((c) => !ids.includes(c.id)));
  room.phase = "mode";
}

function doChooseMode(room, player, action) {
  if (room.phase !== "mode") throw new GameError("الان وقت انتخاب مدل نیست.");
  if (player.seat !== room.hakemSeat) throw new GameError("فقط حاکم مدل را انتخاب می‌کند.");
  const { mode, suit } = action;
  if (!["normal", "nares", "as-nares"].includes(mode))
    throw new GameError("مدل نامعتبر است.");
  if (mode === "normal") {
    if (!SUITS.includes(suit)) throw new GameError("خال حکم را انتخاب کن.");
    if (!room.hands[player.id].some((c) => c.suit === suit))
      throw new GameError("از خال حکم باید در دستت داشته باشی؛ برگ اولت باید حکم باشد.");
    room.trump = suit;
  } else {
    room.trump = null; // در نرس و آس‌نرس حکم نداریم
  }
  room.mode = mode;
  room.phase = "playing";
  room.leaderSeat = room.hakemSeat;
  room.turnSeat = room.hakemSeat;
  for (const p of room.players)
    if (room.hands[p.id]) room.hands[p.id] = sortHand(room.hands[p.id], mode);
}

export function trickWinnerSeat(trick, mode, trump) {
  const ledSuit = trick[0].card.suit;
  let best = trick[0];
  for (const play of trick.slice(1)) {
    const c = play.card, b = best.card;
    const cTrump = mode === "normal" && c.suit === trump;
    const bTrump = mode === "normal" && b.suit === trump;
    if (cTrump && !bTrump) best = play;
    else if (cTrump === bTrump && (cTrump || c.suit === ledSuit)) {
      if (rankStrength(c.rank, mode) > rankStrength(b.rank, mode)) best = play;
    }
  }
  return best.seat;
}

function doPlay(room, player, action, rng) {
  if (room.phase !== "playing") throw new GameError("الان وقت بازی کردن نیست.");
  if (room.turnSeat !== player.seat) throw new GameError("الان نوبت تو نیست.");
  const hand = room.hands[player.id];
  const card = hand.find((c) => c.id === action.card);
  if (!card) throw new GameError("این کارت در دستت نیست.");

  const isFirstCard =
    room.tricksWon[0] + room.tricksWon[1] === 0 && room.trick.length === 0;
  if (isFirstCard && room.mode === "normal" && card.suit !== room.trump)
    throw new GameError("برگ اول حاکم باید حکم باشد.");
  if (room.trick.length > 0) {
    const ledSuit = room.trick[0].card.suit;
    if (card.suit !== ledSuit && hand.some((c) => c.suit === ledSuit))
      throw new GameError("خال زمینه اجباری است؛ از همان خال بیا.");
  }

  room.hands[player.id] = hand.filter((c) => c.id !== card.id);
  room.trick.push({ seat: player.seat, card });
  room.notice = null;

  if (room.trick.length < 4) {
    room.turnSeat = nextSeat(player.seat);
    return;
  }
  const winnerSeat = trickWinnerSeat(room.trick, room.mode, room.trump);
  const team = teamOfSeat(winnerSeat);
  room.tricksWon[team] += 1;
  room.captured[team].push(...room.trick.map((t) => t.card));
  room.lastTrick = { plays: room.trick, winnerSeat };
  room.trick = [];

  if (room.tricksWon[0] + room.tricksWon[1] === 12) return finishHand(room);
  room.leaderSeat = winnerSeat; // برنده‌ی دور قبلی دور بعد را شروع می‌کند (الف)
  room.turnSeat = winnerSeat;
}

// امتیاز خام هر تیم در یک دست: کارت‌ها + ۵ برای هر دست + دست سیزدهم حاکم
export function rawHandPoints(room) {
  const hakemTeam = teamOfSeat(room.hakemSeat);
  const pts = [0, 1].map(
    (t) =>
      room.captured[t].reduce((sum, c) => sum + cardPoints(c), 0) +
      room.tricksWon[t] * 5,
  );
  const buried = room.contract.kind === "sarshalam" ? room.ground : room.discard;
  pts[hakemTeam] += 5 + buried.reduce((sum, c) => sum + cardPoints(c), 0);
  return pts;
}

// محاسبه‌ی امتیاز دست طبق قانون‌های نادر (بدون قانون ۱۰۰۰)
export function scoreHand(contract, hakemPoints, oppPoints) {
  const { amount, kind } = contract;
  if (kind === "sarshalam") {
    return oppPoints === 0
      ? { hakem: 660, opp: 0, label: "سرشلم موفق" }
      : { hakem: -660, opp: oppPoints, label: "سرشلم ناموفق" };
  }
  if (kind === "shalam") {
    if (oppPoints === 0) return { hakem: 330, opp: 0, label: "شلم موفق" };
    return oppPoints >= 85
      ? { hakem: -330, opp: oppPoints, label: "شلم ناموفق (حریف ۸۵ به بالا)" }
      : { hakem: -165, opp: oppPoints, label: "شلم ناموفق" };
  }
  if (hakemPoints >= amount) {
    // همه‌ی امتیازها را بگیرد => خوانده دو برابر
    return oppPoints === 0
      ? { hakem: amount * 2, opp: 0, label: "شلم (دو برابر خوانده)" }
      : { hakem: amount, opp: oppPoints, label: "موفق" };
  }
  return oppPoints >= 85
    ? { hakem: -2 * amount, opp: oppPoints, label: "شکست (حریف ۸۵ به بالا، منفی دو برابر)" }
    : { hakem: -amount, opp: oppPoints, label: "شکست" };
}

// قانون ۱۰۰۰ به بالا: فقط وقتی خودش حاکم است امتیاز می‌گیرد.
export function applyThousandRule(scoresBefore, hakemTeam, delta) {
  const out = [...delta];
  for (const t of [0, 1]) {
    if (scoresBefore[t] >= THOUSAND && t !== hakemTeam) out[t] = 0;
  }
  return out;
}

export function checkGameEnd(scores) {
  const [a, b] = scores;
  if (a >= TARGET || a - b >= TARGET) return 0;
  if (b >= TARGET || b - a >= TARGET) return 1;
  return null;
}

function finishHand(room) {
  const hakemTeam = teamOfSeat(room.hakemSeat);
  const raw = rawHandPoints(room);
  const scored = scoreHand(room.contract, raw[hakemTeam], raw[1 - hakemTeam]);
  const deltaByTeam = [0, 0];
  deltaByTeam[hakemTeam] = scored.hakem;
  deltaByTeam[1 - hakemTeam] = scored.opp;
  const delta = applyThousandRule(room.scores, hakemTeam, deltaByTeam);
  room.scores = [room.scores[0] + delta[0], room.scores[1] + delta[1]];

  const buried = room.contract.kind === "sarshalam" ? room.ground : room.discard;
  room.lastResult = {
    handNumber: room.handNumber,
    hakemSeat: room.hakemSeat,
    contract: room.contract,
    mode: room.mode,
    trump: room.trump,
    raw,
    delta,
    label: scored.label,
    buried,
    scores: [...room.scores],
  };
  room.history.push({
    handNumber: room.handNumber,
    label: scored.label,
    contract: room.contract,
    hakemSeat: room.hakemSeat,
    delta,
    scores: [...room.scores],
  });

  const winner = checkGameEnd(room.scores);
  if (winner !== null) {
    room.winnerTeam = winner;
    room.status = "finished";
    room.phase = "finished";
    room.nextHandAt = null;
  } else {
    room.phase = "handEnd";
    // جدول امتیاز بعد هر دست نشان داده می‌شود؛ ۱۲ ثانیه برای دیدنش.
    room.nextHandAt = Date.now() + 12000; // دست بعدی خودکار شروع می‌شود
  }
}

export function startNextHand(room, rng = Math.random) {
  if (room.phase !== "handEnd") return false;
  room.dealerSeat = nextSeat(room.dealerSeat);
  room.notice = null;
  dealHand(room, rng);
  return true;
}

export function applyAction(room, playerId, action, rng = Math.random) {
  const player = playerById(room, playerId);
  if (!player || player.left) throw new GameError("اول وارد اتاق شو.");
  switch (action.type) {
    case "bid":
      return doBid(room, player, action, rng);
    case "discard":
      return doDiscard(room, player, action);
    case "ackGround": // سرشلم زمین را دید
      if (room.phase !== "ground" || player.seat !== room.hakemSeat)
        throw new GameError("الان وقت دیدن زمین نیست.");
      room.phase = "mode";
      return;
    case "chooseMode":
      return doChooseMode(room, player, action);
    case "play":
      return doPlay(room, player, action, rng);
    case "swapSeats": {
      if (player.id !== room.hostId) throw new GameError("فقط سازنده‌ی اتاق جای بازیکن‌ها را عوض می‌کند.");
      if (room.phase !== "lobby") throw new GameError("جابه‌جایی فقط قبل از شروع بازی است.");
      const a = playerAtSeat(room, action.seatA);
      const b = playerAtSeat(room, action.seatB);
      if (!a || !b || a === b) throw new GameError("دو صندلی معتبر انتخاب کن.");
      [a.seat, b.seat] = [b.seat, a.seat];
      return;
    }
    case "addBot":
      addBot(room, player, action.seat ?? null);
      return;
    case "removeBot":
      removeBot(room, player, Number(action.seat));
      return;
    case "fillBots":
      fillBots(room, player);
      return;
    case "editScore": {
      if (player.id !== room.hostId) throw new GameError("فقط سازنده‌ی اتاق جدول امتیاز را ویرایش می‌کند.");
      if (["playing", "exchange", "ground", "mode"].includes(room.phase))
        throw new GameError("وسط دست نمی‌شود امتیاز را ویرایش کرد.");
      const team = Number(action.team);
      const delta = Number(action.delta);
      if (![0, 1].includes(team) || !Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 2000)
        throw new GameError("عدد اصلاحی نامعتبر است.");
      room.scores[team] += delta;
      room.history.push({
        handNumber: null,
        label: "اصلاح دستی سازنده‌ی اتاق",
        delta: team === 0 ? [delta, 0] : [0, delta],
        scores: [...room.scores],
      });
      const winner = checkGameEnd(room.scores);
      if (winner !== null) {
        room.winnerTeam = winner;
        room.status = "finished";
        room.phase = "finished";
        room.nextHandAt = null;
      } else if (room.status === "finished") {
        room.winnerTeam = null;
        room.status = "lobby";
        room.phase = "lobby";
      }
      return;
    }
    default:
      throw new GameError("حرکت نامعتبر است.");
  }
}

// ---------- بات‌ها ----------
// بات فقط دست خودش و ورق‌های وسط را می‌بیند؛ دست بقیه را نمی‌خواند.

function suitCounts(hand) {
  const counts = Object.fromEntries(SUITS.map((s) => [s, 0]));
  for (const c of hand) counts[c.suit] += 1;
  return counts;
}

function modeScore(hand, mode, trump = null) {
  let score = 0;
  for (const c of hand) {
    score += Math.max(0, rankStrength(c.rank, mode) - 8) * 1.6;
    score += cardPoints(c) * 0.25;
    if (mode === "normal" && c.suit === trump) score += 4;
  }
  if (mode === "normal") score += (suitCounts(hand)[trump] || 0) * 3;
  return score;
}

function bestMode(hand) {
  let best = { mode: "nares", suit: null, score: modeScore(hand, "nares") };
  const asNares = modeScore(hand, "as-nares");
  if (asNares > best.score) best = { mode: "as-nares", suit: null, score: asNares };
  for (const suit of SUITS) {
    if (!hand.some((c) => c.suit === suit)) continue;
    const score = modeScore(hand, "normal", suit);
    if (score > best.score) best = { mode: "normal", suit, score };
  }
  return best;
}

// تخمین امتیازی که تیم بات با این دست می‌تواند بگیرد.
function estimateHand(hand) {
  const pts = hand.reduce((s, c) => s + cardPoints(c), 0);
  const aces = hand.filter((c) => c.rank === "A").length;
  const counts = suitCounts(hand);
  const longest = Math.max(...Object.values(counts));
  const voids = Object.values(counts).filter((n) => n === 0).length;
  return 34 + pts * 1.25 + aces * 6 + (longest - 3) * 7 + voids * 5;
}

function botBid(room, bot) {
  const hand = room.hands[bot.id] || [];
  const est = estimateHand(hand);
  const cur = room.bidding.current;
  const pass = { type: "bid", kind: "pass" };
  // روی خواندن یار خودش بالا نمی‌رود.
  if (cur && teamOfSeat(cur.seat) === teamOfSeat(bot.seat)) return pass;
  // نفر سوم است و دو نفر اول پاس داده‌اند: با دست متوسط هم پایه می‌خواند
  // تا دست الکی دوباره پخش نشود.
  const rescue = !cur && room.bidding.passed.length === 2;
  if (est < (rescue ? 88 : 98)) return pass;
  if (est >= 168 && (!cur || cur.amount >= 150))
    return { type: "bid", kind: "shalam" };
  const target = Math.min(160, Math.floor((est + 2) / 5) * 5);
  if (!cur) {
    const amount = Math.max(100, Math.min(target, 135));
    return { type: "bid", kind: "normal", amount };
  }
  if (est <= cur.amount + 2 || target <= cur.amount) return pass;
  return {
    type: "bid", kind: "normal",
    amount: Math.min(target, cur.amount + 10),
  };
}

function botDiscard(room, bot) {
  const hand = room.hands[bot.id];
  const { mode, suit: trump } = bestMode(hand);
  const counts = suitCounts(hand);
  const keepValue = (c) => {
    let v = rankStrength(c.rank, mode) * 1.3 + cardPoints(c) * 0.7 + counts[c.suit] * 2.2;
    if (mode === "normal" && c.suit === trump) v += 9;
    // خالی کردن یک خال کوتاه برای بریدن بعدی خوب است.
    else if (counts[c.suit] <= 2) v -= (3 - counts[c.suit]) * 6;
    return v;
  };
  const cards = [...hand].sort((a, b) => keepValue(a) - keepValue(b))
    .slice(0, 4).map((c) => c.id);
  return { type: "discard", cards };
}

function legalCards(room, bot) {
  const hand = room.hands[bot.id] || [];
  const firstCard = room.tricksWon[0] + room.tricksWon[1] === 0 && room.trick.length === 0;
  if (firstCard && room.mode === "normal")
    return hand.filter((c) => c.suit === room.trump);
  if (room.trick.length > 0) {
    const led = room.trick[0].card.suit;
    const follow = hand.filter((c) => c.suit === led);
    if (follow.length) return follow;
  }
  return hand;
}

function botPlay(room, bot) {
  const legal = legalCards(room, bot);
  const mode = room.mode, trump = room.trump;
  const isTrump = (c) => mode === "normal" && c.suit === trump;
  const keep = (c) =>
    rankStrength(c.rank, mode) + cardPoints(c) * 1.4 + (isTrump(c) ? 6 : 0);
  const cheapest = (cards) => [...cards].sort((a, b) => keep(a) - keep(b))[0];
  const hand = room.hands[bot.id];
  const counts = suitCounts(hand);

  if (room.trick.length === 0) {
    // شروع دور: برگ قوی از خال بلند؛ حکم را الکی خرج نمی‌کند مگر حاکم باشد.
    const leadScore = (c) =>
      rankStrength(c.rank, mode) * 1.5 + counts[c.suit] * 1.5 +
      cardPoints(c) * 0.3 - (isTrump(c) && bot.seat !== room.hakemSeat ? 7 : 0);
    const card = [...legal].sort((a, b) => leadScore(b) - leadScore(a))[0];
    return { type: "play", card: card.id };
  }

  const winnerSeat = trickWinnerSeat(room.trick, mode, trump);
  const partnerWinning = teamOfSeat(winnerSeat) === teamOfSeat(bot.seat);
  const trickPoints = 5 + room.trick.reduce((s, t) => s + cardPoints(t.card), 0);
  const isLast = room.trick.length === 3;

  if (partnerWinning) {
    if (isLast) {
      // دور مال تیم ماست: امتیازدارترین برگ کم‌ارزش را می‌اندازد.
      const card = [...legal].sort(
        (a, b) => cardPoints(b) - cardPoints(a) || keep(a) - keep(b))[0];
      return { type: "play", card: card.id };
    }
    return { type: "play", card: cheapest(legal).id };
  }

  const winners = legal.filter((c) =>
    trickWinnerSeat([...room.trick, { seat: bot.seat, card: c }], mode, trump) === bot.seat);
  if (winners.length) {
    const card = cheapest(winners);
    const cheapEnough = keep(card) <= 12;
    if (cheapEnough || trickPoints >= 15 || isLast)
      return { type: "play", card: card.id };
  }
  // نمی‌برد یا نمی‌ارزد: کم‌ارزش‌ترین برگ، ترجیحاً بدون امتیاز.
  const noPoints = legal.filter((c) => cardPoints(c) === 0);
  return { type: "play", card: cheapest(noPoints.length ? noPoints : legal).id };
}

// اگر الان نوبت یک بات است، حرکتش را برمی‌گرداند؛ وگرنه null.
export function botAction(room) {
  let seat = null;
  if (room.phase === "bidding") seat = room.bidding?.turnSeat;
  else if (["exchange", "ground", "mode"].includes(room.phase)) seat = room.hakemSeat;
  else if (room.phase === "playing") seat = room.turnSeat;
  if (seat === null || seat === undefined) return null;
  const bot = playerAtSeat(room, seat);
  if (!bot?.isBot) return null;
  let action;
  if (room.phase === "bidding") action = botBid(room, bot);
  else if (room.phase === "exchange") action = botDiscard(room, bot);
  else if (room.phase === "ground") action = { type: "ackGround" };
  else if (room.phase === "mode") {
    const { mode, suit } = bestMode(room.hands[bot.id] || []);
    action = { type: "chooseMode", mode, suit: suit || undefined };
  } else action = botPlay(room, bot);
  return { playerId: bot.id, action };
}

function capturedPointsSoFar(room) {
  return [0, 1].map(
    (t) =>
      room.captured[t].reduce((sum, c) => sum + cardPoints(c), 0) +
      room.tricksWon[t] * 5,
  );
}

export function publicState(room, viewerId) {
  const viewer = playerById(room, viewerId);
  const isHakem = viewer && viewer.seat === room.hakemSeat;
  return {
    code: room.code,
    status: room.status,
    phase: room.phase,
    hostId: room.hostId,
    you: viewer
      ? { id: viewer.id, seat: viewer.seat, team: teamOfSeat(viewer.seat) }
      : null,
    players: room.players
      .filter((p) => !p.left)
      .map((p) => ({
        id: p.id,
        name: p.name,
        seat: p.seat,
        team: teamOfSeat(p.seat),
        connected: p.connected,
        isBot: !!p.isBot,
        isHost: p.id === room.hostId,
        cardCount: room.hands[p.id]?.length ?? 0,
      }))
      .sort((a, b) => a.seat - b.seat),
    hand: viewer ? room.hands[viewer.id] || [] : [],
    // زمین فقط برای حاکم سرشلم دیده می‌شود
    ground: isHakem && room.phase === "ground" ? room.ground : null,
    groundCardIds: isHakem ? room.groundCardIds || [] : [],
    scores: room.scores,
    history: room.history,
    handNumber: room.handNumber,
    dealerSeat: room.dealerSeat,
    bidding: room.bidding,
    hakemSeat: room.hakemSeat,
    contract: room.contract,
    mode: room.mode,
    trump: room.trump,
    leaderSeat: room.leaderSeat,
    turnSeat: room.phase === "bidding" ? room.bidding?.turnSeat : room.turnSeat,
    trick: room.trick,
    lastTrick: room.lastTrick,
    tricksWon: room.tricksWon,
    capturedPoints: capturedPointsSoFar(room),
    lastResult: room.lastResult,
    nextHandAt: room.nextHandAt,
    notice: room.notice,
    winnerTeam: room.winnerTeam,
    chat: room.chat.slice(-50),
  };
}
