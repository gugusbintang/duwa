import { Keypair } from "@stellar/stellar-sdk";
import { AuctionError, cancelOrder, ensureFunded, getRound, getStatus, placeOrder, proofUrl, sendInterest, settleRound } from "./chain.ts";
import { AUCTION_SECONDS, LOCK_SECONDS, LOT, Outcome, Side, calendarFile, clock, countdown, day, describeOrder, describeRound, money, parsePrice, priceWarning, type Order, type Round, type Status } from "./market.ts";

const REFRESH_MS = 5_000;
const app = document.querySelector<HTMLElement>("#app")!;
const find = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
const now = () => Date.now() / 1000;

/** Akun testnet peserta. Hanya ada di browser ini dan tidak menyimpan uang sungguhan. */
const player = loadPlayer();

function loadPlayer(): Keypair {
  const saved = localStorage.getItem("akun");
  if (saved) return Keypair.fromSecret(saved);
  const created = Keypair.random();
  localStorage.setItem("akun", created.secret());
  return created;
}

const isMine = (order: Order) => order.user === player.publicKey();
const homeUrl = () => location.origin + location.pathname;
const resultUrl = (round: number) => `${homeUrl()}?lelang=${round}`;

let timers: number[] = [];
function every(ms: number, task: () => void) {
  task();
  timers.push(window.setInterval(task, ms));
}

function show(html: string) {
  timers.forEach(clearInterval);
  timers = [];
  app.innerHTML = html;
}

/** Menjalankan aksi tombol sekali saja, dan menampilkan alasan jika gagal. */
async function run(button: HTMLButtonElement, busyLabel: string, action: () => Promise<void>) {
  const label = button.textContent;
  const warning = (button.form ?? app).querySelector("[data-warning]")!;
  warning.textContent = "";
  button.disabled = true;
  button.textContent = busyLabel;
  try {
    await action();
  } catch (error) {
    console.error(error);
    warning.textContent = error instanceof AuctionError ? error.message : "Jaringan sedang bermasalah. Coba lagi sebentar.";
    button.disabled = false;
    button.textContent = label;
  }
}

async function start() {
  try {
    const status = await getStatus(player.publicKey());
    const shared = Number(new URLSearchParams(location.search).get("lelang"));
    const waiting = Number(localStorage.getItem("menunggu"));
    const finished = [shared, waiting].find((round) => Number.isSafeInteger(round) && round > 0 && round < status.round);
    if (finished) return await showResult(status, finished);

    // Akun disiapkan sambil peserta membaca kartunya. Kalau gagal, dicoba lagi saat order dikirim.
    ensureFunded(player.publicKey()).catch(console.warn);
    const round = await getRound(status.round);
    const mine = round.orders.find(isMine);
    if (mine) showWaiting(status, round, mine);
    else showCard(status, round);
  } catch (error) {
    console.error(error);
    show(`<h1>Belum tersambung</h1><p>Jaringan sedang bermasalah.</p><button id="retry">Coba lagi</button>`);
    find("#retry").onclick = start;
  }
}

const schedule = `<p class="countdown" data-countdown></p><p class="muted" data-count></p>`;

/** Memperbarui hitung mundur dan jumlah peserta, lalu pindah ke hasil saat lelang tutup. */
function followRound(status: Status, round: Round) {
  const showCount = ({ orders }: Round) => {
    find("[data-count]").textContent = orders.length ? `${orders.length} peserta sudah memasang order` : "Belum ada peserta lain";
  };
  showCount(round);
  every(1_000, () => {
    if (now() >= status.closesAt) return void closeRound(status);
    find("[data-countdown]").textContent = countdown(status.closesAt, now());
    const cancel = app.querySelector<HTMLButtonElement>("#cancel");
    if (cancel && now() >= status.closesAt - LOCK_SECONDS) cancel.replaceWith("Order terkunci sampai lelang selesai.");
  });
  timers.push(window.setInterval(() => {
    const active = timers;
    getRound(status.round).then((latest) => timers === active && showCount(latest), console.warn);
  }, REFRESH_MS));
}

