/**
 * 物件とニーズの突き合わせ。AI は「読み取り」だけに使い、合う・合わないの判定はここで決まった計算で行う。
 */

// ---------------- 耐震（新耐震／旧耐震）の判定 ----------------
// 新耐震 = 1981年6月1日以降に建築確認を受けた建物。資料には完成（築年月）しか書かれないことが多いので、
//  ・建築確認日があればそれで判定
//  ・資料に「新耐震」「旧耐震」「耐震基準適合証明」の記載があればそれに従う
//  ・築年月だけなら：1981年5月以前 → 旧耐震／1981年6月〜1983年12月 → 要確認（確認日しだい）／1984年以降 → 新耐震

function taishinOf_(kind, built, kakunin, text) {
  if (kind === '土地') return '対象外';
  var t = String(text || '');
  if (/適合証明|新耐震/.test(t)) return '新耐震';
  if (/旧耐震/.test(t)) return '旧耐震';
  var k = String(kakunin || '').match(/(\d{4})\D+(\d{1,2})(?:\D+(\d{1,2}))?/);
  if (k) return (Number(k[1]) * 100 + Number(k[2]) >= 198106) ? '新耐震' : '旧耐震';
  var ym = builtYm_(built);
  if (!ym) return '不明';
  if (ym < 198106) return '旧耐震';
  if (ym < 198401) return '要確認';
  return '新耐震';
}

/** 「1982-03」「1982年3月」「昭和57年3月」「Date」などを 198203 の形にする。 */
function builtYm_(v) {
  if (v instanceof Date) return Number(fmt_(v, 'yyyyMM'));
  var s = String(v || '').replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
  var era = s.match(/(昭和|平成|令和|S|H|R)\s*(\d{1,2}|元)\D+(\d{1,2})?/);
  if (era) {
    var base = { '昭和': 1925, S: 1925, '平成': 1988, H: 1988, '令和': 2018, R: 2018 }[era[1]];
    var y = base + (era[2] === '元' ? 1 : Number(era[2]));
    return y * 100 + (Number(era[3]) || 1);
  }
  var m = s.match(/(\d{4})\D*(\d{1,2})?/);
  if (!m) return 0;
  return Number(m[1]) * 100 + (Number(m[2]) || 1);
}

// ---------------- 物件の行を作る ----------------

function propertyRow_(p, extra) {
  var built = String(p.built || '');
  var row = {
    '状態': '販売中',
    '種別': CONFIG.KINDS.indexOf(p.kind) >= 0 ? p.kind : 'その他',
    '物件名': String(p.name || '').slice(0, 80),
    '価格(万円)': num_(p.price_man),
    '所在地': String(p.address || ''),
    '最寄駅': String(p.station || ''),
    '徒歩(分)': num_(p.walk_min),
    '間取り': String(p.layout || ''),
    '専有面積(㎡)': num_(p.area_m2),
    '土地面積(㎡)': num_(p.land_m2),
    '建物面積(㎡)': num_(p.building_m2),
    '築年月': built ? "'" + built : '',
    '耐震': taishinOf_(p.kind, built, p.kakunin, p.taishin_text),
    '構造': String(p.structure || ''),
    '所在階': String(p.floor || ''),
    '利回り(%)': num_(p.yield_pct),
    '取引態様': String(p.deal_type || ''),
    '元付業者': String(p.agent || ''),
    '特徴': String(p.features || ''),
    '読み取りメモ': String(p.note || '')
  };
  Object.keys(extra || {}).forEach(function (k) { row[k] = extra[k]; });
  return row;
}

function num_(v) {
  if (v === null || v === undefined || v === '') return '';
  var n = Number(String(v).replace(/[,，万円㎡%分\s]/g, ''));
  return isFinite(n) && n !== 0 ? n : '';
}

function rooms_(layout) {
  var m = String(layout || '').replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).match(/(\d+)\s*[SLDKR+]/i);
  return m ? Number(m[1]) : 0;
}

/** 物件の面積（マンションは専有、戸建は建物、土地は土地）。 */
function mainArea_(p) {
  return Number(p['専有面積(㎡)']) || Number(p['建物面積(㎡)']) || Number(p['土地面積(㎡)']) || 0;
}

// ---------------- ニーズの行を作る ----------------

function needRow_(n, extra) {
  var row = {
    '状態': '有効',
    '呼び名': String(n.label || '').slice(0, 40),
    '種別': (n.kinds || []).join('、'),
    'エリア': (n.areas || []).join('、'),
    '予算下限(万円)': num_(n.budget_min_man),
    '予算上限(万円)': num_(n.budget_max_man),
    '部屋数以上': num_(n.rooms_min),
    '面積以上(㎡)': num_(n.area_min_m2),
    '徒歩以内(分)': num_(n.walk_max_min),
    '築年以降': num_(n.built_after_year),
    '耐震': n.taishin === '新耐震のみ' ? '新耐震のみ' : '問わない',
    '利回り以上(%)': num_(n.yield_min_pct),
    'その他の希望': String(n.other || '').slice(0, 80)
  };
  Object.keys(extra || {}).forEach(function (k) { row[k] = extra[k]; });
  return row;
}

