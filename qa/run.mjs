// 防災の判断の検査。問題の作り方（19種類×2000問を、ゲームとは別に書いた決まりで解き直す・答えは1つ）・今日の5問と上級の組み方（3年分）・
// 出典・通しで遊ぶ・まちがい・ヒント・続きから・上級・練習・とことん（まちがえても続く・1回の中で同じ問題なし）・防災ノート・実績・カレンダー・あとから・
// 文字の大きさ・スマホ幅・PWA・引き継ぎコード・見やすさを確かめる。
// 使い方: node qa/run.mjs   失敗があれば終了コード 1。結果は qa-report/report.md。
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { checkTransfer } from "./transfer-check.mjs";
import { checkSwStall } from "./sw-check.mjs";
import { checkDepth } from "./depth-check.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail).slice(0, 400) });
const firstClose = async (q) => { if (await q.locator("#howto[open]").count()) await q.click("#howto-ok"); if (await q.evaluate(() => !!(window.Core && Core.coach && Core.coach.active()))) { await q.evaluate(() => { Core.coach.leave(); scrollTo(0, 0); }); await q.waitForTimeout(100); } }; // はじめての練習の吹き出しをやめてホームへ（sync-template の migrateFirstQa が足した）
const G = createRequire(import.meta.url)(path.join(root, "gen.js"));

