// rigidZone.js - 골조 절점부 강역 (설계선택사항 '강역고려')
//
// ACulvert '해석모델 및 단면제원 — 강역설정' 과 같은 식:
//   헌치 없음 : λ = D상대/2 − 0.25 × D자신
//   헌치 있음 : λ = D상대/2 + a − D자신 × a / (2b)   (a: 부재 방향 헌치 길이, b: 직각 방향 헌치 길이)
//   (D자신 = 강역을 정하는 부재 두께, D상대 = 만나는 부재 두께. 헌치 식이 헌치 없는 값보다 작으면 헌치 없는 값)
//
// rigidZones(c, bi) → { zones: [{ gid, from, to (부재 좌표 m), len (mm), node, member, dir, text }], joints }
//   슬래브 gid 의 좌표 = 좌측벽 중심에서 x (m), 벽 gid 의 좌표 = 하부슬래브 중심에서 y (m) (frameModel 과 같음)

import { frameModel } from './loadHelpers.js';
import { haunchSize } from './sectionGeom.js';

const r0 = (v) => Math.round(v);

/** 이 절점의 사분면 셀 헌치: sx = ±1 (오른쪽/왼쪽), sy = ±1 (위/아래) → { s (수평), w (연직) } | null */
function quadHaunch(g, Jx, Jy, tw, ts, sx, sy) {
    const tol = Math.max(tw, ts) / 2 + 5;
    for (const cell of g.cells || []) {
        const ex = sx > 0 ? cell.x0 : cell.x1;
        const ey = sy > 0 ? cell.y0 : cell.y1;
        if (Math.abs(ex - Jx) > tol || Math.abs(ey - Jy) > tol) continue;
        if (sx > 0 ? ex < Jx : ex > Jx) continue;
        if (sy > 0 ? ey < Jy : ey > Jy) continue;
        const key = (sy > 0 ? 'L' : 'U') + (sx > 0 ? 'L' : 'R');
        const hs = ((g.sec && g.sec.haunch) || [])[cell.index != null ? cell.index : g.cells.indexOf(cell)] || {};
        const z = haunchSize(hs[key]);
        return z && z.s > 0 && z.w > 0 ? z : null;
    }
    return null;
}

function lambda(Dself, Dother, a, b) {
    const base = Dother / 2 - 0.25 * Dself;
    if (!(a > 0 && b > 0)) return { v: base, text: `D상대/2 − 0.25 × D자신 = ${r0(Dother)} / 2 − 0.25 × ${r0(Dself)} = ${r0(base)} mm` };
    const hv = Dother / 2 + a - Dself * a / (2 * b);
    const txt = `D상대/2 + a − D자신 × a / (2b) = ${r0(Dother)} / 2 + ${r0(a)} − (${r0(Dself)} × ${r0(a)}) / (2 × ${r0(b)}) = ${r0(hv)} mm`;
    return hv >= base ? { v: hv, text: txt } : { v: base, text: `${txt} < 헌치 없는 값 ${r0(base)} mm → ${r0(base)} mm` };
}

export function rigidZones(c, bi = 0) {
    const fm = frameModel(c, bi);
    const g = fm.g;
    const slabs = fm.groups.filter(q => q.kind === 'slab');
    const walls = fm.groups.filter(q => q.kind === 'wall');
    const zones = [];
    const joints = [];
    const eps = 1e-6;
    let no = 0;
    for (const s of slabs) {
        for (const w of walls) {
            if (s.y < w.y0 - eps || s.y > w.y1 + eps) continue;
            if (w.x < s.x0 - eps || w.x > s.x1 + eps) continue;
            const Jx = fm.x0mm + w.x * 1000, Jy = fm.yBmm + s.y * 1000;
            const ts = s.t * 1000, tw = w.t * 1000;
            const jt = { no: ++no, slab: s.label, wall: w.label, x: w.x, y: s.y, lines: [] };
            // 슬래브 (왼쪽/오른쪽)
            for (const sx of [-1, 1]) {
                if ((sx < 0 && w.x <= s.x0 + eps) || (sx > 0 && w.x >= s.x1 - eps)) continue;
                let best = null;
                for (const sy of [-1, 1]) {
                    if ((sy > 0 && s.y >= w.y1 - eps) || (sy < 0 && s.y <= w.y0 + eps)) continue;
                    const hz = quadHaunch(g, Jx, Jy, tw, ts, sx, sy);
                    const l = lambda(ts, tw, hz ? hz.s : 0, hz ? hz.w : 0);
                    if (!best || l.v > best.v) best = l;
                }
                if (!best) best = lambda(ts, tw, 0, 0);
                const len = Math.max(0, best.v) / 1000;
                const half = sx > 0 ? (s.x1 - w.x) / 2 : (w.x - s.x0) / 2;
                const L = Math.min(len, half);
                if (L > eps) zones.push({ gid: s.id, from: sx > 0 ? w.x : w.x - L, to: sx > 0 ? w.x + L : w.x, len: L * 1000 });
                jt.lines.push({ member: `${s.label} ${sx > 0 ? '오른쪽' : '왼쪽'}`, len: L * 1000, text: best.text });
            }
            // 벽 (아래/위)
            for (const sy of [-1, 1]) {
                if ((sy < 0 && s.y <= w.y0 + eps) || (sy > 0 && s.y >= w.y1 - eps)) continue;
                let best = null;
                for (const sx of [-1, 1]) {
                    if ((sx < 0 && w.x <= s.x0 + eps) || (sx > 0 && w.x >= s.x1 - eps)) continue;
                    const hz = quadHaunch(g, Jx, Jy, tw, ts, sx, sy);
                    const l = lambda(tw, ts, hz ? hz.w : 0, hz ? hz.s : 0);
                    if (!best || l.v > best.v) best = l;
                }
                if (!best) best = lambda(tw, ts, 0, 0);
                const len = Math.max(0, best.v) / 1000;
                const half = sy > 0 ? (w.y1 - s.y) / 2 : (s.y - w.y0) / 2;
                const L = Math.min(len, half);
                if (L > eps) zones.push({ gid: w.id, from: sy > 0 ? s.y : s.y - L, to: sy > 0 ? s.y + L : s.y, len: L * 1000 });
                jt.lines.push({ member: `${w.label} ${sy > 0 ? '위' : '아래'}`, len: L * 1000, text: best.text });
            }
            joints.push(jt);
        }
    }
    return { zones, joints };
}
