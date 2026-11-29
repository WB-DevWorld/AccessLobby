# AccessLobby-maintained security derivative; final image/native qualification required.
# Immutable source, compiler, Maven, runtime and package provenance remain explicit.
# Generated proposal. Root integrates final runtime stages separately.
# Build with --platform linux/amd64 --build-context source_build_inputs=ABSOLUTE_INPUT_DIRECTORY
FROM docker.io/library/eclipse-temurin@sha256:83435ddf44f8299b65d24d1471d884fb31047559708e4013246d9159b75f4ed0 AS keycloak_source_build
# The upstream Kiota/.NET code generator requires genuine ICU globalization.
# This fixed package stays in the compiler stage; no builder OS library is copied into the runtime.
ADD --chmod=0644 --checksum=sha256:c8b97930f9e365d6d00978144b468ac8397ef07d2fb2c453869f05fc3a98c4ca https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/i/icu/libicu78_78.2-2ubuntu1_amd64.deb /tmp/accesslobby-builder-libicu78.deb
RUN dpkg -i /tmp/accesslobby-builder-libicu78.deb \
    && test "$(dpkg-query -W -f='${Version}' libicu78)" = '78.2-2ubuntu1' \
    && test "$(dpkg-query -W -f='${Architecture}' libicu78)" = 'amd64' \
    && test "$(dpkg-query -W -f='${Status}' libicu78)" = 'install ok installed' \
    && rm /tmp/accesslobby-builder-libicu78.deb \
    && printf '%s\n' 'verified_builder_libicu78'
WORKDIR /build
COPY infra/keycloak/source-build/BuildSource.java infra/keycloak/source-build/BuildSourceBoundaryChecks.java /build/
COPY --from=source_build_inputs build-inputs.properties dependency-management.xml extensions.cold.xml /build/inputs/
COPY --from=source_build_inputs keycloak-e514445f9dcdabc5bdcf67cab56c1e49655de067.tar.gz /build/work/keycloak-e514445f9dcdabc5bdcf67cab56c1e49655de067.tar.gz
COPY --from=source_build_inputs apache-maven-3.9.16-bin.zip /build/work/apache-maven-3.9.16-bin.zip
RUN printf '%s  %s\n' '864d1d2158b207a64d439c1732825ac8f371dbbcff5a3a19148e300e796f1af4' /build/BuildSource.java | sha256sum -c - \
    && printf '%s  %s\n' '76718c86c0c0824954c78971ce0ea7ca64f99eae7afb4198b1a0a08b03f2aa22' /build/BuildSourceBoundaryChecks.java | sha256sum -c - \
    && javac --release 21 -d /build/guard-classes /build/BuildSource.java /build/BuildSourceBoundaryChecks.java \
    && java -cp /build/guard-classes BuildSourceBoundaryChecks \
    && java /build/BuildSource.java /build/inputs/build-inputs.properties /build/work
# Complete verified distribution: /out/keycloak
# Baseline/patched trees, POMs, logs and observed build manifest: /out/source-build-proof
# Final runtime must COPY --from=keycloak_source_build /out/keycloak /opt/keycloak
# Final labels must identify version 26.8.2-accesslobby.guava1, upstream commit and AccessLobby patch provenance.
# Building this stage is not final-image, runtime, upgrade, rollback or production acceptance.

# Export full baseline/patched model, dependency, test and packaged-artifact evidence separately.
FROM scratch AS keycloak_source_proof
COPY --from=keycloak_source_build /out/source-build-proof /

