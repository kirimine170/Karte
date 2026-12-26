import {
  personalCreate, personalDelete, personalList, personalPath, personalRead, personalUpdate,
  bodyLimit, queryLimit, registerHandle, titleLimit, validateHandle, type PersonalNote,
} from "../personal";
import { bodyBytes } from "../shared";
import { escape, page, printPath, redirect, response, type Theme } from "./layout";

export async function readForm(request: Request, limit: number) {
  const input = await readFormInput(request, limit);
  if (input?.valid) return input.form;
}

export async function readFormInput(request: Request, limit: number) {
  const type = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return;
  try {
    const bytes = await bodyBytes(request, limit);
    try {
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      // URLSearchParams silently replaces malformed escapes and invalid UTF-8.
      decodeURIComponent(text);
      return { form: new URLSearchParams(text), valid: true };
    } catch {
      // Recover known form choices for display while rejecting the submission.
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
      return { form: new URLSearchParams(text), valid: false };
    }
  } catch {
    return;
  }
}

function formError(error?: string) {
  return error ? `<p role="alert">${escape(error)}</p>` : "";
}

export async function onboarding(request: Request, db: D1Database, url: URL, email: string,
  handle: string | undefined, theme: Theme, navigation: string) {
  const post = request.method === "POST";
  if (handle) return redirect(personalPath(handle), [], post ? 303 : 302);

  const title = "個人 ID を登録";
  const render = (input = "", error?: string, status = 200) => page(title + " | Karte", `
<main class="message"><h1>${title}</h1>
<p>自分のノートを開く URL は <code>${escape(url.origin)}/@&lt;id&gt;</code> です．</p>
<p>ID は3〜32文字です．半角の英字，数字，ハイフンが使えます．英字は小文字で登録します．
ハイフンは先頭や末尾に置いたり，続けたりできません．</p>
${formError(error)}
<form class="editor" action="/onboarding" method="post">
<label for="handle">個人 ID</label><input id="handle" name="handle" value="${escape(input)}" required>
<div><button>登録する</button></div></form></main>`, theme, status, url, undefined, undefined, navigation);

  if (!post) return render();
  const form = await readForm(request, 4096);
  if (!form) return render("", "入力を読み取れませんでした．", 400);
  const input = form.get("handle") ?? "";
  if (form.getAll("handle").length !== 1) return render("", "入力を読み取れませんでした．", 400);
  const valid = validateHandle(input);
  if (valid.handle === undefined) return render(input, valid.error, 400);
  const registered = await registerHandle(db, email, valid.handle);
  return registered ? redirect(personalPath(registered), [], 303)
    : render(input, "この ID はすでに使われています．", 409);
}

function noteForm(action: string, note: PersonalNote, error?: string) {
  return `${formError(error)}<form class="editor" action="${escape(action)}" method="post">
<label for="title">タイトル</label><input id="title" name="title" value="${escape(note.title)}" maxlength="${titleLimit}" required>
<label for="body">本文</label><textarea id="body" name="body" maxlength="${bodyLimit}" rows="14">
${escape(note.body)}</textarea><div><button>保存する</button></div></form>`;
}

export async function personalWorkspace(request: Request, db: D1Database, url: URL, handle: string,
  subpath: string, theme: Theme, navigation: string, renderMarkdown: (body: string) => string) {
  const home = personalPath(handle);
  const post = request.method === "POST";
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, queryLimit);
  const render = async (title: string, content: string, status = 200, id?: string, script?: string) => {
    const notes = await personalList(db, handle, query);
    const items = notes.map(note => {
      const target = home + "/doc/" + encodeURIComponent(note.doc_id);
      const href = query ? target + "?" + new URLSearchParams({ q: query }) : target;
      return `<li><a href="${escape(href)}"${id === note.doc_id ? ' aria-current="page"' : ""}>${escape(note.title)}</a></li>`;
    }).join("");
    return page(title + " | Karte", `<div class="workspace">
<aside class="sidebar" aria-labelledby="list-title">
<form action="${home}" method="get" role="search"><label for="q">検索する言葉</label>
<div class="search"><input id="q" name="q" type="search" maxlength="${queryLimit}" value="${escape(query)}"><button>検索</button></div></form>
<p><a class="button" href="${home}/new">新しいノート</a></p>
<h2 id="list-title">${query ? "検索結果" : "最近のノート"}</h2>
<div class="list">${items ? `<ul class="documents">${items}</ul>` : "<p>ノートが見つかりませんでした．</p>"}</div></aside>
<main class="preview"><div class="paper"><h1>${escape(title)}</h1>${content}</div></main></div>`,
      theme, status, url, undefined, script, navigation);
  };

  if (!subpath) {
    return post ? response(null, 405, { Allow: "GET" })
      : render("自分の Karte", "<p>ノートを作るか，左の一覧から開いてください．</p>");
  }
  const creating = subpath === "new";
  const match = /^doc\/([^/]+)(?:\/(edit|delete))?$/.exec(subpath);
  if (!creating && !match) return response("404", 404);
  let id = "";
  try {
    if (match) id = decodeURIComponent(match[1]);
  } catch {
    return response("404", 404);
  }
  const mode = match?.[2];
  const doc = home + "/doc/" + encodeURIComponent(id);
  const missing = () => response("404", 404);

  if ((mode === "delete" && !post) || (mode === "edit" && post)) {
    return response(null, 405, { Allow: mode === "delete" ? "POST" : "GET" });
  }
  if (mode === "delete") return await personalDelete(db, handle, id) ? redirect(home, [], 303) : missing();

  const existing = creating ? { title: "", body: "" } : await personalRead(db, handle, id);
  if (!existing) return missing();

  const action = creating ? home + "/new" : doc;
  const editTitle = creating ? "新しいノート" : "ノートを編集";
  if (post) {
    // A form may percent-encode every UTF-8 byte and expand line breaks to CRLF.
    const form = await readForm(request, 9 * (titleLimit + bodyLimit) + 32);
    if (!form || form.getAll("title").length > 1 || form.getAll("body").length > 1) {
      return render(editTitle, noteForm(action, existing, "入力を読み取れませんでした．"), 400, id);
    }
    const note = {
      title: (form.get("title") ?? "").trim(),
      body: (form.get("body") ?? "").replace(/\r\n/g, "\n"),
    };
    if (!note.title || note.title.length > titleLimit || note.body.length > bodyLimit) {
      return render(editTitle, noteForm(action, { title: note.title.slice(0, titleLimit), body: note.body.slice(0, bodyLimit) }, "タイトルは1〜200文字，本文は20万文字までです．"), 400, id);
    }
    if (creating) return redirect(home + "/doc/" + await personalCreate(db, handle, note), [], 303);
    return await personalUpdate(db, handle, id, note) ? redirect(doc, [], 303) : missing();
  }
  if (creating || mode === "edit") return render(editTitle, noteForm(action, existing), 200, id);
  return render(existing.title, `<div class="actions">
<button id="print" class="secondary" type="button">印刷</button>
<a href="${escape(doc)}/edit">編集</a>
<form action="${escape(doc)}/delete" method="post"><button class="secondary">削除</button></form>
</div><article>${renderMarkdown(existing.body)}</article>`, 200, id, printPath);
}
