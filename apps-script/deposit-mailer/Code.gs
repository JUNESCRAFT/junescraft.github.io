/**
 * 준크래프트 고객 메일 발송기 — junescrafting@gmail.com 계정 전용 Apps Script 웹 앱 (하루 100통)
 *
 * 주문 서버(tricheo@gmail.com · order_webapp_v2.gs v33)가 웹훅(POST JSON)으로 보낸 세 가지 손님 메일을
 * 이 계정(junescrafting@gmail.com)의 무료 일일 한도(100통)로 대신 발송한다.
 *   · type 'deposit_confirm'   (기본값) — 입금 확인 메일
 *   · type 'shipping_complete'           — 발송 완료 메일
 *   · type 'review_coupon'               — 후기 감사 3,000원 쿠폰 발급 메일
 * 모든 메일은 `준크래프트 <junescrafting@gmail.com>` 표시로 나간다(name: '준크래프트').
 *
 * 요청(JSON, POST 본문 — 또는 쿼리 token):
 *   { "token": "<DEPOSIT_EMAIL_TOKEN>", "type": "deposit_confirm", "to": "buyer@example.com", "data": { ... } }
 * 응답(JSON):
 *   { "ok": true, "remainingQuota": 97 }
 *   { "ok": false, "reason": "unauthorized" }          토큰 불일치
 *   { "ok": false, "reason": "bad_request" }           형식·값 검증 실패
 *   { "ok": false, "reason": "quota_exceeded", "remainingQuota": 0 }
 *   { "ok": false, "reason": "send_failed" }
 *
 * 개인정보·문구 규칙:
 *   · 고객 주소(동·호수·아파트명·번지)는 절대 넣지 않는다. 메일에 링크는 https://junescraft.github.io 뿐.
 *   · 후기 쿠폰 안내는 전화번호만으로 적용된다는 식의 표현 없이, 주문자명과 연락처가 모두 일치할 때 적용된다는 안내를 쓴다.
 *   · 쿠폰 코드는 없다(주문자명·연락처 일치 시 자동 적용).
 *
 * 배포 방법은 같은 폴더의 README.md 를 본다.
 */

var TOKEN_PROP = 'DEPOSIT_EMAIL_TOKEN';

var TYPE_DEPOSIT = 'deposit_confirm';
var TYPE_SHIPPING = 'shipping_complete';
var TYPE_REVIEW = 'review_coupon';

var BRAND_NAME = '준크래프트';
var CONTACT_EMAIL = 'junescrafting@gmail.com';
var CONTACT_PHONE = '010-3368-5507';
var SITE_URL = 'https://junescraft.github.io';

var SHIPPING_NOTICE = '입금 확인 후 주문 순서대로 순차 발송되며 약 2~3주 걸립니다.';

/* 후기 쿠폰 안내 — v27 안전 문구 그대로. 전화번호만으로 적용된다는 식의 표현 금지 */
var REVIEW_COUPON_NOTE = '다음 회차(13차~) 주문 시 3,000원 후기 쿠폰이 자동 적용돼요 (1인 1장 · 상품 합계 3만 원 이상 · 주문자명과 연락처가 모두 일치할 때)';
var REVIEW_COUPON_RECALL = '※ 반품·환불이 완료되면 후기 쿠폰은 회수됩니다.';

