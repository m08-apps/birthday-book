"use strict";
/* 誕生日名簿。名簿は暗号化してこの端末の中だけに保存し、外部へは送らない。 */
/* 公開するたびに、ここと sw.js の版の番号を一緒に上げる。設定画面に出る */
const APP_VERSION = "19", APP_DATE = "2026/12/29";
const DB = "birthday-book", PASS_MIN = 4, PASS_SAFE = 12, BACKUP_DAYS = 30, PBKDF2_ROUNDS = 600000;
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, "0");
const lastDay = (y, m) => new Date(y, m, 0).getDate();
const FIELDS = ["name", "kana", "birth", "tel", "mail", "zip", "addr", "memo"];

/* ---- 今日の日付（開いたまま日付が変わっても直す） ---- */
let now, Y, M, D;
function setToday() { now = new Date(); Y = now.getFullYear(); M = now.getMonth() + 1; D = now.getDate(); }
setToday();
const todayIso = () => `${Y}-${pad(M)}-${pad(D)}`;

/* ---- 文字の整形と確認 ---- */
const clean = (s, max) => String(s ?? "").normalize("NFC").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
/* メモは改行を残し、長さの上限を設けない */
const toMemo = s => String(s ?? "").normalize("NFC").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").replace(/^\s*\n/, "").trimEnd();
const toKana = s => clean(String(s ?? "").normalize("NFKC"), 60).replace(/[\u3041-\u3096]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60));
const toHalf = s => String(s ?? "").normalize("NFKC").replace(/[‐‑–—―−ー]/g, "-").trim();
function toTel(s) {                      // Excelで先頭の0が消えた番号は補う
  let t = toHalf(s).replace(/\s+/g, "");
  if (/^[1-9]\d{8,9}$/.test(t)) t = "0" + t;
  return t;
}
const toZip = s => {                     // 7桁そろっていれば 123-4567 の形にする
  const t = toHalf(s).replace(/〒|\s/g, ""), r = /^(\d{3})-?(\d{4})$/.exec(t);
  return r ? `${r[1]}-${r[2]}` : t.slice(0, 20);
};
const zipOk = z => !z || /^\d{3}-\d{4}$/.test(z);
const telOk = t => !t || (/^\+?[\d()-]+$/.test(t) && t.replace(/\D/g, "").length >= 9 && t.replace(/\D/g, "").length <= 15);
const mailOk = m => !m || (m.length <= 254 && /^[^\s@<>"?&,;:]+@[^\s@<>"?&,;:]+\.[^\s@<>"?&,;:]+$/.test(m));
function validIso(s) {
  const r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); if (!r) return false;
  const [y, m, d] = r.slice(1).map(Number);
  return y >= 1900 && m >= 1 && m <= 12 && d >= 1 && d <= lastDay(y, m) && s <= todayIso();
}
function toIso(s) {                      // 1980/1/2、1980年1月2日、昭和55年1月2日、S55.1.2 を読む
  const t = String(s ?? "").normalize("NFKC").replace(/\s/g, "").replace(/元年/, "1年");
  const r = /^(明治|大正|昭和|平成|令和|[MTSHR])?(\d{1,4})[年\/.-](\d{1,2})[月\/.-](\d{1,2})日?$/i.exec(t);
  if (!r) return "";
  const base = { 明治: 1867, 大正: 1911, 昭和: 1925, 平成: 1988, 令和: 2018, M: 1867, T: 1911, S: 1925, H: 1988, R: 2018 };
  if (!r[1] && r[2].length !== 4) return "";
  const iso = `${r[1] ? base[r[1].toUpperCase()] + Number(r[2]) : r[2]}-${pad(r[3])}-${pad(r[4])}`;
  return validIso(iso) ? iso : "";
}
function normalize(p) {
  return { name: clean(p.name, 40), kana: toKana(p.kana), birth: String(p.birth ?? ""), tel: toTel(p.tel), mail: toHalf(p.mail), zip: toZip(p.zip), addr: clean(p.addr, 120), memo: toMemo(p.memo) };
}
function check(p) {                      // 問題があれば [欄の名前, 理由]
  if (!p.name) return ["name", "氏名を入れてください。"];
  if (!validIso(p.birth)) return ["birth", "生年月日を、今日までの日付で入れてください。"];
  if (!telOk(p.tel)) return ["tel", "電話番号は、数字とハイフンで入れてください。"];
  if (!mailOk(p.mail)) return ["mail", "メールアドレスの形が正しくありません。"];
  if (!zipOk(p.zip)) return ["zip", "郵便番号は、7桁の数字で入れてください。"];
  return null;
}

/* ---- 保存 ---- */
const blank = () => ({ v: 1, people: [], done: {}, lastBackup: "", changed: false });
function readState(o) {                  // 保存データ・控えの中身を確かめてから使う
  if (!o || o.v !== 1 || !Array.isArray(o.people)) return null;
  const s = blank(), ids = new Set();
  for (const raw of o.people) {
    if (!raw || typeof raw.id !== "string" || !/^[\w-]{1,60}$/.test(raw.id) || ids.has(raw.id)) return null;
    const p = normalize(raw); if (!p.name || !validIso(p.birth)) return null;
    if (!telOk(p.tel)) p.tel = ""; if (!mailOk(p.mail)) p.mail = ""; if (!zipOk(p.zip)) p.zip = "";
    ids.add(raw.id); s.people.push({ id: raw.id, ...p });
  }
  for (const [k, v] of Object.entries(o.done || {})) {
    const r = /^([\w-]+)_(\d{4})$/.exec(k);
    if (r && ids.has(r[1]) && /^\d{4}-\d{2}-\d{2}$/.test(v)) s.done[k] = v;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(o.lastBackup || "")) s.lastBackup = o.lastBackup;
  s.changed = !!o.changed;
  return s;
}
let S = blank(), broken = false, secret = null, queue = Promise.resolve();
const channel = "BroadcastChannel" in window ? new BroadcastChannel(DB) : null;
/* 端末内の保存：取り出せない鍵（extractable: false）で AES-GCM 暗号化してから IndexedDB に置く。平文は保存しない */
const openDb = () => new Promise((ok, ng) => {
  const q = indexedDB.open(DB, 1);
  q.onupgradeneeded = () => q.result.createObjectStore("kv"); q.onsuccess = () => ok(q.result); q.onerror = () => ng(q.error); q.onblocked = () => ng(new Error("blocked"));
});
async function readDb() {
  const db = await openDb();
  try { return await new Promise((ok, ng) => { const s = db.transaction("kv").objectStore("kv"), k = s.get("key"), d = s.get("data"); s.transaction.oncomplete = () => ok({ key: k.result, data: d.result }); s.transaction.onerror = s.transaction.onabort = () => ng(s.transaction.error); }); }
  finally { db.close(); }
}
async function writeDb(key, data) {
  const db = await openDb();
  try { await new Promise((ok, ng) => { const x = db.transaction("kv", "readwrite"), s = x.objectStore("kv"); s.put(key, "key"); s.put(data, "data"); x.oncomplete = ok; x.onerror = x.onabort = () => ng(x.error); }); }
  finally { db.close(); }
}
async function load() {
  broken = false;
  try {
    const { key, data } = await readDb();
    if (!data) { secret = key || null; S = blank(); return; }
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.iv }, key, data.body);
    const s = readState(JSON.parse(new TextDecoder().decode(plain)));
    if (s) { S = s; secret = key; } else broken = true;
  } catch { broken = true; }
}
async function store() {
  if (!secret) secret = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  await writeDb(secret, { iv, body: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, secret, new TextEncoder().encode(JSON.stringify(S))) });
  channel?.postMessage("changed");
}
function commit(change, mark = true) {   // 順番に保存する。失敗したら、画面の内容も元に戻す
  const run = async () => {
    if (broken) { toast("保存データを読めないため、変更できません"); return false; }
    const before = JSON.stringify(S);
    change(); if (mark) S.changed = true;
    try { await store(); return true; }
    catch { S = JSON.parse(before); render(); toast("保存できませんでした。空き容量を確かめてください"); return false; }
  };
  return queue = queue.then(run, run);
}

