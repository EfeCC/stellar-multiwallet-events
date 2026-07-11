#![no_std]

//! # Crowdfund
//!
//! A crowdfunding campaign on Soroban. Contributors send a Stellar asset (XLM, via its
//! Stellar Asset Contract) to the campaign until the deadline.
//!
//! * If the goal is reached, the owner may withdraw the whole pot after the deadline.
//! * If the goal is missed, every contributor may pull their own money back.
//!
//! Every state change publishes an event, so a frontend can render the campaign in real
//! time from the event stream instead of re-reading storage on a timer.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env, String,
    Vec,
};

/// Individual contributions live in persistent storage so a large campaign does not
/// bloat the instance entry; the campaign-wide fields live in instance storage because
/// nearly every call reads them.
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    TotalRaised,
    Contributors,
    Withdrawn,
    Contribution(Address),
}

#[contracttype]
#[derive(Clone)]
pub struct Config {
    pub owner: Address,
    pub token: Address,
    pub goal: i128,
    pub deadline: u64,
    pub title: String,
}

/// Everything the frontend needs to render the campaign, in a single read.
#[contracttype]
#[derive(Clone)]
pub struct CampaignState {
    pub owner: Address,
    pub token: Address,
    pub title: String,
    pub goal: i128,
    pub deadline: u64,
    pub total_raised: i128,
    pub contributor_count: u32,
    pub goal_reached: bool,
    pub ended: bool,
    pub withdrawn: bool,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    /// Contribution amount was zero or negative.
    InvalidAmount = 3,
    /// Deadline was not in the future at initialization time.
    InvalidDeadline = 4,
    /// Goal was zero or negative.
    InvalidGoal = 5,
    /// The deadline has passed; no more contributions are accepted.
    CampaignEnded = 6,
    /// The deadline has not passed yet; withdraw and refund are not available.
    CampaignStillActive = 7,
    /// The owner tried to withdraw a campaign that missed its goal.
    GoalNotReached = 8,
    /// A contributor tried to refund a campaign that met its goal.
    GoalWasReached = 9,
    /// The owner already withdrew the funds.
    AlreadyWithdrawn = 10,
    /// Caller has no refundable balance: never contributed, or already refunded.
    NothingToRefund = 11,
}

// Events. Each struct publishes under a topic named after itself in snake case, so the
// frontend can subscribe to `contribution` / `goal_reached` / ... and read the data map
// by field name. Fields marked `#[topic]` are indexed, which lets the frontend filter the
// event stream down to a single address.

/// Topics: `("initialized", owner)`
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Initialized {
    #[topic]
    pub owner: Address,
    pub token: Address,
    pub title: String,
    pub goal: i128,
    pub deadline: u64,
}

/// Topics: `("contribution", from)`
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Contribution {
    #[topic]
    pub from: Address,
    pub amount: i128,
    pub total_raised: i128,
    pub goal: i128,
}

/// Topics: `("goal_reached",)` — published once, on the contribution that crosses the goal.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoalReached {
    pub total_raised: i128,
    pub timestamp: u64,
}

/// Topics: `("withdrawn", owner)`
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub owner: Address,
    pub amount: i128,
}