/** 文章から耐震の希望をはっきり拾う（AIの読み落とし対策）。 */
function taishinWish_(text) {
  if (/旧耐震(で|でも)?(も)?(可|OK|ok|大丈夫|問わない|気にしない)|耐震(は)?(問わない|気にしない)/.test(text)) return '問わない';
  if (/新耐震/.test(text)) return '新耐震のみ';
  return '';
}

// ---------------- 判定 ----------------

function list_(v) {
  return String(v || '').split(/[、,，\/／・\s]+/).map(function (x) { return x.trim(); }).filter(String);
}

/**
 * 物件がニーズに合うか。
 * 戻り値: null（合わない）または { soft: [少しだけ外れている点], notes: [補足] }
 */
/**
 * ニーズのエリアを、物件の所在地と照らす言葉にする。
 * 「中央区」「北区」のように市の名前がない区は、大阪市にも神戸市にもあるので、
 * 同じニーズの中の市（例：大阪市）を前に付けて「大阪市中央区」として照らす。
 */
function areaTokens_(v) {
  var toks = list_(v).map(function (a) { return a.replace(/(駅|周辺|あたり|付近|近辺|エリア|全域)$/, '').replace(/([市府県区])内$/, '$1'); }).filter(String);
  var cities = toks.filter(function (a) { return /^[^都道府県]+市$/.test(a.replace(/^.+?[都道府県]/, '')); })
    .map(function (a) { return a.replace(/^.+?[都道府県]/, ''); });
  var out = [];
  toks.forEach(function (a) {
    if (/^[^市都道府県]+区$/.test(a) && cities.length) cities.forEach(function (c) { out.push(c + a); });
    else out.push(a);
  });
  return out;
}

function judge_(p, n) {
  var soft = [], notes = [];
  if (['成約', '終了'].indexOf(String(p['状態'])) >= 0) return null;

  var kinds = list_(n['種別']);
  if (kinds.length && kinds.indexOf(String(p['種別'])) < 0) return null;

  var areas = areaTokens_(n['エリア']);
  if (areas.length) {
    var where = [p['所在地'], p['最寄駅'], p['物件名']].join(' ');
    if (!areas.some(function (a) { return where.indexOf(a) >= 0; })) return null;
  }

  var price = Number(p['価格(万円)']) || 0;
  var hi = Number(n['予算上限(万円)']) || 0, lo = Number(n['予算下限(万円)']) || 0;
  if (price && hi && price > hi) {
    if (price > hi * CONFIG.SLACK.budget) return null;
    soft.push('予算' + Math.round(price - hi) + '万円オーバー');
  }
  if (price && lo && price < lo * 0.8) return null;
  if (!price && (hi || lo)) notes.push('価格不明');

  var wantRooms = Number(n['部屋数以上']) || 0;
  if (wantRooms && p['種別'] !== '土地') {
    var r = rooms_(p['間取り']);
    if (r && r < wantRooms) {
      if (r < wantRooms - 1) return null;
      soft.push('間取り' + p['間取り']);
    }
  }

  var wantArea = Number(n['面積以上(㎡)']) || 0;
  var a = mainArea_(p);
  if (wantArea && a && a < wantArea) {
    if (a < wantArea * CONFIG.SLACK.area) return null;
    soft.push('面積' + a + '㎡');
  }

  var wantWalk = Number(n['徒歩以内(分)']) || 0;
  var walk = Number(p['徒歩(分)']) || 0;
  if (wantWalk && walk && walk > wantWalk) {
    if (walk > wantWalk + CONFIG.SLACK.walk) return null;
    soft.push('徒歩' + walk + '分');
  }

  var since = Number(n['築年以降']) || 0;
  var ym = builtYm_(p['築年月']);
  if (since && ym && Math.floor(ym / 100) < since) {
    if (Math.floor(ym / 100) < since - 3) return null;
    soft.push('築' + Math.floor(ym / 100) + '年');
  }

  if (String(n['耐震']) === '新耐震のみ') {
    var t = String(p['耐震']);
    if (t === '旧耐震') return null;
    if (t === '要確認' || t === '不明') soft.push('耐震' + t);
  }

  var wantYield = Number(n['利回り以上(%)']) || 0;
  var y = Number(p['利回り(%)']) || 0;
  if (wantYield && y && y < wantYield) {
    if (y < wantYield - 1) return null;
    soft.push('利回り' + y + '%');
  }
  if (String(p['状態']) === '商談中') notes.push('商談中');
  return { soft: soft, notes: notes };
}

