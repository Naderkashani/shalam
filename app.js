// شلم آنلاین — کلاینت موبایل
const $ = (id) => document.getElementById(id);
const SUIT = { spades: "♠", hearts: "♥", diamonds: "♦", clubs: "♣" };
const SUIT_FA = { spades: "پیک ♠", hearts: "دل ♥", diamonds: "خشت ♦", clubs: "خاج ♣" };
const MODE_FA = { normal: "عادی", nares: "نرس", "as-nares": "آس‌نرس" };
const fa = (n) => Number(n).toLocaleString("fa-IR");

let playerId = localStorage.getItem("shalam-player-id");
if (!playerId) {
  playerId = crypto.randomUUID().replaceAll("-", "").slice(0, 24);
  localStorage.setItem("shalam-player-id", playerId);
}
$("nameInput").value = localStorage.getItem("shalam-name") || "";

let ws = null;
let roomCode = null;
let state = null;
let selected = new Set(); // کارت‌های انتخاب‌شده برای زمین
let swapSel = null; // صندلی انتخاب‌شده برای جابه‌جایی
let unread = 0;
let reconnectTimer = null;
let countdownTimer = null;
let lastAutoScoreKey = null; // جدول بعد هر دست فقط یک بار خودکار باز شود
let scoresAutoOpened = false;
let suppressClickUntil = 0; // بعد از درگ، کلیکِ اضافه ورق را بازی نکند
let lastShuffleKey = null; // انیمیشن بر زدن برای هر دست یک بار
let lastGroundKey = null; // نمایش ۴ کارت زمین برای هر دست یک بار
let shuffleTimer = null;
let groundTimer = null;
let lastCardSoundAt = 0;

/* ================= صدا (ساخته‌شده با WebAudio، بدون فایل) ================= */
let audioCtx = null;
let soundOn = localStorage.getItem("shalam-sound") !== "0";
function updateSoundBtn() { $("soundBtn").textContent = soundOn ? "🔊" : "🔇"; }
function ensureAudio() {
  if (!soundOn) return null;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  } catch { return null; }
}
window.addEventListener("pointerdown", ensureAudio);
$("soundBtn").onclick = () => {
  soundOn = !soundOn;
  localStorage.setItem("shalam-sound", soundOn ? "1" : "0");
  updateSoundBtn();
  if (soundOn) { ensureAudio(); playCardSound(true); }
};
updateSoundBtn();

function noiseBurst(at, dur, freq, gainVal, pan = 0) {
  const ctx = audioCtx;
  const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource(); src.buffer = buffer;
  const filter = ctx.createBiquadFilter(); filter.type = "bandpass";
  filter.frequency.value = freq; filter.Q.value = 0.8;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(gainVal, at);
  gain.gain.exponentialRampToValueAtTime(0.001, at + dur);
  let out = gain;
  if (ctx.createStereoPanner) {
    const panner = ctx.createStereoPanner(); panner.pan.value = pan;
    gain.connect(panner); out = panner;
  }
  src.connect(filter); filter.connect(gain); out.connect(ctx.destination);
  src.start(at);
}
function playShuffleSound() {
  if (!ensureAudio()) return;
  const t = audioCtx.currentTime + 0.02;
  // صدای ریفل: ضربه‌های ریز یکی‌درمیان چپ و راست
  for (let i = 0; i < 16; i++)
    noiseBurst(t + i * 0.055, 0.045, 2600 + Math.random() * 1800, 0.16, i % 2 ? 0.55 : -0.55);
  // پخش کارت‌ها به چهار طرف
  for (let i = 0; i < 8; i++)
    noiseBurst(t + 0.95 + i * 0.09, 0.07, 1800 + Math.random() * 900, 0.2, (i % 4 - 1.5) / 2);
}
function playCardSound(force = false) {
  const now = Date.now();
  if (!force && now - lastCardSoundAt < 350) return;
  lastCardSoundAt = now;
  if (!ensureAudio()) return;
  const t = audioCtx.currentTime + 0.01;
  noiseBurst(t, 0.09, 3200, 0.32, 0); // تقه‌ی انداختن ورق
  noiseBurst(t + 0.035, 0.12, 900, 0.18, 0); // صدای خوابیدن روی میز
}
function playSelectSound() {
  if (!ensureAudio()) return;
  noiseBurst(audioCtx.currentTime + 0.01, 0.05, 2400, 0.12, 0);
}

/* ================= اتصال ================= */
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  setTimeout(() => t.classList.add("hidden"), 3500);
}

function bidLabel(contract) {
  if (!contract) return "";
  if (contract.kind === "sarshalam") return "سرشلم";
  if (contract.kind === "shalam") return "شلم";
  return contract.amount === 100 ? "پایه" : fa(contract.amount);
}

