// model3d.js - 입력 형상의 3차원 면 모델 (3D 보기용)
//
// 좌표: X, Y = 평면 (선형 좌표, mm), Z = 높이 (본체 하면 0, mm)
//   본체: 블록마다 단면(외곽 − 내공·헌치)을 선형을 따라 밀어낸다. 블록 시·종점은 이음 각도로 비스듬하고 이음 간격만큼 띄운다.
//         곡선 선형도 따라가도록 길이 방향을 잘게 나눈다.
//   기둥형 중간벽(BOX): 기둥 열의 벽체를 비우고(양쪽 내공을 헌치 끝에서 이어 한 구멍으로) 기둥을 세운다 — 거더는 슬래브 + 헌치.
//   옹벽식 날개벽: 벽체 단면(앞굽·뒷굽·전단키 포함)을 날개벽 길이로 밀어낸다.
//   버림콘크리트, 부상방지저판, 접속슬래브(브래킷 포함), 날개벽, 잡석(잡석기초 블록), 말뚝(말뚝기초 블록 — 12각 기둥).
// 반환: { parts: [{ key, name, color, faces: [{ pts:[[x,y,z]...], holes?:[[[x,y,z]...]] }] }], warnings }

import { blocks } from '../core/model.js';
import { sectionGeom } from './sectionGeom.js';
import { blockFrame } from './rebarPlan.js';
import { getHorizontal, offsetPoint } from './alignment.js';
import { hasApproach } from './approachRebar.js';
import { getApproach, approachSection, approachPlan } from './approachGeom.js';
import { getParapet, parapetApplicable, parapetSide } from './parapetGeom.js';
import { wingPlansGlobal, integralElevation, wallSection, defaultWallRow } from './wingGeom.js';
import { foundRowOfBlock } from './foundType.js';
import { pileBlock } from './pileFound.js';
import { pileList } from './cipBars.js';
import { columnWalls } from './beamCol.js';

const K = 1000;
const n0 = (v) => (v != null && v !== '' && isFinite(+v) ? +v : 0);

export const PARTS3D = [
    { key: 'body', name: '본체', color: [176, 190, 206] },
    { key: 'lean', name: '버림콘크리트', color: [130, 130, 130] },
    { key: 'rubble', name: '잡석', color: [165, 150, 125] },
    { key: 'pile', name: '말뚝', color: [120, 120, 140] },
    { key: 'approach', name: '접속슬래브', color: [205, 182, 135] },
    { key: 'wing', name: '날개벽', color: [150, 184, 152] },
    { key: 'rail', name: '난간벽', color: [214, 160, 150] },
    { key: 'cut', name: '차수벽', color: [140, 160, 200] },
];

const SUB = 1500;   // mm, 면 분할 최대 크기
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const area2 = (pl) => { let A = 0; for (let i = 0; i < pl.length; i++) { const a = pl[i], b = pl[(i + 1) % pl.length]; A += a[0] * b[1] - b[0] * a[1]; } return A / 2; };

/**
 * 단면 고리(loop) 들을 길이 방향으로 밀어낸 닫힌 입체의 면.
 * map(x, y, t) → [X, Y, Z]  (x,y = 단면 좌표, t = 0..1 길이 방향)
 * loops[0] = 외곽, loops[1..] = 구멍.  segs = 길이 방향 분할 수
 * 면마다 n = 바깥쪽 단위법선 (뒷면 제거용), edges = 테두리선을 그릴 변 (분할선은 그리지 않는다)
 */
