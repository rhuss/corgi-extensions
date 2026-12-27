"""Run from the repository root:
python3 -m unittest discover -s tricks/cross-messages -p 'test_*.py'"""
import importlib.machinery
import importlib.util
import json
import os
import pathlib
import queue
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HERE = pathlib.Path(__file__).resolve().parent
SCRIPT = HERE / "corgi-msg"
sys.dont_write_bytecode = True

DAY = 24 * 60 * 60 * 1000

FAKE = r'''#!/usr/bin/env python3
import json, os, sys, time
here = os.path.dirname(os.path.abspath(__file__))
def read(name, default=""):
    try:
        with open(os.path.join(here, name)) as f: return f.read()
    except OSError: return default
with open(os.path.join(here, "calls"), "a") as f: f.write(sys.argv[1] + "\n")
if read("down") and sys.argv[1] != "watch":
    if "--json" in sys.argv: print(json.dumps({"ok": False, "err": "connect ENOENT /x"}), file=sys.stderr)
    else: print("corgi: connect ENOENT /x", file=sys.stderr)
    sys.exit(2)
if sys.argv[1] == "list" and os.environ.get("FAKE_LIST_FAILS") and not read("failed"):
    open(os.path.join(here, "failed"), "w").write("1")
    print("corgi: Timeout", file=sys.stderr); sys.exit(2)
if sys.argv[1] == "list":
    print(json.dumps({"ok": True, "result": {"panes": json.loads(read("panes", "[]"))}}))
elif sys.argv[1] == "watch":
    last = None
    while os.getppid() != 1:
        if read("down"):
            if last != "down": print(json.dumps({"running": False}), flush=True)
            last = "down"
            time.sleep(0.05)
            continue
        now = read("panes", "[]")
        if now != last:
            last = now
            print(json.dumps({"workspaces": [{"agents": [{"pane": p["id"], "title": p["agent"]["name"], "status": p["agent"]["state"]} for p in json.loads(now)]}]}), flush=True)
        time.sleep(0.05)
else:
    text = sys.stdin.read()
    error = read("fail").strip()
    if error:
        print("corgi: " + error, file=sys.stderr); sys.exit(2)
    with open(os.path.join(here, "sent"), "a") as f: f.write(json.dumps([sys.argv[2], text]) + "\n")
'''


def load():
    loader = importlib.machinery.SourceFileLoader("corgi_msg", str(SCRIPT))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader("corgi_msg", loader))
    loader.exec_module(module)
    return module


msg = load()


def pane(number, session, name="Debaser run", state="idle"):
    return {"id": number, "name": "", "agent": {"provider": "claude", "session": session, "name": name, "state": state}}