var MAX_ITEMS = 30;
var EMAIL_RE = /^[A-Za-z0-9!#$%&'*+\/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+\/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* 상수 시간 토큰 비교 — 저장된 토큰이 없으면 항상 거부(닫힘) */
function tokenEqual_(given, stored) {
  var a = String(given == null ? '' : given), b = String(stored == null ? '' : stored);
  if (!b || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= (a.charCodeAt(i) ^ b.charCodeAt(i));
  return diff === 0;
}

function isEmail_(v) {
  var s = String(v == null ? '' : v).trim();
  if (!s || s.length > 254) return false;
  var at = s.indexOf('@');
  if (at <= 0 || at > 64 || at !== s.lastIndexOf('@')) return false;
  return EMAIL_RE.test(s);
}

function cleanText_(v, max) {
  if (v == null) return '';
  var t = typeof v;
  if (t !== 'string' && t !== 'number') return '';
  var s = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim();
  if (s.length > max) return '';
  return s;
}

function escHtml_(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function money_(n) {
  var v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function toMoneyInt_(v) {
  var n = Number(v);
  if (!isFinite(n) || n < 0 || n > 100000000) return null;
  return Math.round(n);
}

function normOrderNo_(v) {
  var s = cleanText_(v, 40);
  if (!s || !/^[A-Za-z0-9_-]{4,40}$/.test(s)) return '';
  return s;
}

function normItems_(raw) {
  if (Object.prototype.toString.call(raw) !== '[object Array]') return null;
  var out = [];
  for (var i = 0; i < raw.length && out.length < MAX_ITEMS; i++) {
    var it = raw[i];
    if (!it || typeof it !== 'object') continue;
    var label = cleanText_(it.label, 120);
    var qty = Number(it.qty), amount = Number(it.amount);
    if (!label) continue;
    if (!isFinite(qty) || Math.floor(qty) !== qty || qty < 1 || qty > 999) continue;
    if (!isFinite(amount) || amount < 0 || amount > 100000000) continue;
    out.push({ label: label, qty: Math.round(qty), amount: Math.round(amount) });
  }
  return out.length ? out : null;
}

function normLines_(raw, maxCount, maxLen) {
  var out = [];
  if (Object.prototype.toString.call(raw) !== '[object Array]') return out;
  for (var i = 0; i < raw.length && out.length < maxCount; i++) {
    var s = cleanText_(raw[i], maxLen);
    if (s) out.push(s);
  }
  return out;
}

function qtyOf_(v, items) {
  var q = Number(v);
  if (isFinite(q) && Math.floor(q) === q && q >= 1 && q <= 9999) return q;
  var sum = 0;
  for (var i = 0; i < items.length; i++) sum += items[i].qty;
  return sum || 1;
}

/* ---------- 운송장 → 택배사·조회 주소 (junescraft.github.io trackInfoOf 와 같은 규칙) ---------- */
function defaultCarrier_(num) {
  return /^3651\d{8}$/.test(num) ? 'GS25 편의점택배 (CJ대한통운)' : 'CJ대한통운';
}
function defaultTrackingUrl_(num) {
  if (/^3651\d{8}$/.test(num)) return 'https://www.cvsnet.co.kr/invoice/tracking.do?invoice_no=' + num;
  return 'https://trace.cjlogistics.com/next/tracking.html?wblNo=' + num;
}
/* 넘어온 조회 주소는 이 두 주소 형식(운송장 번호 그대로 붙은 것)만 허용하고, 아니면 기본 주소를 만든다 */
function safeTrackingUrl_(url, num) {
  var u = String(url == null ? '' : url).trim();
  if (u === 'https://www.cvsnet.co.kr/invoice/tracking.do?invoice_no=' + num) return u;
  if (u === 'https://trace.cjlogistics.com/next/tracking.html?wblNo=' + num) return u;
  return defaultTrackingUrl_(num);
}

/* ---------- HTML 공통 조각 ---------- */
function htmlShell_(title, bodyHtml) {
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>'
    + '<body style="margin:0;padding:24px 12px;background:#f4f5f7;">'
    + '<div style="max-width:560px;margin:0 auto;font-family:-apple-system,BlinkMacSystemFont,\'Apple SD Gothic Neo\',\'Malgun Gothic\',\'Noto Sans KR\',Arial,sans-serif;color:#1f2937;">'
    + '<div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;">'
    + '<div style="padding:22px 24px 18px;border-bottom:1px solid #eef0f3;">'
    + '<div style="font-size:13px;font-weight:700;color:#6b7280;letter-spacing:.04em;">' + escHtml_(BRAND_NAME) + '</div>'
    + '<div style="margin-top:6px;font-size:22px;font-weight:800;line-height:1.35;color:#111827;">' + escHtml_(title) + '</div>'
    + '</div>'
    + '<div style="padding:24px;">' + bodyHtml + '</div>'
    + '</div>'
    + '<div style="padding:16px 4px 0;font-size:12px;line-height:1.6;color:#9ca3af;text-align:center;">' + escHtml_(BRAND_NAME) + ' · ' + escHtml_(SITE_URL) + '</div>'
    + '</div></body></html>';
}

function infoTableHtml_(rows) {
  var h = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 20px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;">';
  for (var i = 0; i < rows.length; i++) {
    var border = i ? '1px solid #eef0f3;' : '0;';
    h += '<tr>'
      + '<td style="padding:11px 16px;font-size:13px;color:#6b7280;white-space:nowrap;vertical-align:top;border-top:' + border + '">' + escHtml_(rows[i][0]) + '</td>'
      + '<td style="padding:11px 16px;font-size:15px;font-weight:700;color:#111827;text-align:right;vertical-align:top;word-break:break-all;border-top:' + border + '">' + escHtml_(rows[i][1]) + '</td>'
      + '</tr>';
  }
  return h + '</table>';
}

function itemsTableHtml_(items, withAmount) {
  var h = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 8px;">';
  for (var i = 0; i < items.length; i++) {
    h += '<tr>'
      + '<td style="padding:8px 0;font-size:14px;line-height:1.5;color:#1f2937;' + (i ? 'border-top:1px solid #f1f3f5;' : '') + '">'
      + escHtml_(items[i].label) + ' <span style="color:#6b7280;">×' + items[i].qty + '</span></td>'
      + (withAmount
          ? '<td style="padding:8px 0;font-size:14px;font-weight:700;color:#111827;text-align:right;white-space:nowrap;' + (i ? 'border-top:1px solid #f1f3f5;' : '') + '">' + money_(items[i].amount) + '원</td>'
          : '')
      + '</tr>';
  }
  return h + '</table>';
}

function siteButtonHtml_() {
  return '<div style="margin:22px 0 0;">'
    + '<a href="' + escHtml_(SITE_URL) + '" target="_blank" rel="noopener" style="display:inline-block;padding:11px 18px;background:#111827;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">내 주문 조회·수정</a>'
    + '<div style="margin-top:8px;font-size:12px;color:#9ca3af;">' + escHtml_(SITE_URL) + '</div>'
    + '</div>';
}

function contactFooterHtml_() {
  return '<div style="margin:22px 0 0;padding-top:16px;border-top:1px solid #eef0f3;font-size:13px;line-height:1.7;color:#6b7280;">'
    + '문의: ' + escHtml_(CONTACT_EMAIL) + ' / ' + escHtml_(CONTACT_PHONE) + '<br>' + escHtml_(BRAND_NAME) + ' 드림</div>';
}

/* ---------- ① 입금 확인 메일 ---------- */
function renderDeposit_(d) {
  if (!d || typeof d !== 'object') return null;
  var name = cleanText_(d.name, 60);
  var orderNo = normOrderNo_(d.orderNo);
  var items = normItems_(d.items);
  var depositAmount = toMoneyInt_(d.depositAmount);
  if (!name || !orderNo || !items || depositAmount == null) return null;
  var qty = qtyOf_(d.qty, items);
  var amountLines = normLines_(d.amountLines, 20, 200);

  var subject = '[준크래프트] 입금 확인 완료 · ' + orderNo + ' (' + name + ' 님)';

  var t = [];
  t.push('안녕하세요, ' + name + ' 님!');
  t.push('입금이 정상 확인되었습니다. 아래 내용을 확인해 주세요.');
  t.push('');
  t.push('■ 주문번호: ' + orderNo);
  t.push('■ 주문자: ' + name);
  t.push('■ 입금 확인 금액: ' + money_(depositAmount) + '원');
  t.push('');
  t.push('■ 주문 품목');
  for (var i = 0; i < items.length; i++) {
    t.push('- ' + items[i].label + ' x' + items[i].qty + ' = ' + money_(items[i].amount) + '원');
  }
  t.push('총수량: ' + qty + '개');
  t.push('');
  if (amountLines.length) {
    t.push('■ 결제 내역');
    for (var j = 0; j < amountLines.length; j++) t.push(amountLines[j]);
    t.push('');
  }
  t.push('※ 모든 제품은 주문 후 제작하는 주문제작 상품입니다. ' + SHIPPING_NOTICE);
  t.push('');
  t.push('■ 내 주문 조회·수정');
  t.push(SITE_URL);
  t.push('');
  t.push('문의: ' + CONTACT_EMAIL + ' / ' + CONTACT_PHONE);
  t.push('준크래프트 드림');

  var h = '';
  h += '<p style="margin:0 0 18px;font-size:15px;line-height:1.75;color:#1f2937;">안녕하세요, <b>' + escHtml_(name) + '</b> 님!<br>입금이 정상 확인되었습니다. 아래 내용을 확인해 주세요.</p>';
  h += infoTableHtml_([['주문번호', orderNo], ['주문자', name], ['입금 확인 금액', money_(depositAmount) + '원']]);
  h += '<div style="margin:0 0 6px;font-size:14px;font-weight:800;color:#111827;">주문 품목</div>';
  h += itemsTableHtml_(items, true);
  h += '<div style="font-size:13px;color:#6b7280;margin:0 0 4px;">총수량: ' + qty + '개</div>';
  if (amountLines.length) {
    h += '<div style="margin:22px 0 8px;font-size:14px;font-weight:800;color:#111827;">결제 내역</div>';
    h += '<div style="font-size:13.5px;line-height:1.8;color:#374151;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;padding:12px 16px;">';
    for (var a = 0; a < amountLines.length; a++) h += '<div>' + escHtml_(amountLines[a]) + '</div>';
    h += '</div>';
  }
  h += '<div style="margin:22px 0 0;padding:14px 16px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;font-size:13.5px;line-height:1.7;color:#166534;">'
    + '※ 모든 제품은 주문 후 제작하는 주문제작 상품입니다.<br>' + escHtml_(SHIPPING_NOTICE) + '</div>';
  h += siteButtonHtml_();
  h += contactFooterHtml_();

  return { ok: true, subject: subject, text: t.join('\n'), html: htmlShell_('입금 확인 완료', h) };
}

/* ---------- ② 발송 완료 메일 ---------- */
function renderShipping_(d) {
  if (!d || typeof d !== 'object') return null;
  var name = cleanText_(d.name, 60);
  var orderNo = normOrderNo_(d.orderNo);
  var items = normItems_(d.items);
  var trackingNumber = String(d.trackingNumber == null ? '' : d.trackingNumber).replace(/[^0-9]/g, '');
  if (!name || !orderNo || !items || trackingNumber.length < 9 || trackingNumber.length > 14) return null;
  var carrier = cleanText_(d.carrier, 60) || defaultCarrier_(trackingNumber);
  var trackingUrl = safeTrackingUrl_(d.trackingUrl, trackingNumber);
  var shippedAt = cleanText_(d.shippedAt, 20);
  var qty = qtyOf_(d.qty, items);

  var subject = '[준크래프트] 주문하신 상품이 발송되었습니다 (' + orderNo + ')';

  var t = [];
  t.push('안녕하세요, ' + name + ' 님!');
  t.push('주문하신 상품이 발송되었습니다. 아래 내용을 확인해 주세요.');
  t.push('');
  t.push('■ 주문번호: ' + orderNo);
  t.push('■ 주문자: ' + name);
  t.push('');
  t.push('■ 주문 품목');
  for (var i = 0; i < items.length; i++) t.push('- ' + items[i].label + ' x' + items[i].qty);
  t.push('총수량: ' + qty + '개');
  t.push('');
  t.push('■ 배송 정보');
  t.push('택배사: ' + carrier);
  t.push('송장번호: ' + trackingNumber);
  if (shippedAt) t.push('발송일: ' + shippedAt);
  t.push('');
  t.push('■ 배송 조회');
  t.push('- 주문 조회: ' + SITE_URL);
  t.push('- 택배사 조회: ' + trackingUrl);
  t.push('');
  t.push('문의: ' + CONTACT_EMAIL + ' / ' + CONTACT_PHONE);
  t.push('준크래프트 드림');

  var rows = [['주문번호', orderNo], ['주문자', name], ['택배사', carrier], ['송장번호', trackingNumber]];
  if (shippedAt) rows.push(['발송일', shippedAt]);

  var h = '';
  h += '<p style="margin:0 0 18px;font-size:15px;line-height:1.75;color:#1f2937;">안녕하세요, <b>' + escHtml_(name) + '</b> 님!<br>주문하신 상품이 발송되었습니다. 아래 내용을 확인해 주세요.</p>';
  h += infoTableHtml_(rows);
  h += '<div style="margin:0 0 6px;font-size:14px;font-weight:800;color:#111827;">주문 품목</div>';
  h += itemsTableHtml_(items, false);
  h += '<div style="font-size:13px;color:#6b7280;margin:0 0 4px;">총수량: ' + qty + '개</div>';
  h += '<div style="margin:22px 0 8px;font-size:14px;font-weight:800;color:#111827;">배송 조회</div>';
  h += '<div style="background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;padding:14px 16px;">'
    + '<div style="font-size:13.5px;line-height:1.8;color:#374151;">주문 조회: <a href="' + escHtml_(SITE_URL) + '" target="_blank" rel="noopener" style="color:#1d4ed8;word-break:break-all;">' + escHtml_(SITE_URL) + '</a></div>'
    + '<div style="font-size:13.5px;line-height:1.8;color:#374151;">택배사 조회: <a href="' + escHtml_(trackingUrl) + '" target="_blank" rel="noopener" style="color:#1d4ed8;word-break:break-all;">' + escHtml_(trackingUrl) + '</a></div>'
    + '</div>';
  h += siteButtonHtml_();
  h += contactFooterHtml_();

  return { ok: true, subject: subject, text: t.join('\n'), html: htmlShell_('주문하신 상품이 발송되었습니다', h) };
}

/* ---------- ③ 후기 감사 3,000원 쿠폰 발급 메일 ---------- */
function renderReviewCoupon_(d) {
  if (!d || typeof d !== 'object') return null;
  var name = cleanText_(d.name, 60);
  var orderNo = normOrderNo_(d.orderNo);
  var productName = cleanText_(d.productName, 200);
  if (!name || !orderNo || !productName) return null;

  var subject = '[준크래프트] 소중한 후기 감사합니다! 3,000원 쿠폰이 발급되었습니다';

  var t = [];
  t.push('안녕하세요, ' + name + ' 님!');
  t.push('소중한 후기를 남겨 주셔서 진심으로 감사합니다.');
  t.push('후기 감사 쿠폰(3,000원)이 발급되었습니다.');
  t.push('');
  t.push('■ 주문자: ' + name);
  t.push('■ 주문번호: ' + orderNo);
  t.push('■ 작성 상품명: ' + productName);
  t.push('');
  t.push('■ 3,000원 후기 쿠폰 안내');
  t.push(REVIEW_COUPON_NOTE);
  t.push('');
  t.push(REVIEW_COUPON_RECALL);
  t.push('');
  t.push('■ 내 주문 조회·수정');
  t.push(SITE_URL);
  t.push('');
  t.push('문의: ' + CONTACT_EMAIL + ' / ' + CONTACT_PHONE);
  t.push('준크래프트 드림');

  var h = '';
  h += '<p style="margin:0 0 18px;font-size:15px;line-height:1.75;color:#1f2937;">안녕하세요, <b>' + escHtml_(name) + '</b> 님!<br>소중한 후기를 남겨 주셔서 진심으로 감사합니다.<br>후기 감사 쿠폰(3,000원)이 발급되었습니다.</p>';
  h += infoTableHtml_([['주문자', name], ['주문번호', orderNo], ['작성 상품명', productName]]);
  h += '<div style="margin:0 0 8px;font-size:14px;font-weight:800;color:#111827;">3,000원 후기 쿠폰 안내</div>';
  h += '<div style="margin:0 0 12px;padding:16px;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;font-size:14.5px;font-weight:700;line-height:1.7;color:#92400e;">' + escHtml_(REVIEW_COUPON_NOTE) + '</div>';
  h += '<div style="margin:0 0 4px;font-size:13px;line-height:1.7;color:#6b7280;">' + escHtml_(REVIEW_COUPON_RECALL) + '</div>';
  h += siteButtonHtml_();
  h += contactFooterHtml_();

  return { ok: true, subject: subject, text: t.join('\n'), html: htmlShell_('후기 감사 3,000원 쿠폰이 발급되었습니다', h) };
}

/* ---------- 웹 앱 엔드포인트 ---------- */
function doGet() {
  return out_({ ok: true, service: 'junescraft-customer-mailer' });
}

function doPost(e) {
  try {
    var p = (e && e.parameter) || {};
    var body = {};
    try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { body = {}; }
    if (!body || typeof body !== 'object' || Object.prototype.toString.call(body) === '[object Array]') body = {};

    var given = body.token != null ? String(body.token) : (p.token != null ? String(p.token) : '');
    var stored = '';
    try { stored = String(PropertiesService.getScriptProperties().getProperty(TOKEN_PROP) || ''); } catch (eP) { stored = ''; }
    if (!tokenEqual_(given, stored)) return out_({ ok: false, reason: 'unauthorized' });

    /* type 이 없으면 deposit_confirm (이전 버전 호환) */
    var type = String(body.type == null ? '' : body.type).trim() || TYPE_DEPOSIT;
    if (type !== TYPE_DEPOSIT && type !== TYPE_SHIPPING && type !== TYPE_REVIEW) return out_({ ok: false, reason: 'bad_request' });

    var to = String(body.to == null ? '' : body.to).trim();
    if (!isEmail_(to)) return out_({ ok: false, reason: 'bad_request' });

    var data = (body.data && typeof body.data === 'object' && Object.prototype.toString.call(body.data) !== '[object Array]') ? body.data : null;
    var mail = null;
    if (type === TYPE_DEPOSIT) mail = renderDeposit_(data);
    else if (type === TYPE_SHIPPING) mail = renderShipping_(data);
    else mail = renderReviewCoupon_(data);
    if (!mail || !mail.ok || !mail.subject || !mail.text || !mail.html) return out_({ ok: false, reason: 'bad_request' });

    var quota = 0;
    try { quota = Number(MailApp.getRemainingDailyQuota()); } catch (eQ) { quota = 0; }
    if (!isFinite(quota)) quota = 0;
    if (quota <= 0) return out_({ ok: false, reason: 'quota_exceeded', remainingQuota: 0 });

    MailApp.sendEmail(to, mail.subject, mail.text, {
      name: BRAND_NAME,
      htmlBody: mail.html,
      replyTo: CONTACT_EMAIL
    });

    var left = quota - 1;
    try { var after = Number(MailApp.getRemainingDailyQuota()); if (isFinite(after)) left = after; } catch (eQ2) {}
    return out_({ ok: true, remainingQuota: left });
  } catch (err) {
    try { console.error(String(err && err.stack ? err.stack : err)); } catch (e1) {}
    return out_({ ok: false, reason: 'send_failed' });
  }
}
