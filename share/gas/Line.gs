/**
 * LINE（業者グループ用の公式アカウント）。
 * 返事はすべて「応答メッセージ（返信）」で送るので、無料プランの通数を使いません。
 * 登録したグループと、そのグループのメンバーとの1対1トークにだけ反応します。
 */

var LINE_API = 'https://api.line.me/v2/bot/';
var LINE_DATA_API = 'https://api-data.line.me/v2/bot/';

function lineFetch_(url, opt) {
  opt = opt || {};
  opt.headers = { Authorization: 'Bearer ' + prop_('LINE_TOKEN') };
  opt.muteHttpExceptions = true;
  return UrlFetchApp.fetch(url, opt);
}

function linePost_(path, body) {
  return lineFetch_(LINE_API + path, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body) });
}

/** 返信する。返信の期限切れなどで送れなかったときだけプッシュで送る（通数を使う）。 */
function answer_(ev, messages) {
  messages = [].concat(messages).filter(Boolean).slice(0, 5);
  if (!messages.length) return;
  var i = messages.length - 1;   // 最後の吹き出しの下に、すぐ押せるボタンを出す
  if (!messages[i].quickReply) messages[i] = Object.assign({}, messages[i], { quickReply: quickReply_() });
  var res = linePost_('message/reply', { replyToken: ev.replyToken, messages: messages });
  if (res.getResponseCode() === 200) return;
  log_('返信できずプッシュで送信: ' + res.getResponseCode() + ' ' + String(res.getContentText()).slice(0, 200));
  linePost_('message/push', { to: talkId_(ev.source), messages: messages });
}

/** 返事の下に出すボタン（押すとその言葉を送ったのと同じ）。 */
function quickReply_() {
  return { items: ['検索', 'ニーズ登録', 'まとめ', '自分のヒット', 'ヒット確認', '新着', '使い方'].map(function (w) {
    return { type: 'action', action: { type: 'message', label: w, text: w } };
  }) };
}

function txt_(text) {
  return { type: 'text', text: String(text).slice(0, 4900) };
}

/** 担当者にメンション（@名前）を付けたメッセージ。グループでのみ使える。 */
function mentionTxt_(text, userIds) {
  var sub = {}, head = '';
  userIds.forEach(function (u, i) {
    if (!u) return;
    sub['u' + i] = { type: 'mention', mentionee: { type: 'user', userId: u } };
    head += '{u' + i + '} ';
  });
  if (!head) return txt_(text);
  return { type: 'textV2', text: (head + '\n' + text).slice(0, 4900), substitution: sub };
}

function talkId_(src) {
  return src.groupId || src.roomId || src.userId;
}

// ---------------- 受付 ----------------

function handleLine_(body) {
  (body.events || []).forEach(function (ev) {
    HIT_STATES_ = null;
    try {
      if (seen_(ev)) return;
      handleLineEvent_(ev);
    } catch (e) {
      log_('LINE処理エラー: ' + e + (e && e.stack ? '\n' + String(e.stack).slice(0, 300) : ''));
      if (ev.replyToken) answer_(ev, txt_('⚠ うまく処理できませんでした。少し時間をおいてもう一度送ってください。\n（' + String(e).slice(0, 120) + '）'));
    }
  });
}

/** LINE の再送で同じ処理を2回しないように。 */
function seen_(ev) {
  var id = ev.webhookEventId || (ev.message && ev.message.id);
  if (!id) return false;
  var cache = CacheService.getScriptCache();
  if (cache.get('ev_' + id)) return true;
  cache.put('ev_' + id, '1', 21600);
  return false;
}

function groups_() {
  try { return JSON.parse(prop_('GROUP_IDS') || '[]'); } catch (e) { return []; }
}

function handleLineEvent_(ev) {
  var src = ev.source || {};
  if (ev.type === 'memberLeft') return memberLeft_(ev);   // 抜けた人（返信はしない）
  if (!ev.replyToken) return;

  if (ev.type === 'join') {
    if (groups_().indexOf(talkId_(src)) >= 0) return answer_(ev, helpCard_());
    return answer_(ev, txt_('招待ありがとうございます。\nこのグループで物件共有を使うには、管理者から聞いた「登録 ○○○○」をこのグループに送ってください。'));
  }
  if (ev.type === 'memberJoined') return memberJoined_(ev);
  if (ev.type === 'postback') {   // カードの［対応する］［見送り］
    if (!allowed_(src)) return;
    var pb = hitAction_(ev);
    return pb ? answer_(ev, pb) : undefined;
  }
  if (ev.type !== 'message') return;
  var msg = ev.message || {};
  var text = msg.type === 'text' ? normalize_(msg.text) : '';

  // 登録（グループでも1対1でも）
  var reg = text.match(/^登録\s*([A-Za-z0-9]{6,})$/);
  if (reg) {
    if (reg[1] !== prop_('JOIN_CODE')) return;
    if (src.type === 'user') addMember_(src.userId, '登録コード');
    else {
      var gs = groups_();
      if (gs.indexOf(talkId_(src)) < 0) gs.push(talkId_(src));
      setProp_('GROUP_IDS', JSON.stringify(gs));
      if (src.userId) addMember_(src.userId, 'グループ');
    }
    return answer_(ev, [txt_('登録しました ✅'), helpCard_()]);
  }
  if (!allowed_(src)) return;   // 登録していないトークには反応しない

  var inGroup = src.type !== 'user';
  var listMode = src.userId && (msg.type === 'file' || msg.type === 'image') && CacheService.getScriptCache().get(listKey_(src));
  if (listMode) {
    if (msg.type === 'file' && !/\.pdf$/i.test(String(msg.fileName || ''))) return;
    CacheService.getScriptCache().put(listKey_(src), '1', 600);   // 続けて何枚でも送れるように延長
    return answer_(ev, registerNeedList_(ev, null));
  }
  if (msg.type === 'file') {
    if (!/\.pdf$/i.test(String(msg.fileName || ''))) return;
    return answer_(ev, registerDoc_(ev, 'PDF'));
  }
  if (msg.type === 'image') {
    // グループの写真は物件資料とは限らないので、資料でなければ何も返さない
    return answer_(ev, registerDoc_(ev, '画像'));
  }
  if (msg.type !== 'text') return;

  var mentioned = ((msg.mention && msg.mention.mentionees) || []).some(function (m) { return m.isSelf; });
  if (mentioned) text = text.replace(/@\S+\s*/g, '').trim();
  var res = command_(ev, text);
  if (res) return answer_(ev, res);

  var nl = text.match(/^(?:ニーズ登録|ニーズ|買い情報|買付情報|ニーズまとめて登録)(おわり|終わり|終了|おしまい)?[\s:：、]*([\s\S]*)$/);
  if (nl && !nl[1] && !/^(?:ニーズ登録|買い情報|買付情報|ニーズまとめて登録)/.test(text)) nl = null;   // 「ニーズ」だけ・「ニーズ一覧」などは別の命令
  if (nl && src.userId) {
    var cache = CacheService.getScriptCache();
    if (nl[1]) { cache.remove(listKey_(src)); return answer_(ev, txt_('買い情報の受付を終わりました。これからのPDF・写真は、物件資料として登録します。')); }
    if (nl[2].trim().length >= 10) return answer_(ev, registerNeedList_(ev, nl[2]));
    cache.put(listKey_(src), '1', 600);
    return answer_(ev, txt_('📝 買い情報（買いたい人の条件）を送ってください。\n・文章：そのまま貼り付けてOK（1通に何件書いてあってもOK）\n・写真・PDF：表の1行ずつをニーズとして登録します\n何通続けて送ってもOKです。\n\n※この10分間、あなたが送る文章・PDF・写真は買い情報として読みます。\n終わるときは「ニーズ登録おわり」'));
  }
  var s = text.match(/^(?:検索|探して|さがして|条件)[\s:：、]*([\s\S]*)$/);
  if (s && s[1].trim().length < 2 && src.userId) {
    // 「検索」ボタンだけ押されたら、その人の次のメッセージを条件として受け取る
    CacheService.getScriptCache().put(waitKey_(src), '1', 600);
    return answer_(ev, txt_('🔎 探したい条件を、このあと送ってください（10分以内）。\nお客さんのLINEを貼り付けてもOKです。\n例：名古屋市東区 一棟 1億5000万以内 新耐震'));
  }
  if (s) { CacheService.getScriptCache().remove(waitKey_(src)); return answer_(ev, search_(ev, s[1])); }
  // 「ニーズ登録」のあとに文章で送られた買い情報
  if (src.userId && CacheService.getScriptCache().get(listKey_(src))) {
    if (/^(おわり|終わり|終了|以上)$/.test(text)) {
      CacheService.getScriptCache().remove(listKey_(src));
      return answer_(ev, txt_('買い情報の受付を終わりました。'));
    }
    if (text.length < 10) return;   // 「ありがとう」などの短い返事には反応しない
    CacheService.getScriptCache().put(listKey_(src), '1', 600);
    var r = registerNeedList_(ev, text);
    if (r) return answer_(ev, r);
    return;
  }
  if (src.userId && CacheService.getScriptCache().get(waitKey_(src))) {
    CacheService.getScriptCache().remove(waitKey_(src));
    return answer_(ev, search_(ev, text));
  }
  if (mentioned || !inGroup) return answer_(ev, search_(ev, text));
  // グループのふつうの会話には反応しない
}

