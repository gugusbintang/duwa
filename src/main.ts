import "@fontsource/big-shoulders-display/latin-800.css";
import "@fontsource-variable/public-sans/wght.css";
import "./style.css";
import { Keypair } from "@stellar/stellar-sdk";
import {
  AuctionError, CONTRACT_ID, cancelOrder, cancelTrial, ensureFunded, getRound, getStatus, getTrial,
  placeOrder, placeTrial, proofUrl, sendInterest, settleRound, settleTrial,
} from "./chain.ts";
import {
  HIGHEST_PRICE, LOCK_SECONDS, LOT, LOWEST_PRICE, Outcome, Side, TRIAL_SECONDS, boardTiles, calendarFile, clock,
  day, describeOrder, describeRound, duration, money, parsePrice, priceWarning, type Card, type Order, type Round, type Status,
} from "./market.ts";

const REFRESH_MS = 5_000;
const RESULT_ATTEMPTS = 3;
const RESULT_RETRY_MS = 4_000;
const NETWORK_MESSAGE = "The network isn’t responding. Please try again.";

const main = document.querySelector<HTMLElement>("main")!;
const panel = document.querySelector<HTMLElement>("#panel")!;
const board = document.querySelector<HTMLElement>("#board")!;
const actions = document.querySelector<HTMLElement>("#actions")!;
const extra = document.querySelector<HTMLElement>("#extra")!;
const find = <T extends HTMLElement>(selector: string) => main.querySelector<T>(selector)!;
const now = () => Date.now() / 1000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const explain = (error: unknown) => (error instanceof AuctionError ? error.message : NETWORK_MESSAGE);

const homeUrl = location.origin + location.pathname;
const TRIAL_URL = "?play=trial";
const DAILY_URL = "?play=daily";

/** The player's testnet account. It lives only in this browser and holds no real money. */
const player = loadPlayer();

function loadPlayer(): Keypair {
  const saved = localStorage.getItem("account");
  if (saved) return Keypair.fromSecret(saved);
  const created = Keypair.random();
  localStorage.setItem("account", created.secret());
  return created;
}

/** What the daily auction and a trial auction have in common. */
type Game = {
  isTrial: boolean;
  card: Card;
  /** 0 when the clock has not started. */
  closesAt: number;
  round: Round;
  resultUrl: string;
  priceLabel: string;
  load(): Promise<Round>;
  place(limit: number): Promise<void>;
  cancel(): Promise<void>;
  settle(): Promise<void>;
  proof(ledger: number): Promise<string>;
  /** Called once the player can see the result. */
  finish(): void;
};

async function dailyGame(status: Status, number = status.round): Promise<Game> {
  const closesAt = status.closesAt - (status.round - number) * status.period;
  const load = () => getRound(number);
  return {
    isTrial: false,
    card: status,
    closesAt,
    round: await load(),
    resultUrl: `${homeUrl}?auction=${number}`,
    priceLabel: day(closesAt) === day(now()) ? "Today’s price" : "Auction price",
    load,
    place: async (limit) => {
      await placeOrder(player, number, limit);
      localStorage.setItem("waiting", String(number));
    },
    cancel: async () => {
      await cancelOrder(player, number);
      localStorage.removeItem("waiting");
    },
    settle: () => settleRound(player, number),
    proof: (ledger) => proofUrl(ledger, number),
    finish: () => {
      if (localStorage.getItem("waiting") === String(number)) localStorage.removeItem("waiting");
    },
  };
}

const trialNumber = () => Number(localStorage.getItem("trial") ?? 1);

async function trialGame(user: string, number: number): Promise<Game> {
  const { closesAt, side, reserve, round } = await getTrial(user, number);
  return {
    isTrial: true,
    card: { side, reserve },
    closesAt,
    round,
    resultUrl: `${homeUrl}?trial=${user}.${number}`,
    priceLabel: "Auction price",
    load: async () => (await getTrial(user, number)).round,
    place: (limit) => placeTrial(player, number, limit),
    cancel: () => cancelTrial(player, number),
    settle: () => settleTrial(player, user, number),
    proof: (ledger) => proofUrl(ledger, user, number),
    finish: () => {
      // The next trial gets a new number, and with it a new card.
      if (user === player.publicKey() && number === trialNumber()) localStorage.setItem("trial", String(number + 1));
    },
  };
}

