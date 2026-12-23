#!/bin/sh
# Rebuild languages/accesslobby-sso.pot after changing visible text. Usage: scripts/make-pot.sh /path/to/wp-cli.phar
set -eu
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp -r accesslobby-sso.php functions.php src blocks assets "$work/"
WP_CLI_ALLOW_ROOT=1 php "$1" i18n make-pot "$work" "$work/out.pot" --slug=accesslobby-sso --domain=accesslobby-sso \
  --headers='{"Report-Msgid-Bugs-To":"https://app.accesslobby.com/developers/wordpress","POT-Creation-Date":""}'
mkdir -p languages
mv "$work/out.pot" languages/accesslobby-sso.pot