/* ---- 誕生日の計算 ---- */
const parts = b => b.split("-").map(Number);
const dayIn = (b, y) => { const [, m, d] = parts(b); return Math.min(d, lastDay(y, m)); };   // 2/29生まれは、平年は2/28
const age = b => { const [y, m] = parts(b); return Y - y - (M < m || (M === m && D < dayIn(b, Y)) ? 1 : 0); };
const inMonth = (y, m) => S.people.filter(p => { const b = parts(p.birth); return b[1] === m && b[0] < y; })
  .sort((a, b) => dayIn(a.birth, y) - dayIn(b.birth, y) || byKana(a, b));
const byKana = (a, b) => (a.kana || a.name).localeCompare(b.kana || b.name, "ja");
const wareki = b => { const [y, m, d] = parts(b); return new Intl.DateTimeFormat("ja-JP-u-ca-japanese", { era: "long", year: "numeric" }).format(new Date(y, m - 1, d)); };
const LONG = { 60: "還暦", 70: "古希", 77: "喜寿", 80: "傘寿", 88: "米寿", 90: "卒寿", 99: "白寿" };
const md = iso => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;

/* ---- 画面の部品。文字は必ず textContent で入れる ---- */
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v; else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, ""); else if (v !== false && v != null) e.setAttribute(k, v);
  }
  e.append(...kids.filter(k => k != null)); return e;
}
const btn = (text, onclick, cls = "") => el("button", { type: "button", class: "btn " + cls, text, onclick });
function icon(path) {
  const ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg"), p = document.createElementNS(ns, "path");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); p.setAttribute("d", path); s.append(p); return s;
}
let tab = "home", view = { y: Y, m: M }, query = "", timer, back;

/* ---- ホーム（最初の画面）：先月から再来月までの4か月の人数。押すと、その月の誕生日タブを開く ---- */
const nobody = () => el("div", { class: "empty gap" }, el("p", { text: "名簿がまだありません。" }), btn("1人目を追加", () => form()), btn("Excelの名簿を取り込む", importCsv, "sub"));
function home() {
  const tips = notices(), isWarn = n => n.classList.contains("warn"), out = [el("h1", { text: "ホーム" }), ...tips.filter(isWarn)];
  if (!S.people.length) return [...out, nobody()];
  const num = (label, n) => el("span", { class: "num" }, label, el("b", { text: n }), "人");
  const card = i => {
    const t = new Date(Y, M - 1 + i, 1), y = t.getFullYear(), m = t.getMonth() + 1, all = inMonth(y, m).length, fin = inMonth(y, m).filter(p => S.done[`${p.id}_${y}`]).length;
    const fill = el("i"); fill.style.transform = `scaleX(${all ? fin / all : 0})`;
    const state = !all ? "" : fin === all ? "全員に連絡済" : `未連絡 ${all - fin}人`;
    return el("button", { type: "button", class: "sum", onclick: () => { view = { y, m }; tab = "birth"; render(); } },
      el("span", { class: "sumhead" }, el("strong", { text: `${y !== Y ? y + "年" : ""}${m}月` }), el("small", { text: ["先月", "今月", "来月", "再来月"][i + 1] }), el("span", { class: "state" + (all && fin < all && i < 1 ? " late" : ""), text: state }), icon("M9 5l7 7-7 7")),
      el("span", { class: "nums" }, num("誕生日", all), num("連絡済", fin)), el("span", { class: "bar", "aria-hidden": "true" }, fill));
  };
  return [...out, ...[-1, 0, 1, 2].map(card), ...tips.filter(n => !isWarn(n))];
}

