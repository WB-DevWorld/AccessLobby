"""Storage XML cannot acquire authority through an encoded DTD or entity."""
import unittest

from ops_core import OpsError
from s3_store import xml_document


class StorageXmlTests(unittest.TestCase):
    def test_encoded_internal_entities_are_refused_before_listing_values(self):
        xml = ('<?xml version="1.0" encoding="UTF-16"?>'
               '<!DOCTYPE ListBucketResult [<!ENTITY p "approved-prefix/">]>'
               '<ListBucketResult><Prefix>&p;</Prefix>'
               '<IsTruncated>false</IsTruncated></ListBucketResult>')
        for encoding in ('utf-16', 'utf-16-le', 'utf-16-be'):
            with self.subTest(encoding=encoding):
                body = xml.encode(encoding)
                self.assertNotIn(b'<!', body)
                with self.assertRaisesRegex(OpsError, '^invalid_storage_response$'):
                    xml_document(body)

    def test_encoded_doctype_without_entities_is_also_refused(self):
        body = ('<?xml version="1.0" encoding="UTF-16"?>'
                '<!DOCTYPE ListBucketResult><ListBucketResult/>').encode('utf-16')
        with self.assertRaisesRegex(OpsError, '^invalid_storage_response$'):
            xml_document(body)

    def test_plain_utf8_declarations_and_malformed_xml_remain_refused(self):
        for body in (b'<!DOCTYPE x><x/>', b'<!--comment--><x/>', b'<x>'):
            with self.subTest(body=body):
                with self.assertRaisesRegex(OpsError, '^invalid_storage_response$'):
                    xml_document(body)

    def test_valid_namespaced_storage_xml_retains_its_values(self):
        root = xml_document(b'<ListBucketResult xmlns="urn:s3"><Prefix>approved/</Prefix>'
                            b'<Contents><Key>approved/object</Key><Size>3</Size></Contents>'
                            b'</ListBucketResult>')
        self.assertEqual(root.tag, 'ListBucketResult')
        self.assertEqual(root.findtext('Prefix'), 'approved/')
        self.assertEqual(root.findtext('Contents/Key'), 'approved/object')

    def test_valid_encoded_xml_is_not_confused_with_a_dtd(self):
        body = ('<?xml version="1.0" encoding="UTF-16"?>'
                '<ListBucketResult><Prefix>approved/</Prefix></ListBucketResult>').encode('utf-16')
        self.assertEqual(xml_document(body).findtext('Prefix'), 'approved/')

    def test_unsupported_or_mismatched_encoding_has_only_the_safe_error(self):
        for encoding in ('unknown-private-encoding', 'UTF-32'):
            with self.subTest(encoding=encoding):
                body = ('<?xml version="1.0" encoding="' + encoding + '"?><x/>').encode()
                with self.assertRaisesRegex(OpsError, '^invalid_storage_response$'):
                    xml_document(body)


if __name__ == '__main__':
    unittest.main()
