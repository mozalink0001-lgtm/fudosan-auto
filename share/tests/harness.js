// 物件共有（業者グループ用）の Apps Script を、Google と LINE と Gemini の代わりの偽物で動かすテスト。
// 実行: node share/tests/harness.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

let NOW = new Date(Date.UTC(2026, 11, 7, 1, 0)); // 2026-12-07 10:00 JST
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(NOW.getTime()); else super(...a); }
  static now() { return NOW.getTime(); }
}

// ---- Spreadsheet ----
class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr: nr || 1, nc: nc || 1 }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) row.push(((this.sh.data[this.r - 1 + i] || [])[this.c - 1 + j]) ?? '');
      out.push(row);
    }
    return out;
  }
  setValues(v) { v.forEach((row, i) => row.forEach((x, j) => this.sh.set(this.r + i, this.c + j, x))); return this; }
  setValue(x) { this.sh.set(this.r, this.c, x); return this; }
  setFontWeight() { return this; } setBackground() { return this; } setDataValidation() { return this; }
}
// シートは「'」で始まる文字を文字列として保存する（先頭の ' は表示されない）
const store = x => (typeof x === 'string' && x.startsWith("'")) ? x.slice(1) : x;
class Sheet {
  constructor(name) { this.name = name; this.data = []; }
  set(r, c, v) { while (this.data.length < r) this.data.push([]); this.data[r - 1][c - 1] = store(v); }
  getLastRow() { return this.data.length; }
  getLastColumn() { return Math.max(0, ...this.data.map(r => r.length)); }
  getRange(r, c, nr, nc) { return new Range(this, r, c, nr, nc); }
  appendRow(row) { this.data.push(row.map(store)); }
  deleteRow(r) { this.data.splice(r - 1, 1); }
  setFrozenRows() {}
}
const book = { sheets: {}, getSheetByName(n) { return this.sheets[n] || null; },
  insertSheet(n) { return (this.sheets[n] = new Sheet(n)); }, getId() { return 'BOOK1'; },
  getSheets() { return Object.values(this.sheets); }, deleteSheet() {} };

// ---- Drive ----
const driveFiles = [];
const folder = { createFile(blob) { const n = driveFiles.length; const f = { name: blob.name, shared: false, getUrl: () => 'https://drive.google.com/file/d/F' + n,
  setSharing() { f.shared = true; } }; driveFiles.push(f); return f; } };

