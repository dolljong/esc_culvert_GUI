// rebarCheck.js - 배근 입력 화면의 간이 설계검토 (주철근 휨 / 수평철근 철근량)
//
// 강도설계법, 단위폭 b = 1000 mm. 단위: mm, N, MPa → 결과 모멘트 kN·m.
// rcDesign.js 의 flexure(s) 가 있으면 opts.flexure 로 넘겨 그것을 쓰고, 없으면 내부 식을 쓴다.
// 부재력(Mu)은 선택: opts.moment(pos) → kN·m (없으면 안전도 '-').

import { mainBarLayout, materials, checkPositions, steelAt, memberThickness, barArea } from './rebar.js';
import { getDesign } from './design.js';

/** 단철근 직사각형 휨강도 (KCI 2007: 인장지배 φ, ρmax = εt 0.004) */
export function simpleFlexure({ b = 1000, d, As, fck, fy, phi = 0.85 }) {
    const b1 = fck <= 28 ? 0.85 : Math.max(0.65, 0.85 - 0.007 * (fck - 28));
    const a = As * fy / (0.85 * fck * b);
    const Mn = As * fy * (d - a / 2);
    const rho = As / (b * d);
    const rhoMin = Math.max(0.25 * Math.sqrt(fck) / fy, 1.4 / fy);
    const rhoMax = 0.85 * b1 * fck / fy * (0.003 / (0.003 + 0.004));
    return { a, Mn, phi, phiMn: phi * Mn, rho, rhoMin, rhoMax };
}

/**
 * 주철근 설계검토 표.
 * opts: { cycles, zone, flexure (rcDesign.flexure), moment(pos) → kN·m | null }
 * 반환: [{ title, label, member, face, h, d, As, rho, rhoMin, rhoMax, okRho, phiMn (kN·m), Mu, sf, okM }]
 */
export function mainFlexureCheck(p, c, bi, opts = {}) {
    const lay = opts.layout || mainBarLayout(p, c, bi, { cycles: opts.cycles, zone: opts.zone });
    const { fck, fy, code, phiF } = materials(p);
    const rows = [];
    for (const pos of checkPositions(lay.g)) {
        const h = memberThickness(lay.g, pos.member);
        const st = steelAt(lay, pos.member, pos.face, pos.s);
        const d = h - st.cover;
        let r;
        if (opts.flexure) {
            const f = opts.flexure({ b: 1000, h, d, As: st.As, fck, fy, code });
            r = { rho: f.rho, rhoMin: f.rhoMin, rhoMax: f.rhoMax, phiMn: f.phiMn };
        } else r = simpleFlexure({ d, As: st.As, fck, fy, phi: phiF });
        let Mu = null;
        try { Mu = opts.moment ? opts.moment(pos) : null; } catch { Mu = null; }
        const phiMn = r.phiMn / 1e6;
        const sf = Mu != null && Math.abs(Mu) > 1e-9 ? phiMn / Math.abs(Mu) : null;
        rows.push({
            title: pos.title, label: pos.label, member: pos.member, face: pos.face, s: pos.s, h, d, As: st.As,
            rho: r.rho, rhoMin: r.rhoMin, rhoMax: r.rhoMax, okRho: r.rho >= r.rhoMin && r.rho <= r.rhoMax,
            phiMn, Mu: Mu != null ? Math.abs(Mu) : null, sf, okM: sf == null ? null : sf >= 1,
        });
    }
    return rows;
}

/** 수축·온도 철근비 (슬래브), 벽체 수평철근비 */
export function shrinkRatio(fy, kind = 'slab', dia = 'D16') {
    if (kind === 'wall') return fy >= 400 && (+String(dia).replace(/\D/g, '') || 16) <= 16 ? 0.0020 : 0.0025;
    return fy < 400 ? 0.0020 : Math.max(0.0014, 0.0018 * 400 / fy);
}

/**
 * 수평철근 설계검토 (설계조건 ▸ 철근비검토 의 항목을 따른다).
 * positions: checkPositions 결과 (member/face/s 포함)
 * horzAt(member, face, s) → As (mm²/m, 해당 면), face 가 null 이면 양면 합
 * opts: { ratio (배력 비율, 기본 0.2), dia, layout, mainReq(pos) → 필요 주철근량 (mm²/m, 배력철근 기준철근 '필요철근' 용) }
 * 반환 행: { title, label, req1, use1, ok1, req2, use2, ok2, basis1, basis2 }
 *   ① 단면적비 (슬래브 ≤ 1800 mm²/m [콘.설 5.7.2]), 벽체 0.0015hs
 *   ② 해당 면: 주철근의 20%, 도.설 4.7.5.7(2) 배력철근비 (슬래브 하면), 300 mm²/m 이상
 */