const orderOf = ({ orders }: Round) => orders.find(({ user }) => user === player.publicKey());

async function start() {
  stopTimers();
  actions.innerHTML = extra.innerHTML = "";
  const params = new URLSearchParams(location.search);
  const waiting = localStorage.getItem("waiting");
  const play = params.get("play") ?? (waiting && !params.has("auction") && !params.has("trial") ? "daily" : null);
  const shared = /^(G[A-Z2-7]{55})\.(\d{1,9})$/.exec(params.get("trial") ?? "");
  try {
    if (play === "trial" || shared) {
      showLoading();
      const game = await trialGame(shared?.[1] ?? player.publicKey(), Number(shared?.[2] ?? trialNumber()));
      if (game.closesAt) return openGame(game);
      if (play === "trial") return showCard(game);
    }

    const number = Number(params.get("auction"));
    if (play || number) showLoading();
    else showLanding();
    const status = await getStatus(player.publicKey());
    const finished = [number, play === "daily" ? Number(waiting) : 0].find((round) => Number.isSafeInteger(round) && round > 0 && round < status.round);
    if (finished) return void showResult(await dailyGame(status, finished));

    const game = await dailyGame(status);
    if (play === "daily") return openGame(game);
    showLanding();
    showOpenBoard(game);
  } catch (error) {
    console.error(error);
    if (play || shared || params.has("auction")) {
      showProblem("We couldn’t load the auction.", explain(error), start);
      showBoard({ note: "Not connected to Stellar" });
    } else {
      showBoard({ note: `Today’s auction couldn’t be loaded.<br><button class="link" id="retry">Try again</button>` });
      find("#retry").onclick = start;
    }
  }
}

/** Shows the screen that fits the state of the auction. */
function openGame(game: Game) {
  const mine = orderOf(game.round);
  if (now() >= game.closesAt) void showResult(game);
  else if (mine) showWaiting(game, mine);
  else if (game.isTrial) showLanding();
  else showCard(game);
}

// ---------- Left side: what the player reads and does ----------

/** Runs a button's action once, and shows the reason if it fails. */
async function run(button: HTMLButtonElement, busyLabel: string, action: () => Promise<void>) {
  const label = button.textContent;
  const warning = (button.form ?? main).querySelector("[data-warning]")!;
  warning.textContent = "";
  button.disabled = true;
  button.textContent = busyLabel;
  try {
    await action();
  } catch (error) {
    console.error(error);
    warning.textContent = explain(error);
    button.disabled = false;
    button.textContent = label;
  }
}

function showLoading() {
  panel.innerHTML = `<h1>Loading the auction…</h1><p>Reading it from Stellar.</p>`;
  showBoard({ note: "Loading…" });
}

function showProblem(title: string, detail: string, retry: () => void) {
  panel.innerHTML = `<h1>${title}</h1><p>${detail}</p><button class="button" id="again">Try again</button><p><a href="${homeUrl}">Back to the start</a></p>`;
  find("#again").onclick = retry;
}

function showLanding() {
  // The account is prepared while the visitor reads. If this fails, placing an order tries again.
  ensureFunded(player.publicKey()).catch(console.warn);
  panel.innerHTML = `
    <h1 class="hero">One auction a day. One price for everyone.</h1>
    <p>Assets that rarely trade get one closing time, so buyers and sellers meet at one price instead of pushing it down.</p>
    <a class="button" href="${TRIAL_URL}">Try a 2-minute auction</a>
    <a class="button second" href="${DAILY_URL}">Join today’s auction</a>
    <p class="small">No wallet or sign-up needed.</p>`;
  if (!board.innerHTML) showBoard({ note: "Loading today’s auction…" });
}