/* ---- 誕生日（月ごとの一覧） ---- */
function row(p, y) {
  const [by, m] = parts(p.birth), d = dayIn(p.birth, y), key = `${p.id}_${y}`, ok = S.done[key], old = y - by;
  const today = y === Y && m === M && d === D, late = !ok && !today && new Date(y, m - 1, d) < now;
  const info = el("small", { text: `${old}歳${LONG[old] ? `（${LONG[old]}）` : ""}` });
  if (ok) info.append(`・${md(ok)} 連絡済`);
  else if (today) info.append("・", el("span", { class: "late", text: "今日が誕生日" }));
  else if (late) info.append("・", el("span", { class: "late", text: "過ぎています" }));
  return el("li", { class: "row" + (ok ? " done" : "") + (today && !ok ? " today" : "") },
    el("div", { class: "day" }, el("b", { text: d }), el("span", { text: "日月火水木金土"[new Date(y, m - 1, d).getDay()] + "曜" })),
    el("button", { type: "button", class: "who", onclick: () => detail(p.id) }, p.kana ? el("small", { class: "kana", text: p.kana }) : null, el("strong", { text: p.name }), info),
    el("label", { class: "check" }, el("input", { type: "checkbox", id: "c" + key, checked: !!ok, "aria-label": `${p.name}さんに連絡済`, onchange: () => toggle(p, key) })));
}
async function toggle(p, key) {
  const before = S.done[key];
  const put = v => commit(() => { if (v) S.done[key] = v; else delete S.done[key]; });
  if (!await put(before ? "" : todayIso())) return;
  render(); $("c" + key)?.focus({ preventScroll: true });
  toast(before ? `${p.name}さんを未連絡に戻しました` : `${p.name}さんを連絡済にしました`, async () => { await put(before); render(); });
}
function notices() {
  const out = [], standalone = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
  if (broken) out.push(el("div", { class: "note warn" }, el("p", { text: "保存データを読めませんでした。元のデータは消さずに残しています。「設定」から控えを復元してください。" })));
  if (/iPhone|iPad/.test(navigator.userAgent) && !standalone)
    out.push(el("div", { class: "note warn" }, el("p", { text: "名簿を入れる前に、Safariの「共有」から「ホーム画面に追加」をしてください。ここで入れた名簿は、ホーム画面のアプリに引き継がれないことがあります。" })));
  const days = S.lastBackup ? Math.floor((now - new Date(S.lastBackup + "T00:00")) / 864e5) : Infinity;
  if (S.people.length && S.changed && days >= BACKUP_DAYS)
    out.push(el("div", { class: "note" }, el("p", { text: S.lastBackup ? `控えを${days}日間保存していません。` : "名簿の控えがまだありません。iPhoneの故障などで失う前に保存してください。" }), btn("控えを作る", backup, "sub")));
  return out;
}
function birthdays() {
  const { y, m } = view, all = inMonth(y, m), isDone = p => S.done[`${p.id}_${y}`], rest = all.filter(p => !isDone(p)), fin = all.filter(isDone);
  const move = n => { const t = new Date(y, m - 1 + n, 1); view = { y: t.getFullYear(), m: t.getMonth() + 1 }; render(); document.querySelectorAll(".arrow")[n > 0 ? 1 : 0].focus(); };
  const arrow = (n, label, path) => { const b = el("button", { type: "button", class: "arrow", "aria-label": label, onclick: () => move(n) }); b.append(icon(path)); return b; };
  const out = [el("div", { class: "month" }, el("h1", { text: `${y !== Y ? y + "年" : ""}${m}月の誕生日` }), el("div", { class: "arrows" }, arrow(-1, "前の月", "M15 5l-7 7 7 7"), arrow(1, "次の月", "M9 5l7 7-7 7")))];
  if (y !== Y || m !== M) out.push(btn("今月に戻る", () => { view = { y: Y, m: M }; render(); }, "sub back"));
  const tips = notices(), low = tips.filter(n => !n.classList.contains("warn"));   // 控えのお知らせは一覧の下に出す
  out.push(...tips.filter(n => n.classList.contains("warn")));
  if (!S.people.length) return [...out, nobody()];
  if (!all.length) return [...out, el("p", { class: "empty gap", text: "この月に誕生日の人はいません。" }), ...low];
  const fill = el("i"); fill.style.transform = `scaleX(${fin.length / all.length})`;
  out.push(el("p", { class: "count" }, "未連絡", el("b", { text: rest.length }), `人（${all.length}人中 ${fin.length}人に連絡済）`), el("div", { class: "bar", "aria-hidden": "true" }, fill));
  out.push(el("h2", { class: "sec", text: "未連絡" }), rest.length ? el("ul", { class: "list" }, ...rest.map(p => row(p, y))) : el("p", { class: "empty", text: "全員に連絡しました。" }));
  if (fin.length) out.push(el("h2", { class: "sec", text: "連絡済" }), el("ul", { class: "list" }, ...fin.map(p => row(p, y))));
  return [...out, ...low];
}

/* ---- 名簿 ---- */
const forSearch = s => String(s ?? "").normalize("NFKC").replace(/[\u3041-\u3096]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60)).toLowerCase().replace(/[\s-]/g, "");
function inMemo(memo, q) {               // メモは1行ずつ探し、見つかった所の前後を結果に出す
  const line = q && memo.split("\n").find(t => forSearch(t).includes(q)); if (!line) return null;
  const edge = (lo, hi, ok) => { while (hi - lo > 1) { const c = (lo + hi) >> 1; if (ok(c)) lo = c; else hi = c; } return [lo, hi]; };
  const [from] = edge(0, line.length, i => forSearch(line.slice(i)).includes(q)), [, to] = edge(from, line.length, i => !forSearch(line.slice(from, i)).includes(q));
  const head = Math.max(0, from - 8);
  return el("small", { class: "hit" }, "メモ：" + (head ? "…" : "") + line.slice(head, from), el("mark", { text: line.slice(from, to) }), line.slice(to, to + 60));
}
function book() {
  const box = el("div");
  const draw = () => {
    const q = forSearch(query), found = new Map(S.people.map(p => [p, inMemo(p.memo, q)])), hit = S.people.filter(p => found.get(p) || [p.name, p.kana, p.zip, p.addr, p.tel, p.mail].some(v => forSearch(v).includes(q))).sort(byKana);
    box.replaceChildren(el("h2", { class: "sec", text: `${hit.length}人` }), hit.length
      ? el("ul", { class: "list" }, ...hit.map(p => { const [y, m, d] = parts(p.birth);
        return el("li", { class: "row" }, el("button", { type: "button", class: "who wide", onclick: () => detail(p.id) }, p.kana ? el("small", { class: "kana", text: p.kana }) : null, el("strong", { text: p.name }), el("small", { text: `${age(p.birth)}歳・${y}年${m}月${d}日` }), found.get(p))); }))
      : el("p", { class: "empty", text: S.people.length ? "見つかりません。別の言葉で探してください。" : "名簿がまだありません。「追加」から入れてください。" }));
  };
  draw();
  return [el("div", { class: "head" }, el("h1", { text: "名簿" }), btn("追加", () => form())),
    el("input", { class: "search", type: "search", "aria-label": "名簿を探す", placeholder: "氏名・住所・電話・メモで探す", value: query, oninput: e => { query = e.target.value; draw(); } }), box];
}
function detail(id) {
  const p = S.people.find(x => x.id === id); if (!p) return;
  const [y, m, d] = parts(p.birth), item = (k, v) => el("div", {}, el("dt", { text: k }), typeof v === "string" ? el("dd", { text: v }) : el("dd", {}, v));
  open(p.name, p.kana ? el("small", { class: "kana", text: p.kana }) : null, el("h2", { text: p.name }), el("dl", {},
    item("生年月日", `${y}年（${wareki(p.birth)}）${m}月${d}日`), item("年齢", `${age(p.birth)}歳`),
    item("電話", p.tel ? el("a", { href: "tel:" + p.tel.replace(/[^\d+]/g, ""), text: p.tel }) : "未入力"),
    item("メール", p.mail ? el("a", { href: "mailto:" + encodeURIComponent(p.mail).replace("%40", "@"), text: p.mail }) : "未入力"),
    item("住所", [p.zip && "〒" + p.zip, p.addr].filter(Boolean).join(" ") || "未入力"), el("div", { class: "memo" }, el("dt", { text: "メモ" }), el("dd", { text: p.memo || "なし" }))),
    el("div", { class: "acts stay" }, btn("閉じる", close, "sub"), btn("編集", () => form(id))));
}
/* ---- 郵便番号から住所（データはアプリに内蔵。調べるときも外へは送らない） ---- */
let zipReady;
function loadZip() {                     // 入力画面を開いたときに、内蔵のデータを一度だけ読む
  return zipReady ??= new Promise((ok, ng) => {
    const s = el("script", { src: "zip.js", onload: () => { s.remove(); const z = self.ZIP_DATA; if (z) ok({ cities: z.cities.split("\n"), rows: z.rows.split("\n") }); else ng(new Error("zip")); }, onerror: () => { s.remove(); ng(new Error("zip")); } });
    document.head.append(s);
  }).catch(e => { zipReady = undefined; throw e; });
}
async function findZip(zip) {            // "100-0001" → ["東京都千代田区千代田"]
  const { cities, rows } = await loadZip(), head = zip.slice(0, 3) + "|", low = zip.slice(4), out = [];
  for (const line of rows) {
    if (!line.startsWith(head)) continue;
    const [, c, list] = line.split("|");
    for (const t of list.split(",")) if (t.startsWith(low)) out.push(cities[c] + t.slice(4));
  }
  return [...new Set(out)];
}
function zipHelper(zip, addr) {          // 郵便番号の欄の下に、結果や候補を出す
  const box = el("div", { class: "zip", role: "status" }); let filled = "", asked = toZip(zip.value);
  const say = (text, ...kids) => box.replaceChildren(el("p", { text }), ...kids);
  const put = a => { addr.value = filled = a; say("住所を入れました。番地・建物名を続けて入れてください。"); };
  const choose = list => el("div", { class: "picks" }, ...list.map(a => el("button", { type: "button", text: a, onclick: () => { put(a); addr.focus(); } })));
  const look = async () => {
    const z = toZip(zip.value); if (z === asked) return;
    asked = z; box.replaceChildren();
    if (filled && addr.value === filled) addr.value = filled = "";   // 前の番号で自動入力した住所を残さない
    if (!z || !zipOk(z)) return;
    let list; try { list = await findZip(z); } catch { if (asked === z) { asked = ""; say("住所のデータを読めませんでした。住所を直接入れてください。"); } return; }
    if (asked !== z) return;             // 調べている間に番号が変わった
    if (!list.length) return say("この番号の住所は見つかりません。番号を確かめるか、住所を直接入れてください。");
    const free = !addr.value.trim() || addr.value === filled;   // 手で入れた住所は、勝手に上書きしない
    if (list.length === 1 && free) return put(list[0]);
    if (list.length === 1 && addr.value.startsWith(list[0])) return;
    say(free ? `${list.length}件あります。住所を選んでください。` : "入力済みの住所は変えていません。置きかえるときは押してください。", choose(list));
  };
  zip.addEventListener("input", look); loadZip().catch(() => {});
  return box;
}
/* ---- 氏名を打ったときの読みから、フリガナを入れる ----
   漢字に変わる前に打った「ひらがな」を、文字のかたまりごとに覚えておく。辞書も通信も使わない。
   貼り付けなど、読みを打っていない漢字があるときは、間違いを入れずに空のままにする */