async function createRoom() {
  const name = $("nameInput").value.trim();
  if (!name) return ($("homeError").textContent = "اول اسمت رو بنویس.");
  localStorage.setItem("shalam-name", name);
  const res = await fetch("/api/rooms", { method: "POST" });
  const data = await res.json();
  if (!res.ok) return ($("homeError").textContent = data.error || "نشد؛ دوباره تلاش کن.");
  enterRoom(data.code);
}

function joinRoom() {
  const name = $("nameInput").value.trim();
  const code = $("codeInput").value.trim().toUpperCase();
  if (!name) return ($("homeError").textContent = "اول اسمت رو بنویس.");
  if (!code) return ($("homeError").textContent = "کد اتاق رو بنویس.");
  localStorage.setItem("shalam-name", name);
  enterRoom(code);
}

function enterRoom(code) {
  roomCode = code;
  localStorage.setItem("shalam-room", code);
  history.replaceState(null, "", `?room=${code}`);
  $("home").classList.add("hidden");
  $("room").classList.remove("hidden");
  connect();
}

function connect() {
  clearTimeout(reconnectTimer);
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/api/rooms/${roomCode}/ws`);
  ws.onopen = () =>
    send({ type: "join", playerId, name: localStorage.getItem("shalam-name") || "بازیکن" });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "state") {
      const prev = state;
      state = msg.state;
      render(prev);
    } else if (msg.type === "chat") {
      if (msg.message.playerId !== playerId) {
        const pop = $("chatPopup");
        pop.innerHTML = `<b>${escapeHtml(msg.message.name)}:</b> ${escapeHtml(msg.message.text)}`;
        pop.classList.remove("hidden");
        clearTimeout(pop._t);
        pop._t = setTimeout(() => pop.classList.add("hidden"), 4500);
        if ($("chatPanel").classList.contains("hidden")) {
          unread += 1;
          updateBadge();
        }
      }
    } else if (msg.type === "error") {
      toast(msg.message);
    }
  };
  ws.onclose = () => {
    if (roomCode) reconnectTimer = setTimeout(connect, 1500);
  };
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}
const act = (action) => send({ type: "action", action });

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ================= کارت و صندلی ================= */
function cardHtml(card, cls = "", style = "") {
  const red = card.suit === "hearts" || card.suit === "diamonds";
  const suit = SUIT[card.suit];
  const corner = `<span class="r">${card.rank}</span><span class="s">${suit}</span>`;
  const face = ["J", "Q", "K"].includes(card.rank);
  const pip = face
    ? `<span class="pip face">${card.rank}<small>${suit}</small></span>`
    : `<span class="pip">${suit}</span>`;
  const mark = cls.includes("groundCard") ? `<span class="groundMark">★</span>` : "";
  return `<div class="card ${red ? "red" : ""} ${cls}" data-card="${card.id}" ${style ? `style="${style}"` : ""}>
    <span class="corner tl">${corner}</span>${pip}<span class="corner br">${corner}</span>${mark}</div>`;
}

function playerAt(seat) {
  return state.players.find((p) => p.seat === seat);
}

function avatarHtml(p) {
  const inner = p.isBot ? "🤖" : escapeHtml([...p.name.trim()][0] || "؟");
  return `<span class="avatar av${p.seat}">${inner}</span>`;
}

function isTurnSeat(seat) {
  if (["bidding", "playing"].includes(state.phase)) return state.turnSeat === seat;
  if (["exchange", "ground", "mode"].includes(state.phase)) return state.hakemSeat === seat;
  return false;
}

function seatHtml(seat) {
  const p = playerAt(seat);
  if (!p) return `<span class="who" style="opacity:.5"><span class="name">خالی</span></span>`;
  const tags = [];
  if (state.dealerSeat === seat && state.phase !== "lobby") tags.push(`<span class="tag">دیلر</span>`);
  if (state.hakemSeat === seat && state.contract)
    tags.push(`<span class="tag gold">حاکم ${bidLabel(state.contract)}</span>`);
  if (state.bidding) {
    const last = [...state.bidding.bids].reverse().find((b) => b.seat === seat);
    if (last?.kind === "pass") tags.push(`<span class="tag pass">پاس</span>`);
    else if (last) tags.push(`<span class="tag gold">${bidLabel(last)}</span>`);
  }
  if (!p.connected) tags.push(`<span class="tag pass">قطع</span>`);
  const backs = p.id !== playerId && p.cardCount
    ? `<div class="backs">${`<span class="miniBack"></span>`.repeat(Math.min(p.cardCount, 12))}</div>` : "";
  return `<span class="who ${p.connected ? "" : "offline"}">${avatarHtml(p)}<span class="lamp"></span><span class="name">${escapeHtml(p.name)}${p.id === playerId ? " (تو)" : ""}</span></span>
    <div class="tags">${tags.join("")}</div>${backs}`;
}

// جای هر نفر نسبت به من: خودم پایین، یارم بالا، حریف‌ها چپ و راست
function relPos(seat) {
  return ["bottom", "right", "top", "left"][(seat - state.you.seat + 4) % 4];
}

function legalCardIds() {
  if (!state || state.phase !== "playing" || state.turnSeat !== state.you.seat)
    return null; // نوبت من نیست
  const hand = state.hand;
  const firstCard = state.tricksWon[0] + state.tricksWon[1] === 0 && state.trick.length === 0;
  if (firstCard && state.mode === "normal")
    return new Set(hand.filter((c) => c.suit === state.trump).map((c) => c.id));
  if (state.trick.length > 0) {
    const led = state.trick[0].card.suit;
    const follow = hand.filter((c) => c.suit === led);
    if (follow.length) return new Set(follow.map((c) => c.id));
  }
  return new Set(hand.map((c) => c.id));
}

/* ================= انیمیشن بر زدن و زمین ================= */
function showShuffle() {
  const fx = $("tableFx");
  const dirs = [[0, -150, 0], [130, 0, 90], [0, 150, 0], [-130, 0, -90]];
  const deal = Array.from({ length: 12 }, (_, i) => {
    const [dx, dy, rot] = dirs[i % 4];
    return `<span class="dealCard" style="--dx:${dx}px;--dy:${dy}px;--rot:${rot}deg;--delay:${0.95 + i * 0.07}s"></span>`;
  }).join("");
  fx.innerHTML = `<div class="shuffleBox"><span class="deckStack left"></span><span class="deckStack right"></span>${deal}</div>
    <span class="fxLabel">بر می‌زنم…</span>`;
  fx.classList.remove("hidden");
  playShuffleSound();
  clearTimeout(shuffleTimer);
  shuffleTimer = setTimeout(() => { fx.classList.add("hidden"); fx.innerHTML = ""; }, 1900);
}

function showGroundReveal(cards) {
  const fx = $("groundFx");
  fx.classList.remove("hidden", "leaving");
  fx.innerHTML = `<div class="groundReveal">${cards.map((c) => cardHtml(c, "groundCard")).join("")}</div>
    <span class="fxLabel">★ کارت‌های زمین</span>`;
  playCardSound(true);
  clearTimeout(groundTimer);
  groundTimer = setTimeout(() => {
    fx.classList.add("leaving"); // کارت‌ها پرواز می‌کنند سمت دست حاکم
    setTimeout(() => { fx.classList.add("hidden"); fx.classList.remove("leaving"); fx.innerHTML = ""; }, 520);
  }, 1800);
}

function maybeFx(prev) {
  // شروع هر دست: بر زدن و پخش کارت، با صدا
  if (state.phase === "bidding" && state.bidding && state.bidding.bids.length === 0) {
    const key = `${state.code}-${state.handNumber}`;
    if (key !== lastShuffleKey) { lastShuffleKey = key; showShuffle(); }
  }
  // حاکم شدم: ۴ کارت زمین اول وسط میز، بعد می‌آیند توی دستم با نشان ★
  if (state.phase === "exchange" && state.you.seat === state.hakemSeat &&
      (state.groundCardIds || []).length === 4) {
    const key = `${state.code}-${state.handNumber}`;
    if (key !== lastGroundKey) {
      lastGroundKey = key;
      const cards = state.groundCardIds
        .map((id) => state.hand.find((c) => c.id === id)).filter(Boolean);
      if (cards.length === 4) showGroundReveal(cards);
    }
  }
  // صدای انداختن ورق بقیه
  if (prev && state.phase === "playing" && state.trick.length > (prev.trick?.length || 0))
    playCardSound();
}

/* ================= رندر ================= */
function render(prev = null) {
  if (!state) return;
  const me = state.you;
  const myTeam = me.team;

  // نوار امتیاز: هر عدد در سلول جدا
  $("scoreBar").innerHTML =
    `<span class="scoreCell"><small>تیم ما</small><b>${fa(state.scores[myTeam])}</b></span>` +
    `<span class="scoreCell"><small>تیم حریف</small><b>${fa(state.scores[1 - myTeam])}</b></span>` +
    (state.phase === "playing"
      ? `<span class="scoreCell now"><small>این دست</small><b>${fa(state.capturedPoints[myTeam])} · ${fa(state.capturedPoints[1 - myTeam])}</b></span>`
      : "");

  // بنر کوتاه وضعیت
  const chips = [];
  if (state.notice) chips.push(escapeHtml(state.notice));
  else if (state.phase === "bidding") {
    const cur = state.bidding.current;
    if (cur) chips.push(`خوانده: <b>${bidLabel(cur)}</b>`, escapeHtml(playerAt(cur.seat)?.name || ""));
    else chips.push("مزایده");
  } else if (state.contract && state.phase !== "lobby") {
    chips.push(`حاکم: <b>${escapeHtml(playerAt(state.hakemSeat)?.name || "")}</b>`);
    chips.push(`<b>${bidLabel(state.contract)}</b>`);
    if (state.mode)
      chips.push(state.mode === "normal" ? `حکم <b>${SUIT_FA[state.trump]}</b>` : `<b>${MODE_FA[state.mode]}</b>`);
  }
  $("banner").innerHTML = chips.map((c) => `<span class="chipInfo">${c}</span>`).join("");

  // صندلی‌ها: خودم پایین، یارم بالا؛ چراغ نوبت کنار اسم
  const rel = { seatBottom: me.seat, seatTop: (me.seat + 2) % 4, seatRight: (me.seat + 1) % 4, seatLeft: (me.seat + 3) % 4 };
  for (const [el, seat] of Object.entries(rel)) {
    $(el).innerHTML = seatHtml(seat);
    $(el).classList.toggle("turn", isTurnSeat(seat));
  }

  // مرکز میز: ورق هر نفر جلوی خودش، نه کنار هم
  const center = $("center");
  const plays = state.trick.length ? state.trick : state.lastTrick?.plays || [];
  if (state.phase === "playing" && plays.length) {
    center.innerHTML = plays.map((t) =>
      `<div class="trickPlay pos-${relPos(t.seat)}">${cardHtml(t.card, "small" +
        (!state.trick.length && state.lastTrick.winnerSeat === t.seat ? " win" : ""))}</div>`).join("");
  } else if (state.phase === "ground" && state.ground) {
    center.innerHTML = `<div class="groundFan">${state.ground.map((c) => cardHtml(c, "small groundCard")).join("")}</div>`;
  } else if (state.phase === "lobby") {
    center.innerHTML = `<div class="msg"><span><span class="roomCode">${state.code}</span><br>${fa(state.players.length)} از ۴</span></div>`;
  } else if (state.phase === "bidding") {
    const cur = state.bidding.current;
    center.innerHTML = `<div class="msg"><span>${cur
      ? `<span class="bigBid">${bidLabel(cur)}</span><br>${escapeHtml(playerAt(cur.seat)?.name || "")}`
      : `<span class="bigBid">مزایده</span>`}</span></div>`;
  } else {
    center.innerHTML = "";
  }

  renderPanel();
  renderHand();
  renderChat();
  renderScores();
  maybeAutoShowScores();
  maybeFx(prev);
}

// بعد از هر دست، جدول امتیاز یک بار خودش برای همه باز می‌شود؛
// با شروع دست بعدی اگر هنوز باز بود خودش بسته می‌شود.
function maybeAutoShowScores() {
  if ((state.phase === "handEnd" || state.phase === "finished") && state.lastResult) {
    const key = `${state.lastResult.handNumber}-${state.history.length}-${state.phase}`;
    if (key !== lastAutoScoreKey) {
      lastAutoScoreKey = key;
      openScores(true);
    }
  } else if (scoresAutoOpened) {
    closeScores();
  }
}

function openScores(auto = false) {
  if (!state) return;
  scoresAutoOpened = auto;
  renderScores();
  $("scoresBackdrop").classList.remove("hidden");
  $("scoresPanel").classList.remove("hidden");
}

function closeScores() {
  scoresAutoOpened = false;
  $("scoresBackdrop").classList.add("hidden");
  $("scoresPanel").classList.add("hidden");
}

function renderPanel() {
  const panel = $("panel");
  const me = state.you;
  const isHost = state.hostId === playerId;
  clearInterval(countdownTimer);

  if (state.phase === "lobby") {
    const seats = [0, 1, 2, 3].map((seat) => {
      const p = playerAt(seat);
      const botBtn = !isHost ? "" : !p
        ? `<button class="miniBtn" data-add-bot="${seat}">🤖 بات بیار</button>`
        : p.isBot
          ? `<button class="miniBtn danger" data-remove-bot="${seat}">حذف بات</button>`
          : "";
      return `<div class="lobbySeat ${swapSel === seat ? "sel" : ""}" data-seat="${seat}">
        ${p ? avatarHtml(p) : `<span class="avatar" style="background:#455a4e">؟</span>`}
        <b>${p ? escapeHtml(p.name) : "خالی"}</b>
        <small>تیم ${fa(seat % 2 + 1)}${p?.isHost ? " · سازنده" : ""}</small>
        ${botBtn}</div>`;
    }).join("");
    const full = state.players.length === 4;
    panel.innerHTML = `<div class="panelBox">
      <h3>اتاق ${state.code}</h3>
      <div class="lobbyList">${seats}</div>
      <div class="btnRow">
        <button id="shareBtn">📤 لینک دعوت</button>
        ${isHost && !full ? `<button id="fillBotsBtn">🤖 بقیه رو بات بیار</button>` : ""}
      </div>
      ${isHost
        ? `<button id="startBtn" class="primary big" ${full ? "" : "disabled"}>
             ${full ? "شروع بازی 🂡" : `منتظر بازیکن… (${fa(state.players.length)}/۴)`}</button>`
        : `<p>منتظر سازنده‌ی اتاق…</p>`}
    </div>`;
    $("shareBtn").onclick = async () => {
      const url = `${location.origin}/?room=${state.code}`;
      if (navigator.share) navigator.share({ title: "شلم آنلاین", text: "بیا شلم بازی کنیم!", url }).catch(() => {});
      else { await navigator.clipboard.writeText(url); toast("لینک دعوت کپی شد ✅"); }
    };
    if (isHost) {
      $("startBtn").onclick = () => { ensureAudio(); send({ type: "start" }); };
      const fillBtn = $("fillBotsBtn");
      if (fillBtn) fillBtn.onclick = () => act({ type: "fillBots" });
      panel.querySelectorAll("[data-add-bot]").forEach((b) => {
        b.onclick = (e) => { e.stopPropagation(); act({ type: "addBot", seat: Number(b.dataset.addBot) }); };
      });
      panel.querySelectorAll("[data-remove-bot]").forEach((b) => {
        b.onclick = (e) => { e.stopPropagation(); act({ type: "removeBot", seat: Number(b.dataset.removeBot) }); };
      });
      panel.querySelectorAll(".lobbySeat").forEach((el) => {
        el.onclick = () => {
          const seat = Number(el.dataset.seat);
          if (!playerAt(seat)) return;
          if (swapSel === null) { swapSel = seat; render(); }
          else if (swapSel === seat) { swapSel = null; render(); }
          else { act({ type: "swapSeats", seatA: swapSel, seatB: seat }); swapSel = null; }
        };
      });
    }
    return;
  }

  if (state.phase === "bidding" && state.turnSeat === me.seat) {
    const cur = state.bidding.current?.amount || 95;
    const chips = [];
    for (let a = 100; a <= 160; a += 5)
      if (a > cur) chips.push(`<button class="chip" data-bid="${a}">${a === 100 ? "پایه" : fa(a)}</button>`);
    if (165 > cur) chips.push(`<button class="chip special" data-bid="shalam">شلم</button>`);
    chips.push(`<button class="chip special" data-bid="sarshalam">سرشلم</button>`);
    chips.push(`<button class="chip passBtn" data-bid="pass">پاس</button>`);
    panel.innerHTML = `<div class="panelBox"><h3>چقدر می‌خونی؟</h3><div class="chips">${chips.join("")}</div></div>`;
    panel.querySelectorAll("[data-bid]").forEach((b) => {
      b.onclick = () => {
        playSelectSound();
        const v = b.dataset.bid;
        if (v === "pass") act({ type: "bid", kind: "pass" });
        else if (v === "shalam" || v === "sarshalam") act({ type: "bid", kind: v });
        else act({ type: "bid", kind: "normal", amount: Number(v) });
      };
    });
    return;
  }

  if (state.phase === "exchange") {
    panel.innerHTML = me.seat === state.hakemSeat
      ? `<div class="panelBox"><h3>۴ کارت زمین (${fa(selected.size)}/۴)</h3>
         <button id="discardBtn" class="primary big" ${selected.size !== 4 ? "disabled" : ""}>زمین بذار</button></div>`
      : `<div class="panelBox">حاکم داره زمین می‌ذاره…</div>`;
    const btn = $("discardBtn");
    if (btn) btn.onclick = () => { playCardSound(true); act({ type: "discard", cards: [...selected] }); selected.clear(); };
    return;
  }

  if (state.phase === "ground") {
    panel.innerHTML = me.seat === state.hakemSeat
      ? `<div class="panelBox"><h3>کارت‌های زمین</h3>
         <button id="ackBtn" class="primary big">دیدم</button></div>`
      : `<div class="panelBox">حاکم داره زمین رو نگاه می‌کنه…</div>`;
    const btn = $("ackBtn");
    if (btn) btn.onclick = () => act({ type: "ackGround" });
    return;
  }

  if (state.phase === "mode") {
    if (me.seat !== state.hakemSeat) {
      panel.innerHTML = `<div class="panelBox">حاکم داره مدل رو انتخاب می‌کنه…</div>`;
      return;
    }
    const suitsInHand = [...new Set(state.hand.map((c) => c.suit))];
    panel.innerHTML = `<div class="panelBox"><h3>حکم یا مدل؟</h3>
      <div class="modeBtns">${suitsInHand.map((s) =>
        `<button data-mode="normal" data-suit="${s}" class="${s === "hearts" || s === "diamonds" ? "redSuit" : ""}">${SUIT_FA[s]}</button>`).join("")}</div>
      <div class="modeBtns">
        <button data-mode="nares" class="altMode">نرس</button>
        <button data-mode="as-nares" class="altMode">آس‌نرس</button>
      </div></div>`;
    panel.querySelectorAll("[data-mode]").forEach((b) => {
      b.onclick = () => { playSelectSound(); act({ type: "chooseMode", mode: b.dataset.mode, suit: b.dataset.suit }); };
    });
    return;
  }

  if (state.phase === "handEnd" && state.lastResult) {
    const r = state.lastResult;
    const myTeam = me.team;
    panel.innerHTML = `<div class="panelBox"><h3>دست ${fa(r.handNumber)} · ${escapeHtml(r.label)}</h3>
      <div class="resultGrid">
        <span class="cell"><small>این دست · ما</small><b>${r.delta[myTeam] >= 0 ? "+" : ""}${fa(r.delta[myTeam])}</b></span>
        <span class="cell"><small>این دست · حریف</small><b>${r.delta[1 - myTeam] >= 0 ? "+" : ""}${fa(r.delta[1 - myTeam])}</b></span>
        <span class="cell"><small>مجموع · ما</small><b>${fa(state.scores[myTeam])}</b></span>
        <span class="cell"><small>مجموع · حریف</small><b>${fa(state.scores[1 - myTeam])}</b></span>
      </div>
      <small id="nextIn"></small></div>`;
    const tick = () => {
      const el = $("nextIn");
      if (!el) return clearInterval(countdownTimer);
      const s = Math.max(0, Math.ceil((state.nextHandAt - Date.now()) / 1000));
      el.textContent = `دست بعدی: ${fa(s)} ثانیه`;
    };
    tick();
    countdownTimer = setInterval(tick, 500);
    return;
  }

  if (state.phase === "finished") {
    const won = state.winnerTeam === me.team;
    panel.innerHTML = `<div class="panelBox"><h3>${won ? "🏆 بردیم!" : "باختیم 😅"}</h3>
      <div class="resultGrid" style="grid-template-columns:1fr 1fr">
        <span class="cell"><small>ما</small><b>${fa(state.scores[me.team])}</b></span>
        <span class="cell"><small>حریف</small><b>${fa(state.scores[1 - me.team])}</b></span>
      </div>
      ${isHost ? `<button id="rematchBtn" class="primary big">بازی جدید</button>
                  <button id="lobbyBtn" class="big">برگرد به لابی</button>`
               : `<p>منتظر سازنده‌ی اتاق…</p>`}
    </div>`;
    if (isHost) {
      $("rematchBtn").onclick = () => send({ type: "rematch" });
      $("lobbyBtn").onclick = () => send({ type: "backToLobby" });
    }
    return;
  }

  panel.innerHTML = state.phase === "playing" && state.turnSeat === me.seat
    ? `<div class="hintBar"><span>نوبت توئه 👆</span></div>`
    : "";
}

function renderHand() {
  const hand = $("hand");
  const legal = legalCardIds();
  const groundIds = new Set(state.groundCardIds || []);
  // ورق‌ها بزرگ‌اند و روی هم می‌افتند، ولی گوشه‌ی عدد و خال هر ورق دیده می‌شود.
  const n = Math.max(state.hand.length, 1);
  const avail = Math.min(window.innerWidth, 560) - 14;
  const cw = Math.min(68, avail / (1 + (n - 1) * 0.42));
  hand.style.setProperty("--cw", cw + "px");
  hand.innerHTML = state.hand.map((c, i) => {
    const isLegal = legal?.has(c.id);
    const isSel = selected.has(c.id);
    // کارت مجاز همیشه روی کارت‌های غیرمجاز است و بالاتر می‌ایستد تا انتخاب شود.
    const z = isSel ? 50 + i : isLegal ? 30 + i : i + 1;
    const cls = [
      isSel ? "sel" : "",
      legal ? (isLegal ? "legal" : "illegal") : "",
      groundIds.has(c.id) ? "groundCard" : "",
    ].join(" ");
    return cardHtml(c, cls, `z-index:${z}`);
  }).join("");
  hand.querySelectorAll(".card").forEach((el) => {
    const id = el.dataset.card;
    if (legal?.has(id)) attachDrag(el);
    el.onclick = () => {
      if (Date.now() < suppressClickUntil) return;
      if (state.phase === "exchange" && state.you.seat === state.hakemSeat) {
        if (selected.has(id)) selected.delete(id);
        else if (selected.size < 4) selected.add(id);
        playSelectSound();
        render();
      } else if (legal) {
        if (!legal.has(id)) {
          el.classList.remove("shake"); void el.offsetWidth; el.classList.add("shake");
          return toast("این کارت رو الان نمی‌تونی بیای.");
        }
        flyToTable(el, () => act({ type: "play", card: id }));
      }
    };
  });
}

/* ================= درگ واقعی ورق ================= */
function trickTarget(el) {
  const r = $("table").getBoundingClientRect();
  return {
    left: r.left + r.width / 2 - el.offsetWidth / 2,
    top: r.bottom - el.offsetHeight - r.height * 0.16,
  };
}

// تپ: ورق با انیمیشن پرواز می‌کند وسط میز
function flyToTable(el, done) {
  const rect = el.getBoundingClientRect();
  const clone = el.cloneNode(true);
  clone.className = el.className + " flyingCard";
  clone.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;font-size:${getComputedStyle(el).fontSize}`;
  document.body.appendChild(clone);
  el.style.visibility = "hidden";
  playCardSound(true);
  requestAnimationFrame(() => {
    const t = trickTarget(clone);
    clone.style.left = t.left + "px";
    clone.style.top = t.top + "px";
  });
  setTimeout(() => { clone.remove(); done(); }, 200);
}

