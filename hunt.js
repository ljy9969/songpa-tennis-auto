const { spawn } = require('child_process');
const dotenv = require('dotenv');
const path = require('path');
dotenv.config();

// 평일 사이트 예약 기능 활성화 시간대(10~18시) 동안 30분 간격으로 index.js를 실전 모드로 실행.
// 기존 예약완료 슬롯이 취소되어 가용으로 복귀하면 사용자 PREFERRED_HOURS에 부합하는 슬롯을 잡아 결제.
// CANCEL_HUNT=true 환경변수로 index.js의 안전장치를 우회하고 실전 결제 경로로 진입.

const START_HOUR = 10;
const END_HOUR = 18;
const INTERVAL_MS = 30 * 60 * 1000; // 30분

let _logFirstEmitted = false;
function log(msg) {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    if (!_logFirstEmitted) {
        const dayKr = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
        const ts = `${String(d.getFullYear()).slice(2)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${dayKr} ${time}`;
        console.log('');
        console.log(`[${ts}] [HUNT] ${msg}`);
        _logFirstEmitted = true;
    } else {
        console.log(`[${time}] [HUNT] ${msg}`);
    }
}

const DISCORD_PREFIX = '[🎾 Tennis]';
async function notifyDiscord(content) {
    const url = process.env.DISCORD_WEBHOOK;
    if (!url) return;
    try {
        await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: `${DISCORD_PREFIX} ${content}` })
        });
    } catch (e) {
        log(`Discord 오류: ${e.message}`);
    }
}

function runIndex() {
    return new Promise((resolve) => {
        log('--- index.js 회차 시작 ---');
        const env = { ...process.env, CANCEL_HUNT: 'true' };
        const child = spawn(process.execPath, ['index.js'], {
            cwd: __dirname,
            env,
            stdio: 'inherit'
        });
        child.on('exit', (code) => {
            log(`--- index.js 회차 종료 (code=${code}) ---`);
            resolve(code ?? 0);
        });
        child.on('error', (err) => {
            log(`spawn 오류: ${err.message}`);
            resolve(-1);
        });
    });
}

async function main() {
    log(`취소 사냥 루프 시작 (${START_HOUR}:00~${END_HOUR}:00, 30분 간격)`);

    let cycle = 0;
    while (true) {
        const now = new Date();
        const hour = now.getHours();

        if (hour >= END_HOUR) {
            log(`${END_HOUR}시 도달 — 종료`);
            break;
        }

        if (hour < START_HOUR) {
            const minute = now.getMinutes();
            const waitMs = ((START_HOUR - hour) * 60 - minute) * 60 * 1000;
            log(`${START_HOUR}시 전 — ${Math.round(waitMs / 60000)}분 대기`);
            await new Promise(r => setTimeout(r, waitMs));
            continue;
        }

        cycle++;
        log(`회차 ${cycle} 시작 (현재 ${hour}시)`);
        await runIndex();

        const afterHour = new Date().getHours();
        if (afterHour >= END_HOUR) {
            log(`실행 후 ${END_HOUR}시 초과 — 종료`);
            break;
        }

        log(`다음 회차까지 30분 대기`);
        await new Promise(r => setTimeout(r, INTERVAL_MS));
    }
}

main().catch(e => {
    console.error('hunt.js 심각한 오류:', e);
    process.exit(1);
});
