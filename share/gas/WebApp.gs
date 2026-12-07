/**
 * ウェブアプリの入口（LINE の Webhook）。
 * GAS のウェブアプリはリクエストヘッダーを読めないため、LINE の署名検証の代わりに URL の合言葉（?line=…）で確認します。
 */

function doGet() {
  return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">稼働中</p>');
}

function doPost(e) {
  var p = (e && e.parameter) || {};
  if (p.line && p.line === prop_('LINE_WEBHOOK_KEY')) {
    var body = {};
    try { body = JSON.parse((e.postData && e.postData.contents) || '{}'); } catch (err) { body = {}; }
    handleLine_(body);
  }
  return ContentService.createTextOutput('{"ok":true}').setMimeType(ContentService.MimeType.JSON);
}