// درگ: خودِ ورق با انگشت حرکت می‌کند، نه یک شبح جدا
function attachDrag(el) {
  el.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const id = el.dataset.card;
    const startX = e.clientX, startY = e.clientY;
    const rect = el.getBoundingClientRect();
    const grabX = startX - rect.left, grabY = startY - rect.top;
    let dragging = false;
    let placeholder = null;

    const inTable = (x, y) => {
      const r = $("table").getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    };
    const move = (ev) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 9) return;
        dragging = true;
        suppressClickUntil = Date.now() + 600;
        placeholder = document.createElement("div");
        placeholder.className = "dragPlaceholder";
        placeholder.style.width = rect.width + "px";
        placeholder.style.height = rect.height + "px";
        placeholder.style.marginLeft = getComputedStyle(el).marginLeft;
        el.before(placeholder);
        document.body.appendChild(el);
        el.classList.add("draggingCard");
        el.style.width = rect.width + "px";
        el.style.height = rect.height + "px";
        playSelectSound();
      }
      el.style.left = (ev.clientX - grabX) + "px";
      el.style.top = (ev.clientY - grabY) + "px";
      $("table").classList.toggle("dropTarget", inTable(ev.clientX, ev.clientY));
      ev.preventDefault();
    };
    const finish = (ev, cancelled) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (!dragging) return; // تپ ساده بود؛ onclick خودش بازی می‌کند
      $("table").classList.remove("dropTarget");
      suppressClickUntil = Date.now() + 600;
      el.classList.remove("draggingCard");
      el.classList.add("flyingCard");
      if (!cancelled && inTable(ev.clientX, ev.clientY)) {
        // رها شد وسط میز: ورق می‌نشیند جلوی خودم و بازی می‌شود
        const t = trickTarget(el);
        playCardSound(true);
        requestAnimationFrame(() => {
          el.style.left = t.left + "px";
          el.style.top = t.top + "px";
        });
        setTimeout(() => { el.remove(); placeholder?.remove(); act({ type: "play", card: id }); }, 200);
      } else {
        // بیرون میز: ورق با انیمیشن برمی‌گردد سر جایش در دست
        const back = placeholder.getBoundingClientRect();
        requestAnimationFrame(() => {
          el.style.left = back.left + "px";
          el.style.top = back.top + "px";
        });
        setTimeout(() => { el.remove(); renderHand(); }, 210);
      }
    };
    const up = (ev) => finish(ev, false);
    const cancel = (ev) => finish(ev, true);
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  });
}

