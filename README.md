# 송파 테니스 예약 자동화 (Songpa Tennis Reservation Automation) 🎾

**잠실유수지 테니스장** (송파구체육회) 전용 자동 예약 + 결제 시스템.
예약 폼 자동화부터 NICE PAY → 네이버페이 → PIN 키패드 입력까지 end-to-end 자동화.

Playwright (Edge) + stealth + Tesseract OCR (CAPTCHA + PIN 키패드) + Discord 웹훅 알림.

## 🕙 접수 시간 (매우 중요)

- **월 1회 선착순 창구: 매월 20일 10:00~18:00** (송파구민 우선 / 다음달 슬롯 오픈)
- **사이트 예약 기능 활성화 시간대: 매일 10:00~18:00** (매크로 방지 목적 추정)

### 슬롯 상태 클래스
| 상태 | 클래스 | 의미 | 가용성 |
|------|-------|------|--------|
| 예약완료 | `.status_g` | 이미 타인이 예약 완료 (영구) | ❌ 불가 (재개 안 됨) |
| 접수불가시간 | `.status_e` | 현재 시각이 사이트 잠금 시간대 (일시) | ⚠️ 슬롯 자체는 가용 — 10시 잠금 풀리면 접수 가능 |
| 접수중 | (기타 / 신청 버튼) | 바로 접수 가능 | ✅ 스크립트 타겟 |

→ **핵심 구분**: `status_e`는 "매진"이 아니라 "지금은 접수 불가". 밤/새벽에 `status_e`로 보이던 슬롯이 다음날 10시에 접수 가능으로 돌아옴.

### 운영 규칙
- 20일 외 다른 날도 10:00~18:00 사이엔 **남은 슬롯 + 취소 복귀분**이 `status_e` → 접수중으로 전환되어 예약 가능
- 18시 이후엔 캘린더의 남은 슬롯이 모두 `status_e`(접수불가시간)로 잠겨 스크립트 실행 불가 → **테스트/실전 모두 10~18시 사이에 실행**
- 실전 예약: 20일 09:55 작업스케줄러 등록 (`run.bat`) → 정각 진입
- 코트 자체의 유효 슬롯은 06/08/10/12/14/16/18/20시(총 8개) 모두 실제 이용 가능 — `PREFERRED_HOURS`는 이 중 사용자가 이용하고 싶은 시간대의 화이트리스트

---

## 🎯 전체 플로우

```
1. 로그인 (송파구체육회)
   ↓
2. 장바구니 좀비 정리 (clearCart: 이전 실행 잔여분 삭제)
   ↓
3. 정각 대기 → 예약 페이지 진입
   ↓
4. 그리디 슬롯 선택 (점수 기반) — 루프 시작
   │
   ├─ 슬롯 신청 버튼 클릭 → wait_team.php (CAPTCHA 폼)
   ├─ CAPTCHA OCR → agr1/agr2 체크 → hole_num 라디오 선택
   ├─ 1단계 제출 (.btn_sub_blue1) → s07.od.cart.php (확인 페이지)
   ├─ 2단계 제출 (.btn_sub_blue1) → my.od.pay_new.php (장바구니 진입) ✅
   │
   ├─ [결제 1차 — 카드간편결제] pay_new.php "결제하기" → NICE PAY 모달
   ├─   #checkAgreementAll → "모두 동의 후 진행" → "간편결제" → "네이버페이" → "다음"
   ├─   "네이버페이 결제수단" 팝업: span.check-btn[data-chk="navrpay_type_card"] 체크 → #naverpay_use
   ├─   → pay.naver.com 팝업 → (nid 로그인) → 동의 결제 → PIN → 결제 응답
   ├─
   ├─ ❓ 실패 감지 (EP07 등) → 팝업 닫고 pay_new.php 재진입
   ├─
   ├─ [결제 2차 — 포인트/머니 충전결제 fallback]
   ├─   "네이버페이 결제수단" 팝업: 카드 체크 생략 (네이버 포인트 기본 체크 유지) → #naverpay_use
   ├─   → m.pay.naver.com 팝업 (머니 충전결제 기본 선택) → 동의 결제 → PIN
   │
   ├─ [공통 PIN 입력]
   ├─ SecureKeyboard 12개 버튼 → 각 span 스크린샷 → Tesseract OCR → 숫자↔위치 맵
   ├─ PIN 6자리를 위치 순서대로 클릭 (키로거 방지 랜덤 레이아웃 극복)
   ↓
5. 결제 결과 감지 (dialog) → Discord 알림 → 다음 슬롯
```

---

## ⚠️ 알려진 이슈

### EP07 결제 거절 (해결: 포인트/머니 fallback)

