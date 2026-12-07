# Published-image evidence from 5 December 2026

Source `bbf8dee9de351ad4448253a9fdb7859aa8dd5151`, tree `5eb91151911ede47553487b8b508107f199c665a`. Publisher run 47454524199, attempt 1. These files are the unchanged `report.json` members from two GitHub Actions archives. Each archive contained that single file. Both archive hashes were checked against GitHub's artifact metadata before extracting the reports on 7 December 2026. [Publisher run](https://github.com/WB-DevWorld/AccessLobby/actions/runs/47454524199)

| File | GitHub artifact ID | Archive SHA-256 | Extracted SHA-256 | Extracted bytes |
|---|---:|---|---|---:|
| `audit-report.json` | 15903493480 | `e792a073590c3105b13cf1d2d196d8a1a18d9ee98563d3240ce0aefbce5d696d` | `170a3b4295064637762e15cc7f70e1fa43ea9443a0960e5d4ebc428153af091c` | 136843 |
| `fixture-report.json` | 15902869622 | `45588db6d378da3342638d842e27c6e75216e32dcff6c901a239aa95644b229f` | `144eb80f3b33509da52b8bb828b1f7f77f78257270d3f14a75bae64954bd4029` | 6592 |

The publisher audited five exact GHCR images for Linux/amd64. The separate CI job step compared those images on five owned inert containers. Both reports passed within those scopes. The audit recorded `promotionAuthorized: false` and `liveIamSelected: false`. The fixture report recorded `hostRolloutAccepted: false`, `liveChanges: false` and `productionReady: false`.

This historical folder contains the two original reports. The machine-readable release identity artifact starts with the newer publisher.
