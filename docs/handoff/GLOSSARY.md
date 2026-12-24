# Glossary

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Shared memory](README.md) · [Architecture](ARCHITECTURE.md)

Words as this project uses them. For words shown to people on the website, the [design reference](../ui/DESIGN-REFERENCE.md) decides.

## People and access

| Term | Meaning |
| --- | --- |
| **Person** | One human, with a permanent ID that is not their email address |
| **Account** | What a person signs in with. A connected app may also keep its own local account |
| **Organization** | A company, school, charity or group that people belong to. It never signs in |
| **Membership** | A person's place in an organization: owner, administrator or member |
| **Membership period** | One unbroken stay. Leaving and coming back starts a new one |
| **Unit** | A branch, department or team in an organization. It grants nothing by itself |
| **Context** | Whether someone is acting for themselves or for an organization |
| **Entry (admission)** | Permission to enter an app. Not a role inside it |
| **Entry grant** | One person's permission to enter a restricted app |
| **Local permission** | What a person may do inside an app. The app decides |
| **Installation** | A company's agreement to use an app, with its own workspace |
| **Capability, reason** | One ability in an installed app, and why a person has it: directly, by group, by job |
| **Delegation** | Lending one ability to a colleague for a limited time |
| **Guest** | An outside person in an organization, with a sponsor and an end date |
| **Entitlement** | What somebody has paid for or may claim. AccessLobby does not hold this |
| **Operator** | A person who runs AccessLobby, with one or more recorded roles |
| **Step-up** | Asking an operator for a second sign-in step before a sensitive action |
| **Recovery key** | A saved code that helps a person who lost their email address |

## Apps and sign-in

| Term | Meaning |
| --- | --- |
| **Peer, connected app, consumer** | An independent app that uses AccessLobby. "Consumer" is the older word |
| **First-party** | An app of the owner's own companies |
| **Outside company** | Anybody else. That part is built and switched off |
| **Detachable** | Able to leave AccessLobby and go on working |
| **OIDC** | OpenID Connect, the standard for signing in to one site through another |
| **PKCE** | A one-time proof that the same browser started and finished a sign-in |
| **Issuer** | The address that vouches for a sign-in token |
| **Subject (`sub`)** | The ID in a token. It means something only together with its issuer |
| **Client** | An app registered with the sign-in service; `azp` in a token names it |
| **Realm** | A separate space for accounts and settings in Keycloak |
| **Session receipt** | A ticket an app uses to ask every 30 seconds whether a sign-in still holds |
| **Backchannel logout** | A message from server to server that a session has ended |
| **Gateway** | The nginx server that lets only allowed sign-in paths through |
| **Activation** | Registering an approved app with the sign-in service |
| **Service identity, agent** | An ID for software or an AI agent, with an owner and an end date |

## Work and releases

| Term | Meaning |
| --- | --- |
| **Merge queue** | GitHub tests changes in their final combination before they reach main |
| **Release identity** | The file that names a commit and the exact images built from it |
| **Staging, production** | The rehearsal environment, and the one real people use |
| **Holding page** | The page people see while a release is being installed |
| **Live copy** | The second database that receives every change and can take over |
| **Voter** | A small service that helps decide which database is the main one |
| **ADR** | Architecture decision record, in [`docs/adr`](../adr/) |
| **Quality gate** | Ten questions about usability that every visible change answers |
| **EA-…, EX…, T…** | An entry in the [experience audit](../ui/EXPERIENCE-AUDIT.md); an item of the December engineering plan; a task in the [project history](PROJECT_HISTORY.md) |
| **POII, DonLoft, Matlao, CETECH shop** | Products that use or plan to use AccessLobby |
| **IAM** | Identity and access management: here, Keycloak and what surrounds it |