function showCard(game: Game) {
  ensureFunded(player.publicKey()).catch(console.warn);
  const { side, reserve } = game.card;
  const selling = side === Side.Sell;
  panel.innerHTML = `
    <section class="card ${selling ? "sell" : "buy"}">
      <p>${selling ? "You’re a seller" : "You’re a buyer"}</p>
      <h1>${selling ? `You have ${LOT} tokens and need cash.` : `You have cash and need ${LOT} tokens.`}</h1>
      <p>${selling ? "Don’t sell below" : "Don’t pay more than"} <strong>${money(reserve)}</strong> each.</p>
    </section>
    <form novalidate>
      <label for="price">${selling ? "Lowest price you’ll accept" : "Highest price you’ll pay"}</label>
      <div class="price"><span>$</span><input id="price" inputmode="decimal" autocomplete="off" value="${money(reserve).slice(1)}" aria-describedby="warning hint" /></div>
      <p id="warning" class="warning" data-warning role="alert"></p>
      <button class="button">Place order</button>
      <p id="hint" class="small">Everyone gets the same price, and it’s never worse than your limit. Staying close to ${money(reserve)} gives you the best chance.</p>
    </form>`;

  const input = find<HTMLInputElement>("#price");
  const warning = find("#warning");
  const check = () => {
    const message = priceWarning(game.card, parsePrice(input.value));
    warning.textContent = message ?? "";
    return !message;
  };
  // Clear while typing, not on blur: a warning that changes during a click moves the button away from it.
  input.oninput = () => {
    warning.textContent = "";
  };
  find<HTMLFormElement>("form").onsubmit = (event) => {
    event.preventDefault();
    if (!check()) return input.focus();
    const limit = parsePrice(input.value)!;
    void run(find<HTMLButtonElement>("form button"), "Placing your order…", async () => {
      await game.place(limit);
      await start();
    });
  };

  if (game.isTrial) {
    showBoard({ left: ["Your auction lasts", duration(TRIAL_SECONDS)], right: ["Demo traders", "4"], note: "The clock starts when<br>you place your order" });
  } else {
    showOpenBoard(game);
  }
}

function showWaiting(game: Game, { side, limit }: Order) {
  const selling = side === Side.Sell;
  panel.innerHTML = `
    <section class="card ${selling ? "sell" : "buy"}">
      <h1>Your order is in.</h1>
      <p>${selling ? "Sell" : "Buy"} ${LOT} tokens for <strong>${money(limit)}</strong> each or ${selling ? "more" : "less"}.</p>
    </section>
    <p>${game.isTrial ? "The price appears here when the clock reaches zero." : `You can close this page. Come back after ${clock(game.closesAt)} to see the result.`}</p>
    ${game.isTrial ? "" : `<button class="button" id="calendar">Add to calendar</button><a class="button second" href="${TRIAL_URL}">Try a 2-minute auction</a>`}
    <p id="cancelling"><button id="cancel" class="link">Cancel order</button></p>
    <p class="warning" data-warning role="alert"></p>`;

  if (!game.isTrial) find("#calendar").onclick = () => downloadCalendar(game.closesAt);
  const cancel = find<HTMLButtonElement>("#cancel");
  cancel.onclick = () =>
    run(cancel, "Cancelling…", async () => {
      await game.cancel();
      history.replaceState(null, "", game.isTrial ? TRIAL_URL : DAILY_URL);
      await start();
    });
  showOpenBoard(game, () => {
    find("#cancelling").innerHTML = "<strong>Orders are locked.</strong>";
  });
}

/** Whoever opens the result first settles the auction. The result is the same for everyone. */
async function loadSettled(game: Game): Promise<Round> {
  const round = await game.load();
  if (round.outcome !== Outcome.Open || !round.orders.length) return round;
  await game.settle();
  return game.load();
}