const isKana = t => /^[\u3041-\u3096\u30a1-\u30ff\uff66-\uff9f\s]+$/.test(t);
function kanaHelper(name, kana) {
  const box = el("div", { class: "zip", role: "status" });
  let parts = name.value ? [{ t: name.value, k: isKana(name.value) ? name.value : null }] : [];
  let composing = false, raw = "", fresh = false, filled = "";
  const piece = t => ({ t, k: isKana(t) ? t : null });
  const change = () => {                 // 前の文字と見くらべて、変わった所だけを取り出す
    const a = parts.map(x => x.t).join(""), b = name.value; let s = 0, e = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
    return { same: a === b, s, end: a.length - e, put: b.slice(s, b.length - e) };
  };
  const listen = () => {                 // 変換する前の読みを覚える（ローマ字入力の打ちかけは除く）
    const { s, put } = change(), t = put.replace(/[a-zａ-ｚ]{1,3}$/i, "");
    if (!t || !isKana(t)) return;
    if (fresh && t.length > 1) {         // 前半だけ変換したとき、残りの読みを前のかたまりから外す
      let at = 0; const prev = parts.find(x => (at += x.t.length) === s);
      if (prev?.k && !isKana(prev.t) && prev.k.length > t.length && prev.k.endsWith(t)) prev.k = prev.k.slice(0, -t.length);
    }
    fresh = false; raw = t + (/[^a-zａ-ｚ][nｎ]$/i.test(put) ? "ん" : "");
  };
  const settle = byIme => {
    const { same, s, end, put } = change(); if (same) return;
    const left = [], right = [], gone = []; let at = 0;
    for (const x of parts) {
      const from = at, to = at += x.t.length;
      if (to <= s) left.push(x); else if (from >= end) right.push(x);
      else {
        if (from < s) left.push(piece(x.t.slice(0, s - from)));
        if (to > end) right.unshift(piece(x.t.slice(end - from)));
        gone.push(from >= s && to <= end ? x : piece(x.t.slice(Math.max(0, s - from), end - from)));
      }
    }
    const old = gone.length && gone.every(x => x.k !== null && (byIme || isKana(x.t))) ? gone.map(x => x.k).join("") : null;
    const read = isKana(put) ? put : /\p{Script=Han}/u.test(put) ? (byIme && raw) || old : null;
    parts = [...left, ...(put ? [{ t: put, k: read }] : []), ...right];
    if (kana.value && kana.value !== filled) return;   // 手で入れたフリガナは、勝手に書きかえない
    const all = parts.every(x => x.k !== null) ? toKana(parts.map(x => x.k).join("")) : "";
    kana.value = filled = all;
    box.replaceChildren(...(all ? [el("p", { text: "打った読みから入れました。違うときは直してください。" })] : name.value.trim() ? [el("p", { text: "読みが分かりません。フリガナを入れてください。" })] : []));
  };
  name.addEventListener("compositionstart", () => { composing = fresh = true; raw = ""; });
  name.addEventListener("compositionend", () => { composing = false; settle(true); raw = ""; });
  name.addEventListener("input", () => { if (composing) listen(); else settle(false); });
  kana.addEventListener("input", () => box.replaceChildren());
  return box;
}
/* ---- 生年月日のリール（年・月・日を指で回す） ---- */
const REEL_HOLD = 1;                     // 目盛りの引っかかり。1で無し、大きいほど強い
const REEL_H = 36, REEL_R = 90;                       // 1行の高さと、円筒の半径。app.css の .reel と合わせる
const firstBirth = () => `${Y - 18}-06-01`;   // 初期値：今の年から18年前の6月1日
/* 1つ動くごとの「カチッ」。音はその場で作り、ファイルも通信も使わない */
let sound, lastTick = 0;
function wakeTick() {                    // 音は、画面を押したあとでないと鳴らせない
  try {
    if (navigator.audioSession) navigator.audioSession.type = "ambient";   // 再生中の音楽を止めない
    sound ??= new AudioContext(); if (sound.state !== "running") sound.resume().catch(() => {});
  } catch { /* 音が使えない端末では鳴らさない */ }
}
/* iPhoneは、画面を押したその瞬間に準備しないと音が出ない。PCは準備に時間がかかるので、押したあとに回す */
document.addEventListener("click", () => { if (sound?.state === "running") return; if (navigator.maxTouchPoints) wakeTick(); else setTimeout(wakeTick, 400); }, true);
function tick() {
  const t = performance.now(); if (t - lastTick < 25) return; lastTick = t;
  if (sound?.state === "running") {
    const s = sound.currentTime;
    for (const [type, from, to, loud, len] of [["square", 3200, 900, .1, .008], ["sine", 420, 160, .5, .03]]) {   // 「カチ」＋低い「コツ」
      const o = sound.createOscillator(), g = sound.createGain();
      o.type = type; o.frequency.setValueAtTime(from, s); o.frequency.exponentialRampToValueAtTime(to, s + len);
      g.gain.setValueAtTime(loud, s); g.gain.exponentialRampToValueAtTime(.001, s + len);
      o.connect(g).connect(sound.destination); o.start(s); o.stop(s + len + .005);
    }
  }
  if (navigator.vibrate && navigator.userActivation?.hasBeenActive) navigator.vibrate(5);   // iPhoneには振動の命令が無い
}
function reel(value, decided) {          // decided：登録済みの日は、確定した形で出す
  let [y, m, d] = parts(value);
  const band = el("div", { class: "band" });   // 選択中の帯。色は変えない
  const text = el("p", { class: "picked", "aria-live": "polite" });
  /* 指で回すのは透明な層（c）、数字を描くのは動かない層（faces）。数字の位置は、回した量だけから決める。
     iPhoneはスクロールを画面側で先に動かすため、動く層に数字を置いて補正すると、がたついて見える。
     copies を2以上にすると、同じ並びをくり返して端をなくす（ループ）。止まったら真ん中の組へ戻す */
  const column = (label, from, count, copies, now, onpick, onstop) => {
    const c = el("div", { class: "reel", role: "spinbutton", tabindex: 0, "aria-label": `生年月日の${label}` });
    const rows = Array.from({ length: count * copies }, () => el("div"));
    const faces = Array.from({ length: 11 }, () => el("span", {}, el("b"), label));
    const last = () => count * copies - 1, valueAt = i => from + i % count, middle = n => (copies >> 1) * count + n - from;
    let cur = now, at = middle(now), idle, touching = false, frame = 0, until = 0, unit = REEL_H;   // unit：実際の1行の高さ。画面の倍率によって36pxからわずかにずれる
    c.append(...rows); c.box = el("div", { class: "col" }, el("div", { class: "faces", "aria-hidden": "true" }, ...faces), c);
    const mark = () => { c.setAttribute("aria-valuenow", cur); c.setAttribute("aria-valuetext", cur + label); };
    /* 円筒に見せる：中央から離れた行ほど奥へ倒す。上下にだけ動かし、横の位置と幅は変えない */
    const draw = () => {
      const pos = c.scrollTop / unit, mid = Math.round(pos), off = pos - mid;
      const held = mid + Math.sign(off) * Math.pow(Math.abs(off) * 2, REEL_HOLD) / 2;   // REEL_HOLD が1なら、指の動きのとおりに流れる
      for (let i = mid - 5; i <= mid + 5; i++) {
        const f = faces[(i % 11 + 11) % 11], turn = (i - held) * REEL_H / REEL_R, seen = i >= 0 && i <= last() && Math.abs(turn) < 1.5;
        f.style.visibility = seen ? "visible" : "hidden"; if (!seen) continue;
        const n = String(valueAt(i)); if (f.firstChild.textContent !== n) f.firstChild.textContent = n;
        f.classList.toggle("on", i === at);
        f.style.transform = `translateY(${(REEL_R * Math.sin(turn)).toFixed(2)}px) scaleY(${Math.cos(turn).toFixed(3)})`;
      }
    };
    const read = () => {                 // 回した量を読み、数字が変わったら知らせる
      const i = Math.min(last(), Math.max(0, Math.round(c.scrollTop / unit))), n = valueAt(i);
      if (i !== at) { const moved = n !== cur; at = i; cur = n; mark(); if (moved) { tick(); onpick(n); } }
      draw();
    };
    const follow = () => {               // 回っている間は、画面の1コマごとに描き直す
      frame = 0; if (!c.clientHeight) return;   // たたんでいる間は数えない
      read(); if (touching || performance.now() < until) frame = requestAnimationFrame(follow);
    };
    const run = () => { until = performance.now() + 150; if (!frame) frame = requestAnimationFrame(follow); };
    const settle = () => { clearTimeout(idle); idle = setTimeout(() => { if (touching || !c.clientHeight) return; if (copies > 1 && at !== middle(cur)) c.home(); onstop?.(); }, 200); };
    c.to = (i, smooth) => c.scrollTo({ top: Math.min(last(), Math.max(0, i)) * unit, behavior: smooth && !matchMedia("(prefers-reduced-motion:reduce)").matches ? "smooth" : "instant" });
    c.home = () => { unit = rows[0].getBoundingClientRect().height || REEL_H; at = middle(cur); mark(); c.to(at); draw(); };
    c.limit = n => {                     // 日の数を月に合わせる
      if (n !== count) { count = n; cur = Math.min(cur, n); rows.forEach((x, i) => { x.hidden = i > last(); }); c.home(); }
      return cur;
    };
    c.addEventListener("scroll", () => { run(); settle(); });
    c.addEventListener("click", e => {   // 見えている行を押すと、その行へ
      const r = c.getBoundingClientRect(), dy = Math.max(-1, Math.min(1, (e.clientY - r.top - r.height / 2) / REEL_R));
      c.to(at + Math.round(Math.asin(dy) * REEL_R / REEL_H), true);
    });
    c.addEventListener("touchstart", () => { touching = true; run(); }, { passive: true });
    for (const k of ["touchend", "touchcancel"]) c.addEventListener(k, () => { touching = false; wakeTick(); run(); settle(); }, { passive: true });
    c.addEventListener("keydown", e => { const step = { ArrowUp: -1, ArrowDown: 1, PageUp: -10, PageDown: 10 }[e.key]; if (step) { e.preventDefault(); c.to(at + step); } });
    mark(); return c;
  };
  const day = () => Math.min(d, lastDay(y, m));   // 2月31日のような日は、月末の日として扱う
  const fit = () => { d = days.limit(lastDay(y, m)); };   // 日のリールの組み直しは重いので、年・月が止まってから行う
  const show = () => { box.say(""); text.replaceChildren(`${y}年${m}月${day()}日`, el("small", { text: validIso(box.value) ? `${wareki(box.value)}・${age(box.value)}歳` : "まだ来ていない日です" })); };
  const years = column("年", 1900, Math.max(Y, y) - 1899, 1, y, n => { y = n; show(); }, fit);
  const months = column("月", 1, 12, 41, m, n => { m = n; show(); }, fit);
  const days = column("日", 1, 31, 21, d, n => { d = n; show(); });
  const reels = el("div", { class: "reels" }, band, years.box, months.box, days.box), warn = el("p", { class: "err", role: "alert", hidden: true });
  const key = el("button", { type: "button", class: "fix", onclick: () => box.set(!box.done) });
  const box = el("div", { class: "birth" }, el("div", { class: "pickedrow" }, text, key), warn, reels);
  Object.defineProperty(box, "value", { get: () => `${y}-${pad(m)}-${pad(day())}` });
  box.say = t => { warn.textContent = t; warn.hidden = !t; };
  box.set = done => {                    // ✓で確定すると、その日だけの表示にする。「変更」でリールに戻す
    if (done && !validIso(box.value)) return box.say("まだ来ていない日です。今日までの日付に合わせてください。");
    box.done = done; box.say(""); reels.hidden = done; box.classList.toggle("done", done); box.removeAttribute("aria-invalid");
    if (done) key.replaceChildren("変更"); else key.replaceChildren(icon("M5 12.5l5 5 9-11"), "決定");
    key.setAttribute("aria-label", done ? "生年月日を変更" : "この生年月日に決定");
    fit(); if (!done) [years, months, days].forEach(c => c.home());
  };
  box.focus = () => key.focus();
  box.start = () => box.set(!!decided);   // 画面に出てから位置を合わせる
  show(); return box;
}
function form(id) {
  const p = id ? S.people.find(x => x.id === id) : null, f = {}, err = el("p", { class: "err", role: "alert" });
  const field = (k, label, attrs) => { f[k] = el("input", { value: p?.[k] || "", autocomplete: "off", ...attrs }); return el("label", { class: "field" }, el("span", { text: label }), f[k]); };
  f.birth = reel(p?.birth || firstBirth(), !!p);
  const save = async e => {
    e.preventDefault();
    const v = normalize(Object.fromEntries(FIELDS.map(k => [k, f[k].value]))), bad = check(v);
    FIELDS.forEach(k => f[k].removeAttribute("aria-invalid"));
    if (bad) { err.textContent = bad[1]; f[bad[0]].setAttribute("aria-invalid", "true"); f[bad[0]].focus(); return; }
    if (!f.birth.done) {                 // 回し忘れ・決め忘れのまま保存しない
      err.textContent = "生年月日を合わせて「決定」を押してください。"; f.birth.setAttribute("aria-invalid", "true"); f.birth.focus(); return;
    }
    if (!await commit(() => { if (p) Object.assign(S.people.find(x => x.id === id), v); else S.people.push({ id: crypto.randomUUID(), ...v }); })) return;
    close(); render(); toast("保存しました");
  };
  const remove = async () => {
    const mine = Object.fromEntries(Object.entries(S.done).filter(([k]) => k.startsWith(id + "_"))), copy = { ...p };
    if (!await commit(() => { S.people = S.people.filter(x => x.id !== id); Object.keys(mine).forEach(k => delete S.done[k]); })) return;
    close(); render(); toast(`${copy.name}さんを削除しました`, async () => { await commit(() => { S.people.push(copy); Object.assign(S.done, mine); }); render(); });
  };
  const title = p ? "名簿を編集" : "名簿に追加";
  const zipField = field("zip", "郵便番号", { inputmode: "numeric", maxlength: 10, placeholder: "7桁を入れると住所が入ります" }), addrField = field("addr", "住所", { maxlength: 120 });
  const nameField = field("name", "氏名（必須）", { maxlength: 40 }), kanaField = field("kana", "フリガナ", { maxlength: 60, placeholder: "氏名を打つと入ります" });
  f.memo = el("textarea", { rows: 4, autocomplete: "off", placeholder: "改行して、いくつでも書けます" }, p?.memo || "");
  const memoField = el("label", { class: "field" }, el("span", { text: "メモ" }), f.memo);
  const grow = () => {                   // 書いた分だけ欄を伸ばす（上限は app.css。超えたら欄の中で動かす）
    const s = f.memo.closest(".sheet"), top = s.scrollTop, in_ = f.memo.scrollTop;
    f.memo.style.height = "auto"; f.memo.style.height = f.memo.scrollHeight + 2 + "px"; s.scrollTop = top; f.memo.scrollTop = in_;
  };
  f.memo.addEventListener("input", grow);
  openFixed(title, el("form", { novalidate: true, onsubmit: save }, el("h2", { text: title }),
    nameField, kanaField, kanaHelper(f.name, f.kana),
    el("div", { class: "field", role: "group", "aria-label": "生年月日（必須）" }, el("span", { text: "生年月日（必須）" }), f.birth),
    field("tel", "電話番号", { type: "tel", maxlength: 20 }), field("mail", "メールアドレス", { type: "email", maxlength: 254, autocapitalize: "none", spellcheck: "false" }),
    zipField, zipHelper(f.zip, f.addr), addrField, memoField, err,
    el("div", { class: "acts" }, btn("キャンセル", close, "sub"), el("button", { class: "btn", text: "保存" })),
    p ? el("div", { class: "acts" }, btn("この人を削除", remove, "del")) : null));
  f.birth.start(); grow();
}

