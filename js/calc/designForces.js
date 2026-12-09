// designForces.js - 단면검토 위치와 설계단면력 (구조 계산 > 단면 검토 위치 설정, 매뉴얼 4.8)
//
// c.secCheck = {
//   wallShear: '연단' | '슬래브연단에서 d위치' | '슬래브연단에서 d/2위치',
//   slabShear: '연단' | '벽체 연단에서 d위치' | '벽체 연단에서 d/2위치',
//   custom: { [checkIndex]: { [group]: [col...] } }       사용자 수정/추가 열 (없으면 기본값)
// }
// col = { label, span, s (m, 부재군 시점에서), model: '자동'|'상시'|'지진(기능)'|'지진(붕괴)',
//         faceA: bool, faceB: bool,               모멘트 검토면 (슬래브: A=상면 B=하면, 벽: A=외측 B=내측, 중간벽: A=좌측 B=우측)
//         sV (m), modelV, faceV: 'A'|'B' }
// 3D Plate 결과 적용 (P4-1): c.plate3d.apply = 'Center'|'평균'|'최대' 이고 이 검토단면의 .anl 을 읽었으면
//   M·Ms·V 를 판 결과(Mxx·Vxx)로 바꾼다 — 축력·조합 이름은 2D 값 유지, col.frame 에 2D 값, col.plate 에 방식.
//
// designForces(p, c, k) → { r (analyze 결과), groups: [{ id, label, faces:[nameA,nameB], cols: [{...col, M:{A,B}, Ms:{A,B}, N, V, ...}] }] }

import { analyze } from './frame2d.js';
import { getDesign } from './design.js';
import { getChecks } from './loadHelpers.js';
import { getPlateResult, plateSectionForces, envelopeLoads } from './plateMct.js';

/** 단부(우각부) 휨 검토 위치: 부재 연단 | 절점 (골조 교점 — ACulvert) */
export const MOMENT_AT_OPTS = ['부재 연단', '절점 (골조 교점)'];
export const WALL_SHEAR_OPTS = ['연단', '슬래브연단에서 d위치', '슬래브연단에서 d/2위치'];
export const SLAB_SHEAR_OPTS = ['연단', '벽체 연단에서 d위치', '벽체 연단에서 d/2위치'];
export const MODEL_OPTS = ['자동', '상시', '지진(기능)', '지진(붕괴)'];

const COVER_D = 0.08;   // 유효깊이 산정용 기본 피복+철근반경 (m) — 배근 입력이 있으면 그 값 사용

export function groupInfo(r, id) {
    const fm = r.model.fm;
    const g = fm.groups.find(x => x.id === id);
    const label = g ? g.label : id;
    const isSlab = g && g.kind === 'slab';
    const faces = isSlab ? ['상면', '하면'] : (id === 'left' || id === 'right') ? ['외측', '내측'] : ['좌측', '우측'];
    return { g, label, isSlab, faces };
}

/** 모멘트 부호 → 인장면 (A 면이 인장이면 'A') */
function tensionFace(id, M) {
    // 슬래브(왼→오): M>0 하면 인장 = B. 좌측벽(아래→위): M>0 = 오른쪽 = 내측 = B. 우측벽: M>0 = 오른쪽 = 외측 = A.
    if (id === 'right') return M > 0 ? 'A' : 'B';
    return M > 0 ? 'B' : 'A';
}