function listKey_(src) {
  return 'needlist_' + talkId_(src) + '_' + (src.userId || '');
}

/** 買い情報のリスト（写真・PDF・文章）から、ニーズをまとめて登録する。 */
function registerNeedList_(ev, text) {
  var blob = null;
  if (text === null) {
    var res = lineFetch_(LINE_DATA_API + 'message/' + ev.message.id + '/content');
    if (res.getResponseCode() !== 200) return txt_('⚠ ファイルを受け取れませんでした。もう一度送ってください。');
    blob = res.getBlob();
    if (blob.getBytes().length > 15 * 1024 * 1024) return txt_('⚠ ファイルが大きすぎます（15MBまで）。');
    if (ev.message.type === 'file') blob.setContentType('application/pdf');
  }
  var list = readNeedList_(blob, text);
  if (!list.needs.length && text && ev.message.type === 'text' && !/^(?:ニーズ登録|買い情報|買付情報)/.test(String(ev.message.text || '').trim())) return null;   // 買い情報ではない普通の会話
  if (!list.needs.length) return txt_('買い情報を読み取れませんでした。表がはっきり写るように撮って、もう一度送ってください。');

  var who = nameOf_(ev.source);
  var head = list.source ? '【' + list.source + '】' : '';
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var added = [], skipped = 0;
  try {
    var all = rows_(CONFIG.SHEETS.NEEDS);
    var max = 0, have = {};
    all.forEach(function (r) {
      max = Math.max(max, parseInt(String(r['ニーズID']).replace(/\D/g, ''), 10) || 0);
      if (String(r['状態']) === '有効') have[r['呼び名'] + '|' + needSummary_(r)] = true;
    });
    list.needs.forEach(function (n) {
      n.label = (/至急/.test(n.urgency || '') ? '【' + n.urgency + '】' : '') + head + String(n.label || '');
      var row = needRow_(n, { '担当者': who, '担当者ID': ev.source.userId || '', '登録日': now_() });
      var k = row['呼び名'] + '|' + needSummary_(row);
      if (have[k]) { skipped++; return; }
      have[k] = true;
      row['ニーズID'] = 'N' + ('0000' + (++max)).slice(-4);
      append_(CONFIG.SHEETS.NEEDS, row);
      added.push(row);
    });
  } finally {
    SpreadsheetApp.flush();   // 書いた内容を確定してから鍵を外す（同時に届いた別の登録が古い番号を使わないように）
    lock.releaseLock();
  }

  // 今ある物件で合いそうなもの
  var props = rows_(CONFIG.SHEETS.PROPS), hitLines = [];
  added.forEach(function (n) {
    var hs = [];
    props.forEach(function (p) { var j = judge_(p, n); if (j) hs.push({ p: p, j: j }); });
    if (!hs.length) return;
    hs.sort(function (a, b) { return a.j.soft.length - b.j.soft.length; });
    hitLines.push(n['ニーズID'] + ' → ' + hs.slice(0, 3).map(function (h) {
      return (h.j.soft.length ? '△' : '◎') + h.p['物件ID'] + ' ' + (h.p['物件名'] || h.p['種別']);
    }).join('、'));
  });

  var t = '📝 買い情報を登録しました：' + added.length + '件' + (list.source ? '（' + list.source + '）' : '') +
    (skipped ? '\n（同じ内容がすでにある ' + skipped + '件は飛ばしました）' : '') + '\n\n' +
    added.map(function (n) { return n['ニーズID'] + ' ' + n['呼び名'] + '\n　' + needSummary_(n); }).join('\n') +
    '\n\n' + (hitLines.length ? '💡 今ある物件で合いそうなもの\n' + hitLines.join('\n') + '\n「物件 S0001」で詳しく見られます。\n\n' : '') +
    '今後この条件に合う物件が登録されたら、@' + (who || '登録した人') + ' さんにお知らせします。\n' +
    '※リストに書かれた担当者名・電話番号・メールは保存していません。読み間違いはシート「ニーズ」で直せます。';
  return splitTxt_(t);
}

/** 長い文章は、行の切れ目で吹き出しを分ける（LINEの1通の上限に収める）。 */
function splitTxt_(t) {
  var out = [], cur = '';
  String(t).split('\n').forEach(function (line) {
    if (cur && (cur + '\n' + line).length > 4500) { out.push(cur); cur = line; }
    else cur = cur ? cur + '\n' + line : line;
  });
  if (cur) out.push(cur);
  return out.slice(0, 4).map(txt_);
}

function waitKey_(src) {
  return 'wait_' + talkId_(src) + '_' + (src.userId || '');
}

