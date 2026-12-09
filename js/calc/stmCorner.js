// stmCorner.js - 우각부 스트럿-타이 모델 (한계상태설계법, KDS 24 14 21 4.1.5) — 개발계획서 L-8
//
// ACulvert 2025 'STM해석 우각부 검토' 장을 따른다 (수로암거 4개소 .s2k·계산서에서 역산).
//   · 8절점 핀 트러스. 닫힘(Closed, 외측 인장) 13부재, 열림(Opening, 내측 인장) 14부재.
//   · 하중: 우각부 모멘트를 슬래브 끝·벽체 끝의 우력으로 F = M / z, z = t − c − a
//   · 같은 EA 로 푼다 (ACulvert 는 SAP2000 에 A = 1e-10 같은 단면을 넣는다).
//
// 지역 좌표 (m): 원점 = 우각부 외측 모서리, u = 슬래브 방향(벽에서 멀어짐), v = 벽체 방향(슬래브에서 멀어짐).
//   상부 우각부는 v 가 아래, 하부 우각부는 v 가 위. 절점·부재 번호는 ACulvert 와 같다 (하부는 번호를 바꿔 붙임).
//
// 기하 규칙 (역산):
//   · 모델 범위 D = tw + ts + (헌치 가로 + 세로)/2 (내측 모서리·헌치선의 u + v)
//   · 외측 대각 타이(닫힘) 선 u + v = 0.4·D, 내측 대각 스트럿 선 u + v = 0.9·D
//   · 압축절점 깊이 a = min(c, (t − c)/4) · φs/φc (c = 타이 철근 도심 피복). 압축대 폭 = 2a, 타이 폭 = 2c
//     STA577(t 500/600, c 100) 은 a = 100 / 138.5 mm 로 같다. STA371(t 300/400) 은 ACulvert 가 a = 0.24·d
//     (48.1 / 72.1 mm) 이고 0.9·D 선도 조금 달라 부재력이 몇 % 차이 난다 (개발계획서 L-8).
//   · 스트럿 유효폭: 압축대·내측 대각 = 2a, 열림 내측 대각 = 2c, 그 밖의 스트럿은 절점마다
//     w = w1·cosθ + (w2 / sinφ12)·sinθ (w1 = 축 방향 이웃 부재 폭, w2 = 다른 이웃 부재 폭) 의 작은 쪽
//   · 스트럿 강도: 인장 2개 절점(CTT)에 닿는 스트럿은 횡방향 인장 (ρ < 0.004, 보강 없음으로 본다)
//     fcd = 0.6(1 − fck/250)φc·fck, 나머지 0.85·φc·fck
//   · 절점 강도: CCC 1.0, CCT 0.85, CTT 0.75 × (1 − fck/250)φc·fck, CCC 는 10 % 할증 (KDS 4.1.5.4(6))

import { Drawing, COLOR } from '../cad/drawing.js';

const CLOSED_MEMBERS = [[1, 2], [1, 3], [3, 2], [2, 4], [5, 1], [3, 4], [5, 3], [6, 3], [5, 6], [7, 5], [7, 6], [8, 6], [7, 8]];
const OPENING_MEMBERS = [[1, 2], [3, 1], [1, 4], [2, 4], [2, 6], [3, 5], [5, 4], [6, 4], [5, 6], [7, 3], [8, 4], [7, 5], [8, 5], [7, 8]];
// 하부 우각부 ACulvert 번호 (상부 번호 i → 하부 번호)
const BOT_NODE = { closed: [0, 7, 8, 4, 5, 6, 3, 1, 2], opening: [0, 7, 8, 5, 6, 3, 4, 1, 2] };
const BOT_MEM = { closed: [0, 13, 9, 10, 11, 12, 6, 8, 5, 7, 4, 2, 3, 1], opening: [0, 14, 11, 12, 13, 10, 7, 8, 9, 6, 4, 5, 2, 3, 1] };

