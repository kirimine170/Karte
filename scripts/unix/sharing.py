"""Shared settings and commands for the Unix launchers."""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1]
SYNTHETIC = SCRIPTS / "unix/testdata/synthetic-workspace"
POLICY = ".mdsys/context/v1/policy.json"
AGENT = re.compile(r"agent:(?:grok|chatgpt|muse)(?::[a-z0-9][a-z0-9_]{0,31})?")
MCP = "dev.karte.sharing.mcp"
TUNNEL = "dev.karte.sharing.tunnel"


def config_home():
    return absolute(str(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config"))


def absolute(value):
    if (not isinstance(value, str) or not Path(value).is_absolute()
            or any(ord(char) < 32 for char in value)):
        raise ValueError("絶対パスを指定してください。")
    return Path(value).resolve()


def read_config(path):
    if path.is_symlink():
        raise ValueError("設定ファイルへのシンボリックリンクは使えません。")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        data = {}
    if not isinstance(data, dict) or data.keys() - {"port", "workspace"}:
        raise ValueError("共有設定の形式を確認してください。")
    port = validate_port(data.get("port", 8791))
    if "workspace" in data:
        absolute(data["workspace"])
    return data, port


def validate_port(port):
    if type(port) is not int or not 1024 <= port <= 65535 or port == 18640:
        raise ValueError("共有に使えるポート番号を指定してください。")
    return port


def write_private(path, content):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(content)
            stream.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def save_config(path, data):
    write_private(path, (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode())


def executable():
    override = os.environ.get("KARTE_MCP")
    if override is not None:
        candidates = [absolute(override)]
    else:
        candidates = [SCRIPTS.parent / "karte-mcp", Path.home() / ".local/bin/karte-mcp"]
        found = shutil.which("karte-mcp")
        if found:
            candidates.append(Path(found).absolute())
    for path in candidates:
        if path.is_file() and os.access(path, os.X_OK):
            return path
    raise ValueError("karte-mcp が見つかりません。KARTE_MCP に実行ファイルの絶対パスを指定してください。")


def mcp_command(binary, port):
    return [str(binary), "--agent-http", f"127.0.0.1:{port}", "--shared-context"]


def mcp_env(workspace):
    env = os.environ.copy()
    env.pop("KARTE_DECISION_AGENT_TOKEN", None)
    env["KARTE_DATA_DIR"] = str(workspace)
    return env


def check_workspace(binary, workspace, port):
    if not (workspace / POLICY).is_file():
        raise ValueError(f"共有ポリシーがありません。{workspace / POLICY}")
    subprocess.run([*mcp_command(binary, port), "--check"],
                   env=mcp_env(workspace), check=True, stdout=subprocess.DEVNULL)


def validate_ids(ids):
    if not all(AGENT.fullmatch(agent) for agent in ids):
        raise ValueError("ID の形を確認してください。例は agent:grok:teikoku です。")
    if len(set(ids)) != len(ids):
        raise ValueError("同じ ID は一度だけ指定してください。")


def issue(binary, workspace, agent):
    result = subprocess.run([str(binary), "--issue-decision-token", agent],
                            env=mcp_env(workspace), check=True, stdout=subprocess.PIPE)
    token = result.stdout.decode("ascii").removesuffix("\n")
    if not re.fullmatch(re.escape(agent) + r"\.[A-Za-z0-9_-]{43}", token):
        raise ValueError("発行されたトークンの形式を確認できません。")
    return token


def revoke(binary, workspace, agent):
    subprocess.run([str(binary), "--revoke-decision-token", agent],
                   env=mcp_env(workspace), check=True, stdout=subprocess.DEVNULL)


def show_tokens(binary, workspace, ids):
    clear = shutil.which("clear")
    if not clear or not sys.stdin.isatty() or not sys.stdout.isatty():
        raise ValueError("画面に表示するには、入出力を変更せず端末から実行してください。")
    # Open the terminal before issuing anything so redirection cannot capture a token.
    with open("/dev/tty", encoding="utf-8") as terminal_in, open(
            "/dev/tty", "w", encoding="utf-8", buffering=1) as tty:
        for agent in ids:
            token = issue(binary, workspace, agent)
            try:
                tty.write(f"{agent} の認証欄に入れてください。\nBearer {token}\n")
                tty.write("入力できたら Enter を押してください。\n")
                tty.flush()
                if not terminal_in.readline():
                    raise ValueError("端末が閉じられました。")
            finally:
                if subprocess.run([clear], stdout=tty, check=False).returncode:
                    tty.write("\x1b[3J\x1b[2J\x1b[H")
                    tty.flush()


def tunnel_config():
    path = Path.home() / ".cloudflared/config.yml"
    if not path.is_file():
        raise ValueError(f"Cloudflare の設定ファイルがありません。{path}")
    return path


def serve(command, env, folder, name):
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / name).open("ab") as log:
        os.dup2(log.fileno(), sys.stdout.fileno())
        os.dup2(log.fileno(), sys.stderr.fileno())
        os.execve(command[0], command, env)


def parse_args():
    parser = argparse.ArgumentParser(description="Karte の共有窓口を管理します。")
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("start", "use-synthetic", "self-test", "status", "uninstall-autostart"):
        commands.add_parser(name)
    commands.add_parser("set-workspace").add_argument("workspace")
    commands.add_parser("set-port").add_argument("port", type=int)
    commands.add_parser("revoke").add_argument("agent")
    tokens = commands.add_parser("issue-tokens")
    tokens.add_argument("--display", action="store_true")
    tokens.add_argument("agents", nargs="+")
    install = commands.add_parser("install-autostart")
    install.add_argument("--with-tunnel", action="store_true")
    install.add_argument("--generate-only", type=absolute, metavar="FOLDER")
    commands.add_parser("run-tunnel")
    # argparse treats leading --revoke as an option unless it is normalized.
    if sys.argv[1:2] == ["--revoke"]:
        sys.argv[1] = "revoke"
    return parser.parse_args()


def run(platform, args):
    command = args.command
    if command == "self-test":
        from self_test import self_test
        self_test(executable())
        return
    if command == "uninstall-autostart":
        platform.uninstall()
        return
    if command == "revoke":
        validate_ids([args.agent])
    if command == "issue-tokens":
        validate_ids(args.agents)

    config = config_home() / "karte/sharing.json"
    data, port = read_config(config)
    workspace = absolute(data.get("workspace", str(SYNTHETIC)))

    if command == "status":
        print(f"作業フォルダ: {workspace}\nポート: {port}", flush=True)
        platform.status()
        return
    if command == "use-synthetic":
        data.pop("workspace", None)
        save_config(config, data)
        return

    binary = executable()
    if command == "set-workspace":
        workspace = absolute(args.workspace)
        data["workspace"] = str(workspace)
    if command == "set-port":
        port = validate_port(args.port)
        data["port"] = port
    # Allow revocation even after the policy has been removed.
    if command == "revoke":
        if not workspace.is_dir():
            raise ValueError("設定した作業フォルダがありません。")
        revoke(binary, workspace, args.agent)
        platform.forget(workspace, args.agent)
        print(f"{args.agent} を取り消しました。")
        return

    check_workspace(binary, workspace, port)
    if command in ("set-workspace", "set-port"):
        save_config(config, data)
    elif command == "issue-tokens":
        if args.display or platform.DISPLAY_ONLY:
            show_tokens(binary, workspace, args.agents)
        else:
            for agent in args.agents:
                try:
                    platform.store(workspace, agent, issue(binary, workspace, agent))
                except (OSError, subprocess.CalledProcessError):
                    revoke(binary, workspace, agent)
                    raise
    elif command == "start":
        serve(mcp_command(binary, port), mcp_env(workspace), platform.log_dir(), "mcp.log")
    elif command == "install-autostart":
        tunnel = shutil.which("cloudflared") if args.with_tunnel else None
        if args.with_tunnel:
            if not tunnel:
                raise ValueError("cloudflared が見つかりません。")
            tunnel = str(Path(tunnel).absolute())
            if args.generate_only is None:
                tunnel_config()
        launch = ["/bin/sh", str(SCRIPTS / platform.NAME / "karte-sharing")]
        env = {"KARTE_MCP": str(binary), "XDG_CONFIG_HOME": str(config_home()),
               "KARTE_SHARING_PYTHON": sys.executable,
               "KARTE_LOG_DIR": str(platform.log_dir())}
        platform.install(launch, env, tunnel, args.generate_only)
    elif command == "run-tunnel":
        tunnel = os.environ.get("KARTE_TUNNEL")
        if not tunnel:
            raise ValueError("トンネルを使うには --with-tunnel を付けて自動起動を登録してください。")
        env = os.environ.copy()
        for key in ("TUNNEL_TOKEN", "TUNNEL_TOKEN_FILE", "KARTE_DECISION_AGENT_TOKEN"):
            env.pop(key, None)
        command = [tunnel, "tunnel", "--config", str(tunnel_config()), "--no-autoupdate", "run"]
        serve(command, env, platform.log_dir(), "tunnel.log")


if __name__ == "__main__":
    # Platform modules use these same helpers when loaded by the entry point.
    sys.modules["sharing"] = sys.modules[__name__]
    os.umask(0o077)
    name = sys.argv.pop(1)
    if name not in ("macos", "linux"):
        raise SystemExit("Unknown platform")
    sys.path.insert(0, str(SCRIPTS / name))
    import sharing_os

    try:
        run(sharing_os, parse_args())
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError) as error:
        print(f"Karte: {error}", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
