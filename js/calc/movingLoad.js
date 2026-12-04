// movingLoad.js - 상부슬래브 이동하중 (설계조건 ▸ 상재하중 ▸ 활하중 재하방법 = '이동하중', 도로)
//
// ACulvert 계산서 '하중계산 3) 상부슬래브에 작용하는 활하중' 과 같은 방식:
//   · 설계유효지간 L (벽 중심 간 최대 지간), 충격계수 i = 15/(40 + L) ≤ 0.3
//   · 분포폭 E = 1.2 + 0.06·L ≤ 2.1 m
//   · 차로수 n (차도폭 Wc: 6.0 / 9.1 / 12.8 / 16.4 / 20.1 / 23.8 m 경계), 다차로 감소 (3차로 0.9, 4차로 이상 0.75)
//   · DB 하중 (단위폭당 선하중, kN/m):
//       차량진행방향 ∥ 주철근 : 축하중 Pr = 2n·P·(1+i) / (E + 1.8 + 3.0·(n − 1)) × 감소계수, Pf = Pr / 4
//                               (P = 후륜하중, 전축-후축-후축 4.2 m 간격, 양방향)
//       차량진행방향 ⊥ 주철근 : 바퀴하중 Pw = P·(1+i) / E 가 차로 안 1.8 m, 차로 사이 1.2 m 간격으로 지간 방향에 놓인다
//   · DL 하중 : 등분포 Wl = w·(1+i)/3, 집중 Pm(휨) / Ps(전단: 지점부 위치) = P·(1+i)/3  (차로폭 3 m 당)
//   · 재하위치는 상부슬래브(벽 중심선 사이)를 L/8 이하 간격으로 이동 → 위치별 하중경우(variants)
//     해석기(frame2d)는 조합마다 위치별 결과를 만들어 포락한다.
//
// movingLive(d, info) → { on, L, i, E, n, red, Pr, Pf, Pw, Wl, Pm, Ps, lines, variants: [{ name, items }], bearing }
//   info = { L (상부슬래브 프레임 길이 m), span (설계유효지간 m), roadW (차도폭 m), WLh, WRh (벽 바깥 내민부 m), W (구조물 폭 m) }

import { DB_WHEEL } from './design.js';

const f3 = (v) => (Math.round(v * 1000) / 1000).toFixed(3);

/** DL 하중 (등급별, 차로당): DL-24 기준 w 12.7 kN/m, Pm 108 kN, Ps 156 kN */
const DL_BASE = { w: 12.7, Pm: 108, Ps: 156 };

/** 차도폭 → 재하 차로수 */
export function laneCount(Wc) {
    const bounds = [6.0, 9.1, 12.8, 16.4, 20.1, 23.8, 27.4];
    let n = 1;
    for (const b of bounds) if (Wc >= b) n++;
    return n;
}

/** 다차로 감소계수 */
export function laneReduction(n) {
    return n <= 2 ? 1.0 : n === 3 ? 0.9 : 0.75;
}

/** 이동하중을 쓰는가 */
export function isMoving(d) {
    return d && d.live && d.live.method === '이동하중' && d.live.kind === '도로';
}

