// Hunt 회차 시작 전 month-cap 사전 체크 — run-hunt.bat에서 호출
// state.json에 이번 달 캡 도달 + 디스코드 알림 발송 완료 표식이 있으면 exit 99
// → bat이 이걸 보고 index.js 호출을 skip해 30분마다의 무의미한 fire 자체를 차단
// 그 외(첫 도달 / 캡 미도달 / 다음 달 _sch_sym 변경 후)는 exit 0 → bat이 index.js 정상 실행
const fs = require('fs');
const path = require('path');

const STATE_PATH = path.join(__dirname, '..', 'state.json');
const MONTHLY_CAP = 8;

try {
    const now = new Date();
    // _sch_sym 계산 로직은 index.js와 동일 (day<20 → 현재 달, day>=20 → 다음 달)
    const target = now.getDate() < 20
        ? new Date(now.getFullYear(), now.getMonth(), 1)
        : new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const sym = `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}`;

    const state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8'));

    if (state._sch_sym === sym &&
        Array.isArray(state.reserved) && state.reserved.length >= MONTHLY_CAP &&
        state.capNotifiedAt) {
        // 이번 달 캡 충족 + 알림 이미 보냄 → 다음 달 슬롯 오픈일까지 silent skip
        process.exit(99);
    }
} catch (e) { /* state.json 없음/파싱 실패/필드 없음 → 정상 진행 */ }

process.exit(0);
