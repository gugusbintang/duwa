import assert from "node:assert/strict";
import { test } from "node:test";
import { Outcome, Side, boardTiles, calendarFile, clock, describeOrder, describeRound, duration, parsePrice, priceWarning, type Order, type Round } from "../src/market.ts";

const order = (side: number, limit: number, filled: boolean, user = "G"): Order => ({ user, side, limit, filled });
const round = (outcome: number, price: number, orders = [order(Side.Sell, 109, true)]): Round => ({ orders, outcome, price, volume: 2, ledger: 1 });

test("reads prices with a dot, a comma or a dollar sign", () => {
  const cases: [string, number | null][] = [["1.09", 109], ["1,1", 110], [" $1.10 ", 110], ["1", 100], ["", null], ["1.095", null], ["-1", null], ["abc", null]];
  for (const [text, expected] of cases) assert.equal(parsePrice(text), expected, text);
});

test("warns about prices that break the card or can never be filled", () => {
  const seller = { side: Side.Sell, reserve: 109 };
  const buyer = { side: Side.Buy, reserve: 109 };
  assert.match(priceWarning(seller, 108)!, /Too low.*\$1\.09/);
  assert.match(priceWarning(buyer, 110)!, /Too high.*\$1\.09/);
  assert.match(priceWarning(seller, 116)!, /can’t be filled.*above \$1\.15/);
  assert.match(priceWarning(buyer, 104)!, /can’t be filled.*below \$1\.05/);
  for (const price of [109, 115]) assert.equal(priceWarning(seller, price), null);
  for (const price of [105, 109]) assert.equal(priceWarning(buyer, price), null);
  assert.ok(priceWarning(buyer, null));
});

test("explains the result of an order", () => {
  const matched = round(Outcome.Matched, 110);
  assert.deepEqual(describeOrder(matched, order(Side.Sell, 108, true)), { title: "Sold 100 tokens at $1.10", detail: "That’s $2 above your limit." });
  assert.deepEqual(describeOrder(matched, order(Side.Buy, 113, true)), { title: "Bought 100 tokens at $1.10", detail: "That’s $3 below your limit." });
  assert.match(describeOrder(matched, order(Side.Buy, 110, true)).detail, /exactly/);
  assert.equal(describeOrder(matched, order(Side.Sell, 113, false)).detail, "Your limit was $1.13 and the price was $1.10.");
  assert.match(describeOrder(matched, order(Side.Sell, 110, false)).detail, /more sellers than buyers/);
});

test("explains the result of an auction", () => {
  assert.deepEqual(describeRound(round(Outcome.Matched, 110), "Today’s price"), { title: "Today’s price: $1.10", detail: "200 tokens matched." });
  assert.match(describeRound(round(Outcome.TooFar, 103), "").detail, /\$1\.03, too far/);
  assert.equal(describeRound(round(Outcome.NoMatch, 0), "").detail, "No buyer and seller agreed on a price.");
  assert.match(describeRound(round(Outcome.Open, 0, []), "").title, /No orders/);
});

test("groups orders on the board and labels every demo trader", () => {
  const tiles = boardTiles(
    round(Outcome.Matched, 110, [
      order(Side.Sell, 108, true, "me"),
      order(Side.Sell, 106, true),
      order(Side.Sell, 106, true),
      order(Side.Sell, 130, false),
      order(Side.Buy, 113, true, "demo"),
      order(Side.Buy, 113, true, "demo"),
    ]),
    "me",
    "demo",
  );
  assert.deepEqual(tiles.map(({ label, limit, count, start, end }) => [label, limit, count, start, end]), [
    ["You", 108, 1, 0, 0],
    ["", 106, 2, 0, 1],
    ["", 115, 1, 0, 0],
    ["Demo trader", 113, 1, 0, 0],
    ["Demo trader", 113, 1, 1, 1],
  ]);
});

test("writes times in the reader's zone and durations", () => {
  const close = Date.UTC(2026, 11, 29, 13, 2) / 1000;
  assert.match(clock(close, "Asia/Jakarta"), /^8:02\sPM GMT\+7$/);
  assert.match(clock(close, "UTC"), /^1:02\sPM UTC$/);
  assert.deepEqual([9_880, 65, 0.2, -3].map(duration), ["2h 44m", "1:05", "0:01", "0:00"]);
  assert.match(calendarFile(close, "https://example.com/"), /DTSTART:20261229T130000Z\r\nDTEND:20261229T130200Z/);
});
