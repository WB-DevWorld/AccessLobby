# Storage and Docker on the shared staging server

Rules nine teams agreed on 24 December 2026 for the staging server they share, which AccessLobby looks after ([STO-001](../handoff/decisions/STO-001.md)). The final agreement, with findings, dates and how differences were settled, is in [issue 367](https://github.com/WB-DevWorld/AccessLobby/issues/367).

## Never on a shared server

- `docker buildx history`, in any form. On 24 December it crashed Docker 28.5.0 and stopped 71 containers. The bug is in BuildKit's history listing; [its fix](https://github.com/moby/buildkit/pull/6614) is in BuildKit 0.29, which Docker has from 29.4.0. Production is not checked, so don't run it there either.
- `docker volume prune` or `docker system prune --volumes`. A volume goes only by name, with the owner's written yes that lists it, its team's confirmation and a log entry written first. One exception: a volume a test made itself in the same run.
- Dokploy's buttons that clean Docker, unless the owner's written yes names what goes. By its current code, the one for unused volumes runs `docker volume prune --all --force`, which also removes named volumes of every team. The guard below can't stop it on staging, where Dokploy talks to Docker's socket.
- `docker compose down` with `-v` or `--volumes`, without the same yes as for any volume. The guard lets it pass.
- Docker's `live-restore` setting. Dokploy uses Swarm mode, and Docker 28.5.0 then refuses to start at all (tested).
- A command nobody has listed. Safe to read: `docker ps`, `inspect`, `image ls`, `volume ls`, `network ls`, `service ls`, `info`, `version`, and `df`. `docker system df` is heavy: at most twice a day.

## Space

- Below 10 GB free on the main disk (as `df -h` shows it), builds there that can wait do wait.
- Dokploy's nightly cleanup (23:50 UTC) removes stopped containers, images and networks nobody uses, and all build cache. It must not run while an app is down. Before 23:50, compare what runs with what should run; if something is missing, switch the job off for that night.
- Every AccessLobby container on a server keeps at most 30 MB of logs (three files of 10 MB), set by `x-logging` in the Compose files; a test checks it. A changed log setting applies only when the container is created again, so the first install with it also replaces both databases. Their data stays in the volumes. The limits were read back on all 11 containers of our newer staging on 26 December. Our older staging and production get them with their next release, which needs Docker 25 or later there (`start_interval`); the production server has 28.5.0, and the three new ones are not checked yet.
- An image built on a server must not give a layer that sits directly on the base image fixed file times (`touch -d @0`). With the overlay2 store, each build after an emptied build cache then leaves a copy that no Docker command shows or removes. Medusa found this, and we repeated it on 29 December on a throwaway Docker 29.10.2: 273 MB stayed after everything was removed, also after a restart. Images that a server only pulls, like ours, are safe by Medusa's test. Never delete such folders by hand.
- The second disk is for each team's own backups and exports, in its own folder. Check for the file `.new-disk` before every write. No databases there, and a copy there is not an off-server backup.

## After Docker stopped

1. Change nothing else: no new deployment, no cleanup.
2. Save the log: `journalctl -u docker --since "-30min"`.
3. Start the existing containers, databases first. Each team starts its own.
4. Tell every team on the shared issue.

`unless-stopped` containers do not come back after a crash of Docker alone, because Docker stops them itself on its return and marks them as stopped by hand. `on-failure` ones stay down too if the app closes cleanly. `always` ones come back. Docker 29.10.2 behaves the same (tested by POII), so the helper below stays useful after the update.

## Guard and recovery helper

In `infra/operations/docker-recovery/`. Installing, updating or removing them restarts nothing.

Installed on 26 December 2026 with the owner's yes for each server, from the files of commit `861f04b1`. Nothing restarted on either:

| Server | Helper, guard (UTC) | Containers before and after | Checked there |
| --- | --- | --- | --- |
| Shared staging | 13:45, 13:47 | the same 75 running | first three runs without error; `volume prune` refused |
| AccessLobby production | 19:01, 19:03 | the same 10 running | first three runs without error; `volume prune` refused; `version` and `compose version` work |

Not checked on either: the refusal of the history commands, and a real crash of Docker (tested on a throwaway Docker 28.5.0 only). Not on the three new production servers or on other teams' production, which need their own yes.

On AccessLobby production, Dokploy works over SSH, so the guard also covers Dokploy there. By the code of version 0.31.13, its button for unused volumes is refused, and the nightly cleanup and deployments use no refused command. No deployment has run there since the install.

| File | Goes to | Does |
| --- | --- | --- |
| `docker-guard` | `/usr/local/bin/docker`, mode 0755 | Refuses the commands above, passes everything else on unchanged |
| `docker_recovery.py` | `/usr/local/lib/docker-recovery/` | Every minute, saves which containers run. When Docker has restarted, starts those again, databases first |
| `docker-recovery.service`, `.timer` | `/etc/systemd/system/` | Run it |

```sh
install -m 0755 docker-guard /usr/local/bin/docker
install -d -m 0755 /usr/local/lib/docker-recovery
install -m 0644 docker_recovery.py /usr/local/lib/docker-recovery/
install -m 0644 docker-recovery.service docker-recovery.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now docker-recovery.timer
```

Check: `docker ps -q | wc -l` is unchanged, `/usr/local/bin/docker volume prune --help` answers `refused` (never test with the history command: if the guard is not in front, that crashes Docker), and `systemctl status docker-recovery.service` shows success. Before a planned Docker stop, stop the timer only if apps should stay down.

Way back: `rm /usr/local/bin/docker`, and `systemctl disable --now docker-recovery.timer`.

Limits. The guard covers the command line on the host, not programs that talk to Docker's socket. Where the login needs `sudo` for Docker, so does the check above. The helper never starts one-time jobs, Swarm services or containers somebody stopped before the crash (up to a minute old). A container it can't start is tried again every minute, five times in all (also when Docker restarts in between), and then left to a person; its log says which (`journalctl -u docker-recovery`).
