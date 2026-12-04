// pileFound.js - 말뚝기초 블록 계산 (기초부 설정 화면 · 2D 해석 · 계산서 공용)
//
// c.foundation.blocks[bi] = { kind, spec, pile:{auto, RaN, RaE, PaN, PaE, coef, friction, group, bentonite},
//   prop:{auto, Kv, KhN, KhE, betaN, betaE, EoDirect, EoMult, alphaN, alphaE},
//   layout:{ cols:[{ dist (길이방향 누적 mm), n, D:[단면방향 mm: 기초 좌측연단 → 첫 말뚝, 이후 간격], len, lens, A }], perLen } }
//
// 2D 해석 (매뉴얼 2.8): 말뚝기초 블록은 하부슬래브의 지반 스프링 대신 말뚝 위치에 스프링을 둔다.
//   연직 kv = Kv × (그 단면위치 말뚝 본수) / 블록길이 (kN/m/m),  수평 kh = K1 × 본수 / 블록길이, K1 = 4EIβ³ (말뚝머리 고정)
//   말뚝 1본 반력 = 스프링력 × 블록길이 / 본수.  벽 중심선 바깥 말뚝은 끝 절점에 붙인다.

import { blocks } from '../core/model.js';
import { sectionGeom } from './sectionGeom.js';
import { elevationAt } from './alignment.js';
import { boringAt } from './ground.js';
import { pileSection, pileCapacity, pileProperties, defaultPileSpec, defaultPileLayout } from './pile.js';
import { foundRowOfBlock } from './foundType.js';

const K = 1000;
const n0 = (v) => (isFinite(+v) ? +v : 0);

/** 기초 폭 (부상방지저판 포함, mm) / 블록 길이 (이음 간격 제외, mm) */
export function footing(c, bi) {
    const g = sectionGeom(c, bi);
    const bl = blocks(c)[bi];
    const j = c.joints || [];
    const nb = blocks(c).length;
    const g0 = bi > 0 ? (+(j[bi] || {}).gap || 0) / 2 : 0;
    const g1 = bi < nb - 1 ? (+(j[bi + 1] || {}).gap || 0) / 2 : 0;
    return { g, W: g.baseX1 - g.baseX0, L: (bl ? bl.length * K : 10000) - g0 - g1 };
}

/** 블록 중앙의 기초 하면 EL 과 지반 */
export function baseInfo(p, c, bi) {
    const b = blocks(c)[bi];
    const sta = b ? (b.sta0 + b.sta1) / 2 : c.startSta;
    const g = sectionGeom(c, bi);
    let ref = 0;
    try { ref = elevationAt(p.alignment.vip, sta); } catch { ref = 0; }
    const footBot = ref - g.refY / K;
    const leanBot = footBot - (g.lean ? g.lean.t / K : 0);
    const bor = boringAt(c, sta);
    return { sta, footBot, leanBot, bor };
}

/** EL 위치의 지층 */
export function layerAtEl(bor, el) {
    const ls = bor.layers;
    if (!ls.length) return null;
    let hit = ls[0];
    for (const l of ls) if (l.top >= el - 1e-9) hit = l;
    return hit;
}
export const nOf = (l) => (l ? (l.N != null && l.N !== '' ? +l.N : (l.name === '토사' ? 10 : 50)) : 10);

/** 말뚝기초 블록 데이터 (말뚝기초가 아니면 null) */
export function pileBlock(c, bi) {
    let row;
    try { row = foundRowOfBlock(c, bi); } catch { row = null; }
    if (!row || row.type !== '말뚝기초') return null;
    const blk = c.foundation && c.foundation.blocks && c.foundation.blocks[bi];
    const kind = (blk && blk.kind) || row.pile || '타입강관말뚝';
    const spec = (blk && blk.spec) || defaultPileSpec(kind);
    let layout = blk && blk.layout && (blk.layout.cols || []).length ? blk.layout : null;
    if (!layout) { const f = footing(c, bi); layout = defaultPileLayout(+spec.D || 500, f.W, f.L); }   // 배치 미입력: 화면 기본값과 같게
    return { kind, spec, pile: (blk && blk.pile) || {}, prop: (blk && blk.prop) || { auto: true }, layout, defaultLayout: !(blk && blk.layout && (blk.layout.cols || []).length) };
}

