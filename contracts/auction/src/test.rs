use super::*;
use soroban_sdk::testutils::{Address as _, Ledger};

const PERIOD: u64 = 86_400;
/// 20:02 in Jakarta is 13:02 UTC.
const OFFSET: u64 = 46_920;
const ROUND: u64 = 20_000;
const CLOSE: u64 = ROUND * PERIOD + OFFSET;

fn setup(env: &Env) -> AuctionClient<'_> {
    env.mock_all_auths();
    env.ledger().set_timestamp(CLOSE - 3_600);
    AuctionClient::new(env, &env.register(Auction, (PERIOD, OFFSET)))
}

/// Finds a participant who happens to get a matching card.
fn user_with(client: &AuctionClient, side: Side, accepts: impl Fn(u32) -> bool) -> Address {
    loop {
        let user = Address::generate(&client.env);
        let status = client.status(&user);
        if status.side == side && accepts(status.reserve) {
            return user;
        }
    }
}

fn sell(client: &AuctionClient, limit: u32) -> Address {
    let user = user_with(client, Side::Sell, |reserve| reserve <= limit);
    client.place(&user, &ROUND, &limit);
    user
}

fn buy(client: &AuctionClient, limit: u32) -> Address {
    let user = user_with(client, Side::Buy, |reserve| reserve >= limit);
    client.place(&user, &ROUND, &limit);
    user
}

fn settle(client: &AuctionClient) -> Round {
    client.env.ledger().set_timestamp(CLOSE);
    client.settle(&ROUND)
}

fn filled(round: &Round, user: &Address) -> bool {
    round.orders.iter().any(|o| o.user == *user && o.filled)
}

#[test]
fn round_changes_exactly_at_close() {
    let env = Env::default();
    let client = setup(&env);
    let user = Address::generate(&env);

    env.ledger().set_timestamp(CLOSE - 1);
    assert_eq!(client.status(&user).round, ROUND);
    assert_eq!(client.status(&user).closes_at, CLOSE);
    env.ledger().set_timestamp(CLOSE);
    assert_eq!(client.status(&user).round, ROUND + 1);
    assert_eq!(
        client.try_place(&user, &ROUND, &110),
        Err(Ok(Error::RoundClosed))
    );
}

#[test]
fn everyone_filled_pays_one_price_with_most_volume() {
    let env = Env::default();
    let client = setup(&env);
    let cheap = sell(&client, 104);
    let middle = sell(&client, 108);
    let dear = sell(&client, 130);
    let high = buy(&client, 115);
    let low = buy(&client, 109);

    let round = settle(&client);
    assert_eq!(round.outcome, Outcome::Matched);
    // 108 and 109 both fill two pairs. 109 is closer to the reference.
    assert_eq!((round.price, round.volume), (109, 2));
    for user in [&cheap, &middle, &high, &low] {
        assert!(filled(&round, user));
    }
    assert!(!filled(&round, &dear));
}

#[test]
fn crowded_side_prefers_better_price_then_earlier_order() {
    let env = Env::default();
    let client = setup(&env);
    let first = sell(&client, 110);
    let second = sell(&client, 110);
    let better = sell(&client, 105);
    buy(&client, 110);
    buy(&client, 112);

    let round = settle(&client);
    assert_eq!((round.price, round.volume), (110, 2));
    assert!(filled(&round, &better));
    assert!(filled(&round, &first));
    assert!(!filled(&round, &second));
}

#[test]
fn cancels_without_match_or_when_price_is_too_far() {
    let env = Env::default();
    let client = setup(&env);
    sell(&client, 114);
    buy(&client, 106);
    let round = settle(&client);
    assert_eq!((round.outcome, round.volume), (Outcome::NoMatch, 0));

    let env = Env::default();
    let client = setup(&env);
    let seller = sell(&client, 102);
    buy(&client, 103);
    let round = settle(&client);
    assert_eq!((round.outcome, round.price), (Outcome::TooFar, 103));
    assert!(!filled(&round, &seller));
}

#[test]
fn rejects_duplicate_order_and_price_that_breaks_card() {
    let env = Env::default();
    let client = setup(&env);
    let seller = sell(&client, 110);
    assert_eq!(
        client.try_place(&seller, &ROUND, &112),
        Err(Ok(Error::AlreadyOrdered))
    );

    let seller = user_with(&client, Side::Sell, |_| true);
    let buyer = user_with(&client, Side::Buy, |_| true);
    let below = client.status(&seller).reserve - 1;
    let above = client.status(&buyer).reserve + 1;
    for (user, limit) in [
        (&seller, below),
        (&seller, 201),
        (&buyer, above),
        (&buyer, 49),
    ] {
        assert_eq!(
            client.try_place(user, &ROUND, &limit),
            Err(Ok(Error::BreaksCard))
        );
    }
}

#[test]
fn cancel_locks_in_last_30_seconds() {
    let env = Env::default();
    let client = setup(&env);
    let early = sell(&client, 110);
    let late = sell(&client, 110);

    env.ledger().set_timestamp(CLOSE - 31);
    client.cancel(&early, &ROUND);
    assert_eq!(client.get(&ROUND).orders.len(), 1);
    assert_eq!(
        client.try_cancel(&early, &ROUND),
        Err(Ok(Error::OrderNotFound))
    );
    env.ledger().set_timestamp(CLOSE - 30);
    assert_eq!(
        client.try_cancel(&late, &ROUND),
        Err(Ok(Error::CancelLocked))
    );
}