```
club.esongpa.or.kr/plugin/pg/nicepay_lite/pay_new2.proc.php
  → 결제실패 - 코드:EP07 / 사유: (공란)
```

- **원인**: 등록 카드(신한 SOL트래블 체크)가 송파 NICE Pay Lite merchant에서 반복 거절. Chromium/Edge 무관. Naver URL은 `resultCode=Success` → 송파 측 PG 콜백(`pay_new2.proc.php`)이 거절.
- **해결**: 카드 직결 대신 **네이버페이 "포인트/머니 충전결제"** 경로로 우회. Naver Pay Money로 충전 후 Money로 결제되어 송파 측은 Naver Pay Money 거래로만 보게 됨 → merchant 규칙 우회. 2026-04-21 수동 검증 + 2026-04-22 자동화 fallback 경로 구현 완료.
- **구현**: `finalizePayment`는 **카드 먼저 시도 → 실패 시 pay_new.php 복귀 후 머니 재시도**. `attemptPaymentMethod(page, slot, state, 'card'|'money')`로 분리되어 "네이버페이 결제수단" 팝업에서 카드 체크 여부만 분기.

### 접수 시간 외 실행 (가용 슬롯 0)

- 매일 18:00 이후 ~ 다음날 10:00 전까지 **남은 슬롯은 모두 `status_e`(접수불가시간)** + 기존 예약은 `status_g`(예약완료)
- `status_e`는 "매진"이 아니라 "시간 잠김"이므로 10시 이후 접수 가능으로 복귀됨
- `collectSlots` 로그에 `가용=0, 상태별={"class=\"status_g\"":150,"class=\"status_e\"":98}` 패턴이 보이면 접수 시간 외 실행 — **잠금 해제 시(10시) 재실행하면 status_e 슬롯이 접수 가능 상태로 전환되어 있을 것**

---

## 🤖 핵심 로직 ([index.js](./index.js))

### 1. 시간 동기화 + 정밀 대기
- `getOffset()` — HEAD 요청으로 서버 시간 오프셋 계산
- 오픈 예정시각 - 5초부터 1초 단위 대기, -500ms부터 10ms 폴링

### 2. 슬롯 카테고리 분류 `categorize(dayIdx, hour, fullDate, holidaySet)`
| 조건 | 카테고리 |
|------|---------|
| 토(6)/일(0) **또는 공휴일** | `weekend` |
| 평일 hour≥18 | `weekdayNight` |
| 그 외 (평일 낮) | `weekday` |

**공휴일 판단**: start() 초기에 공공데이터 특일 API(`getRestDeInfo`)를 1회 호출해 해당 월의 공휴일 Set을 캐시. `fullDate`('YYYY-MM-DD')가 Set에 포함되면 `weekend`로 분류됨. API 실패 시 빈 Set fallback — 요일 기반 분류만 작동.

### 3. 선호도 설정 (사용자 구체 요구사항)
```js
PREFERRED_HOURS: {
    weekdayNight: [20],                  // 화/목 20:00~22:00만
    weekend: [10, 12, 14, 16, 18],       // 주말/공휴일 주간~이른 저녁
    weekday: []                          // 공휴일 아닌 평일 낮은 절대 금지 (공휴일은 categorize()가 weekend로 자동 분류)
}
CATEGORY_BONUS: { weekend: 60, weekdayNight: 50, weekday: -500 }
CATEGORY_CAPS:  { weekdayNight: 1, weekend: 1, weekday: 1 } // 주당 카테고리별 캡
WEEKLY_TARGET: 2   // 주 2건 목표
MONTHLY_CAP: 8     // 월 8건 = 사이트 규정
```

### 4. 점수 함수 `scoreSlot()`
```
score = baseWeekPriority + categoryBonus + dayBonus + dateTiebreak + sameHourPenalty

baseWeekPriority: 이 주 예약 0건→1000, 1건→500, 2건→제외
categoryBonus:    weekend +60, weekdayNight +50, weekday -500 (사실상 배제)
dayBonus:         TARGET_DAYS [화,목] 포함 시 +100
dateTiebreak:     -weekIdx*0.1 - dayIdx*0.01 (빠른 날 우선)
sameHourPenalty:  같은 주 같은 시간 이미 잡힘 -5 (시간 다양화)
```

> `dayIdx`는 HTML 컬럼이 아니라 **`new Date(fullDate).getDay()` 결과**로 재계산 — 테이블 구조 변경에도 견고.