# GPG-verified Canonical snapshot package inputs; generated from packages.lock.json.
# No download tooling is installed in this stage or copied to the final image.
FROM scratch AS runtime_os_packages
ADD --chmod=0644 --checksum=sha256:ad2ea7f107f250ba88b0bfdba31812a341e3247589647aa2b03b9dc4e8abf8ed https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/a/apt/apt_2.8.4ubuntu0.1_amd64.deb /debs/apt_2.8.4ubuntu0.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:87e8c41e62f61625fb78a982d0bc0a70f40ef8375bc313b154914d1b3759c823 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/b/base-files/base-files_13ubuntu10.5_amd64.deb /debs/base-files_13ubuntu10.5_amd64.deb
ADD --chmod=0644 --checksum=sha256:8514590aa2d82aa32d6beb32525f1e4577949f625eee1990b4b7b71b5ef26679 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/b/base-passwd/base-passwd_3.6.3build1_amd64.deb /debs/base-passwd_3.6.3build1_amd64.deb
ADD --chmod=0644 --checksum=sha256:73de311a21e094e29ac01527d2b52226cc87fde0a5b57032902251b426d92c66 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/b/bash/bash_5.2.21-2ubuntu4_amd64.deb /debs/bash_5.2.21-2ubuntu4_amd64.deb
ADD --chmod=0644 --checksum=sha256:761e5ad2ff5c30d1bfa9f41dcfe042b3475495c78c11949a9792585bd1f6765b https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/u/util-linux/bsdutils_2.39.3-9ubuntu6.6_amd64.deb /debs/bsdutils_2.39.3-9ubuntu6.6_amd64.deb
ADD --chmod=0644 --checksum=sha256:f9fbacd417b515450b831032cc39d18059e9874e67525679a43c16071dabf9a0 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/c/ca-certificates/ca-certificates_20260816ubuntu0.24.04.2_all.deb /debs/ca-certificates_20260816ubuntu0.24.04.2_all.deb
ADD --chmod=0644 --checksum=sha256:e1e9a17892be0cc83b7cea747edf331ffeb6d6c010b4db296e60d888e8e9274c https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/c/coreutils/coreutils_9.4-3ubuntu6.3_amd64.deb /debs/coreutils_9.4-3ubuntu6.3_amd64.deb
ADD --chmod=0644 --checksum=sha256:e97728d8deaa51300255f0572bbd68b9549e0894a184c056dc420fc4e0ba0781 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/d/dash/dash_0.5.12-6ubuntu5_amd64.deb /debs/dash_0.5.12-6ubuntu5_amd64.deb
ADD --chmod=0644 --checksum=sha256:bb390da466a7461bfc87aa3e6b7cd145dae84af3e26bf437f2c0c218ba226294 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/d/debconf/debconf_1.5.86ubuntu1_all.deb /debs/debconf_1.5.86ubuntu1_all.deb
ADD --chmod=0644 --checksum=sha256:1047a9a57018e18531f76e5b00e226a68554b6f1d147f2a5c1b32518c7b20636 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/d/debianutils/debianutils_5.17build1_amd64.deb /debs/debianutils_5.17build1_amd64.deb
ADD --chmod=0644 --checksum=sha256:c2acc7889f1d75986c40bee57c0875c02146a9c8833980abfb0a6c62c52301d3 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/d/diffutils/diffutils_3.10-1ubuntu0.1_amd64.deb /debs/diffutils_3.10-1ubuntu0.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:ceb6aa4da59fbcb8a3b0549b4280c60b7d849b519859797c8668bdfbe378fb3b https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/d/dpkg/dpkg_1.22.6ubuntu6.6_amd64.deb /debs/dpkg_1.22.6ubuntu6.6_amd64.deb
ADD --chmod=0644 --checksum=sha256:1d0fb19dcf14316d04602260871dba3c1441c0ecf3c3bde54eacba35dcc5a40b https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/e/e2fsprogs/e2fsprogs_1.47.0-2.4~exp1ubuntu4.1_amd64.deb /debs/e2fsprogs_1.47.0-2.4~exp1ubuntu4.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:96490acdee09245bb47ff4684dc59a7ac3b29619da868ef3e9d8323c61a02ac4 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/f/findutils/findutils_4.9.0-5build1_amd64.deb /debs/findutils_4.9.0-5build1_amd64.deb
ADD --chmod=0644 --checksum=sha256:ddf0aace42b13a5bc38904e848b145b787ea254cddf5213d150254bd654db6e5 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/f/fontconfig/fontconfig_2.15.0-1.1ubuntu2_amd64.deb /debs/fontconfig_2.15.0-1.1ubuntu2_amd64.deb
ADD --chmod=0644 --checksum=sha256:9df0579cd298a1f2b7a40efd519c849745aecd193a09733cf4d1032284a62bbf https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/f/fontconfig/fontconfig-config_2.15.0-1.1ubuntu2_amd64.deb /debs/fontconfig-config_2.15.0-1.1ubuntu2_amd64.deb
ADD --chmod=0644 --checksum=sha256:40049660c194f3b8a2541fc7369efebb10e9f94bdac836a2f38fafedd10fa73a https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-8_all.deb /debs/fonts-dejavu-core_2.37-8_all.deb
ADD --chmod=0644 --checksum=sha256:8a599d6553307db7ecb795d2f0e5a301e03234afc75c7358b0ba43466454c89a https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/f/fonts-dejavu/fonts-dejavu-mono_2.37-8_all.deb /debs/fonts-dejavu-mono_2.37-8_all.deb
ADD --chmod=0644 --checksum=sha256:b95c172411a7fdae70307cf33a9f5320ba5e056b556454543dd5b679d5ce1c4f https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/g/gcc-14/gcc-14-base_14.2.0-4ubuntu2~24.04.1_amd64.deb /debs/gcc-14-base_14.2.0-4ubuntu2~24.04.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:c8810069e98cd343c4c5c64b3ef5a0bb1f526419cff3266cd99ed4c87ad99868 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/g/gnupg2/gpgv_2.4.4-2ubuntu17.6_amd64.deb /debs/gpgv_2.4.4-2ubuntu17.6_amd64.deb
ADD --chmod=0644 --checksum=sha256:fc0fdc5983ea3d3579ccf335e51dec69684a0dd9bb915734999c5733add9507a https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/g/grep/grep_3.11-4build1_amd64.deb /debs/grep_3.11-4build1_amd64.deb
ADD --chmod=0644 --checksum=sha256:4067522fbffe22672e4cf683bfc32e4a304bc872cf76f10049ab36d1a9eedb91 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/g/gzip/gzip_1.12-1ubuntu3.2_amd64.deb /debs/gzip_1.12-1ubuntu3.2_amd64.deb
ADD --chmod=0644 --checksum=sha256:c9b3109d868c1e5a26f0bd10e005171420d83f6da84a527aa6293bc350892504 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/h/hostname/hostname_3.23+nmu2ubuntu2_amd64.deb /debs/hostname_3.23+nmu2ubuntu2_amd64.deb
ADD --chmod=0644 --checksum=sha256:8eb801f9ce084dab9bf4cbc3ec0ee5ac75516a4cc1f25e3f92298c632e75b700 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/i/init-system-helpers/init-system-helpers_1.66ubuntu1_all.deb /debs/init-system-helpers_1.66ubuntu1_all.deb
ADD --chmod=0644 --checksum=sha256:f2bfd3f8f00413d5f1f04fc723063803c56ac0f1e0efae3bc41f2d7276972ec3 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/a/acl/libacl1_2.3.2-1build1.1_amd64.deb /debs/libacl1_2.3.2-1build1.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:a50f3e68a793f90b05f44a4b5f2f59f3ec7687e39b5d8bbd1da44c84671fa3d6 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/a/apt/libapt-pkg6.0t64_2.8.4ubuntu0.1_amd64.deb /debs/libapt-pkg6.0t64_2.8.4ubuntu0.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:32956095e69e419dac4ac2c2da81effbdc8e37f8bbc32fafb4459d857324ee20 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/a/alsa-lib/libasound2-data_1.2.11-1ubuntu0.5_all.deb /debs/libasound2-data_1.2.11-1ubuntu0.5_all.deb
ADD --chmod=0644 --checksum=sha256:9aa660d6a24995400f042aad895dfe77781ab58adedec32f4b0ccbba9d58bb8b https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/a/alsa-lib/libasound2t64_1.2.11-1ubuntu0.5_amd64.deb /debs/libasound2t64_1.2.11-1ubuntu0.5_amd64.deb
ADD --chmod=0644 --checksum=sha256:59c6ee6aa6fffb5d181f37373baec18c26791f5d1c907ceeb62163460b11daf2 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/liba/libassuan/libassuan0_2.5.6-1build1_amd64.deb /debs/libassuan0_2.5.6-1build1_amd64.deb
ADD --chmod=0644 --checksum=sha256:a99e2e2dfcefbc0e9c99fdc0b284c8b35eaa58744163aaed476de1c93d3c4ef4 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/a/attr/libattr1_2.5.2-1ubuntu0.1_amd64.deb /debs/libattr1_2.5.2-1ubuntu0.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:b1b6fca3f7ed86db971c073352a6741f1f60f4a94eeb2c1eb0aca8a7e4b11660 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/a/audit/libaudit-common_3.1.2-2.1ubuntu0.1_all.deb /debs/libaudit-common_3.1.2-2.1ubuntu0.1_all.deb
ADD --chmod=0644 --checksum=sha256:326a55fce45a620f12b98baf581fb037eb0fcea1ab3969c54cf177f51be8abfe https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/a/audit/libaudit1_3.1.2-2.1ubuntu0.1_amd64.deb /debs/libaudit1_3.1.2-2.1ubuntu0.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:3bcf169cd65e2539059b2287924090fc629f9bf90f595fc25465a7efe950ee82 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/u/util-linux/libblkid1_2.39.3-9ubuntu6.6_amd64.deb /debs/libblkid1_2.39.3-9ubuntu6.6_amd64.deb
ADD --chmod=0644 --checksum=sha256:70b188a86d81f30d7510aab30e25d638ed5037dded6691af1533952b71ac61de https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/b/brotli/libbrotli1_1.1.0-2ubuntu0.1_amd64.deb /debs/libbrotli1_1.1.0-2ubuntu0.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:f3857b0863ac5cfd4263e9bf6cfb1d4be88d5321e4070d5bc2b62b0949e6c86f https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libb/libbsd/libbsd0_0.12.1-1build1.1_amd64.deb /debs/libbsd0_0.12.1-1build1.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:36ee08b00b1ee5018b2fce02881b7d2d73c9b4e32990bde3388400d86c48126a https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/b/bzip2/libbz2-1.0_1.0.8-5.1ubuntu0.1_amd64.deb /debs/libbz2-1.0_1.0.8-5.1ubuntu0.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:22f0393621e72ed1b53d228ee332180269182b5445761c7d7b74f5cba75a1dd6 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/g/glibc/libc-bin_2.39-0ubuntu8.12_amd64.deb /debs/libc-bin_2.39-0ubuntu8.12_amd64.deb
ADD --chmod=0644 --checksum=sha256:d821b41fc59cb4978ecd53bc83e5c964ac15d305c8d2ac4c8a35aebe55010fb9 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/g/glibc/libc6_2.39-0ubuntu8.12_amd64.deb /debs/libc6_2.39-0ubuntu8.12_amd64.deb
ADD --chmod=0644 --checksum=sha256:cf1e9437ac7ddf6539dbe87b68858cbdef84d78c6aac243ab3b6e564a52ed930 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libc/libcap-ng/libcap-ng0_0.8.4-2build2_amd64.deb /debs/libcap-ng0_0.8.4-2build2_amd64.deb
ADD --chmod=0644 --checksum=sha256:23c627c77c66552a658e62852f244f4946dc543898e0ec5428d5dc6bffde2d6a https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libc/libcap2/libcap2_2.66-5ubuntu2.4_amd64.deb /debs/libcap2_2.66-5ubuntu2.4_amd64.deb
ADD --chmod=0644 --checksum=sha256:7ab24d3057dabf86db8f771ad6e43f073ed86b6b950d6e8ba22cb9fe6707bbc9 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/e/e2fsprogs/libcom-err2_1.47.0-2.4~exp1ubuntu4.1_amd64.deb /debs/libcom-err2_1.47.0-2.4~exp1ubuntu4.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:9474785cd6f398512bf8c305c3901dbb111569dccb6f5832002373c0a8ac5832 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libx/libxcrypt/libcrypt1_4.4.36-4build1_amd64.deb /debs/libcrypt1_4.4.36-4build1_amd64.deb
ADD --chmod=0644 --checksum=sha256:a78a25c8fad8fdd0b7bc6b297da5d5685579be1e57732aa47870830e4a13161e https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/d/db5.3/libdb5.3t64_5.3.28+dfsg2-7_amd64.deb /debs/libdb5.3t64_5.3.28+dfsg2-7_amd64.deb
ADD --chmod=0644 --checksum=sha256:0a07d284ca6e2ee18208b3bf9ddc19da803d96db8230cdf26d16ac3aae5b7893 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/c/cdebconf/libdebconfclient0_0.271ubuntu3_amd64.deb /debs/libdebconfclient0_0.271ubuntu3_amd64.deb
ADD --chmod=0644 --checksum=sha256:780696796d079bd43f559938eb85e57ce2c220f837f363973a250fdebaaac1e0 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/e/expat/libexpat1_2.6.1-2ubuntu0.7_amd64.deb /debs/libexpat1_2.6.1-2ubuntu0.7_amd64.deb
ADD --chmod=0644 --checksum=sha256:276686704314749497f1530ff9e62fd0280328be786a28db0cfe2aa31c88119e https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/e/e2fsprogs/libext2fs2t64_1.47.0-2.4~exp1ubuntu4.1_amd64.deb /debs/libext2fs2t64_1.47.0-2.4~exp1ubuntu4.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:637e6a7744de08cd331a41f4efd0d24e6ea9064843dea9d1c6ca87bdb5f038a2 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libf/libffi/libffi8_3.4.6-1build1_amd64.deb /debs/libffi8_3.4.6-1build1_amd64.deb
ADD --chmod=0644 --checksum=sha256:a2bc05cfef021fdb84285036f98eda5ebec3c4b7a378f5aa2bdba5c4d3d8d586 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/f/fontconfig/libfontconfig1_2.15.0-1.1ubuntu2_amd64.deb /debs/libfontconfig1_2.15.0-1.1ubuntu2_amd64.deb
ADD --chmod=0644 --checksum=sha256:8c6d3bac5a6197fa2f48b2d56f04f3ffecaa7082eeab91b0939f97a40adc88a6 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/f/freetype/libfreetype6_2.13.2+dfsg-1ubuntu0.2_amd64.deb /debs/libfreetype6_2.13.2+dfsg-1ubuntu0.2_amd64.deb
ADD --chmod=0644 --checksum=sha256:aa7fadbe33b78bcf99885318040601c550c208929565b179891d9a3cc2aa68cd https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/g/gcc-14/libgcc-s1_14.2.0-4ubuntu2~24.04.1_amd64.deb /debs/libgcc-s1_14.2.0-4ubuntu2~24.04.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:957b9eeaa83cf6f2d5d5d76dbb8aa31d3297e6781d8a02fa08dcc897ae650a0b https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libg/libgcrypt20/libgcrypt20_1.10.3-2ubuntu0.2_amd64.deb /debs/libgcrypt20_1.10.3-2ubuntu0.2_amd64.deb
ADD --chmod=0644 --checksum=sha256:285f8a505dfa8e1b33f357a9d8d3477ad35bf18c0b34771a6df4c25923f3ae0d https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/g/gmp/libgmp10_6.3.0+dfsg-2ubuntu6.1_amd64.deb /debs/libgmp10_6.3.0+dfsg-2ubuntu6.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:b8944756260c5ea6b7fac019745f931f905aa7a4df0763676b1b25c911b692e2 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/g/gnutls28/libgnutls30t64_3.8.3-1.1ubuntu3.6_amd64.deb /debs/libgnutls30t64_3.8.3-1.1ubuntu3.6_amd64.deb
ADD --chmod=0644 --checksum=sha256:93654ee8180a73a0363f25c51dc673d67cbabcbecd164187b8a2deb54d007aef https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libg/libgpg-error/libgpg-error0_1.47-3build2.1_amd64.deb /debs/libgpg-error0_1.47-3build2.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:a9b5f7e9d49ba9060e1c933567046fbc6feab6096799cbf550b7214dc9b0f49b https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/n/nettle/libhogweed6t64_3.9.1-2.2build1.1_amd64.deb /debs/libhogweed6t64_3.9.1-2.2build1.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:46bfd10df095a23b65f58115de47a547c9a2d14627749bd0423ae78c14be77d3 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libi/libidn2/libidn2-0_2.3.7-2build1.1_amd64.deb /debs/libidn2-0_2.3.7-2build1.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:319331270d5cc52d5ebffe51c941d7b01b432bc402c2924b557209a64d4ecbad https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/l/lz4/liblz4-1_1.9.4-1build1.1_amd64.deb /debs/liblz4-1_1.9.4-1build1.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:5bcf5da2339331e21d3f42a831e82c61c54c6b2f29804010e8d59abd0ae52167 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/x/xz-utils/liblzma5_5.6.1+really5.4.5-1ubuntu0.4_amd64.deb /debs/liblzma5_5.6.1+really5.4.5-1ubuntu0.4_amd64.deb
ADD --chmod=0644 --checksum=sha256:e5ba01d3c41f256aaf57ec59aa0554857162e3e7f97cdfbff1ed2c0e8d720ee7 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libm/libmd/libmd0_1.1.0-2build1.1_amd64.deb /debs/libmd0_1.1.0-2build1.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:8f2c25589f187dacfdc5bb6be2af0aee6c2ba7b4d2edd1ca4b26753469f07aae https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/u/util-linux/libmount1_2.39.3-9ubuntu6.6_amd64.deb /debs/libmount1_2.39.3-9ubuntu6.6_amd64.deb
ADD --chmod=0644 --checksum=sha256:579c9488755d1ddd70f66480cafd2f68776f68314d15d9cf4b5449d0de0fc968 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/n/ncurses/libncursesw6_6.4+20240113-1ubuntu2.2_amd64.deb /debs/libncursesw6_6.4+20240113-1ubuntu2.2_amd64.deb
ADD --chmod=0644 --checksum=sha256:6d97fbc1972633083f08f51ccab433606c97bbceb897c631c66495117ca3406f https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/n/nettle/libnettle8t64_3.9.1-2.2build1.1_amd64.deb /debs/libnettle8t64_3.9.1-2.2build1.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:b380eca1221a9ac855427652452801c5ca9161dd69e12446d300524eba00944e https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/n/npth/libnpth0t64_1.6-3.1build1_amd64.deb /debs/libnpth0t64_1.6-3.1build1_amd64.deb
ADD --chmod=0644 --checksum=sha256:e7c58aeac19d89f5f1492dfaa52b8623bcd56edc40983f5243ad56d94f477bf2 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/p/p11-kit/libp11-kit0_0.25.3-4ubuntu2.2_amd64.deb /debs/libp11-kit0_0.25.3-4ubuntu2.2_amd64.deb
ADD --chmod=0644 --checksum=sha256:c8e86ef52e3a743dc67d90f4c6654f7f529deafa6a523fe9076e809785aeea18 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/p/pam/libpam-modules_1.5.3-5ubuntu5.7_amd64.deb /debs/libpam-modules_1.5.3-5ubuntu5.7_amd64.deb
ADD --chmod=0644 --checksum=sha256:e6753b038042cd007843cbc79a81e732d82d0d2415bcf78ff2120c50b5e54f82 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/p/pam/libpam-modules-bin_1.5.3-5ubuntu5.7_amd64.deb /debs/libpam-modules-bin_1.5.3-5ubuntu5.7_amd64.deb
ADD --chmod=0644 --checksum=sha256:879a23df25b1ba28801c9caf73f1ac36724bdff9834b5a0db7d0ac5ba6f8e191 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/p/pam/libpam-runtime_1.5.3-5ubuntu5.7_all.deb /debs/libpam-runtime_1.5.3-5ubuntu5.7_all.deb
ADD --chmod=0644 --checksum=sha256:1d7f54e77f0455ab5e607cd5e78b576801d8efdc66115e02cf3c6e708d093667 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/p/pam/libpam0g_1.5.3-5ubuntu5.7_amd64.deb /debs/libpam0g_1.5.3-5ubuntu5.7_amd64.deb
ADD --chmod=0644 --checksum=sha256:f41da7cb7e979d6b037ea92650c72ec8ec532ec3c93aa8d5b997207de56695ea https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/p/pcre2/libpcre2-8-0_10.42-4ubuntu2.2_amd64.deb /debs/libpcre2-8-0_10.42-4ubuntu2.2_amd64.deb
ADD --chmod=0644 --checksum=sha256:863d6abb089b2820ceba98e6b18f06eaacc55f9b05827001e7b4021a9a7b246c https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libp/libpng1.6/libpng16-16t64_1.6.43-5ubuntu0.7_amd64.deb /debs/libpng16-16t64_1.6.43-5ubuntu0.7_amd64.deb
ADD --chmod=0644 --checksum=sha256:8a73e2656ddcdb078e06e20abb5a92b182145e12376a9a9282db8374da34d228 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/p/procps/libproc2-0_4.0.4-4ubuntu3.3_amd64.deb /debs/libproc2-0_4.0.4-4ubuntu3.3_amd64.deb
ADD --chmod=0644 --checksum=sha256:33fc96f1e008d27c042a3db9bcd16f7f4d49e866f7a3141b758a799328dbdc3f https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libs/libseccomp/libseccomp2_2.5.5-1ubuntu3.1_amd64.deb /debs/libseccomp2_2.5.5-1ubuntu3.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:6abaa6c26f46ef17764c4a753e0e84de1cdadde5634fd2987621fdc617988d19 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libs/libselinux/libselinux1_3.5-2ubuntu2.1_amd64.deb /debs/libselinux1_3.5-2ubuntu2.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:e10cd93f0b6941566de04b860b723df57ca3fe4a9255a73b2be0d1dc7df2850e https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libs/libsemanage/libsemanage-common_3.5-1build5_all.deb /debs/libsemanage-common_3.5-1build5_all.deb
ADD --chmod=0644 --checksum=sha256:56102dcbd410416d03c5ffb80958f54ac63936f4d9eb3f6a98964e680a82ce37 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libs/libsemanage/libsemanage2_3.5-1build5_amd64.deb /debs/libsemanage2_3.5-1build5_amd64.deb
ADD --chmod=0644 --checksum=sha256:47272bab0c2fcc350431f9a8ae63afc49ce6d7e71e63c914639fbda6b1ca9f6a https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libs/libsepol/libsepol2_3.5-2build1_amd64.deb /debs/libsepol2_3.5-2build1_amd64.deb
ADD --chmod=0644 --checksum=sha256:84f33a780d27cce20a2cd925e7ce8498daba2dbc614d433548a19fbb2c5dac18 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/u/util-linux/libsmartcols1_2.39.3-9ubuntu6.6_amd64.deb /debs/libsmartcols1_2.39.3-9ubuntu6.6_amd64.deb
ADD --chmod=0644 --checksum=sha256:e3b6140b815970461c4312f1dc3d6b1f0d62d99f4ebe2ad087bffa630010035a https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/e/e2fsprogs/libss2_1.47.0-2.4~exp1ubuntu4.1_amd64.deb /debs/libss2_1.47.0-2.4~exp1ubuntu4.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:219f43b1cd836a4da550938db5fda93160d269d39a4edcf1f1ce698a470db797 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/o/openssl/libssl3t64_3.0.13-0ubuntu3.16_amd64.deb /debs/libssl3t64_3.0.13-0ubuntu3.16_amd64.deb
ADD --chmod=0644 --checksum=sha256:a51f8de7829211db961a31f02158058ad1a95f92ac6d0a5dff6350e2821c54c0 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/g/gcc-14/libstdc++6_14.2.0-4ubuntu2~24.04.1_amd64.deb /debs/libstdc++6_14.2.0-4ubuntu2~24.04.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:341983d7034366a9c2f34c2288805404802f2011032ffcdbcadb3194edbf161e https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/s/systemd/libsystemd0_255.4-1ubuntu8.19_amd64.deb /debs/libsystemd0_255.4-1ubuntu8.19_amd64.deb
ADD --chmod=0644 --checksum=sha256:f82c9ad142f952ea523bda5bfca7bb0802af3a50b8c0f0dd9ec18cdfa104bde7 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libt/libtasn1-6/libtasn1-6_4.19.0-3ubuntu0.24.04.2_amd64.deb /debs/libtasn1-6_4.19.0-3ubuntu0.24.04.2_amd64.deb
ADD --chmod=0644 --checksum=sha256:b67a6df2bdab61d273eabebd208bb6a3fb12618a390a067e1ee305a409ff03d9 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/n/ncurses/libtinfo6_6.4+20240113-1ubuntu2.2_amd64.deb /debs/libtinfo6_6.4+20240113-1ubuntu2.2_amd64.deb
ADD --chmod=0644 --checksum=sha256:bab9dc308d71f6a5d7b91a50503ff3de70d49bcdad5e3aacfcbf951c88bb9260 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/s/systemd/libudev1_255.4-1ubuntu8.19_amd64.deb /debs/libudev1_255.4-1ubuntu8.19_amd64.deb
ADD --chmod=0644 --checksum=sha256:203d7657b5f54633fba1a9c9b784d556ef83c9f6787b3185ba55a88e07b865a3 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libu/libunistring/libunistring5_1.1-2build1.1_amd64.deb /debs/libunistring5_1.1-2build1.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:7e2992d3a79fc05514dc5966558ee9c66a7214a47edf2a36017b9e2777528665 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/u/util-linux/libuuid1_2.39.3-9ubuntu6.6_amd64.deb /debs/libuuid1_2.39.3-9ubuntu6.6_amd64.deb
ADD --chmod=0644 --checksum=sha256:9102f73477081a9a57994c80587ca9760341f644ed51bdfa46f2248083d418b3 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libx/libx11/libx11-6_1.8.7-1ubuntu0.1_amd64.deb /debs/libx11-6_1.8.7-1ubuntu0.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:5cb70f7a8e7178e0bae4fd49eee49feaed623d2d821caf6ea5862b66f9e9630b https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libx/libx11/libx11-data_1.8.7-1ubuntu0.1_all.deb /debs/libx11-data_1.8.7-1ubuntu0.1_all.deb
ADD --chmod=0644 --checksum=sha256:e40d29f1d1a62393bacaedebe0da3d9006084152a9f7e5e029293f08ce1c5c80 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libx/libxau/libxau6_1.0.9-1build6_amd64.deb /debs/libxau6_1.0.9-1build6_amd64.deb
ADD --chmod=0644 --checksum=sha256:e1c6611d11ad7398326f1bf028afc34c3b14c51d917a3426b966ed4b9687fa58 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libx/libxcb/libxcb1_1.15-1ubuntu2_amd64.deb /debs/libxcb1_1.15-1ubuntu2_amd64.deb
ADD --chmod=0644 --checksum=sha256:bcd336fce11ce2a45f34d0f95e6980af22529f22147e8f98c156e5cee8ee42bb https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libx/libxdmcp/libxdmcp6_1.1.3-0ubuntu6_amd64.deb /debs/libxdmcp6_1.1.3-0ubuntu6_amd64.deb
ADD --chmod=0644 --checksum=sha256:45783969a9ece9d7b7b733b8c60981584c53c6bc5ee3b42d295d2f80d1285679 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libx/libxext/libxext6_1.3.4-1build2_amd64.deb /debs/libxext6_1.3.4-1build2_amd64.deb
ADD --chmod=0644 --checksum=sha256:6838f80980571efd51abd1a7b0f84c5d466c7a57b32bc98dd4b1801b2c358173 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libx/libxi/libxi6_1.8.1-1ubuntu0.1_amd64.deb /debs/libxi6_1.8.1-1ubuntu0.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:6dfbda7f30bc5c77515622aed7b24e44e38a3c6a317d981894ab1eaafe55bd39 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libx/libxrender/libxrender1_0.9.10-1.1ubuntu0.1_amd64.deb /debs/libxrender1_0.9.10-1.1ubuntu0.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:2340688e034d5dd3f5ec180b1bed32407de16db1679ce85cec3e2d34625f50dd https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libx/libxtst/libxtst6_1.2.3-1.1ubuntu0.1_amd64.deb /debs/libxtst6_1.2.3-1.1ubuntu0.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:75de256c2d162dfc541beb69a83f025742cd13329262af9059eff3ca42a53239 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/x/xxhash/libxxhash0_0.8.2-2build1_amd64.deb /debs/libxxhash0_0.8.2-2build1_amd64.deb
ADD --chmod=0644 --checksum=sha256:dfcf25061e07aad7efd3f4f880ba5ad4d4d09ebe7fc8cc77ab6b8a161d6d4727 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/libz/libzstd/libzstd1_1.5.5+dfsg2-2build1.1_amd64.deb /debs/libzstd1_1.5.5+dfsg2-2build1.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:393cb0ed5c12e5a6c0f8e1f0c035fbc5781c19321f43c7d10733c917fb17e01b https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/s/shadow/login_4.13+dfsg1-4ubuntu3.2_amd64.deb /debs/login_4.13+dfsg1-4ubuntu3.2_amd64.deb
ADD --chmod=0644 --checksum=sha256:dba74a557ae28b51b5a5190aefeef611cbf989211b1814282d58a1c536f43b5b https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/e/e2fsprogs/logsave_1.47.0-2.4~exp1ubuntu4.1_amd64.deb /debs/logsave_1.47.0-2.4~exp1ubuntu4.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:dc7f7f4dad4b48f6012ea65de3198d8376604afef39f06d65ec6167740e203c9 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/m/mawk/mawk_1.3.4.20240123-1build1_amd64.deb /debs/mawk_1.3.4.20240123-1build1_amd64.deb
ADD --chmod=0644 --checksum=sha256:09e929ceb9fc5d11757f28429b3151601c44db4c96e0bc5ad46c501c8d56f4f9 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/u/util-linux/mount_2.39.3-9ubuntu6.6_amd64.deb /debs/mount_2.39.3-9ubuntu6.6_amd64.deb
ADD --chmod=0644 --checksum=sha256:7a00fc1174fbc32ce68bfd2038ca4b8275dc2851f78e911180c0928534682b05 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/n/ncurses/ncurses-base_6.4+20240113-1ubuntu2.2_all.deb /debs/ncurses-base_6.4+20240113-1ubuntu2.2_all.deb
ADD --chmod=0644 --checksum=sha256:897a9d87aebfd92ed47223faef6ce40fa19196309ee98cfd8479ed38e5f75773 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/n/ncurses/ncurses-bin_6.4+20240113-1ubuntu2.2_amd64.deb /debs/ncurses-bin_6.4+20240113-1ubuntu2.2_amd64.deb
ADD --chmod=0644 --checksum=sha256:675b84971ffd4467707008c25ef7520f90ea7c23ef27b7a76b0dccf1d7c4dc3f https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/o/openssl/openssl_3.0.13-0ubuntu3.16_amd64.deb /debs/openssl_3.0.13-0ubuntu3.16_amd64.deb
ADD --chmod=0644 --checksum=sha256:139b51228c8065eefa3051f649d8480eb986f1cf629448e49d2eaf9813318412 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/s/shadow/passwd_4.13+dfsg1-4ubuntu3.2_amd64.deb /debs/passwd_4.13+dfsg1-4ubuntu3.2_amd64.deb
ADD --chmod=0644 --checksum=sha256:38045b6be63d521ab389b2fe619f0d22ad0582191605e6108a4c51b452090265 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/p/perl/perl-base_5.38.2-3.2ubuntu0.7_amd64.deb /debs/perl-base_5.38.2-3.2ubuntu0.7_amd64.deb
ADD --chmod=0644 --checksum=sha256:08d7baeff0285804178a8ed99b49514f210d38881bd118157cd9e222646c17a5 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/p/procps/procps_4.0.4-4ubuntu3.3_amd64.deb /debs/procps_4.0.4-4ubuntu3.3_amd64.deb
ADD --chmod=0644 --checksum=sha256:5406c0950df2653be3d4acaf9f169c51d30cf4a617b63423e64d2853b0d72b5c https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/s/sed/sed_4.9-2ubuntu0.24.04.1_amd64.deb /debs/sed_4.9-2ubuntu0.24.04.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:410c29ff82c6916d14e235b511287e67a45cb78d509b19aab48608acdc941254 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/s/sensible-utils/sensible-utils_0.0.22_all.deb /debs/sensible-utils_0.0.22_all.deb
ADD --chmod=0644 --checksum=sha256:03cf5c9c28a5d186fb7f5214e464f831ff28177695cbb61e66083237267a047e https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/s/sysvinit/sysvinit-utils_3.08-6ubuntu3_amd64.deb /debs/sysvinit-utils_3.08-6ubuntu3_amd64.deb
ADD --chmod=0644 --checksum=sha256:fdf41a87936824e50c8ac11b0b22d1395aeb0754feef2dae5575b5d5a93793ec https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/t/tar/tar_1.35+dfsg-3ubuntu0.4_amd64.deb /debs/tar_1.35+dfsg-3ubuntu0.4_amd64.deb
ADD --chmod=0644 --checksum=sha256:9e6592d18ebbe2ac04f931089bb1d01836fc9702eb2514e3ad4a65eac5b50ca3 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/t/tzdata/tzdata_2026f-0ubuntu0.24.04.1_all.deb /debs/tzdata_2026f-0ubuntu0.24.04.1_all.deb
ADD --chmod=0644 --checksum=sha256:36de43b15853ccae0028e9a767613770c704833f82586f28eb262f0311adb8a8 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/u/ubuntu-keyring/ubuntu-keyring_2023.11.28.1_all.deb /debs/ubuntu-keyring_2023.11.28.1_all.deb
ADD --chmod=0644 --checksum=sha256:159f3e9327c76644f3464df9e4df548077cdbf74c4affccdb9cb24a6ceb53415 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/u/unminimize/unminimize_0.2.1_amd64.deb /debs/unminimize_0.2.1_amd64.deb
ADD --chmod=0644 --checksum=sha256:08eb17ba3b83378ed1e73d8335d0ce03b429c0bbeb07e374f536234edab02465 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/u/util-linux/util-linux_2.39.3-9ubuntu6.6_amd64.deb /debs/util-linux_2.39.3-9ubuntu6.6_amd64.deb
ADD --chmod=0644 --checksum=sha256:b545fa5196dd7467ba3770d6ce575abcd7941071961ea9f7535a319d9d20fd46 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/x/xorg/x11-common_7.7+23ubuntu3_all.deb /debs/x11-common_7.7+23ubuntu3_all.deb
ADD --chmod=0644 --checksum=sha256:376249c8de139568221dbb242318cc8cb8f02299e3a62b7432948e1754fbddf9 https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/pool/main/z/zlib/zlib1g_1.3.dfsg-3.1ubuntu2.3_amd64.deb /debs/zlib1g_1.3.dfsg-3.1ubuntu2.3_amd64.deb

