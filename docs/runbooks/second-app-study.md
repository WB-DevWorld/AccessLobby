# Second app study

**Status: ready to run, not run.** It needs real people, so nobody has a result yet ([EA-002](../ui/EXPERIENCE-AUDIT.md)). It tests journey UXJ-03: someone already signed in finds and opens another app.

## Before you start

- **People:** five who have not worked on AccessLobby. Three can enter the second app. Two cannot.
- **Place:** staging, with test accounts. At least two people use their own phone.
- **Apps:** two that use AccessLobby sign-in. Both are listed. The second requires an entry grant.
- **Note taker:** record the release shown at the API's `/health/ready`, the date, device and browser. Do not record names, passwords or AccessLobby IDs. Ask before recording a screen.

## Script

Read this aloud: "We are testing the site, not you. Tell me what you are thinking. I may not answer questions until the end."

| Step | Say | Watch for |
| --- | --- | --- |
| 1 | "You use *first app*. Please sign in to it." | Which account they think they are using |
| 2 | "Without searching the web, find *second app* and open it." | Do not mention the Apps page or AccessLobby. Note where they look first |
| 3 | Just before they open it: "What will happen when you press that?" | Do they expect to sign in again, or to be refused? |
| 4 | People without access: "What does this page tell you? What would you do next?" | Do they find "How to get into…", and know who decides and what to send? |
| 5 | Halfway through one sign-in, close the tab: "Carry on." | Do they get back to what they were doing? |
| 6 | "Whose account is this? Did signing in give you access to *second app*?" | The difference between being signed in and being let in |

Help only after three minutes without progress. Then mark the step as assisted.

## Record

| Person | Device | Can enter? | Found the app alone | Right account | Unexpected sign-in prompts | Predicted access correctly | Got back after the interruption | Confidence, 1 to 5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | | | | | | | | |

Keep confidence apart from success: a confident wrong answer matters most.

## Reading the result

- Someone who believes they have access when they do not, or uses the wrong account, is an S1 finding.
- Two or more people who need help at the same step is an S2 finding.
- Add each finding to the [experience audit](../ui/EXPERIENCE-AUDIT.md) and update UXJ-03 in the [completion review](../ui/COMPLETION-REVIEW.md). Five people show problems. They do not prove there are none.
