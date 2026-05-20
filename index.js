const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
const dotenv = require('dotenv');
const Tesseract = require('tesseract.js');
const fs = require('fs');
const nodePath = require('path');
dotenv.config();

chromium.use(stealth);


/**
 * [송파구체육회 테니스장 자동 예약 스크립트 - 고도화 버전]
 * 타겟: 잠실유수지 테니스장
 * RESERVE_URL의 sch_sym은 day < 20이면 현재 달, day >= 20이면 다음 달 (사이트 접수 사이클).
 */

// 1~19일: 현재 달 Hunt (취소 슬롯 사냥). 20일~월말: 다음 달 (접수 시작 후 새 슬롯 노림).
// 잘못된 다음 달 고정 계산 시 5/1~5/19 Hunt가 미오픈 6월 캘린더만 보고 무의미하게 회차당 0건 종료됨.
const _now = new Date();
const _target = _now.getDate() < 20
    ? new Date(_now.getFullYear(), _now.getMonth(), 1)
    : new Date(_now.getFullYear(), _now.getMonth() + 1, 1);
const _sch_sym = `${_target.getFullYear()}-${String(_target.getMonth() + 1).padStart(2, '0')}`;

// TEST_MODE: 수동 테스트 — 즉시 실행 + 선호 필터 완화 + 1건 캡. 안전장치로 DRY_RUN이 강제 true로 덮임.
// CANCEL_HUNT: 실전 취소 사냥 루프(hunt.js가 세팅) — 즉시 실행 + 선호 필터/캡은 실전 기본값 유지 + 실제 결제.
// MANUAL_CART: 수동 카트 추가 — 선호 필터 우회 + KEEP_CART 자동 + 결제는 차단(사용자 수동). 안전한 카트 담기.
// TARGET_SLOT: 'DD-HH' 형식. 캘린더의 정확한 슬롯 1건을 직접 타겟팅 — 스코어/PREFERRED_HOURS/CATEGORY_CAPS/WEEKLY_TARGET 모두 우회.
//   예: TARGET_SLOT='6-14' → 다음달 6일 14시 슬롯 시도. CANCEL_HUNT와 조합해 즉시 실행 + 실결제.
const TEST_MODE = process.env.TEST_MODE === 'true';
const CANCEL_HUNT = process.env.CANCEL_HUNT === 'true';
const MANUAL_CART = process.env.MANUAL_CART === 'true';
const TARGET_SLOT = process.env.TARGET_SLOT || '';
const _ts = TARGET_SLOT ? TARGET_SLOT.split('-').map(s => s.trim()) : [];
const TARGET_DATE = _ts[0] || null;  // 'D' or 'DD' (캘린더 표시 그대로)
const TARGET_HOUR = _ts[1] ? parseInt(_ts[1], 10) : null;

// 오픈 시각: TEST_MODE/CANCEL_HUNT/MANUAL_CART 면 5초 후 즉시, 아니면 매달 20일 오전 10시
const _openTime = (TEST_MODE || CANCEL_HUNT || MANUAL_CART)
    ? new Date(Date.now() + 5000).toLocaleString('sv-SE').replace('T', ' ').slice(0, 19)
    : `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, '0')}-20 10:00:00`;

// 요일 이름 매핑
const DAY_NAMES = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

const CONFIG = {
    // .env 파일에서 정보를 가져옴
    ID: process.env.USER_ID,
    PW: process.env.USER_PW,
    LOGIN_URL: 'https://club.esongpa.or.kr/bbs/login.php',
    RESERVE_URL: `https://club.esongpa.or.kr/page/rent/s07.od.list.php?sch_sym=${_sch_sym}`,
    OPEN_TIME: _openTime,
    TARGET_DAYS: [1, 2, 3, 4, 5], // 월~금 주중 전체 (소프트 선호 — weekdayNight 한정)
    DRY_RUN: process.env.DRY_RUN === 'false' ? false : true, // 기본값 true (안전 장치)
    WEEKLY_TARGET: 2, // 주별 목표 예약 건수
    MONTHLY_CAP: 8, // 월 합산 캡 (사이트 규정)
    CATEGORY_CAPS: { weekday: 1, weekdayNight: 1, weekend: 2 }, // 주당 카테고리별 캡
    // 카테고리별 이용 가능한 시작 시각 (2시간 단위 슬롯)
    // 주의: 공휴일은 categorize()에서 자동으로 weekend로 분류되므로, 공휴일 아닌 평일 낮(weekday)은 절대 잡지 않도록 빈 배열로 둠.
    PREFERRED_HOURS: {
        weekdayNight: [20],                  // 화/목 20:00~22:00만
        weekend: [10, 12, 14, 16, 18],       // 주말/공휴일 주간~이른 저녁
        weekday: []                          // 공휴일 아닌 평일 낮은 절대 예약 금지
    },
    // 카테고리 우선순위 — 동일 조건일 때 weekend(주말+공휴일) > weekdayNight >>> weekday
    CATEGORY_BONUS: { weekend: 80, weekdayNight: 50, weekday: -500 },
    DISCORD_WEBHOOK: process.env.DISCORD_WEBHOOK || '',
    NAVER_PAY_PIN: process.env.NAVER_PAY_PIN || '',
    NAVER_ID: process.env.NAVER_ID || '',
    NAVER_PW: process.env.NAVER_PW || ''
};

// 안전장치: TEST_MODE는 수동 실행용(결제 시뮬레이션)이므로 DRY_RUN을 강제 true로 덮어씀.
// 실전 결제가 필요한 경우(취소 사냥 루프)는 CANCEL_HUNT=true 별도 설정.
// MANUAL_CART는 카트 추가 후 결제 차단되므로 DRY_RUN=false 허용.
if (TEST_MODE && !CONFIG.DRY_RUN && !CANCEL_HUNT && !MANUAL_CART) {
    console.log('[안전장치] TEST_MODE=true + DRY_RUN=false는 실제 결제 위험. DRY_RUN을 true로 강제. 실전 사냥이면 CANCEL_HUNT=true 설정 필요.');
    CONFIG.DRY_RUN = true;
}

let _logFirstEmitted = false;
async function log(msg) {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    if (!_logFirstEmitted) {
        const dayKr = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
        // 회차 첫 줄만 [YY-MM-DD 요일 HH:MM:SS] — 이후 라인은 [HH:MM:SS]
        // 앞에 빈 줄 1개 — 이전 회차/날짜와 시각적 구분 (날짜 경계 가독성)
        const ts = `${String(d.getFullYear()).slice(2)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${dayKr} ${time}`;
        console.log('');
        console.log(`[${ts}] ${msg}`);
        _logFirstEmitted = true;
    } else {
        console.log(`[${time}] ${msg}`);
    }
}

// 타임스탬프 prefix YYMMDD-HHMMSS — 스크린샷 파일명 충돌 방지 + 시간순 정렬 + 디버그 시 빠른 추적
function tsPrefix() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${String(d.getFullYear()).slice(2)}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

// 스크린샷 헬퍼 — 파일명에 ts prefix 자동 삽입 + 로그에 경로 출력 + 실패 시 무시
// originalPath: "screenshots/<sub>/<name>.png" 형태
async function snap(target, originalPath, opts = {}) {
    const i = originalPath.lastIndexOf('/');
    const dir = originalPath.slice(0, i + 1);
    const name = originalPath.slice(i + 1);
    const fullPath = `${dir}${tsPrefix()}_${name}`;
    try {
        await target.screenshot({ path: fullPath, ...opts });
        log(`📸 ${fullPath}`);
    } catch (e) {
        log(`📸 캡처 실패 (${fullPath}): ${e.message}`);
    }
    return fullPath;
}