/**
 * 우각부 STM 모델.
 * o = { pos:'top'|'bottom', kind:'closed'|'opening', tw, ts (m), hx, hy (헌치 가로·세로, m),
 *       cw, cs (벽체·슬래브 타이 철근 도심 피복, m — 닫힘은 외측, 열림은 내측), M (kN·m), phi:{c,s} }
 */
export function stmModel(o) {
    const { tw, ts, kind } = o;
    const hx = o.hx || 0, hy = o.hy || 0;
    const r = o.phi.s / o.phi.c;
    const aOf = (t, c) => Math.min(c, (t - c) / 4) * r;
    const cw = o.cw, cs = o.cs;
    const aw = aOf(tw, cw), as = aOf(ts, cs);
    const D = tw + ts + (hx + hy) / 2;
    let P, mem, sup, zw, zs, roles, loads;
    if (kind === 'closed') {
        const S = 0.9 * D, s1 = 0.4 * D;
        P = [null, [s1 - cs, cs], [D, cs], [S - (ts - as), ts - as], [D, ts - as], [cw, s1 - cw], [tw - aw, S - (tw - aw)], [cw, D], [tw - aw, D]];
        mem = CLOSED_MEMBERS;
        sup = o.pos === 'bottom' ? { 2: 'v', 4: 'v', 7: 'uv', 8: 'u' } : { 2: 'v', 4: 'v', 7: 'u', 8: 'uv' };
        zs = ts - cs - as; zw = tw - cw - aw;
        const Fs = o.M / zs, Fw = o.M / zw;
        loads = { 2: [Fs, 0], 4: [-Fs, 0], 7: [0, Fw], 8: [0, -Fw] };
        // 역할: tie(인장재 띠) / chord(압축대) / diag(대각) / end(하중 재하 끝)
        roles = ['', 'tieS', 'strut', 'web', 'end', 'tieD', 'chordS', 'web', 'diagIn', 'strut', 'tieW', 'web', 'chordW', 'end'];
    } else {
        const um = (aw + tw - cw) / 2, vm = (as + ts - cs) / 2;
        P = [null, [um, as], [D, as], [aw, vm], [tw - cw, vm], [um, ts - cs], [D, ts - cs], [aw, D], [tw - cw, D]];
        mem = OPENING_MEMBERS;
        sup = o.pos === 'bottom' ? { 2: 'v', 6: 'v', 7: 'uv', 8: 'u' } : { 2: 'v', 6: 'v', 7: 'u', 8: 'uv' };
        zs = ts - cs - as; zw = tw - cw - aw;
        const Fs = o.M / zs, Fw = o.M / zw;
        loads = { 2: [-Fs, 0], 6: [Fs, 0], 7: [0, -Fw], 8: [0, Fw] };
        roles = ['', 'chordS', 'diagOut', 'tieD', 'web', 'end', 'tieD', 'diagTie', 'web', 'tieS', 'chordW', 'tieW', 'web', 'web', 'end'];
    }
    const N = solveTruss(P, mem, sup, loads);
    const bot = o.pos === 'bottom';
    const nodeNo = (i) => (bot ? BOT_NODE[kind][i] : i);
    const memNo = (i) => (bot ? BOT_MEM[kind][i] : i);
    const Fmax = Math.max(...N.map(Math.abs));
    const tol = Math.max(1e-6, Fmax * 1e-4);
    const members = mem.map(([i, j], k) => {
        const [x1, y1] = P[i], [x2, y2] = P[j];
        const L = Math.hypot(x2 - x1, y2 - y1);
        const F = Math.abs(N[k]) < tol ? 0 : N[k];
        return { no: memNo(k + 1), idx: k + 1, i, j, ni: nodeNo(i), nj: nodeNo(j), L, F, role: roles[k + 1], ux: (x2 - x1) / L, uy: (y2 - y1) / L, type: F > 0 ? 'T' : F < 0 ? 'C' : '0' };
    });
    const nodes = P.slice(1).map((p, k) => ({ idx: k + 1, no: nodeNo(k + 1), u: p[0], v: p[1], sup: sup[k + 1] || '', load: loads[k + 1] || null }));
    // 절점 형식 (인장재 개수)
    for (const n of nodes) {
        const at = members.filter(m => (m.i === n.idx || m.j === n.idx) && m.F !== 0);
        n.nT = at.filter(m => m.F > 0).length;
        n.nC = at.filter(m => m.F < 0).length;
        n.type = n.nT >= 2 ? 'CTT' : n.nT === 1 ? 'CCT' : 'CCC';
    }
    // 부재 폭 (mm)
    const wTie = (c) => 2 * c * 1000;
    const fixedW = (m) => {
        switch (m.role) {
            case 'tieS': return wTie(cs);
            case 'tieW': return wTie(cw);
            case 'tieD': return wTie(Math.min(cs, cw));
            case 'chordS': return 2 * as * 1000;
            case 'chordW': return 2 * aw * 1000;
            case 'diagIn': case 'diagOut': return 2 * Math.min(as, aw) * 1000;
            case 'diagTie': return wTie(Math.min(cs, cw));
            default: return null;
        }
    };
    for (const m of members) m.w = fixedW(m);
    const endWidth = (m, n) => {
        const others = members.filter(q => q !== m && q.F !== 0 && (q.i === n || q.j === n) && q.w != null);
        if (!others.length) return null;
        const dir = (q) => (q.i === n ? [q.ux, q.uy] : [-q.ux, -q.uy]);
        const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
        const ds = dir(m);
        const axial = (q) => Math.abs(q.ux) > 0.999 || Math.abs(q.uy) > 0.999;
        others.sort((a, b) => (axial(b) - axial(a)) || (Math.abs(b.F) - Math.abs(a.F)));
        const j1 = others[0], j2 = others[1];
        const th = ang(ds, dir(j1));
        let w = j1.w * Math.abs(Math.cos(th));
        if (j2) {
            const ph = Math.abs(Math.sin(ang(dir(j1), dir(j2))));
            if (ph > 1e-6) w += j2.w / ph * Math.abs(Math.sin(th));
        }
        return w;
    };
    for (const m of members) {
        if (m.w != null) { m.wI = m.wJ = m.w; continue; }
        if (m.F >= 0) continue;
        m.wI = endWidth(m, m.i);
        m.wJ = endWidth(m, m.j);
        const ws = [m.wI, m.wJ].filter(v => v != null);
        m.w = ws.length ? Math.min(...ws) : null;
    }
    return { ...o, D, aw, as, cw, cs, zw, zs, Fs: o.M / zs, Fw: o.M / zw, loads, nodes, members, P };
}

