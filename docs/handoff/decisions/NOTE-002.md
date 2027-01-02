# NOTE-002

**28 December 2026 UTC · Implemented in source · Implementing thread, within the owner's launch request of 28 December · The people who manage an app see every waiting request in one place, and can ask for an email about new ones**

- **Problem.** People ask to be let into an app ([ENT-001](ENT-001.md)), and services and AI agents of other owners ask to use it ([MID-003](MID-003.md)). Both waited on a page of that one app, and nothing told its managers. A request could stay unanswered until it ended.
- **Decision.** Migration `096_application_request_emails`, contract `accesslobby.application-requests.v0.1`.
  - **One page.** `/apps/manage/requests` lists each app with waiting requests, how many people and how many services, and leads to the pages where they are answered. Developer tools shows the total. It is read live from the existing records, for current managers only. A person's own request does not count.
  - **An email only for who asks for it.** AccessLobby keeps no email addresses otherwise (since 2 January 2027 also those of owners, [OWN-007](OWN-007.md)). A manager can turn the email on; only then their confirmed sign-in address is kept. Nobody can type an address. It is deleted when they turn it off, when they no longer have an app, and with the account. It follows a new confirmed address, and is in "Download my data". The restore record repeats that someone turned it off; it holds their ID, not the address.
  - **What the email says.** For which apps, and how many. Never who asked, or why. An app name that holds a link or an address is left out, so nobody can send their own message through our email.
  - **How often.** At most one in an hour for each person, and only when something new came since the last one. It counts towards the mail worker's hourly limit, after invitations. An address that refuses it is not tried again; the page says so.
- **Limits.** Nothing is sent until the deployment has a mail account; the page says that too. The person who asked gets no message about the answer. If the mail server took an email but its answer was lost, the email is sent again.
- **Alternatives.** An email to every manager without asking (it needs everyone's address, and mail nobody asked for is soon ignored); asking the sign-in service for the address (a worker would need to read every account); one email for each request (someone could flood a manager).
- **Risks and reversal.** Remove the routes, the page and the worker's step to reverse. The previous release ignores the table; empty it then, because it holds addresses.