function defaultCols(r, id, d) {
    const fm = r.model.fm;
    const { g, isSlab } = groupInfo(r, id);
    const cols = [];
    const ws = r.model.geom.walls.filter(w => w.floor !== 2);
    if (isSlab) {
        const xs = fm.xs;
        const t = g.t;
        const dd = t - COVER_D;
        const shOff = /d\/2/.test(d.slabShear) ? dd / 2 : /d위치/.test(d.slabShear) ? dd : 0;
        for (let i = 0; i < xs.length - 1; i++) {
            const tl = (ws[i] ? ws[i].t : 0) / 2000, tr = (ws[i + 1] ? ws[i + 1].t : 0) / 2000;
            const fl = xs[i] + tl, fr = xs[i + 1] - tr;
            // 단부 휨 검토 위치: 벽체 연단(기본) | 절점(골조 교점 — ACulvert)
            const node = /절점/.test(d.momentAt || '');
            cols.push({ label: '좌측', span: i, s: node ? xs[i] : fl, model: '자동', faceA: true, faceB: false, sV: fl + shOff, modelV: '자동', faceV: 'A' });
            cols.push({ label: '중앙부', span: i, s: (xs[i] + xs[i + 1]) / 2, model: '자동', faceA: false, faceB: true, sV: (xs[i] + xs[i + 1]) / 2, modelV: '자동', faceV: 'A' });
            cols.push({ label: '우측', span: i, s: node ? xs[i + 1] : fr, model: '자동', faceA: true, faceB: false, sV: fr - shOff, modelV: '자동', faceV: 'A' });
        }
    } else {
        const L = g.L;
        const slabs = fm.groups.filter(x => x.kind === 'slab');
        const bot = slabs.find(x => x.id === 'bottom');
        const top = slabs.find(x => x.id === 'top');
        const fb = (bot ? bot.t / 2 : 0) - g.y0 + g.y0;   // 하부슬래브 상면 (부재군 좌표)
        const ft = top ? L - top.t / 2 : L;
        const dd = g.t - COVER_D;
        const shOff = /d\/2/.test(d.wallShear) ? dd / 2 : /d위치/.test(d.wallShear) ? dd : 0;
        const startFace = id.startsWith('midU') ? (slabs.find(x => x.id === 'middle') || { t: 0 }).t / 2 : fb;
        const node = /절점/.test(d.momentAt || '');
        cols.push({ label: '하단', span: 0, s: node ? 0 : startFace, model: '자동', faceA: true, faceB: true, sV: startFace + shOff, modelV: '자동', faceV: 'A' });
        cols.push({ label: '중앙부', span: 0, s: (startFace + ft) / 2, model: '자동', faceA: false, faceB: true, sV: (startFace + ft) / 2, modelV: '자동', faceV: 'A' });
        if (r.model.geom.kind !== 'U' || id.startsWith('mid')) cols.push({ label: '상단', span: 0, s: node ? L : ft, model: '자동', faceA: true, faceB: true, sV: ft - shOff, modelV: '자동', faceV: 'A' });
    }
    return cols;
}

const KINDS = {
    상시: ['factored', 'factoredEcc'],
    '지진(기능)': ['eqFunction'],
    '지진(붕괴)': ['eqCollapse'],
};

function governing(r, id, s, model) {
    const models = model === '자동' ? Object.keys(KINDS) : [model];
    let best = null;
    for (const m of models) {
        const kinds = KINDS[m].filter(k => r.combos.some(x => x.kind === k));
        if (!kinds.length) continue;
        const e = r.envelope(kinds, id, s);
        if (!isFinite(e.Mmax)) continue;
        const cand = { model: m, e };
        if (!best) best = cand;
        else {
            const sc = (x) => Math.max(Math.abs(x.e.Mmax), Math.abs(x.e.Mmin));
            if (sc(cand) > sc(best)) best = cand;
        }
    }
    return best;
}

function governingV(r, id, s, model) {
    const models = model === '자동' ? Object.keys(KINDS) : [model];
    let best = null;
    for (const m of models) {
        const kinds = KINDS[m].filter(k => r.combos.some(x => x.kind === k));
        if (!kinds.length) continue;
        const e = r.envelope(kinds, id, s);
        const v = Math.abs(e.Vmax) >= Math.abs(e.Vmin) ? e.Vmax : e.Vmin;
        if (!best || Math.abs(v) > Math.abs(best.V)) best = { model: m, V: v, N: Math.abs(e.Vmax) >= Math.abs(e.Vmin) ? e.at.VmaxN : e.at.VminN, at: Math.abs(e.Vmax) >= Math.abs(e.Vmin) ? e.at.Vmax : e.at.Vmin };
    }
    return best;
}

export function getSecCheck(c) {
    return { wallShear: '슬래브연단에서 d위치', slabShear: '벽체 연단에서 d위치', momentAt: '부재 연단', custom: {}, ...(c.secCheck || {}) };
}

/**
 * 전체 암거 일괄 해석 (P4-7): 암거·검토단면마다 2D 해석을 돌려 최대 단면력을 모은다.
 * 반환: [{ ci, culvert, k, name, ok, error, M (|M| 최대 kN·m), Mat, V (|V| 최대 kN), Vat, combos }]
 */
