import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GameError, addOrReconnectPlayer, applyAction, applyThousandRule,
  botAction, checkGameEnd, createRoom, publicState, rankStrength, scoreHand, startGame,
  startNextHand, trickWinnerSeat,
} from "./game.js";

function room4() {
  const room = createRoom("TEST");
  for (let i = 0; i < 4; i++)
    addOrReconnectPlayer(room, { id: `player-${i}`, name: `P${i}` });
  return room;
}
const bySeat = (room, seat) => room.players.find((p) => p.seat === seat);

test("rank order in three modes", () => {
  assert.ok(rankStrength("A", "normal") > rankStrength("K", "normal"));
  assert.ok(rankStrength("2", "nares") > rankStrength("3", "nares"));
  assert.ok(rankStrength("K", "nares") > rankStrength("A", "nares"));
  assert.ok(rankStrength("A", "as-nares") > rankStrength("2", "as-nares"));
  assert.ok(rankStrength("2", "as-nares") > rankStrength("K", "as-nares"));
});

test("trick winner: trump cuts, nares has no trump", () => {
  const trick = [
    { seat: 0, card: { id: "hearts-A", suit: "hearts", rank: "A" } },
    { seat: 1, card: { id: "spades-2", suit: "spades", rank: "2" } },
    { seat: 2, card: { id: "hearts-K", suit: "hearts", rank: "K" } },
    { seat: 3, card: { id: "hearts-3", suit: "hearts", rank: "3" } },
  ];
  assert.equal(trickWinnerSeat(trick, "normal", "spades"), 1);
  assert.equal(trickWinnerSeat(trick, "nares", null), 3); // 3 beats K and A in nares
  assert.equal(trickWinnerSeat(trick, "as-nares", null), 0); // A highest
});

test("scoring per Nader rules", () => {
  assert.deepEqual(scoreHand({ amount: 120, kind: "normal" }, 135, 30),
    { hakem: 120, opp: 30, label: "موفق" });
  assert.equal(scoreHand({ amount: 120, kind: "normal" }, 165, 0).hakem, 240);
  assert.equal(scoreHand({ amount: 120, kind: "normal" }, 100, 65).hakem, -120);
  assert.equal(scoreHand({ amount: 120, kind: "normal" }, 80, 85).hakem, -240);
  assert.equal(scoreHand({ amount: 165, kind: "shalam" }, 165, 0).hakem, 330);
  assert.equal(scoreHand({ amount: 165, kind: "shalam" }, 140, 25).hakem, -165);
  assert.equal(scoreHand({ amount: 165, kind: "shalam" }, 80, 85).hakem, -330);
  assert.equal(scoreHand({ amount: 170, kind: "sarshalam" }, 165, 0).hakem, 660);
  assert.equal(scoreHand({ amount: 170, kind: "sarshalam" }, 100, 65).hakem, -660);
});

test("thousand rule and game end", () => {
  assert.deepEqual(applyThousandRule([1050, 200], 1, [50, 120]), [0, 120]);
  assert.deepEqual(applyThousandRule([1050, 200], 0, [-120, 30]), [-120, 30]);
  assert.deepEqual(applyThousandRule([1000, 1000], 0, [120, 30]), [120, 0]);
  assert.equal(checkGameEnd([1165, 0]), 0);
  assert.equal(checkGameEnd([200, -965]), 0);
  assert.equal(checkGameEnd([500, 400]), null);
});

