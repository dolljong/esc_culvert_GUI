// profileGeom.js - 지하차도 종단 제원 (매뉴얼 2.3): 이음·블록별 구조물 높이
//
// culverts[i].profile = { shape, autoTop, sameLR, joints:[{ topL, topR, autoL, autoR }], box:[{ top:[t0,t1] } | null] }
// 블록 단면(blockSections)에는 블록 최대 높이가 들어가고 (도면·수량),
// 검토단면은 그 Station 의 높이로 해석한다 (stationCulvert, loadHelpers.checkCondition).

import { jointStations, blocks, sectionOf, sectionKind } from '../core/model.js';
import { elevationAt, interpTable } from './alignment.js';

const K = 1000;
const r3 = (v) => Math.round(v * 1000) / 1000;

/** U-Type 구간 블록 목록: start = 첫 BOX 이전, end = 그 이후의 U-Type */
export function zoneBlocks(c, which) {
    const z = (c.zones || []);
    const bl = blocks(c);
    const firstBox = bl.findIndex(b => (z[b.index] || 'BOX구간') !== 'U-Type');
    if (which === 'box') return bl.filter(b => (z[b.index] || 'BOX구간') !== 'U-Type').map(b => b.index);
    if (which === 'start') return bl.filter(b => z[b.index] === 'U-Type' && (firstBox < 0 || b.index < firstBox)).map(b => b.index);
    return bl.filter(b => z[b.index] === 'U-Type' && firstBox >= 0 && b.index > firstBox).map(b => b.index);
}

export function baseEl(p, sta) { return elevationAt(p.alignment.vip, sta); }
export function planEl(p, sta) { return interpTable(p.alignment.groundLine, sta); }

/** 블록 단면의 기본 높이 (m): U = H1+H2+H3, BOX = H */
export function secHeight(c, bi) {
    const s = sectionOf(c, bi);
    if (sectionKind(c, bi) === 'U') return ((+s.H1 || 0) + (+s.H2 || 0) + (+s.H3 || 0)) / K;
    return (+s.H || 0) / K;
}

export function defaultProfile(p, c) {
    const st = jointStations(c);
    const bl = blocks(c);
    const z = c.zones || [];
    const joints = st.map((s, j) => {
        // 이음에 접한 U 블록 높이
        const bi = z[j] === 'U-Type' ? j : (z[j - 1] === 'U-Type' ? j - 1 : null);
        const hh = bi != null ? secHeight(c, bi) : 3.0;
        const t = r3(baseEl(p, s) + hh);
        return { topL: t, topR: t, autoL: false, autoR: false };
    });
    const box = bl.map(b => (z[b.index] === 'U-Type' ? null : { top: [r3(baseEl(p, b.sta0) + secHeight(c, b.index)), r3(baseEl(p, b.sta1) + secHeight(c, b.index))] }));
    return { shape: 'straight', autoTop: false, sameLR: true, joints, box };
}

/** U 구간 이음 j 의 벽체 상단 EL (자동EL / 상단EL 자동계산 반영) */
export function topEl(p, c, pr, joints, j, side) {
    const st = jointStations(c);
    const key = side === 'R' && !pr.sameLR ? 'R' : 'L';
    const own = (k) => {
        if (pr.autoTop) return r3(planEl(p, st[k]));
        return +pr.joints[k][`top${key}`] || 0;
    };
    const isAuto = (k) => k !== joints[0] && k !== joints[joints.length - 1] && pr.joints[k][`auto${key}`];
    if (!isAuto(j) || pr.autoTop) return own(j);
    let a = j, b = j;
    while (a > joints[0] && isAuto(a)) a--;
    while (b < joints[joints.length - 1] && isAuto(b)) b++;
    const t = (st[j] - st[a]) / ((st[b] - st[a]) || 1);
    return own(a) + (own(b) - own(a)) * t;
}

/** 블록별 벽체 높이 (m) [시점면, 종점면] */
export function blockHeights(p, c, bi) {
    const pr = c.profile || defaultProfile(p, c);
    const st = jointStations(c);
    const z = c.zones || [];
    if (z[bi] === 'U-Type') {
        const which = zoneBlocks(c, 'start').includes(bi) ? 'start' : 'end';
        const zb = zoneBlocks(c, which);
        const joints = [zb[0], ...zb.map(b => b + 1)];
        const hL = [topEl(p, c, pr, joints, bi, 'L') - baseEl(p, st[bi]), topEl(p, c, pr, joints, bi + 1, 'L') - baseEl(p, st[bi + 1])];
        const hR = [topEl(p, c, pr, joints, bi, 'R') - baseEl(p, st[bi]), topEl(p, c, pr, joints, bi + 1, 'R') - baseEl(p, st[bi + 1])];
        return { L: hL, R: hR };
    }
    const bx = (pr.box || [])[bi] || { top: [baseEl(p, st[bi]) + secHeight(c, bi), baseEl(p, st[bi + 1]) + secHeight(c, bi)] };
    const hh = [bx.top[0] - baseEl(p, st[bi]), bx.top[1] - baseEl(p, st[bi + 1])];
    return { L: hh, R: hh };
}


/** 블록 bi 안 Station sta 의 벽체 높이 (m) { L, R } — 시·종점 높이를 직선 보간 */
export function heightAt(p, c, bi, sta) {
    const hh = blockHeights(p, c, bi);
    const st = jointStations(c);
    const s0 = st[bi], s1 = st[bi + 1];
    const t = s1 > s0 ? Math.max(0, Math.min(1, (sta - s0) / (s1 - s0))) : 0;
    return { L: hh.L[0] + (hh.L[1] - hh.L[0]) * t, R: hh.R[0] + (hh.R[1] - hh.R[0]) * t };
}

/**
 * 검토 Station 의 단면으로 바꾼 암거 (지하차도 + 종단 제원이 있을 때만, 아니면 c 그대로).
 * BOX: H = 그 위치 높이, U: H2 = 높이 − H1 − H3. 좌우 높이가 다르면 큰 값 (좌우 비대칭 U 형상은 미지원).
 * 반환 c' 에 __station = { bi, sta, H (mm), L, R, asym } 을 단다.
 */
export function stationCulvert(p, c, bi, sta) {
    if (!c || c.type !== '지하차도' || !c.profile || !p || !p.alignment) return c;
    let h;
    try { h = heightAt(p, c, bi, sta); } catch { return c; }
    const Hs = Math.round(Math.max(h.L, h.R) * K);
    if (!(Hs > 0)) return c;
    const sec = sectionOf(c, bi);
    let ns;
    if (sectionKind(c, bi) === 'U') {
        const H2 = Math.max(0, Hs - (+sec.H1 || 0) - (+sec.H3 || 0));
        if (H2 === +sec.H2) return c;
        ns = { ...sec, H2 };
    } else {
        if (Hs === +sec.H) return c;
        ns = { ...sec, H: Hs };
    }
    const bs = (c.blockSections || []).slice();
    while (bs.length <= bi) bs.push(null);
    for (let i = 0; i < bs.length; i++) if (!bs[i]) bs[i] = sectionOf(c, i);
    bs[bi] = ns;
    return { ...c, blockSections: bs, __station: { bi, sta, H: Hs, L: h.L, R: h.R, asym: Math.abs(h.L - h.R) > 1e-4 } };
}
