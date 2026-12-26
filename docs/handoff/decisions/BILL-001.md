# BILL-001

**25 December 2026 UTC · Implemented in source, switched off · Owner's request of 25 December to fix every audit finding · Plans and invoices, sent and settled by hand**

- **Problem.** Nothing in the product could say what an organization is on, how many people it has against that, or what it owes.
- **Decision.** Migration 091 adds plans, which plan an organization is on, and invoices. Platform owners and administrators manage them at `/admin/billing`, each change with a fresh second sign-in step and an audit entry. An organization's owners and administrators read theirs at `/organizations/:id/billing`. Payments happen elsewhere and are recorded by their own reference; no card, bank or mobile money detail is stored.
- **Rules.** A plan's price and a sent invoice never change: a new price is a new plan, a wrong invoice is cancelled and sent again. Invoice numbers follow one another without a gap. One organization cannot see another's ([SEC-008](SEC-008.md)). A plan, too many people or a late invoice changes nobody's access: removing a person who left must work on the day a bill is late.
- **Switch.** `BILLING_ENABLED` is `false` everywhere. Off, every route and page answers "not found". No price is in the source.
- **Before it is switched on.** The owner's prices and currency, how to pay, and an accountant's word on tax: invoices have no tax line yet.
- **Alternatives.** A payment provider now (needs an account, and nobody has agreed a price). A price per person (rejected in the design: it punishes a company for adding people).
- **Reversal.** Leave the switch off. The tables can stay.
