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
import { getDesign, DB_WHEEL } from './design.js';
import { barArea, barD, materials, getSettings, coverOf, devLength } from './rebar.js';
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
        cover: { top: 80, bottom: 80, side: 100 },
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

/** 철근 목록 [{ desc, prefix, dia, shape, dims, count, main, long }] */
export function approachBars(p, c, i) {
    const r = getApproachRebar(c, i);
    if (!r) return [];
    const D = approachDims(p, c, i);
    const cv = r.cover;
    const name = `접속슬래브${i + 1}(${D.a.side})`;
    const out = [];
    const nAcross = (W, ctc) => Math.max(1, Math.floor((W - 2 * cv.side) / Math.max(50, n0(ctc))) + 1);
    const Lmain = D.Ltot - 2 * cv.side;
    for (const [k, t] of [['top', '상면'], ['bottom', '하면']]) {
        const m = r.main[k];
        if (m.dia) out.push({ desc: `${name} ${t} 주철근`, prefix: 'AS', dia: m.dia, shape: 1, dims: { A: Math.round(Lmain / D.sin) }, count: nAcross(D.Wa, m.ctc), main: true, long: true });
    }
    for (const [k, t] of [['top', '상면'], ['bottom', '하면']]) {
        const m = r.horz[k];
        if (m.dia) out.push({ desc: `${name} ${t} 수평철근`, prefix: 'AH', dia: m.dia, shape: 1, dims: { A: Math.round(D.Wa - 2 * cv.side) }, count: Math.max(1, Math.floor(Lmain / Math.max(50, n0(m.ctc))) + 1), main: false, long: true });
    }
    const sh = r.shear;
    if (sh.dia) {
        const sp = n0(r.main.bottom.ctc) || 125;
        const sd = shearDims(p, sh.type, { t: D.t, cA: cv.top, cB: cv.bottom, dm: barD(r.main.bottom.dia), ds: barD(sh.dia), nMain: +sh.n || 4, sp, dia: sh.dia });
        const nx = Math.max(1, Math.floor(Lmain / Math.max(50, n0(sh.ctc))) + 1);
        const ny = Math.max(1, Math.ceil((D.Wa - 2 * cv.side) / ((+sh.n || 4) * sp)));
        out.push({ desc: `${name} 전단철근`, prefix: 'AV', dia: sh.dia, shape: sd.shape, dims: sd.dims, count: nx * ny, main: false });
    }
    out.push(...bracketBars(p, c, i).rows);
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