async function showResult(game: Game) {
  stopTimers();
  panel.innerHTML = `<h1>Finding the price…</h1><p>The auction is closed. This usually takes less than 20 seconds.</p>`;
  showBoard({ left: ["Auction", "Closed"], right: ["Orders", String(game.round.orders.length)], note: "Finding the price…" });

  let round: Round | undefined;
  let failure: unknown;
  for (let attempt = 0; attempt < RESULT_ATTEMPTS && !round; attempt++) {
    // Stellar's clock can be a few seconds behind the clock of this device.
    if (attempt || now() < game.closesAt + 4) await wait(RESULT_RETRY_MS);
    try {
      round = await loadSettled(game);
    } catch (error) {
      console.warn(error);
      failure = error;
    }
  }
  if (!round) {
    const safe = orderOf(game.round) ? " Your order is safe on Stellar." : "";
    showProblem("We couldn’t load the result.", `${explain(failure)}${safe}`, () => void showResult(game));
    return showBoard({ left: ["Auction", "Closed"], note: "The result isn’t loaded yet" });
  }

  const mine = orderOf(round);
  const market = describeRound(round, game.priceLabel);
  const matched = round.outcome === Outcome.Matched;
  const result = mine && matched ? describeOrder(round, mine) : market;
  history.replaceState(null, "", game.resultUrl);
  game.finish();

  panel.innerHTML = `
    <div class="${matched ? "late" : ""}">
      <p class="small">${game.isTrial ? "Trial auction" : "Daily auction"}, ${day(game.closesAt)}, ${clock(game.closesAt)}</p>
      <h1 class="hero">${result.title}</h1>
      <p>${result.detail}</p>
    </div>`;
  actions.innerHTML = `
    <div class="${matched ? "late" : ""}">
      ${round.orders.length ? `<button class="button" id="share">Share result</button>` : ""}
      <a class="button second" href="${TRIAL_URL}">${game.isTrial && mine ? "Play again" : "Try a 2-minute auction"}</a>
      <p class="warning" data-warning role="alert"></p>
      <p class="links"><a href="${DAILY_URL}">Join the ${game.isTrial ? "daily" : "next"} auction</a><span id="proof"></span></p>
    </div>`;
  showBoard({
    left: [game.priceLabel, matched ? money(round.price) : "None"],
    right: ["Tokens matched", String(round.volume * LOT)],
    round,
    note: round.orders.length ? undefined : "No orders in this auction",
  });

  const share = main.querySelector<HTMLButtonElement>("#share");
  if (share) share.onclick = () => shareResult(share, `Duwa ${game.isTrial ? "trial " : ""}auction. ${market.title}. ${market.detail}`, game.resultUrl);
  if (!game.isTrial && mine && !localStorage.getItem(`answered-${game.resultUrl}`)) askInterest(game);
  if (round.ledger) {
    const url = await game.proof(round.ledger);
    const proof = main.querySelector("#proof");
    if (proof) proof.innerHTML = `<a href="${url}" target="_blank" rel="noopener">See the proof on Stellar</a>`;
  }
}

function askInterest(game: Game) {
  extra.innerHTML = `
    <form novalidate>
      <h2>Do you own an asset that’s hard to sell?</h2>
      <p class="small">Your answer has no name on it, but anyone can read it. Don’t write personal data.</p>
      <div class="fields">
        <div><label for="asset">Asset name</label><input id="asset" maxlength="40" autocomplete="off" /></div>
        <div><label for="amount">Rough amount</label><input id="amount" inputmode="numeric" autocomplete="off" /></div>
        <button class="button second">Send answer</button>
      </div>
      <p class="warning" data-warning role="alert"></p>
    </form>`;
  find<HTMLFormElement>("#extra form").onsubmit = (event) => {
    event.preventDefault();
    const asset = find<HTMLInputElement>("#asset").value.trim();
    const amount = Number(find<HTMLInputElement>("#amount").value.replace(/[.,\s]/g, ""));
    void run(find<HTMLButtonElement>("#extra button"), "Sending…", async () => {
      if (!asset || !Number.isSafeInteger(amount) || amount <= 0) {
        throw new AuctionError("Enter an asset name and a whole number, for example 10,000.");
      }
      await sendInterest(player, Number(new URL(game.resultUrl).searchParams.get("auction")), asset, amount);
      localStorage.setItem(`answered-${game.resultUrl}`, "1");
      extra.innerHTML = `<p role="status">Thank you. Your answer is in.</p>`;
    });
  };
}

async function shareResult(button: HTMLButtonElement, text: string, url: string) {
  try {
    if (navigator.share) return await navigator.share({ text, url });
    await navigator.clipboard.writeText(`${text} ${url}`);
    button.textContent = "Link copied";
  } catch (error) {
    // The player closed the share menu. That is not a failure.
    if ((error as DOMException).name === "AbortError") return;
    find("[data-warning]").textContent = `Copy this link: ${url}`;
  }
}

function downloadCalendar(closesAt: number) {
  const url = URL.createObjectURL(new Blob([calendarFile(closesAt, homeUrl)], { type: "text/calendar" }));
  Object.assign(document.createElement("a"), { href: url, download: "duwa.ics" }).click();
  URL.revokeObjectURL(url);
}

// ---------- Right side: the auction board ----------

type Figure = [label: string, value: string];
type Board = { left?: Figure; right?: Figure; note?: string; round?: Round };

let timers: number[] = [];
function stopTimers() {
  timers.forEach(clearInterval);
  timers = [];
}

