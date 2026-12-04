# Fresh public staging observation — 4 December 2026

Run [47416232669](https://github.com/WB-DevWorld/AccessLobby/actions/runs/47416232669),
job145332578706, completed successfully on tool source
`a90c5ebec0b5ccc17540ad8162526fe3093bbf61`. Its public check step ran
20:12:51–20:12:57UTC. All11 reported checks pass.

Both public API live/ready endpoints report
`8f63578deb485a9457522f2b8ff0d4b89bb2c588`. An independent read of the original
report confirms both are full lowercase40hex and equal. `expectedSha:null`
remains unchanged: no expected deployed source was pinned. This reported API
health version differs from the preflight's executing tool source; it is not an
independent image/container attestation.

| Public observation | Result |
|---|---|
| Branded web home | HTTP200 |
| API live / ready | HTTP200 /200, same reported version above |
| Anonymous `/v1/me` | HTTP401 |
| Issuer discovery / JWKS | HTTP200 /200; configured issuer matched; two keys reported |
| Public gateway root/admin/master/metrics/health | Five HTTP404 observations |

Consumer, authentication pages, consumer health and PWA checks were disabled;
the PWA step is explicitly skipped. There was no credential entry, human login,
private inventory/configuration read, provider/mail operation or installed
candidate acceptance. Web source and IAM engine version were not read.
Historical denial records remain history; this is an additional dated public
observation. The old consumer callback502 and all separate live/human/device
gates remain unaffected. Production remains **NO_GO**.

Original artifact15884446692 is retained as the497byte ZIP, SHA256
`348726fa49a3316a9483412a699343b9d670608f76239b83ff1d0ce34edceacc`, matching
both the API digest and original upload log. Its sole report member is1541bytes,
SHA256`705c382d47cb2c7a7cb29f97a4c90563309c78735094f11e3153e749ff71f6c4`.
The extracted file is byte-equal to that original member.

`public-preflight-proof.json` records the strict reconciliation. Original API
JSON strings are saved without reformatting. The dedicated GitHub job-log tool
provides decoded text: its exact returned codepoints, including BOM and final
newline, are preserved as UTF-8. Separate original HTTP transfer bytes were not
provided; a generic raw-log fetch endpoint is unsupported by that connector.
That connector limitation is not an application/public-site failure.

The packet includes exacta90 workflow/script bytes and Git-blob/SHA256 bindings.
The original log verifies checkouta90, disabled input environment, one artifact
and its digest. Raw run/job/artifact API records independently agree on source,
run, attempt1, job, successful steps and original artifact. No workflow rerun or
new endpoint request was made during this evidence read.

The portable file map is `packet-files.json`; `SHA256SUMS` covers its listed
contents. Run `sha256sum --check SHA256SUMS` within this packet to check byte
preservation. The two checksum/index files exclude themselves.