// 회차 간 누적 예약 건수를 추적하기 위한 영속 상태 (Hunt 모드 핵심).
// 구조: { _sch_sym: 'YYYY-MM', reserved: [...], capNotifiedAt: ISO date string|null }
//   capNotifiedAt: 이번 달 캡 충족 알림을 디스코드에 1회 보냈는지 — 30분 스팸 방지용
// 월(_sch_sym)이 바뀌면 자동으로 초기화 — 새 달 첫 회차는 깨끗한 상태에서 시작.
const STATE_PATH = nodePath.join(__dirname, 'state.json');
function loadState() {
    try {
        const raw = fs.readFileSync(STATE_PATH, 'utf-8');
        const data = JSON.parse(raw);
        if (data._sch_sym !== _sch_sym) {
            // log()를 거쳐 timestamp prefix를 부여 → prune-log이 today 라인으로 인식해 다음 회차에 정리
            log(`[state] 월 변경 감지 (${data._sch_sym} → ${_sch_sym}) — 초기화`);
            return { _sch_sym, reserved: [], capNotifiedAt: null };
        }
        return {
            _sch_sym,
            reserved: Array.isArray(data.reserved) ? data.reserved : [],
            capNotifiedAt: data.capNotifiedAt || null
        };
    } catch (e) {
        return { _sch_sym, reserved: [], capNotifiedAt: null };
    }
}
function saveState(state) {
    try {
        fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
    } catch (e) {
        log(`[state] 저장 실패: ${e.message}`);
    }
}

const DISCORD_PREFIX = '[🎾 Tennis]';
async function notifyDiscord(content) {
    if (!CONFIG.DISCORD_WEBHOOK) return;
    try {
        const res = await fetch(CONFIG.DISCORD_WEBHOOK, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: `${DISCORD_PREFIX} ${content}` })
        });
        if (!res.ok) log(`디스코드 웹훅 응답 ${res.status}`);
    } catch (e) {
        log(`디스코드 알림 오류: ${e.message}`);
    }
}

function formatSlot(slot) {
    const d = String(slot.date).padStart(2, '0');
    const h1 = String(slot.hour).padStart(2, '0');
    const h2 = String(slot.hour + 2).padStart(2, '0');
    return `${_sch_sym}-${d} (${DAY_NAMES[slot.dayIdx]}) ${h1}:00~${h2}:00`;
}

// 서버 시간 동기화를 위한 지연 시간 계산 (옵션)
async function getOffset() {
    try {
        const start = Date.now();
        const response = await fetch(CONFIG.LOGIN_URL, { method: 'HEAD' });
        const serverDate = new Date(response.headers.get('date')).getTime();
        const end = Date.now();
        const offset = serverDate - (start + end) / 2;
        return offset;
    } catch (e) {
        return 0;
    }
}

// 해당 월의 실제 접수 시작일 계산 — 20일이 주말/공휴일이면 다음 평일로 이동
// 반환: 'YYYY-MM-DD' 형식. 극단적 연휴 대비 20~30일 범위 탐색.
function computeReceptionDate(year, month, holidaySet) {
    for (let day = 20; day <= 30; day++) {
        const d = new Date(year, month - 1, day);
        if (d.getMonth() + 1 !== month) break; // 말일 초과 (2월 등)
        const dayIdx = d.getDay();
        const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        if (dayIdx === 0 || dayIdx === 6) continue;
        if (holidaySet && holidaySet.has(dateStr)) continue;
        return dateStr;
    }
    throw new Error(`접수일 계산 실패: ${year}-${month} (20~말일 모두 비영업일)`);
}

// 슬롯 카테고리 분류 (사이트 규정상 평일/평일야간/주말 별도 캡)
// fullDate: 'YYYY-MM-DD' (공휴일 판단용), holidaySet: Set<'YYYY-MM-DD'>
// 공휴일은 weekend와 동일하게 취급 (사용자 의도: 공휴일 낮도 이용 가능)
function categorize(dayIdx, hour, fullDate, holidaySet) {
    const isHoliday = holidaySet && fullDate && holidaySet.has(fullDate);
    if (dayIdx === 0 || dayIdx === 6 || isHoliday) return 'weekend';
    if (hour >= 18) return 'weekdayNight';
    return 'weekday';
}

