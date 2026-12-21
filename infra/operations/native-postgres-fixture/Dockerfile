# This is an owned CI reader fixture, separate from every application image.
# The harness supplies immutable RepoDigests observed for these explicit images.
ARG PYTHON_IMAGE=python:3.12-slim-bookworm
ARG POSTGRES_IMAGE=postgres:17.12@sha256:1b1eb5b6a5814539681da4115da7c68dba070af277f94e0a771b05d3b2ff4b3a
FROM ${PYTHON_IMAGE} AS python
FROM ${POSTGRES_IMAGE}
COPY --from=python /usr/local/bin/python3.12 /usr/local/bin/python3.12
COPY --from=python /usr/local/lib/libpython3.12.so* /usr/local/lib/
COPY --from=python /usr/local/lib/python3.12 /usr/local/lib/python3.12
ENV LD_LIBRARY_PATH=/usr/local/lib PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1
COPY infra/operations/ops_core.py infra/operations/inspect_native_gzip.py infra/operations/inspect_native_postgres.py /fixture/operations/
COPY infra/operations/native-postgres-fixture/run.py /fixture/run.py
RUN mkdir -m0755 /fixture-inputs \
 && /usr/local/bin/python3.12 -I -B -c "import hashlib,json,pathlib; root=pathlib.Path('/fixture/operations'); output=pathlib.Path('/fixture-inputs/bindings.json'); output.write_text(json.dumps({name:hashlib.sha256((root/name).read_bytes()).hexdigest() for name in ['ops_core.py','inspect_native_gzip.py','inspect_native_postgres.py']},sort_keys=True)); output.chmod(0o644)"
ENTRYPOINT ["/usr/local/bin/python3.12", "-I", "-B", "/fixture/run.py"]
