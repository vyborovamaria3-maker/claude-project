from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import verify_intelligence as verification


class WorkerCredentialVerificationTests(unittest.TestCase):
    def test_installed_node_declarations_do_not_hide_worker_credentials(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            worker = root / "intelligence"
            declaration = worker / "node_modules" / "undici-types" / "cookies.d.ts"
            declaration.parent.mkdir(parents=True)
            declaration.write_text("export {};", encoding="utf-8")
            with patch.object(verification, "ROOT", root), patch.object(verification, "INTELLIGENCE", worker):
                verification._verify_credential_files()
                for relative in (".env", "providers/session.key", "runtime/cookies.json",
                                 "node_modules-copy/cookies.json"):
                    with self.subTest(relative=relative):
                        credential = worker / relative
                        credential.parent.mkdir(parents=True, exist_ok=True)
                        credential.write_text("fixture", encoding="utf-8")
                        try:
                            with self.assertRaises(verification.VerificationError):
                                verification._verify_credential_files()
                        finally:
                            credential.unlink()
