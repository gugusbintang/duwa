// The only place that talks to Stellar testnet.
import { Account, Address, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { Round, Status, Trial } from "./market.ts";

export const CONTRACT_ID: string = import.meta.env?.VITE_CONTRACT_ID ?? "CBSXBCZTACY3GXKUH23NHBE5FR33S7DIVS7HROZP7Y45AYPXJUMZQH7P";
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const EXPLORER_URL = "https://stellar.expert/explorer/testnet";
const FEE = "1000000";
const TX_TIMEOUT_SECONDS = 30;
const MAX_ATTEMPTS = 8;
/** Random up to this long, so that colliding orders do not collide again. */
const RETRY_MS = 6_000;

export const server = new rpc.Server("https://soroban-testnet.stellar.org");

/** In the order of `enum Error` in the contract. */
const CONTRACT_ERRORS = [
  "This auction is closed. Reload the page to join the next one.",
  "The auction hasn’t closed on Stellar yet.",
  "You already placed an order in this auction.",
  "Order not found.",
  "This price breaks the limit on your card.",
  "Orders can’t be cancelled in the last 30 seconds.",
  "This auction is full. Please try again tomorrow.",
  "Enter an asset name (up to 40 letters) and an amount.",
];

/** Refused by the auction rules. The message is ready to show. */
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

/** Reads the contract with a simulation: free, and no account needed. */
async function read(method: string, args: xdr.ScVal[]) {
  const reader = new Account(Keypair.random().publicKey(), "0");
  const result = await server.simulateTransaction(buildCall(reader, method, args));
  if (!rpc.Api.isSimulationSuccess(result) || !result.result) {
    throw toError("error" in result ? result.error : `Simulation of ${method} returned nothing`);
  }
  return scValToNative(result.result.retval);
}

export async function getStatus(user: string): Promise<Status> {
  const { round, closes_at, period, side, reserve } = await read("status", [address(user)]);
  return { round: Number(round), closesAt: Number(closes_at), period: Number(period), side, reserve };
}

export const getRound = (round: number): Promise<Round> => read("get", [u64(round)]);

export async function getTrial(user: string, number: number): Promise<Trial> {
  const { closes_at, side, reserve, round } = await read("trial", [address(user), u64(number)]);
  return { closesAt: Number(closes_at), side, reserve, round };
}

export const getInterests = (round: number): Promise<Record<string, { asset: string; amount: bigint }>> =>
  read("interests", [u64(round)]);

const funded = new Map<string, Promise<void>>();

/** Creates the testnet account if it does not exist. Safe to call many times. */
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
  // Friendbot also refuses when another tab has just created the account.
  if (!response.ok && !(await exists())) throw new Error(`Friendbot answered ${response.status}`);
}

/**
 * All orders of a round share one entry, so two orders in the same second can collide.
 * Safe to repeat: the contract refuses a second order and settles an auction only once.
 */
async function write(keypair: Keypair, method: string, args: xdr.ScVal[]): Promise<void> {
  await ensureFunded(keypair.publicKey());
  let failure = "";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, Math.random() * RETRY_MS));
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
      failure = `Transaction ${hash}: ${result.status}`;
    } else {
      failure = `Transaction ${hash}: ${status}`;
    }
  }
  throw new Error(failure);
}

export const placeOrder = (keypair: Keypair, round: number, limit: number) =>
  write(keypair, "place", [address(keypair.publicKey()), u64(round), u32(limit)]);

export const cancelOrder = (keypair: Keypair, round: number) =>
  write(keypair, "cancel", [address(keypair.publicKey()), u64(round)]);

export const settleRound = (keypair: Keypair, round: number) => write(keypair, "settle", [u64(round)]);

const trialArgs = (user: string, number: number) => [address(user), u64(number)];

export const placeTrial = (keypair: Keypair, number: number, limit: number) =>
  write(keypair, "place_trial", [...trialArgs(keypair.publicKey(), number), u32(limit)]);

export const cancelTrial = (keypair: Keypair, number: number) =>
  write(keypair, "cancel_trial", trialArgs(keypair.publicKey(), number));

export const settleTrial = (keypair: Keypair, user: string, number: number) =>
  write(keypair, "settle_trial", trialArgs(user, number));

export const sendInterest = (keypair: Keypair, round: number, asset: string, amount: number) =>
  write(keypair, "interest", [
    address(keypair.publicKey()),
    u64(round),
    nativeToScVal({ asset, amount }, { type: { asset: ["symbol", "string"], amount: ["symbol", "u64"] } }),
  ]);

/**
 * Link to the transaction that settled the auction. `topics` are the topics of its event.
 * RPC keeps events for 7 days. After that the link goes to the ledger.
 */
export async function proofUrl(ledger: number, ...topics: (string | number)[]): Promise<string> {
  try {
    const { events } = await server.getEvents({
      startLedger: ledger,
      endLedger: ledger + 1,
      filters: [{ type: "contract", contractIds: [CONTRACT_ID] }],
    });
    const settled = events.find((event) => event.topic.slice(1).map((topic) => String(scValToNative(topic))).join() === topics.join());
    if (settled) return `${EXPLORER_URL}/tx/${settled.txHash}`;
  } catch (error) {
    console.warn("The settlement was not found on RPC:", error);
  }
  return `${EXPLORER_URL}/ledger/${ledger}`;
}
