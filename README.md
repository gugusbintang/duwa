# Duwa

**A daily two-minute auction where everyone gets the same fair price.**

**Try it: [duwa-brown.vercel.app](https://duwa-brown.vercel.app)**

<p>
  <img src="docs/card.jpg" width="280" alt="Role card: you have 100 tokens and need cash, do not sell below $1.13 per token" />
  <img src="docs/result.jpg" width="280" alt="Result: bought 100 tokens at $1.10, saving $2 against the limit" />
</p>

The app is in Indonesian. Every token in it is a practice token on Stellar testnet, not real money.

## The problem

Some tokenized assets trade so rarely that a large sale pushes its own price down. We simulated selling USDY on Aquarius, a Stellar exchange, on 29 December 2026:

| USDY sold | USDC received per token | Compared with a small sale |
|---|---|---|
| 100 | 1.1553 | baseline |
| 10,000 | 1.1419 | 1.2% less |
| 100,000 | 1.0377 | **10.2% less** |

Buyers and sellers exist, but they arrive at different times. Duwa brings them together once a day, so they can trade with each other at one price.

## How it works

1. **Open the link.** You get a role card, such as "You have 100 tokens and need cash. Do not sell below $1.13."
2. **Enter one number.** This is your limit price. You can place it any time before the auction closes.
3. **Wait for the auction.** It runs from 20:00 to 20:02 Jakarta time (WIB).
4. **See your result.** Everyone who trades gets the same price, and it is never worse than their limit.

A Soroban smart contract runs the auction:

- **It picks the price that trades the most tokens.** If several prices tie, it takes the one with the best balance of buyers and sellers, then the one closest to the $1.10 reference.
- **It fills orders in a fair order.** When one side has too many orders, the best price goes first, then the earliest order.
- **It cancels when the price is not reasonable.** If no prices meet, or the price is more than $0.05 from the reference, nobody trades and the page explains why.
- **Anyone can trigger the calculation after closing.** The app does this when someone opens the result. The orders are already final, so the result is the same whoever triggers it.

## Key features

- **No wallet needed:** the app creates a testnet account in your browser. You never see a key.
- **One field, one button:** a price that breaks your card gets a warning before it is sent.
- **Live countdown and number of participants.**
- **Cancel any time** until the last 30 seconds.
- **Calendar reminder** without giving an email or phone number.
- **Result page you can share,** with a link to the transaction that proves it.
- **One question after each auction:** "Do you own an asset that is hard to sell?" Answers have no name attached and are stored on the public testnet.
- **Pilot report:** `npm run report` shows participants, filled orders and answers from the last 7 auctions.

## Tech stack

| Part | Tools |
|---|---|
| Web app | TypeScript, Vite, `@stellar/stellar-sdk` 17.5 |
| Smart contract | Rust, `soroban-sdk` 30.1 |
| Network | Stellar testnet, Stellar RPC, Friendbot |
| Tests | Node.js test runner, Cargo, GitHub Actions |

There is no backend and no database. The browser talks directly to Stellar, and the contract stores every order and result.

## Hackathon requirements

| Item | Where |
|---|---|
| Live app | [duwa-brown.vercel.app](https://duwa-brown.vercel.app) |
| Contract on Stellar testnet | [`CBVFNJG3FCYWGINIBBVG74QBON3LBKDNJU2VRCA72OAUDHWEKCTOWUPG`](https://stellar.expert/explorer/testnet/contract/CBVFNJG3FCYWGINIBBVG74QBON3LBKDNJU2VRCA72OAUDHWEKCTOWUPG) |
| Contract source | [`contracts/auction/src/lib.rs`](contracts/auction/src/lib.rs) |
| Stellar integration | [`src/chain.ts`](src/chain.ts) |
| Example auction transaction | [4 participants, 200 tokens traded at $1.10](https://stellar.expert/explorer/testnet/tx/593438bffc00a8dd8cf5e785da8dd81752b3c2886e828059decdfe5d0dc95fd1) |

**Run it.** You need [Node.js](https://nodejs.org) 22.18 or newer.

```bash
git clone https://github.com/gugusbintang/duwa.git
cd duwa
npm install
npm run dev
```

Open http://localhost:5173. No keys or accounts are needed.

**Test it.**

```bash
npm test                        # app rules
cd contracts && cargo test   # contract, needs Rust
```

**Try a full auction in five minutes.** The daily auction closes once a day, so there is also a test contract that closes every 5 minutes. Create a file named `.env.local` with this line, then restart `npm run dev`:

```text
VITE_CONTRACT_ID=CDMKPJHCJU4Q6NTQ3ASJ3C5YTDOHYYL4RZQCJU7BLM7TTTXMOMCZQAYK
```
