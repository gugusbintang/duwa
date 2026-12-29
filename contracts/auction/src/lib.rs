#![no_std]
//! Lelang satu harga: semua order yang terisi memakai satu harga yang sama.
//! Token dan dolar di sini hanya untuk latihan, dicatat di kontrak, dan tidak bernilai uang.

use core::cmp::Reverse;
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, xdr::ToXdr, Address, Env,
    Map, String, Vec,
};

/// Harga dalam sen dolar.
const MIN_PRICE: u32 = 50;
const MAX_PRICE: u32 = 200;
const PRICE_LEVELS: usize = (MAX_PRICE - MIN_PRICE + 1) as usize;
/// Harga acuan, dan jarak terjauh yang masih dianggap wajar.
const REFERENCE_PRICE: u32 = 110;
const MAX_DEVIATION: u32 = 5;

const LOWEST_SELL_CARD: u32 = 102;
const LOWEST_BUY_CARD: u32 = 106;
const CARD_VARIANTS: u32 = 13;

/// Order tidak bisa dibatalkan di detik-detik terakhir.
const LOCK_SECONDS: u64 = 30;
/// Semua order satu lelang disimpan dan dihitung dalam satu transaksi, jadi jumlahnya dibatasi.
const MAX_ORDERS: u32 = 200;
const MAX_ASSET_NAME: u32 = 40;

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Side {
    Sell = 0,
    Buy = 1,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Outcome {
    Open = 0,
    Matched = 1,
    NoMatch = 2,
    TooFar = 3,
}

/// Setiap order bernilai satu kartu: 100 token.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub user: Address,
    pub side: Side,
    pub limit: u32,
    pub filled: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Round {
    pub orders: Vec<Order>,
    pub outcome: Outcome,
    pub price: u32,
    /// Jumlah pasangan penjual dan pembeli yang terisi.
    pub volume: u32,
    /// Ledger tempat lelang dihitung, untuk mencari bukti transaksinya.
    pub ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Status {
    pub round: u64,
    pub closes_at: u64,
    pub period: u64,
    pub side: Side,
    pub reserve: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Interest {
    pub asset: String,
    pub amount: u64,
}

#[contracttype]
enum DataKey {
    Schedule,
    Round(u64),
    Interests(u64),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    RoundClosed = 1,
    RoundStillOpen = 2,
    AlreadyOrdered = 3,
    OrderNotFound = 4,
    BreaksCard = 5,
    CancelLocked = 6,
    RoundFull = 7,
    InvalidInterest = 8,
}

#[contractevent]
pub struct Settled {
    #[topic]
    pub round: u64,
    pub price: u32,
    pub volume: u32,
}

#[contract]
pub struct Auction;

#[contractimpl]
impl Auction {
    /// Lelang nomor `n` tutup pada detik `n * period + offset`.
    pub fn __constructor(env: Env, period: u64, offset: u64) {
        assert!(period > LOCK_SECONDS && offset < period);
        env.storage()
            .instance()
            .set(&DataKey::Schedule, &(period, offset));
    }

    /// Lelang yang sedang menerima order, beserta kartu peran untuk `user`.
    pub fn status(env: Env, user: Address) -> Status {
        let (period, offset) = schedule(&env);
        let round = (env.ledger().timestamp() + period - offset) / period;
        let (side, reserve) = card(&env, &user, round);
        Status {
            round,
            closes_at: round * period + offset,
            period,
            side,
            reserve,
        }
    }

    pub fn place(env: Env, user: Address, round: u64, limit: u32) -> Result<(), Error> {
        user.require_auth();
        let status = Self::status(env.clone(), user.clone());
        if status.round != round {
            return Err(Error::RoundClosed);
        }
        let keeps_card = match status.side {
            Side::Sell => (status.reserve..=MAX_PRICE).contains(&limit),
            Side::Buy => (MIN_PRICE..=status.reserve).contains(&limit),
        };
        if !keeps_card {
            return Err(Error::BreaksCard);
        }

        let mut data = Self::get(env.clone(), round);
        if find_order(&data.orders, &user).is_some() {
            return Err(Error::AlreadyOrdered);
        }
        if data.orders.len() >= MAX_ORDERS {
            return Err(Error::RoundFull);
        }
        data.orders.push_back(Order {
            user,
            side: status.side,
            limit,
            filled: false,
        });
        save(&env, &DataKey::Round(round), &data);
        Ok(())
    }

    pub fn cancel(env: Env, user: Address, round: u64) -> Result<(), Error> {
        user.require_auth();
        if env.ledger().timestamp() + LOCK_SECONDS >= closes_at(&env, round) {
            return Err(Error::CancelLocked);
        }
        let mut data = Self::get(env.clone(), round);
        let index = find_order(&data.orders, &user).ok_or(Error::OrderNotFound)?;
        data.orders.remove(index);
        save(&env, &DataKey::Round(round), &data);
        Ok(())
    }

    /// Boleh dipanggil siapa saja setelah lelang tutup. Hasilnya sama siapa pun yang memanggil.
    pub fn settle(env: Env, round: u64) -> Result<Round, Error> {
        if env.ledger().timestamp() < closes_at(&env, round) {
            return Err(Error::RoundStillOpen);
        }
        let mut data = Self::get(env.clone(), round);
        if data.outcome != Outcome::Open {
            return Ok(data);
        }

        clear(&mut data);
        data.ledger = env.ledger().sequence();
        save(&env, &DataKey::Round(round), &data);
        Settled {
            round,
            price: data.price,
            volume: data.volume,
        }
        .publish(&env);
        Ok(data)
    }

    pub fn get(env: Env, round: u64) -> Round {
        env.storage()
            .persistent()
            .get(&DataKey::Round(round))
            .unwrap_or(Round {
                orders: Vec::new(&env),
                outcome: Outcome::Open,
                price: 0,
                volume: 0,
                ledger: 0,
            })
    }

    /// Jawaban "Punya aset yang susah dijual?", satu per peserta lelang.
    pub fn interest(env: Env, user: Address, round: u64, answer: Interest) -> Result<(), Error> {
        user.require_auth();
        if answer.asset.is_empty() || answer.asset.len() > MAX_ASSET_NAME || answer.amount == 0 {
            return Err(Error::InvalidInterest);
        }
        if find_order(&Self::get(env.clone(), round).orders, &user).is_none() {
            return Err(Error::OrderNotFound);
        }
        let mut answers = Self::interests(env.clone(), round);
        answers.set(user, answer);
        save(&env, &DataKey::Interests(round), &answers);
        Ok(())
    }

    pub fn interests(env: Env, round: u64) -> Map<Address, Interest> {
        env.storage()
            .persistent()
            .get(&DataKey::Interests(round))
            .unwrap_or(Map::new(&env))
    }
}

fn schedule(env: &Env) -> (u64, u64) {
    env.storage().instance().get(&DataKey::Schedule).unwrap()
}

fn closes_at(env: &Env, round: u64) -> u64 {
    let (period, offset) = schedule(env);
    round.saturating_mul(period).saturating_add(offset)
}

/// Peran dan batas harga ditentukan sistem, bukan dipilih peserta.
fn card(env: &Env, user: &Address, round: u64) -> (Side, u32) {
    let seed = (user.clone(), round).to_xdr(env);
    let hash = env.crypto().sha256(&seed).to_array();
    let variant = hash[1] as u32 % CARD_VARIANTS;
    if hash[0] % 2 == 0 {
        (Side::Sell, LOWEST_SELL_CARD + variant)
    } else {
        (Side::Buy, LOWEST_BUY_CARD + variant)
    }
}

fn find_order(orders: &Vec<Order>, user: &Address) -> Option<u32> {
    orders
        .iter()
        .position(|order| order.user == *user)
        .map(|index| index as u32)
}

fn save<T: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey, value: &T) {
    let max_ttl = env.storage().max_ttl();
    env.storage().persistent().set(key, value);
    env.storage().persistent().extend_ttl(key, max_ttl, max_ttl);
    env.storage().instance().extend_ttl(max_ttl, max_ttl);
}

/// Memilih harga dengan volume terbesar. Jika seri: yang paling seimbang, lalu yang terdekat ke acuan.
/// Saat satu sisi kelebihan order, harga terbaik didahulukan, lalu yang memasang lebih dulu.
fn clear(data: &mut Round) {
    let mut sells = [0u32; PRICE_LEVELS];
    let mut buys = [0u32; PRICE_LEVELS];
    for order in data.orders.iter() {
        let level = (order.limit - MIN_PRICE) as usize;
        match order.side {
            Side::Sell => sells[level] += 1,
            Side::Buy => buys[level] += 1,
        }
    }

    // Setelah loop ini, sells[i] dan buys[i] berisi jumlah order yang harganya lebih baik dari level i.
    let mut supply = 0;
    let mut demand: u32 = buys.iter().sum();
    let mut best = (0, Reverse(u32::MAX), Reverse(u32::MAX));
    let mut price = 0;
    for level in 0..PRICE_LEVELS {
        let candidate = MIN_PRICE + level as u32;
        let better_sells = supply;
        supply += sells[level];
        let score = (
            supply.min(demand),
            Reverse(supply.abs_diff(demand)),
            Reverse(candidate.abs_diff(REFERENCE_PRICE)),
        );
        if score > best {
            best = score;
            price = candidate;
        }
        demand -= buys[level];
        sells[level] = better_sells;
        buys[level] = demand;
    }

    let volume = best.0;
    if volume == 0 {
        data.outcome = Outcome::NoMatch;
        return;
    }
    data.price = price;
    if price.abs_diff(REFERENCE_PRICE) > MAX_DEVIATION {
        data.outcome = Outcome::TooFar;
        return;
    }

    data.outcome = Outcome::Matched;
    data.volume = volume;
    for (index, mut order) in data.orders.iter().enumerate() {
        let level = (order.limit - MIN_PRICE) as usize;
        let queue = match order.side {
            Side::Sell => &mut sells[level],
            Side::Buy => &mut buys[level],
        };
        order.filled = *queue < volume;
        *queue += 1;
        if order.filled {
            data.orders.set(index as u32, order);
        }
    }
}

#[cfg(test)]
mod test;
