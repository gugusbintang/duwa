// Aturan dan kalimat yang dilihat peserta. Tidak menyentuh jaringan atau halaman.
export const Side = { Sell: 0, Buy: 1 } as const;
export const Outcome = { Open: 0, Matched: 1, NoMatch: 2, TooFar: 3 } as const;

/** Harga dalam sen dolar, waktu dalam detik. */
export type Status = { round: number; closesAt: number; period: number; side: number; reserve: number };
export type Order = { user: string; side: number; limit: number; filled: boolean };
export type Round = { orders: Order[]; outcome: number; price: number; volume: number; ledger: number };
export type Message = { title: string; detail: string };

export const LOT = 100;
export const AUCTION_SECONDS = 120;
export const LOCK_SECONDS = 30;
/** Batas yang diterima kontrak. */
const MIN_PRICE = 50;
const MAX_PRICE = 200;

export const money = (cents: number) => `$${(cents / 100).toFixed(2).replace(".", ",")}`;

/** Menerima "1,09", "1.09", atau "$1,09". Mengembalikan null jika bukan harga. */
export function parsePrice(text: string): number | null {
  const match = /^\$?\s*(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}

/** Peringatan sebelum order dikirim, atau null jika harganya boleh. */
export function priceWarning({ side, reserve }: Status, price: number | null): string | null {
  if (price === null) return "Tulis harga seperti ini: 1,10";
  if (side === Side.Sell && price < reserve) return `Terlalu murah. Kartumu melarang jual di bawah ${money(reserve)}.`;
  if (side === Side.Buy && price > reserve) return `Terlalu mahal. Kartumu melarang beli di atas ${money(reserve)}.`;
  if (price > MAX_PRICE) return `Harga tertinggi yang bisa dipasang ${money(MAX_PRICE)}.`;
  if (price < MIN_PRICE) return `Harga terendah yang bisa dipasang ${money(MIN_PRICE)}.`;
  return null;
}

export function describeRound({ outcome, orders, price, volume }: Round): Message {
  if (!orders.length) return { title: "Tidak ada peserta", detail: "Tidak ada yang memasang order di lelang ini." };
  if (outcome === Outcome.Matched) {
    return { title: `Harga lelang ${money(price)}`, detail: `${volume * LOT} token berpindah tangan, semuanya di harga ini.` };
  }
  const reason =
    outcome === Outcome.TooFar
      ? `Harga yang terbentuk, ${money(price)}, terlalu jauh dari harga wajar.`
      : "Tidak ada penjual dan pembeli yang harganya bertemu.";
  return { title: "Lelang batal", detail: `${reason} Semua titipan sudah kembali.` };
}

export function describeOrder({ outcome, price }: Round, { side, limit, filled }: Order): Message {
  const selling = side === Side.Sell;
  if (filled) {
    // 100 token × selisih dalam sen = selisih dalam dolar.
    const gain = Math.abs(price - limit);
    const detail = selling ? `Kamu dapat $${gain} lebih banyak dari batasmu.` : `Kamu hemat $${gain} dari batasmu.`;
    return {
      title: `${selling ? "Terjual" : "Terbeli"} ${LOT} token di ${money(price)}`,
      detail: gain ? detail : "Pas di harga batasmu.",
    };
  }

  const returned = `${selling ? `${LOT} token` : "Uang"} titipanmu sudah kembali.`;
  if (outcome !== Outcome.Matched) return { title: "Ordermu tidak terisi", detail: returned };
  const withinLimit = selling ? limit <= price : limit >= price;
  const reason = withinLimit
    ? `Harganya cocok, tetapi ${selling ? "penjual lebih banyak daripada pembeli" : "pembeli lebih banyak daripada penjual"}.`
    : `Batasmu ${money(limit)}, harga lelang ${money(price)}.`;
  return { title: "Ordermu tidak terisi", detail: `${reason} ${returned}` };
}

export const clock = (seconds: number) =>
  new Date(seconds * 1000).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });

export const day = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Jakarta" });

export function countdown(closesAt: number, now: number): string {
  const untilStart = closesAt - AUCTION_SECONDS - now;
  return untilStart > 0 ? `Lelang mulai dalam ${duration(untilStart)}` : `Lelang berlangsung, tutup dalam ${duration(Math.max(0, closesAt - now))}`;
}

function duration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours) return `${hours} jam ${minutes} menit`;
  return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

/** File kalender dengan pengingat 10 menit sebelum lelang. */
export function calendarFile(closesAt: number, url: string): string {
  const stamp = (seconds: number) => new Date(seconds * 1000).toISOString().replace(/[-:]|\.\d+/g, "");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Duwa//ID",
    "BEGIN:VEVENT",
    `UID:lelang-${closesAt}@duwa`,
    `DTSTAMP:${stamp(closesAt - AUCTION_SECONDS)}`,
    `DTSTART:${stamp(closesAt - AUCTION_SECONDS)}`,
    `DTEND:${stamp(closesAt)}`,
    "SUMMARY:Duwa",
    `DESCRIPTION:${url}`,
    `URL:${url}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:Lelang mulai 10 menit lagi",
    "TRIGGER:-PT10M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
