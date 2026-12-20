// Shalam online (شلم آنلاین) — Cloudflare Worker + Durable Object.
//
// One Worker serves the mobile web app and the game API. All files live
// flat in the repo root so the project can be uploaded from a phone
// (GitHub's mobile upload cannot select folders).
// Each room code maps to one Durable Object (GameRoom) which is the
// single source of truth for that game: hands are never trusted from
// the client, and each player only ever receives their own cards.

import {
  GameError,
  addOrReconnectPlayer,
  applyAction,
  backToLobby,
  botAction,
  createRoom,
  playerById,
  publicState,
  startGame,
  startNextHand,
} from "./game.js";

const ROOM_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no I/L/O/0/1
const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CHAT_LENGTH = 240;
const CHAT_MIN_INTERVAL_MS = 600;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function randomRoomCode() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => ROOM_CODE_ALPHABET[b % ROOM_CODE_ALPHABET.length]).join("");
}

function cleanName(value) {
  const name = String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 24);
  return name || "بازیکن";
}

function cleanChatText(value) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CHAT_LENGTH);
}

function validPlayerId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(value);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/api/health") return json({ ok: true });

    if (pathname === "/api/rooms" && request.method === "POST") {
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = randomRoomCode();
        const stub = env.GAME_ROOM.get(env.GAME_ROOM.idFromName(code));
        const res = await stub.fetch("https://room/init", {
          method: "POST",
          body: JSON.stringify({ code }),
        });
        if (res.ok) return json({ code }, 201);
      }
      return json({ error: "ساخت اتاق ممکن نشد؛ دوباره تلاش کن." }, 503);
    }

    const roomMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4,10})(\/ws)?$/);
    if (roomMatch) {
      const code = roomMatch[1].toUpperCase();
      const stub = env.GAME_ROOM.get(env.GAME_ROOM.idFromName(code));
      if (roomMatch[2] === "/ws") {
        if (request.headers.get("Upgrade") !== "websocket") {
          return json({ error: "اتصال وب‌سوکت لازم است." }, 426);
        }
        const origin = request.headers.get("Origin");
        if (origin && new URL(origin).host !== url.host) {
          return json({ error: "مبدأ درخواست نامعتبر است." }, 403);
        }
        return stub.fetch(`https://room/ws?code=${code}`, request);
      }
      if (request.method === "GET") {
        return stub.fetch(`https://room/exists?code=${code}`);
      }
    }

    if (pathname.startsWith("/api/")) return json({ error: "پیدا نشد." }, 404);

    // Static mobile web app. Assets live in the repo root next to the
    // server code, so only ever serve the three client files.
    const CLIENT_FILES = new Set(["/", "/index.html", "/styles.css", "/app.js"]);
    if (!CLIENT_FILES.has(pathname)) return json({ error: "پیدا نشد." }, 404);
    const assetResponse = await env.ASSETS.fetch(request);
    const headers = new Headers(assetResponse.headers);
    headers.set("x-content-type-options", "nosniff");
    headers.set("referrer-policy", "same-origin");
    return new Response(assetResponse.body, {
      status: assetResponse.status,
      headers,
    });
  },
};

