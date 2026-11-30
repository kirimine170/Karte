"""LaunchAgents for the current macOS user."""

import os
import plistlib
import subprocess
from pathlib import Path

from sharing import MCP, TUNNEL, write_private

NAME = "macos"
DISPLAY_ONLY = True


def log_dir():
    return Path(os.environ.get("KARTE_LOG_DIR") or Path.home() / "Library/Logs/Karte")


def forget(_workspace, _agent):
    # Display is the only issuance mode on macOS.
    pass


def launchctl(*args, **options):
    return subprocess.run(["launchctl", *args], **options)


def domain():
    return f"gui/{os.getuid()}"


def remove(label):
    target = f"{domain()}/{label}"
    quiet = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    if launchctl("print", target, **quiet).returncode == 0:
        launchctl("bootout", target, check=True)


def plist(label, args, env, log):
    return plistlib.dumps({
        "Label": label,
        "ProgramArguments": args,
        "EnvironmentVariables": env,
        "RunAtLoad": True,
        "KeepAlive": True,
        "ThrottleInterval": 30,
        "Umask": 0o077,
        "StandardOutPath": str(log),
        "StandardErrorPath": str(log),
    })


def install(launch, env, tunnel, output):
    jobs = {MCP: plist(MCP, [*launch, "start"], env, log_dir() / "mcp.log")}
    if tunnel:
        jobs[TUNNEL] = plist(TUNNEL, [*launch, "run-tunnel"], dict(env, KARTE_TUNNEL=tunnel),
                             log_dir() / "tunnel.log")
    folder = output or Path.home() / "Library/LaunchAgents"
    if output is None:
        log_dir().mkdir(parents=True, exist_ok=True)
        uninstall()
    for label, content in jobs.items():
        write_private(folder / f"{label}.plist", content)
    if output is None:
        for label in jobs:
            launchctl("enable", f"{domain()}/{label}", check=True)
            launchctl("bootstrap", domain(), str(folder / f"{label}.plist"), check=True)


def uninstall():
    for label in (TUNNEL, MCP):
        remove(label)
        (Path.home() / f"Library/LaunchAgents/{label}.plist").unlink(missing_ok=True)


def status():
    for label in (MCP, TUNNEL):
        loaded = launchctl("print", f"{domain()}/{label}", capture_output=True, text=True)
        state = next((line.strip() for line in loaded.stdout.splitlines()
                      if line.strip().startswith("state = ")), "登録なし")
        print(f"{label}  {state}")