function normalize_(t) {
  return String(t || '').replace(/[０-９Ａ-Ｚａ-ｚ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/　/g, ' ').trim();
}

function allowed_(src) {
  if (src.type === 'group' || src.type === 'room') {
    if (groups_().indexOf(talkId_(src)) < 0) return false;
    if (src.userId && !findRow_(CONFIG.SHEETS.MEMBERS, 'userId', src.userId)) addMember_(src.userId, 'グループ');
    return true;
  }
  if (!src.userId) return false;
  if (findRow_(CONFIG.SHEETS.MEMBERS, 'userId', src.userId)) return true;
  // 登録グループのメンバーなら1対1でも使える
  var ok = groups_().some(function (g) {
    return lineFetch_(LINE_API + 'group/' + g + '/member/' + src.userId).getResponseCode() === 200;
  });
  if (ok) addMember_(src.userId, 'グループ');
  return ok;
}

function addMember_(uid, from) {
  if (!uid || findRow_(CONFIG.SHEETS.MEMBERS, 'userId', uid)) return;
  append_(CONFIG.SHEETS.MEMBERS, { userId: uid, '名前': '', '登録元': from, '登録日': now_() });
}

// ---------------- グループに入った人・抜けた人 ----------------

/** 新しく入った人をメンバーに加えて、あいさつと使い方を返す（返信なので無料）。 */
function memberJoined_(ev) {
  var src = ev.source || {};
  if (groups_().indexOf(talkId_(src)) < 0) return;
  var ids = ((ev.joined && ev.joined.members) || []).filter(function (m) { return m.type === 'user' && m.userId; })
    .map(function (m) { return m.userId; });
  if (!ids.length) return;
  ids.forEach(function (u) {
    addMember_(u, 'グループ');
    nameOf_({ type: src.type, groupId: src.groupId, roomId: src.roomId, userId: u });
  });
  return answer_(ev, [mentionTxt_('ようこそ！🏠\nこのグループでは、売買物件の資料を共有して、条件で探せます。\n使い方は下のカードを見てください。', ids.slice(0, 20)), helpCard_()]);
}

/** グループを抜けた人は、メンバーから外す（ほかの登録グループにまだいる人は残す）。 */
function memberLeft_(ev) {
  var src = ev.source || {};
  if (groups_().indexOf(talkId_(src)) < 0) return;
  ((ev.left && ev.left.members) || []).forEach(function (m) {
    if (!m.userId) return;
    var still = groups_().some(function (g) {
      return g !== talkId_(src) && lineFetch_(LINE_API + 'group/' + g + '/member/' + m.userId).getResponseCode() === 200;
    });
    if (still) return;
    var row = findRow_(CONFIG.SHEETS.MEMBERS, 'userId', m.userId);
    if (!row) return;
    sheet_(CONFIG.SHEETS.MEMBERS).deleteRow(row._row);
    log_('グループを抜けたのでメンバーから外しました: ' + (row['名前'] || '(名前なし)'));
  });
}

/** 送った人の表示名（シート「メンバー」に覚えておく）。 */
function nameOf_(src) {
  if (!src.userId) return '';
  var m = findRow_(CONFIG.SHEETS.MEMBERS, 'userId', src.userId);
  if (m && m['名前']) return String(m['名前']);
  var url = src.groupId ? LINE_API + 'group/' + src.groupId + '/member/' + src.userId
    : src.roomId ? LINE_API + 'room/' + src.roomId + '/member/' + src.userId
    : LINE_API + 'profile/' + src.userId;
  var res = lineFetch_(url), name = '';
  if (res.getResponseCode() === 200) name = JSON.parse(res.getContentText()).displayName || '';
  if (name && m) update_(CONFIG.SHEETS.MEMBERS, m._row, { '名前': name });
  return name;
}

// ---------------- 物件の登録（PDF・画像） ----------------

function registerDoc_(ev, label) {
  var res = lineFetch_(LINE_DATA_API + 'message/' + ev.message.id + '/content');
  if (res.getResponseCode() !== 200) {
    return label === 'PDF' ? txt_('⚠ ' + label + 'を受け取れませんでした（保存期間切れの可能性）。もう一度送ってください。') : null;
  }
  var blob = res.getBlob();
  if (blob.getBytes().length > 15 * 1024 * 1024) return txt_('⚠ ファイルが大きすぎます（15MBまで）。ページを分けて送ってください。');
  if (label === 'PDF') blob.setContentType('application/pdf');
  var found = readPropertyDoc_(blob);
  if (!found.length) {
    return label === 'PDF' ? txt_('このPDFから物件情報を読み取れませんでした。物件資料（マイソク）か確認してください。') : null;
  }

  var who = nameOf_(ev.source);
  var name = ev.message.fileName || ('資料_' + fmt_(now_(), 'yyyyMMdd_HHmmss') + '.jpg');
  var file = DriveApp.getFolderById(prop_('FOLDER_PDF')).createFile(blob.setName(name));
  if (flag_('PDF_LINK_SHARE', true)) {
    try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { log_('共有設定できず: ' + e); }
  }

  var out = [], hitMsgs = [];
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var saved = [];
  try {
    fixDupIds_();
    found.slice(0, 5).forEach(function (p) {
      var id = nextId_(CONFIG.SHEETS.PROPS, '物件ID', 'S');
      var row = propertyRow_(p, { '物件ID': id, 'PDF': file.getUrl(), '登録者': who, '登録日': now_(), '更新日': now_() });
      var dup = similarProp_(row);
      append_(CONFIG.SHEETS.PROPS, row);
      saved.push({ row: findRow_(CONFIG.SHEETS.PROPS, '物件ID', id), dup: dup });
    });
  } finally {
    SpreadsheetApp.flush();   // 書いた内容を確定してから鍵を外す（同時に届いた別の登録が古い番号を使わないように）
    lock.releaseLock();
  }

  saved.forEach(function (s) {
    var p = s.row;
    var t = '📥 登録しました\n' + propLine_(p) +
      (p['元付業者'] ? '\n元付：' + p['元付業者'] : '') +
      (p['読み取りメモ'] ? '\n（読み取り注意：' + String(p['読み取りメモ']).slice(0, 80) + '）' : '') +
      (s.dup ? '\n⚠ 似た物件が登録済みです：' + s.dup + '（同じなら「終了 ' + p['物件ID'] + '」）' : '') +
      '\n違うところは「修正 ' + p['物件ID'] + ' 価格 4180」のように送ってください';
    out.push(t);
    var hits = s.dup ? [] : needsFor_(p);   // 同じ物件の重ね登録では案内しない
    if (hits.length) hitMsgs.push({ p: p, hits: hits });
  });
  var msgs = [txt_(out.join('\n\n'))];
  return msgs.concat(hitMsgs.length ? hitMessages_(hitMsgs, ev.source) : []).slice(0, 5);
}

/** 物件IDが重なっていたら、後の行に新しい番号を付け直す（以前の版で同時に登録したときの重なりを直す）。 */
function fixDupIds_() {
  var all = rows_(CONFIG.SHEETS.PROPS), seen = {}, max = 0, fixed = [];
  all.forEach(function (p) { max = Math.max(max, idNum_(p['物件ID'])); });
  all.forEach(function (p) {
    var id = String(p['物件ID']);
    if (!seen[id]) { seen[id] = true; return; }
    var nid = 'S' + ('0000' + (++max)).slice(-4);
    update_(CONFIG.SHEETS.PROPS, p._row, { '物件ID': nid });
    fixed.push(id + '（' + (p['物件名'] || '') + '）→ ' + nid);
  });
  if (fixed.length) log_('物件IDの重なりを直しました: ' + fixed.join('、'));
  return fixed;
}

/** 同じ物件がすでにあるか（他社から同じ物件が回ってくることがあるため）。 */
function similarProp_(row) {
  var same = rows_(CONFIG.SHEETS.PROPS).filter(function (p) {
    if (['成約', '終了'].indexOf(String(p['状態'])) >= 0 || p['種別'] !== row['種別']) return false;
    var nameSame = row['物件名'] && String(p['物件名']).replace(/\s/g, '') === String(row['物件名']).replace(/\s/g, '');
    var areaClose = Math.abs((mainArea_(p) || -99) - (mainArea_(row) || 99)) < 1;
    var addrSame = row['所在地'] && String(p['所在地']) === String(row['所在地']);
    return (nameSame && (areaClose || !mainArea_(row))) || (addrSame && areaClose);
  });
  return same.map(function (p) { return p['物件ID']; }).join('・');
}

/** 新しい物件に合うニーズのお知らせ（@メンション ＋ 物件とニーズのカード）。 */
function hitMessages_(items, src) {
  var users = [];
  items.forEach(function (it) {
    it.hits.forEach(function (h) {
      var n = h.n;
      if (n['担当者ID'] && users.indexOf(String(n['担当者ID'])) < 0) users.push(String(n['担当者ID']));
      var ids = list_(n['ヒット物件']);
      if (ids.indexOf(it.p['物件ID']) < 0) ids.push(it.p['物件ID']);
      update_(CONFIG.SHEETS.NEEDS, n._row, { '最終ヒット': now_(), 'ヒット物件': ids.slice(-20).join('、') });
    });
  });
  var card = { type: 'flex', altText: '💡 新しい物件に合うニーズがあります',
    contents: { type: 'carousel', contents: fitBubbles_(items.slice(0, 10).map(function (it) { return hitBubble_(it.p, it.hits); })) } };

  if ((prop_('HIT_NOTIFY') || 'グループ') === '担当者だけ') {
    // 担当者それぞれの1対1トークに送る（プッシュなので通数を使う。公式LINEを友だち追加している人のみ届く）
    var sent = 0;
    users.forEach(function (u) {
      var mine = items.map(function (it) {
        return { p: it.p, hits: it.hits.filter(function (h) { return String(h.n['担当者ID']) === u; }) };
      }).filter(function (it) { return it.hits.length; });
      var c = { type: 'flex', altText: card.altText, contents: { type: 'carousel', contents: fitBubbles_(mine.map(function (it) { return hitBubble_(it.p, it.hits); })) } };
      var r = linePost_('message/push', { to: u, messages: [txt_('💡 新しい物件が、あなたのニーズに合いそうです'), c] });
      if (r.getResponseCode() === 200) sent++;
      else log_('担当者へのお知らせ失敗（友だち未追加の可能性）: ' + r.getResponseCode());
    });
    return [txt_('💡 新しい物件に合うニーズがあり、担当者' + sent + '人に個別でお知らせしました。')];
  }
  var text = '💡 新しい物件に合うニーズがあります\n' + items.map(function (it) {
    return '・' + it.p['物件ID'] + ' ' + (it.p['物件名'] || it.p['種別']) + ' → ' + it.hits.length + '件（' +
      it.hits.slice(0, 5).map(function (h) { return h.n['ニーズID']; }).join('、') + (it.hits.length > 5 ? '…' : '') + '）';
  }).join('\n') + '\n↓ 中身はカードで見られます。動くときはカードの［対応する］を押してください';
  return [src.type !== 'user' ? mentionTxt_(text, users.slice(0, 10)) : txt_(text), card];
}

/** LINEに送るときの大きさ（バイト数。日本語は1文字3バイト）。 */
function jsonBytes_(o) {
  return unescape(encodeURIComponent(JSON.stringify(o))).length;
}

/** カルーセルの大きさの上限（50KB）に収まる分だけ残す。 */
function fitBubbles_(bubbles) {
  var out = [], size = 0;
  bubbles.forEach(function (b) {
    var len = jsonBytes_(b);
    if (out.length && size + len > 45000) return;
    size += len;
    out.push(b);
  });
  return out;
}

/** 呼び名の【至急】【会社名】を分ける。 */
function splitLabel_(label) {
  var tags = [], rest = String(label || '').replace(/【([^】]*)】/g, function (_, t) { tags.push(t); return ''; }).trim();
  return { urgent: tags.filter(function (t) { return /至急/.test(t); })[0] || '',
           source: tags.filter(function (t) { return !/至急/.test(t); }).join('・'), title: rest || '(呼び名なし)' };
}

/** ニーズの条件を「項目：中身」の組にする。 */
function needRows_(n) {
  var rows = [];
  var add = function (k, v) { if (v !== '' && v !== null && v !== undefined && String(v) !== '') rows.push([k, String(v)]); };
  add('種別', n['種別']);
  var areas = list_(n['エリア']);
  add('エリア', areas.slice(0, 4).join('・') + (areas.length > 4 ? ' ほか' : ''));
  var lo = Number(n['予算下限(万円)']), hi = Number(n['予算上限(万円)']);
  if (lo || hi) add('予算', (lo ? manYen_(lo) : '') + '〜' + (hi ? manYen_(hi) : ''));
  var m2 = Number(n['面積以上(㎡)']);
  if (m2) add('面積', (Math.round(m2 * 10) / 10) + '㎡' + (m2 >= 100 ? '（約' + Math.round(m2 / 3.3058) + '坪）' : '') + '以上');
  if (n['部屋数以上']) add('部屋', n['部屋数以上'] + '部屋以上');
  if (n['徒歩以内(分)']) add('徒歩', n['徒歩以内(分)'] + '分以内');
  if (n['築年以降']) add('築年', n['築年以降'] + '年以降');
  if (String(n['耐震']) === '新耐震のみ') add('耐震', '新耐震のみ');
  if (n['利回り以上(%)']) add('利回り', n['利回り以上(%)'] + '%以上');
  add('その他', n['その他の希望']);
  return rows;
}

function hitBubble_(p, hits) {
  var GREEN = '#2e7d5b', RED = '#c0392b';
  var t = function (text, o) { return Object.assign({ type: 'text', text: String(text || '－'), size: 'sm', wrap: true, color: '#333333' }, o || {}); };
  var lines = propLine_(p).split('\n');
  var propBox = { type: 'box', layout: 'vertical', spacing: 'xs', paddingAll: '12px', cornerRadius: '8px', backgroundColor: '#f1f5f3', contents: [
    t('新しい物件', { size: 'xxs', color: GREEN, weight: 'bold' }),
    t(lines[0], { weight: 'bold', size: 'md', color: '#14231c' })].concat(lines.slice(1).map(function (l) { return t(l, { color: '#555555' }); })) };

  var needBoxes = [];
  hits.slice(0, 5).forEach(function (h, i) {
    var n = h.n, lb = splitLabel_(n['呼び名']);
    var top = [t(n['ニーズID'], { size: 'xs', color: '#888888', flex: 0 })];
    if (lb.urgent) top.push({ type: 'box', layout: 'vertical', flex: 0, paddingStart: '6px', paddingEnd: '6px', cornerRadius: '4px', backgroundColor: RED,
      contents: [t(lb.urgent, { size: 'xxs', color: '#ffffff', weight: 'bold' })] });
    top.push(t(h.j.soft.length ? '△ 少し外れ' : '◎ ぴったり', { size: 'xs', color: h.j.soft.length ? '#b9770e' : GREEN, weight: 'bold', align: 'end' }));
    var c = [{ type: 'box', layout: 'horizontal', spacing: 'sm', contents: top },
      t(lb.title, { weight: 'bold', size: 'md', color: '#14231c' })];
    if (lb.source) c.push(t('依頼元：' + lb.source, { size: 'xs', color: '#666666' }));
    needRows_(n).forEach(function (r) {
      c.push({ type: 'box', layout: 'baseline', spacing: 'sm', contents: [
        t(r[0], { size: 'xs', color: '#888888', flex: 2 }), t(r[1], { size: 'xs', flex: 7 })] });
    });
    if (h.j.soft.length) c.push(t('△ ' + h.j.soft.join('／'), { size: 'xs', color: RED }));
    c.push(t('担当：' + (n['担当者'] || '?') + 'さん・' + fmt_(asDate_(n['登録日']), 'M/d') + '登録', { size: 'xxs', color: '#999999' }));
    var st = hitState_(p['物件ID'], n['ニーズID']);
    c.push(st ? hitStateText_(st) : hitButtons_(p['物件ID'], n['ニーズID']));
    if (i) needBoxes.push({ type: 'separator', margin: 'md' });
    needBoxes.push({ type: 'box', layout: 'vertical', spacing: 'xs', margin: 'md', contents: c });
  });
  if (hits.length > 5) needBoxes.push(t('ほか' + (hits.length - 5) + '件（「ニーズ一覧」で見られます）', { size: 'xs', color: '#888888', margin: 'md' }));

  // 宛名：このカードのニーズの担当者（グループを開いた人が、自分宛てだとすぐわかるように）
  var who = [];
  hits.slice(0, 5).forEach(function (h) { var w = String(h.n['担当者'] || ''); if (w && who.indexOf(w) < 0) who.push(w); });
  var to = who.length ? who.slice(0, 3).join('さん・') + 'さん' + (who.length > 3 ? 'ほか' : '') + 'へ' : '';
  var buttons = [];
  if (/^https:\/\//.test(String(p['PDF'] || ''))) buttons.push({ type: 'button', style: 'primary', height: 'sm', color: GREEN,
    action: { type: 'uri', label: '資料（PDF）を開く', uri: String(p['PDF']) } });
  buttons.push({ type: 'button', style: 'secondary', height: 'sm', action: { type: 'message', label: '詳しい情報', text: '物件 ' + p['物件ID'] } });
  return {
    type: 'bubble', size: 'mega',
    header: { type: 'box', layout: 'vertical', backgroundColor: GREEN, paddingAll: '12px', spacing: 'xs', contents: (to ? [
      t('📣 ' + to, { color: '#ffffff', weight: 'bold', size: 'lg' })] : []).concat([
      t('💡 合うニーズ ' + hits.length + '件', { color: to ? '#e0efe8' : '#ffffff', weight: 'bold', size: to ? 'sm' : 'md' })]) },
    body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [propBox, t('この物件に合いそうなニーズ', { size: 'xs', color: GREEN, weight: 'bold', margin: 'lg' })].concat(needBoxes) },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: buttons }
  };
}