### 5. 예약 2단계 제출 `reserveSlot()`
```
wait_team.php (CAPTCHA 폼)
  → CAPTCHA OCR (Tesseract, 6자리 숫자 검증, 틀리면 #captcha_reload 후 재시도)
  → agr1/agr2 체크 + hole_num:not(:disabled) 라디오 클릭
  → 1단계 .btn_sub_blue1 클릭
cart.php (신청정보 확인 페이지)
  → 알림 감지 ("담겨있다"/"이미"/"장바구니 페이지로" → 중복 스킵)
  → 2단계 .btn_sub_blue1 클릭
pay_new.php (성공 = 장바구니 진입 확정)
```

### 6. 결제 플로우 `finalizePayment()` — 카드 → 머니 fallback
- 래퍼: `attemptPaymentMethod('card')` 시도 → 실패 시 팝업 정리 + `pay_new.php` 복귀 → `attemptPaymentMethod('money')` 재시도
- `attemptPaymentMethod(page, slot, state, method)`:
  - pay_new.php "결제하기" → NICE PAY 모달 (`web.nicepay.co.kr` iframe)
  - `#checkAgreementAll` 체크 → "모두 동의 후 진행"
  - "간편결제" → "네이버페이" → "다음"
  - "네이버페이 결제수단" 팝업에서 분기:
    - `method === 'card'`: `span.check-btn[data-chk="navrpay_type_card"]` 체크
    - `method === 'money'`: 체크 생략 (네이버 포인트 기본 체크 유지)
  - `#naverpay_use` 클릭 → 팝업 오픈
    - card: `pay.naver.com/instantPay/partners/checkout/...`
    - money: `m.pay.naver.com/instantPay/nfPayment/...` (머니 충전결제 기본 선택)
  - 팝업 뷰포트 `{width:800, height:1000}` (PIN 키패드 우측 컬럼 잘림 방지)
  - `nid.naver.com/nidlogin` 감지 시 `#id`/`#pw` 자동 로그인 (2FA 시 3분 수동 대기)
  - "동의하고 결제하기" → PIN 화면 → OCR 매핑으로 입력
- 성공 판정: dialog 메시지에 `실패/오류/EP0/취소` 없음 → true
- 실패 시 카드 → 머니 fallback은 `finalizePayment` 상위에서 자동 재시도

### 7. PIN 키패드 OCR 처리 `mapKeypad()`
**문제**: Naver Pay SecureKeyboard는 base64 PNG + CSS `background-position`으로 숫자 렌더링 (키로거 방지). 모든 버튼이 같은 스프라이트를 가리키지만 position이 다름. DOM에는 숫자 텍스트가 없음.

**해결**:
```
1. button.SecureKeyboard_key__jGpA_ 12개 쿼리
2. 각 버튼의 span[class*="SecureKeyboard_number"] 개별 스크린샷
3. Tesseract OCR (single char mode, 화이트리스트 0-9)
4. {digit: buttonIndex} 맵 구축 — 매 실행마다 랜덤 배치 해결
5. PIN 6자리 순서대로 해당 인덱스 버튼 클릭
```

### 8. Dialog 핸들러 (중요)
```js
// start()에서 딱 1번만 등록 (다중 등록 시 같은 dialog를 중복 accept하면서 크래시)
page.on('dialog', async d => {
    dialogState.last = d.message();
    try { await d.accept(); } catch (e) {}
});
// 팝업도 개별 등록 필요 (popup은 별도 Page 객체)
naverPopup.on('dialog', async d => { dialogState.last = d.message(); try { await d.accept(); } catch (e) {} });
```

---

## 🧩 셀렉터 맵 (실제 검증된 값)

| 페이지 / 단계 | 요소 | 셀렉터 |
|--------------|-----|-------|
| 로그인 | ID | `#login_id` |
| 로그인 | PW | `.pw` |
| 로그인 | 버튼 | `.btn-login` |
| 캘린더 | 주 | `.tbl_scm1 tbody tr` |
| 캘린더 | 요일 | `td` (colIdx 0=일 … 6=토) |
| 캘린더 | 날짜 | `h6` |
| 캘린더 | 시간 슬롯 | `ul li` |
| 슬롯 불가 | 클래스 | `.status_g`(예약완료·영구), `.status_e`(접수불가시간·잠금 해제 시 복귀), `.status_r` |
| 슬롯 불가 | 텍스트 | "예약완료" / "접수불가시간" |
| wait_team 약관 | 동의 | `input[name="agr1"]`, `input[name="agr2"]` (**agree1 아님!**) |
| wait_team | 코트 | `input[name="hole_num"]:not(:disabled)` |
| CAPTCHA | 이미지 | `#captcha_img` |
| CAPTCHA | 입력 | `#captcha_key` |
| CAPTCHA | 새로고침 | `#captcha_reload` |
| 신청 | 최종 버튼 | `.btn_sub_blue1` |
| 장바구니 삭제 | — | `a:has-text("삭제"), button:has-text("삭제"), input[value="삭제"]` |
| NICE PAY 모달 | 전체동의 | `#checkAgreementAll` |
| NICE PAY 모달 | 모두 동의 | `button:has-text("모두 동의 후 진행")` |
| NICE PAY 모달 | 간편결제 | `button:text-is("간편결제")` 등 |
| NICE PAY 모달 | 네이버페이 | `button:has-text("네이버페이")` |
| NICE PAY 모달 | 다음 | `button:has-text("다음")` |
| NICE PAY 모달 2 | 카드 체크 (1차) | `span.check-btn[data-chk="navrpay_type_card"]` |
| NICE PAY 모달 2 | 포인트 기본 체크 (2차) | 별도 조작 없음 (네이버 포인트 기본 선택 유지) |
| NICE PAY 모달 2 | 확인/이동 | `#naverpay_use` (class `twinButton choose`) |
| 네이버 로그인 | ID | `#id` |
| 네이버 로그인 | PW | `#pw` |
| 네이버페이 팝업 | 동의 결제 | `button:has-text("동의하고 결제하기")` |
| PIN 키패드 | 키 | `button.SecureKeyboard_key__jGpA_` (OCR로 숫자 맵 구축) |

