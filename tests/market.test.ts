import assert from "node:assert/strict";
import { test } from "node:test";
import { Outcome, Side, calendarFile, countdown, describeOrder, describeRound, parsePrice, priceWarning, type Order, type Round } from "../src/market.ts";

const order = (side: number, limit: number, filled: boolean): Order => ({ user: "G", side, limit, filled });
const round = (outcome: number, price: number, orders = [order(Side.Sell, 109, true)]): Round => ({ orders, outcome, price, volume: 1, ledger: 1 });
const status = { round: 1, closesAt: 0, period: 86_400, reserve: 109 };

test("membaca harga dengan koma, titik, atau tanda dolar", () => {
  const cases: [string, number | null][] = [["1,09", 109], ["1.1", 110], [" $1,10 ", 110], ["1", 100], ["", null], ["1,095", null], ["-1", null], ["abc", null]];
  for (const [text, expected] of cases) assert.equal(parsePrice(text), expected, text);
});

test("memperingatkan harga yang melanggar kartu", () => {
  const seller = { ...status, side: Side.Sell };
  const buyer = { ...status, side: Side.Buy };
  assert.match(priceWarning(seller, 108)!, /Terlalu murah.*\$1,09/);
  assert.match(priceWarning(buyer, 110)!, /Terlalu mahal.*\$1,09/);
  assert.equal(priceWarning(seller, 109), null);
  assert.equal(priceWarning(buyer, 109), null);
  assert.ok(priceWarning(seller, 201) && priceWarning(buyer, 49) && priceWarning(buyer, null));
});

test("menjelaskan hasil peserta", () => {
  const matched = round(Outcome.Matched, 110);
  assert.deepEqual(describeOrder(matched, order(Side.Sell, 109, true)), {
    title: "Terjual 100 token di $1,10",
    detail: "Kamu dapat $1 lebih banyak dari batasmu.",
  });
  assert.match(describeOrder(matched, order(Side.Buy, 113, true)).detail, /hemat \$3/);
  assert.match(describeOrder(matched, order(Side.Buy, 110, true)).detail, /Pas/);
  assert.match(describeOrder(matched, order(Side.Sell, 112, false)).detail, /Batasmu \$1,12, harga lelang \$1,10/);
  assert.match(describeOrder(matched, order(Side.Sell, 110, false)).detail, /penjual lebih banyak/);
});

test("menjelaskan alasan lelang batal", () => {
  assert.match(describeRound(round(Outcome.TooFar, 103)).detail, /\$1,03.*terlalu jauh.*kembali/);
  assert.match(describeRound(round(Outcome.NoMatch, 0)).detail, /Tidak ada penjual dan pembeli/);
  assert.equal(describeRound(round(Outcome.Open, 0, [])).title, "Tidak ada peserta");
});

test("hitung mundur berganti saat lelang mulai", () => {
  assert.equal(countdown(10_000, 0), "Lelang mulai dalam 2 jam 44 menit");
  assert.equal(countdown(1_000, 815), "Lelang mulai dalam 1:05");
  assert.equal(countdown(1_000, 880), "Lelang berlangsung, tutup dalam 2:00");
  assert.equal(countdown(1_000, 1_001), "Lelang berlangsung, tutup dalam 0:00");
});

test("kalender mulai 20.00 WIB", () => {
  const file = calendarFile(Date.UTC(2026, 11, 29, 13, 2) / 1000, "https://contoh.id/");
  assert.match(file, /DTSTART:20261229T130000Z\r\nDTEND:20261229T130200Z/);
});