/** 2차원 트러스 (같은 EA) — 축력 N (인장 +) */
export function solveTruss(P, mem, sup, loads) {
    const nN = P.length - 1, nd = 2 * nN;
    const K = Array.from({ length: nd }, () => new Float64Array(nd));
    const f = new Float64Array(nd);
    const geo = mem.map(([i, j]) => {
        const dx = P[j][0] - P[i][0], dy = P[j][1] - P[i][1], L = Math.hypot(dx, dy);
        return { c: dx / L, s: dy / L, L, i, j };
    });
    for (const g of geo) {
        const k = 1 / g.L, cc = g.c * g.c * k, ss = g.s * g.s * k, cs = g.c * g.s * k;
        const dofs = [2 * (g.i - 1), 2 * (g.i - 1) + 1, 2 * (g.j - 1), 2 * (g.j - 1) + 1];
        const ke = [[cc, cs, -cc, -cs], [cs, ss, -cs, -ss], [-cc, -cs, cc, cs], [-cs, -ss, cs, ss]];
        for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) K[dofs[a]][dofs[b]] += ke[a][b];
    }
    for (const [n, F] of Object.entries(loads)) { f[2 * (n - 1)] += F[0]; f[2 * (n - 1) + 1] += F[1]; }
    const fixed = new Set();
    for (const [n, s] of Object.entries(sup)) { if (s.includes('u')) fixed.add(2 * (n - 1)); if (s.includes('v')) fixed.add(2 * (n - 1) + 1); }
    const free = [...Array(nd).keys()].filter(d => !fixed.has(d));
    const A = free.map(r => free.map(c => K[r][c]));
    const b = free.map(r => f[r]);
    const x = gauss(A, b);
    const d = new Float64Array(nd);
    free.forEach((dof, k) => { d[dof] = x[k]; });
    return geo.map(g => {
        const du = d[2 * (g.j - 1)] - d[2 * (g.i - 1)], dv = d[2 * (g.j - 1) + 1] - d[2 * (g.i - 1) + 1];
        return (g.c * du + g.s * dv) / g.L;
    });
}

