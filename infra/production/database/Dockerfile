# PostgreSQL with Patroni, which decides with the voters which copy is the main
# database (ADR 038). Only software: its settings are mounted by
# compose.production-database.yaml. The PostgreSQL version moves together with
# the other places test_postgres_image.py lists.
FROM python:3.13-slim-trixie@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS python
COPY infra/production/database/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --no-compile --only-binary :all: --no-binary python-etcd,ydiff --require-hashes -r /tmp/requirements.txt \
    && pip uninstall -y pip && rm -rf /usr/local/lib/python3.13/test /usr/local/lib/python3.13/idlelib

FROM postgres:17.12@sha256:1b1eb5b6a5814539681da4115da7c68dba070af277f94e0a771b05d3b2ff4b3a
# Both images are Debian 13, so Python runs here unchanged.
COPY --from=python /usr/local/bin/ /usr/local/bin/
COPY --from=python /usr/local/lib/ /usr/local/lib/
RUN ldconfig && patroni --version && psql --version && python3 -c 'import psycopg2, ssl, etcd'
# Patroni stops PostgreSQL cleanly and hands over on this signal.
STOPSIGNAL SIGTERM
ENTRYPOINT ["bash", "/opt/accesslobby/start.sh"]
