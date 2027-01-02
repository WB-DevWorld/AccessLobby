# The systems around AccessLobby

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Architecture](ARCHITECTURE.md) · [Who owns which data](../../OWNERSHIP.md)

AccessLobby is one of several products that share one sign-in. Read this before work that touches another system. Read on 31 December 2026 from each team's public repository; **HISTORICAL** where a team reported something that we did not see ourselves. Each team's own document wins over this page.

## Who does what

| System | Decides | Its own way in |
| --- | --- | --- |
| **AccessLobby** | Who a person is, their organizations, and whether they may enter an app | [Index](../../PROJECT_KNOWLEDGE_INDEX.md) |
| **PIM** | What a product is, its words and pictures, where it may be sold | [ERPNext's index](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/main/PROJECT_KNOWLEDGE_INDEX.md) |
| **ERPNext** | Companies, stock, prices, tax, books and the till | [Architecture](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/main/docs/ARCHITECTURE.md) |
| **Commerce Bridge** | Nothing: it carries facts between ERPNext, the PIM and the shops, and records each step | [Connections](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/main/docs/CONNECTIONS.md) |
| **Medusa** | Baskets, checkout, payment and the order as placed | [Index](https://github.com/WB-DevWorld/CETECH_Medusa/blob/main/PROJECT_KNOWLEDGE_INDEX.md) |
| **Matlao** | Posts, members, bookings and how its shop looks | [Overview](https://github.com/WB-DevWorld/ContentDomains/blob/main/docs/knowledge/PROJECT_OVERVIEW.md) |
| **Complicated Storefront** | How a shop looks and its settings, for many brands | [Index](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/PROJECT_KNOWLEDGE_INDEX.md) |
| **Delivery Engine** | Delivery and pickup choices in a WooCommerce checkout | [Navigation](https://github.com/WB-DevWorld/cetech-woocommerce-delivery-engine/blob/master/docs/NAVIGATION.md) |
| **DonLoft** | Files, versions, sharing and quotas | [Index](https://github.com/WB-DevWorld/DonLoft/blob/main/PROJECT_KNOWLEDGE_INDEX.md) |
| **POII** | Evidence, decisions and what replaced what | [Index](https://github.com/WB-DevWorld/POII/blob/main/PROJECT_KNOWLEDGE_INDEX.md) |
| **Tool Tracker** | Tools, subscriptions, expenses and approvals | [Index](https://github.com/WB-DevWorld/Tool-Tracker/blob/main/PROJECT_KNOWLEDGE_INDEX.md) |
| **DataPlane** | Nothing: it reads figures and shows them | [README](https://github.com/WB-DevWorld/DataPlane) |

```mermaid
flowchart LR
  PIM --> Bridge
  ERPNext <--> Bridge
  Bridge <--> Medusa
  Medusa --- Matlao
  Medusa --- Storefront[Complicated Storefront]
  Delivery[Delivery Engine] --- Woo[WooCommerce shops]
  AL[AccessLobby] -. sign-in .-> Matlao & Storefront & Woo & ERPNext & DonLoft & POII & TT[Tool Tracker] & DataPlane
  TT --> DonLoft
```

## What this means for our work

- An app recognises a person by AccessLobby's person number, never by email. What the person may do inside the app is the app's own decision.
- Orders, products, prices and stock never enter AccessLobby's database.
- When AccessLobby stops, nobody can start a new session in any connected app. An app that sells to guests can go on selling.
- A change to the [integration contract](../integration-contract-v0.1.md) touches every app above. Tell those teams before it merges.
- Which app is connected where changes often: see [STATUS.md](STATUS.md).

## Three kinds of truth

| Truth | Answers | Where |
| --- | --- | --- |
| Business | What is wanted, and what may never change | [Constitution](../../PROJECT-CONSTITUTION.md), [overview](PROJECT_OVERVIEW.md), the owner's recorded words |
| Technical | What is really built and running | Source, tests, [architecture](ARCHITECTURE.md), [STATUS.md](STATUS.md) |
| Decisions | Why, who said yes, and what it replaced | [Decisions](decisions/README.md), [older log](DECISIONS_LOG.md) |

Where they disagree, **the newest code does not win by itself.** Write the difference down in [known issues](ISSUES_AND_KNOWN_LIMITATIONS.md) and ask who may decide ([MEM-008](decisions/MEM-008.md)). A proposal, a finished pull request or a function behind a switch is not an approval.
