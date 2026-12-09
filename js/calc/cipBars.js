// cipBars.js - 현장타설말뚝 (일반 입력 > 현장 타설 말뚝 제원, 매뉴얼 2.9) 배근 형상·철근 제원·본수
//
// 입력 culverts[i].cip = { horiz, blocks: [{ zones, layers, main, hoop, tie }] }  (화면 screens/cip.js)
//   main: { fck, fy, dc1, dia1, ea1, uL (기초 안 정착), dc2, dia2, ea2, L:[구간 길이…], dia:[구간 직경…] }
//   hoop: { dia, L1, L2, ctc:[3] }   띠철근: 머리부터 L1, L2, 나머지 구간의 간격
//   tie:  { dia, C1, B, C, F1, E, F, ctc:[3] }   크로스 타이: 세로(C1 + B@C)·가로(F1 + E@F) 위치, 구간 간격
// 말뚝 본수·길이는 기초부 설정의 말뚝 배치(c.foundation.blocks[bi].layout).
//
// cipBlockData(c, bi)        입력값 (없으면 기본값), 현장타설말뚝 블록이 아니면 null
// pileList(c, bi)            말뚝기초 블록의 말뚝 [{ x (길이방향 mm), y (단면방향 mm), len (mm) }] — 모든 말뚝 형식
// cipLevels(L, zone, ctc)    구간 간격으로 놓은 단 위치 (mm, 머리 기준)
// cipBars(p, c, bi)          철근 제원 행 [{ desc, prefix, dia, shape, dims, count, main, lap?, lapN? }] (말뚝 1본 × 본수)

import { blockPileType } from './foundType.js';
import { defaultPileSpec } from './pile.js';
import { pileBlock } from './pileFound.js';
import { lapLength, barD, normDia } from './rebar.js';
import { hookLen } from './barShapes.js';

const n0 = (v) => (isFinite(+v) ? +v : 0);

export const isCipBlock = (c, bi) => blockPileType(c, bi) === '현장타설말뚝';

/** 블록 말뚝 직경·길이 (기초부 설정 말뚝제원) */
export function cipPileOf(c, bi) {
    const s = c.foundation && c.foundation.blocks && c.foundation.blocks[bi] && c.foundation.blocks[bi].spec;
    const d = defaultPileSpec('현장타설말뚝');
    return { D: +(s && s.D) || d.D, L: +(s && s.L) || d.L };
}

export function defaultCipBlock(c, bi) {
    const { D, L } = cipPileOf(c, bi);
    const dc = 150;
    const ea = Math.max(6, Math.round(Math.PI * (D - 2 * dc) / 200));
    const L1 = 3000;
    const half = Math.round((D - 2 * dc) / 2);
    return {
        zones: 2, layers: 1,
        main: { fck: 24, fy: 300, dc1: dc, dia1: 'D25', ea1: ea, uL: 1200, dc2: dc + 100, dia2: 'D22', ea2: Math.max(6, ea - 4), L: [L1, Math.max(0, L - 100 - dc - L1)], dia: ['D22', 'D22'] },
        hoop: { dia: 'D16', L1: 2 * D, L2: 3000, ctc: [150, 300, 500] },
        tie: { dia: 'D16', C1: half, B: 0, C: 0, F1: half, E: 0, F: 0, ctc: [150, 300, 500] },
    };
}

export function cipBlockData(c, bi) {
    if (!isCipBlock(c, bi)) return null;
    const x = c.cip && Array.isArray(c.cip.blocks) ? c.cip.blocks[bi] : null;
    return x && x.main && x.hoop && x.tie ? x : defaultCipBlock(c, bi);
}

/** 말뚝 목록 (말뚝기초 블록, 모든 형식). 기초 좌측 연단·블록 시점 기준 mm */
export function pileList(c, bi) {
    const blk = pileBlock(c, bi);
    if (!blk) return [];
    const out = [];
    let x = 0;
    for (const col of blk.layout.cols || []) {
        x += n0(col.dist);
        let y = 0;
        const n = Math.max(0, col.n | 0);
        for (let k = 0; k < n; k++) {
            y += n0((col.D || [])[k]);
            const len = n0((col.lens || [])[k]) || n0(col.len) || n0(blk.spec.L);
            out.push({ x, y, len });
        }
    }
    return out;
}

/** 머리(0)에서 끝(end)까지 구간 간격으로 놓은 단 위치. zone = [L1, L2] (나머지는 3구간) */
export function cipLevels(end, zone, ctc, start = 50) {
    const z1 = n0(zone[0]), z2 = z1 + n0(zone[1]);
    const out = [];
    let u = start, guard = 0;
    while (u < end && guard++ < 5000) {
        out.push(u);
        const k = u < z1 ? 0 : u < z2 ? 1 : 2;
        u += Math.max(50, n0((ctc || [])[k]) || 300);
    }
    return out;
}