---

## 📁 파일 구조

```
songpa-tennis-auto/
├── index.js                메인 자동화 엔진 (핵심 로직 + 공휴일 API + categorize + 결제)
├── hunt.js                 취소 사냥 단일 실행용 래퍼 (10~18시 30분 간격 spawn, 개발/테스트용)
├── run.bat                 월간 스케줄용 (SongpaTennis_Monthly, index.js 일반 모드)
├── run-hunt.bat            Hunt 실행 본체 (prune-log → CANCEL_HUNT=true → node index.js)
├── run-hunt.vbs            Hunt 스케줄 런처 — run-hunt.bat을 cmd 창 숨김 모드로 호출
├── state.json              회차 간 영속 상태 — `_sch_sym`(YYYY-MM) + 결제 확정 슬롯 누적 (MONTHLY_CAP 추적)
├── scripts/
│   ├── show-state.js       `npm run state` — state.json을 보기 좋게 출력
│   └── prune-log.js        bat에서 호출, 지정 로그 파일의 today 라인 제거 (yesterday-and-earlier 보존)
├── .env                    민감 정보 + 동작 플래그 (HOLIDAY_API_KEY 포함)
├── package.json            playwright-extra, puppeteer-extra-plugin-stealth, tesseract.js, dotenv
├── eng.traineddata         Tesseract 영어 학습 데이터 (CAPTCHA + PIN OCR)
├── logs/
│   ├── monthly.log         월간 스케줄(run.bat) 실행 로그 append
│   ├── hunt.log            Hunt 스케줄(run-hunt.bat) 실행 로그 append
│   └── prune.log           prune-log.js 가지치기 결과 (hunt.log와 분리 — 동일 파일에 redirect 시 EBUSY 발생)
├── screenshots/
│   ├── reserved/           장바구니 담김 확인 스크린샷
│   ├── errors/             실패 지점별 스크린샷
│   ├── dry_run/            DRY_RUN=true에서 슬롯 선택 시
│   ├── diag/               진단용 (paynew, modal, popup, pin 덤프)
│   └── calendar/           TEST_MODE 전체 캘린더 (success_res.png)
└── README.md
```

---

## ⚙️ `.env` 환경 변수

```
USER_ID="ljy9969"           # 송파구체육회 계정
USER_PW="..."               # 특수문자 포함 시 반드시 따옴표로 감싸기
DRY_RUN=false               # true → 실제 예약 안 하고 스크린샷만
TEST_MODE=false             # true → 오픈시각 무시, 5초 후 즉시 실행 + 1건만 시도 + 선호도 필터 완화
WINDOW_X=973                # 브라우저 창 X 좌표 (가상 데스크톱 기준)
WINDOW_Y=1454               # 브라우저 창 Y 좌표
DISCORD_WEBHOOK=https://discord.com/api/webhooks/...   # 단계별 알림용
NAVER_PAY_PIN=323893        # 네이버페이 6자리 비밀번호 (SecureKeyboard OCR로 입력)
NAVER_ID=qqyun15            # 네이버 로그인 자동화용 ID
NAVER_PW="..."              # 네이버 로그인 자동화용 PW
RECEIPT_PHONE=01099139339   # 현금영수증용 휴대폰 번호 (포인트/머니 결제 시 필요 가능)
HOLIDAY_API_KEY=...         # data.go.kr 특일정보 API 서비스키 (공휴일을 weekend로 분류)
```

