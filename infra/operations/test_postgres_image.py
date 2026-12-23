"""Every place that names PostgreSQL must name the one pinned image."""
from pathlib import Path
import re
import tempfile
import unittest

import inspect_native_postgres
import postgres_image

ROOT = Path(__file__).resolve().parents[2]
REFERENCE = re.compile(r'(?<![\w./-])postgres:\d[\w.@:-]*')


class PostgresImageTests(unittest.TestCase):
    def test_every_compose_file_workflow_and_fixture_names_the_pinned_image(self):
        files = [*ROOT.glob('compose*.yaml'), *ROOT.glob('infra/compose*.yaml'), *ROOT.glob('.github/workflows/*.yml'),
                 ROOT / 'infra/operations/native-postgres-fixture/Dockerfile', ROOT / 'infra/production/database/Dockerfile']
        found = {str(path.relative_to(ROOT)): set(REFERENCE.findall(path.read_text())) for path in files}
        found = {path: references for path, references in found.items() if references}
        self.assertGreaterEqual(len(found), 6)
        for path, references in found.items():
            with self.subTest(path=path):
                self.assertEqual(references, {postgres_image.POSTGRES_IMAGE},
                                 'Update every PostgreSQL reference together with compose.dokploy.yaml')

    def test_archive_reader_matches_the_pinned_release(self):
        self.assertEqual(inspect_native_postgres.VERSION, postgres_image.POSTGRES_VERSION,
                         'Update VERSION, keep the previous release in ARCHIVE_VERSIONS')

    def test_a_tag_without_a_digest_or_two_different_images_are_refused(self):
        pin = postgres_image.POSTGRES_IMAGE
        with tempfile.TemporaryDirectory() as directory:
            compose = Path(directory) / 'compose.yaml'
            for lines in (['postgres:17.12'], [pin, pin.replace('17.', '16.')], [pin.replace('postgres:17', 'postgres:18')], []):
                compose.write_text(''.join('    image: ' + line + '\n' for line in lines))
                with self.subTest(lines=lines), self.assertRaises(ValueError):
                    postgres_image.pinned_image(compose)


if __name__ == '__main__':
    unittest.main()