/** 말뚝머리/선단 N 자동 반영 제원 */
export function effSpec(p, c, bi, blk) {
    const sp = { ...blk.spec };
    const info = baseInfo(p, c, bi);
    const head = info.footBot;
    const tip = head - ((+sp.L || 0) - 100) / K;
    if (sp.autoN) {
        sp.Nhead = nOf(layerAtEl(info.bor, head));
        sp.Ntip = nOf(layerAtEl(info.bor, tip));
    }
    return { sp, head, tip, info };
}

/** 말뚝 주면 지층 [{soil, N, len}] */
export function pileLayers(info, head, tip) {
    const ls = info.bor.layers;
    const out = [];
    for (let i = 0; i < ls.length; i++) {
        const top = Math.min(ls[i].top, head);
        const bot = Math.max(i + 1 < ls.length ? ls[i + 1].top : -Infinity, tip);
        if (top > bot) out.push({ name: ls[i].name, soil: '사질토', N: nOf(ls[i]), len: top - bot });
    }
    return out;
}

/**
 * 말뚝 지지력·특성치 (자동/수동 입력 반영).
 * 반환 { kind, sp, head, tip, layers, cap, prop, Ra:{N,E}, Pa:{N,E}, Kv, beta:{N,E}, kH:{N,E}, K1:{N,E}, EI, sec }
 */
export function pileCalc(p, c, bi, blk) {
    blk = blk || pileBlock(c, bi) || { kind: '타입강관말뚝', spec: defaultPileSpec(), pile: {}, prop: { auto: true }, layout: { cols: [] } };
    const kind = blk.kind || '타입강관말뚝';
    const { sp, head, tip, info } = effSpec(p, c, bi, blk);
    const layers = pileLayers(info, head, tip);
    const cols = blk.layout.cols || [];
    const spacing = cols.length && cols[0].D && cols[0].D.length > 1 ? cols[0].D[1] / K : 0;
    const sec = pileSection(kind, sp);
    const unitW = kind === '현장타설말뚝' || kind === 'PHC말뚝' ? 24.5 : 77;
    const W = sec.A * ((+sp.L || 0) / K) * unitW;
    const po = blk.pile || {};
    const cap = pileCapacity({ kind, spec: sp, coef: po.coef, friction: po.friction, group: po.group, bentonite: po.bentonite, layers, spacing, W });
    const pr = blk.prop || {};
    const fck = (c.cip && c.cip.blocks && c.cip.blocks[bi] && c.cip.blocks[bi].main) ? c.cip.blocks[bi].main.fck : 24;
    const prop = pileProperties({ kind, spec: sp, fck, EoDirect: pr.auto === false ? pr.EoDirect : 0, EoMult: pr.EoMult, alphaN: pr.alphaN, alphaE: pr.alphaE });
    const manualP = po.auto === false, manualK = pr.auto === false;
    const Ra = { N: manualP && +po.RaN > 0 ? +po.RaN : cap.RaN, E: manualP && +po.RaE > 0 ? +po.RaE : cap.RaE };
    const Pa = { N: manualP && +po.PaN > 0 ? +po.PaN : cap.PaN, E: manualP && +po.PaE > 0 ? +po.PaE : cap.PaE };
    const Kv = manualK && +pr.Kv > 0 ? +pr.Kv : prop.Kv;
    const beta = { N: manualK && +pr.betaN > 0 ? +pr.betaN : prop.normal.beta, E: manualK && +pr.betaE > 0 ? +pr.betaE : prop.seismic.beta };
    const kH = { N: manualK && +pr.KhN > 0 ? +pr.KhN : prop.normal.kH, E: manualK && +pr.KhE > 0 ? +pr.KhE : prop.seismic.kH };
    const EI = prop.EI;
    const K1 = { N: 4 * EI * beta.N ** 3, E: 4 * EI * beta.E ** 3 };
    return { kind, sp, head, tip, layers, cap, prop, Ra, Pa, Kv, beta, kH, K1, EI, sec, W, manualP, manualK };
}

/** 말뚝 위치 (단면방향 x: 기초 좌측연단에서 mm) 별 본수 [{ xb, n }] */
export function pileLines(blk) {
    const map = new Map();
    for (const col of blk.layout.cols || []) {
        let x = 0;
        for (let k = 0; k < (col.n | 0); k++) {
            x += n0((col.D || [])[k]);
            const key = Math.round(x);
            map.set(key, (map.get(key) || 0) + 1);
        }
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([xb, n]) => ({ xb, n }));
}

/**
 * 2D 해석용 말뚝 스프링 (단위폭 1 m 당).
 * 반환 null (말뚝기초 아님) | { calc, L (m), nPile, lines:[{ x (골조 좌표 m), xs (원래 위치 m), n, kv, khN, khE, snapped }] }
 */