### 공휴일 API (공공데이터포털)
- 엔드포인트: `http://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo`
- 쿼리: `serviceKey`, `solYear`(YYYY), `solMonth`(MM)
- XML 응답에서 `<isHoliday>Y</isHoliday>` + `<locdate>YYYYMMDD</locdate>` 추출 → `Set<'YYYY-MM-DD'>`
- 예) 2026-05: `05-01(노동절)`, `05-05(어린이날)`, `05-24(부처님오신날)`, `05-25(대체공휴일)`
- 키 미설정 / API 오류 시 빈 Set fallback → 요일 기반 분류로 정상 진행

> ⚠️ **테스트/실전 실행은 평일 10:00~18:00 사이**. 이 시간대 외엔 사이트가 예약 기능을 잠가 모든 슬롯이 `status_e`로 나오며 가용=0. 월 1회 접수 창구(매월 20일 10~18시)가 열리면 다음달 슬롯이 오픈되고, 그 외 평일엔 취소분을 잡을 수 있음.

### 모니터 좌표 확인 (Windows PowerShell)
```powershell
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Screen]::AllScreens | Select-Object DeviceName, Primary, `
    @{N='X';E={$_.Bounds.X}}, @{N='Y';E={$_.Bounds.Y}}, `
    @{N='Width';E={$_.Bounds.Width}}, @{N='Height';E={$_.Bounds.Height}}
```

---

## 🎯 취소 사냥 루프 (`hunt.js`)

기존 `예약완료` 슬롯이 타인의 취소로 `가용`으로 복귀될 때를 잡기 위해, 사이트 기능 활성화 시간대(평일 09~18시) 동안 30분 간격으로 `index.js`를 spawn하는 래퍼.

```bash
node hunt.js
```

- 09시 이전 실행 시 09시까지 대기, 18시 도달 시 종료
- 30분 간격으로 `index.js`에 `CANCEL_HUNT=true` 환경변수를 세팅해 spawn
- `CANCEL_HUNT=true`면 `index.js`는:
  - 오픈 시간 대기 없이 즉시 진입 (TEST_MODE처럼)
  - **`headless: true`로 실행** (UI 노출 없이 백그라운드)
  - `PREFERRED_HOURS` 필터 **정상 적용** (사용자 선호 시간만 잡음)
  - `MONTHLY_CAP`까지 허용 (TEST_MODE의 1건 제한 없음)
  - 안전장치(`DRY_RUN 강제`) 우회 — **실제 결제 진행**
- Discord 웹훅으로 시작/종료 알림

### 안전장치: `TEST_MODE=true`는 DRY_RUN을 강제 true로 덮음

```
TEST_MODE=true + DRY_RUN=false + !CANCEL_HUNT → DRY_RUN=true 강제 + 경고 로그
```
수동 테스트에서 `.env`에 실수로 남은 설정으로 실제 결제가 되지 않도록 보호. 실전 결제가 필요하면 `CANCEL_HUNT=true`를 명시적으로 설정해야 함.

---

## 💻 셋업 및 실행

1. **Node.js LTS 설치**
2. **의존성 설치**:
    ```powershell
    npm install
    npx playwright install msedge
    ```
   (Edge 채널 사용. 시스템 Edge가 이미 설치되어 있으면 생략 가능)
3. **`.env` 작성** (위 참조)
4. **실행 방법**:

    | 용도 | 명령 | `.env` 설정 | 비고 |
    |------|------|-------------|------|
    | 안전 테스트 (DRY_RUN 자동) | `node index.js` | `TEST_MODE=true` | 안전장치가 `DRY_RUN`을 강제 true로 덮음 |
    | 수동 DRY_RUN | `node index.js` | `DRY_RUN=true` (TEST_MODE=false) | 월간 접수일이 아니면 즉시 종료 |
    | 수동 실전 월간 | `node index.js` | `DRY_RUN=false, TEST_MODE=false` | 그날이 접수일(20일 이후 첫 평일)일 때만 진행 |
    | 수동 실전 Hunt | `CANCEL_HUNT=true node index.js` | — | headless + 즉시 진입 + 선호 시간만 |
    | 개발용 Hunt 루프 (터미널) | `node hunt.js` | — | 10~18시 30분 간격 spawn, Discord 알림 포함 |
    | **이번 달 예약 현황 조회** | `npm run state` | — | `state.json` 읽어 결제 확정 슬롯을 카테고리/주별로 정렬 출력 (`MONTHLY_CAP`까지 카운트) |

    일반 운영은 **작업 스케줄러(2 트랙)**가 처리 — 아래 섹션 참조.

### 작업 스케줄러 등록 (2 트랙)

**관리자 PowerShell에서 실행**:

