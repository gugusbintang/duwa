#![no_std]
//! Uniform price auction: every filled order gets the same price.
//! Orders and results are practice records. No token is held or moved by this contract.

use core::cmp::Reverse;
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, xdr::ToXdr, Address, Env,
    Map, String, Vec,
};

/// Prices are in US cents.
const MIN_PRICE: u32 = 50;
const MAX_PRICE: u32 = 200;
const PRICE_LEVELS: usize = (MAX_PRICE - MIN_PRICE + 1) as usize;
/// Reference price, and how far from it an auction price may be.
const REFERENCE_PRICE: u32 = 110;
const MAX_DEVIATION: u32 = 5;

const LOWEST_SELL_CARD: u32 = 102;
const LOWEST_BUY_CARD: u32 = 106;
const CARD_VARIANTS: u32 = 13;

/// Orders cannot be cancelled in the last seconds.
const LOCK_SECONDS: u64 = 30;
/// A trial auction closes this long after the player places an order.
const TRIAL_SECONDS: u64 = 120;
/// All orders of a round are stored and settled in one transaction, so their number is capped.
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

/// Every order is for one lot of 100 tokens.
/// In a trial auction, orders whose user is this contract belong to demo traders.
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
    /// Number of matched seller and buyer pairs.
    pub volume: u32,
    /// Ledger in which the round was settled, used to find the proof transaction.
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

/// A private auction between one player and four demo traders.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Trial {
    /// Zero until the player places an order.
    pub closes_at: u64,
    pub side: Side,
    pub reserve: u32,
    pub round: Round,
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
    Trial(Address, u64),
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

#[contractevent]
pub struct TrialSettled {
    #[topic]
    pub user: Address,
    #[topic]
    pub number: u64,
    pub price: u32,
    pub volume: u32,
}

#[contract]
pub struct Auction;

#[contractimpl]
impl Auction {
    /// Round `n` closes at second `n * period + offset`.
    pub fn __constructor(env: Env, period: u64, offset: u64) {
        assert!(period > LOCK_SECONDS && offset < period);
        env.storage()
            .instance()
            .set(&DataKey::Schedule, &(period, offset));
    }

    /// The round that accepts orders now, with the role card of `user`.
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
        check_limit(status.side, status.reserve, limit)?;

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

    /// Anyone can call this after the close. The result is the same whoever calls it.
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
            .unwrap_or(empty_round(&env))
    }

    /// Trial auction `number` of `user`. Trials never mix with the daily rounds.
    pub fn trial(env: Env, user: Address, number: u64) -> Trial {
        let key = DataKey::Trial(user.clone(), number);
        env.storage().persistent().get(&key).unwrap_or_else(|| {
            let (side, reserve) = card(&env, &user, number);
            Trial {
                closes_at: 0,
                side,
                reserve,
                round: empty_round(&env),
            }
        })
    }

    /// Places the player's order together with four demo orders, and starts the clock.
    pub fn place_trial(env: Env, user: Address, number: u64, limit: u32) -> Result<(), Error> {
        user.require_auth();
        let mut trial = Self::trial(env.clone(), user.clone(), number);
        if trial.closes_at != 0 {
            return Err(Error::AlreadyOrdered);
        }
        check_limit(trial.side, trial.reserve, limit)?;

        trial.closes_at = env.ledger().timestamp() + TRIAL_SECONDS;
        let mut add = |user: &Address, side: Side, limit: u32| {
            trial.round.orders.push_back(Order {
                user: user.clone(),
                side,
                limit,
                filled: false,
            });
        };
        add(&user, trial.side, limit);
        let demo = env.current_contract_address();
        for (side, limit) in demo_orders(trial.side) {
            add(&demo, side, limit);
        }
        save(&env, &DataKey::Trial(user, number), &trial);
        Ok(())
    }

    pub fn cancel_trial(env: Env, user: Address, number: u64) -> Result<(), Error> {
        user.require_auth();
        let trial = Self::trial(env.clone(), user.clone(), number);
        if trial.closes_at == 0 {
            return Err(Error::OrderNotFound);
        }
        if env.ledger().timestamp() + LOCK_SECONDS >= trial.closes_at {
            return Err(Error::CancelLocked);
        }
        env.storage()
            .persistent()
            .remove(&DataKey::Trial(user, number));
        Ok(())
    }

    /// Like `settle`, for a trial auction.
    pub fn settle_trial(env: Env, user: Address, number: u64) -> Result<Round, Error> {
        let mut trial = Self::trial(env.clone(), user.clone(), number);
        if trial.closes_at == 0 {
            return Err(Error::OrderNotFound);
        }
        if env.ledger().timestamp() < trial.closes_at {
            return Err(Error::RoundStillOpen);
        }
        if trial.round.outcome != Outcome::Open {
            return Ok(trial.round);
        }

        clear(&mut trial.round);
        trial.round.ledger = env.ledger().sequence();
        save(&env, &DataKey::Trial(user.clone(), number), &trial);
        TrialSettled {
            user,
            number,
            price: trial.round.price,
            volume: trial.round.volume,
        }
        .publish(&env);
        Ok(trial.round)
    }

    /// Answer to "Do you own an asset that is hard to sell?", one per participant.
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

/// The role and its limit are assigned, not chosen by the participant.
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

fn check_limit(side: Side, reserve: u32, limit: u32) -> Result<(), Error> {
    let allowed = match side {
        Side::Sell => reserve..=MAX_PRICE,
        Side::Buy => MIN_PRICE..=reserve,
    };
    if allowed.contains(&limit) {
        Ok(())
    } else {
        Err(Error::BreaksCard)
    }
}

/// Two demo traders on each side. Whatever the player's limit is, at least one pair matches
/// at an accepted price. They lean to the other side so that most cards get filled.
fn demo_orders(player: Side) -> [(Side, u32); 4] {
    match player {
        Side::Sell => [
            (Side::Sell, 106),
            (Side::Sell, 115),
            (Side::Buy, 114),
            (Side::Buy, 113),
        ],
        Side::Buy => [
            (Side::Buy, 114),
            (Side::Buy, 105),
            (Side::Sell, 106),
            (Side::Sell, 107),
        ],
    }
}

fn empty_round(env: &Env) -> Round {
    Round {
        orders: Vec::new(env),
        outcome: Outcome::Open,
        price: 0,
        volume: 0,
        ledger: 0,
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

/// Picks the price with the most volume. Ties go to the best balance, then the closest to the reference.
/// When one side has too many orders, the best price goes first, then the earliest order.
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

    // After this loop, sells[i] and buys[i] hold the number of orders with a better price than level i.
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