// ---- 1. 問題の作り方（ブラウザを使わない）----
// 答えを、ゲームとは別に書いた決まりで出し直す。決まりは公的資料のとおり（README の出典）
const LVACT = (n) => G.ACT[n];
const levelIn = (t) => +((t.match(/レベル(\d)/) || [])[1] || 0);
const KIKILV = { 黄: 2, 赤: 3, 紫: 4, 黒: 5 };
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
function expect(P) {
  const m = P.map;
  switch (P.kind) {
    case "level": return LVACT(levelIn(P.scene));
    case "kikikuru": return `警戒レベル${KIKILV[P.scene.match(/「(.)（/)[1]]}に当たる`;
    case "level_mix": return LVACT(Math.max(levelIn(P.info[0]), KIKILV[P.info[1].match(/「(.)（/)[1]]));
    case "depth": return G.BAND[m.g[m.home[1]][m.home[0]]];
    case "stock": { const n = +P.scene.match(/(\d+)人/)[1]; return `${n * 3 * 3}リットル`; }
    case "stock_days": { const n = +P.scene.match(/(\d+)人/)[1], have = +P.scene.match(/が(\d+)リットル/)[1]; return `あと${7 - have / (n * 3)}日分`; }
    case "level_name": { const nm = P.scene.match(/「([^」]+)」/)[1]; return LVACT({ 高齢者等避難: 3, 避難指示: 4, 緊急安全確保: 5 }[nm]); }
    case "stock7": { const n = +P.scene.match(/(\d+)人/)[1], have = +P.scene.match(/いま(\d+)リットル/)[1]; return `${n * 7 * 3 - have}リットル`; }
    case "tsunami_alert": { const h = P.scene.match(/「([^」]+)」/)[1]; return h === "1m" ? "津波注意報" : h === "3m" ? "津波警報" : "大津波警報"; }
    case "stay": case "stay2": {
      // 家にとどまれる3つの条件（首相官邸「避難の考え方」）：家屋倒壊等氾濫想定区域の外・浸水より高い部屋（国交省：0.5m で1階床上・3m で2階床・5m で3階床のおそれ）・水が引くまでの備え
      const b = m.g[m.home[1]][m.home[0]], house = P.info[0], fl = /平屋/.test(house) ? 1 : /2階建て/.test(house) ? 2 : /3階/.test(house) ? 3 : 5;
      const limit = { 1: 1, 2: 2, 3: 3, 5: 4 }[fl], zone = (m.zone || []).some((z) => same(z, m.home));
      const longFail = P.info.some((x) => x.includes("3日ほど")) && P.info.some((x) => x.includes("1日分だけ"));
      return b <= limit && !zone && !longFail ? "STAY" : "GO";
    }
    case "shelter": case "sand": case "tsunami_map": {
      const hz = P.kind === "shelter" ? "洪水" : P.kind === "sand" ? "土砂災害" : "津波";
      const okp = m.places.filter((p) => p.marks.includes(hz) && (P.kind !== "shelter" || m.g[p.c[1]][p.c[0]] === 0) && !(m.slope || []).some((z) => same(z, p.c)));
      return okp.length === 1 ? `${okp[0].k} ${okp[0].name}` : "答えが1つでない:" + okp.length;
    }
    default: return null; // 場面の問題は、選び肢と出典の形だけを見る
  }
}
{
  const N = 2000, bad = {}, seen = {};
  for (const k of G.KINDS) {
    seen[k.id] = new Set();
    for (let s = 0; s < N; s++) {
      const P = G.make(`${k.id}|qa${s}`), why = [];
      if (P.opts.length !== 4 || new Set(P.opts).size !== 4 || !P.opts.includes(P.ans)) why.push("選び肢が4つでない・答えが入っていない");
      if (!G.SRC[P.src]) why.push("出典が無い");
      if ([...P.scene].length > 45) why.push("場面が45字より長い");
      let e = expect(P);
      if (e === "STAY") e = P.opts.find((o) => o.includes("浸水しない部屋にとどまる")); else if (e === "GO") e = P.opts.find((o) => o.includes("立ち退き避難"));
      if (e !== null && e !== P.ans) why.push(`別の決まりで解き直すと「${e}」`);
      if (P.map) for (const p of [P.map.home, ...(P.map.places || []).map((x) => x.c)]) if (!p || p[0] < 0 || p[0] >= G.W || p[1] < 0 || p[1] >= G.H) why.push("地図の外");
      if (P.map && P.map.places) { const cs = [P.map.home, ...P.map.places.map((x) => x.c)].map((c) => c.join()); if (new Set(cs).size !== cs.length) why.push("家と場所が同じますに重なる"); }
      if (P.map && P.map.type === "flood") for (let y = 1; y < G.H; y++) for (let x = 0; x < G.W; x++) if (P.map.g[y - 1][x] > P.map.g[y][x]) why.push("川から遠い所の方が深い");
      if (JSON.stringify(G.make(`${k.id}|qa${s}`)) !== JSON.stringify(P)) why.push("同じ種で同じ問題にならない");
      seen[k.id].add(G.keyOf(P));
      if (why.length && !bad[k.id]) bad[k.id] = [why.join("・") + "：" + P.scene + " → " + P.ans];
    }
  }
  check(`問題：${G.KINDS.length}種類×${N}問で、選び肢4つ・出典つき・答えは別の決まりで解き直しても同じ（地図の避難先は答えが1つ）`, Object.keys(bad).length === 0, JSON.stringify(bad));
  { // 2026-11-07 CodeRabbit：地震で扉を開けるのは身を守ったあと・浸水の期間は備え（1週間分）で足りる長さ・知らない種類は null
    const door = []; for (let i = 0; i < 400; i++) { const P = G.make(`quake_home|door${i}`); if (P.ans.includes("扉を開け") && !/身を守れた|ゆれがおさまった/.test(P.scene)) door.push(P.scene); }
    const longs = []; for (let i = 0; i < 400; i++) { const P = G.make(`stay2|len${i}`); for (const x of P.info || []) if (/以上/.test(x)) longs.push(x); }
    check("問題：扉を開ける答えは身を守ったあとの場面だけ・水が引くまでの期間に「以上」（上限なし）を使わない・知らない種類（constructor など）は null", door.length === 0 && longs.length === 0 && G.make("constructor|x") === null && G.make("toString|x") === null, JSON.stringify([door[0], longs[0]]));
  }
  const few = G.KINDS.filter((k) => seen[k.id].size < 4).map((k) => `${k.id}:${seen[k.id].size}`);
  check("問題：どの種類も4通り以上出る", few.length === 0, few.join(","));
  const total = G.KINDS.reduce((a, k) => a + seen[k.id].size, 0);
  check("問題：ちがう問題が300種類以上（好きなだけ遊べるように。shared-workflows game-dev.md F6）", total >= 300, total);
  { // 2026-12-14 おもしろさの見直し：「どうする？」系は正解だけが最長（家でゆれたら・海の近く 100%）だと、読まずに長い選び肢で当たる
    const K = ["quake_home", "tsunami_beach", "quake_out"], st = Object.fromEntries(K.map((k) => [k, [0, 0]]));
    for (const k of K) for (let i = 0; i < 600; i++) { const P = G.make(`${k}|len${i}`), L = P.opts.map((o) => o.length), a = L[P.opts.indexOf(P.ans)]; st[k][0]++; if (a === Math.max(...L) && L.filter((x) => x === a).length === 1) st[k][1]++; }
    const over = K.filter((k) => st[k][1] / st[k][0] > 0.4);
    check("問題：家でゆれたら・海の近く・外や乗り物の「正解だけがいちばん長い」が4割以下（前は100%）", over.length === 0, JSON.stringify(st));
  }
  check("問題：種類は19（やさしい6・ふつう6・むずかしい7）", G.KINDS.length === 19 && [0, 1, 2].map((l) => G.kindsOf(l).length).join() === "6,6,7");
  const longWhy = [], longLook = [];
  for (const k of G.KINDS) for (let s = 0; s < 200; s++) { const P = G.make(`${k.id}|len${s}`); if ([...P.why].length > 160) longWhy.push(k.id); if ([...k.look].length > 45) longLook.push(k.id); }
  check("「なぜ」は160字以内・ヒントは45字以内（やさしい日本語。一文を短く）", !longWhy.length && !longLook.length, [...new Set(longWhy.concat(longLook))].join(","));
  // 警戒レベルの情報の名前（内閣府ガイドライン 令和8年3月 20頁）と、キキクルの色
  check("警戒レベルの情報の名前は、どれも頭に「レベル数字」", Object.values(G.INFO).every((o) => Object.entries(o).every(([l, n]) => n.startsWith(`レベル${l} `))));
  check("キキクルの色は黄2・赤3・紫4・黒5", JSON.stringify(Object.fromEntries(Object.entries(G.KIKI).map(([l, v]) => [v[0], +l]))) === JSON.stringify(KIKILV));
  check("出典はどれも公的機関のページ（内閣府・首相官邸・気象庁・国土交通省）", Object.values(G.SRC).every(([, u]) => /^https:\/\/(www\.bousai\.go\.jp|www\.kantei\.go\.jp|www\.jma\.go\.jp|www\.mlit\.go\.jp|www\.ktr\.mlit\.go\.jp)\//.test(u)));
}
{
  // 今日の5問は前の7日と同じ問題にならない（2026-12-25 から。前は23%）。それより前の日は変えない
  const day = (i) => new Date(Date.parse("2026-12-25") + i * 864e5).toISOString().slice(0, 10), seen = [];
  let tot = 0, rep = 0;
  for (let i = 0; i < 365 * 3; i++) { const ks = G.dailyTags(day(i)).map((t) => G.keyOf(G.make(t))); for (const k of ks) { tot++; if (seen.slice(-7).some((z) => z.includes(k))) rep++; } seen.push(ks); }
  check("今日の5問のうち、前の7日と同じ問題が5%以下（2026-12-25 から3年分。前は23%。種類によっては4通りしか無いので0にはならない）", rep / tot <= 0.05, `${rep}/${tot}`);
  check("2026-12-25 より前の日の今日の5問は作ったときのまま・同じ日はいつも同じ", G.dailyTags("2026-12-24").join() === "kikikuru|2026-12-24:d0,tsunami_beach|2026-12-24:d1,kitaku|2026-12-24:d2,rain|2026-12-24:d3,tsunami_map|2026-12-24:d4" && G.dailyTags("2027-03-01").join() === G.dailyTags("2027-03-01").join());
}
{
  // 今日の5問・上級の組み方（3年分）
  const bad = [], cover = new Set(); let sameAsPrev = 0, prev = "", prevH = [];
  const d0 = Date.parse("2026-11-07");
  for (let i = 0; i < 365 * 3; i++) {
    const d = new Date(d0 + i * 864e5).toISOString().slice(0, 10), dl = G.dailyTags(d), hl = G.hardTags(d);
    const dk = dl.map((t) => t.split("|")[0]), hk = hl.map((t) => t.split("|")[0]);
    if (dl.length !== 5 || new Set(dk).size !== 5 || dk.map((k) => G.BY[k].lv).join() !== "0,0,1,1,2") bad.push(d + " 今日");
    if (hl.length !== 3 || new Set(hk).size !== 3 || hk.some((k) => G.BY[k].lv !== 2) || hk.includes(dk[4]) || (d >= "2026-12-26" && prevH.some((k) => hk.includes(k)))) bad.push(d + " 上級（2026-12-26 から前の日と種類が重ならない）");
    prevH = hk;
    if (JSON.stringify(dl) !== JSON.stringify(G.dailyTags(d))) bad.push(d + " 同じにならない");
    if (dk.join() === prev) sameAsPrev++; prev = dk.join();
    if (i < 60) [...dk, ...hk].forEach((k) => cover.add(k));
  }
  check("今日の5問（やさしい2・ふつう2・むずかしい1、種類は重ねない）と上級（むずかしい3・今日のむずかしいと別）を3年分作れる", bad.length === 0, bad.slice(0, 5).join(","));
  check("2か月のうちに19種類が全部出る・前の日と同じ組の日が少ない", cover.size === 19 && sameAsPrev < 20, `${cover.size}種類・前の日と同じ ${sameAsPrev}日`);
}

// ---- 2. ファイルの中身 ----
const html = readFileSync(path.join(root, "index.html"), "utf8"), gen = readFileSync(path.join(root, "gen.js"), "utf8");
const ext = [...html.matchAll(/(?:src|href)="(https?:[^"]+)"/g)].map((m) => m[1]).filter((u) => !/^https:\/\/fonts\.googleapis\.com(\/|$)|^https:\/\/ko-fi\.com\/satouaaaaa$|^https:\/\/disaportal\.gsi\.go\.jp\/$/.test(u));
check("外から読むのは文字（Google Fonts）だけ。スクリプト・広告・解析を入れない（出典のリンクは押したときに開くだけ）", ext.length === 0 && ![...html.matchAll(/<script[^>]+src="([^"]+)"/g)].some((m) => /^https?:/.test(m[1])), ext.join(","));
check("CSP で通信先を自分だけにしている", /connect-src 'self'/.test(html) && !/connect-src[^;"]*https/.test(html));
check("Math.random は練習・とことんの種だけ（今日の5問・上級は日付の乱数。gen.js には無い）", (html.match(/Math\.random/g) || []).length === 2 && !/Math\.random/.test(gen));
check("乱数は sort の比較の中で引かない（ブラウザで引く回数が変わる）", !/\.sort\(\s*\([^)]*\)\s*=>[^\n;]*\b(R|rng|rand|Math\.random)\s*\(/.test(html + gen));
check("一行の式の途中にコメント // を足さない（行の残りが消える。rosen-hitofude 2026-11-04）", !/;\s*\/\/[^\n]*;\s*\w/.test(gen.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n")));
check("本当の災害では、市町村の情報とその地域のハザードマップに従うことを、遊び方と「このゲームについて」に書く", (html.match(/市町村/g) || []).length >= 2 && /架空/.test(html));
{ const hk = JSON.parse(readFileSync(path.join(root, ".claude/settings.json"), "utf8")).hooks.SessionStart || []; check("クラウドの会話を始めたときも再開したときも準備を回す（SessionStart の matcher に startup と resume）", hk.some((h) => /(^|\|)startup(\||$)/.test(h.matcher) && /(^|\|)resume(\||$)/.test(h.matcher) && JSON.stringify(h.hooks).includes("scripts/setup.sh"))); }
check("README に出典（公的機関）を並べる", Object.values(G.SRC).every(([, u]) => readFileSync(path.join(root, "README.md"), "utf8").includes(u)));
check("画面にお笑いの言葉を入れない（本物っぽく）", !/お笑い|ギャグ|ツッコミ|なんでやねん|（うそ）/.test(html));
check("引き継ぎ：transfer.js をゲームの script より前に、このゲームの記録のキー（記録・文字・復習）だけで読む・depth.js も前に読む", /<script src="transfer\.js" data-game="bousai-handan" data-keys="bousai-v1,bousai-fs,bousai-depth"><\/script>\s*<script src="depth\.js" data-game="bousai-handan" data-key="bousai-depth"><\/script>\s*<\/head>/.test(html) && html.indexOf('src="transfer.js"') < html.indexOf('src="gen.js"') && /data-hk/.test(html) && existsSync(path.join(root, "transfer.js")));
{ const og = (k) => (html.match(new RegExp(`<meta (?:property|name)="${k}" content="([^"]+)"`)) || [])[1] || "";
  const png = readFileSync(path.join(root, "og.png"));
  check("SNS で貼ると絵と題が出る（OGP・1200×630・絶対URL）", og("og:title") && og("og:description") && og("og:image") === "https://satou-aaaaa.github.io/bousai-handan/og.png" && og("twitter:card") === "summary_large_image" && png.readUInt32BE(16) === 1200 && png.readUInt32BE(20) === 630); }
{ const fy = readFileSync(path.join(root, ".github/ISSUE_TEMPLATE/feedback.yml"), "utf8");
  check("感想フォームの name が3字以上（2字だとフォームが出ない。shared-workflows incidents/2026-11-05-feedback-form-not-shown.md）", [...((fy.match(/^name:\s*(.+)$/m) || [])[1] || "").trim()].length >= 3);
  check("感想フォームは名前・メールを聞かない", /id: fun/.test(fy) && !/id: (name|email|mail)/.test(fy) && /labels: \["感想"\]/.test(fy)); }
check("README の URL のすぐ後ろに全角の字を続けない（Link check が URL の一部と読む）", !/https?:\/\/[\x21-\x7e]*[^\x00-\x7f]/.test(readFileSync(path.join(root, "README.md"), "utf8").replace(/\]\(https?:\/\/[^)\s]+\)/g, "").replace(/<https?:\/\/[^>\s]+>/g, "")));
{ const sw = readFileSync(path.join(root, "sw.js"), "utf8"), mf = JSON.parse(readFileSync(path.join(root, "manifest.webmanifest"), "utf8"));
  { const st = await checkSwStall(sw); check("PWA：通信が止まっても4秒ほどで保存した画面に切り替わり、少しずつ届く受信は待ち、何も無ければ60秒で返す（shared-workflows template/qa/sw-check.mjs）", st.ok, JSON.stringify(st)); }
  const shell = JSON.parse(sw.match(/SHELL = (\[[^\]]+\])/)[1]);
  check("PWA：sw.js は画面のファイルを全部保存し（引き継ぎの transfer.js・深さの depth.js も）、外へ何も送らない", ["./index.html", "./gen.js", "./transfer.js", "./depth.js", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"].every((f) => shell.includes(f)) && !/https?:\/\//.test(sw.replace(/^\/\/.*$/gm, "")));
  check("PWA：manifest にアイコン2つと名前がある", mf.name === "防災の判断" && mf.icons.length >= 2 && mf.start_url === "./"); }

// ---- 3. ブラウザで遊ぶ ----
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const server = createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname), f = path.join(root, p === "/" ? "index.html" : p);
  if (path.relative(root, f).startsWith("..") || path.isAbsolute(path.relative(root, f)) || !existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); res.end(readFileSync(f));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const errors = [];
const TODAY = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
// 0時をまたぐ実行でも、検査の「今日」とページの「今日」がずれないよう、どの context も始めに決めた今日の昼で時計を止める（shared-workflows incidents/2026-12-01-qa-midnight-crossing.md）
const unpinnedBrowser = Object.create(browser);
{ const nc = browser.newContext.bind(browser); unpinnedBrowser.newContext = nc; browser.newContext = async (o) => { const c = await nc(o); await c.clock.setFixedTime(new Date(TODAY + "T03:00:00Z")); return c; }; }
const dayBefore = (n) => new Date(Date.parse(TODAY) - n * 864e5).toISOString().slice(0, 10);
async function newPage(w = 390, ctx) {
  const c = ctx || await browser.newContext({ viewport: { width: w, height: 800 } });
  await c.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  const p = await c.newPage();
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => { if (m.type() === "error" && !/ERR_FAILED|net::/.test(m.text())) errors.push(m.text()); });
  await p.goto(url); await p.waitForTimeout(200);
  return p;
}
const closeHow = async (p) => { await firstClose(p); };
const ansIdx = (p) => p.evaluate(() => { const c = __bs.cur(); return c.P.opts.indexOf(c.P.ans); });
const wrongIdx = (p) => p.evaluate(() => { const c = __bs.cur(); return c.P.opts.findIndex((o) => o !== c.P.ans && !c.wrong.includes(o)); });
const mem = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("bousai-v1") || "{}"));
async function solve(p, { wrong = 0 } = {}) {
  for (let i = 0; i < wrong; i++) await p.click(`.ch[data-j="${await wrongIdx(p)}"]`);
  await p.click(`.ch[data-j="${await ansIdx(p)}"]`);
  await p.waitForSelector(".verdict");
}

try {
  // はじめて：遊び方が出る・文字の大きさ
  const p = await newPage();
  check("はじめて開くと遊び方が出る", await p.locator("#core-coach").waitFor({ timeout: 3000 }).then(() => true, () => false));
  await firstClose(p);
  check("文字の大きさ：はじめは「大きい」（18px）", await p.evaluate(() => getComputedStyle(document.documentElement).fontSize) === "18px");
  await p.evaluate(() => fsSet(3));
  await p.reload(); await p.waitForTimeout(150);
  check("文字の大きさ：「とても大きい」にすると開き直しても残る", await p.evaluate(() => getComputedStyle(document.documentElement).fontSize) === "22px");
  await p.evaluate(() => fsSet(2));
  check("ホームに今日のひとこと（防災ノートの覚えること）が出る", (await p.textContent("#tip")).includes("今日のひとこと"));
  await firstClose(p);
  check("上級・とことん・練習は、はじめての日から押せる（鍵なし）", await p.locator("#go-h:not([disabled])").count() === 1 && await p.locator("#go-e:not([disabled])").count() === 1 && await p.locator("#go-p").count() === 1 && !/🔒|すると開く|🎫/.test(await p.textContent("#app")));

  {
    const q = await newPage();
    check("遊び方：Esc で閉じても出る", await q.locator("#core-coach").waitFor({ timeout: 3000 }).then(() => true, () => false));
    await q.keyboard.press("Escape"); await q.waitForTimeout(100);
    const shut = await q.locator("#howto[open]").count() === 0;
    await q.evaluate(() => __bs.home()); await q.waitForTimeout(100);
    const home = await q.locator("#howto[open]").count() === 0;
    await q.reload(); await q.waitForTimeout(150);
    check("遊び方：Esc で閉じたあと、ホームに戻っても開き直しても出ない（2026-11-07 shared-workflows #186）", shut && home && await q.locator("#howto[open]").count() === 0);
    await q.close();
  }

  {
    // 引き継ぎなどで入った、答えの数が足りない日の記録は捨てる（2026-11-07 CodeRabbit：{m:[]} で「全部まちがいなし」になった）
    const q = await newPage();
    await q.evaluate((d) => { localStorage.setItem("bousai-v1", JSON.stringify({ v: 1, tut: true, days: { [d]: { m: [] } }, hdays: { [d]: { m: [0, 0, 0, 0, 0] } }, adays: {}, dex: {}, runs: {}, kofi: {}, ach: {}, ebest: 0 })); }, await q.evaluate(() => __bs.todayKey()));
    await q.reload(); await q.waitForTimeout(150);
    const s = await q.evaluate(() => __bs.load());
    check("記録の読み込み：今日の5問は5つ・上級は3つの答えがある日だけ残す", !Object.keys(s.days).length && !Object.keys(s.hdays).length);
    await q.close();
  }
  check("「動きを減らす」のときは、次へのボタンへすべらずに移る", /scrollIntoView\(\{ behavior: window\.A11y && A11y\.on\("calm"\) \? "instant"/.test(html));

  // 今日の5問：1問目はまちがえる、2問目はヒント2回、ほかはそのまま
  await p.click("#go-d");
  const tags = await p.evaluate(() => __bs.load().runs.d.list);
  check("今日の5問は日付から決まる（gen.js の dailyTags と同じ）", JSON.stringify(tags) === JSON.stringify(G.dailyTags(TODAY)));
  check("問題の画面：分野の印・場面・問い・大きな選び肢4つ（高さ72px以上）", await p.locator("#qpad .cat").count() === 1 && (await p.textContent("#qpad .scene")).length > 5 && await p.locator("#qpad .q2").count() === 1 && (await p.$$eval(".ch", (b) => b.map((x) => x.getBoundingClientRect().height))).every((h) => h >= 72) && await p.locator(".ch").count() === 4);
  {
    // 地図の問題：読み上げ用の説明・凡例（色に数字も）・場所の印の文字
    await p.evaluate(() => { __bs.save((s) => { s.runs.p = { mode: "p", date: __bs.todayKey(), list: ["shelter|qa-map"], res: [], cur: null, id: "qamap", a0: [] }; }); __bs.play("p"); });
    await p.waitForTimeout(100);
    const lab = await p.getAttribute(".map", "aria-label");
    check("地図には読み上げ用の説明（家と各場所の位置・深さ）がある", /家は/.test(lab) && /Aは/.test(lab) && /Cは/.test(lab) && await p.getAttribute(".map", "role") === "img");
    check("地図の深さは色に加えて数字でも分かる（凡例と同じ番号）・避難場所の災害の種類は文字の印", await p.locator(".mleg em").count() >= 5 && (await p.$$eval(".map svg text", (t) => t.filter((x) => /^[0-4]$/.test(x.textContent)).length)) === G.W * G.H && await p.locator(".plist .mk2").count() >= 3);
    const said = await p.evaluate(() => [...document.querySelectorAll("[data-a11y-say]")].map((el) => el.getAttribute("aria-label") || el.innerText).join("。"));
    const opt0 = await p.textContent(".ch");
    check("「🔊 読む」の対象に、場面・地図の説明・場所の印・問い・選び肢が入る（2026-11-07 CodeRabbit）", said.includes(lab) && /Aは/.test(said) && said.includes(opt0.trim()) && await p.locator(".plist[data-a11y-say]").count() === 1);
    await p.evaluate(() => { __bs.save((s) => { s.runs.p = null; }); __bs.home(); });
    check("ホーム（遊ぶ前）には Ko-fi のリンクを出さない", await p.locator('a[href*="ko-fi.com"]').count() === 0);
    await p.click("#go-d");
  }
  await p.click(`.ch[data-j="${await wrongIdx(p)}"]`);
  check("まちがえると ✕ の印と「ちがう」の文字（色だけで分けない）・知らせは role=status", await p.locator(".ch.ng").count() === 1 && (await p.evaluate(() => getComputedStyle(document.querySelector(".ch.ng"), "::after").content)).includes("ちがう") && (await p.textContent("#msg")).includes("ちがいます") && await p.getAttribute("#msg", "role") === "status");
  // 開き直しても、まちがえた選び肢は残る
  await p.reload(); await p.waitForTimeout(150); await p.click("#go-d");
  check("途中で閉じても続きから（同じ問題・まちがえた印のまま）", await p.locator(".ch.ng").count() === 1 && await p.evaluate(() => __bs.cur().i) === 0);
  await solve(p);
  check("正解すると ✓ の印・「なぜ」・出典のリンク・★2（まちがい1回）", await p.locator(".ch.ok").count() === 1 && (await p.textContent(".verdict .why")).includes("なぜ") && /^https:\/\/www\.(bousai|kantei|jma|mlit|ktr\.mlit)/.test(await p.getAttribute(".verdict .src a", "href")) && (await p.getAttribute(".verdict .stars", "aria-label")) === "星2つ");
  await p.click("#next");
  await p.click("#hint");
  check("ヒント1は見るところを言う（答えは言わない）", (await p.textContent("#hintbox")).includes("💡") && await p.locator(".ch.ng").count() === 0);
  await p.click("#hint");
  check("ヒント2はまちがいの選び肢を消し、2つにしぼる・ヒントは2回まで", await p.locator(".ch.ng").count() === 2 && await p.locator("#hint:disabled").count() === 1);
  await p.evaluate(() => { const c = __bs.cur(); [...document.querySelectorAll(".ch:not(.ng)")].find((b) => c.P.opts[+b.dataset.j] !== c.P.ans).click(); });
  await p.waitForTimeout(50);
  check("ヒント2のあとに残ったまちがいを選ぶと、正解だけが残る（消した選び肢が戻らない。shared-workflows incidents/2026-11-07-hint-cut-comes-back.md）", await p.locator(".ch.ng").count() === 3 && await p.locator(".ch:not(.ng)").count() === 1);
  await solve(p);
  check("ヒント2回は★1", (await p.getAttribute(".verdict .stars", "aria-label")) === "星1つ");
  await p.click("#next");
  check("次の問題へ進むと、フォーカスが問題（#qpad）に移る", await p.evaluate(() => document.activeElement && document.activeElement.id) === "qpad");
  for (let i = 2; i < 5; i++) { await solve(p); await p.click("#next"); }
  await p.waitForTimeout(150);
  const s1 = await mem(p);
  check("5問で結果：今日の記録に1問ごとのまちがい（1・3・0・0・0）", JSON.stringify(s1.days[TODAY]?.m) === "[1,3,0,0,0]");
  const share = await p.textContent(".share");
  check("シェアの文に答え・問題を出さない（印だけ）", /第\d+回/.test(share) && /🟢/.test(share) && !/避難|レベル|リットル|津波|地震|家/.test(share.replace(/防災の判断/g, "")), share);
  check("まちがいのある日は Ko-fi の一言を出さない", await p.locator(".kofi").count() === 0);
  check("結果に「あと少しの実績」と、続けて遊ぶ・上級のボタン", await p.locator("#achnext").count() === 1 && await p.locator("#go-e").count() === 1 && await p.locator("#go-h").count() === 1);
  check("防災ノートに解いた種類が載る", Object.keys(s1.dex).length === 5);
  await p.click("#back");
  check("今日を終えたら、ホームは「今日の結果を見る」と上級", (await p.textContent("#go-d")).includes("結果") && await p.locator("#go-h").count() === 1);
  // 上級：ヒントなし・3問
  await p.click("#go-h");
  check("上級はヒントのボタンが無い・3問", await p.locator("#hint").count() === 0 && (await p.evaluate(() => __bs.load().runs.h.list.length)) === 3);
  for (let i = 0; i < 3; i++) { await solve(p); await p.click("#next"); }
  await p.waitForTimeout(150);
  check("上級の記録は hdays に入る", (await mem(p)).hdays[TODAY]?.m.length === 3);
  // 練習：記録を増やさない
  await p.click("#back"); await p.click("#go-p"); await p.click('.lv button[data-t="2"]');
  const before = await mem(p);
  for (let i = 0; i < 5; i++) { await solve(p); await p.click("#next"); }
  await p.waitForTimeout(150);
  const after = await mem(p);
  check("練習は今日の記録を増やさない（防災ノートの数はふえる）", JSON.stringify(after.days) === JSON.stringify(before.days) && Object.values(after.dex).reduce((a, b) => a + b) === Object.values(before.dex).reduce((a, b) => a + b) + 5);
  // 防災ノートからその種類だけで練習
  await p.click("#back"); await p.click("#go-dex");
  const firstKind = await p.getAttribute(".book button", "data-k"), nts = await p.locator(".book .nt").count();
  await p.click(".book button");
  check("防災ノートに覚えることが出て、種類を押すとその種類だけで練習", nts >= 1 && (await p.evaluate(() => __bs.load().runs.p.list)).every((t) => t.startsWith(firstKind + "|")));
  // とことん：まちがえても終わらない・「ここで降りる」で終わる・自己ベストは一度で正解した数
  await p.click("#back"); await p.click("#go-e");
  const el = await p.evaluate(() => __bs.load().runs.e.list);
  check("とことんは100問から始まり、1回の中で同じ問題（場面・地図・答え）を出さない", el.length === 100 && await p.evaluate((l) => __bs.keysOf(l).size, el) === 100, el.length);
  await solve(p); await p.click("#next"); await solve(p); await p.click("#next");
  await solve(p, { wrong: 3 }); await p.click("#next");
  await p.click("#hint"); await p.click("#hint"); await solve(p); await p.click("#next");
  check("とことんは、まちがえてもヒントを使っても続く（🌸・チケットなし）", await p.locator(".ch").count() === 4 && await p.evaluate(() => __bs.cur().i) === 4 && !/🌸|🎫/.test(await p.textContent("#app")));
  await p.click("#quit"); await p.waitForTimeout(150);
  check("「ここで降りる」で結果：解いた数と、一度で正解した数", (await p.textContent("#eres")).includes("4問") && (await p.textContent("#eclean")).includes("一度で正解 2問"));
  {
    // 正解した直後に「ここで降りる」を押しても降りられ、いま解いた問題も数える（shared-workflows incidents/2026-11-17-known-game-bugs-spread.md）
    const q0 = await newPage(); await closeHow(q0);
    await q0.click("#go-e"); await solve(q0);
    const qt = await q0.textContent("#quit");
    await q0.click("#quit"); await q0.waitForTimeout(150);
    check("とことん：正解した直後に降りると、ボタンは「1問で終える」で、結果に1問が入る", qt.includes("1問で終える") && (await q0.locator("#eres").count()) === 1 && (await q0.textContent("#eres")).includes("1問"), qt);
    await q0.context().close();
  }
  await p.reload(); await p.waitForTimeout(250);
  check("降りたあとに開き直しても、続きからにならない", await p.locator(".ch").count() === 0);
  check("とことんの自己ベスト（一度で正解の数）が残る", (await mem(p)).ebest === 2);
  {
    // 残りが少なくなったら足して続ける（終わらない）
    const q = await newPage(); await closeHow(q);
    await q.evaluate(() => { __bs.save((s) => { const l = __bs.endlessList("qa"); s.runs.e = { mode: "e", date: __bs.todayKey(), list: l, res: l.slice(0, 95).map(() => ({ m: 0 })), cur: null, id: "qaend", a0: [] }; }); __bs.play("e"); });
    await q.waitForTimeout(200);
    const r = await q.evaluate(() => { const r = __bs.load().runs.e; return [r.list.length, __bs.keysOf(r.list).size]; });
    check("とことんは残りが少なくなると問題を足して続く（足した分も重ならない）", r[0] === 140 && r[1] === 140, r.join(","));
    let dup = 0;
    for (let i = 0; i < 300; i++) { const n = await q.evaluate(() => { const l = __bs.endlessList(); return l.length - __bs.keysOf(l).size; }); dup += n; }
    check("とことんの並びを300回作っても、1回の中で同じ問題は1つも無い", dup === 0, dup);
    await q.context().close();
  }
  {
    // 引き継ぎコードなどで数の所に文字が入っても、画面に HTML として出さない（2026-11-05 CodeRabbit）
    const q = await newPage(); await closeHow(q);
    await q.evaluate(() => { const s = JSON.parse(localStorage.getItem("bousai-v1")) || { v: 1 }; s.ebest = '<img id="xss" src=x>'; s.dex = { level: '"><b id="xss2">' }; s.runs = { e: { mode: "e", id: "x", date: "2026-11-05", list: ["level|1"], res: [], life: '"><i id="xss3">' }, h: { list: "bad", res: [] }, p: { mode: "p", id: "y", date: "2026-11-05", list: ["constructor|1"], res: [] }, d: { mode: "d", id: "z", date: "x", list: ["level|1"], res: [] }, a1: { mode: "a", id: "a1", date: "2026-11-04", list: ["level|1"], res: [null] }, a2: { mode: "a", id: "a2", date: "2026-11-03", list: "bad", res: [] }, a3: { mode: "a", id: "a3", date: "2026-11-02", list: ["level|1", "level|2"], res: [{ m: 0 }], cur: { i: 1, tag: "level|2", wrong: "x", hints: 0 } } }; s.days = { "2026-11-05": { m: "x" }, bad: { m: [0] }, "2026-02-30": { m: [0] } }; localStorage.setItem("bousai-v1", JSON.stringify(s)); });
    await q.reload(); await q.waitForTimeout(250);
    const st = await q.evaluate(() => __bs.load());
    check("記録の形を直す：数の所の文字は0に・形のちがう途中経過と日ごとの記録は捨てる", st.ebest === 0 && st.dex.level === 0 && !("life" in st.runs.e) && !("h" in st.runs) && !("p" in st.runs) && !("d" in st.runs) && !("a1" in st.runs) && !("a2" in st.runs) && st.runs.a3 && st.runs.a3.cur === null && Object.keys(st.days).length === 0);
    await q.click("#go-e").catch(() => {}); await q.waitForTimeout(150);
    check("記録の文字を HTML として出さない", await q.locator("#xss, #xss2, #xss3").count() === 0);
    await q.context().close();
  }
  // 実績・このゲームについて
  await p.evaluate(() => __bs.home()); await p.click("#go-ach");
  check("実績は15個で、腕前・集める・続けるの3つの組", await p.locator(".ach").count() === 15 && await p.locator(".agrp").count() === 3 && await p.locator(".ach.got").count() >= 3);
  check("達成した実績は ✓ の文字も付く（色だけで分けない）", (await p.textContent(".ach.got b")).startsWith("✓"));
  await p.click("#back"); await p.click("#f-about");
  check("このゲームについて：出典（公的機関）と、本当の災害での注意", (await p.textContent("#about")).includes("市町村") && await p.locator("#about a").count() >= Object.keys(G.SRC).length);
  await p.context().close();

  // まちがいなしの日は Ko-fi を1回だけ
  {
    const q = await newPage(); await closeHow(q); await q.click("#go-d");
    for (let i = 0; i < 5; i++) { await solve(q); await q.click("#next"); }
    await q.waitForTimeout(150);
    check("全部まちがいなしで初めて終えたときだけ Ko-fi の一言", await q.locator(".kofi").count() === 1 && (await q.textContent(".big")).includes("まちがいなし"));
    await q.click("#back"); await q.click("#go-d");
    check("結果をもう一度見ても Ko-fi は出さない", await q.locator(".kofi").count() === 0);
    await q.context().close();
  }

  // カレンダー・あとから：過去の日の記録を置いて見る。公開から8日たつまでは、時計を10日先に進めて見る（第1回より前の日は遊べないため）
  {
    const shift = Date.parse(TODAY) - Date.parse("2026-11-07") < 8 * 864e5 ? 10 * 864e5 : 0;
    const T2 = new Date(Date.now() + shift + 9 * 3600e3).toISOString().slice(0, 10), dayBefore = (n) => new Date(Date.parse(T2) - n * 864e5).toISOString().slice(0, 10);
    const cx = await browser.newContext({ viewport: { width: 390, height: 800 } });
    if (shift) await cx.clock.setFixedTime(new Date(Date.now() + shift));
    const q = await newPage(390, cx);
    await q.evaluate(([d2, d3]) => { localStorage.setItem("bousai-v1", JSON.stringify({ v: 1, tut: true, days: { [d2]: { m: [0, 0, 0, 0, 0], k: [] }, [d3]: { m: [1, 0, 0, 2, 0], k: [] } }, hdays: {}, adays: {}, dex: {}, runs: {}, kofi: {}, ach: {}, ebest: 0 })); }, [dayBefore(2), dayBefore(3)]);
    await q.reload(); await q.waitForTimeout(150);
    check("ホームの「続けて」は、きのうを休んだら — （休んだ日を責めない）", (await q.textContent(".stats")).includes("—"));
    await q.click("#go-cal");
    const lateList = await q.evaluate(() => __bs.lateDays(__bs.load()));
    const exp = [1, 4, 5, 6, 7].map(dayBefore).filter((d) => d >= "2026-11-07");
    check("カレンダー：取りこぼした過去7日（第1回より後）を押せる", JSON.stringify(lateList) === JSON.stringify(exp), lateList.join(","));
    check("カレンダー：遊んだ日は★の数の文字も付く", (await q.locator(".cal .c.p3").count()) + (await q.locator(".cal .c.p2").count()) + (await q.locator(".cal .c.p1").count()) >= (dayBefore(3).slice(0, 7) === T2.slice(0, 7) ? 2 : 0));
    if (lateList.length) {
      const d = lateList[0];
      await q.evaluate((d) => { const b = document.querySelector(`.cal .miss[data-k="${d}"]`); if (b) b.click(); else { const m = document.querySelector(".calnav #prev"); m && m.click(); } }, d);
      if (!(await q.locator(".ch").count())) await q.click(`.cal .miss[data-k="${d}"]`);
      check("あとから：その日の今日の5問と同じ問題", JSON.stringify(await q.evaluate((d) => __bs.load().runs["a:" + d].list, d)) === JSON.stringify(G.dailyTags(d)));
      for (let i = 0; i < 5; i++) { await solve(q); await q.click("#next"); }
      await q.waitForTimeout(150);
      const s = await mem(q);
      check("あとからは adays に入り、今日の記録・続けた日には数えない", s.adays[d] && !s.days[d] && (await q.locator(".share").count()) === 0 && (await q.locator(".kofi").count()) === 0);
    } else check("あとから：遊べる日がある", false, "第1回の日から日がたっていない");
    await q.context().close();
  }

  // 1問を深くする（shared-workflows routines/game-dev.md「1問を深くする」）：自信をかける・復習
  {
    const q = await newPage(); await closeHow(q);
    await q.evaluate((t) => __bs.save((s) => { s.runs.p = { mode: "p", date: __bs.todayKey(), list: t, res: [], cur: null, id: "dp" }; }), ["level|dp1", "stay|dp2", "rain|dp3"]);
    await q.evaluate(() => { Depth.runStart(); __bs.play("p"); });
    const sb = await q.$eval("#dp-sure", (b) => [b.getBoundingClientRect().height, b.getAttribute("aria-pressed"), b.textContent]);
    check("自信のボタン：高さ44px以上・はじめは押していない", sb[0] >= 44 && sb[1] === "false", sb.join(","));
    await q.click("#dp-sure");
    check("自信のボタンを押すと ✓ が出る（色だけで分けない）", (await q.getAttribute("#dp-sure", "aria-pressed")) === "true" && (await q.textContent("#dp-sure")).includes("✓"));
    await q.click(`.ch[data-j="${await wrongIdx(q)}"]`);
    check("自信ありでまちがえると、知らせに「思いこみ」と出て、自信は変えられない", (await q.textContent("#msg")).includes("思いこみ") && await q.locator("#dp-sure:disabled").count() === 1);
    check("まちがえたその時に復習へ入る（解き終えずにやめても残る）", await q.evaluate(() => { const d = JSON.parse(localStorage.getItem("bousai-depth") || "{}"); return !!(d.rv && d.rv[__bs.cur().tag]); }));
    await q.click(`.ch[data-j="${await ansIdx(q)}"]`); await q.waitForSelector(".verdict");
    check("正解の画面に、自信ありでまちがえたことが出る", (await q.textContent(".verdict")).includes("自信ありでまちがえた"));
    await q.click("#next"); await solve(q); await q.click("#next"); await solve(q); await q.click("#next"); await q.waitForTimeout(150);
    check("終えた直後の結果に「自信ありの当たり」が出る", (await q.textContent("#surestat")).includes("0/1"));
    const dp = await q.evaluate(() => JSON.parse(localStorage.getItem("bousai-depth") || "{}"));
    check("まちがえた・ヒントを使った問題だけ復習に入る", Object.keys(dp.rv || {}).join() === "level|dp1", Object.keys(dp.rv || {}).join(","));
    const n = await q.evaluate(() => { __bs.save((s) => { s.runs.p = { mode: "p", date: __bs.todayKey(), list: ["level|s1", "stay|s1"], res: [], cur: null, id: "sc1" }; }); __bs.play("p"); __bs.sureCount(true); __bs.sureCount(true); return __bs.load().runs.p.ds; });
    check("「自信あり」の数は1問につき1回だけ（2つのタブで同じ問題を当てても2回足さない）", n && n.n === 1 && n.ok === 1, JSON.stringify(n));
    await q.evaluate(() => { __bs.save((s) => { s.runs.p = null; }); const d = JSON.parse(localStorage.getItem("bousai-depth")); for (const k in d.rv) d.rv[k].due = "2026-01-01"; localStorage.setItem("bousai-depth", JSON.stringify(d)); });
    await q.goto(url); await q.waitForTimeout(150);
    check("日の来た復習があると、ホームに「復習 1問」", (await q.textContent("#go-r")).includes("復習 1問"));
    const before = await mem(q);
    await q.click("#go-r");
    check("復習の画面は「復習」と出る・同じ問題", (await q.textContent("header")).includes("復習") && await q.evaluate(() => __bs.cur().tag) === "level|dp1");
    await solve(q); await q.click("#next"); await q.waitForTimeout(150);
    const after = await mem(q), dp2 = await q.evaluate(() => JSON.parse(localStorage.getItem("bousai-depth")));
    check("復習を終えると結果は「復習」・今日の記録・あとからは増えない・シェアと Ko-fi は出ない", (await q.textContent("h1")).includes("復習") && JSON.stringify(after.days) === JSON.stringify(before.days) && JSON.stringify(after.adays) === JSON.stringify(before.adays) && await q.locator("#share").count() === 0 && await q.locator(".kofi").count() === 0);
    check("復習で一度で正解すると、次は3日後へ進む", Object.values(dp2.rv).every((x) => x.s === 1 && x.due > TODAY));
    await q.goto(url); await q.waitForTimeout(150);
    check("復習を終えたら、ホームの「復習」は消える", await q.locator("#go-r").count() === 0);
    await q.evaluate(() => { const d = JSON.parse(localStorage.getItem("bousai-depth")); d.rv["nai|1"] = { s: 0, due: "2026-01-01", t: 1 }; d.rv["constructor|x"] = { s: 0, due: "2026-01-01", t: 2 }; localStorage.setItem("bousai-depth", JSON.stringify(d)); });
    await q.goto(url); await q.waitForTimeout(150);
    check("作り直せない鍵（無い種類・constructor）は復習に数えず、ホームも出る", await q.locator("#go-d").count() === 1 && await q.locator("#go-r").count() === 0);
    // 別のタブで先に進んだ古い画面は、復習の段を戻さない
    { const tq = "stay|dq1";
      await q.evaluate((t) => { __bs.save((s) => { s.runs.p = { mode: "p", date: __bs.todayKey(), list: [t, "rain|dq2"], res: [], cur: null, id: "dq" }; }); __bs.play("p"); }, tq);
      await q.evaluate((t) => { __bs.save((s) => { s.runs.p.res.push({ m: 0 }); s.runs.p.cur = null; }); const d = JSON.parse(localStorage.getItem("bousai-depth")); d.rv[t] = { s: 2, due: "2099-01-01", t: 9 }; localStorage.setItem("bousai-depth", JSON.stringify(d)); }, tq);
      await q.click("#hint"); await q.waitForTimeout(80);
      check("別のタブで先に進んだ古い画面でヒントを押しても、復習の段は戻らない", await q.evaluate((t) => JSON.parse(localStorage.getItem("bousai-depth")).rv[t].s, tq) === 2);
    }
    // 復習の途中でヒントを使って日の来た問題が0になっても・日が替わっても、ホームの「復習の続きから」で戻れる
    { const rk = Object.keys(dp2.rv)[0];
      await q.evaluate((k) => { __bs.save((s) => { s.runs.p = null; }); const d = JSON.parse(localStorage.getItem("bousai-depth")); d.rv = { [k]: { s: 0, due: "2026-01-01", t: 3 } }; localStorage.setItem("bousai-depth", JSON.stringify(d)); }, rk);
      await q.goto(url); await q.waitForTimeout(150); await q.click("#go-r"); await q.click("#hint");
      await q.evaluate(() => __bs.save((s) => { s.runs.r.date = "2026-01-02"; }));
      await q.goto(url); await q.waitForTimeout(150);
      check("復習の途中でヒントを使って日の来た問題が0になっても・日が替わっても、ホームの「復習の続きから」で戻れる", ((await q.locator("#go-r").count()) ? await q.textContent("#go-r") : "").includes("続きから"));
      if (await q.locator("#go-r").count()) { await q.click("#go-r"); check("復習の続きは同じ問題・使ったヒントはそのまま", await q.evaluate(() => __bs.cur().tag) === rk && await q.evaluate(() => __bs.cur().hints) === 1); }
    }
    { const t = await q.evaluate(() => { const d = JSON.parse(localStorage.getItem("bousai-depth")); d.sure = 12; d.sureOk = 10; d.learned = 5; localStorage.setItem("bousai-depth", JSON.stringify(d)); return __bs.achGot(__bs.load()); });
      check("実績「たしかの目」（自信ありで10回当てる）・「覚えなおし」（復習で5問覚えた）が取れる", t.includes("sure10") && t.includes("learn5"), t.join(",")); }
    await q.context().close();
  }
  // 保存した自信の記録の形と、開き直しても残ること・日の来た復習が0のとき（2026-11-17 CodeRabbit）
  {
    const q = await newPage(); await closeHow(q);
    await q.evaluate(() => { __bs.save((s) => { s.runs.p = { mode: "p", date: __bs.todayKey(), list: ["level|jv1", "stay|jv2"], res: [], cur: { i: 0, tag: "level|jv1", wrong: [], hints: 0, jd: { sure: "yes" } }, id: "jv", ds: { n: "<b>", ok: 99 } }; }); });
    await q.reload(); await q.waitForTimeout(150);
    const r0 = await q.evaluate(() => __bs.load().runs.p);
    check("保存した形のちがう自信（jd）は null、自信ありの数（ds）は数に直し当たり≦数", r0.cur.jd === null && Number.isInteger(r0.ds.n) && Number.isInteger(r0.ds.ok) && r0.ds.ok <= r0.ds.n, JSON.stringify([r0.cur.jd, r0.ds]));
    await q.evaluate(() => { __bs.save((s) => { s.runs.p = { mode: "p", date: __bs.todayKey(), list: ["level|js1", "stay|js2"], res: [], cur: null, id: "js" }; }); Depth.runStart(); __bs.play("p"); });
    await q.click("#dp-sure"); await q.click(`.ch[data-j="${await wrongIdx(q)}"]`); await q.waitForTimeout(80);
    await q.reload(); await q.waitForTimeout(150); await q.evaluate(() => __bs.play("p"));
    const r1 = await q.evaluate(() => __bs.load().runs.p);
    check("自信ありでまちがえたあと開き直しても、その回の自信ありの数（1回・当たり0）と自信の記録が残る", r1.ds && r1.ds.n === 1 && r1.ds.ok === 0 && r1.cur && r1.cur.jd && r1.cur.jd.sure === true && r1.cur.jd.ok === false, JSON.stringify([r1.ds, r1.cur && r1.cur.jd]));
    await q.click(`.ch[data-j="${await ansIdx(q)}"]`); await q.waitForSelector(".verdict");
    check("開き直したあと正解しても、正解の画面に「自信ありでまちがえた」と出る", (await q.textContent(".verdict")).includes("自信ありでまちがえた"));
    // ホームに「復習」が出ているあいだに、別のタブで復習が0になったら、押してもホームにもどる
    await q.evaluate(() => { __bs.save((s) => { s.runs.p = null; s.runs.r = null; }); localStorage.setItem("bousai-depth", JSON.stringify({ v: 1, rv: { "level|jr1": { s: 0, due: "2026-01-01", t: 1 } } })); });
    await q.goto(url); await q.waitForTimeout(150);
    const hadR = await q.locator("#go-r").count() === 1;
    await q.evaluate(() => localStorage.setItem("bousai-depth", JSON.stringify({ v: 1, rv: {} })));
    if (hadR) await q.click("#go-r"); await q.waitForTimeout(150);
    check("日の来た復習が0のとき復習を始めると、ホームにもどる（復習の回は作らない）", hadR && await q.locator("#go-d").count() === 1 && await q.locator(".ch").count() === 0 && !(await q.evaluate(() => __bs.load().runs.r)));
    await q.context().close();
  }

  // 古いタブ：同じ問題を2つのタブで開き、片方で答えたら、もう片方は二重に入れない
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
    const a = await newPage(390, ctx); await closeHow(a); await a.click("#go-d");
    const b = await ctx.newPage(); b.on("pageerror", (e) => errors.push(e.message)); await b.goto(url); await b.waitForTimeout(150); await b.click("#go-d");
    await solve(a);
    await b.click(`.ch[data-j="${await ansIdx(b)}"]`);
    await b.waitForTimeout(200);
    const s = await mem(a);
    check("古いタブで同じ問題に答えても二重に数えない", s.runs.d.res.length === 1 && Object.values(s.dex).reduce((x, y) => x + y) === 1);
    // ヒントの数は、別のタブで使った分も減らさない
    await a.click("#next"); await b.goto(url); await b.waitForTimeout(150); await b.click("#go-d");
    await a.click("#hint"); await a.click("#hint");
    await b.click("#hint");
    check("別のタブで使ったヒントの数を減らさない", (await mem(a)).runs.d.cur.hints === 2);
    await ctx.close();
  }

  // スマホ幅・とても大きい文字でもはみ出さない・押す所は44px以上
  {
    const bad = [], small = [];
    for (const [w, fs] of [[320, 3], [390, 2], [320, 1]]) {
      const q = await newPage(w); await closeHow(q);
      await q.evaluate((fs) => (localStorage.setItem("bousai-fs", String(fs)), localStorage.setItem("a11y-v1", JSON.stringify({ ...JSON.parse(localStorage.getItem("a11y-v1") || "{}"), fs: undefined }))), fs); await q.reload(); await q.waitForTimeout(150);
      for (const go of [null, "#go-d", "solve", "#go-cal", "#go-dex", "#go-ach", "#go-e"]) {
        if (go === "solve") { await solve(q); }
        else if (go) { await q.goto(url); await q.waitForTimeout(100); await q.click(go); }
        await q.waitForTimeout(100);
        const ov = await q.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (ov > 0) bad.push(`${w}px 文字${fs} ${go || "ホーム"} ${ov}px`);
        small.push(...(await q.$$eval("button:not([disabled]), a[href]", (bs) => bs.filter((b) => b.checkVisibility() && !b.closest(".cal")).filter((b) => Math.round(b.getBoundingClientRect().height) < 44).map((b) => (b.id || b.className || b.textContent).slice(0, 20)))).map((x) => `${w}/${fs}/${go}:${x}`));
      }
      await q.context().close();
    }
    check("幅320px・とても大きい文字でも横にはみ出さない", bad.length === 0, bad.join(" / "));
    check("押せる所は高さ44px以上", small.length === 0, [...new Set(small)].slice(0, 8).join(","));
  }

  // 保存できないブラウザでは帯で知らせ、保存できるようになったら消す
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
    await ctx.addInitScript(() => { window.__origSetItem = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new Error("full"); }; });
    const q = await newPage(390, ctx); await closeHow(q);
    await q.click("#go-e"); await solve(q);
    const n1 = await q.locator("#savewarn").count(); await q.waitForTimeout(2000);
    const n2 = await q.locator("#savewarn").count();
    check("保存に失敗すると、帯（#savewarn）がちょうど1つ出て、2秒たっても残る", n1 === 1 && n2 === 1, `${n1},${n2}`);
    await q.evaluate(() => { Storage.prototype.setItem = window.__origSetItem; });
    await q.click("#next"); await solve(q);
    check("保存できるようになったら、帯（#savewarn）が消える", await q.locator("#savewarn").count() === 0);
    await ctx.close();
  }
  // 見やすさの設定を全部入れても、ページの一番下まで動ける（読み上げの class が html に当たって固まった。2026-11-05）
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 700 } });
    await ctx.addInitScript(() => localStorage.setItem("a11y-v1", JSON.stringify({ read: true, cvd: true, calm: true, say: true, ruby: true })));
    const q = await newPage(390, ctx); await closeHow(q);
    const r = await q.evaluate(() => { window.scrollTo(0, 1e5); const f = document.querySelector("footer").getBoundingClientRect(); return [scrollY, Math.round(f.bottom), innerHeight, getComputedStyle(document.documentElement).position]; });
    check("見やすさの設定を全部入れても、いちばん下まで動ける（html が固定されない）", r[0] > 0 && r[1] <= r[2] && r[3] === "static", r.join(","));
    await ctx.close();
  }
  // キーボードだけで遊べる（Tab と Enter）
  {
    const q = await newPage(); await closeHow(q);
    await q.focus("#go-d"); await q.keyboard.press("Enter"); await q.waitForTimeout(100);
    const j = await ansIdx(q);
    await q.focus(`.ch[data-j="${j}"]`); await q.keyboard.press("Enter"); await q.waitForTimeout(100);
    check("キーボードだけで選んで答えられる", await q.locator(".verdict").count() === 1);
    await q.context().close();
  }
} catch (e) { check("ブラウザでの検査が最後まで動く", false, e.stack.split("\n").slice(0, 3).join(" ")); }

