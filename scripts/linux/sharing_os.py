"""User systemd services and token storage for Linux."""

import hashlib
import os
import shutil
import subprocess
from pathlib import Path

from sharing import MCP, TUNNEL, config_home, write_private

NAME = "linux"
DISPLAY_ONLY = False


def state_home():
    return Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state")


def log_dir():
    return Path(os.environ.get("KARTE_LOG_DIR") or state_home() / "karte")


def token_location(workspace, agent):
    scope = hashlib.sha256(os.fsencode(workspace)).hexdigest()
    attributes = ["application", "karte-sharing", "workspace", scope, "agent", agent]
    path = state_home() / "karte/tokens" / scope / f"{agent}.token"
    return attributes, path


def store(workspace, agent, token):
    attributes, path = token_location(workspace, agent)
    secret_tool = shutil.which("secret-tool")
    if secret_tool:
        subprocess.run([secret_tool, "store", "--label", "Karte agent token", *attributes],
                       input=token.encode(), stdout=subprocess.DEVNULL, check=True)
        path.unlink(missing_ok=True)
        print(f"{agent} をキーリングに保存しました。")
    else:
        write_private(path, (token + "\n").encode())
        print(f"{agent} の保存先  {path}")


def forget(workspace, agent):
    attributes, path = token_location(workspace, agent)
    path.unlink(missing_ok=True)
    secret_tool = shutil.which("secret-tool")
    if secret_tool:
        subprocess.run([secret_tool, "clear", *attributes], stdout=subprocess.DEVNULL,
                       check=False)


def systemctl(*args, **options):
    return subprocess.run(["systemctl", "--user", *args], **options)


def quote(value):
    escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%")
    escaped = escaped.replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t")
    return '"' + escaped + '"'


def unit(label, args, env):
    dependencies = ""
    if label == TUNNEL:
        dependencies = f"Wants={MCP}.service\nPartOf={MCP}.service\nAfter={MCP}.service\n"
    command = " ".join(quote(value.replace("$", "$$")) for value in args)
    settings = "".join(f"Environment={quote(key + '=' + value)}\n" for key, value in env.items())
    return (f"[Unit]\nDescription=Karte {label.rsplit('.', 1)[1]}\n{dependencies}\n"
            f"[Service]\nExecStart={command}\n{settings}"
            "Restart=always\nRestartSec=30s\nUMask=0077\n"
            "\n[Install]\nWantedBy=default.target\n").encode()


def install(launch, env, tunnel, output):
    jobs = {MCP: unit(MCP, [*launch, "start"], env)}
    if tunnel:
        jobs[TUNNEL] = unit(TUNNEL, [*launch, "run-tunnel"], dict(env, KARTE_TUNNEL=tunnel))
    folder = output or config_home() / "systemd/user"
    if output is None:
        uninstall()
    for label, content in jobs.items():
        write_private(folder / f"{label}.service", content)
    if output is None:
        systemctl("daemon-reload", check=True)
        systemctl("enable", "--now", *(f"{label}.service" for label in jobs), check=True)


def uninstall():
    folder = config_home() / "systemd/user"
    for label in (TUNNEL, MCP):
        path = folder / f"{label}.service"
        if path.is_file():
            systemctl("disable", "--now", path.name, check=True)
            path.unlink()
    systemctl("daemon-reload", check=True)


def status():
    for label in (MCP, TUNNEL):
        state = systemctl("is-active", f"{label}.service", capture_output=True, text=True)
        print(f"{label}  {state.stdout.strip() or '状態を取得できません'}")