test("full hand flow: bidding, exchange, mode, play, auto next hand", () => {
  const room = room4();
  startGame(room, () => 0.42);
  assert.equal(room.phase, "bidding");
  const first = room.bidding.turnSeat;
  // first bidder jumps to 130, rest pass
  applyAction(room, bySeat(room, first).id, { type: "bid", kind: "normal", amount: 130 });
  for (let i = 0; i < 3; i++) {
    const seat = room.bidding.turnSeat;
    applyAction(room, bySeat(room, seat).id, { type: "bid", kind: "pass" });
  }
  assert.equal(room.phase, "exchange");
  assert.equal(room.hakemSeat, first);
  const hakem = bySeat(room, first);
  assert.equal(room.hands[hakem.id].length, 16);
  // چهار کارت زمین در دست حاکم مشخص‌اند و بقیه آن‌ها را نمی‌بینند
  const hakemView = publicState(room, hakem.id);
  assert.equal(hakemView.groundCardIds.length, 4);
  assert.ok(hakemView.groundCardIds.every((id) =>
    hakemView.hand.some((c) => c.id === id)));
  const other = room.players.find((p) => p.id !== hakem.id);
  assert.deepEqual(publicState(room, other.id).groundCardIds, []);
  applyAction(room, hakem.id, {
    type: "discard",
    cards: room.hands[hakem.id].slice(0, 4).map((c) => c.id),
  });
  assert.equal(room.phase, "mode");
  const suit = room.hands[hakem.id][0].suit;
  applyAction(room, hakem.id, { type: "chooseMode", mode: "normal", suit });
  assert.equal(room.phase, "playing");
  assert.equal(room.turnSeat, first);
  // play out: always first legal card
  let guard = 0;
  while (room.phase === "playing" && guard++ < 100) {
    const p = bySeat(room, room.turnSeat);
    const hand = room.hands[p.id];
    let card;
    if (room.trick.length === 0 && room.tricksWon[0] + room.tricksWon[1] === 0)
      card = hand.find((c) => c.suit === room.trump);
    else if (room.trick.length > 0) {
      const led = room.trick[0].card.suit;
      card = hand.find((c) => c.suit === led) || hand[0];
    } else card = hand[0];
    applyAction(room, p.id, { type: "play", card: card.id });
  }
  assert.equal(room.phase, "handEnd");
  assert.equal(room.lastResult.raw[0] + room.lastResult.raw[1], 165);
  const dealerBefore = room.dealerSeat;
  assert.equal(startNextHand(room, () => 0.1), true);
  assert.equal(room.dealerSeat, (dealerBefore + 1) % 4);
  assert.equal(room.phase, "bidding");
});

test("three opening passes redeal with same dealer", () => {
  const room = room4();
  startGame(room, () => 0.42);
  const dealer = room.dealerSeat;
  for (let i = 0; i < 3; i++) {
    const seat = room.bidding.turnSeat;
    applyAction(room, bySeat(room, seat).id, { type: "bid", kind: "pass" });
  }
  assert.equal(room.phase, "bidding");
  assert.equal(room.dealerSeat, dealer);
  assert.equal(room.bidding.current, null);
});

test("sarshalam ends bidding, ground seen not exchanged", () => {
  const room = room4();
  startGame(room, () => 0.42);
  const seat = room.bidding.turnSeat;
  applyAction(room, bySeat(room, seat).id, { type: "bid", kind: "sarshalam" });
  assert.equal(room.phase, "ground");
  assert.equal(room.hands[bySeat(room, seat).id].length, 12);
  applyAction(room, bySeat(room, seat).id, { type: "ackGround" });
  applyAction(room, bySeat(room, seat).id, { type: "chooseMode", mode: "nares" });
  assert.equal(room.trump, null);
  assert.equal(room.phase, "playing");
});

test("must follow suit; lower bid rejected", () => {
  const room = room4();
  startGame(room, () => 0.42);
  const s0 = room.bidding.turnSeat;
  applyAction(room, bySeat(room, s0).id, { type: "bid", kind: "normal", amount: 130 });
  const s1 = room.bidding.turnSeat;
  assert.throws(
    () => applyAction(room, bySeat(room, s1).id, { type: "bid", kind: "normal", amount: 125 }),
    GameError,
  );
});

test("host adds/removes bots; human takes a bot seat in lobby", () => {
  const room = createRoom("BOTS");
  addOrReconnectPlayer(room, { id: "human-1", name: "نادر" });
  const host = room.players[0];
  applyAction(room, host.id, { type: "addBot", seat: 2 });
  assert.equal(room.players.find((p) => p.seat === 2).isBot, true);
  applyAction(room, host.id, { type: "removeBot", seat: 2 });
  assert.equal(room.players.length, 1);
  applyAction(room, host.id, { type: "fillBots" });
  assert.equal(room.players.length, 4);
  // بازیکن واقعی که بیاید، جای یک بات می‌نشیند
  addOrReconnectPlayer(room, { id: "human-2", name: "دوست" });
  assert.equal(room.players.filter((p) => p.isBot).length, 2);
  assert.equal(room.players.length, 4);
  // غیرسازنده نمی‌تواند بات بیاورد
  assert.throws(
    () => applyAction(room, "human-2", { type: "removeBot", seat: 1 }), GameError);
});

test("bots play a whole game by themselves", () => {
  const room = createRoom("BOTGAME");
  addOrReconnectPlayer(room, { id: "human-1", name: "نادر" });
  applyAction(room, "human-1", { type: "fillBots" });
  room.players[0].isBot = true; // هر چهار صندلی بات برای شبیه‌سازی
  startGame(room, () => 0.42);
  let guard = 0;
  while (room.phase !== "finished" && guard++ < 20000) {
    if (room.phase === "handEnd") { startNextHand(room); continue; }
    const move = botAction(room);
    assert.ok(move, `bot should act in phase ${room.phase}`);
    applyAction(room, move.playerId, move.action);
  }
  assert.equal(room.phase, "finished");
  assert.ok(room.history.length >= 2);
});
