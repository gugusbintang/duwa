// Ringkasan pilot: peserta, order terisi, dan jawaban minat dari 7 lelang terakhir.
import { Keypair } from "@stellar/stellar-sdk";
import { getInterests, getRound, getStatus } from "../src/chain.ts";
import { money } from "../src/market.ts";

const DAYS = 7;
const current = (await getStatus(Keypair.random().publicKey())).round;
const numbers = Array.from({ length: DAYS }, (_, index) => current - DAYS + index);
const rounds = await Promise.all(
  numbers.map(async (number) => ({ number, round: await getRound(number), interests: await getInterests(number) })),
);

console.table(
  rounds.map(({ number, round }) => ({
    lelang: number,
    peserta: round.orders.length,
    terisi: round.orders.filter((order) => order.filled).length,
    harga: round.price ? money(round.price) : "-",
  })),
);
const filledUsers = new Set(rounds.flatMap(({ round }) => round.orders.filter((order) => order.filled).map((order) => order.user)));
console.log(`Peserta berbeda yang ordernya terisi: ${filledUsers.size}`);
console.table(rounds.flatMap(({ interests }) => Object.values(interests)));