function renderChat() {
  $("chatList").innerHTML = state.chat.map((m) =>
    `<div class="m"><b>${escapeHtml(m.name)}:</b> ${escapeHtml(m.text)}</div>`).join("");
  const list = $("chatList");
  list.scrollTop = list.scrollHeight;
}

function renderScores() {
  const myTeam = state.you.team;
  // هر امتیاز در سلول جدا؛ هیچ دو عددی با خط فاصله به هم نچسبیده‌اند
  const rows = state.history.map((h) => `<tr>
    <td>${h.handNumber ? fa(h.handNumber) : "اصلاح"}</td>
    <td>${escapeHtml(h.label)}${h.contract ? `<br><small>${bidLabel(h.contract)}</small>` : ""}</td>
    <td>${h.delta[myTeam] >= 0 ? "+" : ""}${fa(h.delta[myTeam])}</td>
    <td>${h.delta[1 - myTeam] >= 0 ? "+" : ""}${fa(h.delta[1 - myTeam])}</td>
    <td class="total">${fa(h.scores[myTeam])}</td>
    <td class="total">${fa(h.scores[1 - myTeam])}</td></tr>`).join("");
  const r = state.lastResult;
  const summary = r && ["handEnd", "finished"].includes(state.phase)
    ? `<div class="summaryGrid">
        <span class="cell"><small>این دست · ما</small><b>${r.delta[myTeam] >= 0 ? "+" : ""}${fa(r.delta[myTeam])}</b></span>
        <span class="cell"><small>این دست · حریف</small><b>${r.delta[1 - myTeam] >= 0 ? "+" : ""}${fa(r.delta[1 - myTeam])}</b></span>
        <span class="cell"><small>مجموع · ما</small><b>${fa(state.scores[myTeam])}</b></span>
        <span class="cell"><small>مجموع · حریف</small><b>${fa(state.scores[1 - myTeam])}</b></span>
      </div>`
    : "";
  $("scoresBody").innerHTML = summary + `<table class="scores">
    <tr><th>دست</th><th>نتیجه</th><th>ما</th><th>حریف</th><th>مجموع ما</th><th>مجموع حریف</th></tr>
    ${rows || `<tr><td colspan="6">هنوز دستی بازی نشده</td></tr>`}</table>`;
  const canEdit = state.hostId === playerId &&
    !["playing", "exchange", "ground", "mode"].includes(state.phase);
  $("scoreEdit").classList.toggle("hidden", !canEdit);
}