/// Topics: `("refunded", to)`
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Refunded {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_BUMP_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_LIFETIME_THRESHOLD: u32 = INSTANCE_BUMP_AMOUNT - DAY_IN_LEDGERS;

#[contract]
pub struct Crowdfund;

#[contractimpl]
impl Crowdfund {
    /// Create the campaign. Can only be called once.
    ///
    /// * `token` — Stellar Asset Contract address of the asset being raised (XLM).
    /// * `goal` — target amount in stroops (1 XLM = 10_000_000 stroops).
    /// * `deadline` — unix timestamp after which the campaign is closed.
    pub fn initialize(
        env: Env,
        owner: Address,
        token: Address,
        title: String,
        goal: i128,
        deadline: u64,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(Error::AlreadyInitialized);
        }
        if goal <= 0 {
            return Err(Error::InvalidGoal);
        }
        if deadline <= env.ledger().timestamp() {
            return Err(Error::InvalidDeadline);
        }

        env.storage().instance().set(
            &DataKey::Config,
            &Config {
                owner: owner.clone(),
                token: token.clone(),
                goal,
                deadline,
                title: title.clone(),
            },
        );
        env.storage().instance().set(&DataKey::TotalRaised, &0i128);
        env.storage().instance().set(&DataKey::Withdrawn, &false);
        env.storage()
            .instance()
            .set(&DataKey::Contributors, &Vec::<Address>::new(&env));
        Self::bump(&env);

        Initialized {
            owner,
            token,
            title,
            goal,
            deadline,
        }
        .publish(&env);
        Ok(())
    }

    /// Contribute `amount` stroops. Requires the contributor's signature and moves real
    /// tokens from their account into this contract. Returns the new total raised.
    pub fn contribute(env: Env, from: Address, amount: i128) -> Result<i128, Error> {
        from.require_auth();

        let config = Self::config(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if env.ledger().timestamp() >= config.deadline {
            return Err(Error::CampaignEnded);
        }

        let total_before = Self::total_raised(&env);

        // Pulls the tokens in. The token contract panics if `from` cannot cover `amount`;
        // the frontend surfaces that as an "insufficient balance" error.
        token::Client::new(&env, &config.token).transfer(
            &from,
            &env.current_contract_address(),
            &amount,
        );

        let key = DataKey::Contribution(from.clone());
        let previous: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if previous == 0 {
            let mut contributors = Self::contributors(&env);
            contributors.push_back(from.clone());
            env.storage()
                .instance()
                .set(&DataKey::Contributors, &contributors);
        }
        env.storage().persistent().set(&key, &(previous + amount));

        let total_after = total_before + amount;
        env.storage()
            .instance()
            .set(&DataKey::TotalRaised, &total_after);
        Self::bump(&env);

        Contribution {
            from,
            amount,
            total_raised: total_after,
            goal: config.goal,
        }
        .publish(&env);

        // Fires exactly once: on the contribution that crosses the goal.
        if total_before < config.goal && total_after >= config.goal {
            GoalReached {
                total_raised: total_after,
                timestamp: env.ledger().timestamp(),
            }
            .publish(&env);
        }

        Ok(total_after)
    }

    /// Owner claims the pot. Only after the deadline, only if the goal was met.
    pub fn withdraw(env: Env) -> Result<i128, Error> {
        let config = Self::config(&env)?;
        config.owner.require_auth();

        if env.ledger().timestamp() < config.deadline {
            return Err(Error::CampaignStillActive);
        }
        let total = Self::total_raised(&env);
        if total < config.goal {
            return Err(Error::GoalNotReached);
        }
        if Self::is_withdrawn(&env) {
            return Err(Error::AlreadyWithdrawn);
        }

        env.storage().instance().set(&DataKey::Withdrawn, &true);
        Self::bump(&env);

        token::Client::new(&env, &config.token).transfer(
            &env.current_contract_address(),
            &config.owner,
            &total,
        );

        Withdrawn {
            owner: config.owner,
            amount: total,
        }
        .publish(&env);
        Ok(total)
    }

    /// Contributor pulls their money back. Only after the deadline, only if the goal was missed.
    pub fn refund(env: Env, to: Address) -> Result<i128, Error> {
        to.require_auth();

        let config = Self::config(&env)?;
        if env.ledger().timestamp() < config.deadline {
            return Err(Error::CampaignStillActive);
        }
        if Self::total_raised(&env) >= config.goal {
            return Err(Error::GoalWasReached);
        }

        let key = DataKey::Contribution(to.clone());
        let amount: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if amount <= 0 {
            return Err(Error::NothingToRefund);
        }

        env.storage().persistent().set(&key, &0i128);
        Self::bump(&env);

        token::Client::new(&env, &config.token).transfer(
            &env.current_contract_address(),
            &to,
            &amount,
        );

        Refunded { to, amount }.publish(&env);
        Ok(amount)
    }

    /// One-shot read of everything the UI needs.
    pub fn get_state(env: Env) -> Result<CampaignState, Error> {
        let config = Self::config(&env)?;
        let total_raised = Self::total_raised(&env);
        Ok(CampaignState {
            owner: config.owner,
            token: config.token,
            title: config.title,
            goal: config.goal,
            deadline: config.deadline,
            total_raised,
            contributor_count: Self::contributors(&env).len(),
            goal_reached: total_raised >= config.goal,
            ended: env.ledger().timestamp() >= config.deadline,
            withdrawn: Self::is_withdrawn(&env),
        })
    }

    /// How much `who` has contributed and not yet refunded.
    pub fn get_contribution(env: Env, who: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Contribution(who))
            .unwrap_or(0)
    }

    /// Everyone who has contributed at least once, in first-contribution order.
    pub fn get_contributors(env: Env) -> Vec<Address> {
        Self::contributors(&env)
    }

    fn config(env: &Env) -> Result<Config, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Config)
            .ok_or(Error::NotInitialized)
    }

    fn total_raised(env: &Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalRaised)
            .unwrap_or(0)
    }

    fn contributors(env: &Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::Contributors)
            .unwrap_or_else(|| Vec::new(env))
    }

    fn is_withdrawn(env: &Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Withdrawn)
            .unwrap_or(false)
    }

    fn bump(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
    }
}

mod test;
