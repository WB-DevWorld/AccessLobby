#!/usr/bin/env bash
# Builds AccessLobby's sign-in checks (SIC-001) with the compiler of the image's own Java.
# usage: build.sh <Keycloak folder> <source folder> <jar to write>
set -euo pipefail
home=$1 source=$2 jar=$3
work=$(mktemp -d); trap 'rm -rf -- "$work"' EXIT
libraries=$(printf '%s:' "$home"/lib/lib/main/*.jar)
java -m jdk.compiler/com.sun.tools.javac.Main -proc:none -Xlint:all -Werror -cp "$libraries" -d "$work" "$source"/com/accesslobby/keycloak/signin/*.java
cp -R "$source/META-INF" "$work/"
java -m jdk.jartool/sun.tools.jar.Main --create --file "$jar" --date 2026-01-01T00:00:00Z -C "$work" .
