import os
import re
import unittest


SCHEMA = os.path.abspath(os.path.join(
    os.path.dirname(__file__), '..', '..', 'supabase', 'schema.sql'))


class TestSupabaseSchema(unittest.TestCase):
    def test_drop_policy_statements_use_valid_postgres_form(self):
        with open(SCHEMA, encoding='utf-8') as source:
            lines = source.readlines()
        statements = [
            line.strip() for line in lines
            if re.match(r'\s*drop\s+policy\b', line, re.IGNORECASE)
        ]
        self.assertTrue(statements)
        for statement in statements:
            with self.subTest(statement=statement):
                self.assertRegex(
                    statement,
                    r'^drop\s+policy\s+if\s+exists\s+"[^"]+"\s+on\s+'
                    r'(?:public\.)?[a-z_][a-z0-9_]*;$',
                )


if __name__ == '__main__':
    unittest.main()
