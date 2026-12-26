import {
  personalCreate, personalDelete, personalList, personalPath, personalRead, personalUpdate,
  bodyLimit, queryLimit, registerHandle, titleLimit, validateHandle, type PersonalNote,
} from "../personal";
import { bodyBytes } from "../shared";
import { escape, formError, invalidField, missingPage, page, printPath, redirect, response, type PageContext } from "./layout";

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

export async function onboarding(request: Request, db: D1Database, email: string, context: PageContext) {
  const { url, viewer } = context;
  const post = request.method === "POST";
  if (viewer?.handle) return redirect(personalPath(viewer.handle), [], post ? 303 : 302);

  const title = "個人 ID を登録";
  const render = (input = "", error?: string, status = 200) => page(title + " | Karte", `
<main class="message"><h1>${title}</h1>
<p>自分のノートを開く URL は <code>${escape(url.origin)}/@&lt;id&gt;</code> です．</p>
<p>ID は3〜32文字です．半角の英字，数字，ハイフンが使えます．英字は小文字で登録します．
ハイフンは先頭や末尾に置いたり，続けたりできません．</p>
<form class="editor" action="/onboarding" method="post">
${formError("handle-error", error)}
<label for="handle">個人 ID</label><input id="handle" name="handle" value="${escape(input)}" required${invalidField("handle-error", Boolean(error))}>
<div><button class="button primary">登録する</button></div></form></main>`, context, { status, section: "personal" });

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

function noteForm(action: string, note: PersonalNote, error?: { message: string; title: boolean; body: boolean }) {
  return `<form class="editor" action="${escape(action)}" method="post">
${formError("note-error", error?.message)}
<label for="title">タイトル</label><input id="title" name="title" value="${escape(note.title)}" maxlength="${titleLimit}" required${invalidField("note-error", error?.title)}>
<label for="body">本文</label><textarea id="body" name="body" maxlength="${bodyLimit}" rows="14"${invalidField("note-error", error?.body)}>
${escape(note.body)}</textarea><div><button class="button primary">保存する</button></div></form>`;
}

export async function personalWorkspace(request: Request, db: D1Database, handle: string,
  subpath: string, context: PageContext, renderMarkdown: (body: string) => string) {
  const { url } = context;
  const home = personalPath(handle);
  const post = request.method === "POST";
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, queryLimit);
  const render = async (title: string, content: string,
    { status, id, saved, script }: { status?: number; id?: string; saved?: boolean; script?: string } = {}) => {
    const notes = await personalList(db, handle, query);
    const items = notes.map(note => {
      const target = home + "/doc/" + encodeURIComponent(note.doc_id);
      const href = query ? target + "?" + new URLSearchParams({ q: query }) : target;
      return `<li><a href="${escape(href)}"${id === note.doc_id ? ' aria-current="page"' : ""}>${escape(note.title)}</a></li>`;
    }).join("");
    let next: string | undefined;
    if (saved) {
      // Decode each field for matching and keep the original text of the remaining fields.
      const remaining = url.search.slice(1).split("&")
        .filter(part => new URLSearchParams("?" + part).get("saved") !== "1");
      next = url.pathname + (remaining.length ? "?" + remaining.join("&") : "");
    }
    const banner = saved ? '<p class="save-notice" role="status">保存しました．</p>' : "";
    return page(title + " | Karte", `<div class="workspace">
<aside class="sidebar" aria-labelledby="list-title">
<form action="${home}" method="get" role="search"><label for="q">検索する言葉</label>
<div class="search"><input id="q" name="q" type="search" maxlength="${queryLimit}" value="${escape(query)}"><button class="button secondary">検索</button></div></form>
<p><a class="button ${subpath === "new" ? "secondary" : "primary"}" href="${home}/new">新しいノート</a></p>
<h2 id="list-title">${query ? "検索結果" : "最近のノート"}</h2>
<div class="list">${items ? `<ul class="documents">${items}</ul>` : "<p>ノートが見つかりませんでした．</p>"}</div></aside>
<main class="preview"><div class="paper">${banner}<h1>${escape(title)}</h1>${content}</div></main></div>`,
      context, { status, section: "personal", script, next });
  };

  if (!subpath) {
    return post ? response(null, 405, { Allow: "GET" })
      : render("自分の Karte", "<p>ノートを作るか，左の一覧から開いてください．</p>");
  }
  const creating = subpath === "new";
  const match = /^doc\/([^/]+)(?:\/(edit|delete))?$/.exec(subpath);
  if (!creating && !match) return missingPage(context);
  let id = "";
  try {
    if (match) id = decodeURIComponent(match[1]);
  } catch {
    return missingPage(context);
  }
  const mode = match?.[2];
  const doc = home + "/doc/" + encodeURIComponent(id);

  if ((mode === "delete" && !post) || (mode === "edit" && post)) {
    return response(null, 405, { Allow: mode === "delete" ? "POST" : "GET" });
  }
  if (mode === "delete") return await personalDelete(db, handle, id) ? redirect(home, [], 303) : missingPage(context);

  const existing = creating ? { title: "", body: "" } : await personalRead(db, handle, id);
  if (!existing) return missingPage(context);

  const action = creating ? home + "/new" : doc;
  const editTitle = creating ? "新しいノート" : "ノートを編集";
  if (post) {
    // A form may percent-encode every UTF-8 byte and expand line breaks to CRLF.
    const form = await readForm(request, 9 * (titleLimit + bodyLimit) + 32);
    if (!form || form.getAll("title").length > 1 || form.getAll("body").length > 1) {
      return render(editTitle, noteForm(action, existing, { message: "入力を読み取れませんでした．", title: true, body: true }), { status: 400, id });
    }
    const note = {
      title: (form.get("title") ?? "").trim(),
      body: (form.get("body") ?? "").replace(/\r\n/g, "\n"),
    };
    const titleInvalid = !note.title || note.title.length > titleLimit;
    const bodyInvalid = note.body.length > bodyLimit;
    if (titleInvalid || bodyInvalid) {
      const clipped = { title: note.title.slice(0, titleLimit), body: note.body.slice(0, bodyLimit) };
      const errors = [];
      if (titleInvalid) errors.push("タイトルは1〜200文字で入力してください．");
      if (bodyInvalid) errors.push("本文は20万文字までです．");
      const error = { message: errors.join(" "), title: titleInvalid, body: bodyInvalid };
      return render(editTitle, noteForm(action, clipped, error), { status: 400, id });
    }
    if (creating) return redirect(home + "/doc/" + await personalCreate(db, handle, note) + "?saved=1", [], 303);
    return await personalUpdate(db, handle, id, note) ? redirect(doc + "?saved=1", [], 303) : missingPage(context);
  }
  if (creating || mode === "edit") return render(editTitle, noteForm(action, existing), { id });
  return render(existing.title, `<div class="actions">
<button id="print" class="button secondary" type="button">印刷</button>
<a class="button primary" href="${escape(doc)}/edit">編集</a>
<form action="${escape(doc)}/delete" method="post"><button class="button danger">削除</button></form>
</div><article>${renderMarkdown(existing.body)}</article>`, { id, script: printPath, saved: url.searchParams.getAll("saved").includes("1") });
}