/** ニーズに合う物件を、よく合う順に返す。 */
function searchProps_(need) {
  var hits = [];
  rows_(CONFIG.SHEETS.PROPS).forEach(function (p) {
    var j = judge_(p, need);
    if (j) hits.push({ p: p, j: j });
  });
  hits.sort(function (x, y) {
    if (x.j.soft.length !== y.j.soft.length) return x.j.soft.length - y.j.soft.length;
    return idNum_(y.p['物件ID']) - idNum_(x.p['物件ID']);   // 新しい物件から
  });
  return hits;
}

/** 物件に合う有効なニーズを返す。 */
function needsFor_(p) {
  var limit = CONFIG.NEED_DAYS ? now_().getTime() - CONFIG.NEED_DAYS * 86400000 : 0;
  var out = [];
  rows_(CONFIG.SHEETS.NEEDS).forEach(function (n) {
    if (String(n['状態']) !== '有効') return;
    var d = n['登録日'] instanceof Date ? n['登録日'].getTime() : Date.parse(n['登録日']);
    if (limit && d && d < limit) return;
    var j = judge_(p, n);
    if (j) out.push({ n: n, j: j });
  });
  out.sort(function (x, y) { return x.j.soft.length - y.j.soft.length; });
  return out;
}

function idNum_(id) { return parseInt(String(id).replace(/\D/g, ''), 10) || 0; }

// ---------------- 表示 ----------------

function propLine_(p, j) {
  var spec = [];
  if (p['価格(万円)']) spec.push(manYen_(p['価格(万円)']));
  if (p['間取り']) spec.push(p['間取り']);
  var a = mainArea_(p);
  if (a) spec.push(a + '㎡');
  var where = [p['最寄駅'], p['徒歩(分)'] ? '徒歩' + p['徒歩(分)'] + '分' : ''].join(' ').trim();
  var built = builtYm_(p['築年月']);
  var age = built ? Math.floor(built / 100) + '年築' : '';
  var lines = [
    (j ? (j.soft.length ? '△ ' : '◎ ') : '') + p['物件ID'] + ' ' + p['種別'] + '｜' + (p['物件名'] || '(名称なし)'),
    spec.join('・'),
    [where || shortAddr_(p['所在地']), age, taishinLabel_(p['耐震']),
     p['利回り(%)'] ? '利回り' + p['利回り(%)'] + '%' : ''].filter(String).join('・')
  ];
  var extra = (j ? j.soft.concat(j.notes) : []).join('／');
  if (extra) lines.push('　※' + extra);
  return lines.filter(String).join('\n');
}

function taishinLabel_(t) {
  t = String(t || '');
  if (!t || t === '対象外') return '';
  return /耐震/.test(t) ? t : '耐震' + t;
}

function shortAddr_(s) {
  var m = String(s || '').match(/^(.{2,3}?[都道府県])?(.+?[市区町村])(.+?[区町村])?/);
  return m ? (m[2] + (m[3] || '')) : String(s || '').slice(0, 12);
}

function manYen_(v) {
  var n = Number(v);
  if (!n) return '';
  if (n >= 10000) return (Math.round(n / 100) / 100) + '億円';
  return n.toLocaleString() + '万円';
}

function needSummary_(n) {
  var parts = [];
  if (n['種別']) parts.push(n['種別']);
  var areas = list_(n['エリア']);
  if (areas.length) parts.push(areas.slice(0, 3).join('・') + (areas.length > 3 ? ' 周辺' : ''));
  var lo = Number(n['予算下限(万円)']), hi = Number(n['予算上限(万円)']);
  if (lo || hi) parts.push((lo ? manYen_(lo) : '') + '〜' + (hi ? manYen_(hi) : ''));
  if (n['部屋数以上']) parts.push(n['部屋数以上'] + '部屋以上');
  if (n['面積以上(㎡)']) {
    var m2 = Number(n['面積以上(㎡)']);
    parts.push((Math.round(m2 * 10) / 10) + '㎡' + (m2 >= 100 ? '（約' + Math.round(m2 / 3.3058) + '坪）' : '') + '以上');
  }
  if (n['徒歩以内(分)']) parts.push('徒歩' + n['徒歩以内(分)'] + '分以内');
  if (n['築年以降']) parts.push(n['築年以降'] + '年以降築');
  if (String(n['耐震']) === '新耐震のみ') parts.push('新耐震');
  if (n['利回り以上(%)']) parts.push('利回り' + n['利回り以上(%)'] + '%以上');
  if (n['その他の希望']) parts.push(n['その他の希望']);
  return parts.join('／') || '（条件なし）';
}