function closeRound(status: Status) {
  if (localStorage.getItem("menunggu") === String(status.round)) return showResult(status, status.round);
  show(`<h1>Lelang sudah tutup</h1><p>Menyiapkan kartu baru…</p>`);
  timers.push(window.setTimeout(start, REFRESH_MS));
}

function showCard(status: Status, round: Round) {
  const selling = status.side === Side.Sell;
  const limit = money(status.reserve);
  show(`
    <section class="card ${selling ? "sell" : "buy"}">
      <p class="role">Peranmu: ${selling ? "penjual" : "pembeli"}</p>
      <h1>${selling ? `Kamu punya ${LOT} token dan butuh uang.` : `Kamu punya uang dan butuh ${LOT} token.`}</h1>
      <p class="rule">Jangan ${selling ? "jual di bawah" : "beli di atas"} <strong>${limit}</strong> per token.</p>
    </section>
    <form novalidate>
      <label for="price">${selling ? "Harga terendah yang kamu mau" : "Harga tertinggi yang kamu mau"}</label>
      <div class="price"><span>$</span><input id="price" inputmode="decimal" autocomplete="off" placeholder="0,00" aria-describedby="hint warning" /></div>
      <p id="warning" class="warning" data-warning role="alert"></p>
      <button>Pasang</button>
      <p id="hint" class="muted">Semua orang dapat satu harga yang sama, dan harganya tidak pernah lebih buruk dari angkamu. Makin dekat ke ${limit}, makin besar peluang terisi.</p>
    </form>
    ${schedule}
    <p><a href="${resultUrl(status.round - 1)}">Lihat hasil lelang sebelumnya</a></p>`);

  const input = find<HTMLInputElement>("#price");
  const warning = find("[data-warning]");
  const check = () => {
    const message = priceWarning(status, parsePrice(input.value));
    warning.textContent = message ?? "";
    return !message;
  };
  input.onchange = check;
  find<HTMLFormElement>("form").onsubmit = (event) => {
    event.preventDefault();
    if (!check()) return input.focus();
    const price = parsePrice(input.value)!;
    void run(find<HTMLButtonElement>("form button"), "Memasang…", async () => {
      await placeOrder(player, status.round, price);
      localStorage.setItem("menunggu", String(status.round));
      await start();
    });
  };
  followRound(status, round);
}

function showWaiting(status: Status, round: Round, { side, limit }: Order) {
  localStorage.setItem("menunggu", String(status.round));
  const selling = side === Side.Sell;
  show(`
    <section class="card ${selling ? "sell" : "buy"}">
      <p class="role">Ordermu sudah masuk</p>
      <h1>${selling ? "Jual" : "Beli"} ${LOT} token, ${selling ? "paling murah" : "paling mahal"} ${money(limit)}</h1>
      <p class="rule">Kamu boleh menutup halaman ini. Buka lagi setelah ${clock(status.closesAt)} WIB untuk melihat hasilnya.</p>
    </section>
    ${schedule}
    <button id="calendar">Simpan ke kalender</button>
    <p><button id="cancel" class="link">Batalkan order</button></p>
    <p class="warning" data-warning role="alert"></p>`);

  find("#calendar").onclick = () => downloadCalendar(status.closesAt);
  const cancel = find<HTMLButtonElement>("#cancel");
  cancel.onclick = () =>
    run(cancel, "Membatalkan…", async () => {
      await cancelOrder(player, status.round);
      localStorage.removeItem("menunggu");
      await start();
    });
  followRound(status, round);
}

/** Lelang dihitung oleh siapa pun yang pertama membuka hasilnya. Hasilnya sama siapa pun yang memicu. */
async function loadSettled(number: number): Promise<Round> {
  const round = await getRound(number);
  if (round.outcome !== Outcome.Open || !round.orders.length) return round;
  await settleRound(player, number);
  return getRound(number);
}

