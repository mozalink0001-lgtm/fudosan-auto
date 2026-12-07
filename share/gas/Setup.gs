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
  SpreadsheetApp.getUi().alert('初期設定が終わりました。\n\nGoogleドライブに「物件共有_資料PDF」フォルダを作りました。\n' +
    '次に、手順書のとおりウェブアプリとしてデプロイしてから「② 鍵を保存」に進んでください。');
}

function saveKeys() {
  var ui = SpreadsheetApp.getUi();
  var items = [
    ['LINE_TOKEN', 'LINE のチャネルアクセストークン（長期）'],
    ['GEMINI_API_KEY', 'Gemini の APIキー（Google AI Studio で作ったもの）'],
    ['WEBAPP_URL', 'ウェブアプリのURL（…/exec で終わるもの）']
  ];
  for (var i = 0; i < items.length; i++) {
    var k = items[i][0];
    var r = ui.prompt(items[i][1], (prop_(k) ? '保存済みです。変えるときだけ貼り付け、そのままなら空欄でOK' : '貼り付けてください'), ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK) return;
    var v = String(r.getResponseText() || '').trim();
    if (v) setProp_(k, v);
  }
  ui.alert('保存しました。「③ LINEに貼るURLと登録コードを表示」に進んでください。');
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
  SpreadsheetApp.getUi().alert(lineInfo_());
}

function resetJoinCode() {
  setProp_('JOIN_CODE', randomKey_(8));
  SpreadsheetApp.getUi().alert('新しい登録コード：登録 ' + prop_('JOIN_CODE') + '\n（登録済みのグループはそのまま使えます）');
}

function toggleNotify() {
  var next = (prop_('HIT_NOTIFY') || 'グループ') === 'グループ' ? '担当者だけ' : 'グループ';
  setProp_('HIT_NOTIFY', next);
  SpreadsheetApp.getUi().alert('「合いそうなニーズ」のお知らせ先を「' + next + '」にしました。\n' +
    (next === 'グループ' ? 'グループに流し、担当者を @メンション します。' :
      'グループには件数だけ出し、中身は担当者それぞれの1対1トークに送ります。\n（担当者が公式LINEを友だち追加している必要があります。1人1通、無料の通数を使います）'));
}

function selfCheck() {
  var r = [];
  function ok(label, cond, hint) { r.push((cond ? '✅ ' : '❌ ') + label + (cond || !hint ? '' : '：' + hint)); }
  ok('シート', !!book_().getSheetByName(CONFIG.SHEETS.PROPS), 'メニュー①を実行');
  ok('資料フォルダ', !!prop_('FOLDER_PDF'), 'メニュー①を実行');
  ok('ウェブアプリURL', !!webAppUrl_(), 'デプロイ → ウェブアプリ を実行し、URLを②で保存');
  var line = false;
  if (prop_('LINE_TOKEN')) line = lineFetch_(LINE_API + 'info').getResponseCode() === 200;
  ok('LINE', line, 'チャネルアクセストークン（長期）を確認');
  var gem = false, gemHint = 'APIキーを確認';
  if (prop_('GEMINI_API_KEY')) {
    try { gem = !!geminiJson_([{ text: '{"ok":true} を返してください' }], { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } }); }
    catch (e) { gemHint = String(e).slice(0, 120); }
  }
  ok('Gemini', gem, gemHint);
  ok('登録済みグループ', groups_().length > 0, 'グループに公式LINEを招待して「登録 ' + prop_('JOIN_CODE') + '」を送る');
  r.push('お知らせ先：' + (prop_('HIT_NOTIFY') || 'グループ') + '／使用モデル：' + (prop_('GEMINI_MODEL') || CONFIG.GEMINI_DEFAULT_MODEL));
  return r.join('\n');
}

function showCheck() {
  SpreadsheetApp.getUi().alert(selfCheck());
}