#[test]
fn settles_only_after_close_and_only_once() {
    let env = Env::default();
    let client = setup(&env);
    sell(&client, 110);
    buy(&client, 110);

    assert_eq!(client.try_settle(&ROUND), Err(Ok(Error::RoundStillOpen)));
    let round = settle(&client);
    env.ledger().set_sequence_number(round.ledger + 10);
    assert_eq!(client.settle(&ROUND), round);
}

#[test]
fn stores_interest_only_from_participants() {
    let env = Env::default();
    let client = setup(&env);
    let user = sell(&client, 110);
    let answer = Interest {
        asset: String::from_str(&env, "USDY"),
        amount: 10_000,
    };

    client.interest(&user, &ROUND, &answer);
    assert_eq!(
        client.interests(&ROUND).get(user.clone()),
        Some(answer.clone())
    );
    assert_eq!(
        client.try_interest(&Address::generate(&env), &ROUND, &answer),
        Err(Ok(Error::OrderNotFound))
    );
    let empty = Interest {
        amount: 0,
        ..answer
    };
    assert_eq!(
        client.try_interest(&user, &ROUND, &empty),
        Err(Ok(Error::InvalidInterest))
    );
}

#[test]
fn full_round_settles_in_one_transaction() {
    let env = Env::default();
    let client = setup(&env);
    env.cost_estimate().budget().reset_unlimited();
    for index in 0..MAX_ORDERS {
        if index % 2 == 0 {
            sell(&client, 110);
        } else {
            buy(&client, 110);
        }
    }
    let extra = user_with(&client, Side::Sell, |reserve| reserve <= 110);
    assert_eq!(
        client.try_place(&extra, &ROUND, &110),
        Err(Ok(Error::RoundFull))
    );

    env.ledger().set_timestamp(CLOSE);
    env.cost_estimate().budget().reset_default();
    assert_eq!(client.settle(&ROUND).volume, MAX_ORDERS / 2);
}

/// Plays one trial auction and returns the settled round.
fn play_trial(client: &AuctionClient, user: &Address, limit: u32) -> Round {
    client.place_trial(user, &1, &limit);
    let closes_at = client.trial(user, &1).closes_at;
    client.env.ledger().set_timestamp(closes_at);
    client.settle_trial(user, &1)
}

fn trial_user(client: &AuctionClient, side: Side, reserve: u32) -> Address {
    loop {
        let user = Address::generate(&client.env);
        let trial = client.trial(&user, &1);
        if (trial.side, trial.reserve) == (side, reserve) {
            return user;
        }
    }
}

#[test]
fn trial_finds_a_price_for_every_card_and_extreme_limit() {
    let env = Env::default();
    let client = setup(&env);
    env.cost_estimate().budget().reset_unlimited();
    for (side, lowest, extreme, unfilled) in [
        (Side::Sell, LOWEST_SELL_CARD, MAX_PRICE, 114),
        (Side::Buy, LOWEST_BUY_CARD, MIN_PRICE, 106),
    ] {
        for reserve in lowest..lowest + CARD_VARIANTS {
            for limit in [reserve, extreme] {
                let user = trial_user(&client, side, reserve);
                let round = play_trial(&client, &user, limit);
                assert_eq!(round.outcome, Outcome::Matched);
                assert!(round.volume >= 1);
                assert_eq!(
                    filled(&round, &user),
                    limit == reserve && reserve != unfilled
                );
            }
        }
    }
}

#[test]
fn trial_has_four_demo_traders_and_stays_out_of_the_daily_round() {
    let env = Env::default();
    let client = setup(&env);
    let user = trial_user(&client, Side::Sell, 108);
    let round = play_trial(&client, &user, 108);

    assert_eq!((round.price, round.volume), (110, 2));
    let demo = round.orders.iter().filter(|o| o.user == client.address);
    assert_eq!((demo.count(), round.orders.len()), (4, 5));
    assert_eq!(client.get(&ROUND).orders.len(), 0);
    assert_eq!(client.settle_trial(&user, &1), round);
}

#[test]
fn trial_follows_the_same_rules_as_the_daily_auction() {
    let env = Env::default();
    let client = setup(&env);
    let user = trial_user(&client, Side::Sell, 108);
    let start = env.ledger().timestamp();

    assert_eq!(
        client.try_place_trial(&user, &1, &107),
        Err(Ok(Error::BreaksCard))
    );
    assert_eq!(
        client.try_settle_trial(&user, &1),
        Err(Ok(Error::OrderNotFound))
    );
    client.place_trial(&user, &1, &108);
    assert_eq!(client.trial(&user, &1).closes_at, start + 120);
    assert_eq!(
        client.try_place_trial(&user, &1, &108),
        Err(Ok(Error::AlreadyOrdered))
    );
    assert_eq!(
        client.try_settle_trial(&user, &1),
        Err(Ok(Error::RoundStillOpen))
    );

    client.cancel_trial(&user, &1);
    assert_eq!(client.trial(&user, &1).closes_at, 0);
    client.place_trial(&user, &1, &108);
    env.ledger().set_timestamp(start + 90);
    assert_eq!(
        client.try_cancel_trial(&user, &1),
        Err(Ok(Error::CancelLocked))
    );
}