# Proposal to append after the complete keycloak_source_build and
# runtime_os_packages stages. This file does not select a deployment.

FROM ubuntu:24.04@sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a AS runtime_verified_jre
ADD --checksum=sha256:18f44fab9065217f3ba61d0eef8a7b5f3c3713aa7293001b0d4ac10ede3850f0 https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jre_x64_linux_hotspot_21.0.13.1_2.tar.gz /tmp/vendor-jre.tar.gz
COPY infra/keycloak/runtime/install-jre.sh /tmp/install-jre.sh
RUN bash /tmp/install-jre.sh /tmp/vendor-jre.tar.gz /out/jre

FROM keycloak_source_build AS runtime_probe_build
COPY infra/keycloak/runtime/RuntimeFence.java /tmp/RuntimeFence.java
RUN mkdir -p /out/runtime-fence && javac --release 21 -d /out/runtime-fence /tmp/RuntimeFence.java

FROM ubuntu:24.04@sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a AS runtime_operating_system
COPY --from=runtime_os_packages /debs /tmp/runtime-debs
COPY infra/keycloak/runtime/deb-files.sha256 infra/keycloak/runtime/expected-packages.tsv infra/keycloak/runtime/assert-offline-network.sh /tmp/runtime-inputs/
COPY infra/keycloak/runtime/install-runtime-packages.sh /tmp/runtime-inputs/install-runtime-packages.sh
RUN --network=none ACCESSLOBBY_OWNED_RUNTIME_BUILD=1 bash /tmp/runtime-inputs/install-runtime-packages.sh /tmp/runtime-inputs /tmp/runtime-debs \
    && rm -rf /tmp/runtime-debs /tmp/runtime-inputs

