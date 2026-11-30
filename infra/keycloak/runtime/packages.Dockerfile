# Verified Canonical snapshot inputs; generated from packages.lock.json.
# Downloaded and hash-checked before context publication; checked again before installation.
FROM scratch AS runtime_os_packages
COPY --from=source_build_inputs runtime-debs/ /debs/