// 공공데이터 특일 API — 해당 월의 공휴일 목록을 Set<'YYYY-MM-DD'>로 반환
// 실패 시 빈 Set 반환 (공휴일 판단 없이 요일 기반 분류로 fallback)
async function fetchHolidays(year, month) {
    const apiKey = process.env.HOLIDAY_API_KEY;
    if (!apiKey) {
        log('[공휴일] HOLIDAY_API_KEY 미설정 — 공휴일 판단 생략');
        return new Set();
    }
    const mm = String(month).padStart(2, '0');
    const url = `http://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo?serviceKey=${apiKey}&solYear=${year}&solMonth=${mm}`;
    try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const xml = await res.text();
        const holidays = new Set();
        const itemRe = /<item>([\s\S]*?)<\/item>/g;
        let m;
        while ((m = itemRe.exec(xml)) !== null) {
            const item = m[1];
            const locMatch = item.match(/<locdate>(\d{8})<\/locdate>/);
            const holMatch = item.match(/<isHoliday>([YN])<\/isHoliday>/);
            if (locMatch && holMatch && holMatch[1] === 'Y') {
                const d = locMatch[1];
                holidays.add(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`);
            }
        }
        log(`[공휴일] ${year}-${mm} ${holidays.size}건: ${[...holidays].join(', ') || '(없음)'}`);
        return holidays;
    } catch (e) {
        log(`[공휴일] API 호출 오류: ${e.message} — 공휴일 판단 생략`);
        return new Set();
    }
}

// 캘린더에서 모든 가용 슬롯을 수집 (holidaySet: 공휴일 분류용)
async function collectSlots(page, holidaySet) {
    const slots = [];
    const statusCounts = {};
    let totalLi = 0;
    const rows = await page.$$('.tbl_scm1 tbody tr');
    for (let weekIdx = 0; weekIdx < rows.length; weekIdx++) {
        const cells = await rows[weekIdx].$$('td');
        for (let dayIdx = 0; dayIdx < cells.length; dayIdx++) {
            const cell = cells[dayIdx];
            const date = await cell.$eval('h6', el => el.innerText).catch(() => null);
            if (!date) continue;

            const lis = await cell.$$('ul li');
            for (const li of lis) {
                totalLi++;
                const text = await li.innerText();
                // 상태 집계 (가용 슬롯 0일 때 원인 진단용 — 매일 10~18시 외엔 남은 슬롯이 status_e로 잠김)
                const innerHtml = await li.evaluate(el => el.innerHTML).catch(() => '');
                const statusMatch = innerHtml.match(/class="status_[a-z]"/g) || ['(no-status)'];
                for (const m of statusMatch) statusCounts[m] = (statusCounts[m] || 0) + 1;
                // status_g(예약완료·영구) + status_e(접수불가시간·사이트 잠금) + status_r 모두 지금은 불가
                const isUnavailable = await li.$('.status_e, .status_r, .status_g');
                const isReserved = text.includes('예약완료');
                if (isUnavailable || isReserved) continue;

                const hour = parseInt(text.split(':')[0]);
                if (Number.isNaN(hour)) continue;

                const fullDate = `${_sch_sym}-${String(date).padStart(2, '0')}`;
                // HTML 테이블 컬럼 순서에 의존하지 않고 실제 Date로 요일 재계산 (견고성)
                const actualDayIdx = new Date(fullDate).getDay(); // 0=일 ... 6=토
                slots.push({
                    weekIdx,
                    dayIdx: actualDayIdx,
                    date,
                    hour,
                    text: text.trim(),
                    category: categorize(actualDayIdx, hour, fullDate, holidaySet),
                    locator: li
                });
            }
        }
    }
    log(`[collectSlots] 전체 li=${totalLi}, 상태별=${JSON.stringify(statusCounts)}, 가용=${slots.length}`);
    return slots;
}

// Hunt 모드 회차 시작 시 캘린더 현황을 Discord에 요약 전송
// allSlots: collectSlots() 결과(가용 슬롯만). 카테고리별 집계 + 선호 매칭 여부 표기.
async function summarizeHuntStatus(allSlots) {
    const byCat = { weekend: [], weekdayNight: [], weekday: [] };
    for (const s of allSlots) byCat[s.category].push(s);
    const fmt = (s) => `${s.date}일(${DAY_NAMES[s.dayIdx][0]}) ${String(s.hour).padStart(2,'0')}시`;

    const matched = allSlots.filter(s => (CONFIG.PREFERRED_HOURS[s.category] || []).includes(s.hour));
    const matchedStr = matched.length > 0
        ? matched.map(fmt).join(', ')
        : '(없음 — 선호 시간대 가용 슬롯 0)';

    const lines = [
        `📊 **[Hunt 회차] 캘린더 현황** (가용 ${allSlots.length}건)`,
        `• 주말/공휴일: ${byCat.weekend.length}건${byCat.weekend.length ? ' — ' + byCat.weekend.slice(0,8).map(fmt).join(', ') + (byCat.weekend.length > 8 ? ' 외' : '') : ''}`,
        `• 평일야간(18시~): ${byCat.weekdayNight.length}건${byCat.weekdayNight.length ? ' — ' + byCat.weekdayNight.slice(0,8).map(fmt).join(', ') + (byCat.weekdayNight.length > 8 ? ' 외' : '') : ''}`,
        `• 평일낮: ${byCat.weekday.length}건${byCat.weekday.length ? ' — ' + byCat.weekday.slice(0,8).map(fmt).join(', ') + (byCat.weekday.length > 8 ? ' 외' : '') : ''}`,
        `🎯 **선호 매칭**: ${matchedStr}`
    ];
    await notifyDiscord(lines.join('\n'));
}

// 슬롯에 점수 부여 — 주 충족도 > 카테고리 > 선호 요일 > 빠른 날짜
function scoreSlot(slot, reservedByWeek, reservedHoursByWeek) {
    const wCount = reservedByWeek.get(slot.weekIdx) || 0;
    const baseWeekPriority = wCount === 0 ? 1000 : wCount === 1 ? 500 : 0;
    const categoryBonus = CONFIG.CATEGORY_BONUS[slot.category] || 0;
    const dayBonus = CONFIG.TARGET_DAYS.includes(slot.dayIdx) ? 100 : 0;
    const dateTiebreak = -slot.weekIdx * 0.1 - slot.dayIdx * 0.01;
    // 같은 주에 같은 시간이 이미 잡혀 있으면 다양화 페널티(-5)
    const sameHourPenalty = (reservedHoursByWeek.get(slot.weekIdx) || new Set()).has(slot.hour) ? -5 : 0;
    return baseWeekPriority + categoryBonus + dayBonus + dateTiebreak + sameHourPenalty;
}

async function refreshCaptcha(page) {
    const btn = await page.$('#captcha_reload');
    if (btn) {
        await btn.click();
        await new Promise(r => setTimeout(r, 500));
    }
}

async function ocrCaptcha(page) {
    const img = await page.$('#captcha_img');
    if (!img) return '';
    const buf = await img.screenshot();
    const { data: { text } } = await Tesseract.recognize(buf, 'eng', {
        tessedit_char_whitelist: '0123456789'
    });
    return text.replace(/[^0-9]/g, '');
}

// 단일 슬롯에 대한 예약 폼 처리 (성공 시 true, 실패 시 false)
// dialogState: { last: string|null } — start()에서 등록한 dialog 핸들러가 갱신
async function reserveSlot(page, slot, dialogState) {
    const applyBtn = await slot.locator.$('a, button');
    if (!applyBtn) {
        log(`[${slot.date}일 ${DAY_NAMES[slot.dayIdx]} ${slot.text}] 신청 버튼 없음`);
        return false;
    }

    if (CONFIG.DRY_RUN) {
        log(`[DRY RUN] 예약 시도 슬롯: ${slot.date}일 ${DAY_NAMES[slot.dayIdx]} ${slot.text} (${slot.category})`);
        return true;
    }

    await applyBtn.click();
    log(`신청 버튼 클릭: ${slot.date}일 ${DAY_NAMES[slot.dayIdx]} ${slot.text}`);
    await page.waitForLoadState('domcontentloaded').catch(() => {});

    try {
        await page.waitForSelector('input[name="agr1"]', { timeout: 10000 });
        await page.check('input[name="agr1"]');
        await page.check('input[name="agr2"]');

        const court = await page.$('input[name="hole_num"]:not(:disabled)');
        if (court) {
            await court.click();
        } else {
            log('경고: 선택 가능한 코트 라디오 없음 — 스킵');
            return false;
        }

        await page.waitForSelector('#captcha_img', { timeout: 5000 });

        // ━━━ 1단계: CAPTCHA 인증 제출 (wait_team.php → 신청정보 확인 페이지) ━━━
        const MAX_CAPTCHA_ATTEMPTS = 10;
        let reachedConfirmation = false;
        for (let attempt = 1; attempt <= MAX_CAPTCHA_ATTEMPTS; attempt++) {
            const captchaText = await ocrCaptcha(page);
            log(`CAPTCHA OCR 시도 ${attempt}: [${captchaText}]`);

            if (captchaText.length !== 6) {
                log(`  → 길이 불일치 (${captchaText.length}), 새로고침`);
                await refreshCaptcha(page);
                continue;
            }

            await page.fill('#captcha_key', captchaText);
            dialogState.last = null;

            const btn1 = await page.$('.btn_sub_blue1');
            if (!btn1) {
                log('오류: 1단계 신청하기 버튼(.btn_sub_blue1) 미발견');
                await snap(page, `screenshots/errors/error_no_btn1_${slot.date}_${slot.hour}.png`);
                return false;
            }
            await btn1.click();
            await new Promise(r => setTimeout(r, 2500));

            const dlg = dialogState.last || '';

            if (dlg.includes('자동등록방지') || dlg.includes('입력 글자') || dlg.includes('틀렸')) {
                log(`  → CAPTCHA 거부 (${dlg.slice(0, 40)}), 재시도`);
                await refreshCaptcha(page);
                continue;
            }

            if (dlg.includes('이미') || dlg.includes('중복') || dlg.includes('제한') ||
                dlg.includes('담겨') || dlg.includes('장바구니 페이지로')) {
                log(`  ⛔ 예약 불가 (${dlg.slice(0, 60)}) — 이 슬롯 스킵`);
                return false;
            }

            // wait_team.php 벗어나면 신청정보 확인 페이지 도달 — 단, cart.list.php는 중복 리다이렉트
            if (!page.url().includes('wait_team.php')) {
                // 뒤늦게 오는 알림창 대기
                await new Promise(r => setTimeout(r, 1500));
                const lateDlg = dialogState.last || '';
                if (lateDlg.includes('담겨') || lateDlg.includes('이미') || lateDlg.includes('장바구니 페이지로')) {
                    log(`  ⛔ 후발 알림 (${lateDlg.slice(0, 60)}) — 중복 슬롯 스킵`);
                    return false;
                }
                if (page.url().includes('cart.list.php')) {
                    log(`  ⛔ 장바구니 리다이렉트 (중복) — 이 슬롯 스킵`);
                    return false;
                }
                reachedConfirmation = true;
                log(`  → 1단계 통과: ${page.url().slice(-60)}`);
                break;
            }

            log(`  → 상태 불명 (dialog=[${dlg}], url=${page.url()}), 재시도`);
            await refreshCaptcha(page);
        }

        if (!reachedConfirmation) {
            log(`1단계 ${MAX_CAPTCHA_ATTEMPTS}회 시도 실패`);
            await snap(page, `screenshots/errors/error_captcha_${slot.date}_${slot.hour}.png`);
            return false;
        }

        // ━━━ 2단계: 신청정보 확인 페이지에서 최종 신청하기 → 장바구니 진입 ━━━
        const btn2 = await page.$('.btn_sub_blue1');
        if (!btn2) {
            log('오류: 2단계 신청하기 버튼(.btn_sub_blue1) 미발견');
            await snap(page, `screenshots/errors/error_no_btn2_${slot.date}_${slot.hour}.png`);
            return false;
        }
        dialogState.last = null;
        await btn2.click();
        await new Promise(r => setTimeout(r, 2500));

        const finalDlg = dialogState.last || '';
        const finalUrl = page.url();

        if (finalDlg.includes('오류') || finalDlg.includes('실패') || finalDlg.includes('틀렸') ||
            finalDlg.includes('이미') || finalDlg.includes('담겨') || finalDlg.includes('장바구니 페이지로')) {
            log(`❌ 2단계 실패 (dialog=[${finalDlg.slice(0, 60)}], url=${finalUrl.slice(-60)})`);
            await snap(page, `screenshots/errors/error_final_${slot.date}_${slot.hour}.png`);
            return false;
        }

        // 성공 판정: URL이 pay_new.php여야 진짜 결제 대기 상태 (cart.list.php는 중복 리다이렉트)
        if (!finalUrl.includes('pay_new.php')) {
            log(`⚠️ 2단계 후 pay_new.php 아님 (url=${finalUrl}) — 실패 간주`);
            await snap(page, `screenshots/errors/error_not_paynew_${slot.date}_${slot.hour}.png`);
            return false;
        }

        const slotLabel = formatSlot(slot);
        log(`✅ 예약 성공 (pay_new.php 도달): ${slotLabel} (url=${finalUrl.slice(-60)})`);
        return true;
    } catch (err) {
        log(`양식 처리 오류 (${slot.date}일 ${slot.text}): ${err.message}`);
        await snap(page, `screenshots/errors/error_form_${slot.date}_${slot.hour}.png`);
        return false;
    }
}

// 시작 시 장바구니의 모든 항목을 "삭제"로 정리 (이전 실행 좀비 제거)
async function clearCart(page, dialogState) {
    await page.goto('https://club.esongpa.or.kr/page/rent/my.od.cart.list.php', { waitUntil: 'domcontentloaded' });
    await new Promise(r => setTimeout(r, 1000));

    let deleted = 0;
    for (let i = 0; i < 30; i++) { // 최대 30회 안전장치
        const delBtn = await page.$('a:has-text("삭제"), button:has-text("삭제"), input[value="삭제"]').catch(() => null);
        if (!delBtn) break;

        dialogState.last = null;
        await delBtn.click().catch(() => {});
        await new Promise(r => setTimeout(r, 1000));
        // 삭제 확인 다이얼로그는 dialog 핸들러가 자동 accept
        deleted++;
        await page.waitForLoadState('domcontentloaded').catch(() => {});
        await new Promise(r => setTimeout(r, 500));
    }

    if (deleted > 0) {
        log(`[장바구니 정리] ${deleted}건 삭제`);
    } else {
        log(`[장바구니 정리] 이미 비어있음`);
    }
    return deleted;
}

// 장바구니 진입 후 전체 결제 플로우 (NICE PAY 모달 + 네이버페이 팝업 + PIN 입력)
// reserveSlot 이후 페이지는 이미 my.od.pay_new.php 에 있음
// 전략: 'card' 먼저 시도 → EP07/실패 시 pay_new.php로 돌아가 'money'(포인트/머니 충전결제) 재시도
async function finalizePayment(page, slot, dialogState) {
    const slotLabel = formatSlot(slot);
    const payNewUrl = page.url(); // EP07 후 재시도용 복귀 URL (my.od.pay_new.php)

    // 1차: 카드간편결제
    const cardOk = await attemptPaymentMethod(page, slot, dialogState, 'card');
    if (cardOk) return true;

    // 카드 실패 시 → 포인트/머니 경로 재시도
    log(`[결제] 🔄 카드 경로 실패 → 포인트/머니 결제 재시도`);

    // 열려있는 팝업/탭 정리 (메인 page 제외)
    try {
        const ctx = page.context();
        for (const p of ctx.pages()) {
            if (p !== page) await p.close().catch(() => {});
        }
    } catch (e) { log(`[결제] 팝업 정리 오류: ${e.message}`); }

    // pay_new.php로 복귀 (장바구니의 해당 슬롯이 그대로 남아있어야 함)
    try {
        await page.goto(payNewUrl, { waitUntil: 'domcontentloaded' });
        await new Promise(r => setTimeout(r, 2000));
        log(`[결제] pay_new.php 복귀: ${page.url()}`);
    } catch (e) {
        log(`[결제] 복귀 실패: ${e.message}`);
        return false;
    }

    // pay_new.php가 아니면 (장바구니 비어있음 등) 종료
    if (!page.url().includes('pay_new.php')) {
        log(`[결제] 복귀 후 pay_new.php 아님 (url=${page.url()}) — 포인트/머니 결제 재시도 불가`);
        await notifyDiscord(`⚠️ ${slotLabel} — pay_new.php 복귀 실패, 포인트/머니 결제 재시도 불가`);
        return false;
    }

    const moneyOk = await attemptPaymentMethod(page, slot, dialogState, 'money');
    return moneyOk;
}

// 단일 결제 수단(card|money)으로 pay_new.php → PIN까지 끝내기
// card: span.check-btn[data-chk="navrpay_type_card"] 체크 후 #naverpay_use
// money: 카드 체크 생략 (네이버 포인트 기본 체크 유지) → #naverpay_use → m.pay.naver.com 팝업
async function attemptPaymentMethod(page, slot, dialogState, method) {
    const slotLabel = formatSlot(slot);
    const browserContext = page.context();
    const tag = `${slot.date}_${slot.hour}_${method}`;

    try {
        log(`[결제] 시작, 현재 URL: ${page.url()}`);
        // 1) pay_new.php 하단의 결제하기 버튼 클릭 → NICE PAY 모달 오픈
        const payBtn = await page.$('button:has-text("결제하기"), input[value="결제하기"], a:has-text("결제하기")');
        if (!payBtn) {
            log(`[결제] 결제하기 버튼 미발견`);
            await notifyDiscord(`⚠️ ${slotLabel} — pay_new.php에 결제하기 버튼 없음`);
            return false;
        }

        // 팝업 리스너 미리 등록 (나중 다음 버튼 클릭 시 생성될 것)
        let naverPopup = null;
        const popupHandler = p => { if (!naverPopup) naverPopup = p; };
        browserContext.on('page', popupHandler);

        await payBtn.click();
        await new Promise(r => setTimeout(r, 2500));

        // NICE PAY 모달은 보통 iframe으로 embed됨 — 적절한 frame 찾기
        const findModal = () => {
            const all = [page, ...page.frames()];
            for (const ctx of all) {
                try {
                    const url = typeof ctx.url === 'function' ? ctx.url() : '';
                    if (url.includes('nicepay') || url.includes('niceinfo')) return ctx;
                } catch (e) {}
            }
            return page;
        };
        const modal = findModal();
        log(`[결제] modal ctx: ${modal === page ? 'mainPage' : 'iframe ' + modal.url()}`);

        // 2) NICE PAY 이용약관 전체동의 체크박스 (id="checkAgreementAll")
        // 이 체크박스 1개가 cascade로 하위 약관 전부 체크함
        const agreeAll = await modal.$('#checkAgreementAll').catch(() => null);
        if (agreeAll) {
            const isChecked = await agreeAll.isChecked().catch(() => false);
            if (!isChecked) {
                await agreeAll.click({ force: true }).catch(() => {});
            }
            log(`[결제] #checkAgreementAll 전체동의 체크`);
        } else {
            // fallback: 모든 체크박스 각각 체크
            const allCbs = await modal.$$('input[type="checkbox"]').catch(() => []);
            for (const cb of allCbs) {
                const ck = await cb.isChecked().catch(() => true);
                if (!ck) await cb.click({ force: true }).catch(() => {});
            }
            log(`[결제] 전체동의 ID 없음 → 체크박스 ${allCbs.length}개 각각 체크`);
        }
        await new Promise(r => setTimeout(r, 500));

        // 3) 모두 동의 후 진행 버튼 (활성화 될 때까지 대기)
        try {
            await modal.waitForSelector('button:has-text("모두 동의 후 진행"):not([disabled])', { timeout: 5000 });
        } catch (e) { /* 버튼이 계속 disabled일 수도 */ }
        const proceedBtn = await modal.$('button:has-text("모두 동의 후 진행"), a:has-text("모두 동의 후 진행")').catch(() => null);
        if (proceedBtn) {
            await proceedBtn.click({ timeout: 10000 }).catch(err => log(`[결제] 모두 동의 클릭 실패: ${err.message}`));
            log(`[결제] 모두 동의 후 진행`);
        } else {
            log(`[결제] 모두 동의 후 진행 버튼 미발견`);
        }
        await new Promise(r => setTimeout(r, 1000));

        // 4) 간편결제 탭
        const easyTab = await modal.$('button:text-is("간편결제"), [role="tab"]:has-text("간편결제"), a:text-is("간편결제")').catch(() => null);
        if (easyTab) {
            await easyTab.click();
            log(`[결제] 간편결제 탭 클릭`);
        } else {
            log(`[결제] 간편결제 탭 미발견`);
        }
        await new Promise(r => setTimeout(r, 500));

        // 5) 네이버페이 선택
        const naverSel = await modal.$('button:has-text("네이버페이"), a:has-text("네이버페이"), [role="button"]:has-text("네이버페이")').catch(() => null);
        if (!naverSel) {
            log(`[결제] 네이버페이 버튼 미발견`);
            await snap(page, `screenshots/errors/error_no_naverpay_${tag}.png`, { fullPage: true });
            browserContext.off('page', popupHandler);
            await notifyDiscord(`⚠️ ${slotLabel} — 네이버페이 버튼 못 찾음`);
            return false;
        }
        await naverSel.click();
        log(`[결제] 네이버페이 클릭`);
        await new Promise(r => setTimeout(r, 500));


        // 6) 다음 버튼 클릭
        const nextBtn = await modal.$('button:has-text("다음"), input[value="다음"], a:has-text("다음")').catch(() => null);
        if (!nextBtn) {
            log(`[결제] 다음 버튼 미발견`);
            await snap(page, `screenshots/errors/error_no_next_${tag}.png`, { fullPage: true });
            browserContext.off('page', popupHandler);
            return false;
        }
        await nextBtn.click();
        log(`[결제] 다음 클릭`);
        await new Promise(r => setTimeout(r, 2500));
        log(`[결제] 다음 클릭 후: popup=${!!naverPopup}, pages=${browserContext.pages().length}, url=${page.url()}`);

        // 7) "네이버페이 결제수단" 서브 팝업 — 수단 선택 후 #naverpay_use 클릭
        if (!naverPopup) {
            if (method === 'card') {
                // 카드간편결제 체크
                const findCheckBtn = async () => {
                    const sel = 'span.check-btn[data-chk="navrpay_type_card"]';
                    for (const ctx of [page, ...page.frames()]) {
                        try {
                            const el = await ctx.$(sel);
                            if (el) return { ctx, el };
                        } catch (e) {}
                    }
                    return null;
                };
                const cardTarget = await findCheckBtn();
                if (cardTarget) {
                    await cardTarget.el.click({ force: true, timeout: 5000 }).catch(err => log(`[결제-card] check-btn 클릭 실패: ${err.message}`));
                    log(`[결제-card] navrpay_type_card 체크`);
                    await new Promise(r => setTimeout(r, 1500));
                } else {
                    log(`[결제-card] data-chk="navrpay_type_card" 미발견`);
                }
            } else {
                // money 경로: 카드 체크 클릭 안 함 (네이버 포인트 기본 체크 유지)
                log(`[결제-money] 카드 체크 생략 — 네이버 포인트 기본 체크 유지`);
                await new Promise(r => setTimeout(r, 800));
            }

            // 확인/이동 버튼 #naverpay_use → 결제 팝업 오픈
            const findConfirmBtn = async () => {
                const sels = ['#naverpay_use', 'button#naverpay_use', 'button.twinButton.choose'];
                for (const ctx of [page, ...page.frames()]) {
                    for (const sel of sels) {
                        try {
                            const el = await ctx.$(sel);
                            if (el) return el;
                        } catch (e) {}
                    }
                }
                return null;
            };
            const confirmBtn = await findConfirmBtn();
            if (confirmBtn) {
                await confirmBtn.click({ force: true, timeout: 5000 }).catch(err => log(`[결제-${method}] #naverpay_use 클릭 실패: ${err.message}`));
                log(`[결제-${method}] #naverpay_use 클릭`);
            } else {
                log(`[결제-${method}] #naverpay_use 버튼 미발견`);
            }
        }

        // 팝업 대기 (최대 30초)
        for (let i = 0; i < 60; i++) {
            if (naverPopup) break;
            await new Promise(r => setTimeout(r, 500));
        }
        browserContext.off('page', popupHandler);

        if (!naverPopup) {
            log(`[결제] 네이버페이 팝업 안 뜸 — 30초 추가 대기 후`);
            await snap(page, `screenshots/errors/error_no_popup_${tag}.png`, { fullPage: true });
            await notifyDiscord(`⚠️ ${slotLabel} — 네이버페이 팝업 미등장`);
            return false;
        }

        await naverPopup.waitForLoadState('domcontentloaded').catch(() => {});
        // 팝업 뷰포트 확장 — 기본 크기가 너무 좁아서 PIN 키패드 우측 컬럼이 잘림
        await naverPopup.setViewportSize({ width: 800, height: 1000 }).catch(err => log(`[결제] 팝업 뷰포트 설정 실패: ${err.message}`));
        // 팝업에도 dialog 핸들러 등록 (popup의 alert도 캡처)
        naverPopup.on('dialog', async d => {
            dialogState.last = d.message();
            log(`[알림창-popup] ${d.message().slice(0, 80)}`);
            try { await d.accept(); } catch (e) {}
        });
        await new Promise(r => setTimeout(r, 2500));
        log(`[결제] 팝업 URL: ${naverPopup.url()}`);
        // await notifyDiscord(`🔐 네이버페이 팝업 열림\n${slotLabel}`);

        // 네이버 로그인 페이지면 자동 로그인 시도
        if (naverPopup.url().includes('nid.naver.com/nidlogin')) {
            log(`[결제] 🔐 네이버 로그인 페이지 — 자동 로그인 시도`);
            if (CONFIG.NAVER_ID && CONFIG.NAVER_PW) {
                try {
                    // Naver는 keylogger 방지로 type=password에 직접 fill이 안 될 수 있어 단계별 처리
                    await naverPopup.waitForSelector('#id', { timeout: 5000 });
                    await naverPopup.click('#id');
                    await naverPopup.fill('#id', CONFIG.NAVER_ID);
                    await naverPopup.click('#pw');
                    await naverPopup.fill('#pw', CONFIG.NAVER_PW);
                    await new Promise(r => setTimeout(r, 500));
                    // 로그인 버튼: 여러 가능성
                    const loginBtn = await naverPopup.$('button[type="submit"], #log\\.login, .btn_login, button.btn_login').catch(() => null);
                    if (loginBtn) {
                        await loginBtn.click();
                        log(`[결제] 네이버 로그인 버튼 클릭`);
                    } else {
                        await naverPopup.keyboard.press('Enter');
                        log(`[결제] 네이버 로그인 Enter`);
                    }
                    await naverPopup.waitForLoadState('domcontentloaded').catch(() => {});
                    await new Promise(r => setTimeout(r, 3000));
                } catch (e) {
                    log(`[결제] 자동 로그인 오류: ${e.message}`);
                }
            }
            // 여전히 nidlogin에 있으면 2FA/디바이스 등록/캡차 등 추가 절차 필요 — 수동 대기
            if (naverPopup.url().includes('nid.naver.com')) {
                log(`[결제] 자동 로그인 후에도 nid.naver.com — 수동 완료 대기 (최대 3분)`);
                await notifyDiscord(`🔐 **네이버 로그인 추가 절차 필요**\n2FA/디바이스 등록/캡차 — 팝업에서 수동 완료 (3분 내)\n슬롯: ${slotLabel}`);
                for (let i = 0; i < 180; i++) {
                    if (!naverPopup.url().includes('nid.naver.com')) break;
                    await new Promise(r => setTimeout(r, 1000));
                }
                if (naverPopup.url().includes('nid.naver.com')) {
                    log(`[결제] 네이버 로그인 타임아웃`);
                    await notifyDiscord(`⏰ 네이버 로그인 타임아웃 — 스킵 (${slotLabel})`);
                    return false;
                }
            }
            log(`[결제] ✅ 로그인 완료: ${naverPopup.url().slice(0, 100)}`);
            await new Promise(r => setTimeout(r, 2000));
        }

        // 7) 동의하고 결제하기
        const agreePayBtn = await naverPopup.$('button:has-text("동의하고 결제하기"), a:has-text("동의하고 결제하기")').catch(() => null);
        if (agreePayBtn) {
            await agreePayBtn.click();
            log(`[결제] 동의하고 결제하기 클릭`);
            await new Promise(r => setTimeout(r, 3000));
        } else {
            log(`[결제] 동의하고 결제하기 버튼 미발견 (PIN 화면 직행?)`);
        }

        // 8) PIN 입력
        await naverPopup.waitForLoadState('domcontentloaded').catch(() => {});
        await new Promise(r => setTimeout(r, 1500));
        log(`[결제] PIN 화면 URL: ${naverPopup.url()}`);

        const pin = CONFIG.NAVER_PAY_PIN;
        if (!pin) {
            log(`[결제] PIN 미설정`);
            await notifyDiscord(`⚠️ ${slotLabel} — NAVER_PAY_PIN 미설정, 팝업에서 수동 입력 필요`);
            return false;
        }

        // 네이버페이 보안 키패드: 스프라이트 이미지 + CSS background-position으로 숫자 렌더링
        // 각 버튼의 span을 개별 스크린샷 → OCR로 숫자 인식 → 위치 맵 구축
        const keypadButtons = await naverPopup.$$('button.SecureKeyboard_key__jGpA_');
        log(`[결제] 키패드 버튼 ${keypadButtons.length}개 감지`);
        const digitMap = {};
        for (let i = 0; i < keypadButtons.length; i++) {
            const span = await keypadButtons[i].$('span[class*="SecureKeyboard_number"]').catch(() => null);
            if (!span) continue; // 전체삭제, 백스페이스 등은 숫자 span 없음
            try {
                const buf = await span.screenshot();
                const { data: { text } } = await Tesseract.recognize(buf, 'eng', {
                    tessedit_char_whitelist: '0123456789',
                    tessedit_pageseg_mode: '10' // single character
                });
                const d = text.trim().replace(/[^0-9]/g, '');
                if (d.length === 1) {
                    digitMap[d] = i;
                    log(`[결제] 키패드 위치 ${i} → "${d}"`);
                } else {
                    // OCR 실패한 키패드 버튼 PNG를 저장해서 나중에 디버깅 가능하게
                    const pinBtnPath = `screenshots/diag/${tsPrefix()}_pin_btn_${tag}_${i}.png`;
                    fs.writeFileSync(pinBtnPath, buf);
                    log(`[결제] 키패드 위치 ${i} OCR 불명확: "${text.trim()}" → 📸 ${pinBtnPath}`);
                }
            } catch (e) {
                log(`[결제] 위치 ${i} OCR 오류: ${e.message}`);
            }
        }
        log(`[결제] 키패드 매핑 완료: ${JSON.stringify(digitMap)}`);

        // 모든 PIN 자리수가 매핑됐는지 검증
        const missing = [...pin].filter(d => !(d in digitMap));
        if (missing.length > 0) {
            log(`[결제] 매핑 누락 숫자: ${missing.join(',')}`);
            await notifyDiscord(`⚠️ ${slotLabel} — PIN 키패드 OCR 실패 (${missing.join(',')} 누락)`);
            await snap(naverPopup, `screenshots/errors/error_pin_mapping_${tag}.png`, { fullPage: true });
            return false;
        }

        dialogState.last = null;
        for (const digit of pin) {
            const idx = digitMap[digit];
            await keypadButtons[idx].click({ force: true }).catch(err => log(`[결제] PIN "${digit}" 클릭 오류: ${err.message}`));
            log(`[결제] PIN "${digit}" 클릭 (위치 ${idx})`);
            await new Promise(r => setTimeout(r, 200));
        }
        log(`[결제] PIN ${pin.length}자리 입력 완료, 응답 대기...`);
        await new Promise(r => setTimeout(r, 5000));

        const payDlg = dialogState.last || '';
        const finalUrl = naverPopup.url();

        // 결제 실패 감지
        if (payDlg.includes('결제실패') || payDlg.includes('실패') || payDlg.includes('오류') ||
            payDlg.includes('취소') || payDlg.includes('EP0')) {
            log(`[결제] ❌ 결제 실패 감지: ${payDlg}`);
            await snap(naverPopup, `screenshots/errors/error_pay_failed_${tag}.png`, { fullPage: true });
            await notifyDiscord(`❌ **결제 실패**\n${slotLabel} [${slot.category}]\n에러: ${payDlg.slice(0, 100)}`);
            return false;
        }

        // 결제 성공 시 Naver Pay 팝업이 자동 close → 닫혔으면 merchant page(영수증/완료 화면) 캡처
        const successTarget = naverPopup.isClosed() ? page : naverPopup;
        await snap(successTarget, `screenshots/reserved/paid_${tag}.png`, { fullPage: true });
        log(`[결제] ✅ 결제 완료 후 URL: ${finalUrl}`);
        await notifyDiscord(`💳 **결제 완료**\n${slotLabel} [${slot.category}]\n${payDlg.slice(0, 60) || '(없음)'}`);
        return true;
    } catch (err) {
        log(`[결제] 오류: ${err.message}`);
        await snap(page, `screenshots/errors/error_pay_${tag}.png`);
        await notifyDiscord(`⚠️ **결제 실패**\n${slotLabel} — ${err.message}`);
        return false;
    }
}

async function start() {
    log(`===========================================`);
    log(`🔥 현재 실행 모드: ${CONFIG.DRY_RUN ? '연습 모드 (테스트)' : '🚨 실제 예약 모드 🚨'}`);
    log(`===========================================`);

    // 환경 변수 필수 체크
    if (!CONFIG.ID || !CONFIG.PW) {
        log('오류: .env 파일에 USER_ID 또는 USER_PW가 설정되지 않았습니다.');
        return;
    }

    // 접수일 판단 (월간 모드는 접수일이 맞아야 진행 / Hunt 모드는 접수일이면 종료 — 서로 충돌 방지)
    if (!TEST_MODE) {
        const nowYear = _now.getFullYear();
        const nowMonth = _now.getMonth() + 1;
        const nowDay = _now.getDate();
        const todayStr = `${nowYear}-${String(nowMonth).padStart(2, '0')}-${String(nowDay).padStart(2, '0')}`;

        const thisMonthHolidays = await fetchHolidays(nowYear, nowMonth);
        let receptionDate;
        try {
            receptionDate = computeReceptionDate(nowYear, nowMonth, thisMonthHolidays);
        } catch (e) {
            log(`[접수일] 계산 오류: ${e.message} — 종료`);
            await notifyDiscord(`⚠️ 접수일 계산 실패 — ${e.message}`);
            return;
        }

        if (CANCEL_HUNT) {
            // TARGET_SLOT 수동 지정 모드는 아래 자동 가드(접수일/공휴일/주말) 모두 우회 — 사용자 명시 의도 우선
            if (!TARGET_SLOT) {
                // Hunt 모드: 접수일 당일은 monthly 회차(09:55~~10:20)와 충돌 방지 위해 10:30 이전 회차만 종료.
                // 10:30 이후엔 monthly 완료된 상태라 Hunt 정상 진입 (다음달 잔여 캡 추격 가능).
                if (todayStr === receptionDate) {
                    const h = _now.getHours();
                    const mi = _now.getMinutes();
                    if (h < 10 || (h === 10 && mi < 30)) {
                        log(`[hunt] 오늘은 이번 달 접수일(${receptionDate}), 10:30 이전 — monthly 충돌 방지 위해 종료`);
                        return;
                    }
                    log(`[hunt] 오늘은 접수일(${receptionDate})이지만 10:30 이후 — monthly 완료 가정, Hunt 정상 진입`);
                }
                // 공휴일은 사이트 자체가 슬롯을 안 열므로 Hunt 무의미 → 즉시 종료
                // (작업 스케줄러는 그대로 돌고 index.js 진입 직후 가지치기)
                if (thisMonthHolidays.has(todayStr)) {
                    log(`[hunt] 오늘(${todayStr})은 공휴일 — 사이트 슬롯 미개방으로 즉시 종료`);
                    return;
                }
                // 주말도 슬롯 미개방
                const todayDayIdx = _now.getDay();
                if (todayDayIdx === 0 || todayDayIdx === 6) {
                    log(`[hunt] 오늘(${todayStr})은 ${DAY_NAMES[todayDayIdx]} — 사이트 슬롯 미개방으로 즉시 종료`);
                    return;
                }
            }
            // state.json 누적 캡 사전 체크 — 브라우저 띄우기 전에 즉시 종료
            const preState = loadState();
            if (preState.reserved.length >= CONFIG.MONTHLY_CAP) {
                log(`[hunt] state.json 누적 ${preState.reserved.length}건 ≥ MONTHLY_CAP(${CONFIG.MONTHLY_CAP}) — 즉시 종료`);
                // 디스코드 알림은 이번 달 1회만 — 다음 달 _sch_sym 변경 시 자동 reset (30분 스팸 차단)
                if (!preState.capNotifiedAt) {
                    await notifyDiscord(`✅ **이번 달 캡 충족** (${preState.reserved.length}/${CONFIG.MONTHLY_CAP}건, ${_sch_sym}) — 다음달 슬롯 오픈(매월 20일)까지 Hunt 알림 중단`);
                    preState.capNotifiedAt = new Date().toISOString();
                    saveState(preState);
                    log(`[hunt] 캡 충족 디스코드 알림 발송 — 이번 달엔 더 이상 알리지 않음`);
                }
                return;
            }
            log(`[hunt] 일반 평일 실행 (접수일은 ${receptionDate}, 누적 ${preState.reserved.length}/${CONFIG.MONTHLY_CAP})`);
        } else {
            // 월간 모드: 오늘이 실제 접수일인지 체크
            if (todayStr !== receptionDate) {
                log(`[접수일] 오늘(${todayStr})은 이번 달 접수일(${receptionDate})이 아님 — 즉시 종료`);
                return;
            }
            CONFIG.OPEN_TIME = `${receptionDate} 10:00:00`;
            log(`[접수일] ✅ 오늘이 접수일(${receptionDate}) — 10:00 오픈 대기 진입`);
        }
    }

    // 모니터 3(1·2 아래)에 창을 띄우려면 가상 데스크톱 좌표 지정 필요.
    // .env의 WINDOW_X / WINDOW_Y로 튜닝 가능 (기본: 960, 1080 — 1080p 3모니터 배치 추정치)
    const winX = process.env.WINDOW_X ?? '960';
    const winY = process.env.WINDOW_Y ?? '1080';
    // Hunt 기본 headless. HEADLESS=false 환경변수로 수동 디버깅(네이버 2FA 팝업 등) 가능
    const isHeadless = CANCEL_HUNT && process.env.HEADLESS !== 'false';
    // launchPersistentContext — .user-data 폴더로 쿠키/세션/로그인상태 유지 → 네이버 봇 감지 방지
    // 사용자가 한 번 "로그인 상태 유지" 체크 후 로그인하면 이후 실행은 자동 인증
    const path = require('path');
    const USER_DATA_DIR = path.join(__dirname, '.user-data');
    log(`시스템 시작 및 브라우저 실행... (Edge, headless=${isHeadless}, window-position=${winX},${winY}, userDataDir=${USER_DATA_DIR})`);
    const context = await chromium.launchPersistentContext(USER_DATA_DIR, {
        channel: 'msedge',
        headless: isHeadless,
        viewport: { width: 1920, height: 1200 },
        args: [
            '--window-size=1920,1200',
            `--window-position=${winX},${winY}`
        ]
    });
    // launchPersistentContext가 기본 about:blank 탭을 만드므로 재사용 (탭 2개 방지)
    const page = context.pages()[0] || await context.newPage();
    // browser 변수와의 호환을 위해 alias
    const browser = { close: () => context.close() };

    // 알림창(dialog) 핸들러를 1회만 등록 — 다중 등록 시 같은 dialog 중복 accept로 크래시
    const dialogState = { last: null };
    page.on('dialog', async d => {
        dialogState.last = d.message();
        log(`[알림창] ${d.message().slice(0, 80)}`);
        try { await d.accept(); } catch (e) { /* 이미 처리된 경우 무시 */ }
    });

    // 1. 로그인
    try {
        log('로그인 페이지 접속 중...');
        await page.goto(CONFIG.LOGIN_URL, { waitUntil: 'networkidle' });
        
        await page.fill('#login_id', CONFIG.ID);
        await page.fill('.pw', CONFIG.PW);
        
        log('로그인 시도...');
        await Promise.all([
            page.click('.btn-login'),
            page.waitForNavigation({ waitUntil: 'networkidle' })
        ]);

        if (page.url().includes('login.php')) {
            throw new Error('로그인 실패! 정보를 확인하세요.');
        }
        log('로그인 성공!');
    } catch (e) {
        log('로그인 단계 오류: ' + e.message);
        await browser.close();
        return;
    }

    // 2. 공휴일 목록 사전 fetch (_sch_sym 기준 다음달)
    const [_hYear, _hMonth] = _sch_sym.split('-').map(Number);
    const holidaySet = await fetchHolidays(_hYear, _hMonth);

    // 3. 시간 동기화 및 대기
    const offset = await getOffset();
    log(`서버 시간 오프셋: ${offset}ms`);
    
    const openTime = new Date(CONFIG.OPEN_TIME).getTime();
    log(`오픈 예정 시각: ${CONFIG.OPEN_TIME}`);

    while (true) {
        const now = Date.now() + offset;
        if (now >= openTime - 5000) break; // 5초전까지 1초 단위 대기
        await new Promise(r => setTimeout(r, 1000));
    }

    log('오픈 5초 전! 정밀 대기 및 페이지 로딩 준비...');
    while (Date.now() + offset < openTime - 500) {
        // 루프 돌며 대기 (CPU 부하 최소화)
        await new Promise(r => setTimeout(r, 10));
    }

    // 3. 장바구니 좀비 정리 (이전 실행 잔여분 삭제)
    // KEEP_CART=true 또는 MANUAL_CART=true 면 스킵 — 기존 항목 유지하며 새 슬롯만 추가
    const KEEP_CART = process.env.KEEP_CART === 'true' || MANUAL_CART;
    if (!CONFIG.DRY_RUN && !KEEP_CART) {
        await clearCart(page, dialogState);
    } else if (KEEP_CART) {
        log(`[장바구니] ${MANUAL_CART ? 'MANUAL_CART' : 'KEEP_CART'}=true — 기존 항목 유지`);
    }

    // 4. 정각! 예약 페이지 진입
    log('정각 진입! 예약 페이지 접속...');
    await page.goto(CONFIG.RESERVE_URL, { waitUntil: 'domcontentloaded' });

    // 5. 다중 슬롯 그리디 예약
    const reservedByWeek = new Map();       // weekIdx → count
    const reservedHoursByWeek = new Map();  // weekIdx → Set<hour>
    const reservedByWeekCategory = new Map(); // "weekIdx-category" → count (주당 카테고리 캡)
    const processedKeys = new Set();        // 이미 시도한 슬롯 키 (date-hour) 제외
    const reservedSlots = [];               // 성공한 슬롯 요약용
    let totalReserved = 0;

    // state.json에서 회차 간 누적 카운터 복원 (TEST_MODE는 격리)
    // monthly 스케줄도 같은 state를 공유 — 접수일 회차 + Hunt 회차가 month-wide 캡을 누적 추적
    const persistedState = (TEST_MODE && !CANCEL_HUNT) ? { _sch_sym, reserved: [] } : loadState();
    for (const r of persistedState.reserved) {
        reservedByWeek.set(r.weekIdx, (reservedByWeek.get(r.weekIdx) || 0) + 1);
        const k = `${r.weekIdx}-${r.category}`;
        reservedByWeekCategory.set(k, (reservedByWeekCategory.get(k) || 0) + 1);
        if (!reservedHoursByWeek.has(r.weekIdx)) reservedHoursByWeek.set(r.weekIdx, new Set());
        reservedHoursByWeek.get(r.weekIdx).add(r.hour);
        // 같은 슬롯 재시도 방지
        processedKeys.add(`${String(r.date).padStart(2, '0').replace(/^0/, '')}-${r.hour}`);
        processedKeys.add(`${r.date}-${r.hour}`);
    }
    totalReserved = persistedState.reserved.length;
    if (totalReserved > 0) {
        log(`[state] ${_sch_sym} 누적 ${totalReserved}건 로드 — 주별=${JSON.stringify([...reservedByWeek])}, 주-카테고리=${JSON.stringify([...reservedByWeekCategory])}`);
    }
    let emptyRounds = 0;
    let consecFailures = 0;
    const MAX_EMPTY_ROUNDS = 5;
    const MAX_CONSEC_FAILURES = 3; // 3회 연속 실패 시 즉시 중단 (DOM 구조 문제 조기 감지)
    const slotKey = s => `${s.date}-${s.hour}`;
    const wcKey = (w, c) => `${w}-${c}`;

    // TEST_MODE(수동 테스트)는 1건만. CANCEL_HUNT(실전 루프)는 월 캡까지 정상 동작.
    const effectiveCap = (TEST_MODE && !CANCEL_HUNT) ? 1 : CONFIG.MONTHLY_CAP;
    let huntStatusSent = false;
    while (totalReserved < effectiveCap) {
        log(`슬롯 탐색 (누적 ${totalReserved}/${CONFIG.MONTHLY_CAP})...`);
        const allSlots = await collectSlots(page, holidaySet);
        if (allSlots.length > 0 && TEST_MODE) {
            const sample = allSlots.slice(0, 8).map(s => `${s.date}일 ${DAY_NAMES[s.dayIdx]} ${s.hour}시[${s.category}]`).join(', ');
            log(`[수집 샘플] ${sample}`);
        }

        // Hunt 모드 회차 시작 시 콘솔에만 1회 현황 출력 (Discord noise 회피)
        if (CANCEL_HUNT && !huntStatusSent) {
            log(`[Hunt] 캘린더 가용 슬롯 ${allSlots.length}건`);
            huntStatusSent = true;
        }

        // TARGET_SLOT가 있으면 해당 슬롯만 타겟 (스코어/PREFERRED/WEEKLY_TARGET/CATEGORY_CAPS 모두 우회).
        // 그 외엔 기존 흐름 — TEST_MODE/MANUAL_CART(수동)는 preferred 필터 완화, CANCEL_HUNT는 사용자 선호 시간만.
        const candidates = TARGET_SLOT
            ? allSlots
                .filter(s => String(s.date) === TARGET_DATE && s.hour === TARGET_HOUR)
                .filter(s => !processedKeys.has(slotKey(s)))
            : allSlots
                .filter(s => MANUAL_CART || (TEST_MODE && !CANCEL_HUNT) || (CONFIG.PREFERRED_HOURS[s.category] || []).includes(s.hour))
                .filter(s => !processedKeys.has(slotKey(s)))
                .filter(s => (reservedByWeek.get(s.weekIdx) || 0) < CONFIG.WEEKLY_TARGET)
                .filter(s => {
                    const cap = CONFIG.CATEGORY_CAPS[s.category] ?? Infinity;
                    return (reservedByWeekCategory.get(wcKey(s.weekIdx, s.category)) || 0) < cap;
                });

        if (candidates.length === 0) {
            emptyRounds++;
            if (emptyRounds >= MAX_EMPTY_ROUNDS || totalReserved > 0) {
                log(totalReserved > 0
                    ? '남은 후보 없음 — 예약 종료'
                    : `가용 슬롯 없음 (${MAX_EMPTY_ROUNDS}회 시도) — 종료`);
                break;
            }
            log(`후보 없음. 0.3초 후 새로고침... (${emptyRounds}/${MAX_EMPTY_ROUNDS})`);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await new Promise(r => setTimeout(r, 300));
            continue;
        }
        emptyRounds = 0;

        candidates.forEach(s => {
            s.score = scoreSlot(s, reservedByWeek, reservedHoursByWeek);
        });
        candidates.sort((a, b) => b.score - a.score);

        const best = candidates[0];
        log(`선택: ${best.date}일 ${DAY_NAMES[best.dayIdx]} ${best.text} [${best.category}, score=${best.score.toFixed(2)}]`);

        const ok = await reserveSlot(page, best, dialogState);
        processedKeys.add(slotKey(best)); // 성공/실패 무관 — 재시도 무한 루프 방지
        if (ok) {
            // MANUAL_CART 모드 — 카트 추가까지만, 결제 차단 (사용자가 직접 결제)
            const finalized = MANUAL_CART
                ? (log(`[MANUAL_CART] 카트 담김 — 결제 차단 (사용자 수동 처리)`), false)
                : await finalizePayment(page, best, dialogState);
            consecFailures = 0;
            reservedByWeek.set(best.weekIdx, (reservedByWeek.get(best.weekIdx) || 0) + 1);
            const k = wcKey(best.weekIdx, best.category);
            reservedByWeekCategory.set(k, (reservedByWeekCategory.get(k) || 0) + 1);
            if (!reservedHoursByWeek.has(best.weekIdx)) reservedHoursByWeek.set(best.weekIdx, new Set());
            reservedHoursByWeek.get(best.weekIdx).add(best.hour);
            reservedSlots.push(formatSlot(best) + (finalized ? ' ✅확정' : ' ⚠️장바구니만'));
            totalReserved++;
            log(`누적 ${totalReserved}/${CONFIG.MONTHLY_CAP}, 주별=${JSON.stringify([...reservedByWeek])}, 주-카테고리=${JSON.stringify([...reservedByWeekCategory])}`);

            // 결제 확정된 경우만 state.json에 영속 — DRY_RUN/MANUAL_CART/카트만담김은 제외
            if (finalized && !CONFIG.DRY_RUN && !MANUAL_CART) {
                persistedState.reserved.push({
                    date: best.date,
                    hour: best.hour,
                    category: best.category,
                    weekIdx: best.weekIdx,
                    dayIdx: best.dayIdx,
                    paidAt: new Date().toISOString()
                });
                saveState(persistedState);
                log(`[state] 저장: ${persistedState.reserved.length}/${CONFIG.MONTHLY_CAP}건 누적 영속`);
            }
        } else {
            consecFailures++;
            log(`예약 실패 (연속 ${consecFailures}/${MAX_CONSEC_FAILURES}) — 다음 후보로 진행`);
            if (consecFailures >= MAX_CONSEC_FAILURES) {
                log(`🛑 ${MAX_CONSEC_FAILURES}회 연속 실패로 조기 중단 — 폼 DOM 구조 확인 필요 (diag_form_*.png 참고)`);
                break;
            }
        }

        // 다음 라운드 전 캘린더 복귀
        await page.goto(CONFIG.RESERVE_URL, { waitUntil: 'domcontentloaded' });
        await new Promise(r => setTimeout(r, 300));
    }

    log(`예약 시도 종료. 총 ${totalReserved}건 처리.`);

    if (reservedSlots.length > 0) {
        const summary = `📋 **예약 완료 요약 (${reservedSlots.length}건)**\n` +
            reservedSlots.map((s, i) => `${i + 1}. ${s}`).join('\n');
        await notifyDiscord(summary);
    }
    // 가용 슬롯 없음은 일반적 비-이벤트라 Discord 미발송 (콘솔 로그만)

    if (TEST_MODE && totalReserved === 0) {
        await snap(page, 'screenshots/calendar/success_res.png', { fullPage: true });
        log('[TEST_MODE] 다음달 캘린더 전체를 success_res.png에 저장했습니다.');
    }
    await browser.close();
}

start().catch(e => log('심각한 오류: ' + e));
