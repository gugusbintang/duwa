// Pilot report: participants, filled orders and answers from the last 7 daily auctions.
// Trial auctions are stored apart from the daily rounds, so demo traders never show up here.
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
    auction: number,
    participants: round.orders.length,
    filled: round.orders.filter((order) => order.filled).length,
    price: round.price ? money(round.price) : "-",
  })),
);
const filledUsers = new Set(rounds.flatMap(({ round }) => round.orders.filter((order) => order.filled).map((order) => order.user)));
console.log(`Different participants with a filled order: ${filledUsers.size}`);
console.table(rounds.flatMap(({ interests }) => Object.values(interests)));
