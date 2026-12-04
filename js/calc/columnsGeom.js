// columnsGeom.js - 기둥 배치 (일반 입력 > 기둥 배치) 계산 공용
// 데이터 culverts[i].columns = { sameT, showAll, blocks: [{ walls: [{ n, ctc:[], t:[] }] }] }
//   ctc[0] = 블록 시점에서 첫 기둥 중심까지, ctc[k] = 기둥 중심간 거리 (mm), t[k] = 기둥 종방향 두께 (mm)

import { blocks } from '../core/model.js';
import { sectionGeom } from './sectionGeom.js';

const isCol = (t) => t === '사각기둥' || t === '원형기둥';

/** 블록의 중간벽체 (하층) */
export function midWalls(c, bi) {
    return sectionGeom(c, bi).walls.filter(w => w.kind === 'mid' && w.floor !== 2);
}

/** 블록 평면 길이 (mm, 신축이음 폭 제외) */
export function blockPlanLength(c, bi) {
    const bl = blocks(c);
    const b = bl[bi];
    if (!b) return 0;
    const j = c.joints || [];
    const g0 = bi > 0 ? (+(j[bi] || {}).gap || 0) / 2 : 0;
    const g1 = bi < bl.length - 1 ? (+(j[bi + 1] || {}).gap || 0) / 2 : 0;
    return b.length * 1000 - g0 - g1;
}

export function layoutColumns(Lb, n, S = 1800, t = 600) {
    n = Math.max(1, n | 0);
    let sp = S;
    let e = (Lb - (n - 1) * sp) / 2;
    if (n > 1 && e < Math.max(t, 500)) {
        sp = Math.floor((Lb - 2 * Math.max(t, 700)) / (n - 1) / 10) * 10;
        e = (Lb - (n - 1) * sp) / 2;
    }
    const ctc = Array.from({ length: n }, (_, k) => (k === 0 ? Math.round(e) : sp));
    return { n, ctc, t: Array.from({ length: n }, () => t) };
}

export function defaultWallColumns(Lb, C) {
    const S = 1800;
    const n = Math.max(1, Math.floor((Lb - 2000) / S + 1e-9) + 1);
    return layoutColumns(Lb, n, S, Math.max(600, C || 0));
}

function defaultBlock(c, bi) {
    const Lb = blockPlanLength(c, bi);
    return { walls: midWalls(c, bi).map(w => defaultWallColumns(Lb, w.t)) };
}

export function defaultColumns(c) {
    return { sameT: false, showAll: false, blocks: blocks(c).map(b => defaultBlock(c, b.index)) };
}


/** 블록 bi 의 mid 벽 j 기둥 배치 (입력이 없거나 어긋나면 기본 배치) */
export function wallColumns(c, bi, j) {
    const Lb = blockPlanLength(c, bi);
    const mw = midWalls(c, bi);
    const w = (((c.columns || {}).blocks || [])[bi] || {}).walls;
    const x = w && w[j];
    if (x && Array.isArray(x.ctc) && x.ctc.length === x.n && Array.isArray(x.t)) return x;
    return defaultWallColumns(Lb, mw[j] ? mw[j].t : 600);
}

/**
 * 2D 단위폭(1 m) 모델의 기둥 환산 비율 = 블록 길이당 기둥 단면적 / (C × Lb)
 * 사각기둥: Σ t_k / Lb,  원형기둥(지름 C): n·πC/4 / Lb
 * 반환: { factor, n, Lb, text }
 */
export function columnFactor(c, bi, j, wall) {
    if (!wall || !isCol(wall.type)) return { factor: 1 };
    const Lb = blockPlanLength(c, bi);
    const cl = wallColumns(c, bi, j);
    const n = cl.n | 0;
    if (!(Lb > 0) || n < 1) return { factor: 1 };
    let f, text;
    if (wall.type === '원형기둥') {
        f = n * Math.PI * wall.t / 4 / Lb;
        text = `n·πD/4 / Lb = ${n} × π × ${wall.t}/4 / ${Math.round(Lb)}`;
    } else {
        const st = cl.t.slice(0, n).reduce((a, b) => a + (+b || 0), 0);
        f = st / Lb;
        text = `Σt / Lb = ${Math.round(st)} / ${Math.round(Lb)}`;
    }
    return { factor: Math.min(1, f), n, Lb, text };
}
