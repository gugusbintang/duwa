// Satu-satunya tempat yang berbicara dengan Stellar testnet.
import { Account, Address, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { Round, Status } from "./market.ts";

export const CONTRACT_ID: string = import.meta.env?.VITE_CONTRACT_ID ?? "CBVFNJG3FCYWGINIBBVG74QBON3LBKDNJU2VRCA72OAUDHWEKCTOWUPG";
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const EXPLORER_URL = "https://stellar.expert/explorer/testnet";
const FEE = "1000000";
const TX_TIMEOUT_SECONDS = 30;
const MAX_ATTEMPTS = 4;
const RETRY_MS = 2_000;

export const server = new rpc.Server("https://soroban-testnet.stellar.org");

/** Urutannya mengikuti `enum Error` di kontrak. */
const CONTRACT_ERRORS = [
  "Lelang ini sudah tutup. Muat ulang halaman untuk ikut lelang berikutnya.",
  "Lelang belum tutup.",
  "Kamu sudah memasang order di lelang ini.",
  "Order tidak ditemukan.",
  "Harga ini melanggar batas kartumu.",
  "Order tidak bisa dibatalkan di 30 detik terakhir.",
  "Lelang ini sudah penuh. Coba lagi besok.",
  "Isi nama aset (paling panjang 40 huruf) dan jumlahnya.",
];

/** Penolakan dari aturan lelang, dengan pesan yang siap ditampilkan. */
export class AuctionError extends Error {}

const u64 = (value: number) => nativeToScVal(value, { type: "u64" });
const u32 = (value: number) => nativeToScVal(value, { type: "u32" });
const address = (value: string) => new Address(value).toScVal();

function buildCall(source: Account, method: string, args: xdr.ScVal[]) {
  return new TransactionBuilder(source, { fee: FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(CONTRACT_ID).call(method, ...args))
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();
}

function toError(message: string): Error {
  const code = /Error\(Contract, #(\d+)\)/.exec(message)?.[1];
  const known = code && CONTRACT_ERRORS[Number(code) - 1];
  return known ? new AuctionError(known) : new Error(message);
}

/** Membaca kontrak lewat simulasi: gratis dan tidak butuh akun. */
async function read(method: string, args: xdr.ScVal[]) {
  const reader = new Account(Keypair.random().publicKey(), "0");
  const result = await server.simulateTransaction(buildCall(reader, method, args));
  if (!rpc.Api.isSimulationSuccess(result) || !result.result) {
    throw toError("error" in result ? result.error : `Simulasi ${method} tanpa hasil`);
  }
  return scValToNative(result.result.retval);
}

export async function getStatus(user: string): Promise<Status> {
  const { round, closes_at, period, side, reserve } = await read("status", [address(user)]);
  return { round: Number(round), closesAt: Number(closes_at), period: Number(period), side, reserve };
}

export const getRound = (round: number): Promise<Round> => read("get", [u64(round)]);

export const getInterests = (round: number): Promise<Record<string, { asset: string; amount: bigint }>> =>
  read("interests", [u64(round)]);

const funded = new Map<string, Promise<void>>();

/** Membuat akun testnet jika belum ada. Aman dipanggil berkali-kali. */
export function ensureFunded(user: string): Promise<void> {
  let work = funded.get(user);
  if (!work) {
    work = fund(user).catch((error: unknown) => {
      funded.delete(user);
      throw error;
    });
    funded.set(user, work);
  }
  return work;
}

async function fund(user: string): Promise<void> {
  const exists = () => server.getAccount(user).then(() => true, () => false);
  if (await exists()) return;
  const response = await fetch(`${FRIENDBOT_URL}?addr=${user}`);
  // Friendbot juga menolak kalau akunnya baru saja dibuat dari tab lain.
  if (!response.ok && !(await exists())) throw new Error(`Friendbot menjawab ${response.status}`);
}

/**
 * Semua order satu lelang ada di satu data, jadi dua order di detik yang sama bisa bertabrakan.
 * Aman diulang: kontrak menolak order ganda dan hanya menghitung lelang sekali.
 */
async function write(keypair: Keypair, method: string, args: xdr.ScVal[]): Promise<void> {
  await ensureFunded(keypair.publicKey());
  let failure = "";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    const account = await server.getAccount(keypair.publicKey());
    const call = buildCall(account, method, args);
    const simulation = await server.simulateTransaction(call);
    if (rpc.Api.isSimulationError(simulation)) throw toError(simulation.error);

    const transaction = rpc.assembleTransaction(call, simulation).build();
    transaction.sign(keypair);
    const { hash, status } = await server.sendTransaction(transaction);
    if (status === "PENDING") {
      const result = await server.pollTransaction(hash, { attempts: TX_TIMEOUT_SECONDS });
      if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) return;
      failure = `Transaksi ${hash}: ${result.status}`;
    } else {
      failure = `Transaksi ${hash}: ${status}`;
    }
  }
  throw new Error(failure);
}

export const placeOrder = (keypair: Keypair, round: number, limit: number) =>
  write(keypair, "place", [address(keypair.publicKey()), u64(round), u32(limit)]);

export const cancelOrder = (keypair: Keypair, round: number) =>
  write(keypair, "cancel", [address(keypair.publicKey()), u64(round)]);

export const settleRound = (keypair: Keypair, round: number) => write(keypair, "settle", [u64(round)]);

export const sendInterest = (keypair: Keypair, round: number, asset: string, amount: number) =>
  write(keypair, "interest", [
    address(keypair.publicKey()),
    u64(round),
    nativeToScVal({ asset, amount }, { type: { asset: ["symbol", "string"], amount: ["symbol", "u64"] } }),
  ]);

/** Link transaksi yang menghitung lelang. RPC hanya menyimpan 7 hari, setelah itu link mengarah ke ledger-nya. */
export async function proofUrl(round: number, ledger: number): Promise<string> {
  try {
    const { events } = await server.getEvents({
      startLedger: ledger,
      endLedger: ledger + 1,
      filters: [{ type: "contract", contractIds: [CONTRACT_ID] }],
    });
    const settled = events.find((event) => Number(scValToNative(event.topic[1])) === round);
    if (settled) return `${EXPLORER_URL}/tx/${settled.txHash}`;
  } catch (error) {
    console.warn("Transaksi lelang tidak ditemukan di RPC:", error);
  }
  return `${EXPLORER_URL}/ledger/${ledger}`;
}
