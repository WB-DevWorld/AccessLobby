# PostgreSQL with Patroni, which decides with the voters which copy is the main
# database (ADR 038). Only software: its settings are mounted by
# compose.production-database.yaml. The PostgreSQL version moves together with
# the other places test_postgres_image.py lists.
FROM python:3.13-slim-trixie@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS python
COPY infra/production/database/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --no-compile --only-binary :all: --no-binary python-etcd,ydiff --require-hashes -r /tmp/requirements.txt \
    && pip uninstall -y pip && rm -rf /usr/local/lib/python3.13/test /usr/local/lib/python3.13/idlelib

FROM postgres:17.12@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57
# Both images are Debian 13, so Python runs here unchanged.
COPY --from=python /usr/local/bin/ /usr/local/bin/
COPY --from=python /usr/local/lib/ /usr/local/lib/
# The certificates that prove a storage or signal address is genuine. The PostgreSQL
# image has none, and without them nothing reaches storage over https.
COPY --from=python /usr/share/ca-certificates/ /usr/share/ca-certificates/
COPY --from=python /etc/ssl/certs/ /etc/ssl/certs/
RUN python3 -c 'import ssl; assert len(ssl.create_default_context().get_ca_certs()) > 100'
RUN ldconfig && patroni --version && psql --version && python3 -c 'import psycopg2, ssl, etcd'
# Sends every change to storage and fetches it back (archive.sh). One file without other needs.
ADD --checksum=sha256:65eecbed22e33dfa66f84b251f7dd3c7a7c78735acb26e5cc37903319973e856 \
    https://github.com/wal-g/wal-g/releases/download/v3.0.11/wal-g-pg-24.04-amd64.tar.gz /tmp/wal-g.tar.gz
RUN tar -xzf /tmp/wal-g.tar.gz -C /tmp && install -m 0755 /tmp/wal-g-pg-24.04-amd64 /usr/local/bin/wal-g && rm /tmp/wal-g* && wal-g --version
# Patroni stops PostgreSQL cleanly and hands over on this signal.
STOPSIGNAL SIGTERM
ENTRYPOINT ["bash", "/opt/accesslobby/start.sh"]