```powershell
# 0. (최초 1회) 기존 일회성 스케줄 정리
schtasks /Delete /TN "SongpaTennis" /F

# 1. 월간: 평일 매일 09:55 트리거 (접수일 판정은 index.js가 내부에서)
#    → Windows schtasks의 /SC MONTHLY /D 는 쉼표 리스트를 안 받으므로 /SC WEEKLY로 평일 지정.
#      index.js의 computeReceptionDate가 20일 이후 첫 평일(공휴일 아님)을 계산해 오늘이 접수일이면 진행, 아니면 즉시 종료.
schtasks /Create /TN "SongpaTennis_Monthly" /TR "D:\source\JEON2\songpa-tennis-auto\run.bat" /SC WEEKLY /D MON,TUE,WED,THU,FRI /ST 09:55 /F /RL HIGHEST

# 2. 평일 09:00~17:30, 30분 간격 (취소 슬롯 사냥, headless + cmd 창 숨김)
#    → run-hunt.vbs가 WScript.Shell로 run-hunt.bat을 창 숨김 모드로 호출. 모니터에 cmd 창 깜빡임 없음.
schtasks /Create /TN "SongpaTennis_Hunt" /TR "wscript.exe D:\source\JEON2\songpa-tennis-auto\run-hunt.vbs" /SC WEEKLY /D MON,TUE,WED,THU,FRI /ST 09:00 /RI 30 /DU 0009:00 /F /RL HIGHEST
```

| 스케줄 | 트리거 | bat | 모드 |
|--------|-------|-----|------|
| `SongpaTennis_Monthly` | 평일 매일 09:55 (내부에서 실제 접수일만 실행) | `run.bat` | 일반 (10:00 오픈 대기 → 정각 진입, UI 표시) |
| `SongpaTennis_Hunt` | 평일 09:00~17:30 30분 간격 | `run-hunt.bat` (`CANCEL_HUNT=true`) | hunt (즉시 진입, headless, PREFERRED_HOURS 필터 적용) |

**`SongpaTennis_Monthly` 내부 판단 로직**: `computeReceptionDate(year, month, holidaySet)`가 20일부터 한 칸씩 전진하며 주말/공휴일을 건너뛰어 해당 월의 실제 접수일을 반환. 오늘이 그 날짜가 아니면 브라우저를 띄우지 않고 즉시 종료(불필요한 실행 최소화). Hunt 모드에서도 접수일이면 monthly 스케줄과 충돌 방지를 위해 즉시 종료.

| 2026년 | 20일 요일 | 실제 접수일 |
|--------|----------|------------|
| 1~5, 7, 8, 10, 11월 | 평일 | 20일 |
| 6월 | 토 | 22일 (월) |
| 9월 | 일 | 21일 (월) |
| 12월 | 일 | 21일 (월) |

- 각 실행의 로그는 `logs/monthly.log` / `logs/hunt.log`에 append
- **자동 정리**: 매 실행 시작 시 `logs/*.log` 파일의 mtime이 자정 이전이면 truncate(당일 로그만 보존). 단일 누적 파일이라 파일은 유지되고 내용만 비워짐. 다음 날 첫 fire에서 어제 로그가 사라짐
- `/RI 30`는 30분 간격, `/DU 0009:00`은 9시간 동안 지속 (마지막 트리거 17:30)
- `/RL HIGHEST` 때문에 관리자 권한 PowerShell 필요

**스케줄 상태 확인**:
```powershell
schtasks /Query /TN SongpaTennis_Monthly /V /FO LIST
schtasks /Query /TN SongpaTennis_Hunt /V /FO LIST
```

**스케줄 삭제**:
```powershell
schtasks /Delete /TN "SongpaTennis_Monthly" /F
schtasks /Delete /TN "SongpaTennis_Hunt" /F
```

---

## 🚀 Discord 알림 흐름

모든 메시지 앞에 **`[🎾 Tennis]`** 프리픽스가 붙습니다. volunteer-work와 같은 Discord 채널에 보낼 때 출처 구분용.

**알림 정책 (2026-04-30 노이즈 축소)**: 성공 또는 사용자 개입/대응이 필요한 오류만 발송. 진행 상태/요약/루프 시작·종료/카드→머니 전환 등 정보성 알림은 제거됨 (콘솔 로그에만 기록).