export function horzCheck(p, c, bi, horzAt, opts = {}) {
    const lay = opts.layout || mainBarLayout(p, c, bi, {});
    const { fy } = materials(p);
    const ratio2 = opts.ratio ?? 0.2;
    const d = getDesign(p);
    const R = d.ratio || {};
    const crit = (d.opt && d.opt.horzCrit) || '연단';
    const parallel = (d.opt && d.opt.traffic) === '암거주철근에 평행';
    const g = lay.g;
    const cellsTop = g.kind === 'DOUBLE' ? g.cells.filter(cc => cc.floor === 1) : g.cells;
    const spanM = Math.max(...cellsTop.map(cc => cc.B || 0), 1) / 1000;
    const out = [];
    for (const pos0 of checkPositions(g, { midWalls: true })) {
        const h = memberThickness(g, pos0.member);
        const kind = pos0.member === 'left' || pos0.member === 'right' || /^mid(U)?:/.test(pos0.member) ? 'wall' : 'slab';
        // 위험단면 위치: 지점부(연단)를 d 또는 d/2 만큼 안쪽으로
        let pos = pos0;
        if (crit !== '연단' && !/중앙/.test(pos0.label)) {
            const st0 = steelAt(lay, pos0.member, pos0.face, pos0.s);
            const dd = h - (st0.cover || 80);
            const off = /d\/2/.test(crit) ? dd / 2 : dd;
            // 벽체: 상부(s=0) 는 아래로 +, 하부는 위로 −. 슬래브: '좌측' +, '우측' −, 중간지점은 주철근량이 작은 쪽
            let s = pos0.s;
            if (kind === 'wall') s = pos0.s + (pos0.s <= 1e-6 ? off : -off);
            else if (/좌측/.test(pos0.label)) s = pos0.s + off;
            else if (/우측/.test(pos0.label)) s = pos0.s - off;
            else {
                const a = steelAt(lay, pos0.member, pos0.face, pos0.s - off).As, b = steelAt(lay, pos0.member, pos0.face, pos0.s + off).As;
                s = a <= b ? pos0.s - off : pos0.s + off;
            }
            pos = { ...pos0, s };
        }
        // ① 단면적비 (양면 합)
        const b1 = [];
        let req1 = 0;
        const areaOn = kind === 'wall' ? R.wallArea !== false : R.slabArea !== false;
        const lsdM = d.env.method === '한계상태설계법';
        if (areaOn && lsdM) {
            // KDS 24 14 21 4.6.15 (ACulvert): 상부슬래브 As ≥ 0.75Ag/fy, 하부슬래브·벽체 ΣAb ≥ 0.0015Ag (s ≤ 300)
            if (pos0.member === 'top' || pos0.member === 'middle') { req1 = 0.75 * 1000 * h / fy; b1.push('0.75Ag/fy'); }
            else { req1 = 0.0015 * 1000 * h; b1.push('0.0015Ag'); }
        } else if (areaOn) {
            let a = shrinkRatio(fy, kind, opts.dia) * 1000 * h;
            if (kind === 'slab' && a > 1800) { a = 1800; b1.push('단면적비 (≤1800)'); } else b1.push('단면적비');
            req1 = a;
        }
        if (kind === 'wall' && R.wall0015 !== false && !lsdM) {
            const a = 0.0015 * 1000 * h;
            if (a > req1) { req1 = a; b1.push('0.0015hs'); }
        }
        const both = horzAt(pos.member, null, pos.s);
        // ② 해당 면
        const st = steelAt(lay, pos.member, pos.face, pos.s);
        let mainBase = st.As;
        if (d.opt && d.opt.distBase === '필요철근' && opts.mainReq) {
            const rq = opts.mainReq(pos0);
            if (rq != null && isFinite(rq)) mainBase = rq;
        }
        const b2 = [];
        let req2 = 0;
        const main20 = kind === 'wall' ? R.wallMain20 !== false : R.slabMain20 !== false;
        if (main20) { req2 = mainBase * ratio2; b2.push(`주철근 ${Math.round(ratio2 * 100)}%`); }
        if (kind === 'slab' && R.slabMain && /중앙/.test(pos.label)) {
            // 도.설 4.7.5.7(2): 정모멘트 구간 배력철근 (주철근 ⟂ 차량 120/√L ≤ 67 %, ∥ 55/√L ≤ 50 %)
            const pc = parallel ? Math.min(55 / Math.sqrt(spanM), 50) : Math.min(120 / Math.sqrt(spanM), 67);
            const a = mainBase * pc / 100;
            if (a > req2) { req2 = a; }
            b2.push(`도.설 ${pc.toFixed(1)}%`);
        }
        const exp300 = kind === 'wall' ? R.wall300 !== false : R.slab300 !== false;
        if (exp300 && req2 < 300) { req2 = 300; b2.push('300mm²'); }
        const use2 = horzAt(pos.member, pos.face, pos.s);
        out.push({
            title: pos.title, label: pos.label + (pos.s !== pos0.s ? ` (${crit})` : ''), member: pos.member, face: pos.face,
            req1, use1: both, ok1: both >= req1 - 1e-6, req2, use2, ok2: use2 >= req2 - 1e-6,
            basis1: b1.join(', ') || '-', basis2: b2.join(', ') || '-', mainBase, h, kind,
        });
    }
    return out;
}

export { barArea };
