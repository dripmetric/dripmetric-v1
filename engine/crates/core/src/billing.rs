//! One person's billing history, folded into where they stand (M20).
//!
//! The fold is a pure function of the person's billing events, sorted, so it is
//! order-insensitive and can be cached per person: an incremental run refolds only
//! the people with new billing events and must land exactly where a full rebuild
//! lands (CLAUDE.md rule 10). It is cached in `journey_billing`.

use crate::time::Micros;
use serde::{Deserialize, Serialize};

/// The catalog's billing events the fold reads, by canonical name (brief §6,
/// `packages/catalog/src/events.ts`, "Revenue"). Named here once (CLAUDE.md rule 11).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum BillingKind {
    SubscriptionStarted,
    CheckoutCompleted,
    SubscriptionRenewed,
    PaymentRecovered,
    PlanUpgraded,
    PlanDowngraded,
    CancellationScheduled,
    CancellationReversed,
    SubscriptionCancelled,
    PaymentFailed,
    RefundIssued,
    DisputeOpened,
}

impl BillingKind {
    pub const ALL: [Self; 12] = [
        Self::SubscriptionStarted,
        Self::CheckoutCompleted,
        Self::SubscriptionRenewed,
        Self::PaymentRecovered,
        Self::PlanUpgraded,
        Self::PlanDowngraded,
        Self::CancellationScheduled,
        Self::CancellationReversed,
        Self::SubscriptionCancelled,
        Self::PaymentFailed,
        Self::RefundIssued,
        Self::DisputeOpened,
    ];

