"""Exercise authenticated HTTP MCP in a disposable workspace."""

import http.client
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from sharing import POLICY, SCRIPTS, SYNTHETIC, check_workspace, issue, mcp_command, mcp_env, revoke

sys.path.insert(0, str(SCRIPTS))
from smoke_agent_mcp import _PROTOCOL_VERSION, rpc, tool_payload

AGENT = "agent:grok:smoke"
NOTE = "content/projects/agents/note/2026-11/sample.md"
MEMBERS = ".mdsys/decision-members.json"


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def wait_for_mcp(server, port):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and server.poll() is None:
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=0.5)
        try:
            client.request("POST", "/mcp", "{}")
            if client.getresponse().status == 401 and server.poll() is None:
                return
        except (OSError, http.client.HTTPException):
            pass
        finally:
            client.close()
        time.sleep(0.1)
    raise RuntimeError("試験用の MCP を起動できません。")


def check_tools(url, token, workspace):
    init = rpc(url, token, 1, "initialize", {
        "protocolVersion": _PROTOCOL_VERSION,
        "clientInfo": {"name": "karte-sharing-test", "version": "1"},
        "capabilities": {},
    })
    if init.get("protocolVersion") != _PROTOCOL_VERSION or not init.get("serverInfo"):
        raise RuntimeError("MCP の初期化に失敗しました。")
    rpc(url, token, None, "notifications/initialized", None)

    tools = rpc(url, token, 2, "tools/list", {})["tools"]
    if not {"karte_search", "karte_write_report"} <= {tool["name"] for tool in tools}:
        raise RuntimeError("検索または日報の機能が見つかりません。")

    results = tool_payload(rpc(url, token, 3, "tools/call", {
        "name": "karte_search", "arguments": {"query": "KarteSharingSample"},
    }))
    if (results.get("status") != "ok" or results.get("diagnostics")
            or [hit["doc_id"] for hit in results["results"]] != ["sharing-sample"]):
        raise RuntimeError("試験用メモを検索できません。")

    body = "KarteSharingReport の書き込み試験です。\n"
    report = tool_payload(rpc(url, token, 4, "tools/call", {
        "name": "karte_write_report", "arguments": {"date": "2026-11-30", "content": body},
    }))
    path = "content/agents/KT-9001/reports/2026-11-30.md"
    if (report.get("status") != "ok" or report.get("action") != "created"
            or report.get("relative_path") != path
            or not (workspace / path).read_text(encoding="utf-8").endswith(body)):
        raise RuntimeError("試験用の日報を保存できません。")


def self_test(binary):
    def stop(_number, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    with tempfile.TemporaryDirectory(prefix="karte-test-") as folder:
        workspace = Path(folder)
        for name in (POLICY, MEMBERS, NOTE):
            target = workspace / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(SYNTHETIC / name, target)
        port = free_port()
        check_workspace(binary, workspace, port)
        token = issue(binary, workspace, AGENT)
        server = subprocess.Popen(mcp_command(binary, port), env=mcp_env(workspace),
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            url = f"http://127.0.0.1:{port}/mcp"
            wait_for_mcp(server, port)
            check_tools(url, token, workspace)
            revoke(binary, workspace, AGENT)
            try:
                rpc(url, token, 5, "tools/list", {})
            except RuntimeError as error:
                if str(error) != "MCP request rejected (HTTP 401)":
                    raise
            else:
                raise RuntimeError("取り消したトークンで接続できてしまいました。")
        except (KeyError, TypeError, AttributeError):
            raise RuntimeError("MCP の応答の形式が正しくありません。") from None
        finally:
            if server.poll() is None:
                server.terminate()
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
    print("自己テストに成功しました。初期化、一覧、検索、日報、取り消しを確認しました。")