| 이벤트 | 메시지 (프리픽스 생략) |
|-------|-------|
| 결제 완료 ✅ | `💳 결제 완료\n{slot} [{category}]\n알림: ...` |
| 실행 종료 요약 ✅ | `📋 예약 완료 요약 (N건)\n1. ...` (성공 슬롯 1건 이상일 때만) |
| 결제 실패 (dialog) ❌ | `❌ 결제 실패\n{slot} [{category}]\n에러: ...` |
| 결제 중 예외 ❌ | `⚠️ 결제 실패\n{slot} — {err.message}` |
| 슬롯 단계 경고 ⚠️ | `⚠️ {slot} — ...` (pay_new.php 복귀 실패 / 결제하기 버튼 없음 / 네이버페이 버튼 못 찾음 / 팝업 미등장 / NAVER_PAY_PIN 미설정 / PIN OCR 실패) |
| 네이버 로그인 추가 절차 🔐 | `🔐 네이버 로그인 추가 절차 필요` (2FA/캡차 시 3분 수동 대기 — 즉각 사용자 개입 필요) |
| 네이버 로그인 타임아웃 ⏰ | `⏰ 네이버 로그인 타임아웃 — 스킵 ({slot})` (3분 내 완료 안 됨) |
| 접수일 계산 실패 ⚠️ | `⚠️ 접수일 계산 실패 — {err.message}` (공휴일 API/computeReceptionDate 예외) |

**제거된 알림 (콘솔 로그만 보존)**: 장바구니 좀비 정리 / 카드 → 머니 fallback 전환 / Hunt 회차 시작 시 캘린더 현황 / 가용 슬롯 0건 / Hunt 루프 시작·종료. 상세 내역은 `logs/monthly.log` · `logs/hunt.log`에서 조회.

---

## 🛠 문제 해결

| 증상 | 원인 / 해결 |
|-----|------------|
| `Module Not Found` | `npm install` 재실행 |
| Edge 실행 실패 | `npx playwright install msedge` 또는 `.env`에서 `channel` 제거해 번들 Chromium 사용 |
| 브라우저가 엉뚱한 모니터 | `.env`의 `WINDOW_X/Y` 재확인 (PowerShell 명령으로) |
| CAPTCHA 무한 실패 | 이미지 해상도/폰트 변경. Tesseract whitelist 확인 |
| "선택불가" 코트 클릭됨 | `disabled` 대신 다른 방식 비활성화 가능. `:not([disabled]):not(.disabled)` 확장 |
| 네이버 로그인 CAPTCHA/2FA | 코드가 3분 수동 대기 fallback. 팝업에서 직접 완료 |
| PIN 키패드 우측 컬럼 잘림 | `naverPopup.setViewportSize({width:800, height:1000})` 확인 |
| PIN OCR 오인식 | `screenshots/diag/pin_btn_*.png` 확인. Tesseract 파라미터 튜닝 필요 |
| **결제실패 EP07** | 카드 경로 실패 시 자동으로 포인트/머니 fallback 재시도. `finalizePayment`가 pay_new.php 복귀 후 `attemptPaymentMethod('money')` 호출 |
| 가용 슬롯 0 (`collectSlots` 로그 `가용=0`) | 사이트 잠금 시간대(평일 10:00 이전 / 18:00 이후) 또는 전체 매진. 평일 10~18시 사이 `status_y`로 풀리는지 재실행해 확인 |
| bat 실행 시 cmd에 깨진 글자 + "명령이 아닙니다" | bat 파일의 한글 주석이 UTF-8 저장 + CP949 해석으로 깨짐. 주석은 ASCII로 유지 (현재 `run.bat` / `run-hunt.bat`은 정리됨) |
| Monthly와 Hunt가 같은 날 겹침 | Hunt 모드도 `computeReceptionDate` 비교 후 접수일이면 즉시 종료해 Monthly 전용으로 양보 |
| Naver Pay Money 잔액 부족 | 포인트/머니 경로는 등록 카드로 자동 충전. 카드 한도 확인 (슬롯당 16,000원, 월 8건 = 128,000원) |

---

## 📜 개발 히스토리 주요 마일스톤

