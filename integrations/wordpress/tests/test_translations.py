"""Every translatable sentence in the plugin must be in the shipped translation template."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]
CALL = re.compile(r"\b(?:__|_e|esc_html__|esc_attr__|esc_html_e|esc_attr_e)\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*'accesslobby-sso'")


class TranslationTemplate(unittest.TestCase):
    def test_template_is_current(self):
        entries = re.findall(r'^msgid ((?:"(?:[^"\\]|\\.)*"\n)+)', (ROOT / 'languages/accesslobby-sso.pot').read_text(encoding='utf-8'), re.M)
        known = {re.sub(r'\\(.)', r'\1', ''.join(line[1:-1] for line in entry.splitlines())) for entry in entries}
        used = {re.sub(r"\\(['\\])", r'\1', text) for file in sorted((ROOT / 'src').glob('*.php'))
                for text in CALL.findall(file.read_text(encoding='utf-8'))}
        self.assertGreater(len(used), 100)
        self.assertEqual(sorted(used - known), [], 'Run scripts/make-pot.sh')


if __name__ == '__main__':
    unittest.main()
