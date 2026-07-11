#![cfg(test)]

use super::*;
use soroban_sdk::testutils::{Address as _, Events as _, Ledger};
use soroban_sdk::{map, token, vec, Address, Env, IntoVal, Map, String, Symbol, Val};

const DAY: u64 = 86_400;

struct Setup {
    env: Env,
    client: CrowdfundClient<'static>,
    token: token::Client<'static>,
    owner: Address,
    alice: Address,
    bob: Address,
    deadline: u64,
}

/// Campaign with a 100 XLM goal, closing in 7 days. Alice and Bob start with 500 XLM each.
fn setup(goal: i128) -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.timestamp = 1_700_000_000);

    let owner = Address::generate(&env);
    let alice = Address::generate(&env);
    let bob = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(owner.clone());
    let token = token::Client::new(&env, &sac.address());
    let minter = token::StellarAssetClient::new(&env, &sac.address());
    minter.mint(&alice, &xlm(500));
    minter.mint(&bob, &xlm(500));

    let deadline = env.ledger().timestamp() + 7 * DAY;
    let contract_id = env.register(Crowdfund, ());
    let client = CrowdfundClient::new(&env, &contract_id);
    client.initialize(
        &owner,
        &sac.address(),
        &String::from_str(&env, "Open Source Fund"),
        &goal,
        &deadline,
    );

    Setup {
        env,
        client,
        token,
        owner,
        alice,
        bob,
        deadline,
    }
}

/// XLM amount as stroops.
fn xlm(n: i128) -> i128 {
    n * 10_000_000
}

#[test]
fn initialize_sets_campaign_state() {
    let s = setup(xlm(100));
    let state = s.client.get_state();

    assert_eq!(state.goal, xlm(100));
    assert_eq!(state.total_raised, 0);
    assert_eq!(state.contributor_count, 0);
    assert_eq!(state.owner, s.owner);
    assert_eq!(state.deadline, s.deadline);
    assert!(!state.goal_reached);
    assert!(!state.ended);
    assert!(!state.withdrawn);
}

#[test]
fn initialize_is_only_allowed_once() {
    let s = setup(xlm(100));
    let err = s.client.try_initialize(
        &s.owner,
        &s.token.address,
        &String::from_str(&s.env, "Second campaign"),
        &xlm(10),
        &(s.deadline + DAY),
    );
    assert_eq!(err, Err(Ok(Error::AlreadyInitialized)));
}

#[test]
fn contribute_moves_tokens_and_accumulates() {
    let s = setup(xlm(100));

    assert_eq!(s.client.contribute(&s.alice, &xlm(30)), xlm(30));
    assert_eq!(s.client.contribute(&s.bob, &xlm(20)), xlm(50));
    // A second contribution from Alice adds to her existing balance.
    assert_eq!(s.client.contribute(&s.alice, &xlm(10)), xlm(60));

    let state = s.client.get_state();
    assert_eq!(state.total_raised, xlm(60));
    assert_eq!(state.contributor_count, 2, "alice counted once, not twice");
    assert!(!state.goal_reached);

    assert_eq!(s.client.get_contribution(&s.alice), xlm(40));
    assert_eq!(s.client.get_contribution(&s.bob), xlm(20));

    // The money really left their accounts and sits in the contract.
    assert_eq!(s.token.balance(&s.alice), xlm(460));
    assert_eq!(s.token.balance(&s.bob), xlm(480));
    assert_eq!(s.token.balance(&s.client.address), xlm(60));
}

