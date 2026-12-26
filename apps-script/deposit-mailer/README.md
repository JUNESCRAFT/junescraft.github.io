# 준크래프트 고객 메일 발송기 (`junescrafting@gmail.com` 계정 전용)

주문 서버(`tricheo@gmail.com` Apps Script · `order_webapp_v2.gs` v33)가 웹훅으로 보낸 손님 메일을
**`junescrafting@gmail.com` 계정의 무료 일일 한도(100통)**로 대신 발송하는 별도 Apps Script 웹 앱입니다.
주문 확인 메일(`tricheo@gmail.com` 계정 · 100통/일)과 합쳐 하루 **200통**까지 무료로 보낼 수 있습니다.

모든 메일은 `준크래프트 <junescrafting@gmail.com>` 표시로 나갑니다(`MailApp.sendEmail` 의 `name: '준크래프트'`).

## 보내는 메일 3종 (`type`)

| `type` | 메일 | 언제 | 주문 서버 상태 열 |
|---|---|---|---|
| `deposit_confirm` (기본값) | 입금 확인 메일 | 카카오뱅크 입금 SMS 자동 매칭 직후 | `12차_홈페이지` **X열 `입금메일상태`** |
| `shipping_complete` | 발송 완료 메일 | `택배발송`(Q열)이 배송완료·발송완료·배송중 + 송장번호 있을 때 (`flushPendingShippingEmails`) | `12차_홈페이지` **Y열 `발송메일상태`** |
| `review_coupon` | 후기 감사 3,000원 쿠폰 발급 메일 | 후기 저장·쿠폰장부 기록 성공 직후 | `후기` 탭 **M열 `후기메일상태`** |

> 기존 `A~W`열(23열)·`후기` `A~L`열(12열) 구조는 그대로입니다. 새 열은 맨 끝에만 붙습니다.

## 배포 방법 (최초 1회)

### 1. `junescrafting@gmail.com` 계정에 웹 앱 만들기
1. 브라우저에서 **junescrafting@gmail.com** 으로 로그인 → <https://script.google.com> → **새 프로젝트**.
2. 프로젝트 이름을 `준크래프트 고객 메일 발송기` 로 바꾸고, 기본 `Code.gs` 내용을 전부 지운 뒤 이 폴더의 [`Code.gs`](./Code.gs) 내용을 그대로 붙여넣고 저장.
3. **프로젝트 설정** → **스크립트 속성** → `스크립트 속성 추가`:
   - 속성: `DEPOSIT_EMAIL_TOKEN`
   - 값: 임의의 32자 영문·숫자 토큰 (예: 터미널에서 `openssl rand -hex 16` 한 줄). **이 값은 공개 저장소·채팅에 적지 않습니다.**
4. **배포** → **새 배포**:
   - 유형: **웹 앱**
   - 실행 계정: **나(junescrafting@gmail.com)**
   - 액세스 권한: **모든 사용자(Anyone)**
   - 배포 → 권한 승인(이 계정으로 메일 보내기 허용).
5. 표시되는 **웹 앱 URL** (`https://script.google.com/macros/s/…/exec`)을 복사.

### 2. 주문 서버(`tricheo@gmail.com` Apps Script · v33)에 연결
1. <https://script.google.com> 에서 주문 서버 프로젝트(`준크래프트 주문접수 …`)를 열고 `order_webapp_v2.gs` 를 **v33**으로 올린 뒤 같은 배포 ID로 새 버전 배포.
2. **프로젝트 설정** → **스크립트 속성** 에 두 개를 추가:
   - `DEPOSIT_EMAIL_WEBHOOK_URL` = 1-5의 웹 앱 URL
   - `DEPOSIT_EMAIL_WEBHOOK_TOKEN` = 1-3의 `DEPOSIT_EMAIL_TOKEN` 과 같은 값
   *(또는 편집기에서 `setDepositEmailWebhookConfig(url, token)` 를 1회 실행해도 됩니다.)*
3. 편집기에서 아래를 1회 실행:
   - `setupDepositEmailColumns()` — `12차_홈페이지` X·Y열 머리글(`입금메일상태`·`발송메일상태`)과 `후기` M열 머리글(`후기메일상태`)만 추가(기존 열·행은 건드리지 않음).
   - `ensureDepositEmailTriggers_()` — 매일 **09:10 `flushPendingDepositEmails` · 09:20 `flushPendingShippingEmails` · 09:30 `flushPendingReviewCouponEmails`** (KST) 대기 메일 재발송 트리거 3개 생성(중복 생성 안 함).