export function analyzeAll(p) {
    const out = [];
    (p.culverts || []).forEach((c, ci) => {
        let n = 1;
        try { n = Math.max(1, (getChecks(p, c).rows || []).length); } catch { n = 1; }
        for (let k = 0; k < n; k++) {
            const row = { ci, culvert: c.name || `암거${ci + 1}`, k, name: '', ok: false, error: '', M: 0, Mat: '', V: 0, Vat: '', combos: 0 };
            try {
                const df = designForces(p, c, k);
                row.name = (df.r.cond && df.r.cond.name) || String(k + 1);
                row.combos = df.r.combos.length;
                for (const g of df.groups) for (const col of g.cols) {
                    const m = Math.max(Math.abs(col.M.A), Math.abs(col.M.B));
                    if (m > row.M) { row.M = m; row.Mat = `${g.label} ${col.label || ''}`.trim(); }
                    if (Math.abs(col.V) > row.V) { row.V = Math.abs(col.V); row.Vat = `${g.label} ${col.label || ''}`.trim(); }
                }
                row.ok = true;
            } catch (e) { row.error = e.message; }
            out.push(row);
        }
    });
    return out;
}

/** 단면검토에 쓸 3D Plate 결과 { mode, res, mesh, name } | null */
export function plateApplied(p, c, k) {
    const mode = c && c.plate3d && c.plate3d.apply;
    if (!mode || mode === '사용 안 함') return null;
    const R = getPlateResult((p.culverts || []).indexOf(c), k);
    return R && R.res && R.mesh ? { mode, ...R } : null;
}

/**
 * 판 결과로 검토 열의 M·Ms·V 를 바꾼다.
 * 판 Mxx 의 부호(국부 z 방향)는 2D 해석과 다를 수 있어, 부재군마다 2D 모멘트와 같은 쪽이 되도록 부호를 맞춘다 (Σ 판·2D 의 부호).
 */
function applyPlate(pl, id, cols, r, svc) {
    const raw = cols.map(col => {
        const by = {};
        const models = (col.model || '자동') === '자동' ? Object.keys(KINDS) : [col.model];
        for (const mdl of models) {
            const kinds = KINDS[mdl].filter(k2 => r.combos.some(x => x.kind === k2));
            const lds = kinds.length ? envelopeLoads(pl.res, kinds) : [];
            if (!lds.length) continue;
            const f = plateSectionForces(pl.res, pl.mesh, id, col.s, lds, pl.mode);
            const fv = plateSectionForces(pl.res, pl.mesh, id, col.sV ?? col.s, lds, pl.mode);
            if (f) by[mdl] = { ...f, Vv: fv ? fv.V : f.V };
        }
        const ls = envelopeLoads(pl.res, svc);
        return { by, svc: ls.length ? plateSectionForces(pl.res, pl.mesh, id, col.s, ls, pl.mode) : null };
    });
    // 부호 맞춤
    let dot = 0;
    cols.forEach((col, i) => {
        const fr = Math.abs(col.M.A) >= Math.abs(col.M.B) ? col.M.A : col.M.B;
        for (const f of Object.values(raw[i].by)) dot += (Math.abs(f.Mmax) >= Math.abs(f.Mmin) ? f.Mmax : f.Mmin) * fr;
    });
    const sg = dot < 0 ? -1 : 1;
    cols.forEach((col, i) => {
        const q = raw[i];
        if (!Object.keys(q.by).length) return;
        col.frame = { M: { ...col.M }, Ms: { ...col.Ms }, V: col.V };
        col.plate = pl.mode;
        const M = { A: 0, B: 0 }, modelOf = { A: col.modelOf.A, B: col.modelOf.B };
        let V = 0, mv = col.govModelV;
        for (const [mdl, f] of Object.entries(q.by)) {
            for (const v of [sg * f.Mmax, sg * f.Mmin]) {
                if (!isFinite(v) || Math.abs(v) < 1e-9) continue;
                const fc = tensionFace(id, v);
                if (Math.abs(v) > Math.abs(M[fc])) { M[fc] = v; modelOf[fc] = mdl; }
            }
            if (f.Vv > V) { V = f.Vv; mv = mdl; }
        }
        col.M = M; col.modelOf = modelOf;
        col.govModel = Math.abs(M.A) >= Math.abs(M.B) ? modelOf.A : modelOf.B;
        col.V = (col.frame.V < 0 ? -1 : 1) * V; col.govModelV = mv;
        if (q.svc) {
            const Ms = { A: 0, B: 0 };
            for (const v of [sg * q.svc.Mmax, sg * q.svc.Mmin]) {
                if (!isFinite(v) || Math.abs(v) < 1e-9) continue;
                const fc = tensionFace(id, v);
                if (Math.abs(v) > Math.abs(Ms[fc])) Ms[fc] = v;
            }
            col.Ms = Ms;
        }
    });
}

