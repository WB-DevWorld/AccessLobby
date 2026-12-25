#!/usr/bin/env bash
# Builds the helper that lets reconcile-realm.sh run all its admin commands in one Java
# process, with the compiler of the image's own Java. Fails when an upgrade changes kcadm.
# usage: build.sh <Keycloak folder> <source folder>
set -euo pipefail
client=$1/bin/client source=$2
work=$(mktemp -d); trap 'rm -rf -- "$work"' EXIT
java -m jdk.compiler/com.sun.tools.javac.Main -proc:none -cp "$(echo "$client"/keycloak-admin-cli-[0-9]*.jar)" -d "$work" "$source/AdminSession.java"
java -m jdk.jartool/sun.tools.jar.Main --create --file "$client/accesslobby-admin-session.jar" --date 2026-01-01T00:00:00Z -C "$work" .