/* ---- 設定 ---- */
function settings() {
  const card = (h, p, ...b) => el("section", { class: "set" }, el("h2", { text: h }), el("p", { text: p }), el("div", { class: "acts" }, ...b));
  return [el("div", { class: "head" }, el("h1", { text: "設定" }), el("span", { class: "ver", text: `バージョン ${APP_VERSION}（${APP_DATE}）` })), ...notices().filter(n => n.classList.contains("warn")),
    card("控え", S.lastBackup ? `最後の控え：${S.lastBackup.replaceAll("-", "/")}。パスワードで暗号化したファイルにします。` : "控えはまだありません。パスワードで暗号化したファイルにします。", btn("控えを作る", backup), btn("控えから戻す", restore, "sub")),
    card("Excelの名簿を取り込む", "Excelで「CSV」の形で保存したファイルを読み込みます。1行目に「氏名」「生年月日」などの見出しが必要です。", btn("CSVを選ぶ", importCsv, "sub")),
    el("p", { class: "foot", text: "名簿は暗号化して、この端末の中だけに保存します。外部へは送りません。" }),
    el("p", { class: "foot", text: "郵便番号の住所は、日本郵便株式会社の郵便番号データ（2026年12月28日更新）をアプリに内蔵したものです。" })];
}
function pick(accept) {
  return new Promise(done => { const i = el("input", { type: "file", accept, hidden: true, onchange: () => { done(i.files[0] || null); i.remove(); }, oncancel: () => { done(null); i.remove(); } }); document.body.append(i); i.click(); });
}