export function designForces(p, c, k = 0) {
    const r = analyze(p, c, k);
    const sc = getSecCheck(c);
    const groups = [];
    const order = ['top', 'bottom', 'middle', 'left', 'right'];
    const ids = Object.keys(r.model.groups).sort((a, b) => {
        const ia = order.indexOf(a), ib = order.indexOf(b);
        return (ia < 0 ? 10 : ia) - (ib < 0 ? 10 : ib) || a.localeCompare(b);
    });
    const svc = r.combos.some(x => x.kind === 'service') ? ['service'] : ['factored'];
    const svc5 = r.combos.some(x => x.kind === 'serviceV') ? ['serviceV'] : null;   // 한계상태: 사용한계상태Ⅴ
    const plate = plateApplied(p, c, k);
    for (const id of ids) {
        const info = groupInfo(r, id);
        const custom = sc.custom && sc.custom[k] && sc.custom[k][id];
        const cols = (custom && custom.length ? custom : defaultCols(r, id, sc)).map(col => {
            // 면별로 해석모델(상시/지진) 중 가장 큰 모멘트를 택한다
            const models = (col.model || '자동') === '자동' ? Object.keys(KINDS) : [col.model];
            const M = { A: 0, B: 0 }, Ms = { A: 0, B: 0 }, Nat = { A: 0, B: 0 }, comb = { A: '', B: '' }, modelOf = { A: '-', B: '-' };
            const byModel = {};   // 단면력 비교표용: 모델별 면 모멘트
            const Vby = {};
            for (const mdl of models) {
                const kinds = KINDS[mdl].filter(k2 => r.combos.some(x => x.kind === k2));
                if (!kinds.length) continue;
                const e = r.envelope(kinds, id, col.s);
                const bm = byModel[mdl] = { A: 0, B: 0 };
                const ev = r.envelope(kinds, id, col.sV ?? col.s);
                Vby[mdl] = Math.max(Math.abs(ev.Vmax || 0), Math.abs(ev.Vmin || 0));
                for (const [v, n, nm] of [[e.Mmax, e.at.MmaxN, e.at.Mmax], [e.Mmin, e.at.MminN, e.at.Mmin]]) {
                    if (!isFinite(v) || Math.abs(v) < 1e-9) continue;
                    const f = tensionFace(id, v);
                    if (Math.abs(v) > Math.abs(bm[f])) bm[f] = v;
                    if (Math.abs(v) > Math.abs(M[f])) { M[f] = v; Nat[f] = n; comb[f] = nm; modelOf[f] = mdl; }
                }
            }
            const gv = { model: Math.abs(M.A) >= Math.abs(M.B) ? modelOf.A : modelOf.B };
            const es = r.envelope(svc, id, col.s);
            for (const v of [es.Mmax, es.Mmin]) {
                if (!isFinite(v)) continue;
                const f = tensionFace(id, v);
                if (Math.abs(v) > Math.abs(Ms[f])) Ms[f] = v;
            }
            const Ms5 = { A: 0, B: 0 };
            if (svc5) {
                const e5 = r.envelope(svc5, id, col.s);
                for (const v of [e5.Mmax, e5.Mmin]) {
                    if (!isFinite(v)) continue;
                    const f = tensionFace(id, v);
                    if (Math.abs(v) > Math.abs(Ms5[f])) Ms5[f] = v;
                }
                // 균열 판정 모멘트 = 사용Ⅰ·Ⅴ 포락 (ACulvert SEENV)
                for (const f of ['A', 'B']) if (Math.abs(Ms5[f]) > Math.abs(Ms[f])) Ms[f] = Ms5[f];
            }
            const gV = governingV(r, id, col.sV ?? col.s, col.modelV || '자동');
            return {
                ...col,
                govModel: gv.model, modelOf, byModel, Vby,
                M, Ms, Ms5, N: Nat, comb,
                V: gV ? gV.V : 0, NV: gV ? gV.N : 0, combV: gV ? gV.at : '', govModelV: gV ? gV.model : '-',
            };
        });
        if (plate) applyPlate(plate, id, cols, r, svc);
        groups.push({ id, label: info.label, faces: info.faces, isSlab: info.isSlab, t: info.g ? info.g.t : 0, L: info.g ? info.g.L : 0, cols });
    }
    return { r, groups, sc, design: getDesign(p), plate: plate ? { mode: plate.mode, name: plate.name } : null };
}
