/** メニュー・初期設定・鍵の保存・状態チェック。 */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('物件共有')
    .addItem('① 初期設定（シートとフォルダを作る）', 'setupAll')
    .addItem('② 鍵を保存（LINE・Gemini）', 'saveKeys')
    .addItem('③ LINEに貼るURLと登録コードを表示', 'showLineInfo')
    .addSeparator()
    .addItem('状態チェック', 'showCheck')
    .addItem('お知らせ先を切り替え（グループ／担当者だけ）', 'toggleNotify')
    .addItem('登録コードを作り直す', 'resetJoinCode')
    .addToUi();
}

function setupAll() {
  var ss = SpreadsheetApp.getActive();
  setProp_('SPREADSHEET_ID', ss.getId());
  Object.keys(CONFIG.HEADERS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      var head = CONFIG.HEADERS[name];
      sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#e3efea');
      sh.setFrozenRows(1);
    }
  });
  var col = function (sheet, h) { return CONFIG.HEADERS[sheet].indexOf(h) + 1; };
  var rule = function (list) { return SpreadsheetApp.newDataValidation().requireValueInList(list, true).build(); };
  var props = sheet_(CONFIG.SHEETS.PROPS);
  props.getRange(2, col('物件', '状態'), 2000, 1).setDataValidation(rule(CONFIG.STATUSES));
  props.getRange(2, col('物件', '種別'), 2000, 1).setDataValidation(rule(CONFIG.KINDS));
  props.getRange(2, col('物件', '耐震'), 2000, 1).setDataValidation(rule(['新耐震', '旧耐震', '要確認', '不明', '対象外']));
  var needs = sheet_(CONFIG.SHEETS.NEEDS);
  needs.getRange(2, col('ニーズ', '状態'), 2000, 1).setDataValidation(rule(['有効', '終了']));
  needs.getRange(2, col('ニーズ', '耐震'), 2000, 1).setDataValidation(rule(['新耐震のみ', '問わない']));
  ['シート1', 'Sheet1'].forEach(function (n) {
    var s = ss.getSheetByName(n);
    if (s && s.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s);
  });

  if (!prop_('FOLDER_PDF')) setProp_('FOLDER_PDF', DriveApp.createFolder('物件共有_資料PDF').getId());
  if (!prop_('LINE_WEBHOOK_KEY')) setProp_('LINE_WEBHOOK_KEY', randomKey_(24));
  if (!prop_('JOIN_CODE')) setProp_('JOIN_CODE', randomKey_(8));
  showBox_('初期設定が終わりました。\n\nGoogleドライブに「物件共有_資料PDF」フォルダを作りました。\n' +
    '次に、手順書のとおりウェブアプリとしてデプロイしてから「② 鍵を保存」に進んでください。');
}

/** 鍵の入力フォーム。開いている間に時間切れにならないよう、保存ボタンを押したときだけ処理する。 */
function saveKeys() {
  var f = function (k, label, ph) {
    return '<label>' + label + (prop_(k) ? ' <small>（保存済み。変えるときだけ入力）</small>' : '') + '<br>' +
      '<input name="' + k + '" placeholder="' + ph + '" autocomplete="off"></label>';
  };
  var html = '<style>body{font-family:sans-serif;font-size:14px}label{display:block;margin:10px 0}input{width:100%;padding:6px;box-sizing:border-box}' +
    'button{padding:8px 20px;margin-top:8px}#msg{margin-top:10px;color:#2e7d5b;white-space:pre-wrap}</style><form id="f">' +
    f('LINE_TOKEN', 'LINE のチャネルアクセストークン（長期）', '長い英数字') +
    f('GEMINI_API_KEY', 'Gemini の APIキー', 'AIza…') +
    f('WEBAPP_URL', 'ウェブアプリのURL', 'https://script.google.com/macros/s/…/exec') +
    '<button type="button" onclick="this.disabled=true;document.getElementById(\'msg\').textContent=\'保存中…\';' +
    'google.script.run.withSuccessHandler(function(m){document.getElementById(\'msg\').textContent=m;})' +
    '.withFailureHandler(function(e){document.getElementById(\'msg\').textContent=\'保存できませんでした：\'+e;})' +
    '.saveKeysFromForm(Object.fromEntries(new FormData(document.getElementById(\'f\'))))">保存</button></form><div id="msg"></div>';
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(520).setHeight(380), '鍵を保存');
}

