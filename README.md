<img src="public/logo.svg" width="96" alt="Duwa logo: a goddess holding a balanced scale">

# Duwa

**Duwa gives thinly traded assets one closing time a day, so buyers and sellers meet at one price instead of pushing it down.**

**Try it: [duwa-brown.vercel.app](https://duwa-brown.vercel.app)**. Click "Try a 2-minute auction". No wallet or sign-up is needed.

**[Watch the one-minute demo](https://drive.google.com/file/d/1j-aoafiGk4FZy0sD0a8VNz2H8af2WGbG/view?usp=sharing)**

[![Demo video: every order meets at one price](docs/video.jpg)](https://drive.google.com/file/d/1j-aoafiGk4FZy0sD0a8VNz2H8af2WGbG/view?usp=sharing)

![Result page: sellers and buyers meet at one price on the auction board](docs/result.jpg)

Duwa runs on Stellar testnet with practice tokens, not real money. The contract records orders and results. It does not hold or move tokens.

## The problem

Some tokenized assets trade so rarely that a large sale pushes its own price down. We simulated selling USDY on Aquarius, a Stellar exchange, on 29 December 2026:

| USDY sold | USDC received per token | Compared with a small sale |
|---|---|---|
| 100 | 1.1553 | baseline |
| 10,000 | 1.1419 | 1.2% less |
| 100,000 | 1.0377 | **10.2% less** |

The problem is real for large sales, not for small ones. Buyers and sellers exist, but they arrive at different times. Duwa gives them one time to meet.

## Who it is for

- **People who hold tokenized assets that rarely trade,** and want to sell a large amount without pushing the price down.
- **Buyers who want those assets,** but find too few sellers at any one moment.
- **Issuers of small or new tokenized assets,** who want to give their holders a regular time to trade.

Duwa does not suit small or urgent sales. In the table above, selling 100 USDY in a pool costs almost nothing and takes seconds.

We have not confirmed demand yet. The daily auction asks participants whether they own an asset that is hard to sell, and `npm run report` shows the answers.

## How it works

1. **Get a role card.** For example: "You have 100 tokens and need cash. Don't sell below $1.08 each."
2. **Place one order.** The limit from your card is already filled in.
3. **Wait for the close.** Orders lock in the last 30 seconds.
4. **Watch the price form.** Sell orders and buy orders meet on the board, and everyone who trades gets the same price.

There are two ways to play:

| | Trial auction | Daily auction |
|---|---|---|
| When | Any time. Closes 2 minutes after you place your order. | Closes every day at 13:02 UTC |
| Other traders | Four demo traders, always labelled "Demo trader" | Real visitors only |
| Counted in the pilot report | No | Yes |

A Soroban smart contract runs both:

- **It picks the price that matches the most tokens.** If several prices tie, it takes the one with the best balance of buyers and sellers, then the one closest to the $1.10 reference.
- **It fills orders in a fair order.** When one side has too many orders, the best price goes first, then the earliest order.
- **It cancels when the price is not reasonable.** If no prices meet, or the price is more than $0.05 from the reference, nobody trades and the page explains why.
- **Anyone can trigger the calculation after the close.** The app does this when someone opens the result. The orders are already final, so the result is the same whoever triggers it.

## Key features

- **A full auction in two minutes,** at any time of day, that always finds a price.
- **No wallet needed:** the app creates a testnet account in your browser.
- **An auction board** that shows the clock and the number of orders before the close, and every order after it.
- **Warnings before you send** a price that breaks your card or can never be filled.
- **A result page you can share,** with a link to the transaction that proves it.
- **Times in your own time zone,** and a calendar reminder without giving an email.
- **Pilot report:** `npm run report` shows participants, filled orders and answers from the last 7 daily auctions.

## Tech stack

| Part | Tools |
|---|---|
| Web app | TypeScript, Vite, `@stellar/stellar-sdk` 17.5 |
| Smart contract | Rust, `soroban-sdk` 30.1 |
| Network | Stellar testnet, Stellar RPC, Friendbot |
| Tests | Node.js test runner, Cargo, GitHub Actions on every push |

There is no backend and no database. The browser talks directly to Stellar, and the contract stores every order and result.

**Next step:** use real testnet tokens, so that orders deposit them and the auction swaps them in one transaction.

## Hackathon requirements

| Item | Where |
|---|---|
| Live app | [duwa-brown.vercel.app](https://duwa-brown.vercel.app) |
| Contract on Stellar testnet | [`CBSXBCZTACY3GXKUH23NHBE5FR33S7DIVS7HROZP7Y45AYPXJUMZQH7P`](https://stellar.expert/explorer/testnet/contract/CBSXBCZTACY3GXKUH23NHBE5FR33S7DIVS7HROZP7Y45AYPXJUMZQH7P) |
| Contract source | [`contracts/auction/src/lib.rs`](contracts/auction/src/lib.rs) |
| Stellar integration | [`src/chain.ts`](src/chain.ts) |
| Example trial auction, with four demo traders | [Result page](https://duwa-brown.vercel.app/?trial=GDM6DBN2N6EYAMO6AOUO6RBF5DM6USTLBFG7TJ6B5477GN33D6AQLOJ6.2) and [its transaction](https://stellar.expert/explorer/testnet/tx/67359c570e14b39bc7acc3ffe149ff2c5617ab2473a12b531d0f44fc93e331b5) |
| License | [MIT](LICENSE) |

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
cd contracts && cargo test     # contract, needs Rust
```