function gauss(A, b) {
    const n = b.length;
    const M = A.map((r, i) => [...r, b[i]]);
    for (let k = 0; k < n; k++) {
        let p = k;
        for (let i = k + 1; i < n; i++) if (Math.abs(M[i][k]) > Math.abs(M[p][k])) p = i;
        if (Math.abs(M[p][k]) < 1e-12) throw new Error('STM 트러스가 불안정합니다');
        [M[k], M[p]] = [M[p], M[k]];
        for (let i = k + 1; i < n; i++) {
            const t = M[i][k] / M[k][k];
            if (t) for (let j = k; j <= n; j++) M[i][j] -= t * M[k][j];
        }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
        let s = M[i][n];
        for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
        x[i] = s / M[i][i];
    }
    return x;
}

/**
 * STM 검토 (KDS 24 14 21 4.1.5).
 * model = stmModel(...), mat = { fck, fy }, asTie = { [역할 'tieD'] : 사용 철근량 mm² } (1 m 폭), b = 1000 mm
 */
export function stmCheck(model, mat, asTie = {}, b = 1000) {
    const { fck, fy } = mat, phi = model.phi;
    const k = 1 - fck / 250;
    const fcdStrut = { plain: 0.85 * phi.c * fck, bottle: 0.6 * k * phi.c * fck, b085: 0.85 * k * phi.c * fck, b070: 0.70 * k * phi.c * fck };
    const fcdNode = { CCC: 1.0 * k * phi.c * fck, CCT: 0.85 * k * phi.c * fck, CTT: 0.75 * k * phi.c * fck };
    const alphaNode = { CCC: 1.1, CCT: 1.0, CTT: 1.0 };
    const nodeType = (idx) => model.nodes[idx - 1].type;
    // 타이: 대각 타이 (닫힘 외측 대각, 열림 내측 대각 2개) — 주철근 타이는 단면검토(휨)에서 본다
    const ties = model.members.filter(m => m.role === 'tieD' && m.F > 0).map(m => {
        const req = m.F * 1e3 / (phi.s * fy);
        const use = asTie[m.role] != null ? asTie[m.role] : null;
        return { m, F: m.F, req, use, ok: use == null ? null : use >= req - 1e-6 };
    });
    const struts = model.members.filter(m => m.F < 0 && m.role !== 'end').map(m => {
        const bottle = nodeType(m.i) === 'CTT' || nodeType(m.j) === 'CTT';
        const fcd = bottle ? fcdStrut.bottle : fcdStrut.plain;
        const Fu = -m.F;
        const wReq = Fu * 1e3 / (fcd * b);
        // 스트럿과 수평철근의 사잇각 α (ACulvert 표와 같이 슬래브 방향 기준)
        const alpha = Math.atan2(Math.abs(m.uy), Math.abs(m.ux)) * 180 / Math.PI;
        return { m, Fu, bottle, fcd, wReq, wProv: m.w, ok: m.w == null ? null : wReq <= m.w + 1e-9, alpha: bottle ? alpha : null };
    });
    const supNodes = new Set(model.nodes.filter(n => n.sup || n.load).map(n => n.idx));
    const nodes = [];
    for (const n of model.nodes) {
        if (supNodes.has(n.idx)) continue;
        const sts = model.members.filter(m => m.F < 0 && (m.i === n.idx || m.j === n.idx));
        if (!sts.length) continue;
        const fcd = fcdNode[n.type], al = alphaNode[n.type];
        const rows = sts.map(m => {
            const Fu = -m.F;
            const wProv = m.i === n.idx ? m.wI : m.wJ;
            const wReq = Fu * 1e3 / (fcd * al * b);
            return { m, Fu, wReq, wProv, ok: wProv == null ? null : wReq <= wProv + 1e-9 };
        });
        nodes.push({ n, type: n.type, fcd, alpha: al, rows });
    }
    const all = [...ties.map(t => t.ok), ...struts.map(s => s.ok), ...nodes.flatMap(n => n.rows.map(r => r.ok))].filter(v => v != null);
    return { fcdStrut, fcdNode, alphaNode, ties, struts, nodes, ok: all.every(Boolean), k };
}

