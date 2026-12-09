// approachRebar.js - 접속슬래브 배근 데이터 · 철근 · 설계검토 (배근 입력 > 접속슬래브 배근, 매뉴얼 5.12)
//
// 데이터: culverts[i].rebar.approach = { list: [ {                         (c.approach.list 와 같은 순서)
//   main: { top:{ ctc, dia }, bottom:{ ctc, dia } },     주철근 (구조물 직각방향 = 접속슬래브 경간방향)
//   horz: { top:{ ctc, dia }, bottom:{ ctc, dia } },     수평(배력)철근 (구조물 길이방향)
//   cover:{ top, bottom, side },                         피복
//   shear:{ ctc, dia, n (묶는 구간), type } } ] }
// 설계: 브래킷과 끝단 지반에 단순지지된 보 (경간 = 접속슬래브 길이 L1+L2+L3), 고정하중 + DB 활하중(후륜 1개),
//       활하중 분포폭 E = 1.2 + 0.06·L ≤ 2.1 m (주철근이 차량진행방향과 평행), 충격계수 i = 15/(40+L) ≤ 0.3,
//       계수하중 1.3·D + 2.15·(L+I)  (도로교설계기준 강도설계법).

import { getApproach, approachSection, approachPlan } from './approachGeom.js';
import { sectionGeom } from './sectionGeom.js';
import { getDesign, DB_WHEEL, isLsd, lsdMaterial } from './design.js';
import { flexureLsd, requiredAsLsd, shearLsd, serviceLsd } from './rcLsd.js';
import { barArea, barD, materials, getSettings, coverOf, devLength, lapLength, getRebarCommon } from './rebar.js';
import { shapeFromPts } from './barShapes.js';
import { defaultBracketRebar } from './rebarHaunch.js';
import { flexure, shear as rcShear, crack } from './rcDesign.js';
import { shearDims } from './shearBars.js';
import { checkCondition } from './loadHelpers.js';

export const CTC_OPTS = [100, 125, 150, 200, 250, 300];
const n0 = (v) => (v != null && v !== '' && isFinite(+v) ? +v : 0);

/** 브래킷 철근 (배근 입력 > 헌치·단절점부 ▸ 브래킷철근) 저장값 + 기본값 { L, R } */
export function getBracketRebar(c) {
    const d = defaultBracketRebar();
    const s = (c && c.rebar && c.rebar.bracket) || {};
    return { L: { ...d.L, ...(s.L || {}) }, R: { ...d.R, ...(s.R || {}) } };
}

/** 접속슬래브가 입력되어 있는가 */
export function hasApproach(c) {
    return !!(c && c.approach && Array.isArray(c.approach.list) && c.approach.list.length);
}

export function defaultApproachRebar(a) {
    const thick = Math.max(n0(a && a.H1), n0(a && a.H2));
    const big = thick >= 400;
    return {
        main: { top: { ctc: 250, dia: big ? 'D22' : 'D19' }, bottom: { ctc: 125, dia: big ? 'D22' : 'D19' } },
        horz: { top: { ctc: 300, dia: 'D19' }, bottom: { ctc: 150, dia: 'D19' } },
        cover: { top: 80, bottom: 80, side: 80 },
        shear: { ctc: 300, dia: 'D19', n: 4, type: '꺽인ㄷ형' },
    };
}

export function getApproachRebar(c, i) {
    const list = getApproach(c).list;
    const a = list[i];
    if (!a) return null;
    const s = c.rebar && c.rebar.approach && c.rebar.approach.list && c.rebar.approach.list[i];
    const d = defaultApproachRebar(a);
    if (!s) return d;
    return {
        main: { top: { ...d.main.top, ...((s.main || {}).top || {}) }, bottom: { ...d.main.bottom, ...((s.main || {}).bottom || {}) } },
        horz: { top: { ...d.horz.top, ...((s.horz || {}).top || {}) }, bottom: { ...d.horz.bottom, ...((s.horz || {}).bottom || {}) } },
        cover: { ...d.cover, ...(s.cover || {}) },
        shear: { ...d.shear, ...(s.shear || {}) },
    };
}

/** 접속슬래브 치수: { Ltot, Wa (길이방향 폭), t (평균 두께), H1, H2, skew (사각 sin) } */
export function approachDims(p, c, i) {
    const a = getApproach(c).list[i];
    const g = sectionGeom(c, 0);
    const sec = approachSection(c, a, g);
    let Wa = 0;
    try { const pl = approachPlan(p, c, a); Wa = Math.abs(pl.staE - pl.staS) * 1000; } catch { Wa = 10000; }
    const ang = n0(a.s && a.s.ang) || 90;
    return { a, sec, Ltot: sec.Ltot, Wa, H1: n0(a.H1), H2: n0(a.H2), t: (n0(a.H1) + n0(a.H2)) / 2, sin: Math.abs(Math.sin(ang * Math.PI / 180)) || 1 };
}