export class GameRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.room = null;
    this.loaded = false;
    this.lastChatAt = new Map(); // playerId -> timestamp (rate limit)
  }

  async load() {
    if (!this.loaded) {
      this.room = (await this.ctx.storage.get("room")) || null;
      this.loaded = true;
    }
    return this.room;
  }

  // نوبت بات است و حداقل یک بازیکن واقعی وصل است؟
  botPending() {
    if (!this.room || this.botBroken) return false;
    const humanConnected = this.room.players.some(
      (p) => !p.isBot && !p.left && p.connected);
    return humanConnected && !!botAction(this.room);
  }

  async persist() {
    if (!this.room) return;
    this.room.lastActivityAt = Date.now();
    await this.ctx.storage.put("room", this.room);
    const ttlAt = Date.now() + ROOM_TTL_MS;
    let alarmAt = ttlAt;
    if (this.room.phase === "handEnd" && this.room.nextHandAt)
      alarmAt = Math.min(alarmAt, this.room.nextHandAt);
    // بات با یک مکث کوتاه حرکت می‌کند تا بازیکن حرکتش را ببیند.
    if (this.botPending()) alarmAt = Math.min(alarmAt, Date.now() + 1000);
    await this.ctx.storage.setAlarm(alarmAt);
  }

  async fetch(request) {
    const url = new URL(request.url);
    await this.load();

    if (url.pathname === "/init" && request.method === "POST") {
      if (this.room) return json({ error: "exists" }, 409);
      const { code } = await request.json();
      this.room = createRoom(code);
      await this.persist();
      return json({ code }, 201);
    }

    if (url.pathname === "/exists") {
      if (!this.room) return json({ exists: false }, 404);
      return json({
        exists: true,
        code: this.room.code,
        status: this.room.status,
        playerCount: this.room.players.filter((p) => !p.left).length,
      });
    }

    if (url.pathname === "/ws") {
      if (!this.room) return json({ error: "این اتاق وجود ندارد." }, 404);
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ playerId: null });
      return new Response(null, { status: 101, webSocket: client });
    }

    return json({ error: "not found" }, 404);
  }

  send(ws, data) {
    try {
      ws.send(JSON.stringify(data));
    } catch {
      // Socket already gone; close handler will clean up.
    }
  }

  broadcast() {
    if (!this.room) return;
    for (const ws of this.ctx.getWebSockets()) {
      const { playerId } = ws.deserializeAttachment() || {};
      if (playerId) {
        this.send(ws, { type: "state", state: publicState(this.room, playerId) });
      }
    }
  }

  broadcastChat(message) {
    for (const ws of this.ctx.getWebSockets()) {
      const { playerId } = ws.deserializeAttachment() || {};
      if (playerId) this.send(ws, { type: "chat", message });
    }
  }

  async webSocketMessage(ws, raw) {
    await this.load();
    if (!this.room) return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const attachment = ws.deserializeAttachment() || {};
    const playerId = attachment.playerId;

    try {
      switch (msg.type) {
        case "join": {
          if (!validPlayerId(msg.playerId)) throw new GameError("شناسه بازیکن نامعتبر است.");
          const player = addOrReconnectPlayer(this.room, {
            id: msg.playerId,
            name: cleanName(msg.name),
          });
          ws.serializeAttachment({ playerId: player.id });
          await this.persist();
          this.broadcast();
          break;
        }
        case "chat": {
          const player = this.requirePlayer(playerId);
          const text = cleanChatText(msg.text);
          if (!text) return;
          const now = Date.now();
          if (now - (this.lastChatAt.get(player.id) || 0) < CHAT_MIN_INTERVAL_MS) {
            throw new GameError("یک کم آهسته‌تر پیام بفرست 🙂");
          }
          this.lastChatAt.set(player.id, now);
          const message = {
            id: crypto.randomUUID(),
            playerId: player.id,
            name: player.name,
            text,
            at: now,
          };
          this.room.chat.push(message);
          if (this.room.chat.length > 100) this.room.chat = this.room.chat.slice(-100);
          await this.persist();
          // Explicit chat event -> client shows it as a popup at the
          // bottom of the screen, then state keeps the history in sync.
          this.broadcastChat(message);
          this.broadcast();
          break;
        }
        case "start": {
          const player = this.requirePlayer(playerId);
          if (player.id !== this.room.hostId) {
            throw new GameError("فقط سازنده اتاق می‌تواند بازی را شروع کند.");
          }
          startGame(this.room);
          await this.persist();
          this.broadcast();
          break;
        }
        case "action": {
          this.requirePlayer(playerId);
          applyAction(this.room, playerId, msg.action || {});
          await this.persist();
          this.broadcast();
          break;
        }
        case "rematch": {
          const player = this.requirePlayer(playerId);
          if (player.id !== this.room.hostId) {
            throw new GameError("فقط سازنده اتاق می‌تواند بازی جدید شروع کند.");
          }
          if (this.room.status !== "finished") throw new GameError("بازی هنوز تمام نشده است.");
          startGame(this.room);
          await this.persist();
          this.broadcast();
          break;
        }
        case "backToLobby": {
          const player = this.requirePlayer(playerId);
          if (player.id !== this.room.hostId) {
            throw new GameError("فقط سازنده اتاق می‌تواند اتاق را به لابی برگرداند.");
          }
          backToLobby(this.room);
          await this.persist();
          this.broadcast();
          break;
        }
        case "leave": {
          const player = this.requirePlayer(playerId);
          player.left = true;
          player.connected = false;
          if (this.room.hostId === player.id) {
            const next = this.room.players.find((p) => !p.left && !p.isBot);
            this.room.hostId = next ? next.id : null;
          }
          // شلم دقیقاً چهار نفر می‌خواهد؛ رفتن یک نفر وسط بازی اتاق را
          // به لابی برمی‌گرداند تا بازی گیر نکند.
          if (this.room.status === "playing") backToLobby(this.room);
          ws.serializeAttachment({ playerId: null });
          await this.persist();
          this.broadcast();
          break;
        }
        default:
          break;
      }
    } catch (err) {
      this.send(ws, {
        type: "error",
        message: err instanceof GameError ? err.message : "خطایی پیش آمد؛ دوباره تلاش کن.",
      });
      // Re-sync the client with authoritative state after any error.
      if (playerId) {
        this.send(ws, { type: "state", state: publicState(this.room, playerId) });
      }
    }
  }

  requirePlayer(playerId) {
    const player = playerId ? playerById(this.room, playerId) : null;
    if (!player || player.left) throw new GameError("اول وارد اتاق شو.");
    return player;
  }

  async webSocketClose(ws) {
    await this.load();
    if (!this.room) return;
    const { playerId } = ws.deserializeAttachment() || {};
    if (!playerId) return;
    // Only mark disconnected if no other socket for this player remains.
    const stillConnected = this.ctx
      .getWebSockets()
      .some((other) => other !== ws && other.deserializeAttachment()?.playerId === playerId);
    const player = playerById(this.room, playerId);
    if (player && !stillConnected) {
      player.connected = false;
      await this.persist();
      this.broadcast();
    }
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }

  async alarm() {
    await this.load();
    if (this.room && this.botPending()) {
      const move = botAction(this.room);
      try {
        applyAction(this.room, move.playerId, move.action);
      } catch {
        // اگر حرکت بات به هر دلیلی رد شد، حلقه‌ی آلارم درست نمی‌کنیم.
        this.botBroken = true;
      }
      await this.persist();
      this.broadcast();
      return;
    }
    if (this.room && this.room.phase === "handEnd") {
      if (this.room.nextHandAt && Date.now() < this.room.nextHandAt - 250) {
        await this.persist(); // هنوز وقت دست بعدی نشده؛ آلارم دوباره تنظیم می‌شود
        return;
      }
      // دست بعدی خودکار از طرف دیلر (سیستم) شروع می‌شود.
      if (startNextHand(this.room)) {
        await this.persist();
        this.broadcast();
        return;
      }
    }
    if (this.room && Date.now() - this.room.lastActivityAt < ROOM_TTL_MS) {
      await this.ctx.storage.setAlarm(this.room.lastActivityAt + ROOM_TTL_MS);
      return;
    }
    // Room inactive for 24h: clean everything up.
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1001, "room expired");
      } catch {}
    }
    this.room = null;
    await this.ctx.storage.deleteAll();
  }
}
