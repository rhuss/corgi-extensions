"""Black-box tests for corgi-refresh.

Run from this folder: python3 -m unittest -v

Each test runs the script in a temporary state folder with a fake `corgi` on
PATH. The fake checks its arguments and writes stdin to accounts.json, which
is what a successful `corgi account refresh -i -` does, so drift, removal and
failure paths run end to end without touching a real Corgi.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "corgi-refresh"

FAKE_CORGI = """#!/bin/sh
[ "$*" = "account refresh -i - --readonly aprofile" ] || { echo "unexpected args: $*" >&2; exit 64; }
if [ -n "${FAKE_CORGI_EXIT:-}" ]; then cat >/dev/null; exit "$FAKE_CORGI_EXIT"; fi
mkdir -p "$XDG_STATE_HOME/corgi"
cat > "$XDG_STATE_HOME/corgi/accounts.json"
"""


def profile(harness, name, label, flavors=(), yolo=False):
    """A profile of the export document. A flavor is a name, whose effective
    YOLO is the profile's (as aprofile reports it), or a (name, yolo) pair."""
    def flavor(entry):
        flavor_name, flavor_yolo = entry if isinstance(entry, tuple) else (entry, yolo)
        return {"name": flavor_name, "label": f"{flavor_name} · {label}", "yolo": flavor_yolo}

    return {
        "harness": harness,
        "name": name,
        "label": label,
        "config_dir": f"/profiles/{harness}/{name}",
        "wrapper_path": f"/bin/{harness}-{name}",
        "yolo": yolo,
        "flavors": [flavor(f) for f in flavors],
    }


def document(*profiles):
    return {"version": 1, "target": "corgi", "profiles": list(profiles)}


class CorgiRefreshTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.state = root / "state"
        bin_dir = root / "bin"
        bin_dir.mkdir()
        fake = bin_dir / "corgi"
        fake.write_text(FAKE_CORGI)
        fake.chmod(0o755)
        self.env = {"PATH": f"{bin_dir}:/usr/bin:/bin", "XDG_STATE_HOME": str(self.state), "HOME": str(root)}

    def tearDown(self):
        self.tmp.cleanup()

    def run_adapter(self, doc, *args, env=None):
        stdin = doc if isinstance(doc, str) else json.dumps(doc)
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            input=stdin, capture_output=True, text=True, env={**self.env, **(env or {})},
        )

    @property
    def accounts_path(self):
        return self.state / "corgi" / "accounts.json"

    def accounts(self):
        return json.loads(self.accounts_path.read_text())["accounts"]

    def set_accounts(self, accounts):
        self.accounts_path.parent.mkdir(parents=True, exist_ok=True)
        self.accounts_path.write_text(json.dumps({"accounts": accounts}))

    def test_first_push_translates_profiles(self):
        doc = document(
            profile("codex", "enmaas", "Codex GLM (private)", flavors=("deepseek", "default")),
            profile("claude", "private", "Claude Opus (private)", yolo=True),
            profile("pi", "work", "Pi Work", flavors=("deep",)),
            profile("opencode", "dev", "OpenCode Dev"),
        )
        run = self.run_adapter(doc)
        self.assertEqual(run.returncode, 0, run.stderr)
        accounts = self.accounts()
        self.assertEqual(sorted(accounts), ["claude/private", "codex/enmaas", "pi/work"], "opencode must be skipped")
        codex = accounts["codex/enmaas"]
        self.assertEqual(codex["label"], "GLM · private")
        self.assertEqual(codex["command"], ["/bin/codex-enmaas"])
        self.assertEqual(codex["dir"], "/profiles/codex/enmaas")
        self.assertEqual(list(codex["launches"]), ["deepseek"], "the reserved name default is skipped")
        self.assertEqual(
            codex["launches"]["deepseek"],
            {"label": "deepseek · private", "env": [["APROFILE_FLAVOR", "deepseek"]]},
        )
        self.assertEqual(accounts["claude/private"]["label"], "Opus · private")
        self.assertIs(accounts["claude/private"]["yolo"], True)
        self.assertNotIn("launches", accounts["claude/private"])
        # Without a trailing group, flavor rows put the flavor before the label.
        self.assertEqual(accounts["pi/work"]["label"], "Work")
        self.assertEqual(accounts["pi/work"]["launches"]["deep"]["label"], "deep · Work")
        state = self.state / "corgi-extensions"
        self.assertEqual(json.loads((state / "owned.json").read_text()),
                         ["/profiles/claude/private", "/profiles/codex/enmaas", "/profiles/pi/work/agent"])
        self.assertEqual(json.loads((state / "last-push.corgi.json").read_text())["accounts"], accounts)

    def test_pi_account_is_the_agent_folder(self):
        """Corgi's Pi folder is PI_CODING_AGENT_DIR, which aprofile keeps at
        <profile>/agent. A push from before this rule, or a hand-registered
        account, may still name the profile folder: neither stays behind."""
        doc = document(profile("pi", "work", "Pi Work"), profile("codex", "work", "Codex Work"))
        old = {"provider": "pi", "dir": "/profiles/pi/work", "label": "Work", "command": ["/bin/pi-work"]}
        codex = {"provider": "codex", "dir": "/profiles/codex/work", "label": "Work", "command": ["/bin/codex-work"]}
        by_hand = {"provider": "pi", "dir": "/profiles/pi/work", "label": "By hand"}
        want = {"codex/work": codex, "pi/work": {**old, "dir": "/profiles/pi/work/agent"}}
        state = self.state / "corgi-extensions"
        for name, before in (("first push", None), ("push after an old one", {"codex/work": codex, "pi/work": old})):
            with self.subTest(name):
                if before is None:
                    self.set_accounts({"pi/mine": by_hand})
                else:
                    self.set_accounts(before)
                    (state / "last-push.corgi.json").write_text(json.dumps({"accounts": before}))
                    (state / "owned.json").write_text(json.dumps(["/profiles/codex/work", "/profiles/pi/work"]))
                run = self.run_adapter(doc)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertEqual(self.accounts(), want)
                self.assertEqual(json.loads((state / "owned.json").read_text()),
                                 ["/profiles/codex/work", "/profiles/pi/work/agent"])
                if before is None:
                    self.assertIn("replaces these Corgi-registered accounts for aprofile folders: pi/mine", run.stderr)
        # Unmarking the profile removes the account at the new folder too.
        run = self.run_adapter(document(profile("codex", "work", "Codex Work")))
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(sorted(self.accounts()), ["codex/work"])

    def test_yolo_only_when_aprofile_turns_it_on(self):
        doc = document(
            profile("claude", "off", "Off", flavors=("plain", ("wild", True))),
            profile("codex", "on", "On", yolo=True, flavors=("inherit", ("careful", False))),
        )
        run = self.run_adapter(doc)
        self.assertEqual(run.returncode, 0, run.stderr)
        accounts = self.accounts()
        off = accounts["claude/off"]
        self.assertNotIn("yolo", off, "without aprofile YOLO, Corgi's own toggle decides")
        self.assertNotIn("yolo", off["launches"]["plain"])
        self.assertIs(off["launches"]["wild"]["yolo"], True)
        on = accounts["codex/on"]
        self.assertIs(on["yolo"], True)
        self.assertIs(on["launches"]["inherit"]["yolo"], True)
        self.assertIs(on["launches"]["careful"]["yolo"], False, "an explicit off overrides the account")

    def test_labels(self):
        # (harness, label, expected); an empty remainder falls back to the
        # profile name, which is p<index> here. Only a plain trailing
        # "(group)" is a group; anything with nested or earlier parentheses
        # is kept as written.
        cases = [
            ("claude", "Claude Code (work)", "work"),
            ("claude", "claude", "p1"),
            ("codex", "Codex", "p2"),
            ("pi", "Pied Piper", "Pied Piper"),
            ("pi", "Pi GLM (private)", "GLM · private"),
            ("codex", "Team (A) (B)", "Team (A) (B)"),
            ("codex", "Codex\tline\nbreak", "line break"),
            ("codex", "Codex (A) and (B)", "(A) and (B)"),
            ("claude", "Claude Opus (private)", "Opus · private"),
            ("codex", "Codex Sol ()", "Sol ()"),
        ]
        doc = document(*(profile(h, f"p{i}", label) for i, (h, label, _) in enumerate(cases)))
        run = self.run_adapter(doc)
        self.assertEqual(run.returncode, 0, run.stderr)
        accounts = self.accounts()
        for i, (harness, label, want) in enumerate(cases):
            self.assertEqual(accounts[f"{harness}/p{i}"]["label"], want, label)

    def test_first_push_reports_replaced_registration(self):
        self.set_accounts({"private": {"provider": "claude", "dir": "/profiles/claude/private"}})
        run = self.run_adapter(document(profile("claude", "private", "Claude (private)")))
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("first push replaces", run.stderr)
        self.assertIn("private", run.stderr)
        self.assertEqual(sorted(self.accounts()), ["claude/private"], "the folder never appears twice")

    def test_foreign_accounts_are_kept(self):
        self.set_accounts({"manual": {"provider": "codex", "dir": "/elsewhere"}})
        run = self.run_adapter(document(profile("claude", "work", "Work")))
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(sorted(self.accounts()), ["claude/work", "manual"])

    def test_unmarked_profile_is_removed(self):
        self.run_adapter(document(profile("claude", "work", "Work"), profile("codex", "a", "A")))
        self.set_accounts({**self.accounts(), "manual": {"provider": "codex", "dir": "/elsewhere"}})
        # The manual account was added after the push: record it as pushed so
        # this test is about removal, not drift.
        last = self.state / "corgi-extensions" / "last-push.corgi.json"
        last.write_text(json.dumps({"accounts": self.accounts()}))
        run = self.run_adapter(document(profile("codex", "a", "A")))
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(sorted(self.accounts()), ["codex/a", "manual"])
        run = self.run_adapter(document())
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(sorted(self.accounts()), ["manual"], "an empty document drops what the adapter owned")

    def test_drift_refuses_and_force_pushes(self):
        doc = document(profile("claude", "work", "Work"))
        self.run_adapter(doc)
        edited = self.accounts()
        edited["claude/work"]["label"] = "Edited in Corgi"
        self.set_accounts(edited)

        run = self.run_adapter(doc)
        self.assertEqual(run.returncode, 1)
        self.assertIn("account claude/work: changed in Corgi", run.stderr)
        self.assertIn("refusing", run.stderr)
        self.assertEqual(self.accounts()["claude/work"]["label"], "Edited in Corgi", "nothing was pushed")

        run = self.run_adapter(doc, "--force")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(self.accounts()["claude/work"]["label"], "Work")

    def test_identical_push_is_not_drift(self):
        doc = document(profile("claude", "work", "Work", flavors=("deep",)))
        self.assertEqual(self.run_adapter(doc).returncode, 0)
        run = self.run_adapter(doc)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(run.stderr, "")

    def test_failed_refresh_records_nothing(self):
        run = self.run_adapter(document(profile("claude", "work", "Work")), env={"FAKE_CORGI_EXIT": "3"})
        self.assertEqual(run.returncode, 3)
        self.assertIn("nothing was recorded", run.stderr)
        self.assertFalse((self.state / "corgi-extensions").exists())

    def test_quiet_without_corgi(self):
        run = self.run_adapter(document(profile("claude", "work", "Work")), env={"PATH": "/usr/bin:/bin"})
        self.assertEqual((run.returncode, run.stdout, run.stderr), (0, "", ""))
        self.assertFalse(self.state.exists())

    def test_rejects_bad_input_and_arguments(self):
        self.assertEqual(self.run_adapter("not json").returncode, 1)
        self.assertEqual(self.run_adapter({"version": 2, "target": "corgi", "profiles": []}).returncode, 1)
        self.assertEqual(self.run_adapter(document(), "--bogus").returncode, 2)


if __name__ == "__main__":
    unittest.main()
