"""Put the installable plugin and its update notice on AccessLobby's website, or check what is there.

  python3 scripts/publish.py --tested 7.1 --notes "What changed, in one or two sentences."
  python3 scripts/publish.py --check
  python3 scripts/publish.py --site https://staging.accesslobby.com

The website serves apps/web/public/downloads/wordpress/. WordPress sites read latest.json from the live
website, so a version reaches them only after a production install. --check compares file contents, not
ZIP bytes, because compression differs between Python builds. --site reads an installed website and expects
the exact files of this checkout.
"""
from pathlib import Path
import argparse
import hashlib
import json
import re
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT.parents[1] / 'apps/web/public/downloads/wordpress'
BASE = 'https://app.accesslobby.com/downloads/wordpress/'


def header(name: str) -> str:
    text = (ROOT / 'accesslobby-sso.php').read_text(encoding='utf-8')
    return re.search(r'^ \* ' + re.escape(name) + r': (\S+)$', text, re.M).group(1)


def package(output: Path) -> None:
    subprocess.run([sys.executable, str(ROOT / 'scripts/package.py'), '--output', str(output)], check=True, stdout=subprocess.DEVNULL)


def contents(path: Path) -> dict[str, bytes]:
    with zipfile.ZipFile(path) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def check() -> None:
    version = header('Version')
    notice = json.loads((TARGET / 'latest.json').read_text(encoding='utf-8'))
    name = f'accesslobby-sso-{version}.zip'
    assert notice['version'] == version, f"latest.json offers {notice['version']}, the source is {version}: run scripts/publish.py"
    assert notice['package'] == BASE + name and notice['requires'] == header('Requires at least') and notice['requires_php'] == header('Requires PHP')
    published = TARGET / name
    assert hashlib.sha256(published.read_bytes()).hexdigest() == notice['sha256'], 'latest.json has another checksum'
    with tempfile.TemporaryDirectory() as work:
        package(Path(work) / name)
        assert contents(Path(work) / name) == contents(published), 'The published ZIP is not built from this source: run scripts/publish.py'
    assert sorted(path.name for path in TARGET.iterdir()) == sorted([name, 'latest.json']), 'Only the current version is served'
    print('PUBLISHED_PACKAGE_PASS', version, notice['sha256'])


def read(url: str) -> bytes:
    # The proxy in front of the public hosts refuses Python's default client name.
    request = urllib.request.Request(url, headers={'User-Agent': 'accesslobby-preflight/1.0', 'Cache-Control': 'no-cache'})
    with urllib.request.urlopen(request, timeout=20) as response:
        assert response.status == 200 and response.geturl() == url, f'{url} does not answer directly'
        return response.read(5 * 1024 * 1024)


def check_site(origin: str) -> None:
    assert re.fullmatch(r'https://[a-z0-9.-]+|http://127\.0\.0\.1:\d+', origin), 'Give an HTTPS origin without a path'
    for path in sorted(TARGET.iterdir()):
        assert read(f'{origin}/downloads/wordpress/{path.name}') == path.read_bytes(), f'{origin} serves another {path.name}'
    notice = json.loads((TARGET / 'latest.json').read_text(encoding='utf-8'))
    guide = read(origin + '/developers/wordpress').decode('utf-8')
    file = notice['package'].removeprefix(BASE)
    assert f'href="/downloads/wordpress/{file}"' in guide and notice['sha256'] in guide, 'The guide does not offer this package'
    print('INSTALLED_PACKAGE_PASS', origin, notice['version'], notice['sha256'])


parser = argparse.ArgumentParser()
parser.add_argument('--check', action='store_true')
parser.add_argument('--site')
parser.add_argument('--tested')
parser.add_argument('--notes')
args = parser.parse_args()
if args.site:
    check_site(args.site)
    raise SystemExit
if not args.check:
    if not args.tested or not args.notes:
        parser.error('--tested and --notes are required')
    TARGET.mkdir(parents=True, exist_ok=True)
    for old in TARGET.glob('accesslobby-sso-*.zip'):
        old.unlink()
    name = f"accesslobby-sso-{header('Version')}.zip"
    package(TARGET / name)
    (TARGET / f'{name}.sha256').unlink()
    (TARGET / 'latest.json').write_text(json.dumps({
        'contract': 'accesslobby.wordpress-plugin.v1', 'version': header('Version'), 'package': BASE + name,
        'sha256': hashlib.sha256((TARGET / name).read_bytes()).hexdigest(), 'requires': header('Requires at least'),
        'requires_php': header('Requires PHP'), 'tested': args.tested, 'notes': args.notes}, indent=2) + '\n', encoding='utf-8')
check()