/** 크로스 타이 위치 (철근 원 중심 기준 좌표 mm): { xs (세로 타이의 x), ys (가로 타이의 y), r (주철근 원 반지름) } */
export function cipTies(b, D) {
    const r = D / 2 - n0(b.main.dc1);
    const t = b.tie || {};
    const line = (first, n, step) => {
        if (!(n0(first) > 0)) return [];
        const v = [-r + n0(first)];
        for (let k = 0; k < (n | 0); k++) v.push(v[v.length - 1] + n0(step));
        return v.filter(x => Math.abs(x) < r - 1);
    };
    return { xs: line(t.C1, t.B, t.C), ys: line(t.F1, t.E, t.F), r };
}

/** 철근 제원 행 (블록의 모든 말뚝) */
export function cipBars(p, c, bi) {
    const b = cipBlockData(c, bi);
    if (!b) return [];
    const piles = pileList(c, bi);
    const np = piles.length;
    if (!np) return [];
    const { D } = cipPileOf(c, bi);
    const m = b.main, out = [];
    const pre = 'P';
    // 말뚝 길이가 다르면 길이별로 (마지막 구간이 남는 길이를 받는다)
    const byLen = new Map();
    for (const q of piles) byLen.set(q.len, (byLen.get(q.len) || 0) + 1);
    const dc = n0(m.dc1);
    for (const [L, cnt] of byLen) {
        const tag = byLen.size > 1 ? ` (L=${(L / 1000).toFixed(1)}m)` : '';
        const end = L - dc;                     // 주철근 하단 (선단 피복)
        // 주철근: 구간마다 한 가닥, 아래 구간과 겹이음. 1구간은 기초 안 정착 uL 포함
        let u0 = 0;
        const zs = Math.max(1, b.zones | 0);
        for (let k = 0; k < zs; k++) {
            const last = k === zs - 1;
            const u1 = last ? end : Math.min(end, u0 + n0(m.L[k]));
            const dia = normDia(m.dia && m.dia[k]) ? m.dia[k] : m.dia1;
            const diaTop = k === 0 && normDia(m.dia1) ? m.dia1 : dia;
            if (u1 - u0 > 1) {
                const lap = last ? 0 : lapLength(p, dia, {});
                out.push({ desc: `현장타설말뚝 주철근 ${k + 1}구간${tag}`, prefix: pre, dia: k === 0 ? diaTop : dia, shape: 1, dims: { A: Math.round(u1 - u0 + (k === 0 ? n0(m.uL) : 0) + lap) }, count: n0(m.ea1) * cnt, main: true, lap: 0, lapN: 0 });
            }
            u0 = u1;
        }
        if ((b.layers | 0) === 2 && normDia(m.dia2) && n0(m.ea2) > 0) {
            out.push({ desc: `현장타설말뚝 주철근 2단${tag}`, prefix: pre, dia: m.dia2, shape: 1, dims: { A: Math.round(L - n0(m.dc2 || dc)) }, count: n0(m.ea2) * cnt, main: true });
        }
        // 띠철근 (원형, 겹이음 1곳)
        const hz = b.hoop || {};
        if (normDia(hz.dia)) {
            const lv = cipLevels(end, [hz.L1, hz.L2], hz.ctc).length;
            out.push({ desc: `현장타설말뚝 띠철근${tag}`, prefix: pre, dia: hz.dia, shape: 12, dims: { A: Math.round(D - 2 * dc + barD(m.dia1) + barD(hz.dia)) }, count: lv * cnt, main: false, lap: lapLength(p, hz.dia, { compression: true, tie: true }), lapN: 1 });
        }
        // 크로스 타이 (현 길이 + 양끝 갈고리)
        const t = b.tie || {};
        if (normDia(t.dia)) {
            const T = cipTies(b, D);
            const lv = cipLevels(end, [hz.L1, hz.L2], t.ctc).length;
            const hk = hookLen(t.dia);
            const byChord = new Map();
            for (const v of [...T.xs, ...T.ys]) {
                const ch = Math.round(2 * Math.sqrt(Math.max(0, T.r * T.r - v * v)) + barD(m.dia1) + barD(t.dia));
                byChord.set(ch, (byChord.get(ch) || 0) + 1);
            }
            for (const [ch, n] of byChord) out.push({ desc: `현장타설말뚝 크로스 타이${tag}`, prefix: pre, dia: t.dia, shape: 9, dims: { A: ch, B: hk, C: hk }, count: n * lv * cnt, main: false });
        }
    }
    return out;
}
