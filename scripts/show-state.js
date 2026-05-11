// 현재 _sch_sym 예약 현황을 보기 좋게 출력 (state.json 읽기 전용)
// 사용법: npm run state
const fs = require('fs');
const path = require('path');

const STATE_PATH = path.join(__dirname, '..', 'state.json');
const DAY = ['일', '월', '화', '수', '목', '금', '토'];
const MONTHLY_CAP = 8;

let state;
try {
    state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8'));
} catch (e) {
    console.log(`state.json 없음 또는 파싱 실패 (${e.message}) — 예약 0건`);
    process.exit(0);
}

const reserved = state.reserved || [];
console.log(`\n=== ${state._sch_sym} 예약 현황 (총 ${reserved.length}/${MONTHLY_CAP}) ===\n`);

if (reserved.length === 0) {
    console.log('  (예약 없음)\n');
    process.exit(0);
}

const sorted = [...reserved].sort((a, b) =>
    (+a.date - +b.date) || (a.hour - b.hour) || ((a.court || 0) - (b.court || 0))
);

for (const r of sorted) {
    const d = String(r.date).padStart(2, '0');
    const h1 = String(r.hour).padStart(2, '0');
    const h2 = String(r.hour + 2).padStart(2, '0');
    const day = DAY[r.dayIdx] || '?';
    const court = r.court ? `코트${r.court}` : '코트?';
    const receipt = r.receiptNo ? ` 접수#${r.receiptNo}` : '';
    const paid = r.paidAt ? ` 결제 ${r.paidAt.slice(0, 10)}` : '';
    console.log(`  • ${state._sch_sym}-${d}(${day}) ${h1}:00~${h2}:00 ${court} [${r.category}]${receipt}${paid}`);
}

// 집계
const byW = {};
const byWC = {};
for (const r of reserved) {
    byW[r.weekIdx] = (byW[r.weekIdx] || 0) + 1;
    const k = `${r.weekIdx}-${r.category}`;
    byWC[k] = (byWC[k] || 0) + 1;
}
console.log(`\n  주별 누적: ${JSON.stringify(byW)}`);
console.log(`  주-카테고리: ${JSON.stringify(byWC)}\n`);