function extrude(faces, loops, map, segs) {
    const n = Math.max(1, segs | 0);
    const e = 1;    // mm, 바깥 방향을 재는 작은 거리
    loops.forEach((loop, li) => {
        const m = loop.length;
        // 재료 바깥쪽: 외곽은 고리 밖, 구멍은 고리 안
        const ccw = area2(loop) > 0;
        const outSign = (li === 0) === ccw ? 1 : -1;
        // 넓은 면은 폭 방향으로도 나눈다 (면 깊이 정렬이 틀리지 않도록). corner = 원래 꼭짓점
        const pts = [];
        for (let i = 0; i < m; i++) {
            const a = loop[i], b = loop[(i + 1) % m];
            const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (L < 1e-6) continue;
            const q = Math.max(1, Math.ceil(L / SUB));
            for (let j = 0; j < q; j++) pts.push({ x: a[0] + (b[0] - a[0]) * j / q, y: a[1] + (b[1] - a[1]) * j / q, corner: j === 0 });
        }
        const M2 = pts.length;
        for (let k = 0; k < n; k++) {
            const t0 = k / n, t1 = (k + 1) / n, tm = (t0 + t1) / 2;
            for (let i = 0; i < M2; i++) {
                const pa = pts[i], pb = pts[(i + 1) % M2];
                const a = [pa.x, pa.y], b = [pb.x, pb.y];
                const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
                if (L < 1e-6) continue;
                const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
                const ox = outSign * dy / L, oy = -outSign * dx / L;
                const nrm = unit(sub(map(mx + ox * e, my + oy * e, tm), map(mx, my, tm)));
                faces.push({
                    pts: [map(a[0], a[1], t0), map(b[0], b[1], t0), map(b[0], b[1], t1), map(a[0], a[1], t1)],
                    n: nrm, edges: [k === 0, pb.corner, k === n - 1, pa.corner],
                });
            }
        }
    });
    // 끝면: 바깥쪽은 t 가 줄어드는(시점) / 늘어나는(종점) 방향. 깊이 정렬이 틀리지 않게 격자로 잘라 넣는다
    const [cx, cy] = loops[0][0];
    const pieces = gridPieces(loops);
    for (const t of [0, 1]) {
        const dir = t === 0 ? -1 : 1;
        const nrm = unit(sub(map(cx, cy, t + dir * 1e-3), map(cx, cy, t)));
        for (const pc of pieces) {
            faces.push({
                pts: pc.outer.map(([x, y]) => map(x, y, t)), edges: pc.outerEdges,
                holes: pc.holes.map(l => l.map(([x, y]) => map(x, y, t))), holeEdges: pc.holeEdges,
                n: nrm,
            });
        }
    }
}

/** 다각형을 볼록 사각형 [x0,y0,x1,y1] 로 자르기 (Sutherland–Hodgman) */
function clipRect(poly, x0, y0, x1, y1) {
    let out = poly;
    const planes = [[(q) => q[0] - x0, 0, x0], [(q) => x1 - q[0], 0, x1], [(q) => q[1] - y0, 1, y0], [(q) => y1 - q[1], 1, y1]];
    for (const [f, ax, v] of planes) {
        const inp = out; out = [];
        if (!inp.length) break;
        for (let i = 0; i < inp.length; i++) {
            const A = inp[i], B = inp[(i + 1) % inp.length];
            const fa = f(A), fb = f(B);
            if (fa >= 0) out.push(A);
            if ((fa >= 0) !== (fb >= 0)) {
                const r = fa / (fa - fb);
                const P = [A[0] + (B[0] - A[0]) * r, A[1] + (B[1] - A[1]) * r];
                P[ax] = v;
                out.push(P);
            }
        }
    }
    return out.length >= 3 && Math.abs(area2(out)) > 1 ? out : null;
}

/** 구멍 있는 단면을 SUB 크기 격자로 나눈 조각들. 격자선 위의 변(바깥 테두리 제외)은 선을 긋지 않는다 */
function gridPieces(loops) {
    let lx = Infinity, hx = -Infinity, ly = Infinity, hy = -Infinity;
    for (const [x, y] of loops[0]) { lx = Math.min(lx, x); hx = Math.max(hx, x); ly = Math.min(ly, y); hy = Math.max(hy, y); }
    const nx = Math.max(1, Math.ceil((hx - lx) / SUB)), ny = Math.max(1, Math.ceil((hy - ly) / SUB));
    if (nx === 1 && ny === 1) return [{ outer: loops[0], outerEdges: null, holes: loops.slice(1), holeEdges: null }];
    const gx = (i) => lx + (hx - lx) * i / nx, gy = (j) => ly + (hy - ly) * j / ny;
    const eps = 1e-6;
    const out = [];
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
        const x0 = gx(i), x1 = gx(i + 1), y0 = gy(j), y1 = gy(j + 1);
        const o = clipRect(loops[0], x0, y0, x1, y1);
        if (!o) continue;
        const cut = (a, b) => (
            (Math.abs(a[0] - b[0]) < eps && ((i > 0 && Math.abs(a[0] - x0) < eps) || (i < nx - 1 && Math.abs(a[0] - x1) < eps))) ||
            (Math.abs(a[1] - b[1]) < eps && ((j > 0 && Math.abs(a[1] - y0) < eps) || (j < ny - 1 && Math.abs(a[1] - y1) < eps))));
        const flags = (pl) => pl.map((a, k) => !cut(a, pl[(k + 1) % pl.length]));
        const holes = loops.slice(1).map(hl => clipRect(hl, x0, y0, x1, y1)).filter(Boolean);
        out.push({ outer: o, outerEdges: flags(o), holes, holeEdges: holes.map(flags) });
    }
    return out;
}