export function pileSprings(p, c, bi) {
    const blk = pileBlock(c, bi);
    if (!blk) return null;
    const f = footing(c, bi);
    const L = Math.max(0.1, f.L / K);
    const g = f.g;
    const xc0 = (g.walls[0].x0 + g.walls[0].x1) / 2;
    const xcN = (g.walls[g.walls.length - 1].x0 + g.walls[g.walls.length - 1].x1) / 2;
    const span = (xcN - xc0) / K;
    const lines = pileLines(blk);
    if (!lines.length) return null;
    const calc = pileCalc(p, c, bi, blk);
    const out = lines.map(ln => {
        const xs = (g.baseX0 + ln.xb - xc0) / K;
        const x = Math.max(0, Math.min(span, xs));
        return { x, xs, n: ln.n, kv: calc.Kv * ln.n / L, khN: calc.K1.N * ln.n / L, khE: calc.K1.E * ln.n / L, snapped: Math.abs(x - xs) > 1e-6 };
    });
    return { calc, L, nPile: lines.reduce((a, l) => a + l.n, 0), lines: out, blk };
}

/**
 * 해석 결과로 말뚝 반력·수평력·두부변위·두부모멘트 검토.
 * df: designForces 결과 (df.r = frame2d analyze 결과)
 * 반환 { rows:[{ comb, eq, line, x, n, P (1본 kN), H (1본 kN), delta (mm), M (kN·m), okP, okT, okD, sigma, okS }], max, calc }
 */
export function pileCheck(p, c, bi, r, opts = {}) {
    const ps = pileSprings(p, c, bi);
    if (!ps) return null;
    const calc = ps.calc;
    const dN = +opts.deltaN || 15, dE = +opts.deltaE || 15;      // 허용 수평변위 (mm)
    const steel = calc.kind === '타입강관말뚝' || calc.kind === '매입강관말뚝';
    const fa = +opts.fa || 140;                                    // 강관 허용응력 (MPa), 지진시 1.5배
    const sec = calc.sec;
    const Z = sec.Do > 0 ? sec.I / (sec.Do / 2) : 0;
    const rows = [];
    for (const cb of r.combos || []) {
        if (!cb.res || !cb.res.springForces) continue;
        const eq = cb.kind === 'eqCollapse' || cb.kind === 'eqFunction';
        if (!eq && cb.kind !== 'service') continue;
        const m = cb.model;
        m.springs.forEach((s, i) => {
            if (!s.pile || s.dir !== 'y') return;
            const ln = ps.lines[s.pile - 1];
            const sx = m.springs.findIndex(t => t.pile === s.pile && t.dir === 'x');
            const P = cb.res.springForces[i] * ps.L / ln.n;
            const H = sx >= 0 ? Math.abs(cb.res.springForces[sx]) * ps.L / ln.n : 0;
            const K1 = eq ? calc.K1.E : calc.K1.N, beta = eq ? calc.beta.E : calc.beta.N;
            const delta = K1 > 0 ? H / K1 * K : 0;
            const M = beta > 0 ? H / (2 * beta) : 0;                // 말뚝머리 고정: Mt = H/(2β)
            const Ra = eq ? calc.Ra.E : calc.Ra.N, Pa = eq ? calc.Pa.E : calc.Pa.N;
            const sigma = steel && sec.A > 0 && Z > 0 ? (Math.abs(P) / sec.A + M / Z) / 1000 : null;   // MPa
            const faU = fa * (eq ? 1.5 : 1);
            rows.push({
                comb: cb.name, kind: cb.kind, eq, line: s.pile, x: ln.xs, n: ln.n, P, H, delta, M,
                Ra, Pa, okP: P <= Ra, okT: P >= -Pa, dA: eq ? dE : dN, okD: delta <= (eq ? dE : dN), sigma, fa: faU, okS: sigma == null ? null : sigma <= faU,
            });
        });
    }
    const pick = (eq) => {
        const rs = rows.filter(x => x.eq === eq);
        if (!rs.length) return null;
        const by = (f) => rs.reduce((a, b) => (f(b) > f(a) ? b : a));
        return { Pmax: by(x => x.P), Pmin: by(x => -x.P), Hmax: by(x => x.H), Smax: rs.some(x => x.sigma != null) ? by(x => x.sigma || 0) : null };
    };
    return { rows, normal: pick(false), seismic: pick(true), calc, ps, steel, Z };
}
