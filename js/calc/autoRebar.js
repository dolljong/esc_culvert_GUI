// autoRebar.js - 단면검토 N.G 위치 주철근 자동 보강
//
// autoMainRebar(p, c, k, opts) — 검토단면 k 의 단면검토(계산서 '단면검토'와 같은 memberResults)에서
// 휨·최소/최대 철근비·균열이 N.G 인 위치의 주철근 조각 직경을 한 단계씩 키운다 (1·2 Cycle 직구간, 해당 단).
// 직경이 opts.maxDia 에 닿으면 그 위치는 남긴다. 전단 N.G 는 주철근으로 고치지 않는다 (전단철근·단면).
// 전단은 강도는 충분한데 전단철근 간격이 s,max 를 넘는 경우만 그 부재의 간격을 s,max 이하(50 단위)로 줄인다.
// c 를 직접 고친다 (c.rebar.main, c.rebar.shear). 반환 { changes:[{ member, face, cycle, layer, piece, from, to }], remain:[행], iter }

import { memberResultsFor } from './report.js';
import { getMainFace, steelAt, DIAS, normDia } from './rebar.js';
import { sectionGeom } from './sectionGeom.js';
import { getShearFace } from './shearBars.js';

const isBad = (r) => !r.okM || !r.okRhoMin || !r.okRhoMax || (r.cr && !r.cr.ok);

function setFace(c, bi, cyc, layer, member, face, data) {
    c.rebar = c.rebar || {};
    const m = c.rebar.main = c.rebar.main || {};
    const b = m[bi] = m[bi] || {};
    const cy = b['c' + cyc] = b['c' + cyc] || {};
    const z = cy.straight = cy.straight || {};
    const l = z['L' + layer] = z['L' + layer] || {};
    const mm = l[member] = l[member] || {};
    mm[face] = data;
}

export function autoMainRebar(p, c, k = 0, opts = {}) {
    const maxI = DIAS.indexOf(normDia(opts.maxDia || 'D32'));
    const changes = [];
    let res = memberResultsFor(p, c, k);
    const bi = res.bi;
    const g = sectionGeom(c, bi);
    let iter = 0;
    for (; iter < (opts.maxIter || 20); iter++) {
        const bad = res.rows.filter(isBad);
        if (!bad.length) break;
        const touched = new Set();
        const n0 = changes.length;
        for (const r of bad) {
            const st = steelAt(res.layout, r.mem, r.fk, r.sR);
            for (const b of st.bars) {
                const cyc = b.cycle === 3 ? 1 : b.cycle === 4 ? 2 : b.cycle;
                const key = `${cyc}|${b.layer}|${b.member}|${b.face}|${b.piece}`;
                if (touched.has(key)) continue;
                touched.add(key);
                const d = getMainFace(c, bi, cyc, 'straight', b.layer, b.member, b.face, g);
                const cur = DIAS.indexOf(normDia(d.R[b.piece]));
                if (cur < 0 || cur >= maxI) continue;
                const to = DIAS[cur + 1];
                changes.push({ member: b.member, face: b.face, cycle: cyc, layer: b.layer, piece: b.piece, from: d.R[b.piece], to, at: `${r.member} ${r.pos} ${r.face}` });
                d.R = d.R.slice();
                d.R[b.piece] = to;
                setFace(c, bi, cyc, b.layer, b.member, b.face, d);
            }
        }
        if (changes.length === n0) break;   // 더 키울 수 있는 철근 없음
        res = memberResultsFor(p, c, k, res.df);
    }
    // 전단철근 간격
    const shearChanges = [];
    const done = new Set();
    for (const r of res.rows) {
        const sh = r.shear;
        if (!sh || sh.ok || !sh.okV || sh.okS !== false || !(sh.sMax > 0) || done.has(r.mem)) continue;
        done.add(r.mem);
        const lim = Math.max(50, Math.floor(sh.sMax / 50) * 50);
        const f = getShearFace(c, bi, r.mem, g);
        const segs = f.segs.map((q, i) => (i === 0 ? { ...q } : { ...q, s: Math.min(+q.s || lim, lim) }));
        // 줄인 간격에서 구간 길이를 유지하도록 개수 조정
        f.segs.forEach((q, i) => { if (i > 0 && +q.s > lim) segs[i].n = Math.max(1, Math.round((+q.n || 1) * (+q.s) / lim)); });
        c.rebar = c.rebar || {};
        const S = c.rebar.shear = c.rebar.shear || {};
        const B = S[bi] = S[bi] || {};
        B.faces = B.faces || {};
        B.faces[r.mem] = { segs };
        shearChanges.push({ member: r.mem, at: `${r.member} ${r.pos}`, from: Math.max(...f.segs.slice(1).map(q => +q.s || 0)), to: lim });
    }
    if (shearChanges.length) res = memberResultsFor(p, c, k, res.df);
    return { changes, shearChanges, remain: res.rows.filter(r => isBad(r) || (r.shear && !r.shear.ok)), iter, bi };
}