1. **초기 단일 슬롯** → 다중 슬롯 그리디 + 점수 (주/카테고리/요일/시간 기반)
2. **약관 셀렉터 오류** `agree1/agree2` → `agr1/agr2` (DOM 진단 로그로 파악)
3. **1단계 제출만 있었음** → 2단계 제출 (`.btn_sub_blue1` 두 번 + URL 검증으로 `pay_new.php` 도달 확인)
4. **dialog 핸들러 중복 등록 버그** → start()에서 1번만 등록 + `dialogState.last` 공유
5. **중복 슬롯 오판** → "담겨있다"/"장바구니 페이지로" 키워드 + cart.list.php URL 감지
6. **NICE PAY 모달** → `#checkAgreementAll` cascade, `bg_layer` 오버레이 우회를 위한 `force:true`
7. **네이버페이 팝업 미등장** → 모달 2단계 `span.check-btn[data-chk]` + `#naverpay_use` 클릭 후 팝업
8. **네이버 로그인 필요** → `#id`/`#pw` 자동 채우기 + fallback 3분 수동 대기
9. **PIN 키패드 텍스트 없음** → base64 스프라이트 해석 불가 → 각 span 스크린샷 + Tesseract OCR로 위치 맵
10. **팝업 폭 부족** → `setViewportSize` 확장
11. **결제 성공 오탐** → `dialogState.last`로 "결제실패/EP07" 감지 로직 추가
12. **Edge 채널** → `channel: 'msedge'`로 fingerprint 변경 (EP07에는 영향 없음 확인)
13. **EP07 해결 — 포인트/머니 fallback** (2026-04-22) → 카드 경로 실패 시 pay_new.php 복귀 후 네이버 포인트/머니 충전결제 경로로 자동 재시도 (`attemptPaymentMethod(method)` 분리)
14. **status_g / status_e 의미 구분** → `.status_g` = "예약완료"(타인 예약·영구), `.status_e` = "접수불가시간"(사이트 잠금·일시). 기존엔 둘 다 영구 불가로 간주했으나 status_e는 10시 잠금 해제 시 접수 가능 상태로 돌아옴. `collectSlots`에 둘 다 불가로 필터링 + 상태별 집계 로깅으로 어느 상태인지 진단
15. **공휴일 자동 판단** (2026-04-22) → 기존 `categorize`는 요일(dayIdx)만 보고 토/일만 weekend로 분류. 공휴일(5/1·5/5·5/25 등)이 평일에 걸리면 `weekday -500` 페널티로 배제되던 문제. 공공데이터 특일 API(`getRestDeInfo`) 연동으로 해당 월 공휴일 Set을 fetch → `categorize(dayIdx, hour, fullDate, holidaySet)` 시그니처 확장, 공휴일이면 weekend로 분류
16. **dayIdx 견고화** (2026-04-23) → `collectSlots`에서 cell column index 대신 `new Date(fullDate).getDay()`로 재계산. HTML 컬럼 순서 변경/디렉션에 무관하게 정확한 요일 판정
17. **PREFERRED_HOURS.weekday = `[]`** (2026-04-23) → 페널티만으로는 "주말/공휴일 다 매진" 상황에서 평일 낮 슬롯이 선택되는 사고 발생. 빈 배열로 두면 필터 단계에서 영구 배제. 공휴일은 `categorize()`가 weekend로 자동 분류하므로 영향 없음
18. **CATEGORY_BONUS 재조정** (2026-04-23) → `weekend:60 > weekdayNight:50 > weekday:-500`. 주말/공휴일이 평일 야간보다 살짝 우선
19. **카드 경로 EP07 재현 안 됨** (2026-04-23) → 예상외로 카드 직결로 결제 성공(신용카드, merchantPayId 부여 확인). 기존 가설("카드 merchant 거절")은 특정 타이밍/중복 차단 문제였을 가능성. 포인트/머니 fallback은 안전망으로 계속 유지
20. **TEST_MODE 안전장치** (2026-04-23) → `TEST_MODE=true + DRY_RUN=false + !CANCEL_HUNT` 조합 시 `DRY_RUN` 강제 true. 잔여 테스트 설정이 사이트 잠금 해제 시각과 맞물려 의도치 않은 실결제가 발생한 사고에 대한 방어. 실전 결제는 반드시 `CANCEL_HUNT=true` 명시 요구
21. **CANCEL_HUNT 모드 + headless** (2026-04-23) → 취소 사냥용 전용 모드 도입. 즉시 진입 + `PREFERRED_HOURS` 정상 적용 + `MONTHLY_CAP`까지 허용 + `headless: true`로 UI 노출 없이 백그라운드 실행
22. **월 접수일 주말/공휴일 자동 회피** (2026-04-23) → `computeReceptionDate(year, month, holidaySet)`이 20일부터 전진 탐색하며 주말·공휴일 건너뛰어 실제 접수일 반환. 2026년 6/22·9/21·12/21이 자동 shift 대상
23. **2 트랙 작업 스케줄 운영 체계** (2026-04-23) → `SongpaTennis_Monthly`(평일 매일 09:55 + 내부 접수일 판정) + `SongpaTennis_Hunt`(평일 09~17:30, 30분 간격, headless). Hunt 모드도 접수일이면 즉시 종료해 Monthly와 충돌 방지. bat 파일은 CP949 환경에서 깨지지 않도록 ASCII 주석으로 정리, 로그는 `logs/monthly.log` / `logs/hunt.log`에 append
24. **Discord 메시지 URL 라인 제거** (2026-04-23) → 채널 노출 최소화. 상세 URL은 로그 파일에서만 확인
