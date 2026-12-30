from __future__ import annotations

from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class ProvisionerEntrypointTests(unittest.TestCase):
    def test_isolated_script_resolves_app_from_outside_the_package(self) -> None:
        script = Path(__file__).resolve().parents[1] / "scripts/provision_admin_postgres.py"
        code = """
import runpy, sys
import psycopg
module = runpy.run_path(sys.argv[1], run_name='fixture_provisioner')
try:
    module['provision_schema'](
        migrator_dsn='invalid-connection-without-equals',
        runtime_dsn='invalid-connection-without-equals',
        app_user='fixture_app', migrator_user='fixture_migrator', backup_user='fixture_backup',
    )
except psycopg.ProgrammingError:
    # Application imports succeeded. Invalid conninfo is rejected locally,
    # before opening any database connection or changing any state.
    print('PROVISIONER_APPLICATION_IMPORT_OK')
else:
    raise AssertionError('Invalid fixture conninfo was accepted')
"""
        with tempfile.TemporaryDirectory() as working:
            result = subprocess.run([sys.executable, "-I", "-c", code, str(script)],
                                    cwd=working, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("PROVISIONER_APPLICATION_IMPORT_OK", result.stdout)
