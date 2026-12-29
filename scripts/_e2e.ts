// sementara: peserta uji. argumen: seller buyer (harga sen, dipisah koma) mis. "104,108" "115"
import { Keypair } from "@stellar/stellar-sdk";
import { getStatus, placeOrder, ensureFunded, getRound } from "../src/chain.ts";
const want = [process.argv[2], process.argv[3]].map((s) => (s ? s.split(",").filter(Boolean).map(Number) : []));
const jobs: [Keypair, number][] = [];
let round = 0;
for (const side of [0, 1]) for (const limit of want[side]) for (;;) {
  const k = Keypair.random(); const s = await getStatus(k.publicKey()); round = s.round;
  if (s.side === side && (side ? s.reserve >= limit : s.reserve <= limit)) { jobs.push([k, limit]); break; }
}
await Promise.all(jobs.map(([k]) => ensureFunded(k.publicKey())));
const r = await Promise.allSettled(jobs.map(([k, l]) => placeOrder(k, round, l)));
console.log(round, r.map((x) => x.status === "fulfilled" ? "ok" : String(x.reason)), (await getRound(round)).orders.length, "orders");
