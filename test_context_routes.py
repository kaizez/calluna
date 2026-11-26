from __future__ import annotations

import importlib.util
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TEST_DIR = tempfile.TemporaryDirectory(prefix="calluna-tests-")
DB_PATH = Path(TEST_DIR.name) / "context.sqlite3"
os.environ["VOICE_CONTEXT_DB"] = str(DB_PATH)
os.environ["VOICE_LIVE_PAGE_ORIGINS"] = "http://testserver"
os.environ["VOICE_PROFILE"] = ""
sys.path.insert(0, str(ROOT))

from starlette.testclient import TestClient  # noqa: E402

spec = importlib.util.spec_from_file_location("voice_context_routes_test_app", ROOT / "live_server.py")
app_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(app_module)


class VoiceContextRoutesTest(unittest.TestCase):
    def setUp(self):
        app_module.context_store.clear_context()
        self.client = TestClient(app_module.app)
        self.headers = {"Origin": "http://testserver"}

    def test_autosaved_context_is_shared_and_summarized(self):
        call_id = "call-" + uuid.uuid4().hex
        started = self.client.post("/context/start", headers=self.headers, json={"call_id": call_id})
        self.assertEqual(started.status_code, 200)
        turns = [
            {"turn_id": f"{call_id}:0", "sequence": 0, "role": "user", "text": "Can you carry over our previous live chat?"},
            {"turn_id": f"{call_id}:1", "sequence": 1, "role": "assistant", "text": "The recap is saved on the server and will be included next call."},
        ]
        for turn in turns:
            response = self.client.post("/context/turn", headers=self.headers, json={"call_id": call_id, **turn})
            self.assertEqual(response.status_code, 200, response.text)
        first = self.client.get("/context", headers=self.headers).json()["previous"]
        self.assertIn("previous live chat", first["summary"])
        self.assertIn("saved on the server", first["summary"])
        self.assertEqual(first["status"], "interrupted")
        second_client = TestClient(app_module.app)
        second = second_client.get("/context", headers=self.headers).json()["previous"]
        self.assertEqual(second["call_id"], call_id)
        self.assertEqual(second["summary"], first["summary"])

    def test_pagehide_snapshot_preserves_interrupted_call(self):
        call_id = "call-" + uuid.uuid4().hex
        self.client.post("/context/start", headers=self.headers, json={"call_id": call_id})
        response = self.client.post(
            "/context/snapshot",
            headers=self.headers,
            json={"call_id": call_id, "turns": [{"sequence": 0, "role": "user", "text": "Chrome got swiped away during the call."}]},
        )
        self.assertEqual(response.status_code, 200, response.text)
        saved = self.client.get("/context", headers=self.headers).json()["previous"]
        self.assertEqual(saved["status"], "interrupted")
        self.assertIn("swiped away", saved["summary"])

    def test_legacy_browser_context_can_be_imported_and_cleared(self):
        response = self.client.post(
            "/context/import",
            headers=self.headers,
            json={"transcript": "User: We discussed memory carryover.\nAssistant: The previous call recap is now saved."},
        )
        self.assertEqual(response.status_code, 200, response.text)
        saved = self.client.get("/context", headers=self.headers).json()["previous"]
        self.assertIn("memory carryover", saved["summary"])
        self.assertEqual(self.client.delete("/context", headers=self.headers).status_code, 200)
        self.assertIsNone(self.client.get("/context", headers=self.headers).json()["previous"])

    def test_context_routes_reject_untrusted_origin(self):
        self.assertEqual(self.client.get("/context").status_code, 403)
        self.assertEqual(
            self.client.post("/context/start", headers={"Origin": "https://attacker.invalid"}, json={"call_id": "call-12345678"}).status_code,
            403,
        )

    def test_health_and_public_config(self):
        health = self.client.get("/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json(), {"ok": True, "service": "calluna"})
        config = self.client.get("/config").json()
        self.assertEqual(config["name"], "Calluna")
        self.assertIsNone(config["profile"])

    def test_ui_contains_server_recap_and_clear_control(self):
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn('id="contextSummary"', response.text)
        self.assertIn("Previous-call recap attached to the live voice session", response.text)


if __name__ == "__main__":
    unittest.main(verbosity=2)