### 3. 동작 확인 (실제 손님 메일 없이)
- 이 발송기 편집기에서 `doGet()` 실행 → `{ ok: true, service: 'junescraft-customer-mailer' }`.
- 주문 서버 편집기에서 `flushPendingDepositEmails()` / `flushPendingShippingEmails()` / `flushPendingReviewCouponEmails()` 를 수동 실행하면 대기 중인 행만 처리합니다(없으면 `{ ok:true, pending:0, sent:0, … }`).

## 웹훅 계약

요청 — `POST` JSON:
```json
{
  "token": "<DEPOSIT_EMAIL_TOKEN>",
  "type": "deposit_confirm",
  "to": "buyer@example.com",
  "data": { "...": "..." }
}
```

응답 — JSON:

| 응답 | 뜻 |
|---|---|
| `{ "ok": true, "remainingQuota": 97 }` | 발송 완료 |
| `{ "ok": false, "reason": "unauthorized" }` | 토큰 불일치(메일 발송 안 함) |
| `{ "ok": false, "reason": "bad_request" }` | `type`·`to`·`data` 형식 검증 실패 |
| `{ "ok": false, "reason": "quota_exceeded", "remainingQuota": 0 }` | 오늘 100통 소진(주문 서버는 `대기(한도초과)`로 두고 다음 날 재시도) |
| `{ "ok": false, "reason": "send_failed" }` | 예기치 못한 발송 오류 |

`data` 모양:
- `deposit_confirm`: `{ name, orderNo, items: [{label, qty, amount}], qty, depositAmount, amountLines: ["상품 정가: …", "총 결제 금액: …"] }`
- `shipping_complete`: `{ name, orderNo, items, qty, carrier, trackingNumber, trackingUrl, shippedAt }`
- `review_coupon`: `{ name, orderNo, productName }`

## 주문 서버 쪽 대기 메일 재발송 (`admin action`)

`order_webapp_v2.gs` 의 웹 앱 URL로 아래 action 을 보내면 대기 행을 다시 보냅니다.
토큰은 스크립트 속성 `ADMIN_API_TOKEN`(있으면) 또는 기존 `DEPOSIT_WEBHOOK_TOKEN`.

```json
{ "action": "send_shipping_emails", "token": "<admin token>" }
{ "action": "send_pending_emails", "token": "<admin token>", "what": "all|deposit|shipping|review" }
```

## 상태값 (`입금메일상태` / `발송메일상태` / `후기메일상태`)

| 값 | 뜻 |
|---|---|
| *(빈칸)* | 아직 처리 전 |
| `발송중 YYYY-MM-DD HH:mm` | 발송 선점 중(30분 넘으면 재시도 후보) |
| `발송완료 YYYY-MM-DD HH:mm` | 발송 완료 — **다시 보내지 않음** |
| `미입력(생략)` | 주문서에 이메일이 없어 생략 — 다시 보내지 않음 |
| `대기(미설정)` | 웹훅 URL·토큰이 없거나 토큰이 거부됨 |
| `대기(한도초과)` | 그날 100통 소진 — 다음 날 재발송 |
| `대기(오류)` | 일시 오류 — 다음 날 재발송 |

## 문구·개인정보 규칙

- 고객 주소(동·호수·아파트명·번지)는 **어떤 메일에도 넣지 않습니다.** 링크는 `https://junescraft.github.io` 와 택배사 조회 주소뿐입니다.
- 입금 확인 메일에는 `입금 확인 후 주문 순서대로 순차 발송되며 약 2~3주 걸립니다.` 안내가 들어갑니다.
- 후기 쿠폰 안내는 `다음 회차(13차~) 주문 시 3,000원 후기 쿠폰이 자동 적용돼요 (1인 1장 · 상품 합계 3만 원 이상 · 주문자명과 연락처가 모두 일치할 때)` 이며, 전화번호만으로 적용된다는 식의 표현은 쓰지 않습니다. 쿠폰 코드도 없습니다.