    /// The catalog's canonical name.
    #[must_use]
    pub const fn canonical(self) -> &'static str {
        match self {
            Self::SubscriptionStarted => "Subscription Started",
            Self::CheckoutCompleted => "Checkout Completed",
            Self::SubscriptionRenewed => "Subscription Renewed",
            Self::PaymentRecovered => "Payment Recovered",
            Self::PlanUpgraded => "Plan Upgraded",
            Self::PlanDowngraded => "Plan Downgraded",
            Self::CancellationScheduled => "Cancellation Scheduled",
            Self::CancellationReversed => "Cancellation Reversed",
            Self::SubscriptionCancelled => "Subscription Cancelled",
            Self::PaymentFailed => "Payment Failed",
            Self::RefundIssued => "Refund Issued",
            Self::DisputeOpened => "Dispute Opened",
        }
    }

    #[must_use]
    pub fn from_canonical(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.canonical() == name)
    }

    /// A payment that took money: it starts or continues a subscription.
    const fn is_payment(self) -> bool {
        matches!(
            self,
            Self::SubscriptionStarted
                | Self::CheckoutCompleted
                | Self::SubscriptionRenewed
                | Self::PaymentRecovered
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BillingEvent {
    pub at: Micros,
    pub kind: BillingKind,
    /// Minor units, as the catalog's `amount` property carries them.
    pub amount: Option<i64>,
    /// Lower-case ISO code.
    pub currency: Option<String>,
}

/// Where one person stands with money. Every field is a fact from their events.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BillingFold {
    pub user_key: i32,
    pub first_paid_at: Option<Micros>,
    /// The first payment that carried an amount: "a typical first payment".
    pub first_amount: Option<i64>,
    pub last_paid_at: Option<Micros>,
    /// The latest payment that carried an amount: what they pay each period.
    pub last_amount: Option<i64>,
    pub currency: Option<String>,
    pub renewals: u32,
    pub upgraded_at: Option<Micros>,
    pub downgraded_at: Option<Micros>,
    /// The first failure since their last successful payment, while unrecovered.
    pub failed_since: Option<Micros>,
    pub failed_amount: Option<i64>,
    /// A cancellation they scheduled and have not reversed, while it is pending.
    pub cancel_scheduled_at: Option<Micros>,
    /// Cancelled, and not restarted since.
    pub cancelled_at: Option<Micros>,
    pub refunded_at: Option<Micros>,
    pub refunded_amount: i64,
    pub disputed_at: Option<Micros>,
    pub last_billing_at: Option<Micros>,
}

/// Folds one person's billing events. Sorted here, so the order they arrive in does
/// not matter; ties at the same instant are broken by kind, which is stable.
#[must_use]
pub fn fold(user_key: i32, events: &[BillingEvent]) -> BillingFold {
    let mut sorted: Vec<&BillingEvent> = events.iter().collect();
    sorted.sort_by(|a, b| {
        (a.at, a.kind, a.amount, &a.currency).cmp(&(b.at, b.kind, b.amount, &b.currency))
    });

    let mut f = BillingFold {
        user_key,
        ..BillingFold::default()
    };
    for event in sorted {
        f.last_billing_at = Some(event.at);
        if event.kind.is_payment() {
            f.first_paid_at.get_or_insert(event.at);
            f.last_paid_at = Some(event.at);
            if let Some(amount) = event.amount {
                f.first_amount.get_or_insert(amount);
                f.last_amount = Some(amount);
                if event.currency.is_some() {
                    f.currency.clone_from(&event.currency);
                }
            }
            // A payment that went through ends any failure before it.
            f.failed_since = None;
            f.failed_amount = None;
        }
        match event.kind {
            BillingKind::SubscriptionStarted | BillingKind::CheckoutCompleted => {
                // A restart after a cancellation is a customer again.
                f.cancelled_at = None;
                f.cancel_scheduled_at = None;
            }
            BillingKind::SubscriptionRenewed => f.renewals += 1,
            BillingKind::PlanUpgraded => f.upgraded_at = Some(event.at),
            BillingKind::PlanDowngraded => f.downgraded_at = Some(event.at),
            BillingKind::CancellationScheduled => f.cancel_scheduled_at = Some(event.at),
            BillingKind::CancellationReversed => f.cancel_scheduled_at = None,
            BillingKind::SubscriptionCancelled => {
                f.cancelled_at = Some(event.at);
                f.cancel_scheduled_at = None;
            }
            BillingKind::PaymentFailed => {
                if f.failed_since.is_none() {
                    f.failed_since = Some(event.at);
                }
                f.failed_amount = event.amount.or(f.failed_amount).or(f.last_amount);
                if f.currency.is_none() {
                    f.currency.clone_from(&event.currency);
                }
            }
            BillingKind::RefundIssued => {
                f.refunded_at = Some(event.at);
                f.refunded_amount += event.amount.unwrap_or(0);
            }
            BillingKind::DisputeOpened => f.disputed_at = Some(event.at),
            BillingKind::PaymentRecovered => {}
        }
    }
    f
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(at: i64, kind: BillingKind, amount: Option<i64>) -> BillingEvent {
        BillingEvent {
            at,
            kind,
            amount,
            currency: amount.map(|_| "usd".to_owned()),
        }
    }

    #[test]
    fn order_of_arrival_does_not_matter() {
        let events = vec![
            ev(1, BillingKind::SubscriptionStarted, Some(2900)),
            ev(2, BillingKind::SubscriptionRenewed, Some(2900)),
            ev(3, BillingKind::PaymentFailed, None),
            ev(4, BillingKind::PaymentFailed, None),
        ];
        let mut reversed = events.clone();
        reversed.reverse();
        let a = fold(7, &events);
        assert_eq!(a, fold(7, &reversed));
        assert_eq!(a.failed_since, Some(3));
        assert_eq!(a.failed_amount, Some(2900));
        assert_eq!(a.renewals, 1);
        assert_eq!(a.first_amount, Some(2900));
    }

    #[test]
    fn a_recovery_ends_a_failure_and_a_restart_ends_a_cancellation() {
        let f = fold(
            1,
            &[
                ev(1, BillingKind::SubscriptionStarted, Some(900)),
                ev(2, BillingKind::PaymentFailed, None),
                ev(3, BillingKind::PaymentRecovered, Some(900)),
                ev(4, BillingKind::SubscriptionCancelled, None),
                ev(5, BillingKind::SubscriptionStarted, Some(1900)),
            ],
        );
        assert_eq!(f.failed_since, None);
        assert_eq!(f.cancelled_at, None);
        assert_eq!(f.last_amount, Some(1900));
        assert_eq!(f.first_paid_at, Some(1));
    }

    #[test]
    fn a_reversed_cancellation_is_not_pending() {
        let f = fold(
            1,
            &[
                ev(1, BillingKind::SubscriptionStarted, Some(900)),
                ev(2, BillingKind::CancellationScheduled, None),
                ev(3, BillingKind::CancellationReversed, None),
            ],
        );
        assert_eq!(f.cancel_scheduled_at, None);
        assert_eq!(
            BillingKind::from_canonical("Refund Issued"),
            Some(BillingKind::RefundIssued)
        );
    }
}
