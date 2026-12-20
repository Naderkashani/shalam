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
      state = msg.state;
      render();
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

function cardHtml(card, cls = "") {
  const red = card.suit === "hearts" || card.suit === "diamonds";
  return `<div class="card ${red ? "red" : ""} ${cls}" data-card="${card.id}">
    <span class="r">${card.rank}</span><span class="s">${SUIT[card.suit]}</span></div>`;
}

function playerAt(seat) {
  return state.players.find((p) => p.seat === seat);
}

function seatHtml(seat) {
  const p = playerAt(seat);
  if (!p) return `<span class="who" style="opacity:.5">صندلی خالی</span>`;
  const tags = [];
  if (state.dealerSeat === seat && state.phase !== "lobby") tags.push(`<span class="tag">دیلر</span>`);
  if (state.hakemSeat === seat) tags.push(`<span class="tag gold">حاکم ${bidLabel(state.contract)}</span>`);
  if (state.bidding) {
    const last = [...state.bidding.bids].reverse().find((b) => b.seat === seat);
    if (last?.kind === "pass") tags.push(`<span class="tag pass">پاس</span>`);
    else if (last) tags.push(`<span class="tag gold">${bidLabel(last)}</span>`);
  }
  if (p.isBot) tags.push(`<span class="tag">بات</span>`);
  if (!p.connected) tags.push(`<span class="tag pass">قطع</span>`);
  const backs = p.id !== playerId && p.cardCount
    ? `<div class="backs">${"🂠".repeat(Math.min(p.cardCount, 12))}</div>` : "";
  return `<span class="who ${p.connected ? "" : "offline"}">${escapeHtml(p.name)}${p.id === playerId ? " (تو)" : ""}</span>
    <div class="tags">${tags.join("")}</div>${backs}`;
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

function render() {
  if (!state) return;
  const me = state.you;
  const myTeam = me.team;

  // نوار امتیاز: تیم من اول
  $("scoreBar").textContent =
    `تیم ما ${fa(state.scores[myTeam])} — ${fa(state.scores[1 - myTeam])} تیم حریف` +
    (state.phase === "playing"
      ? ` | این دست: ما ${fa(state.capturedPoints[myTeam])}، حریف ${fa(state.capturedPoints[1 - myTeam])}`
      : "");

  // بنر وضعیت
  let banner = "";
  if (state.notice) banner = escapeHtml(state.notice);
  else if (state.phase === "bidding") {
    const cur = state.bidding.current;
    banner = cur
      ? `خوانده‌ی فعلی: <b>${bidLabel(cur)}</b> (${escapeHtml(playerAt(cur.seat)?.name || "")})`
      : "مزایده شروع شد؛ از پایه (۱۰۰) به بالا";
  } else if (state.contract && state.phase !== "lobby") {
    banner = `حاکم: <b>${escapeHtml(playerAt(state.hakemSeat)?.name || "")}</b> با <b>${bidLabel(state.contract)}</b>`;
    if (state.mode)
      banner += ` | مدل: <b>${MODE_FA[state.mode]}${state.mode === "normal" ? "، حکم " + SUIT_FA[state.trump] : ""}</b>`;
  }
  $("banner").innerHTML = banner;

  // صندلی‌ها: خودم پایین، یارم بالا
  const rel = { seatBottom: me.seat, seatTop: (me.seat + 2) % 4, seatRight: (me.seat + 1) % 4, seatLeft: (me.seat + 3) % 4 };
  for (const [el, seat] of Object.entries(rel)) {
    $(el).innerHTML = seatHtml(seat);
    $(el).classList.toggle("turn", state.turnSeat === seat &&
      ["bidding", "playing"].includes(state.phase));
  }

  // مرکز میز
  const center = $("center");
  const plays = state.trick.length ? state.trick : state.lastTrick?.plays || [];
  if (state.phase === "playing" && plays.length) {
    center.innerHTML = plays.map((t) =>
      `<div class="trickPlay">${cardHtml(t.card, "small" +
        (!state.trick.length && state.lastTrick.winnerSeat === t.seat ? " win" : ""))}
       <span>${escapeHtml(playerAt(t.seat)?.name || "")}</span></div>`).join("");
  } else if (state.phase === "lobby") {
    center.innerHTML = `<div class="msg">کد اتاق<br><span class="roomCode">${state.code}</span><br>${fa(state.players.length)} از ۴ صندلی پره</div>`;
  } else if (state.phase === "bidding") {
    center.innerHTML = `<div class="msg">${state.turnSeat === me.seat ? "نوبت خواندن توئه 👇" : `منتظر ${escapeHtml(playerAt(state.turnSeat)?.name || "")}…`}</div>`;
  } else {
    center.innerHTML = "";
  }

  renderPanel();
  renderHand();
  renderChat();
  renderScores();
  maybeAutoShowScores();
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
        <b>${p ? escapeHtml(p.name) : "— خالی —"}</b>
        <small>تیم ${fa(seat % 2 + 1)}${p?.isHost ? " · سازنده" : ""}${p?.isBot ? " · بات" : ""}</small>
        ${botBtn}</div>`;
    }).join("");
    const full = state.players.length === 4;
    panel.innerHTML = `<div class="panelBox">
      <h3>اتاق ${state.code}</h3>
      <div class="lobbyList">${seats}</div>
      ${isHost ? `<p class="hint">صندلی خالی رو با بات پر کن یا لینک دعوت بفرست. برای جابه‌جایی جای دو نفر، روی هر دو بزن؛ یارها روبه‌روی همن.</p>` : ""}
      <div class="btnRow">
        <button id="shareBtn">📤 لینک دعوت</button>
        ${isHost && !full ? `<button id="fillBotsBtn">🤖 بقیه رو بات بیار</button>` : ""}
      </div>
      ${isHost
        ? `<button id="startBtn" class="primary big" ${full ? "" : "disabled"}>
             ${full ? "شروع بازی 🂡" : `منتظر پر شدن صندلی‌ها… (${fa(state.players.length)}/۴)`}</button>`
        : `<p>منتظر شروع بازی توسط سازنده‌ی اتاق…</p>`}
    </div>`;
    $("shareBtn").onclick = async () => {
      const url = `${location.origin}/?room=${state.code}`;
      if (navigator.share) navigator.share({ title: "شلم آنلاین", text: "بیا شلم بازی کنیم!", url }).catch(() => {});
      else { await navigator.clipboard.writeText(url); toast("لینک دعوت کپی شد ✅"); }
    };
    if (isHost) {
      $("startBtn").onclick = () => send({ type: "start" });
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
      ? `<div class="panelBox"><h3>۴ کارت زمین بذار (${fa(selected.size)}/۴ انتخاب شده)</h3>
         <button id="discardBtn" class="primary big" ${selected.size !== 4 ? "disabled" : ""}>زمین بذار</button></div>`
      : `<div class="panelBox">حاکم داره زمین می‌ذاره…</div>`;
    const btn = $("discardBtn");
    if (btn) btn.onclick = () => { act({ type: "discard", cards: [...selected] }); selected.clear(); };
    return;
  }

  if (state.phase === "ground") {
    panel.innerHTML = me.seat === state.hakemSeat
      ? `<div class="panelBox"><h3>سرشلم! این ۴ کارت زمینه (عوض نمی‌شن):</h3>
         <div class="chips">${(state.ground || []).map((c) => cardHtml(c, "small")).join("")}</div>
         <button id="ackBtn" class="primary big">دیدم، بریم مدل رو انتخاب کنم</button></div>`
      : `<div class="panelBox">حاکم سرشلم داره زمین رو نگاه می‌کنه…</div>`;
    const btn = $("ackBtn");
    if (btn) btn.onclick = () => act({ type: "ackGround" });
    return;
  }

  if (state.phase === "mode") {
    if (me.seat !== state.hakemSeat) {
      panel.innerHTML = `<div class="panelBox">حاکم داره مدل دست رو انتخاب می‌کنه…</div>`;
      return;
    }
    const suitsInHand = [...new Set(state.hand.map((c) => c.suit))];
    panel.innerHTML = `<div class="panelBox"><h3>مدل این دست؟</h3>
      <p class="hint">عادی: حکم رو انتخاب کن (برگ اولت باید حکم باشه)</p>
      <div class="modeBtns">${suitsInHand.map((s) =>
        `<button data-mode="normal" data-suit="${s}">${SUIT_FA[s]}</button>`).join("")}</div>
      <div class="modeBtns">
        <button data-mode="nares">نرس (۲ بالاترین)</button>
        <button data-mode="as-nares">آس‌نرس (آس بالاترین)</button>
      </div></div>`;
    panel.querySelectorAll("[data-mode]").forEach((b) => {
      b.onclick = () => act({ type: "chooseMode", mode: b.dataset.mode, suit: b.dataset.suit });
    });
    return;
  }

  if (state.phase === "handEnd" && state.lastResult) {
    const r = state.lastResult;
    const myTeam = me.team;
    panel.innerHTML = `<div class="panelBox"><h3>دست ${fa(r.handNumber)} تموم شد — ${escapeHtml(r.label)}</h3>
      <div class="resultLine">
        امتیاز خام: تیم ما <b>${fa(r.raw[myTeam])}</b>، حریف <b>${fa(r.raw[1 - myTeam])}</b><br>
        این دست: ما <b>${r.delta[myTeam] >= 0 ? "+" : ""}${fa(r.delta[myTeam])}</b>،
        حریف <b>${r.delta[1 - myTeam] >= 0 ? "+" : ""}${fa(r.delta[1 - myTeam])}</b><br>
        مجموع: ما <b>${fa(state.scores[myTeam])}</b> — حریف <b>${fa(state.scores[1 - myTeam])}</b><br>
        <small id="nextIn"></small>
      </div></div>`;
    const tick = () => {
      const el = $("nextIn");
      if (!el) return clearInterval(countdownTimer);
      const s = Math.max(0, Math.ceil((state.nextHandAt - Date.now()) / 1000));
      el.textContent = `دست بعدی خودکار شروع می‌شه… ${fa(s)} ثانیه`;
    };
    tick();
    countdownTimer = setInterval(tick, 500);
    return;
  }

  if (state.phase === "finished") {
    const won = state.winnerTeam === me.team;
    panel.innerHTML = `<div class="panelBox"><h3>${won ? "🏆 بردیم!" : "باختیم 😅"}</h3>
      <div class="resultLine">امتیاز نهایی: ما <b>${fa(state.scores[me.team])}</b> — حریف <b>${fa(state.scores[1 - me.team])}</b></div>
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
    ? `<div class="hintBar">نوبت توئه؛ ورق رو بکش بنداز وسط 👆 یا روش بزن</div>`
    : "";
}

function renderHand() {
  const hand = $("hand");
  const legal = legalCardIds();
  hand.className = legal ? "myTurn" : "";
  hand.id = "hand";
  // پهنای ورق‌ها طوری حساب می‌شود که هر ۱۲ (یا ۱۶) ورق بدون اسکرول جا شود.
  const n = Math.max(state.hand.length, 1);
  const cw = Math.min(56, (Math.min(window.innerWidth, 560) - 24) / (1 + (n - 1) * 0.55));
  hand.style.setProperty("--cw", cw + "px");
  hand.innerHTML = state.hand.map((c) =>
    cardHtml(c, `${selected.has(c.id) ? "sel" : ""} ${legal && !legal.has(c.id) ? "illegal" : ""}`)
  ).join("");
  hand.querySelectorAll(".card").forEach((el) => {
    if (legal) attachDrag(el, legal);
    el.onclick = () => {
      if (Date.now() < suppressClickUntil) return;
      const id = el.dataset.card;
      if (state.phase === "exchange" && state.you.seat === state.hakemSeat) {
        if (selected.has(id)) selected.delete(id);
        else if (selected.size < 4) selected.add(id);
        render();
      } else if (legal) {
        if (!legal.has(id)) return toast("این کارت رو الان نمی‌تونی بیای.");
        act({ type: "play", card: id });
      }
    };
  });
}

// درگ‌ودراپ ورق وسط میز (لمسی و موس)؛ تپ کردن هم همچنان کار می‌کند.
function attachDrag(el, legal) {
  el.addEventListener("pointerdown", (e) => {
    const id = el.dataset.card;
    const startX = e.clientX, startY = e.clientY;
    let ghost = null;
    const move = (ev) => {
      if (!ghost && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 12) return;
      if (!ghost) {
        ghost = el.cloneNode(true);
        ghost.className = el.className + " dragGhost";
        ghost.style.width = el.offsetWidth + "px";
        ghost.style.height = el.offsetHeight + "px";
        document.body.appendChild(ghost);
        el.classList.add("dragging");
        $("table").classList.add("dropTarget");
      }
      ghost.style.left = ev.clientX + "px";
      ghost.style.top = ev.clientY + "px";
      ev.preventDefault();
    };
    const up = (ev) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (!ghost) return; // تپ ساده بود؛ onclick خودش بازی می‌کند
      ghost.remove();
      el.classList.remove("dragging");
      $("table").classList.remove("dropTarget");
      suppressClickUntil = Date.now() + 400;
      const r = $("table").getBoundingClientRect();
      const inside = ev.clientX >= r.left && ev.clientX <= r.right &&
        ev.clientY >= r.top && ev.clientY <= r.bottom;
      if (!inside) return; // بیرون میز رها شد؛ ورق برمی‌گردد سر جاش
      if (!legal.has(id)) return toast("این کارت رو الان نمی‌تونی بیای.");
      act({ type: "play", card: id });
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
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
  const rows = state.history.map((h) => `<tr>
    <td>${h.handNumber ? fa(h.handNumber) : "—"}</td>
    <td>${escapeHtml(h.label)}${h.contract ? ` (${bidLabel(h.contract)})` : ""}</td>
    <td>${h.delta[myTeam] >= 0 ? "+" : ""}${fa(h.delta[myTeam])}</td>
    <td>${h.delta[1 - myTeam] >= 0 ? "+" : ""}${fa(h.delta[1 - myTeam])}</td>
    <td>${fa(h.scores[myTeam])} — ${fa(h.scores[1 - myTeam])}</td></tr>`).join("");
  const r = state.lastResult;
  const summary = r && ["handEnd", "finished"].includes(state.phase)
    ? `<p class="scoreSummary">دست ${fa(r.handNumber)}: ${escapeHtml(r.label)} —
       ما <b>${r.delta[myTeam] >= 0 ? "+" : ""}${fa(r.delta[myTeam])}</b>،
       حریف <b>${r.delta[1 - myTeam] >= 0 ? "+" : ""}${fa(r.delta[1 - myTeam])}</b><br>
       مجموع: ما <b>${fa(state.scores[myTeam])}</b> — حریف <b>${fa(state.scores[1 - myTeam])}</b></p>`
    : "";
  $("scoresBody").innerHTML = summary + `<table class="scores">
    <tr><th>دست</th><th>نتیجه</th><th>ما</th><th>حریف</th><th>مجموع</th></tr>
    ${rows || `<tr><td colspan="5">هنوز دستی بازی نشده</td></tr>`}</table>
    <p><small>هدف: رسیدن به ۱۱۶۵ یا اختلاف ۱۱۶۵. تیم بالای ۱۰۰۰ فقط وقتی خودش حاکمه امتیاز می‌گیره.</small></p>`;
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