/* ---- CSV（Excelで保存した名簿） ---- */
function parseCsv(text) {
  const rows = []; let r = [], c = "", q = false; const sep = text.split(/\r?\n/, 1)[0].includes("\t") ? "\t" : ",";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"' && c === "") q = true;
    else if (ch === sep) { r.push(c); c = ""; }
    else if (ch === "\n") { r.push(c); rows.push(r); r = []; c = ""; }
    else if (ch !== "\r") c += ch;
  }
  if (c || r.length) { r.push(c); rows.push(r); }
  return rows;
}
const HEADS = { name: ["氏名", "名前", "お名前"], kana: ["フリガナ", "ふりがな", "カナ", "氏名カナ", "氏名フリガナ"], birth: ["生年月日", "誕生日"], tel: ["電話番号", "電話", "携帯", "携帯電話", "携帯番号"], mail: ["メールアドレス", "メール", "email", "e-mail"], zip: ["郵便番号", "郵便", "〒"], addr: ["住所"], memo: ["メモ", "備考"] };
function readCsv(text) {
  const rows = parseCsv(text), head = (rows.shift() || []).map(h => h.normalize("NFKC").replace(/\s/g, "").toLowerCase());
  const at = Object.fromEntries(FIELDS.map(k => [k, head.findIndex(h => HEADS[k].includes(h))]));
  if (at.name < 0 || at.birth < 0) return { error: "1行目に「氏名」と「生年月日」の見出しがありません。" };
  const same = p => p.name.replace(/\s/g, "") + p.birth, seen = new Set(S.people.map(same)), add = [], bad = []; let dup = 0;
  rows.forEach((r, i) => {
    if (r.every(c => !c.trim())) return;
    const raw = Object.fromEntries(FIELDS.map(k => [k, at[k] < 0 ? "" : r[at[k]] || ""]));
    const p = normalize({ ...raw, birth: toIso(raw.birth), zip: raw.zip.trim().replace(/^\d{5,6}$/, z => z.padStart(7, "0")) }), ng = check(p);
    if (ng) bad.push(`${i + 2}行目　${p.name || "氏名なし"}：${ng[0] === "birth" ? `生年月日「${clean(raw.birth, 20)}」を読めません` : ng[1]}`);
    else if (seen.has(same(p))) dup++;
    else { seen.add(same(p)); add.push(p); }
  });
  return { add, dup, bad };
}
async function importCsv() {
  const file = await pick(".csv,.txt,text/csv,text/plain"); if (!file) return;
  if (file.size > 5e6) return toast("ファイルが大きすぎます（5MBまで）");
  const buf = await file.arrayBuffer(); let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { text = new TextDecoder("shift_jis").decode(buf); }
  const r = readCsv(text);
  if (r.error) return open("取り込めません", el("h2", { text: "取り込めません" }), el("p", { class: "body", text: r.error }), el("div", { class: "acts" }, btn("閉じる", close, "sub")));
  const go = async () => {
    if (!await commit(() => r.add.forEach(p => S.people.push({ id: crypto.randomUUID(), ...p })))) return;
    render();
    open("取り込みました", el("h2", { text: `${r.add.length}人を取り込みました` }), el("p", { class: "body", text: "元のCSVファイルは暗号化されていません。iPhone・パソコン・OneDriveなどに残ったCSVは、確認が済んだら削除してください。" }), el("div", { class: "acts" }, btn("閉じる", close)));
  };
  open("取り込みの確認", el("h2", { text: `${r.add.length}人を取り込みます` }),
    r.add.length ? el("p", { class: "body", text: "先頭：" + r.add.slice(0, 3).map(p => `${p.name}（${p.birth.replaceAll("-", "/")}）`).join("、") }) : null,
    r.dup ? el("p", { class: "body", text: `氏名と生年月日が同じ${r.dup}人は、取り込みません。` }) : null,
    r.bad.length ? el("p", { class: "err", text: `読めない行が${r.bad.length}行あり、取り込みません。` }) : null,
    r.bad.length ? el("ul", { class: "bad" }, ...r.bad.slice(0, 50).map(t => el("li", { text: t }))) : null,
    el("div", { class: "acts" }, btn("やめる", close, "sub"), r.add.length ? btn("取り込む", go) : null));
}

