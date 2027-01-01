import {
  personalCreate, personalDelete, personalList, personalPath, personalRead, personalUpdate,
  bodyLimit, handleLimit, queryLimit, registerHandle, titleLimit, validateHandle, type PersonalNote,
} from "../personal";
import { bodyBytes, type Env } from "../shared";
import { activeEphyLink, ephyAskUrl, ephyOrigin } from "../ephy-links";
import { escape, formError, invalidField, listBack, missingPage, page, redirect, response, tokyoTime, type PageContext } from "./layout";
import { markdown, noteScripts } from "./render";

export const onboardingPath = "/assets/onboarding.js";
export const onboardingScript = `
{
  const input = document.getElementById("handle");
  const preview = document.getElementById("handle-url");
  const example = preview.textContent;
  const update = () => {
    const handle = input.value.trim().toLowerCase();
    preview.textContent = handle ? preview.dataset.base + handle : example;
  };
  input.addEventListener("input", update);
  update();
}
`;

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
  const base = escape(url.origin) + "/@";
  const render = (input = "", error?: string, status = 200) => page(title + " | Karte Personal", `
<main class="message"><h1>${title}</h1>
<p>自分のノートを開く URL は <code id="handle-url" data-base="${base}">${base}&lt;id&gt;</code> です．</p>
<p>登録した ID はあとから変更できません．</p>
<p>ID は3〜32文字です．半角の英字，数字，ハイフンが使えます．英字は小文字で登録します．
ハイフンは先頭や末尾に置いたり，続けたりできません．</p>
<form class="editor" action="/onboarding" method="post">
${formError("handle-error", error)}
<label for="handle">個人 ID</label><input id="handle" name="handle" value="${escape(input)}" maxlength="${handleLimit}" required${invalidField("handle-error", Boolean(error))}>
<div><button class="button primary">登録する</button></div></form></main>`,
    context, { status, section: "personal", script: onboardingPath });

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

function noteForm(action: string, cancel: string, note: PersonalNote, error?: { message: string; title: boolean; body: boolean }) {
  return `<form class="editor" action="${escape(action)}" method="post">
${formError("note-error", error?.message)}
<label for="title">タイトル</label><input id="title" name="title" value="${escape(note.title)}" maxlength="${titleLimit}" required${invalidField("note-error", error?.title)}>
<label for="body">本文</label><p class="editor-hint" id="body-hint">Markdown（見出し・箇条書き・コードブロックなど）が使えます．</p>
<textarea id="body" name="body" maxlength="${bodyLimit}" rows="14"${invalidField("note-error", error?.body, "body-hint")}>
${escape(note.body)}</textarea>
<div class="actions"><button class="button primary">保存する</button>
<a class="button secondary" href="${escape(cancel)}">キャンセル</a></div></form>`;
}

const prefixedId = /^([A-Za-z0-9][A-Za-z0-9_-]{0,15})-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const notices = { saved: "保存しました．", deleted: "ノートを削除しました．" };