/** 평면 다각형을 바닥 z0, 꼭짓점별 높이 tops 로 세운 기둥 */
function prism(faces, poly, z0, tops) {
    const m = poly.length;
    const ccw = area2(poly) > 0;
    faces.push({ pts: poly.map(([x, y]) => [x, y, z0]), n: [0, 0, -1] });
    // 윗면 법선: 기울어진 면 (Newell)
    const top = poly.map(([x, y], i) => [x, y, tops[i]]);
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < m; i++) { const a = top[i], b = top[(i + 1) % m]; nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]); }
    const tn = unit([nx, ny, nz]);
    faces.push({ pts: top, n: tn[2] < 0 ? [-tn[0], -tn[1], -tn[2]] : tn });
    for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        const dx = poly[j][0] - poly[i][0], dy = poly[j][1] - poly[i][1];
        const s = ccw ? 1 : -1;
        faces.push({
            pts: [[poly[i][0], poly[i][1], z0], [poly[j][0], poly[j][1], z0], [poly[j][0], poly[j][1], tops[j]], [poly[i][0], poly[i][1], tops[i]]],
            n: unit([s * dy, -s * dx, 0]),
        });
    }
}

const ccwLoop = (pl) => (area2(pl) < 0 ? [...pl].reverse() : pl);

/**
 * 기둥 열을 사이에 둔 두 내공(왼쪽 A, 오른쪽 B)을 벽면(헌치 끝 ~ 헌치 끝)에서 이어 한 고리로.
 * 반환 { loop, y0, y1 } (y0~y1 = 기둥 순높이 구간) 또는 null
 */
function joinCells(A, B) {
    A = ccwLoop(A); B = ccwLoop(B);
    const xa = Math.max(...A.map(q => q[0])), xb = Math.min(...B.map(q => q[0]));
    const edge = (P, x) => { for (let i = 0; i < P.length; i++) { const j = (i + 1) % P.length; if (Math.abs(P[i][0] - x) < 1e-6 && Math.abs(P[j][0] - x) < 1e-6) return i; } return -1; };
    const i = edge(A, xa), j = edge(B, xb);
    if (i < 0 || j < 0) return null;
    const rot = (P, k) => P.map((_, m) => P[(k + m) % P.length]);
    const a = rot(A, (i + 1) % A.length), b = rot(B, (j + 1) % B.length);   // a: 벽면 위 끝 → … → 아래 끝, b: 벽면 아래 끝 → … → 위 끝
    return { loop: [...a, ...b], y0: Math.max(a[a.length - 1][1], b[0][1]), y1: Math.min(a[0][1], b[b.length - 1][1]) };
}

/** 길이 방향 분할 수: 직선은 1.5 m, 곡선이면 더 잘게 (화가 알고리즘 정렬 오류도 줄인다) */
const segsFor = (lenM) => Math.max(1, Math.min(120, Math.ceil(lenM * 1000 / SUB)));