function asDate_(v) {
  return v instanceof Date ? v : new Date(v || now_());
}

// ---------------- 検索 ----------------

function search_(ev, text) {
  text = String(text || '').trim();
  if (text.length < 2) return txt_('探したい条件を書いてください。\n例：検索 梅田周辺 マンション 5000万以内 2LDK以上 新耐震');
  var n = readNeedText_(text);
  if (!n || !n.is_search) return txt_('条件を読み取れませんでした。エリア・種別・予算などを書いて送ってください。\n「ヘルプ」で使い方を表示します。');
  var wish = taishinWish_(text);
  if (wish) n.taishin = wish;

  var who = nameOf_(ev.source);
  var need = needRow_(n, { '担当者': who, '担当者ID': ev.source.userId || '', '登録日': now_() });
  var hits = searchProps_(need);

  // ニーズとして保存（同じ人の同じ条件は上書き）
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var needId;
  try {
    var dup = null;
    rows_(CONFIG.SHEETS.NEEDS).forEach(function (r) {
      if (String(r['状態']) === '有効' && String(r['担当者ID']) === String(need['担当者ID']) && needSummary_(r) === needSummary_(need)) dup = r;
    });
    if (dup) {
      needId = dup['ニーズID'];
      update_(CONFIG.SHEETS.NEEDS, dup._row, { '登録日': now_(), '呼び名': need['呼び名'] });
    } else {
      needId = nextId_(CONFIG.SHEETS.NEEDS, 'ニーズID', 'N');
      need['ニーズID'] = needId;
      append_(CONFIG.SHEETS.NEEDS, need);
    }
  } finally {
    SpreadsheetApp.flush();   // 書いた内容を確定してから鍵を外す（同時に届いた別の登録が古い番号を使わないように）
    lock.releaseLock();
  }

  var head = '🔎 ' + needSummary_(need);
  var body;
  if (!hits.length) {
    body = '今は合う物件がありません。';
  } else {
    var exact = hits.filter(function (h) { return !h.j.soft.length; }).length;
    body = '見つかりました：ぴったり' + exact + '件' + (hits.length - exact ? '・少し外れ(△)' + (hits.length - exact) + '件' : '') +
      (hits.length > CONFIG.MAX_RESULTS ? '（上位' + CONFIG.MAX_RESULTS + '件を表示）' : '') + '\n\n' +
      hits.slice(0, CONFIG.MAX_RESULTS).map(function (h) { return propLine_(h.p, h.j); }).join('\n\n') +
      '\n\n↓ 資料（PDF）は下のカードのボタンから開けます';
  }
  var gray = '';
  if (String(need['耐震']) === '新耐震のみ') {
    var g = hits.filter(function (h) { return /耐震(要確認|不明)/.test(h.j.soft.join()); }).length;
    if (g) gray = '\n※1981〜83年築などで耐震が「要確認」の物件を△で含めています（建築確認日の確認が必要）';
  }
  var tail = '\n\n📝 ニーズ ' + needId + ' として保存しました。今後この条件に合う物件が登録されたらお知らせします（不要なら「ニーズ終了 ' + needId + '」）';
  return [txt_(head + '\n' + body + gray + tail), propCards_(hits.slice(0, CONFIG.MAX_RESULTS))];
}