FROM runtime_operating_system AS accesslobby_owned_iam
LABEL org.opencontainers.image.version="26.8.2-accesslobby.guava1" \
      org.opencontainers.image.source="https://github.com/WB-DevWorld/AccessLobby" \
      io.accesslobby.iam.upstream-revision="e514445f9dcdabc5bdcf67cab56c1e49655de067" \
      io.accesslobby.iam.patched-pom-sha256="9da3cfe0c5bb3dd40b9979a4b5ce19428a29ebf073f491b7a6a6cb9db004db0d" \
      org.opencontainers.image.vendor="AccessLobby" \
      org.opencontainers.image.description="AccessLobby-owned Keycloak source build and pinned archive JRE; qualification required" \
      org.opencontainers.image.base.name="docker.io/library/ubuntu:24.04" \
      org.opencontainers.image.base.digest="sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a"
ENV JAVA_HOME=/opt/java/openjdk \
    HOME=/opt/keycloak \
    PATH=/opt/java/openjdk/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    KC_RUN_IN_CONTAINER=true
COPY --from=runtime_verified_jre /out/jre /opt/java/openjdk
# Full new distribution only: no stale jars from an earlier Keycloak image.
COPY --from=keycloak_source_build --chown=1000:0 /out/keycloak /opt/keycloak
COPY --from=keycloak_source_build /out/source-build-proof/source-build.properties /opt/accesslobby-source-build/source-build.properties
COPY --chown=1000:0 infra/keycloak/themes/accesslobby /opt/keycloak/themes/accesslobby
COPY --from=runtime_probe_build /out/runtime-fence /opt/accesslobby-runtime
COPY infra/keycloak/runtime/verify-runtime.sh infra/keycloak/runtime/check-native-libraries.sh /opt/accesslobby-runtime/
COPY infra/keycloak/runtime/runtime-inputs.json infra/keycloak/runtime/packages.lock.json /opt/accesslobby-runtime/
RUN set -eu; \
    if getent passwd keycloak >/dev/null; then test "$(id -u keycloak)" = 1000; \
    elif getent passwd 1000 >/dev/null; then \
      prior_user="$(getent passwd 1000 | cut -d: -f1)"; \
      usermod --login keycloak --home /opt/keycloak --shell /bin/bash --gid 0 "$prior_user"; \
    else useradd --uid 1000 --gid 0 --home-dir /opt/keycloak --shell /bin/bash keycloak; fi; \
    install -d -o 1000 -g 0 -m 0750 /opt/keycloak/data; \
    chmod 0555 /opt/accesslobby-runtime/verify-runtime.sh /opt/accesslobby-runtime/check-native-libraries.sh
USER 1000:0
WORKDIR /
# This separate process verifies the owned runtime; it does not certify the engine.
RUN /opt/accesslobby-runtime/verify-runtime.sh
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