export function movingLive(d, info) {
    const lv = d.live;
    const P = DB_WHEEL[lv.grade] || 96;
    const scale = P / 96;
    const L = Math.max(0.1, info.span);
    const i = Math.min(0.3, 15 / (40 + L));
    // 노출암거(토피 없음)는 설계선택사항 '노출암거시 유효폭상한' (2.1 / 1.5 m), 그 외 2.1 m
    const Ecap = info.exposed && (d.opt.exposedWidth || '2.1m') === '1.5m' ? 1.5 : 2.1;
    const E = Math.min(Ecap, 1.2 + 0.06 * L);
    const Wc = +lv.roadW > 0 ? +lv.roadW : Math.max(3, info.roadWAuto || 0);
    const nMax = laneCount(Wc);
    const parallel = (d.opt.traffic || '') === '암거주철근에 평행';
    const lines = [];
    lines.push(`이동하중 (${lv.grade}) : 설계유효지간 L = ${f3(L)} m, 충격계수 i = 15/(40+L) = ${f3(15 / (40 + L))} ${15 / (40 + L) > 0.3 ? '> 0.3 → 0.300' : ''}`);
    lines.push(`분포폭 E = 1.2 + 0.06·L = ${f3(1.2 + 0.06 * L)}${1.2 + 0.06 * L > Ecap ? ` > ${Ecap.toFixed(1)}${info.exposed ? ' (노출암거)' : ''} → ${f3(Ecap)}` : ''} m`);
    lines.push(`차도폭 Wc = ${f3(Wc)} m${+lv.roadW > 0 ? '' : ' (입력 없음 → 암거 연장)'} → 최대 ${nMax} 차로 재하`);

    // DB: 차로수별 축하중 (단위폭) — 가장 큰 경우 적용
    let best = null;
    const rows = [];
    for (let n = 1; n <= nMax; n++) {
        const red = laneReduction(n);
        const Pr = 2 * n * P * (1 + i) / (E + 1.8 + 3.0 * (n - 1)) * red;
        rows.push({ n, red, Pr });
        if (!best || Pr > best.Pr) best = { n, red, Pr };
    }
    const Pr = best.Pr, Pf = Pr / 4;
    const Pw = P * (1 + i) / E;
    if (parallel) {
        lines.push('차량진행방향이 암거 주철근에 평행 → 축하중을 분포폭으로 나눈 선하중');
        for (const r of rows) lines.push(`  ${r.n}차로 : Pr = ${2 * r.n}×${f3(P)}×${f3(1 + i)} / (${f3(E)} + 1.8${r.n > 1 ? ` + 3.0×${r.n - 1}` : ''})${r.red < 1 ? ` × ${r.red}` : ''} = ${f3(r.Pr)} kN/m`);
        lines.push(`∴ ${best.n}차로 재하 : Pr = ${f3(Pr)} kN/m (후축), Pf = Pr/4 = ${f3(Pf)} kN/m (전축), 축간거리 4.2 m`);
    } else {
        lines.push('차량진행방향이 암거 주철근에 직각 → 바퀴하중을 분포폭 E 로 나눈 선하중을 지간방향에 배치');
        lines.push(`  Pw = P·(1+i)/E = ${f3(P)}×${f3(1 + i)} / ${f3(E)} = ${f3(Pw)} kN/m, 바퀴간격 1.8 m (차로 내) / 1.2 m (차로 사이)`);
    }
    const Wl = DL_BASE.w * scale * (1 + i) / 3, Pm = DL_BASE.Pm * scale * (1 + i) / 3, Ps = DL_BASE.Ps * scale * (1 + i) / 3;
    lines.push(`DL 하중 : Wl = ${f3(DL_BASE.w * scale)}×${f3(1 + i)}/3 = ${f3(Wl)} kN/m², Pm = ${f3(DL_BASE.Pm * scale)}×${f3(1 + i)}/3 = ${f3(Pm)} kN/m, Ps = ${f3(DL_BASE.Ps * scale)}×${f3(1 + i)}/3 = ${f3(Ps)} kN/m`);

    // ── 재하위치 ──
    const Lf = info.L;
    const nStep = Math.max(8, Math.ceil(Lf / 0.75));
    const xs = [];
    for (let k = 0; k <= nStep; k++) xs.push(Lf * k / nStep);
    const variants = [];
    const seen = new Set();
    const addVar = (name, loads, wl = 0) => {
        const pts = loads.filter(q => q.x >= -1e-9 && q.x <= Lf + 1e-9 && q.P > 0);
        if (!pts.length && !wl) return;
        const sig = pts.map(q => `${q.x.toFixed(3)}:${q.P.toFixed(3)}`).sort().join('|') + `|${wl}`;
        if (seen.has(sig)) return;
        seen.add(sig);
        const items = pts.map(q => ({ target: 'top', kind: 'point', pos: +Math.min(Lf, Math.max(0, q.x)).toFixed(4), P: +q.P.toFixed(4), dir: 'gravity' }));
        if (wl) {
            items.push({ target: 'top', kind: 'dist', w1: +wl.toFixed(4), w2: +wl.toFixed(4), dir: 'gravity' });
            items.push({ target: 'top', kind: 'point', pos: 0, P: +(wl * info.WLh).toFixed(4), dir: 'gravity' });
            items.push({ target: 'top', kind: 'point', pos: Lf, P: +(wl * info.WRh).toFixed(4), dir: 'gravity' });
        }
        variants.push({ name, items });
    };
    if (parallel) {
        const axles = [{ dx: 0, P: Pf }, { dx: 4.2, P: Pr }, { dx: 8.4, P: Pr }];
        for (const x of xs) {
            // 후축(가운데 축)을 x 에 두고 양방향
            addVar(`DB →  x=${f3(x)}`, axles.map(a => ({ x: x + a.dx - 4.2, P: a.P })));
            addVar(`DB ←  x=${f3(x)}`, axles.map(a => ({ x: x - a.dx + 4.2, P: a.P })));
        }
    } else {
        // 차로 내 1.8 m, 차로 사이 1.2 m 로 바퀴를 놓는다 (재하 차로수 nMax 까지, 감소계수 적용)
        const offs = [];
        for (let n = 0; n < nMax; n++) { offs.push(n * 3.0); offs.push(n * 3.0 + 1.8); }
        const red = laneReduction(nMax);
        for (const x of xs) {
            addVar(`DB →  x=${f3(x)}`, offs.map(o => ({ x: x + o, P: Pw * red })));
            addVar(`DB ←  x=${f3(x)}`, offs.map(o => ({ x: x - o, P: Pw * red })));
        }
    }
    // DL: 등분포 + 집중하중 (지점부 L/8 이내는 Ps, 그 외 Pm)
    for (const x of xs) {
        const nearSup = x <= Lf / 8 + 1e-9 || x >= Lf * 7 / 8 - 1e-9;
        addVar(`DL x=${f3(x)}`, [{ x, P: nearSup ? Ps : Pm }], Wl);
    }

    // 기초 지지력용 활하중 (ACulvert '기초 지지력 검토' 2) 활하중)
    const W = info.W;
    // ⊥ : 폭 W 안에 들어가는 바퀴 수 (1.8 / 1.2 m 간격)
    let nW = 0;
    for (let n = 0; n < nMax; n++) for (const o of [n * 3.0, n * 3.0 + 1.8]) if (o <= W + 1e-9) nW++;
    const qDB = parallel ? 2 * Pr / W : Math.max(1, nW) * Pw * laneReduction(nMax) / W;
    const qDL = Wl + Ps / W;
    const bearing = {
        q: Math.max(qDB, qDL),
        lines: [
            parallel ? `DB : (2 × ${f3(Pr)}) / ${f3(W)} = ${f3(qDB)} kN/m²` : `DB : ${Math.max(1, nW)} × ${f3(Pw)}${laneReduction(nMax) < 1 ? ` × ${laneReduction(nMax)}` : ''} / ${f3(W)} = ${f3(qDB)} kN/m²`,
            `DL : ${f3(Wl)} + ${f3(Ps)} / ${f3(W)} = ${f3(qDL)} kN/m²`,
            `DB 와 DL 중 최대값 적용 : ${f3(Math.max(qDB, qDL))} kN/m²`,
        ],
    };
    lines.push(`재하위치 : 상부슬래브 0 ~ ${f3(Lf)} m 를 ${nStep} 등분, DB 양방향 + DL → ${variants.length} 개 위치 (위치별 해석 후 포락)`);
    return { on: true, L, i, E, n: best.n, nMax, red: best.red, Pr, Pf, Pw, Wl, Pm, Ps, parallel, lines, variants, bearing };
}