/**
 * 접속슬래브 평면 철근 배치 (ACulvert 접속슬래브 배근도 방식).
 * 국부좌표: u = 구조물 길이방향 (구조물쪽 변의 시점 끝 = 0), y = 구조물쪽 변에서 바깥쪽 (0 ~ Ltot).
 * 평면은 사다리꼴: 시점 끝변 u = uS(y), 종점 끝변 u = uE(y) (각도 a.s.ang / a.e.ang).
 *   · 피복 : 끝변에서 직각으로 cover.side (u 방향으로는 side / sinθ), 구조물쪽·바깥 변에서 cover.side
 *   · 주철근 (구조물 직각, 길이 Ltot − 2·side) : 양 끝변 피복선 안쪽에서 전 길이가 들어가는 구간 [ua, ub] 에
 *     양 끝 철근 + 표준간격, 남는 길이는 양쪽 첫 간격에 반씩 (ACulvert '70 193 29@250 192 44')
 *   · 끝변 쪽 삼각형 구간 : 끝변과 나란한 주철근 (-1 시점, -2 종점), 길이 (Ltot − 2·side) / sinθ
 *   · 수평철근 (구조물 길이방향) : 구조물쪽부터 표준간격, 마지막 300 이상 남는 길이는 두 간격으로 나눔
 *     (ACulvert '5@300=1.500 + 2' / '10@150=1.500 + 2'), 길이는 위치마다 끝변 피복선 사이 (변화철근)
 *   · 하면 철근은 양 끝을 상면 철근 높이까지 올린다 (ㄷ형, b = 두께 − 상하 피복)
 * 반환: { L, W0, uS, uE, sinS, sinE, main:{ top|bottom:{ ua, ub, xs:[u], fanS:[d], fanE:[d] } }, horz:{ top|bottom:{ ys:[y], len:[mm] } }, Lm, hookB }
 */
export function approachLayout(p, c, i) {
    const r = getApproachRebar(c, i);
    const D = approachDims(p, c, i);
    const a = D.a, cv = r.cover, side = n0(cv.side);
    const L = D.Ltot;
    const St = n0(a.St);
    const sgn = a.side === '우측' ? 1 : -1;
    const cotOf = (ang) => { const t = (n0(ang) || 90) * Math.PI / 180; return Math.abs(Math.sin(t)) < 1e-6 ? 0 : Math.cos(t) / Math.sin(t); };
    const sinOf = (ang) => Math.abs(Math.sin((n0(ang) || 90) * Math.PI / 180)) || 1;
    const kS = -cotOf(a.s && a.s.ang) * sgn, kE = -cotOf(a.e && a.e.ang) * sgn;   // du/dy
    const W0 = D.Wa;
    const uS = (y) => kS * (St + y) - kS * St;
    const uE = (y) => W0 + kE * (St + y) - kE * St;
    const sinS = sinOf(a.s && a.s.ang), sinE = sinOf(a.e && a.e.ang);
    const cS = side / sinS, cE = side / sinE;
    const y0 = side, y1 = L - side;
    const Lm = Math.max(0, y1 - y0);
    // 주철근 전 길이 구간 (양 끝변 피복선의 안쪽)
    const ua = Math.max(uS(y0), uS(y1)) + cS;
    const ub = Math.min(uE(y0), uE(y1)) - cE;
    // 상·하면 중 큰 간격(기준)으로 표준간격 구간을 정하고, 작은 간격 면은 그 구간을 나눈다
    // (ACulvert: 상면 29@250 = 7.250, 하면 58@125 = 7.250 — 남는 길이 193/192 는 양 면 같음)
    const main = {};
    const ctcOf = (k) => Math.max(50, n0(r.main[k].ctc) || 250);
    const base = Math.max(ctcOf('top'), ctcOf('bottom'));
    const span = Math.max(0, ub - ua);
    // 양 끝 첫 간격이 기준간격의 절반 이상 되도록 표준간격 수를 하나 줄인다 (7.635 → 29@250 + 193/192)
    const nb = Math.max(0, Math.floor(span / base + 1e-9) - 1);
    const rem = span - nb * base;
    const gapS = Math.max(0, ua - (Math.min(uS(y0), uS(y1)) + cS));
    const gapE = Math.max(0, (Math.max(uE(y0), uE(y1)) - cE) - ub);
    for (const k of ['top', 'bottom']) {
        const ctc = ctcOf(k);
        const m = Math.max(1, Math.round(base / ctc));
        const xs = [];
        if (ub > ua) {
            xs.push(ua);
            const first = rem < 1 ? 0 : rem / 2;
            for (let q = 0; q <= nb * m; q++) {
                const u = ua + first + q * base / m;
                if (u > ua + 1 && u < ub - 1) xs.push(u);
            }
            xs.push(ub);
        }
        // 끝변 쪽 삼각형: 끝변과 나란한 철근. 첫 주철근 ~ 넓은 쪽 끝변 피복선 간격의 끝변 직각 성분을 기준간격으로 나눈 수 (ACulvert 개수와 ±1)
        const fan = (gap, sn) => { const x = gap * sn / base; return x < 0.5 ? 0 : Math.round(x) * m + 1; };
        main[k] = { ua, ub, xs, ctc, nFanS: fan(gapS, sinS), nFanE: fan(gapE, sinE), gapS, gapE };
    }
    const horz = {};
    for (const k of ['top', 'bottom']) {
        const ctc = Math.max(50, n0(r.horz[k].ctc) || (k === 'top' ? 300 : 150));
        const ys = [];
        const n = Math.max(0, Math.floor((Lm - 300) / ctc));
        for (let q = 0; q <= n; q++) ys.push(y0 + q * ctc);
        const rem = Lm - n * ctc;
        if (rem > 1) { if (rem >= 300) ys.push(y0 + n * ctc + rem / 2); ys.push(y1); }
        const len = ys.map(y => Math.max(0, (uE(y) - cE) - (uS(y) + cS)));
        horz[k] = { ys, len, ctc };
    }
    const hookB = Math.max(0, Math.round(Math.max(D.H1, D.H2) - n0(cv.top) - n0(cv.bottom)));
    return { L, W0, uS, uE, kS, kE, sinS, sinE, cS, cE, y0, y1, Lm, main, horz, hookB, r, D };
}