function saveKeysFromForm(form) {
  var saved = [];
  ['LINE_TOKEN', 'GEMINI_API_KEY', 'WEBAPP_URL'].forEach(function (k) {
    var v = String((form || {})[k] || '').trim();
    if (v) { setProp_(k, v); saved.push(k); }
  });
  log_('鍵を保存: ' + (saved.join('・') || 'なし'));
  var missing = ['LINE_TOKEN', 'GEMINI_API_KEY', 'WEBAPP_URL'].filter(function (k) { return !prop_(k); });
  return '保存しました（' + (saved.length ? saved.length + '件' : '変更なし') + '）。' +
    (missing.length ? '\nまだ入っていないもの：' + missing.join('・') : '\n3つともそろいました。この画面を閉じて「③」に進んでください。');
}

/** メッセージを出す（閉じるのを待たないので、開いたままでも時間切れにならない）。 */
function showBox_(text, title) {
  var esc = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(
    '<pre style="font-family:sans-serif;font-size:14px;white-space:pre-wrap;user-select:text">' + esc + '</pre>').setWidth(560).setHeight(360),
    title || '物件共有');
}

function lineInfo_() {
  var url = webAppUrl_();
  return [
    '■ LINE Developers の「Webhook URL」に貼るURL',
    url ? url + '?line=' + prop_('LINE_WEBHOOK_KEY') : '（ウェブアプリのURLが未設定です。②で保存してください）',
    '',
    '■ グループに送る登録コード（グループに公式LINEを招待してから送る）',
    '登録 ' + prop_('JOIN_CODE'),
    '',
    '※URLと登録コードはグループ外の人に教えないでください'
  ].join('\n');
}

function showLineInfo() {
  showBox_(lineInfo_());
}

function resetJoinCode() {
  setProp_('JOIN_CODE', randomKey_(8));
  showBox_('新しい登録コード：登録 ' + prop_('JOIN_CODE') + '\n（登録済みのグループはそのまま使えます）');
}

function toggleNotify() {
  var next = (prop_('HIT_NOTIFY') || 'グループ') === 'グループ' ? '担当者だけ' : 'グループ';
  setProp_('HIT_NOTIFY', next);
  showBox_('「合いそうなニーズ」のお知らせ先を「' + next + '」にしました。\n' +
    (next === 'グループ' ? 'グループに流し、担当者を @メンション します。' :
      'グループには件数だけ出し、中身は担当者それぞれの1対1トークに送ります。\n（担当者が公式LINEを友だち追加している必要があります。1人1通、無料の通数を使います）'));
}

function selfCheck() {
  var r = [];
  var t0 = Date.now();
  function ok(label, cond, hint) {
    var line = (cond ? '✅ ' : '❌ ') + label + (cond || !hint ? '' : '：' + hint);
    r.push(line);
    log_('状態チェック ' + line + '（' + ((Date.now() - t0) / 1000).toFixed(1) + '秒）');
    t0 = Date.now();
  }
  log_('状態チェック 開始');
  ok('シート', !!book_().getSheetByName(CONFIG.SHEETS.PROPS), 'メニュー①を実行');
  ok('資料フォルダ', !!prop_('FOLDER_PDF'), 'メニュー①を実行');
  ok('ウェブアプリURL', !!webAppUrl_(), 'デプロイ → ウェブアプリ を実行し、URLを②で保存');
  var line = false;
  if (prop_('LINE_TOKEN')) line = lineFetch_(LINE_API + 'info').getResponseCode() === 200;
  ok('LINE', line, 'チャネルアクセストークン（長期）を確認');
  if (line) {
    var wr = lineFetch_(LINE_API + 'channel/webhook/endpoint');
    var w = wr.getResponseCode() === 200 ? JSON.parse(wr.getContentText()) : {};
    var expect = webAppUrl_() + '?line=' + prop_('LINE_WEBHOOK_KEY');
    ok('LINEのWebhook URL', w.endpoint === expect, w.endpoint ? '③で表示したURLと違います' : 'LINE Developers に③のURLを貼る');
    ok('LINEのWebhookの利用', !!w.active, 'LINE Developers の「Webhookの利用」をオン');
  }
  var gem = false, gemHint = 'APIキーを確認';
  if (prop_('GEMINI_API_KEY')) {
    try { gem = !!geminiJson_([{ text: '{"ok":true} を返してください' }], { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } }); }
    catch (e) { gemHint = String(e).slice(0, 120); }
  }
  ok('Gemini', gem, gemHint);
  ok('登録済みグループ', groups_().length > 0, 'グループに公式LINEを招待して「登録 ' + prop_('JOIN_CODE') + '」を送る');
  r.push('お知らせ先：' + (prop_('HIT_NOTIFY') || 'グループ') + '／使用モデル：' + (prop_('GEMINI_MODEL') || CONFIG.GEMINI_DEFAULT_MODEL));
  log_('状態チェック 終了');
  return r.join('\n');
}

function showCheck() {
  showBox_(selfCheck(), '状態チェック');
}
