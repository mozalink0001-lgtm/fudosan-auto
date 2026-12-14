/** スプレッドシートを「見出し名で読み書きする表」として扱う小さな道具。 */

function book_() {
  var id = prop_('SPREADSHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActive();
}

function sheet_(name) {
  var sh = book_().getSheetByName(name);
  if (!sh && name === CONFIG.SHEETS.DEALS) {
    // あとから足したシートは、初期設定をやり直さなくても自動で作る
    sh = book_().insertSheet(name);
    sh.getRange(1, 1, 1, CONFIG.HEADERS[name].length).setValues([CONFIG.HEADERS[name]]).setFontWeight('bold').setBackground('#e3efea');
    sh.setFrozenRows(1);
  }
  if (!sh) throw new Error('シート「' + name + '」がありません。メニューの初期設定を実行してください。');
  return sh;
}

function headers_(sh) {
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
}

/** 全行を {見出し: 値, _row: 行番号} の配列で返す。 */
function rows_(name) {
  var sh = sheet_(name);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var head = headers_(sh);
  var values = sh.getRange(2, 1, last - 1, head.length).getValues();
  return values.map(function (r, i) {
    var o = { _row: i + 2 };
    head.forEach(function (h, j) { o[h] = r[j]; });
    return o;
  });
}

function findRow_(name, key, value) {
  var all = rows_(name);
  for (var i = 0; i < all.length; i++) {
    if (String(all[i][key]) === String(value)) return all[i];
  }
  return null;
}

/** 指定した行の一部の列だけ書き換える。 */
function update_(name, rowNum, obj) {
  var sh = sheet_(name);
  var head = headers_(sh);
  Object.keys(obj).forEach(function (k) {
    var col = head.indexOf(k);
    if (col >= 0) sh.getRange(rowNum, col + 1).setValue(obj[k]);
  });
}

function append_(name, obj) {
  var sh = sheet_(name);
  var head = headers_(sh);
  sh.appendRow(head.map(function (h) { return obj[h] === undefined ? '' : obj[h]; }));
  return sh.getLastRow();
}

function nextId_(name, key, prefix) {
  var max = 0;
  rows_(name).forEach(function (r) {
    var n = parseInt(String(r[key]).replace(/\D/g, ''), 10);
    if (n > max) max = n;
  });
  return prefix + ('0000' + (max + 1)).slice(-4);
}
