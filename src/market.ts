// Rules and texts the player sees. Does not touch the network or the page.
export const Side = { Sell: 0, Buy: 1 } as const;
export const Outcome = { Open: 0, Matched: 1, NoMatch: 2, TooFar: 3 } as const;

/** Prices are in US cents, times in seconds. */
export type Card = { side: number; reserve: number };
export type Status = Card & { round: number; closesAt: number; period: number };
export type Order = { user: string; side: number; limit: number; filled: boolean };
export type Round = { orders: Order[]; outcome: number; price: number; volume: number; ledger: number };
/** `closesAt` is 0 until the player places an order. */
export type Trial = Card & { closesAt: number; round: Round };
export type Message = { title: string; detail: string };

export const LOT = 100;
export const TRIAL_SECONDS = 120;
export const LOCK_SECONDS = 30;
const AUCTION_SECONDS = 120;
/** The contract cancels an auction whose price is outside this range. */
export const LOWEST_PRICE = 105;
export const HIGHEST_PRICE = 115;
const REFERENCE_PRICE = 110;

export const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** Accepts "1.09", "1,09" or "$1.09". Returns null if it is not a price. */
export function parsePrice(text: string): number | null {
  const match = /^\$?\s*(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}

/** Why this price should not be sent, or null if it is fine. */
export function priceWarning({ side, reserve }: Card, price: number | null): string | null {
  if (price === null) return "Enter a price like 1.10";
  if (side === Side.Sell) {
    if (price < reserve) return `Too low. Your card says don’t sell below ${money(reserve)}.`;
    if (price > HIGHEST_PRICE) return `This can’t be filled. The auction price is never above ${money(HIGHEST_PRICE)}.`;
  } else {
    if (price > reserve) return `Too high. Your card says don’t pay more than ${money(reserve)}.`;
    if (price < LOWEST_PRICE) return `This can’t be filled. The auction price is never below ${money(LOWEST_PRICE)}.`;
  }
  return null;
}

/** The result of the whole auction. `label` is "Today’s price" or "Auction price". */
export function describeRound({ outcome, orders, price, volume }: Round, label: string): Message {
  if (!orders.length) return { title: "No orders in this auction", detail: "Nobody placed an order this time." };
  if (outcome === Outcome.Matched) return { title: `${label}: ${money(price)}`, detail: `${volume * LOT} tokens matched.` };
  return {
    title: "No trade this time",
    detail:
      outcome === Outcome.TooFar
        ? `Orders met at ${money(price)}, too far from the ${money(REFERENCE_PRICE)} reference price.`
        : "No buyer and seller agreed on a price.",
  };
}

/** The result of one order in an auction that found a price. */
export function describeOrder({ price }: Round, { side, limit, filled }: Order): Message {
  const selling = side === Side.Sell;
  if (filled) {
    // 100 tokens × difference in cents = difference in dollars.
    const gain = Math.abs(price - limit);
    return {
      title: `${selling ? "Sold" : "Bought"} ${LOT} tokens at ${money(price)}`,
      detail: gain ? `That’s $${gain} ${selling ? "above" : "below"} your limit.` : "That’s exactly your limit.",
    };
  }
  const withinLimit = selling ? limit <= price : limit >= price;
  return {
    title: "Your order wasn’t filled",
    detail: withinLimit
      ? `There were more ${selling ? "sellers than buyers" : "buyers than sellers"} at ${money(price)}.`
      : `Your limit was ${money(limit)} and the price was ${money(price)}.`,
  };
}

/** Orders on the board: one tile for every group with the same side, price and result. */
export type Tile = { side: number; limit: number; count: number; filled: boolean; label: string; start: number; end: number };

/** `start` and `end` are how many orders stand before the tile, on its own row and on the price row. */
export function boardTiles({ orders }: Round, player: string, demo: string): Tile[] {
  const tiles = new Map<string, Tile>();
  for (const { user, side, limit, filled } of orders) {
    const label = user === player ? "You" : user === demo ? "Demo trader" : "";
    // Prices outside the accepted range share the first and last row.
    const row = Math.min(HIGHEST_PRICE, Math.max(LOWEST_PRICE, limit));
    const key = [side, row, filled, label].join();
    const tile = tiles.get(key);
    // Demo traders stay separate, so each of them carries its label.
    if (tile && !label) tile.count++;
    else tiles.set(tile ? `${key},${tiles.size}` : key, { side, limit: row, count: 1, filled, label, start: 0, end: 0 });
  }
  const used = new Map<string, number>();
  const take = (key: string, count: number) => {
    const before = used.get(key) ?? 0;
    used.set(key, before + count);
    return before;
  };
  return [...tiles.values()].map((tile) => ({
    ...tile,
    start: take(`${tile.side},${tile.limit}`, tile.count),
    end: tile.filled ? take(`${tile.side}`, tile.count) : 0,
  }));
}

/** Times follow the time zone of the reader. */
export const clock = (seconds: number, timeZone?: string) =>
  new Date(seconds * 1000).toLocaleTimeString("en", { hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short" });

export const day = (seconds: number, timeZone?: string) =>
  new Date(seconds * 1000).toLocaleDateString("en", { weekday: "short", day: "numeric", month: "short", timeZone });

export function duration(seconds: number): string {
  const left = Math.max(0, Math.ceil(seconds));
  const hours = Math.floor(left / 3600);
  const minutes = Math.floor((left % 3600) / 60);
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}:${String(left % 60).padStart(2, "0")}`;
}

/** Calendar file with a reminder 10 minutes before the auction. */
export function calendarFile(closesAt: number, url: string): string {
  const stamp = (seconds: number) => new Date(seconds * 1000).toISOString().replace(/[-:]|\.\d+/g, "");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Duwa//EN",
    "BEGIN:VEVENT",
    `UID:auction-${closesAt}@duwa`,
    `DTSTAMP:${stamp(closesAt - AUCTION_SECONDS)}`,
    `DTSTART:${stamp(closesAt - AUCTION_SECONDS)}`,
    `DTEND:${stamp(closesAt)}`,
    "SUMMARY:Duwa auction",
    `DESCRIPTION:${url}`,
    `URL:${url}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:The Duwa auction starts in 10 minutes",
    "TRIGGER:-PT10M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