function updateBadge() {
  const b = $("chatBadge");
  b.textContent = fa(unread);
  b.classList.toggle("hidden", unread === 0);
}

$("createBtn").onclick = createRoom;
$("joinBtn").onclick = joinRoom;
$("codeInput").addEventListener("keydown", (e) => e.key === "Enter" && joinRoom());
$("chatBtn").onclick = () => {
  $("chatPanel").classList.remove("hidden");
  unread = 0; updateBadge(); renderChat();
};
$("scoresBtn").onclick = () => openScores(false);
$("scoresBackdrop").onclick = closeScores;
document.querySelectorAll("[data-close]").forEach((b) =>
  b.onclick = () => {
    if (b.dataset.close === "scoresPanel") closeScores();
    else $(b.dataset.close).classList.add("hidden");
  });
$("leaveBtn").onclick = () => {
  send({ type: "leave" });
  roomCode = null;
  localStorage.removeItem("shalam-room");
  if (ws) ws.close();
  $("room").classList.add("hidden");
  $("home").classList.remove("hidden");
  history.replaceState(null, "", location.pathname);
};
function sendChat() {
  const input = $("chatInput");
  const text = input.value.trim();
  if (!text) return;
  send({ type: "chat", text });
  input.value = "";
}
$("chatSend").onclick = sendChat;
$("chatInput").addEventListener("keydown", (e) => e.key === "Enter" && sendChat());
$("editBtn").onclick = () => {
  const delta = Number($("editDelta").value);
  if (!delta) return toast("عدد اصلاحی رو بنویس.");
  // تیم انتخاب‌شده در فهرست نسبت به «ما/حریف» است
  const rel = Number($("editTeam").value);
  const team = rel === 0 ? state.you.team : 1 - state.you.team;
  act({ type: "editScore", team, delta });
  $("editDelta").value = "";
};

// ورود با لینک دعوت یا برگشت به اتاق قبلی
const params = new URLSearchParams(location.search);
const invite = params.get("room");
if (invite) $("codeInput").value = invite.toUpperCase();
const savedRoom = localStorage.getItem("shalam-room");
if (savedRoom && localStorage.getItem("shalam-name") && (!invite || invite.toUpperCase() === savedRoom)) {
  enterRoom(savedRoom);
}

window.addEventListener("resize", () => { if (state) renderHand(); });