/** 접속슬래브 재료(fckApproach·fyApproach)로 바꾼 프로젝트 — 정착·이음 길이용 */
export function approachMatProject(p) {
    const e = (p && p.design && p.design.env) || {};
    const fck = +e.fckApproach || +e.fck, fy = +e.fyApproach || +e.fy;
    return { ...p, design: { ...(p.design || {}), env: { ...e, fck, fy } } };
}

/** 표준길이를 넘는 철근의 이음 (접속슬래브 재료, 인장 B급) */
function approachLap(p, c, L, dia) {
    const std = n0(getSettings(c, 0).lapStdLen) || 8000;
    if (!(L > std)) return { lap: 0, lapN: 0 };
    const lap = lapLength(approachMatProject(p), dia, { cls: 'B' });
    return { lap, lapN: Math.ceil((L - std) / Math.max(1000, std - lap)) };
}

/** 철근 목록 [{ desc, prefix, dia, shape, dims, count, main, long }] */
export function approachBars(p, c, i) {
    const r = getApproachRebar(c, i);
    if (!r) return [];
    const D = approachDims(p, c, i);
    const cv = r.cover;
    const name = `접속슬래브${i + 1}(${D.a.side})`;
    const out = [];
    const Y = approachLayout(p, c, i);
    const Lmain = Y.Lm;
    const mk = getRebarCommon(p).marks;
    const pre = (k, d) => (mk[k] != null ? String(mk[k]) : d);
    const pM = pre('apMain', 'AS'), pH = pre('apHorz', 'AH'), pV = pre('apShear', 'AV'), pB = pre('apBracket', 'BR');
    const shp = (A, hook) => (hook ? { shape: 3, dims: { A: hook, B: Math.round(A), C: hook } } : { shape: 1, dims: { A: Math.round(A) } });
    for (const [k, t] of [['top', '상면'], ['bottom', '하면']]) {
        const m = r.main[k];
        if (!m.dia) continue;
        const hook = k === 'bottom' ? Y.hookB : 0;
        const M = Y.main[k];
        out.push({ desc: `${name} ${t} 주철근`, prefix: pM, dia: m.dia, ...shp(Lmain, hook), count: M.xs.length, main: true, long: true });
        if (M.nFanS) out.push({ desc: `${name} ${t} 주철근 (시점 사각)`, prefix: pM, dia: m.dia, ...shp(Lmain / Y.sinS, hook), count: M.nFanS, main: true, long: true });
        if (M.nFanE) out.push({ desc: `${name} ${t} 주철근 (종점 사각)`, prefix: pM, dia: m.dia, ...shp(Lmain / Y.sinE, hook), count: M.nFanE, main: true, long: true });
    }
    for (const [k, t] of [['top', '상면'], ['bottom', '하면']]) {
        const m = r.horz[k];
        if (!m.dia) continue;
        const H = Y.horz[k];
        if (!H.ys.length) continue;
        const hook = k === 'bottom' ? Y.hookB : 0;
        const mx = Math.round(Math.max(...H.len)), mn = Math.round(Math.min(...H.len));
        const base = shp(mx, hook);
        const lp = approachLap(p, c, (mx + mn) / 2 + 2 * hook, m.dia);
        out.push({ desc: `${name} ${t} 수평철근${mx !== mn ? ' (변화)' : ''}`, prefix: pH, dia: m.dia, ...base, ...(mx !== mn ? { vars: hook ? { b: mn } : { a: mn } } : {}), count: H.ys.length, main: false, long: true, ...lp });
    }
    const sh = r.shear;
    if (sh.dia) {
        const sp = n0(r.main.bottom.ctc) || 125;
        const sd = shearDims(p, sh.type, { t: D.t, cA: cv.top, cB: cv.bottom, dm: barD(r.main.bottom.dia), ds: barD(sh.dia), nMain: +sh.n || 4, sp, dia: sh.dia });
        const nx = Math.max(1, Math.floor(Lmain / Math.max(50, n0(sh.ctc))) + 1);
        const ny = Math.max(1, Math.ceil((D.Wa - 2 * cv.side) / ((+sh.n || 4) * sp)));
        out.push({ desc: `${name} 전단철근`, prefix: pV, dia: sh.dia, shape: sd.shape, dims: sd.dims, count: nx * ny, main: false });
    }
    out.push(...bracketBars(p, c, i).rows.map(o => ({ ...o, prefix: pB })));
    // 다웰바 (구조물 쪽 받침부, ACulvert 'D3 D25 L=400 x 36'): 접속슬래브 폭 / CTC
    const dw = D.a.dowel || {};
    if (dw.dia && n0(dw.ctc) > 0 && n0(dw.len) > 0) {
        const n = Math.max(1, Math.floor((D.Wa - 2 * cv.side) / n0(dw.ctc)) + 1);
        out.push({ desc: `${name} 다웰바`, prefix: pB, dia: dw.dia, shape: 1, dims: { A: Math.round(n0(dw.len)) }, count: n, main: false });
    }
    return out;
}