export async function personalWorkspace(request: Request, env: Env, handle: string, email: string,
  subpath: string, context: PageContext) {
  const db = env.DB;
  const { url } = context;
  const home = personalPath(handle);
  const post = request.method === "POST";
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, queryLimit);
  const render = async (title: string, content: string,
    { status, id, notice, script }: { status?: number; id?: string; notice?: keyof typeof notices; script?: string[] } = {}) => {
    const notes = await personalList(db, handle, query);
    const items = notes.map(note => {
      const target = home + "/doc/" + encodeURIComponent(note.doc_id);
      const href = query ? target + "?" + new URLSearchParams({ q: query }) : target;
      const prefix = prefixedId.exec(note.doc_id)?.[1];
      return `<li><a href="${escape(href)}"${id === note.doc_id ? ' aria-current="page"' : ""}>
<span class="doc-title">${escape(note.title)}</span><span class="doc-meta">${tokyoTime(note.updated_at)}${prefix ? `<code>${escape(prefix)}</code>` : ""}</span></a></li>`;
    }).join("");
    const empty = query ? `「${escape(query)}」に一致するノートはありません．` : "まだノートはありません．";
    let next: string | undefined;
    if (notice) {
      // Decode each field for matching and keep the original text of the remaining fields.
      const remaining = url.search.slice(1).split("&")
        .filter(part => new URLSearchParams("?" + part).get(notice) !== "1");
      next = url.pathname + (remaining.length ? "?" + remaining.join("&") : "");
    }
    const banner = notice ? `<p class="save-notice" role="status">${notices[notice]}</p>` : "";
    return page(subpath ? `${title} | Karte Personal` : title, `<main class="workspace ${subpath ? "has-detail" : "list-only"}">
<section class="sidebar" aria-labelledby="list-title">
${notice === "deleted" ? banner : ""}
${subpath ? "" : '<h1 class="list-heading">Karte Personal</h1>'}
<form action="${home}" method="get" role="search"><label for="q">検索する言葉</label>
<div class="search"><input id="q" name="q" type="search" maxlength="${queryLimit}" value="${escape(query)}"><button class="button secondary">検索</button></div></form>
<p><a class="button ${subpath === "new" ? "secondary" : "primary"}" href="${home}/new">新しいノート</a></p>
<div class="search-summary"><h2 id="list-title">${query ? `検索結果 ${notes.length} 件` : "最近のノート"}</h2>
${query ? `<a href="${home}">検索をクリア</a>` : ""}</div>
<div class="list">${items ? `<ul class="documents">${items}</ul>` : `<p>${empty}</p>`}</div></section>
<div class="preview"><div class="paper">
${subpath ? listBack(home, query, "ノート一覧へ戻る") : ""}${notice === "saved" ? banner : ""}<h1>${escape(title)}</h1>
${content}</div></div></main>`,
      context, { status, section: "personal", script, next });
  };

  if (!subpath) {
    const notice = url.searchParams.getAll("deleted").includes("1") ? "deleted" : undefined;
    return post ? response(null, 405, { Allow: "GET" })
      : render("Karte Personal", "<p>ノートを作るか，一覧から開いてください．</p>", { notice });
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

  if (mode === "edit" && post) return response(null, 405, { Allow: "GET" });
  if (mode === "delete" && post) {
    return await personalDelete(db, handle, id) ? redirect(home + "?deleted=1", [], 303) : missingPage(context);
  }

  const existing = creating ? { title: "", body: "" } : await personalRead(db, handle, id);
  if (!existing) return missingPage(context);
  if (mode === "delete") {
    return page("ノートを削除 | Karte Personal", `<main class="message">
<h1>ノートを削除しますか？</h1>
<p>「${escape(existing.title)}」を削除します．削除したノートは元に戻せません．</p>
<form class="actions" action="${escape(doc)}/delete" method="post">
<button class="button danger">削除する</button>
<a class="button secondary" href="${escape(doc)}">やめる</a></form></main>`, context, { section: "personal" });
  }

  const action = creating ? home + "/new" : doc;
  const cancel = creating ? home : doc;
  const editTitle = creating ? "新しいノート" : "ノートを編集";
  if (post) {
    // A form may percent-encode every UTF-8 byte and expand line breaks to CRLF.
    const form = await readForm(request, 9 * (titleLimit + bodyLimit) + 32);
    if (!form || form.getAll("title").length > 1 || form.getAll("body").length > 1) {
      return render(editTitle, noteForm(action, cancel, existing, { message: "入力を読み取れませんでした．", title: true, body: true }), { status: 400, id });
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
      return render(editTitle, noteForm(action, cancel, clipped, error), { status: 400, id });
    }
    if (creating) return redirect(home + "/doc/" + await personalCreate(db, handle, note) + "?saved=1", [], 303);
    return await personalUpdate(db, handle, id, note) ? redirect(doc + "?saved=1", [], 303) : missingPage(context);
  }
  if (creating || mode === "edit") return render(editTitle, noteForm(action, cancel, existing), { id });
  const notice = url.searchParams.getAll("saved").includes("1") ? "saved" : undefined;
  const target = ephyOrigin(env.EPHY_ORIGIN);
  const link = target ? await activeEphyLink(db, handle) : undefined;
  const ask = target && link?.ephy_email === email.toLowerCase()
    ? ephyAskUrl(target, `Karte Personal のノート「${existing.title}」（${url.origin}${doc}）について相談したいです．`)
    : undefined;
  const html = markdown.render(existing.body);
  return render(existing.title, `<div class="actions">
<button id="print" class="button secondary" type="button">印刷</button>
<a class="button primary" href="${escape(doc)}/edit">編集</a>
<a class="button danger" href="${escape(doc)}/delete" aria-label="削除（「${escape(existing.title)}」）">削除</a>
</div>${ask ? `<p class="ephy-ask"><a href="${escape(ask)}" rel="noreferrer">ephy にお願いする</a></p>` : ""}
<article>${html}</article>`, { id, script: noteScripts(html), notice });
}
