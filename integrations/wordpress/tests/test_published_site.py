"""publish.py --site accepts only a website that offers exactly this checkout's package."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
DOWNLOADS = ROOT.parents[1] / 'apps/web/public/downloads/wordpress'


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class PublishedSiteTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.site = Path(work.name)
        shutil.copytree(DOWNLOADS, self.site / 'downloads/wordpress')
        notice = json.loads((DOWNLOADS / 'latest.json').read_text())
        self.file = notice['package'].rsplit('/', 1)[1]
        (self.site / 'developers').mkdir()
        self.guide = self.site / 'developers/wordpress'
        self.guide.write_text(f'<a href="/downloads/wordpress/{self.file}">Download</a><code>{notice["sha256"]}</code>')
        server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(self.site)))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.origin = f'http://127.0.0.1:{server.server_port}'

    def check(self, origin=None):
        return subprocess.run([sys.executable, str(ROOT / 'scripts/publish.py'), '--site', origin or self.origin],
                              capture_output=True, text=True, env={'no_proxy': '127.0.0.1'})

    def test_the_exact_package_passes(self):
        done = self.check()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('INSTALLED_PACKAGE_PASS', done.stdout)

    def test_another_package_fails(self):
        (self.site / 'downloads/wordpress' / self.file).write_bytes(b'another file')
        self.assertIn('serves another', self.check().stderr)

    def test_a_guide_without_the_package_fails(self):
        self.guide.write_text('Not found')
        self.assertIn('does not offer this package', self.check().stderr)

    def test_only_a_plain_origin_is_read(self):
        for origin in ['http://example.test', self.origin + '/path', 'https://user@example.test']:
            self.assertIn('HTTPS origin', self.check(origin).stderr)


if __name__ == '__main__':
    unittest.main()
