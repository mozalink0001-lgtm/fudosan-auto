/**
 * 業者グループ用「売買物件の共有と検索」— 設定値。
 * 秘密の値（LINEのトークン・GeminiのAPIキー）はコードに書かず、メニュー「物件共有 > ② 鍵を保存」から保存します。
 */
var CONFIG = {
  TZ: 'Asia/Tokyo',

  SHEETS: {
    PROPS: '物件',
    NEEDS: 'ニーズ',
    MEMBERS: 'メンバー',
    LOG: 'ログ',
    DEALS: '対応記録'
  },

  HEADERS: {
    '物件': ['物件ID', '状態', '種別', '物件名', '価格(万円)', '所在地', '最寄駅', '徒歩(分)', '間取り',
            '専有面積(㎡)', '土地面積(㎡)', '建物面積(㎡)', '築年月', '耐震', '構造', '所在階', '利回り(%)',
            '取引態様', '元付業者', '特徴', 'PDF', '登録者', '登録日', '更新日', '読み取りメモ'],
    'ニーズ': ['ニーズID', '状態', '担当者', '呼び名', '種別', 'エリア', '予算下限(万円)', '予算上限(万円)',
             '部屋数以上', '面積以上(㎡)', '徒歩以内(分)', '築年以降', '耐震', '利回り以上(%)', 'その他の希望',
             '登録日', '最終ヒット', 'ヒット物件', '担当者ID'],
    'メンバー': ['userId', '名前', '登録元', '登録日'],
    'ログ': ['日時', '内容'],
    // ヒットした組み合わせに［対応する］［見送り］を押した記録
    '対応記録': ['物件ID', 'ニーズID', '状態', '対応者', '対応者ID', '日時']
  },

  KINDS: ['マンション', '戸建', '土地', '収益一棟', '収益区分', '店舗・事務所', 'その他'],
  STATUSES: ['販売中', '商談中', '成約', '終了'],

  // 検索結果に出す件数
  MAX_RESULTS: 5,
  // この日数より古いニーズには、新着物件の案内を出さない。0 なら期限なし（「ニーズ終了」で止めるまでずっと案内する）
  NEED_DAYS: 0,
  // 「少しだけ外れ（△）」として出す幅
  SLACK: { budget: 1.1, walk: 3, area: 0.9 },

  // 最新モデル（gemini-flash-latest）は混雑で返事が何分も来ないことがあるため、安定版を先に使う
  GEMINI_DEFAULT_MODEL: 'gemini-2.5-flash',
  // 混雑で使えないときに順に試すモデル（このあと、今使える Flash 系を自動で問い合わせて足す）
  GEMINI_FALLBACKS: ['gemini-2.5-flash-lite', 'gemini-flash-latest']
};

function prop_(key) {
  return PropertiesService.getScriptProperties().getProperty(key) || '';
}

function setProp_(key, value) {
  PropertiesService.getScriptProperties().setProperty(key, String(value));
}

function flag_(key, defaultValue) {
  var v = prop_(key);
  if (v === '') return defaultValue;
  return v === 'true';
}

function now_() {
  return new Date();
}

function fmt_(date, pattern) {
  return Utilities.formatDate(date, CONFIG.TZ, pattern || 'yyyy/MM/dd HH:mm');
}

function randomKey_(len) {
  var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  var s = '';
  for (var i = 0; i < (len || 32); i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}

function webAppUrl_() {
  return prop_('WEBAPP_URL') || (ScriptApp.getService().getUrl() || '');
}

function log_(msg) {
  try {
    sheet_(CONFIG.SHEETS.LOG).appendRow([now_(), String(msg).slice(0, 1000)]);
  } catch (e) {
    console.log(msg);
  }
}