/**
 * 브래킷 철근 형상 (ACulvert 구조도 '브래킷 상세': BR1 주철근 ㄷ자 절곡, 폐합스터럽, 수평철근).
 * 좌표: approachSection 단면 (x = 0 벽체 외면, x > 0 브래킷 쪽, y 절대). 벽체 안쪽은 x < 0.
 *   주철근  : 벽체 안 (벽두께/2) → 브래킷 상면 → 외단 수직 → 경사면 나란히 벽체 안까지 → 아래로 정착길이 ld
 *   폐합스터럽: 브래킷 상단에서 S1, S1+S2, … 깊이 (브래킷 안에 드는 단만), 외단(피복) ~ 벽체 안 (벽두께/2), 주철근 mainN 개를 감싼다
 *   수평철근 : 주철근 꺾임점마다 1개 (브래킷 길이 = 접속슬래브 폭)
 * 반환: { main:{dia,pts,n,ctc}, stirrups:[{dia,y,x0,x1,n}], horz:[{dia,pt}], rows }
 */
export function bracketBars(p, c, i) {
    const D = approachDims(p, c, i);
    const a = D.a, b = a.bracket || {};
    const r = getApproachRebar(c, i);
    if (!r) return { main: null, stirrups: [], horz: [], rows: [] };
    const sec = D.sec;
    const g = sectionGeom(c, 0);
    const st = getSettings(c, 0);
    const side = /우/.test(a.side || '') ? 'R' : 'L';
    const rb = getBracketRebar(c)[side];
    const tw = side === 'L' ? n0(g.WL) : n0(g.WR);
    const bW = n0(b.bW), bH2 = n0(b.bH2), bH3 = n0(b.bH3), yBr = sec.yBr;
    const name = `접속슬래브${i + 1}(${a.side})`;
    const empty = { main: null, stirrups: [], horz: [], rows: [] };
    if (!(bW > 0) || !(bH2 + bH3 > 0) || !(tw > 0)) return empty;
    const cc = coverOf(st, side === 'L' ? 'left' : 'right', 'O', 1) + barD(rb.dia) / 2;   // 철근 중심 피복 (bracketCheck 와 같은 값)
    const xa = -tw / 2;
    const W = Math.max(0, D.Wa - 2 * n0(r.cover.side));
    const ctc = +st.ctc || 250;
    const nCyc = (rb.c1 ? 1 : 0) + (rb.c2 ? 1 : 0);
    const sMain = nCyc >= 2 ? ctc / 2 : ctc;
    const rows = [];
    // 경사면 안쪽 오프셋 직선: A(bW, yBr−bH2) → B(0, yBr−bH2−bH3), 법선은 위쪽
    const A = [bW, yBr - bH2], B = [0, yBr - bH2 - bH3];
    const L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
    const u = [(B[0] - A[0]) / L, (B[1] - A[1]) / L];
    let nrm = [-u[1], u[0]]; if (nrm[1] < 0) nrm = [-nrm[0], -nrm[1]];
    const yOnSlope = (x) => {   // 오프셋 경사선 위 x 에서의 y
        const p0 = [A[0] + nrm[0] * cc, A[1] + nrm[1] * cc];
        return Math.abs(u[0]) < 1e-9 ? p0[1] : p0[1] + (x - p0[0]) * u[1] / u[0];
    };
    const xOut = bW - cc;
    let main = null;
    if (rb.dia && nCyc) {
        const ld = devLength(p, rb.dia) || 40 * barD(rb.dia);
        const y3 = yOnSlope(xa);
        const pts = [[xa, yBr - cc], [xOut, yBr - cc], [xOut, Math.min(yBr - cc, yOnSlope(xOut))], [xa, y3], [xa, y3 - ld]].map(([x, y]) => [Math.round(x), Math.round(y)]);
        const n = Math.max(1, Math.floor(W / sMain) + 1);
        main = { dia: rb.dia, pts, n, ctc: sMain };
        const sh = shapeFromPts(pts, 0);
        rows.push({ desc: `${name} 브래킷 주철근`, prefix: 'BR', dia: rb.dia, shape: sh.shape, dims: sh.dims, ...(sh.arc ? { arc: sh.arc } : {}), pts, count: n, main: true });
    }
    // 폐합스터럽
    const stirrups = [];
    if (rb.sDia && (+rb.n || 0) > 0) {
        const mainN = +rb.mainN || 4;
        const step = mainN * ctc;
        const nAlong = Math.max(1, Math.ceil(W / step));
        const width = Math.round((mainN - 1) * sMain + barD(rb.dia) + barD(rb.sDia));
        let S = 0;
        for (let k = 0; k < (+rb.n | 0); k++) {
            S += n0((rb.S || [])[k]);                      // S1 = 상단 ~ 1단, Sk = (k−1)단 ~ k단 간격 (ACulvert 도면 치수 방식)
            const y = yBr - S;
            if (!(S > 0) || y < yBr - bH2 - bH3 + cc) continue;
            const xo = S <= bH2 ? bW : bW * (1 - (S - bH2) / (bH3 || 1));
            const x1 = Math.max(xa + 50, xo - cc);
            stirrups.push({ dia: rb.sDia, y, x0: xa, x1, n: nAlong, S });
            rows.push({ desc: `${name} 브래킷 폐합스터럽`, prefix: 'BR', dia: rb.sDia, shape: 11, dims: { A: Math.round(x1 - xa), B: width }, count: nAlong, main: false });
        }
    }
    // 수평철근 (주철근 꺾임점, 길이 = 브래킷 길이)
    const horz = [];
    if (rb.horz && main) {
        const hd = rb.sDia || rb.dia;
        for (const q of main.pts.slice(1, 4)) horz.push({ dia: hd, pt: q });
        rows.push({ desc: `${name} 브래킷 수평철근`, prefix: 'BR', dia: hd, shape: 1, dims: { A: Math.round(W) }, count: horz.length, main: false, long: true });
    }
    return { main, stirrups, horz, rows, cc, xa };
}