// ---------------- 物件カード（資料PDFを開くボタン付き） ----------------
// LINE の公式アカウントは PDF ファイルそのものを送れないため、ボタンからドライブの資料を開く形にする。

function propCards_(hits) {
  if (!hits.length) return null;
  var bubbles = hits.slice(0, 10).map(function (h) { return propBubble_(h.p, h.j); });
  return { type: 'flex', altText: '物件' + bubbles.length + '件（資料PDFを開くボタン付き）', contents: { type: 'carousel', contents: bubbles } };
}

function propBubble_(p, j) {
  var lines = propLine_(p, j).split('\n');
  var body = [{ type: 'text', text: lines[0], weight: 'bold', wrap: true, size: 'sm' }].concat(lines.slice(1).map(function (l) {
    return { type: 'text', text: l, wrap: true, size: 'sm', color: /※/.test(l) ? '#c0392b' : '#555555' };
  }));
  if (String(p['状態']) === '商談中' && !/商談中/.test(lines.join())) body.push({ type: 'text', text: '※商談中', size: 'sm', color: '#c0392b' });
  var buttons = [];
  var url = String(p['PDF'] || '');
  if (/^https:\/\//.test(url)) {
    buttons.push({ type: 'button', style: 'primary', height: 'sm', color: '#2e7d5b',
      action: { type: 'uri', label: '資料（PDF）を開く', uri: url } });
  }
  buttons.push({ type: 'button', style: 'secondary', height: 'sm',
    action: { type: 'message', label: '詳しい情報', text: '物件 ' + p['物件ID'] } });
  return {
    type: 'bubble', size: 'kilo',
    body: { type: 'box', layout: 'vertical', spacing: 'xs', contents: body },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: buttons }
  };
}

// ---------------- コマンド ----------------

/** 使い方（見やすいカード）。 */
function helpCard_() {
  var GREEN = '#2e7d5b';
  var section = function (icon, title, desc, examples) {
    var c = [{ type: 'text', text: icon + ' ' + title, weight: 'bold', size: 'md', color: GREEN },
             { type: 'text', text: desc, size: 'sm', wrap: true, color: '#333333', margin: 'xs' }];
    if (examples && examples.length) {
      c.push({ type: 'box', layout: 'vertical', margin: 'sm', paddingAll: '8px', cornerRadius: '6px', backgroundColor: '#f1f5f3',
        contents: examples.map(function (e) { return { type: 'text', text: e, size: 'xs', wrap: true, color: '#555555' }; }) });
    }
    return { type: 'box', layout: 'vertical', margin: 'lg', contents: c };
  };
  var body = [
    section('📥', '物件を登録する', '物件資料のPDF（写真でもOK）をこのグループに送るだけ。AIが読み取って登録します。'),
    { type: 'separator', margin: 'lg' },
    section('🔎', '物件を探す', '「検索」のあとに条件を書いて送ります。お客さんのLINEを貼り付けてもOK（名前は消してから）。',
      ['検索 名古屋市東区 一棟 1.5億以内 新耐震', '下の［検索］ボタン → 条件だけ送ってもOK']),
    { type: 'separator', margin: 'lg' },
    section('💡', '合う物件のお知らせ', '合う物件が登録されると、ニーズの担当者に@で知らせます。動くときはカードの［対応する］、紹介しないときは［見送り］を押すと、だれが動いているかグループに見えます。',
      ['自分のヒット … 自分の担当で、まだ対応していないものだけ']),
    { type: 'separator', margin: 'lg' },
    section('📊', '一覧を見る', '物件の一覧表を出します。行をタップすると資料が開きます。',
      ['まとめ … 全部', 'まとめ 一棟 … 種類でしぼる', '新着 … 最近登録された物件']),
    { type: 'separator', margin: 'lg' },
    section('🔁', 'ヒット確認', '登録済みの物件とニーズを、今の条件でもう一度照らし合わせます。🆕 はまだお知らせしていない組み合わせです。',
      ['ヒット確認 … 全部', 'ヒット確認 N0005 … このニーズに合う物件', 'ヒット確認 S0018 … この物件に合うニーズ']),
    { type: 'separator', margin: 'lg' },
    section('✏️', '直す・状態を変える', '読み取り間違いの修正や、商談の状況を変えられます。',
      ['物件 S0001 … 詳しい情報', '修正 S0001 価格 10800', '商談中 S0001 ／ 成約 S0001 ／ 終了 S0001']),
    { type: 'separator', margin: 'lg' },
    section('📝', 'ニーズ（探している条件）', '保存した条件の確認と終了。',
      ['ニーズ登録 … 買い情報のリスト（写真・PDF）をまとめて登録', 'ニーズ一覧', 'ニーズ終了 N0001'])
  ];
  var btn = function (label, text, primary) {
    return { type: 'button', style: primary ? 'primary' : 'secondary', height: 'sm', color: primary ? GREEN : undefined,
      action: { type: 'message', label: label, text: text } };
  };
  return {
    type: 'flex', altText: '📘 使い方',
    contents: {
      type: 'bubble', size: 'mega',
      header: { type: 'box', layout: 'vertical', backgroundColor: GREEN, paddingAll: '14px', contents: [
        { type: 'text', text: '📘 使い方', weight: 'bold', size: 'lg', color: '#ffffff' },
        { type: 'text', text: '物件の共有と検索', size: 'xs', color: '#e0efe8' }] },
      body: { type: 'box', layout: 'vertical', paddingTop: '4px', contents: body.concat([
        { type: 'text', text: '※電話番号・メールは自動で伏せますが、お客さんの名前は書かずに送ってください', size: 'xxs', color: '#999999', wrap: true, margin: 'xl' }]) },
      footer: { type: 'box', layout: 'horizontal', spacing: 'sm', contents: [btn('検索する', '検索', true), btn('まとめを見る', 'まとめ')] }
    }
  };
}

var EDIT_KEYS = {
  '価格': '価格(万円)', '金額': '価格(万円)', '種別': '種別', '物件名': '物件名', '名前': '物件名', '所在地': '所在地', '住所': '所在地',
  '駅': '最寄駅', '最寄駅': '最寄駅', '徒歩': '徒歩(分)', '間取り': '間取り', '専有面積': '専有面積(㎡)', '面積': '専有面積(㎡)',
  '土地面積': '土地面積(㎡)', '建物面積': '建物面積(㎡)', '築年月': '築年月', '築年': '築年月', '耐震': '耐震', '構造': '構造',
  '階': '所在階', '所在階': '所在階', '利回り': '利回り(%)', '取引態様': '取引態様', '元付': '元付業者', '元付業者': '元付業者', '特徴': '特徴'
};

function command_(ev, t) {
  var m;
  if (/^(ヘルプ|help|使い方)$/i.test(t)) return helpCard_();
  if (/^(新着|最新)$/.test(t)) return latest_();
  if ((m = t.match(/^(?:まとめ|一覧|物件一覧)\s*(\S*)$/))) return summary_(m[1]);
  if (/^(?:自分のヒット|じぶんのヒット|マイヒット|私のヒット)$/.test(t)) return myHits_(ev.source || {});
  if ((m = t.match(/^(?:ヒット確認|ヒットチェック|マッチ確認|再チェック)\s*([SN]\d{1,6})?$/i))) return recheck_(m[1] ? m[1].toUpperCase() : '');
  if ((m = t.match(/^(?:物件\s*)?(S\d{1,6})$/i))) return txt_(detail_(m[1].toUpperCase()));
  if ((m = t.match(/^(販売中|商談中|成約|終了)\s*(S\d{1,6})$/i))) return txt_(setStatus_(m[2].toUpperCase(), m[1]));
  if ((m = t.match(/^修正\s*(S\d{1,6})\s+(\S+?)\s*[:：]?\s+([\s\S]+)$/i))) return txt_(editProp_(m[1].toUpperCase(), m[2], m[3].trim()));
  if (/^ニーズ(一覧)?$/.test(t)) return txt_(needList_());
  if ((m = t.match(/^ニーズ(?:終了|削除)\s*(N\d{1,6})$/i))) return txt_(closeNeed_(m[1].toUpperCase()));
  return null;
}