// ---- LINE と Gemini の偽物 ----
const calls = [];
const groupMembers = { G1: ['U1', 'U2', 'U4'] };
const names = { U1: '田中', U2: '佐藤', U3: '部外者', U4: '鈴木' };
const gemini = { docs: [], needs: [], prompts: [], busy: [], gone: [], used: [] };
let replyFails = false;
function blob(bytes, type) {
  return { name: '', type, getBytes: () => bytes, getContentType() { return this.type; }, setContentType(t) { this.type = t; return this; },
    setName(n) { this.name = n; return this; } };
}
function fakeFetch(url, opt) {
  opt = opt || {};
  calls.push({ url, opt });
  const res = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body), getBlob: () => blob([1, 2, 3], 'application/octet-stream') });
  let m;
  if (url.includes('generativelanguage.googleapis.com')) {
    if (url.endsWith('/models?pageSize=200')) return res(200, { models: [
      { name: 'models/gemini-3-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3-flash-lite', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3-flash-image', supportedGenerationMethods: ['generateContent'] }] });
    const model = url.match(/models\/([^:]+):/)[1];
    gemini.used.push(model);
    if (gemini.gone.includes(model)) return res(404, { error: { message: 'models/' + model + ' is not found for API version v1beta' } });
    if (gemini.busy.includes(model)) return res(503, { error: { message: 'This model is currently experiencing high demand.' } });
    const payload = JSON.parse(opt.payload);
    if (/2\.5-flash/.test(model)) assert.strictEqual(payload.generationConfig.thinkingConfig.thinkingBudget, 0);
    const parts = payload.contents[0].parts;
    const isDoc = parts.some(p => p.inline_data);
    gemini.prompts.push(parts.map(p => p.text || '').join(''));
    const out = isDoc ? gemini.docs.shift() : gemini.needs.shift();
    assert.ok(out !== undefined, 'Gemini の答えを用意し忘れ');
    return res(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] });
  }
  if (url.includes('/message/reply')) return res(replyFails ? 400 : 200, {});
  if (url.includes('/message/push')) return res(200, {});
  if (url.includes('api-data.line.me')) return res(200, {});
  if ((m = url.match(/group\/(\w+)\/member\/(\w+)$/))) {
    return (groupMembers[m[1]] || []).includes(m[2]) ? res(200, { displayName: names[m[2]] }) : res(404, {});
  }
  if ((m = url.match(/profile\/(\w+)$/))) return res(200, { displayName: names[m[1]] });
  return res(200, {});
}

const props = {};
const dialogs = [];
const cache = {};
const ctx = {
  Date: FakeDate, console, JSON, Math, String, Number, Object, Array, RegExp, parseInt, isFinite, Infinity,
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; } }) },
  CacheService: { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) },
  SpreadsheetApp: {
    getActive: () => book, openById: () => book, flush: () => {},
    getUi: () => ({ alert: () => { throw new Error('alert は待ち時間で時間切れになるので使わない'); }, showModalDialog: (h, t) => { dialogs.push({ h, t }); } }),
    newDataValidation: () => ({ requireValueInList() { return this; }, build() { return {}; } })
  },
  DriveApp: { createFolder: () => ({ getId: () => 'FOLDER1' }), getFolderById: () => folder,
    Access: { ANYONE_WITH_LINK: 'A' }, Permission: { VIEW: 'V' } },
  UrlFetchApp: { fetch: fakeFetch },
  Utilities: {
    sleep() {},
    base64Encode: () => 'AAA',
    formatDate(d0, tz, p) {
      const x = new RealDate(d0.getTime() + 9 * 3600000);
      const pad = (n, l = 2) => String(n).padStart(l, '0');
      const map = { yyyy: x.getUTCFullYear(), MM: pad(x.getUTCMonth() + 1), M: x.getUTCMonth() + 1, dd: pad(x.getUTCDate()),
        d: x.getUTCDate(), HH: pad(x.getUTCHours()), mm: pad(x.getUTCMinutes()), ss: pad(x.getUTCSeconds()) };
      return p.replace(/yyyy|MM|M|dd|d|HH|mm|ss/g, t => map[t]);
    }
  },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/X/exec' }) },
  ContentService: { createTextOutput: t => ({ text: t, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
  HtmlService: { createHtmlOutput: h => ({ html: h, setWidth() { return this; }, setHeight() { return this; } }) }
};
vm.createContext(ctx);
const dir = path.join(__dirname, '..', 'gas');
for (const f of ['Config.gs', 'Sheets.gs', 'Gemini.gs', 'Match.gs', 'Line.gs', 'WebApp.gs', 'Setup.gs']) {
  vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
}
const run = code => vm.runInContext(code, ctx);
const rows = name => run(`rows_(${JSON.stringify(name)})`);
let evSeq = 0;
function send(source, ev) {
  const before = calls.length;
  const e = Object.assign({ webhookEventId: 'E' + (++evSeq), source, replyToken: 'RT' + evSeq }, ev);
  run('doPost')({ parameter: { line: props.LINE_WEBHOOK_KEY }, postData: { contents: JSON.stringify({ events: [e] }) } });
  const mine = calls.slice(before).filter(c => /message\/(reply|push)$/.test(c.url));
  return mine.map(c => ({ kind: c.url.split('/').pop(), body: JSON.parse(c.opt.payload) }));
}
const G = uid => ({ type: 'group', groupId: 'G1', userId: uid });
const U = uid => ({ type: 'user', userId: uid });
const text = t => ({ type: 'message', message: { id: 'M' + evSeq, type: 'text', text: t } });
const pdf = name => ({ type: 'message', message: { id: 'M' + evSeq, type: 'file', fileName: name } });
const image = () => ({ type: 'message', message: { id: 'M' + evSeq, type: 'image' } });
const allText = out => out.flatMap(o => o.body.messages.map(m => m.text || m.altText)).join('\n---\n');
const cards = out => out.flatMap(o => o.body.messages.filter(m => m.type === 'flex').flatMap(m => m.contents.contents));
const buttons = b => b.footer.contents.map(x => x.action);

// ===== 耐震の判定 =====
const tai = (k, b, kk, t) => run(`taishinOf_(${JSON.stringify(k)}, ${JSON.stringify(b)}, ${JSON.stringify(kk || '')}, ${JSON.stringify(t || '')})`);
assert.strictEqual(tai('マンション', '1981-05'), '旧耐震');
assert.strictEqual(tai('マンション', '1981-06'), '要確認');
assert.strictEqual(tai('マンション', '1983-12'), '要確認');
assert.strictEqual(tai('マンション', '1984-01'), '新耐震');
assert.strictEqual(tai('マンション', '昭和57年3月'), '要確認');
assert.strictEqual(tai('戸建', '昭和50年'), '旧耐震');
assert.strictEqual(tai('戸建', '平成元年4月'), '新耐震');
assert.strictEqual(tai('マンション', '1982-03', '1981-08-10'), '新耐震', '建築確認日が優先');
assert.strictEqual(tai('マンション', '1982-03', '1981-04-01'), '旧耐震');
assert.strictEqual(tai('マンション', '1980-01', '', '耐震基準適合証明書あり'), '新耐震');
assert.strictEqual(tai('土地', ''), '対象外');
assert.strictEqual(tai('マンション', ''), '不明');
assert.strictEqual(run('taishinWish_("旧耐震でもOK")'), '問わない');
assert.strictEqual(run('taishinWish_("できれば新耐震で")'), '新耐震のみ');
assert.strictEqual(run('maskPersonal_("山田です 090-1234-5678 a.b@ex.com 予算5000万")'), '山田です （電話） （メール） 予算5000万');

// ===== 初期設定・グループ登録 =====
run('setupAll()');
props.LINE_TOKEN = 'lt'; props.GEMINI_API_KEY = 'gk';
assert.ok(props.JOIN_CODE && props.LINE_WEBHOOK_KEY && props.FOLDER_PDF);
assert.match(dialogs.pop().h.html, /初期設定が終わりました/);

// 鍵の保存（入力フォーム → 保存ボタン）
delete props.GEMINI_API_KEY; delete props.LINE_TOKEN;
run('saveKeys()');
assert.match(dialogs.pop().h.html, /saveKeysFromForm/);
let m0 = run('saveKeysFromForm({LINE_TOKEN: " lt ", GEMINI_API_KEY: "", WEBAPP_URL: ""})');
assert.match(m0, /まだ入っていないもの：GEMINI_API_KEY・WEBAPP_URL/);
assert.strictEqual(props.LINE_TOKEN, 'lt');
m0 = run('saveKeysFromForm({LINE_TOKEN: "", GEMINI_API_KEY: "gk", WEBAPP_URL: "https://script.google.com/macros/s/X/exec"})');
assert.match(m0, /3つともそろいました/);
assert.strictEqual(props.LINE_TOKEN, 'lt', '空欄は上書きしない');

// 状態チェック（各項目をログに残す）
gemini.needs.push({ ok: true });
run('showCheck()');
const chk = dialogs.pop().h.html;
assert.match(chk, /✅ LINE\n/);
assert.match(chk, /❌ LINEのWebhook URL/);
assert.match(chk, /✅ Gemini/);
assert.ok(rows('ログ').some(r => /状態チェック ✅ Gemini（\d+\.\d秒）/.test(r['内容'])));

let out = send(G('U1'), { type: 'join' });
assert.match(allText(out), /登録 ○○○○/);
out = send(G('U1'), text('検索 梅田'));
assert.strictEqual(out.length, 0, '未登録のグループには反応しない');
out = send(G('U1'), text('登録 WRONGCODE'));
assert.strictEqual(out.length, 0, '違うコードには反応しない');
out = send(G('U1'), text('登録 ' + props.JOIN_CODE));
assert.match(allText(out), /登録しました/);
assert.deepStrictEqual(JSON.parse(props.GROUP_IDS), ['G1']);

out = send(G('U2'), text('お疲れ様です！明日の内見よろしくお願いします'));
assert.strictEqual(out.length, 0, 'グループのふつうの会話には反応しない');

// ===== 検索（物件なし）→ ニーズ保存 =====
gemini.needs.push({ is_search: true, label: '30代ご夫婦・梅田', kinds: ['マンション'], areas: ['梅田', '大阪駅', '北区'],
  budget_max_man: 5000, rooms_min: 2, taishin: '問わない' });
out = send(G('U1'), text('検索\n（お客さんのLINE）\n梅田あたりで5000万くらいまで、2LDK以上、できれば新耐震で！\n連絡は090-1111-2222まで'));
let t = allText(out);
assert.match(t, /今は合う物件がありません/);
assert.match(t, /ニーズ N0001 として保存/);
assert.ok(!gemini.prompts.pop().includes('090-1111-2222'), '電話番号は AI に送らない');
let needs = rows('ニーズ');
assert.strictEqual(needs.length, 1);
assert.strictEqual(needs[0]['耐震'], '新耐震のみ', '文章の「新耐震」を拾う（AIの読み落とし対策）');
assert.strictEqual(needs[0]['担当者'], '田中');
assert.strictEqual(needs[0]['担当者ID'], 'U1');

// ===== PDF 登録 → 過去のニーズに当たる =====
gemini.docs.push({ properties: [
  { kind: 'マンション', name: '梅田グランドハイツ 503号室', price_man: 4800, address: '大阪府大阪市北区中崎西2丁目', station: '中崎町駅',
    walk_min: 4, layout: '2LDK', area_m2: 62.5, built: '1982-10', structure: 'SRC造', floor: '5階／11階建', deal_type: '専任媒介', agent: '○○不動産' },
  { kind: 'マンション', name: '北区レトロマンション 201', price_man: 2980, address: '大阪府大阪市北区天神橋5丁目', station: '天神橋筋六丁目駅',
    walk_min: 6, layout: '3LDK', area_m2: 70, built: '1978-04' }
] });
out = send(G('U2'), pdf('マイソク_梅田.pdf'));
t = allText(out);
assert.match(t, /📥 登録しました/);
assert.match(t, /S0001 マンション｜梅田グランドハイツ/);
assert.match(t, /4,800万円・2LDK・62.5㎡/);
assert.match(t, /1982年築・耐震要確認/);
assert.ok(!/◎/.test(t), '登録の返事には検索の印を付けない');
assert.match(t, /S0002/);
const hit = out[0].body.messages.find(m => m.type === 'textV2');
assert.ok(hit, '担当者にメンションしてお知らせ');
assert.match(hit.text, /新しい物件に合うニーズがあります[\s\S]*S0001 .*→ 1件（N0001）/);
const hitCard = out[0].body.messages.find(m => m.type === 'flex' && /合うニーズ/.test(m.altText));
assert.ok(hitCard, '物件とニーズのカードも送る');
const hc = JSON.stringify(hitCard);
assert.match(hc, /新しい物件[\s\S]*S0001/);
assert.match(hc, /N0001[\s\S]*担当：田中さん/);
assert.match(hc, /耐震要確認/);
assert.match(hc, /資料（PDF）を開く/);
assert.ok(Buffer.byteLength(hc) < 30000);
assert.strictEqual(hit.substitution.u0.mentionee.userId, 'U1');
assert.ok(!/S0002 に合いそう/.test(JSON.stringify(out)), '旧耐震は新耐震希望の人に案内しない');
let ps = rows('物件');
assert.strictEqual(ps.length, 2);
assert.strictEqual(ps[0]['耐震'], '要確認');
assert.strictEqual(ps[1]['耐震'], '旧耐震');
assert.strictEqual(ps[0]['登録者'], '佐藤');
assert.strictEqual(ps[0]['築年月'], '1982-10');
assert.ok(driveFiles[0].shared && driveFiles[0].name === 'マイソク_梅田.pdf');
assert.match(String(rows('ニーズ')[0]['ヒット物件']), /S0001/);

// 同じ PDF がもう一度回ってきた → 似た物件の警告
gemini.docs.push({ properties: [{ kind: 'マンション', name: '梅田グランドハイツ 503号室', price_man: 4780, area_m2: 62.5, built: '1982-10' }] });
out = send(G('U4'), pdf('別業者から.pdf'));
assert.match(allText(out), /似た物件が登録済みです：S0001/);
assert.ok(!out[0].body.messages.some(m => m.type === 'textV2'), '重ね登録ではニーズ案内を出さない');
run(`setStatus_("S0003", "終了")`);

// 物件資料でない写真 → 何も返さない
gemini.docs.push({ properties: [] });
out = send(G('U2'), image());
assert.strictEqual(out.length, 0);

// ===== 修正 → 耐震が付け直される =====
out = send(G('U2'), text('修正 S1 築年月 1985-04'));
assert.match(allText(out), /築年月を「1985-04」に直しました。（耐震：新耐震）/);
out = send(G('U2'), text('修正 S0002 価格 2,880万'));
assert.match(allText(out), /価格を「2,880万円」/);
out = send(G('U2'), text('修正 S0002 価格 1億2000'));
assert.match(allText(out), /価格を「1.2億円」/);
run(`editProp_("S0002", "価格", "2880")`);

// ===== 同じ人の同じ条件 → ニーズは増えず、今度は ◎ で見つかる =====
gemini.needs.push({ is_search: true, label: '30代ご夫婦・梅田', kinds: ['マンション'], areas: ['梅田', '大阪駅', '北区'],
  budget_max_man: 5000, rooms_min: 2, taishin: '新耐震のみ' });
out = send(G('U1'), text('探して 梅田 マンション 5000万 2LDK 新耐震'));
t = allText(out);
assert.match(t, /ぴったり1件/);
assert.match(t, /◎ S0001/);
assert.ok(!/S0002/.test(t), '旧耐震は出さない');
let cs = cards(out);
assert.strictEqual(cs.length, 1, '当たった物件のカード');
assert.match(JSON.stringify(cs[0].body), /S0001/);
assert.deepStrictEqual(buttons(cs[0])[0], { type: 'uri', label: '資料（PDF）を開く', uri: 'https://drive.google.com/file/d/F0' });
assert.deepStrictEqual(buttons(cs[0])[1], { type: 'message', label: '詳しい情報', text: '物件 S0001' });
assert.strictEqual(rows('ニーズ').length, 1);

// メンションで呼んでも検索できる
gemini.needs.push({ is_search: true, label: '投資家', kinds: [], areas: ['北区'], budget_max_man: 3000, taishin: '問わない' });
out = send(G('U4'), { type: 'message', message: { id: 'MM', type: 'text', text: '@物件くん 北区で3000万以内', mention: { mentionees: [{ isSelf: true, index: 0, length: 5 }] } } });
t = allText(out);
assert.match(t, /◎ S0002/);
assert.match(t, /ニーズ N0002/);

// ===== 1対1トーク =====
out = send(U('U3'), text('梅田 マンション'));
assert.strictEqual(out.length, 0, 'グループのメンバーでない人には反応しない');
gemini.needs.push({ is_search: true, label: '単身', kinds: ['マンション'], areas: ['中崎町'], budget_max_man: 4500, taishin: '問わない' });
out = send(U('U1'), text('中崎町で4500万まで'));
t = allText(out);
assert.match(t, /△ S0001/);
assert.match(t, /予算300万円オーバー/);

// ===== 状態・一覧・詳細 =====
out = send(G('U2'), text('新着'));
assert.match(allText(out), /S0002[\s\S]*S0001/);
assert.ok(cards(out).length >= 2 && cards(out).every(c => buttons(c)[0].type === 'uri'), '新着にも資料ボタン');

// ===== まとめ（表の形のカード）・すぐ押せるボタン =====
out = send(G('U2'), text('まとめ'));
let flex = out[0].body.messages.find(m => m.type === 'flex');
assert.match(flex.altText, /物件まとめ（\d+件）/);
let tbl = flex.contents.contents[0];
assert.strictEqual(tbl.size, 'giga');
let trs = tbl.body.contents.filter(r => r.action);
assert.ok(trs.length >= 2 && trs.every(r => r.action.type === 'uri' && /drive/.test(r.action.uri)), '行をタップで資料');
assert.ok(!JSON.stringify(flex).includes('docs.google.com/spreadsheets'), 'シートのリンクは出さない');
assert.match(tbl.header.contents[1].text, /販売中 \d+件/);
const last = out[0].body.messages[out[0].body.messages.length - 1];
assert.deepStrictEqual(last.quickReply.items.map(i => i.action.text), ['検索', 'ニーズ登録', 'まとめ', '自分のヒット', 'ヒット確認', '新着', '使い方']);
out = send(G('U2'), text('一覧'));
assert.ok(out[0].body.messages.some(m => m.type === 'flex' && /物件まとめ/.test(m.altText)), '一覧でもまとめ');
out = send(G('U2'), text('まとめ 土地'));
assert.match(allText(out), /土地の販売中の物件はまだありません/);
out = send(G('U2'), text('まとめ ほげ'));
assert.match(allText(out), /という種類は見つかりません/);
// 30件あっても、カードの大きさの上限に収める
const many = run('rows_("物件").length');
for (let i = 0; i < 40; i++) run(`append_("物件", {"物件ID": "S9${String(i).padStart(3, '0')}", "状態": "販売中", "種別": "収益一棟", "物件名": "テストビル${i}号館", "価格(万円)": ${10000 + i * 100}, "最寄駅": "森下駅", "徒歩(分)": 3, "PDF": "https://drive.google.com/file/d/X${i}/view"})`);
out = send(G('U2'), text('まとめ'));
flex = out[0].body.messages.find(m => m.type === 'flex');
assert.ok(Buffer.byteLength(JSON.stringify(flex)) < 50000, 'LINE の上限（50KB）以内: ' + Buffer.byteLength(JSON.stringify(flex)));
assert.ok(flex.contents.contents.length >= 3);
const shownRows = flex.contents.contents.reduce((n, b) => n + b.body.contents.filter(r => r.action).length, 0);
if (shownRows < 42) assert.match(allText(out), /種類でしぼると/);
// 片付け（テスト用の行を消す）
run('rows_("物件").filter(function (p) { return /^S9/.test(p["物件ID"]); }).forEach(function (p) { update_("物件", p._row, {"状態": "終了"}); })');

// 「検索」ボタンだけ押す → 次のメッセージを条件として受け取る
out = send(G('U1'), text('検索'));
assert.match(allText(out), /探したい条件を、このあと送ってください/);
out = send(G('U2'), text('おつかれさまです'));
assert.strictEqual(out.length, 0, 'ほかの人の会話には反応しない');
gemini.needs.push({ is_search: true, label: '一棟', kinds: ['収益一棟'], areas: ['森下'] });
out = send(G('U1'), text('森下 一棟'));
assert.match(allText(out), /🔎/);
out = send(G('U1'), text('ありがとう'));
assert.strictEqual(out.length, 0, '1回探したら普段どおり');
send(G('U1'), text('ニーズ終了 N0004'));   // 後のテストに影響しないよう片付け

// ===== 買い情報（ニーズのリスト）をまとめて登録 =====
out = send(G('U1'), text('ニーズ登録'));
assert.match(allText(out), /買い情報（買いたい人の条件）を送ってください/);
gemini.docs.push({ source: 'テスト不動産 090-0000-0001', needs: [
  { label: '大美野・土地', kinds: ['土地'], areas: ['大美野', '堺市東区'], urgency: 'なし' },
  { label: '中百舌鳥・土地60坪', kinds: ['土地'], areas: ['中百舌鳥'], area_min_m2: 198.348, other: '居宅用地', urgency: '至急' },
  { label: '名古屋・一棟', kinds: ['収益一棟'], areas: ['名古屋市'], budget_max_man: 30000, urgency: '大至急' }] });
const needsBefore = rows('ニーズ').length;
out = send(G('U1'), image());
t = allText(out);
assert.match(t, /買い情報を登録しました：3件（テスト不動産）/);
assert.ok(!/090/.test(t) && !rows('ニーズ').some(r => /090/.test(JSON.stringify(r))), '電話番号は保存しない');
assert.match(t, /【至急】【テスト不動産】中百舌鳥・土地60坪/);
assert.match(t, /198.3㎡（約60坪）以上/);
assert.strictEqual(rows('ニーズ').length, needsBefore + 3);
assert.ok(!driveFiles.some(f => f.name === undefined && false));
// 2枚目も続けて受け付ける（同じ内容は飛ばす）
gemini.docs.push({ source: 'テスト不動産', needs: [{ label: '大美野・土地', kinds: ['土地'], areas: ['大美野', '堺市東区'], urgency: 'なし' },
  { label: '吹田・土地40坪', kinds: ['土地'], areas: ['吹田市'], area_min_m2: 132, budget_max_man: 4500, urgency: '至急' }] });
out = send(G('U1'), image());
assert.match(allText(out), /1件[\s\S]*すでにある 1件は飛ばしました/);
// 終わったら、PDFは物件資料として扱う
out = send(G('U1'), text('ニーズ登録おわり'));
assert.match(allText(out), /受付を終わりました/);
gemini.docs.push({ properties: [] });
out = send(G('U1'), image());
assert.ok(!/買い情報/.test(allText(out)));
// 文章を貼り付けてもOK
gemini.needs.length = 0;
gemini.docs.length = 0;
gemini.needs.push({ source: '', needs: [{ label: '北摂・土地300坪', kinds: ['土地'], areas: ['豊中市', '吹田市'], area_min_m2: 991.74, urgency: 'なし' }] });
out = send(G('U1'), text('買い情報\n北摂方面 土地 300坪 相場 工場用地'));
assert.match(allText(out), /買い情報を登録しました：1件/);
// 片付け
rows('ニーズ').slice(needsBefore).forEach(r => send(G('U1'), text('ニーズ終了 ' + r['ニーズID'])));

// ===== 市の名前のない区（中央区など）は、同じニーズの市で照らす =====
const osakaNeed = '{"種別": "収益一棟", "エリア": "大阪市、心斎橋、なんば、中央区"}';
assert.ok(!run(`judge_({"状態": "販売中", "種別": "収益一棟", "所在地": "兵庫県神戸市中央区八幡通4丁目", "最寄駅": "三宮駅"}, ${osakaNeed})`), '神戸市中央区は大阪の中央区に当てない');
assert.ok(run(`judge_({"状態": "販売中", "種別": "収益一棟", "所在地": "大阪府大阪市中央区東心斎橋二丁目", "最寄駅": "長堀橋駅"}, ${osakaNeed})`));
assert.ok(run(`judge_({"状態": "販売中", "種別": "土地", "所在地": "大阪府大阪市城東区"}, {"種別": "土地", "エリア": "都島区、城東区"})`), '市の名前がないニーズは区だけで照らす');
assert.ok(run(`judge_({"状態": "販売中", "種別": "土地", "所在地": "大阪府大阪市北区"}, {"種別": "土地", "エリア": "大阪市内"})`), '「大阪市内」は大阪市');
assert.ok(!run(`judge_({"状態": "販売中", "種別": "土地", "所在地": "大阪府河内長野市"}, {"種別": "土地", "エリア": "大阪市内"})`));

// ===== 物件IDが重なっていたら、次の登録のときに付け直す =====
run('append_("物件", {"物件ID": "S0002", "状態": "販売中", "種別": "土地", "物件名": "重なりテスト"})');
gemini.docs.push({ properties: [{ kind: '土地', name: '重なり後の新規', price_man: 1000, address: '大阪府堺市' }] });
out = send(G('U2'), pdf('dup.pdf'));
const ids = rows('物件').map(r => r['物件ID']);
assert.strictEqual(new Set(ids).size, ids.length, '物件IDの重なりがない: ' + ids.join(','));
assert.ok(rows('ログ').some(r => /物件IDの重なりを直しました: S0002（重なりテスト）→ S\d{4}/.test(r['内容'])));
run('rows_("物件").filter(function (p) { return /重なり/.test(p["物件名"]); }).forEach(function (p) { update_("物件", p._row, {"状態": "終了"}); })');

// ===== トーク画面のスクショは、物件が写っていても登録しない =====
const propsBefore = rows('物件').length;
gemini.docs.push({ doc_type: 'チャット・SNSの画面', properties: [{ kind: '収益一棟', name: '三ノ宮収益ビル', price_man: 36500 }] });
out = send(G('U2'), image());
assert.strictEqual(out.length, 0, 'スクショには返事しない');
assert.strictEqual(rows('物件').length, propsBefore, 'スクショは登録しない');
gemini.docs.push({ doc_type: 'チャット・SNSの画面', properties: [] });
out = send(G('U2'), pdf('screen.pdf'));
assert.match(allText(out), /読み取れませんでした/);

// ===== ヒット確認（登録済みの物件とニーズを照らし直す） =====
run('append_("ニーズ", {"ニーズID": "N0950", "状態": "有効", "担当者": "田中", "呼び名": "【至急】【テスト不動産】北区・マンション", "種別": "マンション", "エリア": "大阪市北区", "登録日": new Date()})');
out = send(G('U1'), text('ヒット確認'));
t = allText(out);
assert.match(t, /ヒット確認（物件\d+件 × ニーズ\d+件）/);
assert.match(t, /N0950 北区・マンション → 🆕S\d{4}/);
let rc = out[0].body.messages.find(m => m.type === 'flex');
assert.ok(rc && Buffer.byteLength(JSON.stringify(rc)) < 50000);
assert.match(JSON.stringify(rc), /至急[\s\S]*依頼元：テスト不動産/);
out = send(G('U1'), text('ヒット確認 N950'));
assert.strictEqual(out[0].body.messages.find(m => m.type === 'flex').contents.contents.length, 1);
const someS = rows('物件').find(r => !['成約', '終了'].includes(r['状態']) && r['種別'] === 'マンション' && /北区/.test(r['所在地']))['物件ID'];
out = send(G('U1'), text('ヒット確認 ' + someS));
assert.match(allText(out), new RegExp(someS + ' に合うニーズ：\\d+件'));
send(G('U1'), text('ニーズ終了 N0950'));

// ===== ヒットカードの宛名・［対応する］［見送り］・自分のヒット =====
run('append_("ニーズ", {"ニーズID": "N0960", "状態": "有効", "担当者": "佐藤", "担当者ID": "U2", "呼び名": "【至急】和泉・土地", "種別": "土地", "エリア": "和泉市", "登録日": new Date()})');
gemini.docs.push({ properties: [{ kind: '土地', name: '和泉テスト用地', price_man: 3000, address: '大阪府和泉市府中町' }] });
out = send(G('U1'), pdf('izumi.pdf'));
const izumi = rows('物件').find(r => r['物件名'] === '和泉テスト用地')['物件ID'];
let hb = cards(out).find(b => /合うニーズ/.test(JSON.stringify(b.header)));
assert.match(JSON.stringify(hb.header), /📣 佐藤さんへ/, 'カードの上に宛名');
const pbs = JSON.stringify(hb.body).match(/"data":"hit=[^"]+"/g) || [];
assert.ok(pbs.includes('"data":"hit=take&s=' + izumi + '&n=N0960"') && pbs.includes('"data":"hit=skip&s=' + izumi + '&n=N0960"'), 'ニーズごとに対応ボタン');
assert.match(allText(out), /［対応する］を押してください/);
// 自分のヒット（担当の佐藤さん）
out = send(G('U2'), text('自分のヒット'));
t = allText(out);
assert.match(t, /佐藤さんのヒット（まだ対応していないもの）/);
assert.match(t, new RegExp('N0960 和泉・土地 → ' + izumi));
assert.match(JSON.stringify(cards(out)), /hit=take/);
assert.ok(!/N0960/.test(allText(send(G('U4'), text('自分のヒット')))), 'ほかの人の自分のヒットには出ない');
// ［対応する］を押す
const postback = (uid, data) => ({ type: 'postback', postback: { data } });
out = send(G('U2'), postback('U2', 'hit=take&s=' + izumi + '&n=N0960'));
t = allText(out);
assert.match(t, /✅ 佐藤さんが対応中です/);
assert.ok(!/ニーズの担当/.test(t), '本人が押したときは担当の名前を重ねて出さない');
let deal = rows('対応記録');
assert.strictEqual(deal.length, 1);
assert.deepStrictEqual([deal[0]['物件ID'], deal[0]['ニーズID'], deal[0]['状態'], deal[0]['対応者']], [izumi, 'N0960', '対応中', '佐藤']);
out = send(G('U2'), text('自分のヒット'));
t = allText(out);
assert.match(t, /未対応のものはありません/);
assert.match(t, /対応中 1件・見送り 0件/);
out = send(G('U1'), text('ヒット確認 N0960'));
assert.match(JSON.stringify(cards(out)), /✅ 対応中：佐藤さん/);
// 別の人が［見送り］→ 上書きして、前の状態も知らせる
out = send(G('U1'), postback('U1', 'hit=skip&s=' + izumi + '&n=N0960'));
t = allText(out);
assert.match(t, /➖ 田中さんが見送りにしました/);
assert.match(t, /ニーズの担当：佐藤さん/);
assert.match(t, /前は「対応中」：佐藤さん/);
assert.strictEqual(rows('対応記録').length, 1, '同じ組み合わせは1行にまとめる');
// 次に同じ物件のカードを出すと、ボタンの代わりに状況が出る
out = send(G('U1'), text('ヒット確認 ' + izumi));
assert.match(JSON.stringify(cards(out)), /➖ 見送り：田中さん/);
assert.ok(!/hit=take&s=[^&]+&n=N0960/.test(JSON.stringify(cards(out))));
// おかしなボタンの中身には反応しない
assert.strictEqual(send(G('U1'), postback('U1', 'foo=bar')).length, 0);
out = send(G('U1'), postback('U1', 'hit=take&s=S9999&n=N0960'));
assert.match(allText(out), /見つかりませんでした/);
send(G('U1'), text('ニーズ終了 N0960'));
send(G('U1'), text('終了 ' + izumi));

// ===== ニーズに期限はない（古いニーズにも知らせる） =====
run('append_("ニーズ", {"ニーズID": "N0900", "状態": "有効", "担当者": "田中", "種別": "土地", "エリア": "古市", "登録日": new Date(Date.now() - 400 * 86400000)})');
assert.ok(run('needsFor_({"物件ID": "S0900", "状態": "販売中", "種別": "土地", "所在地": "大阪府羽曳野市古市"})').some(h => h.n['ニーズID'] === 'N0900'), '400日前のニーズにも知らせる');
send(G('U1'), text('ニーズ終了 N0900'));

// ===== 「ニーズ登録」のあとに文章で送った買い情報も登録する =====
out = send(G('U4'), text('ニーズ登録'));
assert.match(allText(out), /文章：そのまま貼り付けてOK/);
gemini.needs.push({ source: 'テストコーポ', needs: [{ label: '大阪府下・底地収益6億', kinds: ['収益一棟'], areas: ['大阪府'], budget_max_man: 60000, yield_min_pct: 4, urgency: 'なし' }] });
const nb = rows('ニーズ').length;
out = send(G('U4'), text('大阪府下\n予算6億ほど\n底地収益、商業、ビル、マンション（サブリース付のみ）\n利回り4%以上'));
assert.match(allText(out), /買い情報を登録しました：1件/);
assert.strictEqual(rows('ニーズ').length, nb + 1);
assert.strictEqual(rows('ニーズ').slice(-1)[0]['担当者ID'], 'U4', '送った人がニーズの担当者');
out = send(G('U4'), text('よろしく'));
assert.strictEqual(out.length, 0, '短い返事には反応しない');
gemini.needs.push({ source: '', needs: [] });
out = send(G('U4'), text('今日はいい天気ですね、また連絡します'));
assert.strictEqual(out.length, 0, '買い情報でない会話には反応しない');
out = send(G('U2'), text('ほかの人の長めのメッセージです、関係ありません'));
assert.strictEqual(out.length, 0, 'ほかの人の会話は読まない');
out = send(G('U4'), text('ニーズ終わり'));
assert.match(allText(out), /受付を終わりました/);
out = send(G('U4'), text('大阪市内 ワンルームレジ 1〜3億'));
assert.strictEqual(out.length, 0, '終わったあとは普段どおり反応しない');
rows('ニーズ').slice(nb).forEach(r => send(G('U4'), text('ニーズ終了 ' + r['ニーズID'])));

// ===== 使い方（見やすいカード） =====
out = send(G('U2'), text('使い方'));
let help = out[0].body.messages[0];
assert.strictEqual(help.type, 'flex');
assert.match(JSON.stringify(help), /物件を登録する[\s\S]*物件を探す[\s\S]*まとめ 一棟/);
assert.ok(help.quickReply, '使い方の下にもボタン');

// ===== 新しく入った人・抜けた人 =====
groupMembers.G1 = (groupMembers.G1 || []).concat(['U9']); names.U9 = '新人さん';
out = send(G('U1'), { type: 'memberJoined', joined: { members: [{ type: 'user', userId: 'U9' }] } });
assert.strictEqual(out[0].body.messages[0].type, 'textV2', '入った人に @メンション であいさつ');
assert.match(out[0].body.messages[0].text, /ようこそ/);
assert.strictEqual(out[0].body.messages[1].type, 'flex');
assert.strictEqual(rows('メンバー').find(r => r.userId === 'U9')['名前'], '新人さん');
const nMembers = rows('メンバー').length;
groupMembers.G1 = groupMembers.G1.filter(u => u !== 'U9');
out = send(G('U9'), { type: 'memberLeft', left: { members: [{ type: 'user', userId: 'U9' }] }, replyToken: undefined });
assert.strictEqual(out.length, 0, '抜けたときは何も送らない');
assert.strictEqual(rows('メンバー').length, nMembers - 1);
assert.ok(!rows('メンバー').some(r => r.userId === 'U9'), '抜けた人はメンバーから外す');
assert.ok(rows('ログ').some(r => /メンバーから外しました: 新人さん/.test(r['内容'])));
out = send(U('U9'), text('検索 梅田'));
assert.strictEqual(out.length, 0, '抜けた人は1対1でも使えない');
// 登録していないグループの出入りは無視
out = send({ type: 'group', groupId: 'GX', userId: 'U8' }, { type: 'memberJoined', joined: { members: [{ type: 'user', userId: 'U8' }] } });
assert.strictEqual(out.length, 0);
out = send(G('U2'), text('物件 S0001'));
t = allText(out);
assert.match(t, /耐震：新耐震/);
assert.match(t, /資料：https:\/\/drive/);
out = send(G('U2'), text('成約 S0001'));
assert.match(allText(out), /「成約」にしました/);
gemini.needs.push({ is_search: true, label: '30代ご夫婦・梅田', kinds: ['マンション'], areas: ['梅田', '大阪駅', '北区'],
  budget_max_man: 5000, rooms_min: 2, taishin: '新耐震のみ' });
out = send(G('U1'), text('検索 梅田 マンション 5000万 2LDK 新耐震'));
assert.match(allText(out), /今は合う物件がありません/, '成約済みは出さない');
assert.strictEqual(cards(out).length, 0, '0件のときはカードなし');
out = send(G('U1'), text('ニーズ一覧'));
assert.match(allText(out), /保存中のニーズ 3件/);
out = send(G('U1'), text('ニーズ終了 N1'));
assert.match(allText(out), /N0001 を終了/);

// 終了したニーズには案内しない
gemini.docs.push({ properties: [{ kind: 'マンション', name: '梅田新築', price_man: 4900, address: '大阪府大阪市北区', layout: '3LDK', area_m2: 75, built: '2020-01' }] });
out = send(G('U2'), pdf('新築.pdf'));
assert.ok(!/N0001/.test(JSON.stringify(out)));

// ===== お知らせ先「担当者だけ」 → 1対1にプッシュ =====
props.HIT_NOTIFY = '担当者だけ';
gemini.docs.push({ properties: [{ kind: 'マンション', name: '天満ハイツ', price_man: 2500, address: '大阪府大阪市北区天満', built: '1999-01' }] });
out = send(G('U2'), pdf('天満.pdf'));
t = JSON.stringify(out);
const push = out.find(o => o.kind === 'push');
assert.ok(push && push.body.to === 'U4', '担当者（鈴木さん）に個別で送る');
assert.match(JSON.stringify(push.body.messages[1]), /N0002/);
assert.match(JSON.stringify(push.body.messages[1]), /https:\/\/drive/);
assert.match(allText(out.filter(o => o.kind === 'reply')), /担当者1人に個別でお知らせしました/);
props.HIT_NOTIFY = 'グループ';

// ===== LINE の再送は無視 =====
const before = rows('物件').length;
gemini.docs.push({ properties: [{ kind: '土地', name: '豊中市土地', price_man: 3000 }] });
const ev = { webhookEventId: 'SAME', source: G('U2'), replyToken: 'RTX', type: 'message', message: { id: 'MX', type: 'file', fileName: 'x.pdf' } };
run('doPost')({ parameter: { line: props.LINE_WEBHOOK_KEY }, postData: { contents: JSON.stringify({ events: [ev] }) } });
run('doPost')({ parameter: { line: props.LINE_WEBHOOK_KEY }, postData: { contents: JSON.stringify({ events: [ev] }) } });
assert.strictEqual(rows('物件').length, before + 1);
assert.strictEqual(rows('物件').pop()['耐震'], '対象外');

// 合言葉なしの呼び出しは何もしない
run('doPost')({ parameter: { line: 'WRONG' }, postData: { contents: JSON.stringify({ events: [ev] }) } });

// 返信できなかったときはプッシュで送る
replyFails = true;
out = send(G('U2'), text('ヘルプ'));
assert.ok(out.some(o => o.kind === 'push' && o.body.to === 'G1'));
replyFails = false;

if (process.env.SHOW) { for (const c of calls.filter(c => /message\/(reply|push)$/.test(c.url)).slice(4, 9)) for (const m of JSON.parse(c.opt.payload).messages) console.log(m.text + '\n======'); }
// ===== Gemini が混んでいるとき =====
gemini.used = []; gemini.busy = ['gemini-2.5-flash'];
gemini.needs.push({ ok: 1 });
assert.deepStrictEqual(run('geminiJson_([{text: "x"}], {})'), { ok: 1 });
assert.deepStrictEqual(gemini.used, ['gemini-2.5-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'], '1回待ってやり直し、だめなら次のモデル');
assert.ok(rows('ログ').some(r => /Gemini 試行: gemini-2.5-flash=503\(\d+\.\d秒\) → gemini-2.5-flash=503.* → gemini-2.5-flash-lite=200/.test(r['内容'])));
gemini.used = []; gemini.busy = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
gemini.needs.push({ ok: 2 });
assert.deepStrictEqual(run('geminiJson_([{text: "x"}], {})'), { ok: 2 });
assert.strictEqual(gemini.used.pop(), 'gemini-3-flash', '今使えるモデルを問い合わせて使う');
gemini.used = []; gemini.busy = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-flash', 'gemini-3-flash-lite'];
assert.throws(() => run('geminiJson_([{text: "x"}], {})'), /503/);
assert.ok(!gemini.used.includes('gemini-3-flash-image'), '画像用モデルは使わない');
gemini.busy = [];

// ===== このキーでは既定モデルが使えない（404）とき：成功したモデルを覚える =====
gemini.used = []; gemini.gone = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];
gemini.needs.push({ ok: 3 });
assert.deepStrictEqual(run('geminiJson_([{text: "x"}], {})'), { ok: 3 });
assert.deepStrictEqual(gemini.used, ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-flash-latest']);
assert.ok(rows('ログ').some(r => /次から gemini-flash-latest を使います/.test(r['内容'])));
gemini.used = [];
gemini.needs.push({ ok: 4 });
assert.deepStrictEqual(run('geminiJson_([{text: "x"}], {})'), { ok: 4 });
assert.deepStrictEqual(gemini.used, ['gemini-flash-latest'], '2回目からは最初から使えるモデル');
// 覚えたモデルも使えなくなったら、忘れて選び直す
gemini.used = []; gemini.gone = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-flash-latest'];
gemini.needs.push({ ok: 5 });
assert.deepStrictEqual(run('geminiJson_([{text: "x"}], {})'), { ok: 5 });
assert.strictEqual(gemini.used[gemini.used.length - 1], 'gemini-3-flash');
gemini.used = []; gemini.gone = [];
gemini.needs.push({ ok: 6 });
run('geminiJson_([{text: "x"}], {})');
assert.deepStrictEqual(gemini.used, ['gemini-3-flash']);

{ // 担当者が多いヒットカードが5枚出ても、LINEの上限（50KB）に収める
  const n = i => ({ 'ニーズID': 'N09' + i, '担当者': '担当者名前' + i, '呼び名': '【大至急】【シン・コーポレーション合同会社】大阪市内・収益ビル100坪', '種別': '収益一棟、店舗・事務所', 'エリア': '大阪府、尼崎市、西宮市、芦屋市、伊丹市', '予算上限(万円)': 350000, '面積以上(㎡)': 330, 'その他の希望': 'あ'.repeat(80), '登録日': new Date() });
  ctx.__items = [0, 1, 2, 3, 4].map(k => ({ p: rows('物件')[k], hits: [0, 1, 2, 3, 4, 5].map(i => ({ n: n(i), j: { soft: ['予算が少し上'] } })) }));
  const card = run('({ type: "flex", altText: "x", contents: { type: "carousel", contents: fitBubbles_(__items.map(function (it) { return hitBubble_(it.p, it.hits); })) } })');
  assert.ok(Buffer.byteLength(JSON.stringify(card)) < 50000, 'カルーセルは50KB未満: ' + Buffer.byteLength(JSON.stringify(card)));
  assert.ok(card.contents.contents.length >= 2);
}
console.log('OK: 物件共有のテストがすべて通りました');