/**
 * 설계검토 (단면, 균열, 받침부) — ACulvert '접속슬래브 검토' 방식.
 *   · 지간 Lp = 0.7 × 접속판 길이 / sinθ (단순보)
 *   · 고정하중 : 포장 + 접속판 위 흙 (노면 ~ 접속판 상면 깊이 D) + 자중
 *   · 활하중   : DB 후륜 2개, Ps = 2P(1+i) / [3(0.2 + 2D)] (kN/m²) 를 길이 Le = 0.2 + 2D 에 분포
 *   · 전단 하중산정위치 (설계선택사항) : 지점 / 지점에서 d / 지점에서 d/2
 *   · 최소전단철근 고려 · 전단철근 간격검토 (설계선택사항 '접속슬래브')
 * 반환: { L, Lp, Ltot, t, d, D, wD, P, Ps, Le, imp, MD, ML, VD, VL, Mu, Ms, Vu, xV, flex, shear, crack, bearing, lines }
 */
export function approachCheck(p, c, i) {
    const r = getApproachRebar(c, i);
    if (!r) return null;
    const Dm = approachDims(p, c, i);
    const des = getDesign(p);
    const opt = des.opt || {};
    const { fck, fy, code } = materials(p);
    const fckA = +(des.env && des.env.fckApproach) || fck, fyA = +(des.env && des.env.fyApproach) || fy;
    const Ltot = Dm.Ltot / 1000;
    const L = 0.7 * Ltot / Dm.sin;                                    // 지간 Lp
    const t = Math.max(Dm.H1, Dm.H2);
    const gRC = +(des.env && des.env.gRC) || 24.5;
    // 노면 ~ 접속판 상면 깊이: 검토단면 1 의 토피 + (구조물 상면 − 접속판 상면)
    let D = 0, pave = { t: 0.08, q: (+(des.env && des.env.gAsphalt) || 22.5) * 0.08, label: '포장' };
    let gFill = +(des.culvert && des.culvert.gFill) || 19;
    try {
        const cond = checkCondition(p, c, 0, 'calc');
        const g = sectionGeom(c, cond.bi || 0);
        D = Math.max(0, cond.cover + (g.Htot - Dm.sec.topNear) / 1000);
        if (cond.pave && cond.pave.t > 0) pave = { t: cond.pave.t, q: cond.pave.q, label: cond.pave.label || '포장' };
    } catch { /* 검토단면 없음: 포장만 */ }
    const fillT = Math.max(0, D - pave.t);
    const W1 = pave.q + gFill * fillT;                                 // 포장 + 흙
    const W2 = gRC * t / 1000;                                         // 자중
    const wD = W1 + W2;
    const grade = (des.live && des.live.grade) || 'DB24';
    const P = (DB_WHEEL[grade] || 96);                                 // 후륜 하중 (kN)
    const imp = Math.min(0.3, 15 / (40 + L));
    const Le = 0.2 + 2 * Math.max(D, pave.t);
    const Ps = 2 * P * (1 + imp) / (3 * Le);                           // kN/m²
    const cM = Math.min(Le, L);                                        // 지간 안의 재하길이
    const MD = wD * L * L / 8;
    const ML = Ps * cM * (2 * L - cM) / 8;                             // 중앙 재하: Ps·c/4·(L − c/2)
    const Ms = MD + ML;
    const Mu = 1.3 * MD + 2.15 * ML;
    const cvB = n0(r.cover.bottom) || 80;
    const d = t - cvB;
    // 전단 하중산정위치
    const shPos = opt.approachShear || '지점에서 d 위치';
    const xV = /1\/2d/.test(shPos) ? d / 2000 : /d 위치/.test(shPos) ? d / 1000 : 0;
    const VD = wD * Math.max(0, L / 2 - xV);
    const cV = Math.min(Le, Math.max(0, L - xV));                      // x 에서 시작해 재하
    const VL = Ps * cV * Math.max(0, L - xV - cV / 2) / L;
    const Vu = 1.3 * VD + 2.15 * VL;
    const As = barArea(r.main.bottom.dia) * 1000 / (n0(r.main.bottom.ctc) || 125);
    if (isLsd(des)) return approachLsd({ r, Dm, des, fckA, fyA, Ltot, L, t, d, D, W1, W2, wD, pave, fillT, gFill, xV, shPos, As });
    const sec = { b: 1000, h: t, d, As, fck: fckA, fy: fyA, code };
    const fl = flexure(sec);
    const sCtc = n0(r.shear.ctc) || 300;
    const Av = r.shear.dia ? barArea(r.shear.dia) * 1000 / (((+r.shear.n || 4) * (n0(r.main.bottom.ctc) || 125))) : 0;
    const sv0 = rcShear(sec, Vu * 1e3, 0, {});
    const sv = rcShear(sec, Vu * 1e3, 0, Av ? { Av, s: sCtc, fyt: fyA } : {});
    const needMin = Vu * 1e3 > sv0.phiVc / 2 && opt.minShearApp !== false;
    const AvMin = Math.max(0.0625 * Math.sqrt(fckA), 0.35) * 1000 * sCtc / fyA;
    const okMin = !needMin || (Av > 0 && Av >= AvMin - 1e-6);
    const big = sv.Vs > Math.sqrt(fckA) * 1000 * d / 3;
    const sMax = big ? Math.min(d / 4, 300) : Math.min(d / 2, 600);
    const needBar = Vu * 1e3 > sv0.phiVc;
    const chkGap = Av > 0 && ((needBar && opt.shearGapApp !== false) || (!needBar && needMin && opt.minShearGap !== false));
    const okS = !chkGap || sCtc <= sMax + 1e-6;
    let cr = null;
    const env = ((des.env && des.env.corrosion) || '건조환경').replace('환경', '');
    try { cr = crack({ ...sec, cover: cvB - barD(r.main.bottom.dia) / 2, dc: cvB, spacing: n0(r.main.bottom.ctc) || 125, env }, Ms * 1e6); } catch { cr = null; }
    // 받침부 (브래킷 지압): R / (bW × 1m) ≤ φ 0.85 fck, 반력 = 지점 전단 (x = 0)
    const sx = Dm.sec;
    const bW = Math.max(100, (sx && sx.bracket ? Math.abs(sx.bracket[1][0] - sx.bracket[0][0]) : 300) - n0(Dm.a.St));
    const R0 = 1.3 * wD * L / 2 + 2.15 * Ps * cM * (L - cM / 2) / L;
    const fb = R0 * 1e3 / (bW * 1000);
    const fbAllow = 0.65 * 0.85 * fckA;
    return {
        L, Lp: L, Ltot, ang: Dm.sin, t, d, D, W1, W2, wD, P, Ps, Le, imp, MD, ML, VD, VL, Mu, Ms, Vu, xV, shPos, As, pave, fillT, gFill,
        flex: { phiMn: fl.phiMn / 1e6, ok: fl.phiMn / 1e6 >= Mu, rho: fl.rho, rhoMin: fl.rhoMin, rhoMax: fl.rhoMax, okRho: fl.rho >= fl.rhoMin && fl.rho <= fl.rhoMax },
        shear: {
            phiVc: sv0.phiVc / 1e3, phiVn: sv.phiVn / 1e3, okV: sv.phiVn / 1e3 >= Vu, needMin, okMin, AvMin, Av, s: sCtc, sMax, chkGap, okS,
            ok: sv.phiVn / 1e3 >= Vu && okMin && okS,
        },
        crack: cr,
        bearing: { R: R0, bW, fb, fbAllow, ok: fb <= fbAllow },
    };
}