// 深さの部品（shared-workflows template/qa/depth-check.mjs）
{ const e = await checkDepth(readFileSync(path.join(root, "depth.js"), "utf8")); check("depth.js（自信をかける・復習）の動き", e.length === 0, e.join(" / ")); }
// 引き継ぎコード（shared-workflows template/qa/transfer-check.mjs）
try {
  const sample = { "bousai-v1": JSON.stringify({ v: 1, tut: true, days: { "2026-11-07": { m: [0, 1, 0, 0, 2], k: ["level", "depth", "stay", "rain", "sand"] } }, hdays: {}, adays: {}, dex: { level: 1, depth: 1, stay: 1, rain: 1, sand: 1 }, runs: {}, kofi: {}, ach: {}, ebest: 7, t: 1 }), "bousai-fs": "3", "bousai-depth": JSON.stringify({ v: 1, rv: { "level|x1": { s: 1, due: "2026-11-20", t: 5 } } }) }; // 復習の記録も引き継ぐかを見る
  await checkTransfer({ browser: unpinnedBrowser, url, game: "bousai-handan", sample, check, open: async (pg) => { await firstClose(pg); } });
} catch (e) { check("引き継ぎの検査が最後まで動く", false, e.message.split("\n")[0]); }
  { const c = await browser.newContext(); const r = await c.newPage(); const big = []; // 題が h1{flex:1} で縦に伸び（伸びない形と比べて4pxより高ければ失敗）、iPad の縦で大きなすき間が出た（shared-workflows incidents/2026-11-07-title-stretched.md）
    for (const [w, h] of [[820, 1180], [390, 844], [1280, 800]]) { await r.setViewportSize({ width: w, height: h }); await r.goto(url); await r.waitForTimeout(200); await r.keyboard.press("Escape"); await r.waitForTimeout(100);
      const v = await r.evaluate(() => { const e = [...document.querySelectorAll(".title")].find((x) => x.offsetParent); if (!e) return null; const h = e.getBoundingClientRect().height; const f = e.style.flex; e.style.flex = "none"; const n = e.getBoundingClientRect().height; e.style.flex = f; return h - n; });
      if (v === null || v > 4) big.push(`${w}x${h}:${v === null ? "題なし" : "+" + Math.round(v) + "px"}`); }
    check("ホームの題は縦長の画面でも縦に伸びない（820×1180・390×844・1280×800）", big.length === 0, big.join(" ")); await c.close(); }
{ // 知らせ（.toast）は下のボタンを塞がない（shared-workflows incidents/2026-11-17-known-game-bugs-spread.md）
  const pt = await browser.newPage(); await pt.goto(url);
  check("知らせ（.toast）が出ていても、その下のボタンを押せる（pointer-events:none）", await pt.evaluate(() => { const d = document.createElement("div"); d.className = "toast"; document.body.appendChild(d); const v = getComputedStyle(d).pointerEvents; d.remove(); return v === "none"; }));
  await pt.close(); }
await browser.close();
server.close();
check("画面のエラーが無い", errors.length === 0, errors.slice(0, 3).join(" | "));

{ // 見やすさ・読みやすさ・偏り（shared-workflows template/qa/a11y.mjs の写し）
  const { spawnSync } = await import("node:child_process");
  const a = spawnSync(process.execPath, [path.join(root, "qa", "a11y.mjs")], { encoding: "utf8", env: process.env });
  check("見やすさ・読みやすさの検査（qa/a11y.mjs。中身は qa-report/a11y.md）", a.status === 0, (a.stdout.match(/^- ❌.*$/gm) || []).join(" / ") || (a.status ? a.stderr.slice(-300) : ""));
}

const ng = results.filter((r) => !r.ok);
const md = `# 防災の判断 QA\n\n${results.map((r) => `- ${r.ok ? "✅" : "❌"} ${r.name}${r.detail ? `（${r.detail}）` : ""}`).join("\n")}\n\n${ng.length ? `❌ ${ng.length}件` : `✅ ${results.length}項目すべて通過`}\n`;
mkdirSync(path.join(root, "qa-report"), { recursive: true });
writeFileSync(path.join(root, "qa-report/report.md"), md);
console.log(md);
process.exit(ng.length ? 1 : 0);