function showBoard({ left = ["Auction", "–"], right = ["Orders", "–"], note, round }: Board) {
  const rows = Array.from({ length: HIGHEST_PRICE - LOWEST_PRICE + 1 }, (_, index) => HIGHEST_PRICE - index);
  const hit = round?.outcome === Outcome.Matched ? round.price : null;
  board.innerHTML = `
    <div class="figures">${[left, right].map(([label, value]) => `<div><span>${label}</span><strong>${value}</strong></div>`).join("")}</div>
    <div class="sides"><span>Sellers</span><span>Buyers</span></div>
    <div class="ladder" aria-hidden="${!note}">
      ${rows.map((price) => `<div class="rung${price === hit ? " hit" : ""}">${money(price)}</div>`).join("")}
      ${round ? tiles(round) : ""}
      ${note ? `<div class="note"><p>${note}</p></div>` : ""}
    </div>
    ${round?.orders.length ? `<p class="small">${legend(round)}</p>` : ""}`;
}

/** Orders slide in from both sides at their own limit, then the filled ones meet on the price row. */
function tiles(round: Round): string {
  const groups = boardTiles(round, player.publicKey(), CONTRACT_ID);
  const widest = Math.max(2, round.volume, ...groups.map(({ start, count }) => start + count));
  const unit = 38 / widest;
  return groups
    .map(({ side, limit, count, filled, label, start, end }, index) => {
      const style = `--row:${HIGHEST_PRICE - limit};--to:${HIGHEST_PRICE - round.price};--start:${start * unit}%;--end:${end * unit}%;--width:${count * unit}%;--delay:${Math.min(index, 8) * 0.12}s`;
      const text = label || (count * unit > 9 ? count * LOT : "");
      return `<div class="tile ${side === Side.Sell ? "sell" : "buy"} ${filled ? "filled" : "unfilled"}" style="${style}"><span>${text}</span></div>`;
    })
    .join("");
}

function legend({ orders, volume }: Round): string {
  const demo = orders.some(({ user }) => user === CONTRACT_ID) ? " Demo traders are placed by the contract, and only in trial auctions." : "";
  const missed = orders.length - volume * 2;
  return `${volume * 2} orders filled${missed ? `, ${missed} not filled (outlined)` : ""}.${demo}`;
}

/** Board of an auction that still accepts orders. Moves to the result when it closes. */
function showOpenBoard(game: Game, onLock?: () => void) {
  stopTimers();
  const locked = () => now() >= game.closesAt - LOCK_SECONDS;
  // The clock of this device can be a second or two behind Stellar.
  const left = () => duration(Math.min(game.closesAt - now(), game.isTrial ? TRIAL_SECONDS : Infinity));
  let wasLocked: boolean | undefined;
  const draw = () => {
    const count = game.round.orders.length;
    const note = locked()
      ? "Orders are locked.<br>The price is next."
      : count
        ? `Orders appear here<br>when the auction closes${game.isTrial ? "<br><small>4 of them are from demo traders</small>" : ""}`
        : "No orders yet.<br>You can be the first.";
    showBoard({ left: [game.isTrial ? "Closes in" : "Next auction closes in", left()], right: ["Orders in", String(count)], note });
    if (!game.isTrial) board.insertAdjacentHTML("beforeend", `<p class="small">Closes ${day(game.closesAt)}, ${clock(game.closesAt)}, every day at the same time.</p>`);
  };
  const tick = () => {
    if (now() >= game.closesAt) return void closeGame(game);
    if (locked() !== wasLocked) {
      wasLocked = locked();
      draw();
      if (wasLocked) onLock?.();
    }
    board.querySelector("strong")!.textContent = left();
  };
  tick();
  timers.push(window.setInterval(tick, 1_000));
  if (game.isTrial) return;
  const active = timers;
  timers.push(
    window.setInterval(() => {
      game.load().then((latest) => {
        if (timers !== active || latest.orders.length === game.round.orders.length) return;
        game.round = latest;
        draw();
      }, console.warn);
    }, REFRESH_MS),
  );
}

function closeGame(game: Game) {
  if (orderOf(game.round)) return showResult(game);
  // Someone without an order gets the next auction, once Stellar has moved on to it.
  stopTimers();
  showBoard({ left: ["Auction", "Closed"], note: "Opening the next auction…" });
  timers.push(window.setTimeout(start, REFRESH_MS));
}

void start();
