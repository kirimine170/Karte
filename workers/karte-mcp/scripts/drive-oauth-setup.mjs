import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";

const google = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  drive: "https://www.googleapis.com/drive/v3/",
};
const secretNames = ["GOOGLE_DRIVE_REFRESH_TOKEN", "GOOGLE_DRIVE_OAUTH_CLIENT_ID", "GOOGLE_DRIVE_OAUTH_CLIENT_SECRET"];
class SetupError extends Error {}

function options(args) {
  const result = { dryRun: false, root: "" };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--dry-run" && !result.dryRun) result.dryRun = true;
    else if (args[i] === "--root" && !result.root && /^[A-Za-z0-9_-]+$/.test(args[i + 1] ?? "") &&
      !args[i + 1].startsWith("-")) result.root = args[++i];
    else if (args[i] === "--config" && !result.config && args[i + 1]?.trim() &&
      !args[i + 1].startsWith("-")) result.config = args[++i];
    else throw new SetupError("使い方：node scripts/drive-oauth-setup.mjs [--root フォルダID] [--dry-run] [--config 設定ファイル]");
  }
  return result;
}

async function authorize(endpoint, clientId, verifier) {
  const state = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  let finish;
  const callback = new Promise(resolve => { finish = resolve; });
  const server = createServer((request, response) => {
    const url = URL.parse(request.url, "http://127.0.0.1");
    if (request.method !== "GET" || url?.pathname !== "/" || url.searchParams.get("state") !== state) {
      response.writeHead(400).end("Invalid callback");
      return;
    }
    const code = url.searchParams.has("error") ? null : url.searchParams.get("code");
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" })
      .end("端末に戻ってください．");
    finish(code);
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const timer = setTimeout(() => finish(null), 5 * 60 * 1000);
  try {
    const redirect = `http://127.0.0.1:${server.address().port}/`;
    const url = new URL(endpoint);
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirect, response_type: "code",
      scope: "https://www.googleapis.com/auth/drive", access_type: "offline", prompt: "consent",
      code_challenge: challenge, code_challenge_method: "S256", state,
    });
    console.log(`ブラウザでこの URL を開いてください．\n${url}`);
    if (process.platform === "darwin" && endpoint === google.authorize) {
      spawn("open", [url.href], { stdio: "ignore", shell: false }).on("error", () => {});
    }
    const code = await callback;
    if (!code) throw new SetupError("認可を完了できませんでした．もう一度実行してください．");
    return { code, redirect };
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

async function getJSON(url, init, label) {
  try {
    const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (response.ok) return await response.json();
    await response.body?.cancel();
    throw new SetupError(`${label}に失敗しました（HTTP ${response.status}）．`);
  } catch (error) {
    if (error instanceof SetupError) throw error;
    throw new SetupError(`${label}に失敗しました．通信と設定を確かめてください．`);
  }
}

function putSecret(name, value, config) {
  return new Promise((resolve, reject) => {
    const failed = () => reject(new SetupError(`${name} を設定できませんでした．Wrangler のログインと権限を確かめてください．`));
    const args = ["wrangler", "secret", "put", name];
    if (config) args.push("--config", config);
    const child = spawn("npx", args, { shell: false, stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", failed);
    child.stdin.on("error", failed);
    child.on("close", code => code === 0 ? resolve() : failed());
    child.stdin.end(value);
  });
}

export async function main(args, endpoints = google) {
  const { dryRun, root, config } = options(args);
  let hidden = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const terminal = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY), historySize: 0 });
  try {
    const clientId = (await terminal.question("クライアント ID：")).trim();
    process.stdout.write("クライアントの秘密：");
    hidden = true;
    const clientSecret = (await terminal.question("")).trim();
    hidden = false;
    console.log();
    if (!clientId || !clientSecret) throw new SetupError("クライアント ID と秘密を入力してください．");

    const verifier = randomBytes(32).toString("base64url");
    const { code, redirect } = await authorize(endpoints.authorize, clientId, verifier);
    const tokens = await getJSON(endpoints.token, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code", code, redirect_uri: redirect,
        client_id: clientId, client_secret: clientSecret, code_verifier: verifier,
      }),
    }, "トークンの取得");
    const refresh = tokens?.refresh_token;
    if (typeof refresh !== "string" || !refresh) {
      throw new SetupError("更新トークンが返りませんでした．Google アカウントでこのアプリへの許可を取り消してから，もう一度実行してください．");
    }
    if (typeof tokens.access_token !== "string" || !tokens.access_token) throw new SetupError("アクセストークンが返りませんでした．");

    const auth = { headers: { Authorization: `Bearer ${tokens.access_token}` } };
    const about = await getJSON(new URL("about?fields=user(emailAddress)", endpoints.drive), auth, "アカウントの確認");
    const email = about?.user?.emailAddress;
    if (typeof email !== "string" || !/^[^\s@\p{C}]+@[^\s@\p{C}]+$/u.test(email)) {
      throw new SetupError("メールアドレスを確認できませんでした．");
    }
    console.log(`Google アカウント：${email}`);
    if (root) {
      const file = await getJSON(new URL(
        `files/${encodeURIComponent(root)}?supportsAllDrives=true&fields=mimeType,capabilities(canEdit)`, endpoints.drive,
      ), auth, "フォルダの確認");
      if (file?.mimeType !== "application/vnd.google-apps.folder") throw new SetupError("指定された ID はフォルダではありません．");
      console.log(`フォルダを開けました．編集：${file.capabilities?.canEdit === true ? "できます" : "できません"}．`);
    }
    const confirm = (await terminal.question("このアカウントでよいですか？ [y/n] ")).trim().toLowerCase();
    if (confirm !== "y") return;
    if (dryRun) {
      console.log(secretNames.join("\n"));
      return;
    }

    const values = [refresh, clientId, clientSecret];
    for (const [index, name] of secretNames.entries()) {
      await putSecret(name, values[index], config);
      console.log(`${name} を設定しました．`);
    }
  } finally {
    terminal.close();
  }
}

export async function run(args, endpoints) {
  try {
    await main(args, endpoints);
  } catch (error) {
    console.error(error instanceof SetupError ? error.message : "設定に失敗しました．入力と接続を確かめてください．");
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await run(process.argv.slice(2));
}