async function showResult(status: Status, number: number) {
  show(`<h1>Menghitung hasil lelang…</h1><p class="muted">Biasanya kurang dari 20 detik.</p>`);
  let round: Round;
  try {
    round = await loadSettled(number);
  } catch (error) {
    // Jam blockchain bisa tertinggal beberapa detik dari jam HP.
    console.warn(error);
    timers.push(window.setTimeout(() => showResult(status, number), REFRESH_MS));
    return;
  }

  const closedAt = status.closesAt - (status.round - number) * status.period;
  const mine = round.orders.find(isMine);
  const market = describeRound(round);
  const personal = mine && describeOrder(round, mine);
  history.replaceState(null, "", resultUrl(number));
  if (localStorage.getItem("menunggu") === String(number)) localStorage.removeItem("menunggu");

  show(`
    <p class="muted">Lelang ${day(closedAt)}, ${clock(closedAt - AUCTION_SECONDS)} WIB</p>
    ${personal ? `<section class="card ${mine.side === Side.Sell ? "sell" : "buy"}"><p class="role">Hasilmu</p><h1>${personal.title}</h1><p class="rule">${personal.detail}</p></section>` : ""}
    <h2>${market.title}</h2>
    <p>${market.detail}</p>
    <p class="muted">${round.orders.length} peserta<span id="proof"></span></p>
    <button id="share">Bagikan hasil</button>
    <p class="warning" data-warning role="alert"></p>
    <div id="interest"></div>
    <p><a href="${homeUrl()}">Ikut lelang berikutnya</a></p>`);

  const share = find<HTMLButtonElement>("#share");
  share.onclick = () => shareResult(share, `Duwa: ${market.title}. ${market.detail}`, resultUrl(number));
  if (mine && !localStorage.getItem(`minat-${number}`)) askInterest(number);
  if (round.ledger) {
    const url = await proofUrl(number, round.ledger);
    const proof = document.querySelector("#proof");
    if (proof) proof.innerHTML = ` · <a href="${url}" target="_blank" rel="noopener">Bukti transaksi</a>`;
  }
}

function askInterest(round: number) {
  const box = find("#interest");
  box.innerHTML = `
    <form class="interest" novalidate>
      <h2>Punya aset yang susah dijual?</h2>
      <label for="asset">Nama aset</label>
      <input id="asset" maxlength="40" autocomplete="off" />
      <label for="amount">Perkiraan jumlah</label>
      <input id="amount" inputmode="numeric" autocomplete="off" />
      <p class="muted">Jawabanmu tersimpan tanpa nama, tetapi bisa dibaca siapa saja. Jangan tulis data pribadi.</p>
      <p class="warning" data-warning role="alert"></p>
      <button>Kirim</button>
      <button type="button" class="link" id="skip">Lewati</button>
    </form>`;
  const finish = (message: string) => {
    localStorage.setItem(`minat-${round}`, "1");
    box.textContent = message;
  };
  find("#skip").onclick = () => finish("");
  find<HTMLFormElement>("#interest form").onsubmit = (event) => {
    event.preventDefault();
    const asset = find<HTMLInputElement>("#asset").value.trim();
    const amount = Number(find<HTMLInputElement>("#amount").value.replace(/[.\s]/g, ""));
    void run(find<HTMLButtonElement>("#interest form button"), "Mengirim…", async () => {
      if (!asset || !Number.isSafeInteger(amount) || amount <= 0) {
        throw new AuctionError("Isi nama aset dan jumlahnya dengan angka bulat, misalnya 10.000.");
      }
      await sendInterest(player, round, asset, amount);
      finish("Terima kasih, jawabanmu sudah masuk.");
    });
  };
}

async function shareResult(button: HTMLButtonElement, text: string, url: string) {
  try {
    if (navigator.share) return await navigator.share({ text, url });
    await navigator.clipboard.writeText(`${text} ${url}`);
    button.textContent = "Link tersalin";
  } catch (error) {
    // Peserta menutup menu bagikan, bukan kegagalan.
    if ((error as DOMException).name === "AbortError") return;
    find("[data-warning]").textContent = `Salin link ini: ${url}`;
  }
}

function downloadCalendar(closesAt: number) {
  const url = URL.createObjectURL(new Blob([calendarFile(closesAt, homeUrl())], { type: "text/calendar" }));
  Object.assign(document.createElement("a"), { href: url, download: "duwa.ics" }).click();
  URL.revokeObjectURL(url);
}

void start();