export function buildModel3d(p, c) {
    const parts = Object.fromEntries(PARTS3D.map(x => [x.key, { ...x, faces: [] }]));
    const warnings = [];
    let h = null;
    try { h = getHorizontal(p.alignment); } catch { h = null; }
    const plan = (sta, v) => {
        if (!h) return [sta * K, -v];
        const q = offsetPoint(h, sta, v / K);
        return [q.x * K, q.y * K];
    };
    const bl = blocks(c);
    const joints = c.joints || [];
    // ── 본체 블록 ──
    for (const b of bl) {
        let fr;
        try { fr = blockFrame(c, b.index); } catch (e) { warnings.push(`블록${b.index + 1}: ${e.message}`); continue; }
        const g = fr.g;
        const gap0 = b.index > 0 ? n0((joints[b.index] || {}).gap) / 2 / K : 0;
        const s0 = b.sta0 + gap0;
        const map = (x, y, t) => {
            const v = fr.vOfX(x);
            const u = fr.uS(v) + t * (fr.uE(v) - fr.uS(v));
            const [X, Y] = plan(s0 + u / K, v);
            return [X, Y, y];
        };
        const segs = segsFor(fr.L0 / K);
        let holes = g.kind === 'U' ? [] : (g.cells || []).map(cl => cl.poly).filter(pl => pl && pl.length >= 3);
        // 기둥형 중간벽 (BOX): 기둥 열 양쪽 내공을 잇고 기둥을 세운다
        let colDone = false;
        if (g.kind === 'BOX' && holes.length === (g.cells || []).length) {
            try {
                const cws = columnWalls(c, b.index);
                if (cws.length) {
                    const groups = holes.map(pl => ({ loop: pl }));
                    const cols = [];
                    for (const cw of [...cws].sort((x, y) => y.index - x.index)) {   // 오른쪽 벽부터 이어 붙인다 (왼쪽 고리의 최대 x 가 그 벽면이도록)
                        const k = cw.index;
                        if (!groups[k] || !groups[k + 1]) continue;
                        const jn = joinCells(groups[k].loop, groups[k + 1].loop);
                        if (!jn) continue;
                        groups.splice(k, 2, { loop: jn.loop });
                        cols.push({ cw, y0: jn.y0, y1: jn.y1 });
                    }
                    holes = groups.map(x => x.loop);
                    for (const { cw, y0, y1 } of cols) {
                        const xc = (cw.w.x0 + cw.w.x1) / 2, v = fr.vOfX(xc), dv = Math.abs(fr.vOfX(cw.w.x1) - fr.vOfX(cw.w.x0)) / 2;
                        const uM = (fr.uS(v) + fr.uE(v)) / 2;
                        for (let q = 0; q < cw.n; q++) {
                            const u = uM + (q - (cw.n - 1) / 2) * cw.ctc;
                            let poly;
                            if (cw.round) {
                                const [cx, cy] = plan(s0 + u / K, v);
                                poly = Array.from({ length: 16 }, (_, m) => [cx + cw.b / 2 * Math.cos(m * Math.PI / 8), cy + cw.b / 2 * Math.sin(m * Math.PI / 8)]);
                            } else poly = [[u - cw.D / 2, v - dv], [u + cw.D / 2, v - dv], [u + cw.D / 2, v + dv], [u - cw.D / 2, v + dv]].map(([uu, vv]) => plan(s0 + uu / K, vv));
                            prism(parts.body.faces, poly, y0, poly.map(() => y1));
                        }
                    }
                    colDone = true;
                }
            } catch (e) { warnings.push(`블록${b.index + 1} 기둥: ${e.message}`); }
        }
        extrude(parts.body.faces, [g.outer, ...holes], map, segs);
        if (g.antiFloat) for (const pl of [g.antiFloat.left, g.antiFloat.right]) extrude(parts.body.faces, [pl], map, segs);
        if (g.lean) extrude(parts.lean.faces, [g.lean.poly], map, segs);
        // 잡석 (잡석기초): 버림콘크리트 아래 같은 폭으로 / 말뚝 (말뚝기초): 기초 하면에서 아래로
        try {
            const fr0 = foundRowOfBlock(c, b.index);
            const lt = g.lean ? n0(g.lean.t) : 0;
            if (/잡석/.test(fr0.type || '') && n0(fr0.rubble) > 0) {
                const xs = g.lean ? g.lean.poly.map(q => q[0]) : [g.baseX0, g.baseX1];
                const xa = Math.min(...xs), xb = Math.max(...xs);
                extrude(parts.rubble.faces, [[[xa, -lt - n0(fr0.rubble)], [xb, -lt - n0(fr0.rubble)], [xb, -lt], [xa, -lt]]], map, segs);
            }
            const piles = fr0.type === '말뚝기초' ? pileList(c, b.index) : [];
            if (piles.length) {
                const R = (n0(pileBlock(c, b.index).spec.D) || 500) / 2;
                for (const q of piles) {
                    const [cx, cy] = plan(s0 + q.x / K, fr.vOfX(g.baseX0 + q.y));
                    const poly = Array.from({ length: 12 }, (_, k2) => [cx + R * Math.cos(k2 * Math.PI / 6), cy + R * Math.sin(k2 * Math.PI / 6)]);
                    prism(parts.pile.faces, poly, -q.len, poly.map(() => 0));
                }
            }
        } catch (e) { warnings.push(`블록${b.index + 1} 기초: ${e.message}`); }
        if (!colDone && (g.walls || []).some(w => w.type && w.type !== '연속벽체')) warnings.push(`블록${b.index + 1}: 기둥형 중간벽은 연속벽체로 표시합니다.`);
        // 난간벽 / 차수벽: 첫 블록 시점, 끝 블록 종점의 단부면을 따라 전폭으로
        if (parapetApplicable(c)) {
            const par = getParapet(c);
            const ends = [];
            if (b.index === 0) ends.push(0);
            if (b.index === bl.length - 1) ends.push(1);
            for (const ei of ends) {
                const e = (par.ends || [])[ei];
                if (!e) continue;
                let side;
                try { side = parapetSide(e, g); } catch (err) { warnings.push(`난간벽/차수벽: ${err.message}`); continue; }
                // 측면 국부좌표 x = 단부면에서 암거 안쪽 +, t = 좌측 외면 → 우측 외면
                const emap = (x, y, t) => {
                    const v = fr.vL + t * (fr.vR - fr.vL);
                    const u = ei === 0 ? fr.uS(v) + x : fr.uE(v) - x;
                    const [X, Y] = plan(s0 + u / K, v);
                    return [X, Y, y];
                };
                const wsegs = Math.max(1, Math.ceil(g.W / SUB));
                if (side.rail) extrude(parts.rail.faces, [side.rail], emap, wsegs);
                if (side.cut) extrude(parts.cut.faces, [side.cut], emap, wsegs);
            }
        }
    }
    // ── 접속슬래브 (+ 브래킷) ──
    if (hasApproach(c)) {
        const g0 = sectionGeom(c, 0);
        getApproach(c).list.forEach((a, i) => {
            try {
                const sec = approachSection(c, a, g0);
                const pl = approachPlan(p, c, a);
                const sgn = a.side === '우측' ? 1 : -1;
                const map = (xl, y, t) => {
                    const v = pl.vRef + sgn * xl;
                    const sS = pl.staOn(pl.staS, a.s.ang, v), sE = pl.staOn(pl.staE, a.e.ang, v);
                    const [X, Y] = plan(sS + t * (sE - sS), v);
                    return [X, Y, y];
                };
                const segs = segsFor(Math.abs(pl.staE - pl.staS));
                if (sec.slab && sec.slab.length >= 3) extrude(parts.approach.faces, [sec.slab], map, segs);
                if (sec.bracket && sec.bracket.length >= 3) extrude(parts.body.faces, [sec.bracket], map, segs);
            } catch (e) { warnings.push(`접속슬래브${i + 1}: ${e.message}`); }
        });
    }
    // ── 날개벽 ──
    let wings = [];
    try { wings = wingPlansGlobal(p, c); } catch (e) { warnings.push(`날개벽: ${e.message}`); }
    for (const w of wings) {
        try {
            const gp = w.gPoly;                 // [root, tip, backTip, backRoot] (평면 mm)
            let topAt;
            if (w.type === '옹벽식') {
                const rows = (c.wings && c.wings.dim && c.wings.dim[w.key] && c.wings.dim[w.key].wall && c.wings.dim[w.key].wall.rows) || [defaultWallRow(c)];
                const r0 = rows[0], r1 = rows[rows.length - 1];
                const h0 = n0(r0.WH), h1 = n0(r1.WH);
                topAt = (d) => h0 + (h1 - h0) * Math.max(0, Math.min(1, d / (w.len || 1)));
                // 옹벽 단면(앞굽·뒷굽·벽체)을 길이 방향으로: 단면 x = 뒷굽 끝 0 → 앞굽 끝, 벽체 전면 하단이 날개벽 전면선
                const ws = wallSection(r0);
                if (ws.poly && ws.poly.length >= 3 && w.len > 0) {
                    const xF = n0(r0.B2) + n0(r0.B3), yJ = Math.max(n0(r0.BF1), n0(r0.BB1));
                    const T = w.frame.toG;
                    const wmap = (x, y, t) => {
                        const d = t * w.len;
                        const yy = y > yJ && h0 > yJ ? yJ + (y - yJ) * (topAt(d) - yJ) / (h0 - yJ) : y;
                        const [X, Y] = T(w.root[0] + w.dir[0] * d + w.back[0] * (xF - x), w.root[1] + w.dir[1] * d + w.back[1] * (xF - x));
                        return [X, Y, yy];
                    };
                    const sg = segsFor(w.len / K);
                    extrude(parts.wing.faces, [ws.poly], wmap, sg);
                    if (ws.key) extrude(parts.wing.faces, [ws.key], wmap, sg);
                    if (ws.lean) extrude(parts.lean.faces, [ws.lean], wmap, sg);
                    continue;
                }
            } else {
                const el = integralElevation(c, w.key);
                topAt = el.topAt;
            }
            // 근단에서 날개벽 방향으로 잰 거리 (국부 좌표)
            const loc = w.poly;
            const along = (q) => (q[0] - loc[0][0]) * w.dir[0] + (q[1] - loc[0][1]) * w.dir[1];
            prism(parts.wing.faces, gp, 0, loc.map(q => topAt(along(q))));
        } catch (e) { warnings.push(`날개벽 ${w.key}: ${e.message}`); }
    }
    return { parts: PARTS3D.map(x => parts[x.key]).filter(x => x.faces.length), warnings };
}
