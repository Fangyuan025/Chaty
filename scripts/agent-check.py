#!/usr/bin/env python3
"""Check an agent archive (scripts/agent-archive.sh) as an editor would run it.

Unpacked into a folder of its own, with a home that has never had Chaty, it
has to say what it is and how it is set up (the ACP registry lists no agent
without), ask for a model where there is none, open a session on one there
is, and take a prompt through to its engine. The model is a header and nothing
else, so the engine's answer is that it cannot load it: said in the thread,
from a program that started.

Usage: scripts/agent-check.py <archive, or a folder of the same files> [version]
"""
import json
import os
import pathlib
import queue
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import threading
import zipfile

AUTH_REQUIRED = -32000


def stub_model(path: pathlib.Path) -> None:
    def s(v: str) -> bytes:
        return struct.pack("<Q", len(v)) + v.encode()

    kv = {"general.architecture": "llama", "tokenizer.chat_template": "{{ messages[0].content }}"}
    body = b"GGUF" + struct.pack("<IQQ", 3, 0, len(kv))
    for k, v in kv.items():
        body += s(k) + struct.pack("<I", 8) + s(v)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(body)


class Agent:
    def __init__(self, exe: pathlib.Path, env: dict):
        self.p = subprocess.Popen(
            [str(exe), "acp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, cwd=exe.parent, encoding="utf-8"
        )
        self.said: list[dict] = []
        self.answers: queue.Queue = queue.Queue()
        self.n = 0
        threading.Thread(target=self.read, daemon=True).start()

    def read(self) -> None:
        for line in self.p.stdout:
            m = json.loads(line)
            (self.said.append(m) if "method" in m else self.answers.put(m))
        self.answers.put({"error": {"code": 0, "message": "the agent ended"}})

    def ask(self, method: str, params: dict, seconds: int = 90) -> dict:
        self.n += 1
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params}) + "\n")
        self.p.stdin.flush()
        answer = self.answers.get(timeout=seconds)
        print(f"{method}: {json.dumps(answer.get('result', answer.get('error')))[:600]}")
        return answer


def main() -> None:
    archive = pathlib.Path(sys.argv[1]).resolve()
    work = pathlib.Path(tempfile.mkdtemp(prefix="chaty-agent-"))
    try:
        check(archive, work)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print("ok")


def check(archive: pathlib.Path, work: pathlib.Path) -> None:
    agent_dir, home = work / "agent", work / "home"
    if archive.is_dir():
        shutil.copytree(archive, agent_dir)
    elif archive.suffix == ".zip":
        zipfile.ZipFile(archive).extractall(agent_dir)
    else:
        tarfile.open(archive).extractall(agent_dir)
    exe = agent_dir / ("chaty-headless.exe" if os.name == "nt" else "chaty-headless")
    home.mkdir()
    env = {**os.environ, "HOME": str(home), "APPDATA": str(home), "XDG_DATA_HOME": str(home / "data"),
           "LOCALAPPDATA": str(home / "cache"), "XDG_CACHE_HOME": str(home / "cache")}
    # The build's own libraries are not what the archive runs with.
    for k in ("LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "CHATY_LLAMA_SIDECAR", "CHATY_MLX_SIDECAR"):
        env.pop(k, None)
    data = home / {"darwin": "Library/Application Support", "win32": "."}.get(sys.platform, "data") / "com.chaty.desktop"

    agent = Agent(exe, env)
    hello = agent.ask("initialize", {"protocolVersion": 1, "clientCapabilities": {}, "clientInfo": {"name": "check", "version": "0"}})["result"]
    assert hello["protocolVersion"] == 1, hello
    assert any(m.get("type", "agent") in ("agent", "terminal") for m in hello["authMethods"]), "no way to set it up"
    if len(sys.argv) > 2:
        assert hello["agentInfo"]["version"] == sys.argv[2], hello["agentInfo"]

    new = {"cwd": str(home), "mcpServers": []}
    assert agent.ask("session/new", new).get("error", {}).get("code") == AUTH_REQUIRED, "a session with no model to run"

    stub_model(data / "models" / "stub" / "stub.gguf")
    opened = agent.ask("session/new", new)["result"]
    model = next(o for o in opened["configOptions"] if o["id"] == "model")
    assert model["currentValue"] == "stub", model

    prompt = {"sessionId": opened["sessionId"], "prompt": [{"type": "text", "text": "hello"}]}
    done = agent.ask("session/prompt", prompt)
    told = json.dumps([m for m in agent.said if m["method"] == "session/update"], ensure_ascii=False) + json.dumps(done)
    print("told:", told[-1200:])
    assert "llama.cpp" in told, "the engine said nothing of the model"

    agent.p.stdin.close()
    assert agent.p.wait(30) == 0, "it did not end with its editor"


main()