/**
 * 한계상태설계법 접속슬래브 (ACulvert 2025 '접속슬래브 좌측부 검토', KDS 24 14 21).
 *   DC = 접속판 자중, DW = 포장 + 흙, LL = KL-510 후륜 2 × 96 kN, 충격계수 0.25
 *   극한Ⅰ ST1 = 1.25DC + 1.50DW + 1.80LL, 사용Ⅰ SE1 = DC + DW + LL (균열 판정), 사용Ⅴ SE5 = DC + DW (균열 검토), ηi = 1.0
 *   휨·전단·사용성은 본체와 같은 rcLsd 식, 건조수축·온도철근 0.75Ag/fy (KDS 24 14 21 4.6.15)
 */
export function approachLsd(o) {
    const { r, Dm, des, fckA, fyA, L, t, d, D, W1, W2, pave, xV, As } = o;
    const m = lsdMaterial(fckA, fyA, +(des.env && des.env.Es) || 200000);
    const phi = m.phi.ult;
    const P = 96, imp = 0.25;                                          // KL-510 후륜, 충격계수 (ACulvert)
    const Le = 0.2 + 2 * Math.max(D, pave.t);
    const Ps = 2 * P * (1 + imp) / (3 * Le);
    const cM = Math.min(Le, L);
    const Md1 = W2 * L * L / 8, Md2 = W1 * L * L / 8;                  // DC, DW
    const ML = Ps * cM * (2 * L - cM) / 8;
    const Vd1 = W2 * Math.max(0, L / 2 - xV), Vd2 = W1 * Math.max(0, L / 2 - xV);
    const cV = Math.min(Le, Math.max(0, L - xV));
    const VL = Ps * cV * Math.max(0, L - xV - cV / 2) / L;
    const F = { DC: 1.25, DW: 1.5, LL: 1.8 };
    const Mu = F.DC * Md1 + F.DW * Md2 + F.LL * ML;
    const Vu = F.DC * Vd1 + F.DW * Vd2 + F.LL * VL;
    const Ms = Md1 + Md2 + ML, Ms5 = Md1 + Md2, Vs = Vd1 + Vd2 + VL, Vs5 = Vd1 + Vd2;
    const sec = { b: 1000, h: t, d, As };
    const fl = flexureLsd(sec, m, phi);
    const AsReq = requiredAsLsd(sec, m, phi, Mu * 1e6);
    const AsMin = Math.min(fl.rhoMin * 1000 * d, isFinite(AsReq) ? 4 / 3 * AsReq : Infinity);
    const okRho = As >= AsMin - 1e-6 && As <= 0.04 * 1000 * d + 1e-6;
    const Mr = fl.Mr / 1e6;
    const sCtc = n0(r.shear.ctc) || 300;
    const Av = r.shear.dia ? barArea(r.shear.dia) * 1000 / (((+r.shear.n || 4) * (n0(r.main.bottom.ctc) || 125))) : 0;
    const sh = shearLsd(sec, m, phi, Vu * 1e3, 0, Av ? { Av, s: sCtc, fvy: fyA } : {});
    const Vr = (sh.Vr || sh.Vcd) / 1e3;
    let cr = null;
    try { cr = serviceLsd({ ...sec, db: barD(r.main.bottom.dia), spacing: n0(r.main.bottom.ctc) || 125 }, m, Ms * 1e6, Ms5 * 1e6, 0, { wk: 0.3 }); } catch { cr = null; }
    // 건조수축·온도철근 (수평 = 배력 상·하면, 수직 = 하면 주철근 — ACulvert)
    const per = (b) => (b && b.dia && n0(b.ctc) ? barArea(b.dia) * 1000 / n0(b.ctc) : 0);
    const tReq = 0.75 * t * 1000 / fyA;
    const temp = { req: tReq, horz: per(r.horz.top) + per(r.horz.bottom), vert: As };
    temp.ok = temp.horz >= tReq - 1e-6 && temp.vert >= tReq - 1e-6;
    // 받침부 지압: 지점 반력 (x = 0) ST1
    const sx = Dm.sec;
    const bW = Math.max(100, (sx && sx.bracket ? Math.abs(sx.bracket[1][0] - sx.bracket[0][0]) : 300) - n0(Dm.a.St));
    const R0 = F.DC * W2 * L / 2 + F.DW * W1 * L / 2 + F.LL * Ps * cM * (L - cM / 2) / L;
    const fb = R0 * 1e3 / (bW * 1000);
    const fbAllow = phi.c * 0.85 * fckA;
    return {
        ...o, lsd: true, m, phi, F, Lp: L, ang: Dm.sin, P, imp, Le, Ps, Md1, Md2, MD: Md1 + Md2, ML, Vd1, Vd2, VD: Vd1 + Vd2, VL, Mu, Vu, Ms, Ms5, Vs, Vs5,
        AsReq, AsMin, Mr,
        flex: { ...fl, phiMn: Mr, ok: Mr >= Mu && fl.okC && fl.okEs, okRho, AsReq, AsMin },
        shear: { ...sh, phiVc: sh.Vcd / 1e3, phiVn: Vr, Av, s: sCtc, ok: Vr >= Vu - 1e-9 },
        crack: cr, temp,
        bearing: { R: R0, bW, fb, fbAllow, ok: fb <= fbAllow },
    };
}