#[test]
fn contribute_rejects_non_positive_amounts() {
    let s = setup(xlm(100));
    assert_eq!(
        s.client.try_contribute(&s.alice, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        s.client.try_contribute(&s.alice, &-xlm(5)),
        Err(Ok(Error::InvalidAmount))
    );
}

#[test]
fn contribute_is_rejected_after_the_deadline() {
    let s = setup(xlm(100));
    s.env.ledger().with_mut(|li| li.timestamp = s.deadline);

    assert_eq!(
        s.client.try_contribute(&s.alice, &xlm(10)),
        Err(Ok(Error::CampaignEnded))
    );
    assert!(s.client.get_state().ended);
}

#[test]
fn goal_reached_flips_once_the_target_is_crossed() {
    let s = setup(xlm(50));

    s.client.contribute(&s.alice, &xlm(20));
    assert!(!s.client.get_state().goal_reached);

    s.client.contribute(&s.bob, &xlm(30));
    assert!(s.client.get_state().goal_reached);
}

#[test]
fn owner_withdraws_a_successful_campaign() {
    let s = setup(xlm(50));
    s.client.contribute(&s.alice, &xlm(30));
    s.client.contribute(&s.bob, &xlm(25));

    s.env.ledger().with_mut(|li| li.timestamp = s.deadline);
    assert_eq!(s.client.withdraw(), xlm(55));

    assert!(s.client.get_state().withdrawn);
    assert_eq!(s.token.balance(&s.owner), xlm(55));
    assert_eq!(s.token.balance(&s.client.address), 0);
}

#[test]
fn withdraw_is_blocked_before_the_deadline() {
    let s = setup(xlm(50));
    s.client.contribute(&s.alice, &xlm(60));

    assert_eq!(s.client.try_withdraw(), Err(Ok(Error::CampaignStillActive)));
}

#[test]
fn withdraw_is_blocked_when_the_goal_was_missed() {
    let s = setup(xlm(100));
    s.client.contribute(&s.alice, &xlm(10));

    s.env.ledger().with_mut(|li| li.timestamp = s.deadline);
    assert_eq!(s.client.try_withdraw(), Err(Ok(Error::GoalNotReached)));
}

#[test]
fn withdraw_cannot_be_replayed() {
    let s = setup(xlm(50));
    s.client.contribute(&s.alice, &xlm(50));
    s.env.ledger().with_mut(|li| li.timestamp = s.deadline);

    s.client.withdraw();
    assert_eq!(s.client.try_withdraw(), Err(Ok(Error::AlreadyWithdrawn)));
}

#[test]
fn contributors_refund_a_failed_campaign() {
    let s = setup(xlm(100));
    s.client.contribute(&s.alice, &xlm(30));
    s.client.contribute(&s.bob, &xlm(20));

    s.env.ledger().with_mut(|li| li.timestamp = s.deadline);

    assert_eq!(s.client.refund(&s.alice), xlm(30));
    assert_eq!(s.token.balance(&s.alice), xlm(500), "alice made whole");
    assert_eq!(s.client.get_contribution(&s.alice), 0);

    // Refunding twice takes nothing more.
    assert_eq!(
        s.client.try_refund(&s.alice),
        Err(Ok(Error::NothingToRefund))
    );
    // Bob's money is untouched and still claimable.
    assert_eq!(s.client.refund(&s.bob), xlm(20));
    assert_eq!(s.token.balance(&s.client.address), 0);
}

#[test]
fn refund_is_blocked_before_the_deadline() {
    let s = setup(xlm(100));
    s.client.contribute(&s.alice, &xlm(30));

    assert_eq!(
        s.client.try_refund(&s.alice),
        Err(Ok(Error::CampaignStillActive))
    );
}

#[test]
fn refund_is_blocked_when_the_goal_was_reached() {
    let s = setup(xlm(50));
    s.client.contribute(&s.alice, &xlm(50));
    s.env.ledger().with_mut(|li| li.timestamp = s.deadline);

    assert_eq!(
        s.client.try_refund(&s.alice),
        Err(Ok(Error::GoalWasReached))
    );
}

#[test]
fn refund_rejects_someone_who_never_contributed() {
    let s = setup(xlm(100));
    s.client.contribute(&s.alice, &xlm(10));
    s.env.ledger().with_mut(|li| li.timestamp = s.deadline);

    assert_eq!(s.client.try_refund(&s.bob), Err(Ok(Error::NothingToRefund)));
}

/// The frontend renders its live feed from these events, so their shape is part of the
/// contract's contract. A contribution that crosses the goal emits both `contribution`
/// and `goal_reached`, in that order.
#[test]
fn contributing_publishes_events_the_frontend_can_read() {
    let s = setup(xlm(50));
    s.client.contribute(&s.alice, &xlm(50));

    let contribution_topics: soroban_sdk::Vec<Val> = vec![
        &s.env,
        Symbol::new(&s.env, "contribution").into_val(&s.env),
        s.alice.into_val(&s.env),
    ];
    let contribution_data: Map<Symbol, Val> = map![
        &s.env,
        (Symbol::new(&s.env, "amount"), xlm(50).into_val(&s.env)),
        (Symbol::new(&s.env, "goal"), xlm(50).into_val(&s.env)),
        (
            Symbol::new(&s.env, "total_raised"),
            xlm(50).into_val(&s.env)
        ),
    ];

    let goal_topics: soroban_sdk::Vec<Val> = vec![
        &s.env,
        Symbol::new(&s.env, "goal_reached").into_val(&s.env),
    ];
    let goal_data: Map<Symbol, Val> = map![
        &s.env,
        (
            Symbol::new(&s.env, "timestamp"),
            s.env.ledger().timestamp().into_val(&s.env)
        ),
        (
            Symbol::new(&s.env, "total_raised"),
            xlm(50).into_val(&s.env)
        ),
    ];

    assert_eq!(
        s.env
            .events()
            .all()
            .filter_by_contract(&s.client.address),
        vec![
            &s.env,
            (
                s.client.address.clone(),
                contribution_topics,
                contribution_data.into_val(&s.env)
            ),
            (
                s.client.address.clone(),
                goal_topics,
                goal_data.into_val(&s.env)
            ),
        ]
    );
}

#[test]
fn contributing_more_than_you_have_fails() {
    let s = setup(xlm(100));
    // Alice holds 500 XLM; the token contract rejects the transfer.
    assert!(s.client.try_contribute(&s.alice, &xlm(600)).is_err());
    assert_eq!(s.client.get_state().total_raised, 0);
}
