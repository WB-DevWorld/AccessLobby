# Showing people

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Design reference](../ui/DESIGN-REFERENCE.md) · Decisions [NAM-001](../handoff/decisions/NAM-001.md) and [NAM-002](../handoff/decisions/NAM-002.md)

**A person is shown by name. The AccessLobby ID is for programs, and the small print for people.** This holds for every page, message, export and API answer that shows a person to another person.

## What to show

| Order | Show | When |
| --- | --- | --- |
| 1 | The name the person chose for this place | In an organization: the name they show there |
| 2 | The name on their account | Operators, and the managers of an app for people connected to it |
| 3 | The name they typed when they asked for entry | The managers of that app |
| 4 | A plain sentence saying why there is no name | "Name not shared", "Has not signed in yet", "No name known" |

- The first eight characters of the ID stand beside the name, small and quiet. The whole ID is only on a person's own record, in a CSV column and in a field that needs one.
- Never use an email address or a username in place of a name. Most usernames are the email address. The people who invited an address see it in their own invitation, and nowhere else.
- Never guess: no name made from an address, no "User 1234", no "Unknown user" that looks like a name.
- Who may see a name is decided in the API. If a page has no name, the reader may not have it, or there is none. Say so and do not ask elsewhere.
- Never let someone learn a name by typing an ID, or learn from an invitation whether an address has an account.

## How to build it

| You are building | Use |
| --- | --- |
| A page of an organization | `loadMemberNames` once with all the IDs, then `MemberName` (`apps/web/components/member-name.tsx`) |
| A page of the operator console | `getAdminData` or `getAdminRecord`, then `OperatorPerson` (`apps/web/components/person-name.tsx`). The answer already brought the names |
| Any other list | Return `name` (text or `null`) beside `personId` in the API's own answer, then `PersonLabel` or `PersonInline` |
| Words for a button, a question or a screen reader | `personText` or `operatorPersonText`, so that they say the name too |
| A list of people in the API | Sort with `nameOrder`, page with `afterPerson`, search with `nameSearch` (`apps/api/src/person-names.ts`) |
| A CSV file | The ID column stays; add the name as a new last column |

Return a person as fields, not as text put together on the server: `personId`, `name`, and what the page needs to explain a missing name. One answer brings the list and its names; never one call for each person.

Keep using the ID for links, forms, permissions, history and matching. A name can be shared by two people, false, or changed tomorrow.

## What stops IDs from coming back

- `apps/web/test/person-names.test.ts` reads every page and component, and fails when one prints a person's ID by itself.
- `apps/api/test/person-names.integration.test.ts` proves who receives a name and who does not, and that it goes with the account.
- If the first one fails on your page, use a component from the table. If a page truly needs the bare ID, add it to the short list in the test with the reason.