function padId_(id) {
  var m = String(id).match(/^([SN])(\d+)$/);
  return m ? m[1] + ('0000' + Number(m[2])).slice(-4) : id;
}

function latest_() {
  var all = rows_(CONFIG.SHEETS.PROPS).filter(function (p) { return ['成約', '終了'].indexOf(String(p['状態'])) < 0; });
  if (!all.length) return txt_('まだ物件がありません。PDFを送ると登録されます。');
  all.sort(function (a, b) { return idNum_(b['物件ID']) - idNum_(a['物件ID']); });
  var top = all.slice(0, 8);
  return [txt_('🆕 新着（販売中・商談中 ' + all.length + '件のうち新しい順）\n\n' +
    top.map(function (p) { return propLine_(p) + (String(p['状態']) === '商談中' ? '\n　※商談中' : ''); }).join('\n\n')),
    propCards_(top.map(function (p) { return { p: p, j: null }; }))];
}

function detail_(id) {
  var p = findRow_(CONFIG.SHEETS.PROPS, '物件ID', padId_(id));
  if (!p) return id + ' は見つかりません。';
  var keys = ['状態', '種別', '物件名', '価格(万円)', '所在地', '最寄駅', '徒歩(分)', '間取り', '専有面積(㎡)', '土地面積(㎡)',
    '建物面積(㎡)', '築年月', '耐震', '構造', '所在階', '利回り(%)', '取引態様', '元付業者', '特徴'];
  var lines = keys.filter(function (k) { return p[k] !== '' && p[k] !== null; }).map(function (k) {
    var v = p[k] instanceof Date ? fmt_(p[k], 'yyyy-MM') : p[k];
    return k.replace(/\(.+\)/, '') + '：' + v + (k === '価格(万円)' ? '万円' : k === '徒歩(分)' ? '分' : /㎡/.test(k) ? '㎡' : k === '利回り(%)' ? '%' : '');
  });
  return '🏠 ' + p['物件ID'] + '\n' + lines.join('\n') +
    '\n登録：' + (p['登録者'] || '?') + '（' + fmt_(asDate_(p['登録日']), 'M/d') + '）' +
    (p['PDF'] ? '\n資料：' + p['PDF'] : '');
}

function setStatus_(id, status) {
  var p = findRow_(CONFIG.SHEETS.PROPS, '物件ID', padId_(id));
  if (!p) return id + ' は見つかりません。';
  update_(CONFIG.SHEETS.PROPS, p._row, { '状態': status, '更新日': now_() });
  return p['物件ID'] + '（' + (p['物件名'] || p['種別']) + '）を「' + status + '」にしました。' +
    (status === '成約' || status === '終了' ? '\n今後の検索には出ません。' : '');
}

function editProp_(id, key, value) {
  var p = findRow_(CONFIG.SHEETS.PROPS, '物件ID', padId_(id));
  if (!p) return id + ' は見つかりません。';
  var col = EDIT_KEYS[key.replace(/\(.+\)$/, '')];
  if (!col) return '「' + key + '」は直せる項目にありません。\n直せる項目：' + Object.keys(EDIT_KEYS).filter(function (k, i, a) {
    return a.indexOf(k) === i;
  }).slice(0, 20).join('・');
  var v = value;
  if (/万円|\(分\)|㎡|\(%\)/.test(col)) {
    var x = String(value).replace(/,/g, '');
    var oku = x.match(/(\d+(?:\.\d+)?)\s*億\s*(\d+)?/);
    v = oku ? Number(oku[1]) * 10000 + (Number(oku[2]) || 0) : num_(x);
    if (v === '') return '数字で送ってください（例：修正 ' + p['物件ID'] + ' 価格 4180）';
  }
  var upd = {};
  upd[col] = col === '築年月' ? "'" + v : v;
  upd['更新日'] = now_();
  if (col === '築年月' || col === '種別') {
    upd['耐震'] = taishinOf_(col === '種別' ? v : p['種別'], col === '築年月' ? v : p['築年月'], '', '');
  }
  update_(CONFIG.SHEETS.PROPS, p._row, upd);
  var shown = col === '価格(万円)' ? manYen_(v) : v;
  return p['物件ID'] + ' の' + col.replace(/\(.+\)/, '') + 'を「' + shown + '」に直しました。' + (upd['耐震'] ? '（耐震：' + upd['耐震'] + '）' : '');
}

function needList_() {
  var all = rows_(CONFIG.SHEETS.NEEDS).filter(function (n) { return String(n['状態']) === '有効'; });
  if (!all.length) return '保存中のニーズはありません。「検索 ○○」で条件を送ると保存されます。';
  all.sort(function (a, b) { return idNum_(b['ニーズID']) - idNum_(a['ニーズID']); });
  return '📝 保存中のニーズ ' + all.length + '件（新しい順）\n\n' + all.slice(0, 15).map(function (n) {
    return n['ニーズID'] + '（' + (n['担当者'] || '?') + 'さん／' + fmt_(asDate_(n['登録日']), 'M/d') + '）' + (n['呼び名'] || '') + '\n　' + needSummary_(n);
  }).join('\n') + (all.length > 15 ? '\n…ほか' + (all.length - 15) + '件（シート「ニーズ」で全部見られます）' : '');
}

function closeNeed_(id) {
  var n = findRow_(CONFIG.SHEETS.NEEDS, 'ニーズID', padId_(id));
  if (!n) return id + ' は見つかりません。';
  update_(CONFIG.SHEETS.NEEDS, n._row, { '状態': '終了' });
  return n['ニーズID'] + ' を終了しました。今後はお知らせしません。';
}

// ---------------- 物件のまとめ（表の形のカード） ----------------

var KIND_SHORT = { 'マンション': 'マンション', '戸建': '戸建', '土地': '土地', '収益一棟': '一棟', '収益区分': '区分', '店舗・事務所': '店舗等', 'その他': 'その他' };

/** 「まとめ 一棟」などの言葉を種別に直す。 */
function kindsOf_(word) {
  var w = String(word || '');
  if (!w) return null;
  if (/^収益$/.test(w)) return ['収益一棟', '収益区分'];
  if (/一棟|ビル|アパート/.test(w)) return ['収益一棟'];
  if (/区分/.test(w)) return ['収益区分'];
  if (/マンション|ﾏﾝｼｮﾝ|マンシ/.test(w)) return ['マンション'];
  if (/戸建|一戸建|いっこ|家/.test(w)) return ['戸建'];
  if (/土地/.test(w)) return ['土地'];
  if (/店舗|事務所|テナント/.test(w)) return ['店舗・事務所'];
  if (/その他/.test(w)) return ['その他'];
  return [];
}

function summary_(word) {
  var kinds = kindsOf_(word);
  if (kinds && !kinds.length) return txt_('「' + word + '」という種類は見つかりません。\n例：まとめ 一棟／まとめ 区分／まとめ マンション／まとめ 戸建／まとめ 土地');
  var all = rows_(CONFIG.SHEETS.PROPS).filter(function (p) {
    return ['成約', '終了'].indexOf(String(p['状態'])) < 0 && (!kinds || kinds.indexOf(String(p['種別'])) >= 0);
  });
  var label = kinds ? kinds.join('・') : '';
  if (!all.length) return txt_((label ? label + 'の' : '') + '販売中の物件はまだありません。PDFを送ると登録されます。');
  all.sort(function (a, b) {
    var ka = CONFIG.KINDS.indexOf(String(a['種別'])), kb = CONFIG.KINDS.indexOf(String(b['種別']));
    return ka !== kb ? ka - kb : (Number(b['価格(万円)']) || 0) - (Number(a['価格(万円)']) || 0);
  });
  var selling = all.filter(function (p) { return String(p['状態']) !== '商談中'; }).length;
  var counts = {};
  all.forEach(function (p) { counts[p['種別']] = (counts[p['種別']] || 0) + 1; });
  var countText = CONFIG.KINDS.filter(function (k) { return counts[k]; }).map(function (k) { return (KIND_SHORT[k] || k) + ' ' + counts[k]; }).join('・');
  var title = '📊 物件まとめ' + (label ? '（' + label + '）' : '');
  var sub = '販売中 ' + selling + '件' + (all.length - selling ? '・商談中 ' + (all.length - selling) + '件' : '') + '\n' + countText;

  var PER = 12, bubbles = [], size = 0, shown = 0;
  for (var i = 0; i < all.length && bubbles.length < 10; i += PER) {
    var page = all.slice(i, i + PER);
    var b = tableBubble_(title, sub, page, bubbles.length + 1, Math.ceil(all.length / PER));
    var len = jsonBytes_(b);
    if (size + len > 45000) break;              // LINE のカードの大きさの上限（50KB）に収める
    size += len;
    bubbles.push(b);
    shown += page.length;
  }
  var msgs = [{ type: 'flex', altText: title + '（' + all.length + '件）', contents: { type: 'carousel', contents: bubbles } }];
  if (shown < all.length) msgs.push(txt_('※ 全' + all.length + '件のうち ' + shown + '件を表示しています。「まとめ 一棟」のように種類でしぼると全部見られます。'));
  return msgs;
}