/**
 * 브래킷(받침부) 설계 — ACulvert '받침부 설계' (콘크리트구조설계기준 7.9 브래킷, 도로교설계기준 4.4.6.4 전단마찰).
 *   Vu = 접속슬래브 지점반력 (1.3·Vd + 2.15·Vl), a = 벽면 ~ 지압 중심, h = 벽면에서 브래킷 높이 (bH2 + bH3)
 *   a/d ≤ 1 → 브래킷, 외단깊이 bH2 ≥ 0.5d
 *   Nuc = 0.2·Vu, Mu = Vu·a + Nuc·(h − d)
 *   φVn,max = φ·min(0.2·fck·b·d, 5.6·b·d) ≥ Vu
 *   Avf = Vu/(φ·fy·μ) (μ = 1.4λ), Af (Mu 로 휨, φf), An = Nuc/(φ·fy)
 *   As = max(Af + An, 2/3·Avf + An), As,min = 0.04(fck/fy)·b·d
 *   Ah = 0.5·(As − An) 를 2/3·d 구간에 (폐합스터럽)
 * opts.Vu (kN, 시험용 덮어쓰기)
 */
export function bracketCheck(p, c, i, opts = {}) {
    const ap = approachCheck(p, c, i);
    if (!ap) return null;
    const Dm = approachDims(p, c, i);
    const a0 = Dm.a;
    const b = a0.bracket || {};
    const des = getDesign(p);
    const { fck, fy } = materials(p);
    const st = getSettings(c, 0);
    const side = /우/.test(a0.side || '') ? 'R' : 'L';
    const rb = getBracketRebar(c)[side];
    const B = 1000, phi = 0.75, lam = 1.0, mu = 1.4 * lam;
    const phiF = +(des.env && des.env.phiF) || 0.85;                         // 휨철근 Af 의 φf (ACulvert Φf = 0.85)
    const Vu = opts.Vu != null ? opts.Vu : ap.bearing.R;                       // kN
    const bW = n0(b.bW) || 300, St = n0(a0.St);
    const a = opts.a != null ? opts.a : (St + bW) / 2;                         // 벽면 ~ 지압 중심 (mm)
    const h = opts.h != null ? opts.h : (n0(b.bH2) + n0(b.bH3)) || 600;
    const outer = opts.outer != null ? opts.outer : n0(b.bH2) || 300;
    const dc = opts.dc != null ? opts.dc : coverOf(st, side === 'L' ? 'left' : 'right', 'O', 1) + barD(rb.dia) / 2;
    const d = h - dc;
    const V = Vu * 1e3;
    const Nuc = 0.2 * V;
    const Mu = V * a + Nuc * (h - d);                                          // N·mm
    const VnMax = Math.min(0.2 * fck * B * d, 5.6 * B * d);
    const Avf = V / (phi * fy * mu);
    const k = 1.7 * fck * B;
    const disc = d * d - 4 * Mu / (k * phiF);
    const Af = disc >= 0 ? (d - Math.sqrt(disc)) / (2 * fy / k) : Infinity;
    const An = Nuc / (phi * fy);
    const As = Math.max(Af + An, 2 / 3 * Avf + An);
    const AsMin = 0.04 * (fck / fy) * B * d;
    // 사용 철근: 주철근 간격 = 주철근 ctc (1·2 Cycle 모두면 ctc/2), 폐합스터럽은 mainN 개 주철근마다 1개, n 단
    const ctc = +st.ctc || 250;
    const nCyc = (rb.c1 ? 1 : 0) + (rb.c2 ? 1 : 0);
    const sMain = nCyc >= 2 ? ctc / 2 : ctc;
    const AsUse = nCyc ? barArea(rb.dia) * 1000 / sMain : 0;
    const Ah = 0.5 * (As - An);
    const perLayer = rb.sDia ? barArea(rb.sDia) * 1000 / ((+rb.mainN || 4) * ctc) : 0;
    let nLayers = +rb.n || 0;
    let bbs = null;
    if (opts.Vu == null) { try { bbs = bracketBars(p, c, i); nLayers = bbs.stirrups.length; } catch (e) { /* 형상 실패 시 입력 단수 */ } }
    const AhUse = perLayer * nLayers;
    const ad = a / d;
    const ok = {
        ad: ad <= 1, outer: outer >= 0.5 * d - 1e-6, Vn: phi * VnMax >= V,
        As: AsUse >= As - 1e-6 && AsUse >= AsMin - 1e-6, Ah: AhUse >= Ah - 1e-6,
    };
    const f3 = (v) => (isFinite(v) ? v.toFixed(3) : '-');
    const lines = [
        `fck = ${fck} MPa, fy = ${fy} MPa, φ = ${phi}, φf = ${phiF}, B = ${B} mm, H = ${f3(h)} mm, d = ${f3(d)} mm (철근도심 ${f3(dc)} mm), 외단깊이 ${f3(outer)} mm`,
        `Vu = ${f3(Vu)} kN (접속슬래브 지점반력), a = ${f3(a)} mm`,
        `a/d = ${ad.toFixed(3)} ${ad <= 1 ? '≤ 1 → 브래킷으로 설계 [콘크리트구조설계기준 7.9]' : '> 1 → 브래킷 규정 적용 범위 밖 (보로 설계 필요)'}`,
        `외단깊이 ${f3(outer)} mm ${ok.outer ? '≥' : '<'} 0.5d = ${f3(0.5 * d)} mm → ${ok.outer ? 'O.K' : 'N.G'}`,
        `① Nuc = 0.20 × Vu = ${f3(Nuc / 1e3)} kN, Mu = Vu·a + Nuc·(h − d) = ${f3(Mu / 1e6)} kN·m`,
        `   φVn,max = 0.75 × min(0.2·fck·b·d, 5.6·b·d) = 0.75 × ${f3(VnMax / 1e3)} = ${f3(phi * VnMax / 1e3)} kN ${ok.Vn ? '≥' : '<'} Vu → ${ok.Vn ? 'O.K' : 'N.G'}`,
        `② 전단마찰철근 Avf = Vu / (φ·fy·μ) = ${f3(V)} / (0.75 × ${fy} × ${mu.toFixed(1)}) = ${f3(Avf)} mm²   (μ = 1.4λ, 일체로 친 보통콘크리트)`,
        `③ 휨철근 Af = [d − √(d² − 4Mu/(1.7·fck·B·φf))] / (2·fy/(1.7·fck·B)) = ${f3(Af)} mm²`,
        `④ 수평인장철근 An = Nuc / (φ·fy) = ${f3(An)} mm²`,
        `⑤ 주인장철근 As = max(Af + An, 2/3·Avf + An) = max(${f3(Af + An)}, ${f3(2 / 3 * Avf + An)}) = ${f3(As)} mm², As,min = 0.04(fck/fy)·B·d = ${f3(AsMin)} mm²`,
        `   사용 ${rb.dia} @${f3(sMain)} (${nCyc}Cycle) = ${f3(AsUse)} mm² ${ok.As ? '≥' : '<'} ${f3(Math.max(As, AsMin))} mm² → ${ok.As ? 'O.K' : 'N.G'}`,
        `⑥ 폐합스터럽 Ah = 0.5·(As − An) = ${f3(Ah)} mm², 배치범위 2/3·d = ${f3(2 / 3 * d)} mm`,
        `   사용 ${rb.sDia} ${nLayers}단${bbs && nLayers < (+rb.n || 0) ? ` (입력 ${+rb.n}단 중 브래킷 안에 드는 단)` : ''} (1단 = 주철근 ${+rb.mainN || 4}개마다 1개 → ${f3(perLayer)} mm²) = ${f3(AhUse)} mm² ${ok.Ah ? '≥' : '<'} ${f3(Ah)} mm² → ${ok.Ah ? 'O.K' : 'N.G'}`,
    ];
    return { Vu, a, h, d, dc, outer, Nuc: Nuc / 1e3, Mu: Mu / 1e6, VnMax: VnMax / 1e3, Avf, Af, An, As, AsMin, AsUse, Ah, AhUse, ok, allOk: Object.values(ok).every(Boolean), lines, side };
}