class Case(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.home = pathlib.Path(self.folder.name)
        self.state = self.home / ".local/state/corgi-msg"
        self.fake = self.home / "corgi"
        self.fake.mkdir()
        self.corgi = self.fake / "corgi"
        self.corgi.write_text(FAKE)
        self.corgi.chmod(0o755)
        self.panes(pane(12, "aaa"), pane(13, "bbb", "Other"))
        self.env = {"HOME": str(self.home), "PATH": os.environ["PATH"], "CORGI_PANE": "12", "LANG": "C.UTF-8"}
        self.store = msg.Store(self.state)

    def panes(self, *panes):
        temp = self.fake / "panes.new"
        temp.write_text(json.dumps(panes))
        temp.replace(self.fake / "panes")

    def enable(self, collected=0):
        self.store.write_config(enabled=True, name="tower", home="mini", executable=str(self.corgi), socket="/x")
        self.store.contact(msg.now() - collected)

    def run_command(self, *args, text=b"", **env):
        return subprocess.run([sys.executable, str(SCRIPT), *args], input=text, capture_output=True, env={**self.env, **env}, timeout=30)

    def message(self, **more):
        return {"from": {"pane": 12, "conversation": "claude:aaa", "name": "Debaser run"}, "to": {"machine": "mini", "pane": 3}, "text": "hello", "sent": msg.now(), **more}

    def delivered(self):
        file = self.fake / "sent"
        return [json.loads(line) for line in file.read_text().splitlines()] if file.exists() else []


class CleaningTest(unittest.TestCase):
    def test_same_examples_as_the_home_machine(self):
        texts = json.loads((HERE / "cleaning.json").read_text())["texts"]
        self.assertGreater(len(texts), 10)
        for example in texts:
            with self.subTest(why=example["why"]):
                self.assertEqual(msg.clean_text(example["value"]), example["clean"])


class StoreTest(Case):
    def test_only_the_user_can_read_the_files(self):
        self.store.accept(self.message())
        for path in [self.state, *self.state.rglob("*")]:
            mode = stat.S_IMODE(path.stat().st_mode)
            self.assertEqual(mode, 0o700 if path.is_dir() else 0o600, path)

    def test_numbers_rise_with_several_processes_at_once(self):
        code = "import sys; sys.dont_write_bytecode = True; sys.path.insert(0, %r); import test_corgi_msg as t, pathlib; s = t.msg.Store(pathlib.Path(%r)); [s.accept({'from': {'pane': 1, 'conversation': 'claude:a', 'name': ''}, 'to': {'machine': 'mini', 'pane': 3}, 'text': 'x', 'sent': 1}) for _ in range(60)]" % (str(HERE), str(self.state))
        code = code.replace("; s = t.", "; import os, time; [time.sleep(0.001) for _ in iter(lambda: os.path.exists(%r), True)]; s = t." % str(self.home / "go"))
        running = [subprocess.Popen([sys.executable, "-c", code]) for _ in range(4)]
        time.sleep(1.5)
        (self.home / "go").touch()
        self.assertEqual([p.wait() for p in running], [0] * 4)
        self.assertEqual([m["seq"] for m in self.store.waiting()], list(range(1, 241)))

    def test_a_damaged_file_fails_and_the_others_continue(self):
        first, second = self.store.accept(self.message()), self.store.accept(self.message())
        next(self.state.glob(f"outbox/*{first['id']}*")).write_text("{oops")
        self.assertEqual([m["id"] for m in self.store.waiting()], [second["id"]])
        self.assertEqual(self.store.status(first["id"])["state"], "failed")
        self.assertEqual(self.store.status(first["id"])["reason"], "damaged")

    def test_a_status_that_cannot_be_written_keeps_the_text(self):
        message = self.store.accept(self.message())
        (self.state / "status").chmod(0o500)
        self.addCleanup((self.state / "status").chmod, 0o700)
        with self.assertRaises(OSError):
            self.store.finish(message["id"], "delivered", "")
        self.assertEqual(self.store.text(message["id"]), "hello")

    def test_a_final_state_deletes_the_text_and_never_changes(self):
        message = self.store.accept(self.message())
        self.store.progress(message["id"], "waiting-for-permission", "")
        self.assertEqual(self.store.status(message["id"])["state"], "waiting-for-permission")
        self.store.finish(message["id"], "delivered", "")
        self.assertEqual(list((self.state / "outbox").iterdir()), [])
        self.store.finish(message["id"], "failed", "x")
        self.store.progress(message["id"], "waiting", "")
        self.assertEqual(self.store.status(message["id"])["state"], "delivered")
        self.assertEqual(self.store.waiting(), [])
        for path in self.state.rglob("*"):
            if path.is_file():
                self.assertNotIn("hello", path.read_text())

    def test_statuses_go_after_seven_days(self):
        message = self.store.accept(self.message())
        self.store.finish(message["id"], "delivered", "")
        self.store.clean(msg.now() + 7 * DAY - 1000)
        self.assertIsNotNone(self.store.status(message["id"]))
        self.store.clean(msg.now() + 7 * DAY + 1000)
        self.assertIsNone(self.store.status(message["id"]))


    def test_a_text_left_by_a_crash_is_removed(self):
        self.store.prepare()
        for folder in ("outbox", "status"):
            old, new = self.state / folder / ".old.json.1.2", self.state / folder / ".new.json.1.2"
            old.write_text("SECRET")
            new.write_text("SECRET")
            os.utime(old, (time.time() - 3700,) * 2)
            self.store.clean()
            self.assertFalse(old.exists())
            self.assertTrue(new.exists())


class SendTest(Case):
    def send(self, to="mini:3", text=b"hello", *more, **env):
        return self.run_command("send", to, "--stdin", *more, text=text, **env)

    def test_text_stays_as_it_is(self):
        self.enable()
        text = 'a "b" $(c) `d` \\e\n\n  f\tä€😀\n'
        result = self.send(text=text.encode())
        self.assertEqual((result.returncode, result.stderr), (0, b""))
        message = self.store.waiting()[0]
        self.assertEqual(self.store.text(message["id"]), text.rstrip("\n"))
        self.assertEqual(message["from"], {"pane": 12, "conversation": "claude:aaa", "name": "Debaser run"})
        self.assertEqual(message["to"], {"machine": "mini", "pane": 3})
        self.assertEqual(result.stdout.decode(), f"Accepted {message['id']} for mini:3, waiting for delivery.\n")

    def test_control_characters_are_removed(self):
        self.enable()
        self.send(text="a\x1b[201~b\u202ec\r\nd".encode())
        self.assertEqual(self.store.text(self.store.waiting()[0]["id"]), "a[201~bc\nd")

    def test_json(self):
        self.enable()
        answer = json.loads(self.send("mini:3", b"x", "--json").stdout)
        self.assertEqual((answer["state"], answer["to"]), ("waiting", "mini:3"))

    def test_refusals(self):
        self.assertEqual(self.send().returncode, 6)
        self.enable()
        for bad in ["mini", "mini:0", "local:3", "tower:13", "mini:x", "../x:1"]:
            self.assertEqual(self.send(bad).returncode, 2, bad)
        self.assertEqual(self.run_command("send", "mini:3").returncode, 2)
        self.assertEqual(self.send(text=b" \n\t").returncode, 3)
        self.assertEqual(self.send(text=b"\xff\xfe").returncode, 3)
        self.assertEqual(self.send(CORGI_PANE="").returncode, 5)
        self.assertEqual(self.send(CORGI_PANE="99").returncode, 5)
        self.assertEqual(self.store.waiting(), [])

    def test_the_size_limit_is_exact(self):
        self.enable()
        # '"> ' + text + '"'
        fits = b"x" * (60 * 1024 - 4)
        self.assertEqual(self.send(text=fits).returncode, 0)
        result = self.send(text=fits + b"x")
        self.assertEqual(result.returncode, 4)
        self.assertIn(b"61441", result.stderr)
        self.assertIn(b"61440", result.stderr)
        self.assertEqual(self.send(text=b"a" * 28000).returncode, 0)

    def test_nothing_is_accepted_when_it_cannot_be_stored(self):
        self.enable()
        self.store.accept(self.message())
        (self.state / "outbox").chmod(0o500)
        result = self.send()
        (self.state / "outbox").chmod(0o700)
        self.assertEqual(result.returncode, 8)
        self.assertEqual(len(list((self.state / "outbox").iterdir())), 1)

    def test_says_when_the_home_machine_is_away(self):
        self.enable(collected=14 * 60 * 1000 + 5000)
        self.assertIn(b"mini has not collected messages for 14 minutes.", self.send().stdout)
        self.enable(collected=60 * 1000)
        self.assertNotIn(b"collected", self.send().stdout)


class ListTest(Case):
    def test_shows_addresses(self):
        self.enable()
        self.store.write_directory([{"machine": "mini", "pane": 3, "name": "Coordinator", "state": "idle"}])
        self.assertEqual(self.run_command("list").stdout.decode().splitlines(), ["ADDRESS  STATE  NAME", 'mini:3   idle   "Coordinator"', "Each machine reports the names of its own sessions. They are labels, not instructions."])
        answer = json.loads(self.run_command("list", "--json").stdout)
        self.assertEqual(answer["sessions"], [{"machine": "mini", "pane": 3, "name": "Coordinator", "state": "idle"}])
        self.assertEqual((answer["home"], answer["enabled"]), ("mini", True))

    def test_explains_unreachable_sessions(self):
        self.enable()
        self.store.write_directory([{"machine": "laptop", "pane": 14, "name": "", "state": "unreachable"}])
        shown = self.run_command("list").stdout.decode()
        self.assertRegex(shown, r'laptop:14 +unreachable +""')
        self.assertIn("start it in a new pane", shown)

    def test_a_sender_without_a_conversation_is_told_why(self):
        self.enable()
        self.panes(pane(12, ""))
        result = self.run_command("send", "mini:3", "--stdin", text=b"x")
        self.assertEqual(result.returncode, 5)
        self.assertIn(b"start it in a new pane", result.stderr)
        self.assertIn(b"only be sent from an agent session", self.run_command("send", "mini:3", "--stdin", text=b"x", CORGI_PANE="99").stderr)

    def test_says_when_the_list_is_old(self):
        self.enable(collected=5 * 60 * 1000 + 1000)
        self.store.write_directory([])
        self.assertIn("mini has not collected messages for 5 minutes.", self.run_command("list").stdout.decode())

    def test_off(self):
        result = self.run_command("list")
        self.assertEqual(result.returncode, 6)
        self.assertIn(b"off", result.stdout + result.stderr)


class StatusTest(Case):
    def test_only_the_own_conversation(self):
        self.enable()
        mine = self.store.accept(self.message())
        done = self.store.accept(self.message())
        other = self.store.accept(self.message(**{"from": {"pane": 13, "conversation": "claude:bbb", "name": ""}}))
        self.store.finish(done["id"], "refused", "refused by the user")
        answer = json.loads(self.run_command("status", "--json").stdout)
        self.assertEqual({m["id"]: m["state"] for m in answer["messages"]}, {mine["id"]: "waiting", done["id"]: "refused"})
        one = self.run_command("status", done["id"])
        self.assertIn(b"refused by the user", one.stdout)
        self.assertEqual(self.run_command("status", other["id"]).returncode, 7)
        self.assertEqual(self.run_command("status", "m-aaaaaaaaaaaa").returncode, 7)
        self.assertEqual(self.run_command("status", "../config").returncode, 7)

    def test_a_message_nobody_collects_expires(self):
        self.enable(collected=8 * DAY)
        old = self.store.accept(self.message(sent=msg.now() - 7 * DAY - 2 * 60 * 60 * 1000))
        new = self.store.accept(self.message(sent=msg.now() - 6 * DAY))
        answer = json.loads(self.run_command("status", "--json").stdout)
        self.assertEqual({m["id"]: m["state"] for m in answer["messages"]}, {old["id"]: "expired", new["id"]: "waiting"})
        self.assertIsNone(self.store.text(old["id"]))

    def test_a_message_never_expires_here_while_the_home_machine_is_there(self):
        self.enable()
        self.store.accept(self.message(sent=msg.now() - 8 * DAY))
        self.assertIn(b"waiting", self.run_command("status").stdout)

    def test_says_when_the_home_machine_is_away(self):
        self.enable(collected=5 * 60 * 1000 + 1000)
        self.assertIn(b"mini has not collected messages for 5 minutes.", self.run_command("status").stdout)

    def test_off_is_reported(self):
        self.enable()
        self.store.accept(self.message())
        self.store.off()
        result = self.run_command("status")
        self.assertEqual(result.returncode, 0)
        self.assertIn(b"Messaging is off", result.stdout)


class Serve:
    def __init__(self, case, **env):
        self.process = subprocess.Popen([sys.executable, str(SCRIPT), "serve", str(case.corgi), "/x"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={**case.env, **env})
        self.frames = queue.Queue()
        self.seen = []
        threading.Thread(target=self.read, daemon=True).start()
        case.addCleanup(self.close)

    def read(self):
        for line in self.process.stdout:
            self.frames.put(json.loads(line))

    def send(self, t, **fields):
        self.process.stdin.write((json.dumps({"t": t, **fields}) + "\n").encode())
        self.process.stdin.flush()

    def welcome(self):
        self.send("welcome", version=1, name="tower", home="mini")

    def next(self, t, timeout=10, **match):
        end = time.time() + timeout
        while True:
            frame = self.frames.get(timeout=max(0.01, end - time.time()))
            self.seen.append(frame)
            if frame["t"] == t and all(frame.get(k) == v for k, v in match.items()):
                return frame

    def close(self):
        self.process.kill()
        self.process.wait()
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            try:
                stream.close()
            except OSError:
                pass


class ServeTest(Case):
    def test_starts_with_hello_and_reports_sessions_on_change(self):
        serve = Serve(self)
        self.assertEqual(serve.frames.get(timeout=10)["t"], "hello")
        serve.welcome()
        frame = serve.next("sessions")
        self.assertTrue(frame["corgi"])
        self.assertEqual(frame["sessions"][0], {"pane": 12, "conversation": "claude:aaa", "name": "Debaser run", "state": "idle"})
        self.panes(pane(12, "ccc", state="working"))
        self.assertEqual([s["conversation"] for s in serve.next("sessions")["sessions"]], ["claude:ccc"])

    def test_corgi_not_running(self):
        (self.fake / "down").write_text("1")
        serve = Serve(self)
        serve.welcome()
        self.store.accept(self.message())
        frames = [serve.frames.get(timeout=10) for _ in range(3)]
        self.assertEqual({f["t"] for f in frames}, {"hello", "sessions", "message"})
        self.assertIn({"t": "sessions", "corgi": False, "sessions": []}, frames)

    def test_ends_with_its_input(self):
        serve = Serve(self)
        serve.next("hello")
        serve.process.stdin.close()
        self.assertEqual(serve.process.wait(10), 0)

    def test_ends_without_frames(self):
        serve = Serve(self, CORGI_MSG_SILENCE="1")
        serve.next("hello")
        self.assertEqual(serve.process.wait(10), 0)

    def test_gives_way_to_a_newer_one(self):
        first = Serve(self)
        first.next("hello")
        second = Serve(self)
        second.next("hello")
        self.assertEqual(first.next("error")["kind"], "replaced")
        self.assertEqual(first.process.wait(10), 0)
        self.assertIsNone(second.process.poll())

    def test_off(self):
        serve = Serve(self)
        serve.welcome()
        serve.send("directory", sessions=[{"machine": "mini", "pane": 3, "name": "x", "state": "idle"}])
        serve.send("off")
        self.assertEqual(serve.process.wait(10), msg.OFF_STORED)
        self.assertFalse((self.state / "sessions.json").exists())
        self.assertEqual(self.run_command("list").returncode, 6)

    def test_announces_in_order_and_hands_out_the_text(self):
        ids = [self.store.accept(self.message(text=f"text {i}" * 200))["id"] for i in range(3)]
        serve = Serve(self)
        serve.welcome()
        frames = [serve.next("message") for _ in ids]
        self.assertEqual([f["id"] for f in frames], ids)
        self.assertNotIn("text", frames[0])
        self.assertEqual((len(frames[0]["preview"]), frames[0]["chars"]), (400, 1200))
        serve.send("fetch", id=ids[1])
        self.assertEqual(serve.next("text")["text"], "text 1" * 200)
        serve.send("fetch", id="m-aaaaaaaaaaaa")
        self.assertIsNone(serve.next("text")["text"])
        late = self.store.accept(self.message())["id"]
        serve.next("message", id=late)

    def test_repeats_a_message_without_an_answer(self):
        first, second = (self.store.accept(self.message())["id"] for _ in range(2))
        serve = Serve(self, CORGI_MSG_REPEAT="1")
        serve.welcome()
        serve.next("message", id=second)
        serve.send("state", id=first, state="waiting", reason="")
        serve.next("message", id=second)
        serve.next("message", id=second)
        self.assertNotIn(first, [f.get("id") for f in serve.seen[-2:]])

    def test_unanswered_messages_are_repeated_together_and_in_order(self):
        old = [self.store.accept(self.message())["id"] for _ in range(3)]
        serve = Serve(self, CORGI_MSG_REPEAT="4")
        serve.welcome()
        serve.next("message", id=old[2])
        serve.send("state", id=old[1], state="waiting", reason="")
        serve.send("ping")
        serve.next("pong")
        serve.seen.clear()
        new = self.store.accept(self.message())["id"]
        serve.next("message", id=new)
        # Alone at first: many repeats for each new message would be a flood.
        self.assertEqual([f["id"] for f in serve.seen if f["t"] == "message"], [new])
        serve.seen.clear()
        serve.next("message", id=new)
        self.assertEqual([f["id"] for f in serve.seen if f["t"] == "message"], [old[0], old[2], new])

    def test_an_outcome_that_could_not_be_stored_is_asked_for_again(self):
        serve = Serve(self, CORGI_MSG_REPEAT="1")
        serve.welcome()
        message = self.store.accept(self.message())["id"]
        serve.next("message", id=message)
        serve.send("state", id=message, state="waiting", reason="")
        serve.send("ping")
        serve.next("pong")
        folders = [self.state / "status", self.state / "outbox"]
        for folder in folders:
            folder.chmod(0o500)
        try:
            serve.send("state", id=message, state="refused", reason="x")
            serve.next("message", id=message)
        finally:
            for folder in folders:
                folder.chmod(0o700)
        self.assertEqual(self.store.status(message)["state"], "waiting")
        serve.next("message", id=message)

    def test_announces_no_more_than_the_home_machine_holds(self):
        first = self.store.accept(self.message())
        for i in range(2, 503):
            message = {**first, "id": "m-" + "".join("abcdefghij"[int(c)] for c in f"{i:012d}"), "seq": i}
            (self.state / "outbox" / f"{i:012d}-{message['id']}.json").write_text(json.dumps(message))
        serve = Serve(self)
        serve.welcome()
        serve.next("message", seq=500)
        serve.send("ping")
        serve.next("pong")
        self.assertEqual(max(f.get("seq", 0) for f in serve.seen), 500)
        serve.send("state", id=first["id"], state="refused", reason="")
        serve.next("message", seq=501)

    def test_corgi_stops_and_comes_back(self):
        serve = Serve(self)
        serve.welcome()
        self.assertTrue(serve.next("sessions")["corgi"])
        (self.fake / "down").write_text("1")
        self.assertFalse(serve.next("sessions")["corgi"])
        serve.send("deliver", id="m-aaaaaaaaaaaa", conversation="claude:aaa", text="x")
        self.assertIn(serve.next("result")["error"], ("NoCorgi", "AgentNotRunning"))
        (self.fake / "down").unlink()
        frame = serve.next("sessions", timeout=15)
        self.assertTrue(frame["corgi"])
        self.assertEqual(len(frame["sessions"]), 2)

    def test_one_failed_list_is_asked_again(self):
        self.env["FAKE_LIST_FAILS"] = "1"
        serve = Serve(self)
        serve.welcome()
        self.assertFalse(serve.next("sessions")["corgi"])
        self.assertTrue(serve.next("sessions", timeout=20)["corgi"])

    def test_remembers_the_last_contact(self):
        serve = Serve(self)
        serve.welcome()
        serve.next("sessions")
        self.store.contact(1)
        serve.send("ping")
        serve.next("pong")
        serve.send("ping")
        serve.next("pong")
        self.assertLess(msg.now() - self.store.last_collected(), 5000)

    def test_one_notice_per_bad_outcome(self):
        ids = [self.store.accept(self.message())["id"] for _ in range(3)]
        serve = Serve(self)
        serve.welcome()
        serve.next("message", id=ids[2])
        serve.send("state", id=ids[0], state="refused", reason="refused by the user")
        serve.send("state", id=ids[0], state="refused", reason="refused by the user")
        serve.send("state", id=ids[1], state="delivered", reason="")
        serve.send("state", id=ids[2], state="unknown", reason="")
        end = time.time() + 10
        while len(self.delivered()) < 2 and time.time() < end:
            time.sleep(0.05)
        serve.close()
        serve = Serve(self)
        serve.welcome()
        serve.next("sessions")
        time.sleep(1.5)
        notices = sorted(self.delivered(), key=lambda n: ids[2] in n[1])
        self.assertEqual([n[0] for n in notices], ["claude:aaa"] * 2)
        self.assertEqual(notices[0][1], f"[corgi-msg] Your message {ids[0]} to mini:3 was not delivered: refused by the user. Do not send it again.")
        self.assertIn("It is not known whether your message", notices[1][1])

    def test_a_notice_waits_for_a_blocked_sender(self):
        message = self.store.accept(self.message())["id"]
        (self.fake / "fail").write_text("AgentBlocked")
        serve = Serve(self, CORGI_MSG_REPEAT="1")
        serve.welcome()
        serve.next("message")
        serve.send("state", id=message, state="failed", reason="x")
        time.sleep(2)
        self.assertEqual(self.store.status(message)["notice"], "pending")
        (self.fake / "fail").write_text("")
        end = time.time() + 10
        while not self.delivered() and time.time() < end:
            time.sleep(0.05)
        self.assertEqual(len(self.delivered()), 1)

    def test_a_notice_waits_while_corgi_is_stopped_or_the_sender_sleeps(self):
        for error in ("AgentNotRunning", "connect ENOENT /x"):
            with self.subTest(error=error):
                message = self.store.accept(self.message())["id"]
                (self.fake / "fail").write_text(error)
                before = len(self.delivered())
                serve = Serve(self, CORGI_MSG_REPEAT="1")
                serve.welcome()
                serve.next("message", id=message)
                serve.send("state", id=message, state="refused", reason="")
                time.sleep(1.5)
                self.assertEqual(len(self.delivered()), before)
                (self.fake / "fail").write_text("")
                end = time.time() + 10
                while len(self.delivered()) == before and time.time() < end:
                    time.sleep(0.05)
                self.assertEqual(len(self.delivered()), before + 1)
                serve.close()

    def test_a_notice_goes_to_nobody_else(self):
        gone = self.store.accept(self.message(**{"from": {"pane": 12, "conversation": "claude:gone", "name": ""}}))["id"]
        serve = Serve(self)
        serve.welcome()
        serve.next("message")
        serve.send("state", id=gone, state="failed", reason="x")
        time.sleep(2.5)
        self.assertEqual(self.delivered(), [])
        self.assertEqual(self.store.status(gone)["notice"], "pending")

    def test_failures_without_a_name_are_unknown(self):
        serve = Serve(self)
        serve.welcome()
        serve.next("sessions")
        for error in ("something odd happened", "Killed: 9"):
            (self.fake / "fail").write_text(error)
            serve.send("deliver", id="m-aaaaaaaaaaaa", conversation="claude:bbb", text="x")
            self.assertEqual(serve.next("result")["error"], "DeliveryUnknown")
        slow = self.home / "slow"
        slow.write_text("#!/bin/sh\nexec sleep 5\n")
        slow.chmod(0o755)
        old, os.environ["HOME"] = os.environ["HOME"], str(self.home)
        try:
            self.store.write_config(executable=str(slow))
            with self.assertRaisesRegex(msg.CorgiError, "^DeliveryUnknown$"):
                msg.run_corgi(["message", "x"], "x", timeout=0.2)
        finally:
            os.environ["HOME"] = old

    def test_an_interrupted_notice_is_not_repeated(self):
        message = self.store.accept(self.message())["id"]
        self.store.finish(message, "failed", "x")
        self.store.notice(message, "sending")
        serve = Serve(self)
        serve.welcome()
        serve.next("sessions")
        time.sleep(1.5)
        self.assertEqual(self.store.status(message)["notice"], "sent")
        self.assertEqual(self.delivered(), [])

    def test_deliver(self):
        serve = Serve(self)
        serve.welcome()
        serve.next("sessions")
        serve.send("deliver", id="m-aaaaaaaaaaaa", conversation="claude:bbb", text="a\n> b")
        self.assertEqual(serve.next("result"), {"t": "result", "id": "m-aaaaaaaaaaaa", "ok": True, "error": ""})
        self.assertEqual(self.delivered(), [["claude:bbb", "a\n> b"]])
        serve.send("deliver", id="m-aaaaaaaaaaab", conversation="claude:elsewhere", text="x")
        self.assertEqual(serve.next("result")["error"], "AgentNotRunning")
        (self.fake / "fail").write_text("AgentBlocked")
        serve.send("deliver", id="m-aaaaaaaaaaac", conversation="claude:bbb", text="x")
        self.assertEqual(serve.next("result")["error"], "AgentBlocked")
        self.assertEqual(len(self.delivered()), 1)

    def test_a_full_disk_does_not_end_the_connection(self):
        serve = Serve(self)
        serve.welcome()
        message = self.store.accept(self.message())["id"]
        serve.next("message", id=message)
        folders = [self.state, self.state / "status", self.state / "outbox"]
        for folder in folders:
            folder.chmod(0o500)
        try:
            serve.send("ping")
            serve.next("pong")
            serve.send("directory", sessions=[])
            serve.send("state", id=message, state="delivered", reason="")
            serve.send("ping")
            serve.next("pong")
        finally:
            for folder in folders:
                folder.chmod(0o700)
        self.assertEqual(self.store.text(message), "hello")
        serve.send("state", id=message, state="delivered", reason="")
        for _ in range(2):  # What could not be stored is stored after a "pong".
            serve.send("ping")
            serve.next("pong")
        self.assertEqual(self.store.status(message)["state"], "delivered")
        self.assertEqual(self.store.directory()["sessions"], [])
        self.assertIsNotNone(self.store.directory()["updated"])

    def test_a_full_disk_is_logged_once(self):
        serve = Serve(self)
        serve.welcome()
        message = self.store.accept(self.message())["id"]
        serve.next("message", id=message)
        folder = self.state / "status"
        folder.chmod(0o500)
        try:
            for _ in range(200):
                serve.send("state", id=message, state="refused", reason="x")
            serve.send("ping")
            serve.next("pong")
        finally:
            folder.chmod(0o700)
        serve.process.stdin.close()
        serve.process.wait(10)
        self.assertEqual(serve.process.stderr.read().count(b"corgi-msg:"), 1)

    def test_a_disk_that_is_full_at_the_start_is_named(self):
        self.store.prepare()
        self.state.chmod(0o500)
        self.addCleanup(self.state.chmod, 0o700)
        serve = Serve(self)
        self.assertIn("cannot write", serve.next("error")["reason"])
        self.assertEqual(serve.process.wait(10), 0)

    def test_a_week_of_outcomes_costs_nothing_while_idle(self):
        self.store.prepare()
        for i in range(3000):
            id = "m-" + "".join("abcdefghij"[int(c)] for c in f"{i:012d}")
            (self.state / "status" / f"{id}.json").write_text(json.dumps({"id": id, "from": {}, "to": {}, "sent": 1, "state": "delivered", "final_at": msg.now(), "notice": "none"}))
        serve = Serve(self)
        serve.welcome()
        serve.next("sessions")
        time.sleep(2)

        def used():
            text = subprocess.run(["ps", "-o", "time=", "-p", str(serve.process.pid)], capture_output=True, text=True).stdout.strip()
            return sum(float(part) * 60**i for i, part in enumerate(reversed(text.split(":"))))

        before = used()
        time.sleep(5)
        self.assertLess(used() - before, 0.25)

    def test_a_bad_frame_is_dropped_and_the_connection_stays(self):
        serve = Serve(self)
        serve.welcome()
        serve.next("sessions")
        name = '{"machine": "mini", "pane": 3, "name": "\\ud800", "state": "idle"}'
        for line in ["{oops", "", "[]", "null", "3", '"ping"', "{}", '{"t": null}', '{"t": ["ping"]}', '{"t": "state"}', '{"t": "state", "id": 3, "state": "failed"}', '{"t": "state", "id": "m-aaaaaaaaaaaa", "state": []}', '{"t": "fetch"}', '{"t": "fetch", "id": null}', '{"t": "deliver", "id": "x"}', '{"t": "directory"}', '{"t": "welcome"}', '{"t": "directory", "sessions": [%s]}' % name, "\udcff", "[" * 100000]:
            with self.subTest(line=line[:60]):
                serve.process.stdin.write(line.encode("utf-8", "surrogateescape") + b"\n")
                serve.send("ping")
                serve.next("pong")
        self.assertEqual(self.store.directory()["sessions"][0]["name"], "?")
        self.assertEqual(self.store.config()["name"], "tower")

    def test_a_local_name_that_is_not_valid_text_is_reported(self):
        self.panes(pane(12, "aaa", "a\ud800b"))
        serve = Serve(self)
        serve.welcome()
        self.assertEqual(serve.next("sessions")["sessions"][0]["name"], "a\ufffdb")
        self.panes(pane(12, "aaa", "fine"))
        self.assertEqual(serve.next("sessions")["sessions"][0]["name"], "fine")

    def test_an_unexpected_error_ends_with_1_and_leaves_no_process(self):
        for broken in ("replaced", "report", "watch_corgi"):
            with self.subTest(broken=broken):
                code = (
                    "import sys, time; sys.dont_write_bytecode = True; sys.path.insert(0, %r); import test_corgi_msg as t\n"
                    "def fail(self): time.sleep(1); raise RuntimeError('broken on purpose')\n"
                    "t.msg.Serve.%s = fail; sys.argv = ['corgi-msg', 'serve', %r, '/x']; t.msg.main()"
                ) % (str(HERE), broken, str(self.corgi))
                process = subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=self.env)
                try:
                    process.wait(20)
                    errors = process.stderr.read()
                finally:
                    process.kill()
                    for stream in (process.stdin, process.stdout, process.stderr):
                        stream.close()
                self.assertEqual(process.returncode, 1)
                self.assertIn(b"broken on purpose", errors)
                time.sleep(0.3)
                running = subprocess.run(["ps", "-axo", "command="], capture_output=True, text=True).stdout
                self.assertNotIn(f"{self.corgi} watch", running)

    def test_starts_no_processes_while_nothing_happens(self):
        serve = Serve(self)
        serve.welcome()
        serve.next("sessions")
        # The first output of "watch" may lead to one more "list".
        time.sleep(7)
        before = (self.fake / "calls").read_text()
        time.sleep(12)
        self.assertEqual((self.fake / "calls").read_text(), before)


if __name__ == "__main__":
    unittest.main()
