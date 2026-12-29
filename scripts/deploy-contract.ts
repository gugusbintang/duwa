// Deploys the contract to testnet with a throwaway account:
//   npm run contract:deploy -- contracts/out/auction.wasm            daily auction, closes at 13:02 UTC
//   npm run contract:deploy -- contracts/out/auction.wasm 300 0      an auction every 5 minutes, for testing
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { Address, Keypair, Networks, Operation, TransactionBuilder, hash, nativeToScVal, rpc, type xdr } from "@stellar/stellar-sdk";
import { ensureFunded, server } from "../src/chain.ts";

const [wasmPath, period = "86400", offset = "46920"] = process.argv.slice(2);
if (!wasmPath) throw new Error("Pass the path of the .wasm file.");

const deployer = Keypair.random();
const wasm = readFileSync(wasmPath);

async function submit(operation: xdr.Operation) {
  const account = await server.getAccount(deployer.publicKey());
  const transaction = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: Networks.TESTNET })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  const prepared = await server.prepareTransaction(transaction);
  prepared.sign(deployer);
  const sent = await server.sendTransaction(prepared);
  const result = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Transaction ${sent.hash}: ${result.status}`);
  return result;
}

await ensureFunded(deployer.publicKey());
await submit(Operation.uploadContractWasm({ wasm }));
const created = await submit(
  Operation.createCustomContract({
    address: Address.fromString(deployer.publicKey()),
    wasmHash: hash(wasm),
    salt: randomBytes(32),
    constructorArgs: [period, offset].map((value) => nativeToScVal(value, { type: "u64" })),
  }),
);
console.log(Address.fromScVal(created.returnValue!).toString());