function tableBubble_(title, sub, page, no, pages) {
  var cell = function (text, flex, opt) {
    return Object.assign({ type: 'text', text: String(text || '－'), size: 'xs', flex: flex, wrap: true, color: '#333333' }, opt || {});
  };
  var head = { type: 'box', layout: 'horizontal', spacing: 'sm', paddingAll: '6px', backgroundColor: '#2e7d5b', contents: [
    cell('種別', 2, { color: '#ffffff', weight: 'bold' }), cell('物件名', 5, { color: '#ffffff', weight: 'bold' }),
    cell('価格', 3, { color: '#ffffff', weight: 'bold', align: 'end' }), cell('駅・徒歩', 4, { color: '#ffffff', weight: 'bold' })] };
  var rows = page.map(function (p, i) {
    var url = String(p['PDF'] || '');
    var talks = String(p['状態']) === '商談中';
    var station = String(p['最寄駅'] || '').replace(/駅$/, '');
    var where = station ? station + (p['徒歩(分)'] ? ' ' + p['徒歩(分)'] + '分' : '') : shortAddr_(p['所在地']);
    var meta = [p['物件ID'], p['利回り(%)'] ? p['利回り(%)'] + '%' : '', talks ? '商談中' : ''].filter(String).join('・');
    return { type: 'box', layout: 'horizontal', spacing: 'sm', paddingAll: '6px',
      backgroundColor: i % 2 ? '#f3f7f5' : '#ffffff',
      action: /^https:\/\//.test(url) ? { type: 'uri', label: '資料', uri: url } : { type: 'message', label: '詳しく', text: '物件 ' + p['物件ID'] },
      contents: [
        cell(KIND_SHORT[p['種別']] || p['種別'], 2, { color: '#666666' }),
        { type: 'box', layout: 'vertical', flex: 5, contents: [
          cell(p['物件名'] || '(名称なし)', 0, { weight: 'bold', color: talks ? '#999999' : '#222222' }),
          cell(meta, 0, { size: 'xxs', color: talks ? '#c0392b' : '#888888' })] },
        cell(manYen_(p['価格(万円)']).replace(/円$/, ''), 3, { align: 'end', weight: 'bold' }),
        cell(where, 4)] };
  });
  return {
    type: 'bubble', size: 'giga',
    header: { type: 'box', layout: 'vertical', paddingBottom: '8px', contents: [
      { type: 'text', text: title + (pages > 1 ? '　' + no + '/' + pages : ''), weight: 'bold', size: 'md' },
      { type: 'text', text: sub, size: 'xs', color: '#666666', wrap: true }] },
    body: { type: 'box', layout: 'vertical', paddingAll: '0px', contents: [head].concat(rows).concat([
      { type: 'text', text: '行をタップすると資料（PDF）が開きます', size: 'xxs', color: '#999999', margin: 'md', align: 'center' }]), paddingBottom: '8px' }
  };
}

// ---------------- ヒット確認（登録済みの物件とニーズを照らし直す） ----------------

function recheck_(id) {
  var props = rows_(CONFIG.SHEETS.PROPS).filter(function (p) { return ['成約', '終了'].indexOf(String(p['状態'])) < 0; });
  var needs = rows_(CONFIG.SHEETS.NEEDS).filter(function (n) { return String(n['状態']) === '有効'; });
  if (/^S/.test(id)) {
    var p0 = findRow_(CONFIG.SHEETS.PROPS, '物件ID', padId_(id));
    if (!p0) return txt_(id + ' は見つかりません。');
    var hs = [];
    needs.forEach(function (n) { var j = judge_(p0, n); if (j) hs.push({ n: n, j: j }); });
    if (!hs.length) return txt_('🔁 ' + p0['物件ID'] + ' に合うニーズは、今はありません。');
    hs.sort(function (a, b) { return a.j.soft.length - b.j.soft.length; });
    return [txt_('🔁 ' + p0['物件ID'] + ' に合うニーズ：' + hs.length + '件'),
      { type: 'flex', altText: p0['物件ID'] + ' に合うニーズ', contents: { type: 'carousel', contents: [hitBubble_(p0, hs)] } }];
  }
  if (/^N/.test(id)) {
    needs = needs.filter(function (n) { return String(n['ニーズID']) === padId_(id); });
    if (!needs.length) return txt_(id + ' は見つからないか、終了しています。');
  }
  var groups = [], pairs = 0, fresh = 0;
  needs.forEach(function (n) {
    var done = list_(n['ヒット物件']), hs = [];
    props.forEach(function (p) {
      var j = judge_(p, n);
      if (j) hs.push({ p: p, j: j, isNew: done.indexOf(String(p['物件ID'])) < 0 });
    });
    if (!hs.length) return;
    hs.sort(function (a, b) { return (a.j.soft.length - b.j.soft.length) || (b.isNew - a.isNew); });
    pairs += hs.length;
    fresh += hs.filter(function (h) { return h.isNew; }).length;
    groups.push({ n: n, hits: hs, newCount: hs.filter(function (h) { return h.isNew; }).length });
  });
  var head = '🔁 ヒット確認（物件' + props.length + '件 × ニーズ' + needs.length + '件）\n';
  if (!groups.length) return txt_(head + '合う組み合わせは、今はありません。');
  // まだ知らせていないもの・至急のものを先に
  groups.sort(function (a, b) {
    return (b.newCount > 0) - (a.newCount > 0) || (/至急/.test(b.n['呼び名']) - /至急/.test(a.n['呼び名'])) || b.hits.length - a.hits.length;
  });
  var bubbles = [], size = 0;
  for (var i = 0; i < groups.length && bubbles.length < 10; i++) {
    var b = needHitBubble_(groups[i].n, groups[i].hits);
    var len = jsonBytes_(b);
    if (size + len > 45000) break;
    size += len;
    bubbles.push(b);
  }
  var text = head + '合う組み合わせ ' + pairs + '件（ニーズ' + groups.length + '件）' +
    (fresh ? '\n🆕 まだお知らせしていないもの ' + fresh + '件' : '\n🆕 新しい組み合わせはありません（すべてお知らせ済み）') + '\n\n' +
    groups.map(function (g) {
      return g.n['ニーズID'] + ' ' + splitLabel_(g.n['呼び名']).title + ' → ' + g.hits.map(function (h) {
        return (h.isNew ? '🆕' : '') + h.p['物件ID'];
      }).join('、');
    }).join('\n') +
    (bubbles.length < groups.length ? '\n\n※カードは' + bubbles.length + '件まで。ほかは「ヒット確認 N0005」のように1件ずつ見られます。' : '');
  return [splitTxt_(text)[0], { type: 'flex', altText: '🔁 ヒット確認の結果', contents: { type: 'carousel', contents: bubbles } }];
}

