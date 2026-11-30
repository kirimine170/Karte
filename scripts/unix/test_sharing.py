"""Verify settings, token handling and offline service generation."""

import json
import os
import plistlib
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

from sharing import MCP, POLICY, SCRIPTS, SYNTHETIC, TUNNEL, executable

AGENT = "agent:grok:test"


def run(platform, env, *args, fails=False):
    result = subprocess.run(["/bin/sh", SCRIPTS / platform / "karte-sharing", *args], env=env,
                            text=True, capture_output=True)
    if (result.returncode != 0) != fails:
        raise AssertionError(f"{platform} {args[0]}: unexpected exit {result.returncode}")
    assert not re.search(r"agent:grok:[a-z]+\.[A-Za-z0-9_-]{43}", result.stdout + result.stderr)
    return result.stdout + result.stderr


def verify_config(workspace, env, config):
    run("linux", env, "set-port", "18791")
    assert json.loads(config.read_text()) == {"port": 18791}
    assert str(SYNTHETIC) in run("macos", env, "status")

    output = run("linux", env, "set-workspace", workspace, fails=True)
    assert "共有ポリシーがありません" in output
    policy = workspace / POLICY
    policy.parent.mkdir(parents=True)
    policy.write_text('{"protocol_version":"1.0","actors":{}}')
    run("linux", env, "set-workspace", workspace, fails=True)
    assert json.loads(config.read_text()) == {"port": 18791}

    shutil.copyfile(SYNTHETIC / POLICY, policy)
    run("linux", env, "set-workspace", workspace)
    assert json.loads(config.read_text()) == {"port": 18791, "workspace": str(workspace)}
    assert stat.S_IMODE(config.stat().st_mode) == 0o600
    policy.unlink()
    assert "共有ポリシーがありません" in run("linux", env, "start", fails=True)
    shutil.copyfile(SYNTHETIC / POLICY, policy)


def verify_tokens(workspace, env, root):
    for invalid in ("agent:grok:", "agent:grok:UPPER", "agent:grok:a-b", "agent:other:test",
                    "agent:grok:" + "a" * 33):
        run("linux", env, "issue-tokens", AGENT, invalid, fails=True)
        run("linux", env, "revoke", invalid, fails=True)
    run("linux", env, "issue-tokens", AGENT, AGENT, fails=True)
    run("macos", env, "issue-tokens", AGENT, fails=True)
    run("linux", env, "issue-tokens", "--display", AGENT, fails=True)
    registry = workspace / ".mdsys/decision-agents.json"
    assert not registry.exists()

    run("linux", env, "issue-tokens", AGENT, "agent:grok:other")
    saved = list((root / "state").rglob("*.token"))
    assert len(saved) == 2
    for path in saved:
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        assert re.fullmatch(re.escape(path.stem) + r"\.[A-Za-z0-9_-]{43}\n", path.read_text())
        assert path.read_text().strip() not in registry.read_text()
    run("linux", env, "--revoke", AGENT)
    assert AGENT not in registry.read_text() and "agent:grok:other" in registry.read_text()
    assert [path.stem for path in (root / "state").rglob("*.token")] == ["agent:grok:other"]


def verify_services(env, root):
    mac = root / "LaunchAgents"
    linux = root / "units"
    for platform, folder in (("macos", mac), ("linux", linux)):
        args = ("install-autostart", "--with-tunnel", "--generate-only", folder)
        run(platform, env, *args)
        before = {path.name: path.read_bytes() for path in folder.iterdir()}
        assert len(before) == 2
        run(platform, env, *args)
        assert before == {path.name: path.read_bytes() for path in folder.iterdir()}

    for label, verb in ((MCP, "start"), (TUNNEL, "run-tunnel")):
        job = plistlib.loads((mac / f"{label}.plist").read_bytes())
        assert job["Label"] == label
        assert job["ProgramArguments"] == ["/bin/sh", str(SCRIPTS / "macos/karte-sharing"), verb]
        assert job["KeepAlive"] and job["ThrottleInterval"] == 30
        assert job["EnvironmentVariables"]["KARTE_MCP"] == env["KARTE_MCP"]
        assert job["EnvironmentVariables"]["KARTE_SHARING_PYTHON"] == env["KARTE_SHARING_PYTHON"]
        assert job["StandardOutPath"].startswith(str(root / "home/Library/Logs/Karte"))
        unit = (linux / f"{label}.service").read_text()
        assert f'ExecStart="/bin/sh" "{SCRIPTS / "linux/karte-sharing"}" "{verb}"\n' in unit
        assert "RestartSec=30s" in unit
        assert f'Environment="XDG_CONFIG_HOME={env["XDG_CONFIG_HOME"]}"' in unit
        assert f'Environment="KARTE_SHARING_PYTHON={env["KARTE_SHARING_PYTHON"]}"' in unit
        if label == TUNNEL:
            assert job["EnvironmentVariables"]["KARTE_TUNNEL"] == str(root / "bin/cloudflared")
            assert f"After={MCP}.service" in unit and "KARTE_TUNNEL=" in unit


def main():
    with tempfile.TemporaryDirectory(prefix="karte test ") as folder:
        root = Path(folder).resolve()
        test_bin = root / "bin"
        test_bin.mkdir()
        for name in ("python3", "dirname"):
            (test_bin / name).symlink_to(shutil.which(name))
        for name in ("launchctl", "systemctl", "cloudflared"):
            # Generation must not invoke a service manager or the tunnel executable.
            script = test_bin / name
            script.write_text('#!/bin/sh\nexit 97\n')
            script.chmod(0o700)
        env = dict(os.environ, HOME=str(root / "home"), XDG_CONFIG_HOME=str(root / "config"),
                   XDG_STATE_HOME=str(root / "state"), PATH=str(test_bin), KARTE_MCP=str(executable()),
                   KARTE_SHARING_PYTHON=sys.executable)
        env.pop("KARTE_LOG_DIR", None)
        config = root / "config/karte/sharing.json"
        workspace = root / "shared workspace"
        verify_config(workspace, env, config)
        verify_tokens(workspace, env, root)
        verify_services(env, root)
        run("linux", env, "use-synthetic")
        assert json.loads(config.read_text()) == {"port": 18791}
        assert str(SYNTHETIC) in run("linux", env, "status")
    print("設定、ポリシー、ID、トークンの保存と取り消し、自動起動の設定を確認しました。")


if __name__ == "__main__":
    main()
