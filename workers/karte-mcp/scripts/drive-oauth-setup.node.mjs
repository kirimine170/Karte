import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";

const clientId = "mock-client-id";
const clientSecret = "mock-client-secret";
const refresh = "mock-refresh-token";
const access = "mock-access-token";
const names = ["GOOGLE_DRIVE_REFRESH_TOKEN", "GOOGLE_DRIVE_OAUTH_CLIENT_ID", "GOOGLE_DRIVE_OAUTH_CLIENT_SECRET"];

for (const mode of ["install", "dry-run", "missing-refresh", "decline"]) {
  test(`sets up Drive OAuth with local mocks (${mode})`, { timeout: 10_000 }, async t => {
    const cwd = mkdtempSync(join(tmpdir(), "karte-oauth-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const argvLog = join(cwd, "argv");
    writeFileSync(join(cwd, "npx"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const expected = ${JSON.stringify(Object.fromEntries(names.map((name, i) => [name, [refresh, clientId, clientSecret][i]])))};
fs.appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(args) + "\\n");
const input = fs.readFileSync(0, "utf8");
console.log(input);
console.error(input);
process.exitCode = input === expected[args[3]] ? 0 : 1;
`, { mode: 0o700 });

    let authorization;
    const requests = [];
    const server = createServer(async (request, response) => {
      const url = new URL(request.url, "http://127.0.0.1");
      requests.push(url.pathname);
      try {
        let body;
        if (url.pathname === "/token") {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          const form = new URLSearchParams(Buffer.concat(chunks).toString());
          assert.equal(form.get("code"), "mock-code");
          assert.equal(form.get("grant_type"), "authorization_code");
          assert.equal(form.get("redirect_uri"), authorization.get("redirect_uri"));
          assert.equal(form.get("client_id"), clientId);
          assert.equal(form.get("client_secret"), clientSecret);
          assert.equal(createHash("sha256").update(form.get("code_verifier")).digest("base64url"),
            authorization.get("code_challenge"));
          body = { access_token: access, ...(mode !== "missing-refresh" && { refresh_token: refresh }) };
        } else {
          assert.equal(request.headers.authorization, `Bearer ${access}`);
          if (url.pathname === "/about") {
            assert.equal(url.searchParams.get("fields"), "user(emailAddress)");
            body = { user: { emailAddress: "mock@example.test" } };
          } else {
            assert.equal(url.pathname, "/files/mock-root");
            assert.equal(url.searchParams.get("supportsAllDrives"), "true");
            assert.equal(url.searchParams.get("fields"), "mimeType,capabilities(canEdit)");
            body = { mimeType: "application/vnd.google-apps.folder", capabilities: { canEdit: true } };
          }
        }
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      } catch (error) {
        t.diagnostic(error.message);
        response.writeHead(500).end();
      }
    });
    server.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");

    const base = `http://127.0.0.1:${server.address().port}/`;
    const args = ["--root", "mock-root", ...(mode === "dry-run" ? ["--dry-run"] : [])];
    const source = `import { run } from ${JSON.stringify(new URL("./drive-oauth-setup.mjs", import.meta.url).href)};
await run(${JSON.stringify(args)}, { authorize: "${base}auth", token: "${base}token", drive: "${base}" });`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
      cwd, env: { ...process.env, PATH: cwd + delimiter + process.env.PATH },
    });
    t.after(() => child.kill());
    const exited = once(child, "close");
    let stdout = "";
    let stderr = "";
    let step = 0;
    let callback;
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    child.stdout.setEncoding("utf8").on("data", chunk => {
      stdout += chunk;
      if (step === 0 && stdout.includes("クライアント ID：")) {
        step++;
        child.stdin.write(clientId + "\n");
      }
      if (step === 1 && stdout.includes("クライアントの秘密：")) {
        step++;
        child.stdin.write(clientSecret + "\n");
      }
      const match = stdout.match(/\n(http:\/\/[^\n]+)\n/);
      if (step === 2 && match) {
        step++;
        callback = (async () => {
          authorization = new URL(match[1]).searchParams;
          assert.equal(authorization.get("code_challenge_method"), "S256");
          assert.equal(authorization.get("scope"), "https://www.googleapis.com/auth/drive");
          assert.equal(authorization.get("access_type"), "offline");
          assert.equal(authorization.get("prompt"), "consent");
          assert.equal(authorization.has("login_hint"), false);
          const redirect = new URL(authorization.get("redirect_uri"));
          assert.equal(redirect.hostname, "127.0.0.1");
          assert.equal((await fetch(new URL("?code=mock-code&state=wrong", redirect))).status, 400);
          redirect.search = new URLSearchParams({ code: "mock-code", state: authorization.get("state") });
          assert.equal((await fetch(redirect)).status, 200);
        })();
        callback.catch(() => child.kill());
      }
      if (step === 3 && stdout.includes("[y/n]")) {
        step++;
        child.stdin.end(mode === "decline" ? "n\n" : "y\n");
      }
    });
    const [status] = await exited;
    await callback;
    for (const secret of [refresh, clientSecret, access]) {
      assert.equal(stdout.includes(secret), false);
      assert.equal(stderr.includes(secret), false);
    }
    if (mode === "missing-refresh") {
      assert.equal(status, 1);
      assert.match(stderr, /更新トークンが返りませんでした/);
      assert.deepEqual(requests, ["/token"]);
    } else {
      assert.equal(status, 0, stderr);
      assert.match(stdout, /mock@example\.test/);
      assert.match(stdout, /編集：できます/);
      assert.deepEqual(requests, ["/token", "/about", "/files/mock-root"]);
    }
    if (mode === "install") {
      const argv = readFileSync(argvLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
      assert.deepEqual(argv, names.map(name => ["wrangler", "secret", "put", name]));
    } else {
      assert.throws(() => readFileSync(argvLog), { code: "ENOENT" });
      if (mode === "dry-run") assert.ok(stdout.includes(names.join("\n")));
    }
  });
}
