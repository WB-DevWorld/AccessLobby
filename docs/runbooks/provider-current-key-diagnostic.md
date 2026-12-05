# Preserve original provider selection metadata

The independent current-key diagnostic reads the approved inspection configuration
and its original public report/private inventory without rewriting them. The
original object inspector permits a selection without `version_id`; it can record
the version observed by HEAD in `snapshot.version_id` instead.

The diagnostic accepts that original shape only when the snapshot contains a
nonempty version and all existing joins still agree: role, prefix, unchanged
selection, key, ETag, size, modification time, current listing, object handle and
the public report's observed-version SHA-256. If the configuration explicitly
selected a version, it must match the recorded snapshot. An absent or conflicting
recorded version still stops before the native client or a provider request.

Do not insert a remembered version into the configuration, rewrite the inventory,
or self-authorize a replacement configuration by hashing it. The explicit probe
still needs the external approved digest of the original configuration bytes.
Default preparation remains zero-request. A manual `curl --version` read is not
the qualified diagnostic's completed preflight.

The observed 4 December 22:45:38Z `invalid_object_selection` refusal remains
history with zero requests. This successor does not prove that its original
private snapshot contains a usable version; that custody read remains necessary.
Earlier objects that had version IDs do not supply a missing current record.

The probe remains at most one unsigned, current-key, headers-only GET per IAM
and identity role. There is no version query, Range, redirect, retry, object-body
retention or credential-file read. HTTP400 stays privacy-unconfirmed. Completion
does not change the original inspector refusal, establish capture trust, retain
a download, or qualify recovery. The configuration job's ZIP is outside this
two-role diagnostic and the gzip/TOC readers.

Local focused controls reproduce both valid omitted-version cases failing before
the source correction. The corrected controls verify zero-request preparation,
two actual owned TLS/current-key HTTP400 observations with unchanged input bytes,
and four missing/conflicting-version refusals before any client call. They are
owned fixture results; actual source CI and protected execution remain separate.