/** ニーズ1件と、それに合う物件の一覧のカード。物件の行をタップすると資料が開く。 */
function needHitBubble_(n, hits, withButtons) {
  var GREEN = '#2e7d5b', RED = '#c0392b';
  var t = function (text, o) { return Object.assign({ type: 'text', text: String(text || '－'), size: 'sm', wrap: true, color: '#333333' }, o || {}); };
  var lb = splitLabel_(n['呼び名']);
  var top = [t(n['ニーズID'], { size: 'xs', color: '#e0efe8', flex: 0 })];
  if (lb.urgent) top.push({ type: 'box', layout: 'vertical', flex: 0, paddingStart: '6px', paddingEnd: '6px', cornerRadius: '4px', backgroundColor: RED,
    contents: [t(lb.urgent, { size: 'xxs', color: '#ffffff', weight: 'bold' })] });
  var head = [{ type: 'box', layout: 'horizontal', spacing: 'sm', contents: top }, t(lb.title, { weight: 'bold', size: 'md', color: '#ffffff' })];
  if (lb.source) head.push(t('依頼元：' + lb.source, { size: 'xs', color: '#e0efe8' }));

  var cond = needRows_(n).map(function (r) {
    return { type: 'box', layout: 'baseline', spacing: 'sm', contents: [t(r[0], { size: 'xs', color: '#888888', flex: 2 }), t(r[1], { size: 'xs', flex: 7 })] };
  });
  var rows = hits.slice(0, 6).map(function (h) {
    var p = h.p, url = String(p['PDF'] || ''), lines = propLine_(p).split('\n');
    var first = [t((h.j.soft.length ? '△ ' : '◎ ') + lines[0], { weight: 'bold', size: 'sm', color: '#14231c' })];
    if (h.isNew) first.push(t('🆕', { size: 'xs', flex: 0 }));
    var c = [{ type: 'box', layout: 'horizontal', spacing: 'sm', contents: first }];
    lines.slice(1).forEach(function (l) { c.push(t(l, { size: 'xs', color: '#555555' })); });
    if (h.j.soft.length) c.push(t('△ ' + h.j.soft.join('／'), { size: 'xs', color: RED }));
    var st = hitState_(p['物件ID'], n['ニーズID']);
    if (st) c.push(hitStateText_(st));
    else if (withButtons) c.push(hitButtons_(p['物件ID'], n['ニーズID']));
    return { type: 'box', layout: 'vertical', spacing: 'xs', margin: 'md', paddingAll: '10px', cornerRadius: '8px',
      backgroundColor: h.isNew ? '#fff8e6' : '#f1f5f3', contents: c,
      action: /^https:\/\//.test(url) ? { type: 'uri', label: '資料', uri: url } : { type: 'message', label: '詳しく', text: '物件 ' + p['物件ID'] } };
  });
  if (hits.length > 6) rows.push(t('ほか' + (hits.length - 6) + '件', { size: 'xs', color: '#888888', margin: 'md' }));
  return {
    type: 'bubble', size: 'mega',
    header: { type: 'box', layout: 'vertical', spacing: 'xs', backgroundColor: GREEN, paddingAll: '12px', contents: head },
    body: { type: 'box', layout: 'vertical', spacing: 'xs', contents: cond.concat([
      t('合う物件 ' + hits.length + '件', { size: 'xs', color: GREEN, weight: 'bold', margin: 'lg' })]).concat(rows).concat([
      t('物件をタップすると資料（PDF）が開きます', { size: 'xxs', color: '#999999', margin: 'md', align: 'center' })]) }
  };
}

// ---------------- 対応記録（ヒットへの［対応する］［見送り］）と「自分のヒット」 ----------------

var HIT_STATES_ = null;

/** 物件×ニーズの対応状況（シート「対応記録」）。1回の処理の中では読み直さない。 */
function hitState_(s, n) {
  if (!HIT_STATES_) {
    HIT_STATES_ = {};
    rows_(CONFIG.SHEETS.DEALS).forEach(function (r) { HIT_STATES_[r['物件ID'] + '|' + r['ニーズID']] = r; });
  }
  return HIT_STATES_[s + '|' + n] || null;
}

function hitButtons_(s, n) {
  var b = function (label, act, said, primary) {
    return { type: 'button', style: primary ? 'primary' : 'secondary', height: 'sm', flex: 1, color: primary ? '#2e7d5b' : undefined,
      action: { type: 'postback', label: label, data: 'hit=' + act + '&s=' + s + '&n=' + n, displayText: s + '×' + n + ' ' + said } };
  };
  return { type: 'box', layout: 'horizontal', spacing: 'sm', margin: 'sm', contents: [b('対応する', 'take', '対応します', true), b('見送り', 'skip', '見送ります')] };
}

function hitStateText_(st) {
  var doing = String(st['状態']) === '対応中';
  return { type: 'text', size: 'xs', weight: 'bold', wrap: true, margin: 'sm', color: doing ? '#2e7d5b' : '#888888',
    text: (doing ? '✅ 対応中：' : '➖ 見送り：') + (st['対応者'] || '?') + 'さん（' + fmt_(asDate_(st['日時']), 'M/d') + '）' };
}

/** カードのボタンが押されたとき。押した人の名前で記録して、グループに知らせる（返信なので無料）。 */
function hitAction_(ev) {
  var q = {};
  String((ev.postback && ev.postback.data) || '').split('&').forEach(function (kv) { var a = kv.split('='); q[a[0]] = a[1]; });
  var state = { take: '対応中', skip: '見送り' }[q.hit];
  if (!state) return null;
  var p = findRow_(CONFIG.SHEETS.PROPS, '物件ID', q.s), n = findRow_(CONFIG.SHEETS.NEEDS, 'ニーズID', q.n);
  if (!p || !n) return txt_('この物件かニーズが見つかりませんでした（番号が変わったか、消された可能性があります）。');
  var who = nameOf_(ev.source) || '?';
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var before = null;
  try {
    var rec = { '物件ID': q.s, 'ニーズID': q.n, '状態': state, '対応者': who, '対応者ID': ev.source.userId || '', '日時': now_() };
    before = rows_(CONFIG.SHEETS.DEALS).filter(function (r) { return r['物件ID'] === q.s && r['ニーズID'] === q.n; })[0] || null;
    if (before) update_(CONFIG.SHEETS.DEALS, before._row, rec);
    else append_(CONFIG.SHEETS.DEALS, rec);
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
  HIT_STATES_ = null;
  var line = p['物件ID'] + ' ' + (p['物件名'] || p['種別']) + '\n× ' + n['ニーズID'] + ' ' + splitLabel_(n['呼び名']).title;
  var other = String(n['担当者ID'] || '') !== String(ev.source.userId || '') && n['担当者'] ? '\n（ニーズの担当：' + n['担当者'] + 'さん）' : '';
  var was = before && String(before['状態']) !== state ? '\n（前は「' + before['状態'] + '」' + (before['対応者'] ? '：' + before['対応者'] + 'さん' : '') + '）' : '';
  if (state === '対応中') return txt_('✅ ' + who + 'さんが対応中です\n' + line + other + was);
  return txt_('➖ ' + who + 'さんが見送りにしました\n' + line + other + was + '\n「自分のヒット」には出なくなります。');
}

/** 自分が担当のニーズに合う物件のうち、まだ［対応する］［見送り］を押していないものだけ。 */
function myHits_(src) {
  if (!src.userId) return null;
  var needs = rows_(CONFIG.SHEETS.NEEDS).filter(function (n) { return String(n['状態']) === '有効' && String(n['担当者ID']) === src.userId; });
  var who = nameOf_(src) || 'あなた';
  var head = '📋 ' + who + 'さんのヒット（まだ対応していないもの）\n';
  if (!needs.length) return txt_(head + 'あなたが担当のニーズはまだありません。［ニーズ登録］から登録できます。');
  var props = rows_(CONFIG.SHEETS.PROPS).filter(function (p) { return ['成約', '終了'].indexOf(String(p['状態'])) < 0; });
  var groups = [], todo = 0, doing = 0, skipped = 0;
  needs.forEach(function (n) {
    var done = list_(n['ヒット物件']), hs = [];
    props.forEach(function (p) {
      var j = judge_(p, n);
      if (!j) return;
      var st = hitState_(p['物件ID'], n['ニーズID']);
      if (st) { if (String(st['状態']) === '対応中') doing++; else skipped++; return; }
      hs.push({ p: p, j: j, isNew: done.indexOf(String(p['物件ID'])) < 0 });
    });
    if (!hs.length) return;
    hs.sort(function (a, b) { return a.j.soft.length - b.j.soft.length; });
    todo += hs.length;
    groups.push({ n: n, hits: hs });
  });
  var tally = (doing || skipped) ? '（対応中 ' + doing + '件・見送り ' + skipped + '件）' : '';
  if (!groups.length) return txt_(head + '未対応のものはありません ✨' + (tally ? '\n' + tally : ''));
  groups.sort(function (a, b) { return (/至急/.test(b.n['呼び名']) - /至急/.test(a.n['呼び名'])) || b.hits.length - a.hits.length; });
  var bubbles = [], size = 0;
  for (var i = 0; i < groups.length && bubbles.length < 10; i++) {
    var b = needHitBubble_(groups[i].n, groups[i].hits, true);
    var len = jsonBytes_(b);
    if (size + len > 45000) break;
    size += len;
    bubbles.push(b);
  }
  var text = head + '未対応 ' + todo + '件（ニーズ' + groups.length + '件）' + tally + '\n\n' +
    groups.map(function (g) {
      return g.n['ニーズID'] + ' ' + splitLabel_(g.n['呼び名']).title + ' → ' + g.hits.map(function (h) { return h.p['物件ID']; }).join('、');
    }).join('\n') +
    '\n\nカードの［対応する］か［見送り］を押すと、ここには出なくなります。' +
    (bubbles.length < groups.length ? '\n※カードは' + bubbles.length + '件まで。ほかは「ヒット確認 N0005」で見られます。' : '');
  return [splitTxt_(text)[0], { type: 'flex', altText: '📋 自分のヒット', contents: { type: 'carousel', contents: bubbles } }];
}
