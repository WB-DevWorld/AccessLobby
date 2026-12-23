# SCIM-001

**22 December 2026 UTC · Implemented in source, off everywhere · Owner request (build managed services for large companies) · A company's own staff directory can add and stop its people in its organization**

- **Problem.** A large company would have to invite each person by hand, and someone who left the company would stay a member until an owner noticed.
- **Decision.** An owner connects the company's directory (Microsoft Entra ID, Okta and others) through the standard for this, SCIM 2.0 (RFC 7643 and 7644), at `/scim/v2`.
  - **Two switches.** `STAFF_IMPORT_ENABLED` for the deployment, then an identity operator turns it on for one organization, with a reference and the company's own email domains. Off means every route answers 404. Turning it off ends every key.
  - **It adds nobody by itself.** The directory causes an email invitation ([INV-001](INV-001.md)); the person accepts with their own AccessLobby account and joins as a member. It never creates an account, signs anyone in, or tells the directory who has an account or joined. The invitation page says first that the company can end the membership.
  - **Stopping takes effect at once.** Deactivating or deleting a person withdraws a waiting invitation or ends the membership. An owner is never removed this way: the directory gets a refusal and an owner must change the role first.
  - **Keys.** Only owners create and end them. A key is shown once, stored as a SHA-256 hash, lasts 365 days, and at most two work at a time so one can replace the other. A key adds people only while its creator can still invite; it can always stop people.
  - **Limits.** 5,000 people for each organization and 500 import invitations a day, separate from invitations sent by hand, which are also emailed first.
  - **Data.** User name, email address, directory reference and state. Names, phone numbers and job details that a directory sends are not stored. A stopped person's record is deleted after 30 days, and so is every record 30 days after the import is turned off.
  - **Storage.** Migration 068 adds three tables and changes nothing else.
- **Alternatives.** Make people members without asking (a company could attach a stranger's account). Create accounts for staff (AccessLobby accounts belong to people, not employers). A file upload (someone who leaves stays a member until the next upload). Groups and roles from the directory (left out until a company needs them).
- **Risks and reversal.** A leaked key can invite people at the company's own domains and end memberships, except owners'; ending the key stops it at once and the organization's history records it. An operator who enters a domain the company does not control would let it invite strangers, who can decline; the console says to check first. To reverse, set `STAFF_IMPORT_ENABLED` to anything but `true`, or install the previous release, which ignores the tables. Memberships already accepted stay.
- **Not decided.** Hosting, support promises and price for large companies are the owner's choices, and nothing about them is published.