/** 지역 좌표 → 그림 좌표 (mm, y 위 +): 상부 우각부는 v 가 아래, 하부는 v 가 위 */
export function stmToXY(model, u, v) {
    return [u * 1000, (model.pos === 'bottom' ? v : -v) * 1000];
}

/** STM 모델 그림: 콘크리트 외곽, 부재(인장 빨강·압축 파랑·0 회색 점선), 부재 번호·부재력, 절점 번호, 하중 */
export function stmDrawing(model, opts = {}) {
    const { D, tw, ts } = model, hx = model.hx || 0, hy = model.hy || 0;
    const dw = new Drawing({ textHeight: D * 1000 / 32 });
    const X = (u, v) => stmToXY(model, u, v);
    const outline = [[0, 0], [D, 0], [D, ts], [tw + hx, ts], [tw, ts + hy], [tw, D], [0, D]].map(([u, v]) => X(u, v));
    dw.pline(outline, { closed: true, color: COLOR.GRAY });
    const th = dw.textHeight;
    for (const m of model.members) {
        const [x1, y1] = X(...model.P[m.i]), [x2, y2] = X(...model.P[m.j]);
        const color = m.F > 0 ? COLOR.RED : m.F < 0 ? COLOR.BLUE : COLOR.GRAY;
        dw.line(x1, y1, x2, y2, { color, dash: m.F === 0 ? 'dash' : null, width: m.F === 0 ? 1 : 2 });
        const xm = (x1 + x2) / 2, ym = (y1 + y2) / 2;
        let rot = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI;
        if (rot > 90) rot -= 180; if (rot <= -90) rot += 180;
        dw.text(xm, ym, opts.forces === false || m.F === 0 ? `${m.no}` : `${m.no} (${m.F.toFixed(1)})`, { h: th * 0.8, rot, color, valign: 'bottom' });
    }
    for (const n of model.nodes) {
        const [x, y] = X(n.u, n.v);
        dw.circle(x, y, th * 0.25, { color: COLOR.WHITE });
        dw.text(x - th * 0.4, y + th * 0.3, String(n.no), { h: th * 0.75, align: 'right', color: COLOR.GREEN });
        if (n.load) {
            const [fu, fv] = n.load;
            const L = th * 3;
            const [ex, ey] = X(n.u + Math.sign(fu) * L / 1000, n.v + Math.sign(fv) * L / 1000);
            dw.line(x, y, ex, ey, { color: COLOR.YELLOW });
            const ang = Math.atan2(ey - y, ex - x), a = th * 0.6;
            dw.pline([[ex - a * Math.cos(ang - 0.4), ey - a * Math.sin(ang - 0.4)], [ex, ey], [ex - a * Math.cos(ang + 0.4), ey - a * Math.sin(ang + 0.4)]], { color: COLOR.YELLOW });
            dw.text(ex, ey + th * 0.3, Math.hypot(fu, fv).toFixed(1), { h: th * 0.75, color: COLOR.YELLOW });
        }
    }
    return dw;
}