/* ---- 控え（AES-GCM で暗号化。鍵はパスワードから PBKDF2 で作る） ---- */
const b64 = u => { let s = ""; u.forEach(c => s += String.fromCharCode(c)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function keyFrom(pass, salt, use) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ROUNDS }, base, { name: "AES-GCM", length: 256 }, false, [use]);
}
async function seal(pass, obj) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFrom(pass, salt, "encrypt"), new TextEncoder().encode(JSON.stringify(obj)));
  return JSON.stringify({ app: "birthday-book", v: 1, salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(data)) });
}
async function unseal(pass, text) {
  const o = JSON.parse(text);
  const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(o.iv) }, await keyFrom(pass, unb64(o.salt), "decrypt"), unb64(o.data));
  return JSON.parse(new TextDecoder().decode(data));
}
const passField = (label, mode) => { const i = el("input", { type: "password", autocomplete: mode }); return [i, el("label", { class: "field" }, el("span", { text: label }), i)]; };
function backup() {
  if (!S.people.length) return toast("名簿がまだありません");
  const [a, fa] = passField(`パスワード（${PASS_MIN}桁以上）`, "new-password"), [b, fb] = passField("パスワードをもう一度", "new-password"), err = el("p", { class: "err", role: "alert" }), ok = el("button", { class: "btn", text: "控えを作る" });
  /* 短いパスワードは、控えのファイルが人に渡ると総当たりで開けられる。使えるが、注意を出す */
  const weak = el("p", { class: "weak", role: "status" });
  a.addEventListener("input", () => { const t = a.value && a.value.length < PASS_SAFE ? `短いと、控えのファイルが人に渡ったときに開けられやすくなります。${PASS_SAFE}文字以上がおすすめです。` : ""; if (weak.textContent !== t) weak.textContent = t; });
  const make = async e => {
    e.preventDefault();
    if (a.value.trim().length < PASS_MIN) { err.textContent = `パスワードは${PASS_MIN}桁以上にしてください。`; a.focus(); return; }
    if (a.value !== b.value) { err.textContent = "2つのパスワードが違います。"; b.focus(); return; }
    ok.disabled = true; ok.textContent = "作成中…";
    try {
      const file = new File([await seal(a.value, { v: 1, people: S.people, done: S.done })], `誕生日名簿の控え_${todayIso().replaceAll("-", "")}.txt`, { type: "text/plain" });
      ready(file, S.people.length);
    } catch { err.textContent = "控えを作れませんでした。"; ok.disabled = false; ok.textContent = "控えを作る"; }
  };
  openFixed("控えを作る", el("form", { novalidate: true, onsubmit: make }, el("h2", { text: "控えを作る" }), el("p", { class: "body", text: "パスワードを忘れると、控えは開けません。忘れない場所に書き留めてください。" }), fa, weak, fb, err, el("div", { class: "acts" }, btn("キャンセル", close, "sub"), ok)));
}
function ready(file, n) {                // iPhoneでは共有画面から「ファイル」に保存する
  const finish = async () => { await commit(() => { S.lastBackup = todayIso(); S.changed = false; }, false); close(); render(); toast("控えを保存しました"); };
  const save = async () => {
    if (navigator.canShare?.({ files: [file] }) && /iPhone|iPad|Android/.test(navigator.userAgent)) {
      try { await navigator.share({ files: [file] }); await finish(); } catch (e) { if (e.name !== "AbortError") toast("保存できませんでした"); }
    } else {
      const url = URL.createObjectURL(file), a = el("a", { href: url, download: file.name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000); finish();
    }
  };
  openFixed("控えができました", el("h2", { text: "控えができました" }), el("p", { class: "body", text: `${n}人分です。続けて、保存先を選んでください。` }), el("div", { class: "acts" }, btn("やめる", close, "sub"), btn("保存先を選ぶ", save)));
}
async function restore() {
  const file = await pick(".txt,.json,text/plain"); if (!file) return;
  if (file.size > 2e8) return toast("控えのファイルではありません");
  const text = await file.text(); let head; try { head = JSON.parse(text); } catch { /* 下で知らせる */ }
  if (head?.app !== "birthday-book") return toast("控えのファイルではありません");
  const [a, fa] = passField("パスワード", "current-password"), err = el("p", { class: "err", role: "alert" }), ok = el("button", { class: "btn", text: "開く" });
  const go = async e => {
    e.preventDefault(); ok.disabled = true; ok.textContent = "確認中…"; err.textContent = "";
    let s = null; try { s = readState(await unseal(a.value, text)); } catch { /* パスワード違い・破損 */ }
    if (!s) { err.textContent = "開けません。パスワードが違うか、ファイルが壊れています。"; ok.disabled = false; ok.textContent = "開く"; a.focus(); return; }
    const put = async () => { const was = broken; broken = false; if (await commit(() => { S = s; S.lastBackup = todayIso(); S.changed = false; }, false)) { close(); render(); toast(`${s.people.length}人の名簿に戻しました`); } else broken = was; };
    openFixed("控えから戻す", el("h2", { text: `控えの${s.people.length}人に置きかえます` }), el("p", { class: "body", text: `今の名簿（${S.people.length}人）と連絡済の記録は消えます。元に戻せません。` }), el("div", { class: "acts" }, btn("やめる", close, "sub"), btn("置きかえる", put)));
  };
  openFixed("控えから戻す", el("form", { novalidate: true, onsubmit: go }, el("h2", { text: "控えから戻す" }), fa, el("p", { class: "foot", text: "以前の版で決めた合言葉も、そのまま使えます。" }), err, el("div", { class: "acts" }, btn("キャンセル", close, "sub"), ok)));
}

/* ---- 画面の土台 ---- */
function render() {
  const main = $("main"), same = main.dataset.tab === tab, top = main.scrollTop;
  main.replaceChildren(...({ home, birth: birthdays, book, set: settings })[tab]());
  main.dataset.tab = tab; main.scrollTop = same ? top : 0;
  document.querySelectorAll("nav button").forEach(b => b.dataset.tab === tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  const n = inMonth(Y, M).filter(p => !S.done[`${p.id}_${Y}`]).length;
  $("badge").textContent = n; $("badge").hidden = !n; $("badge").setAttribute("aria-label", `未連絡${n}人`);
}
function toast(text, undo) {
  clearTimeout(timer);
  const t = el("div", { class: "toast" }, el("span", { text }));
  if (undo) t.append(el("button", { type: "button", text: "元に戻す", onclick: () => { $("msg").replaceChildren(); undo(); } }));
  $("msg").replaceChildren(t); timer = setTimeout(() => $("msg").replaceChildren(), 5000);
}
function sheet(label, tapClose, kids) {
  if (!$("over").firstChild) back = document.activeElement;
  const s = el("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-label": label, tabindex: "-1" }, ...kids);
  $("over").replaceChildren(el("div", { class: "shade", onclick: () => { if (tapClose) close(); } }), s);
  $("main").inert = $("nav").inert = true; $("msg").replaceChildren(); s.focus({ preventScroll: true });
}
const open = (label, ...kids) => sheet(label, true, kids);        // 外側を押すと閉じる
const openFixed = (label, ...kids) => sheet(label, false, kids);  // 入力中は外側を押しても閉じない
function close() { $("over").replaceChildren(); $("main").inert = $("nav").inert = false; if (back?.isConnected) back.focus({ preventScroll: true }); }

$("nav").addEventListener("click", e => { const b = e.target.closest("button"); if (b) { if (b.dataset.tab === "birth") view = { y: Y, m: M }; tab = b.dataset.tab; render(); } });
document.addEventListener("keydown", e => { if (e.key === "Escape" && $("over").firstChild) close(); });
document.addEventListener("visibilitychange", () => {
  $("cover").hidden = !document.hidden;   // アプリの切り替え画面に名簿を写さない
  if (document.hidden) return;
  const old = todayIso(); setToday();
  if (old !== todayIso() && !$("over").firstChild) { view = { y: Y, m: M }; render(); }
});
if (channel) channel.onmessage = () => { queue = queue.then(load).then(() => { if (!$("over").firstChild) render(); }); };
load().then(render);
navigator.storage?.persist?.().catch(() => {});
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
