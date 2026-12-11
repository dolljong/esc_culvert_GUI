// frame2d.js - 2D Frame 해석 실행 (구조 계산 > 2D Frame 해석)
//
// analyze(p, c, checkIndex) → {
//   cond, kv, model (상시), modelEq (지진시), cases [{key, name, cat, eq, res}], combos [{name, kind, res}],
//   force(name, group, s) → {N, V, M}        name = 케이스 key 또는 조합 이름, s = 부재군 시점에서 거리(m)
//   envelope(kinds, group, s) → { Mmax, Mmin, Vmax, Vmin, Nmax, Nmin, at:{...조합 이름} }
//   stations(group) → [s...] (절점 위치)
// }
// 결과는 입력이 바뀌지 않으면 캐시한다.
//
// 단위: kN, m. 모멘트 부호: 하면(부재 국부 +y 반대면) 인장 +.
//   슬래브(왼→오): + = 하면 인장, 벽(아래→위): + = 우측면 인장.

import { rigidZones } from './rigidZone.js';
import { pileSprings } from './pileFound.js';
import { solve } from './frameSolver.js';
import { buildModel, toSolverLoad, groupPath, locate } from './frameModel.js';
import { loadCases } from './loads.js';
import { combos as comboList } from './combos.js';
import { getDesign } from './design.js';
import { checkCondition, getChecks } from './loadHelpers.js';
import { deformationModulus } from './bearing.js';
import { isMoving } from './movingLoad.js';
import { skewSection, skewFactor } from './sectionGeom.js';

const cache = new Map();

/** 기초 지반의 N 값 (검토단면 보링 → 기초 하면 위치 지층) */
/** 기초 하면 위치의 지층 (없으면 null) */
function baseLayer(cond) {
    const b = cond.row && cond.row.boring;
    if (b && b.layers && b.layers.length) {
        const depth = (+b.topEl || cond.groundEl) - cond.botEl;
        let acc = 0;
        for (const L of b.layers) {
            acc = +L.dH > acc ? +L.dH : acc + (+L.dH || 0);   // dH 누적값 / 두께 모두 허용
            if (acc >= depth - 1e-6) return L;
        }
        return b.layers[b.layers.length - 1];
    }
    return null;
}

function baseN(cond) {
    const L = baseLayer(cond);
    return L ? (+L.N || 10) : 15;
}

/** 연직방향 지반반력계수 보정지수 (설계선택사항 ▸ 연직방향 지반 반력계수) */
export function kvExponent(kvSoil) {
    if (/혼합/.test(kvSoil || '')) return { ex: -3 / 4, txt: '-3/4' };
    if (/점성/.test(kvSoil || '')) return { ex: -1, txt: '-1' };
    if (/사질/.test(kvSoil || '')) return { ex: -1 / 2, txt: '-1/2' };
    return { ex: -3 / 4, txt: '-3/4' };
}

/** 기초부 설정(직접기초)의 Eo 입력: { direct, mult } */
function eoInput(c, bi) {
    const blk = c && c.foundation && c.foundation.blocks && c.foundation.blocks[bi];
    const dr = blk && blk.direct;
    return { direct: dr ? +dr.EoDirect || 0 : 0, mult: dr && +dr.EoMult > 0 ? +dr.EoMult : 2800 };
}

/**
 * 지반반력계수 (상시/지진시) — 해석과 화면(검토위치 ▸ 기초부 설계검토)이 같이 쓴다.
 * kv = kv0·(Bv/0.3)^ex, kv0 = (1/0.3)·α·Eo, Eo = 기초부 설정 직접입력 또는 계수×N (기본 2800·N)
 */
export function subgrade(p, c, cond) {
    const d = getDesign(p);
    const o = d.opt;
    const g = cond.g;
    const B = (g.baseX1 - g.baseX0) / 1000;
    const bl = (c.joints && c.joints[cond.bi + 1]) ? +c.joints[cond.bi + 1].dist : 10;
    const L = o.bvDir === '종방향' ? bl : B;
    const N = baseN(cond);
    const eo = eoInput(c, cond.bi);
    const Eo = deformationModulus(eo.direct, eo.mult, N);
    if (o.kvMode === '사용하지않음') return { mode: 'fixed', N, Eo, B, kv: 0, kvEq: 0, lines: ['지반반력계수 미사용 (하부 고정지점)'] };
    if (o.kvMode === 'Terzaghi 보정식 사용자입력' && +o.kvUser > 0) {
        return { mode: 'user', N, Eo, B, kv: +o.kvUser, kvEq: +o.kvUser * (+o.alphaSeis || 2) / (+o.alphaStatic || 1), lines: [`kv = ${o.kvUser} kN/m³ (사용자입력)`] };
    }
    const aS = +o.alphaStatic || 1, aE = +o.alphaSeis || 2;
    const { ex, txt } = kvExponent(o.kvSoil);
    const Bv = Math.sqrt(Math.max(1e-6, B * L));
    const kv0 = (1 / 0.3) * Eo;
    const kv = aS * kv0 * Math.pow(Bv / 0.3, ex);
    let kvEq = aE * kv0 * Math.pow(Bv / 0.3, ex);
    const eqLines = [];
    if (o.eqKvDyn) {
        // 지진시: 동적 변형계수 Ed = 2(1+ν)·γ/g·Vs², Vs = 비율 × Vo (Vo = 80·N^(1/3), 점성토 계수 × N^(1/3))
        const lay = baseLayer(cond) || {};
        const Nn = Math.max(1, Math.min(50, N));
        const Vo = +lay.vs > 0 ? +lay.vs : (lay.soil === '점성토' ? (+o.clayVs || 100) : 80) * Math.cbrt(Nn);
        const r = +o.eqVsRatio > 0 ? +o.eqVsRatio : 0.5;
        const gam = +lay.gamma || 19, nu = +d.env.nuS || 0.4;
        const Gd = gam / 9.81 * (r * Vo) ** 2, Ed = 2 * (1 + nu) * Gd;
        kvEq = aE * (Ed / 0.3) * Math.pow(Bv / 0.3, ex);
        eqLines.push(
            `지진시 : Vo = ${+lay.vs > 0 ? '입력' : `${lay.soil === '점성토' ? (+o.clayVs || 100) : 80}·N^(1/3)`} = ${Vo.toFixed(1)} m/s, Vs = ${r}·Vo = ${(r * Vo).toFixed(1)} m/s`,
            `   Gd = γ/g·Vs² = ${gam}/9.81 × ${(r * Vo).toFixed(1)}² = ${Gd.toFixed(1)} kN/m², Ed = 2(1+ν)Gd = 2 × (1 + ${nu}) × ${Gd.toFixed(1)} = ${Ed.toFixed(1)} kN/m²`,
            `   kvE = (1/0.3)·α·Ed·(Bv/0.3)^(${txt}) = ${kvEq.toFixed(0)} kN/m³ (α = ${aE})`,
        );
    }
    return {
        mode: 'calc', N, Eo, B, L, Bv, kv, kvEq, ex,
        lines: [
            eo.direct > 0 ? `Eo = ${Eo.toFixed(0)} kN/m² (기초부 설정 직접입력)` : `Eo = ${eo.mult}·N = ${eo.mult} × ${N} = ${Eo.toFixed(0)} kN/m²`,
            `Bv = √(B·L) = √(${B.toFixed(3)} × ${L.toFixed(3)}) = ${Bv.toFixed(3)} m (${o.bvDir})`,
            `kv0 = (1/0.3)·α·Eo  (상시 α=${aS}, 지진시 α=${aE})`,
            o.eqKvDyn ? `kv = kv0·(Bv/0.3)^(${txt}) = ${kv.toFixed(0)} kN/m³ (상시)  [${o.kvSoil}]` : `kv = kv0·(Bv/0.3)^(${txt}) = ${kv.toFixed(0)} kN/m³ (상시), ${kvEq.toFixed(0)} kN/m³ (지진시)  [${o.kvSoil}]`,
            ...eqLines,
        ],
    };
}

function combineLoads(model, cases, factors) {
    const out = { nodal: [], dist: [], point: [], temp: [] };
    for (const [key, f] of Object.entries(factors)) {
        const cs = cases.find(x => x.key === key);
        if (!cs || !f) continue;
        const ld = toSolverLoad(model, cs);
        for (const d of ld.dist) out.dist.push({ ...d, w1: d.w1 * f, w2: d.w2 * f });
        for (const q of ld.point) out.point.push({ ...q, P: q.P * f, m: (q.m || 0) * f });
        for (const t of ld.temp) out.temp.push({ ...t, dT: t.dT * f, dTg: t.dTg * f });
    }
    return out;
}

/** 선형 결과 중첩: parts = [[caseResult, factor]] */
function superpose(parts, m) {
    const n = m.nodes.length * 3;
    const u = new Float64Array(n);
    const springForces = new Array((m.springs || []).length).fill(0);
    for (const [r, f] of parts) {
        for (let i = 0; i < n; i++) u[i] += f * r.res.u[i];
        r.res.springForces.forEach((v, k) => { springForces[k] += f * v; });
    }
    return {
        u, springForces, reactions: [],
        at(mi, x) {
            let N = 0, V = 0, M = 0;
            for (const [r, f] of parts) { const v = r.res.at(mi, x); N += f * v.N; V += f * v.V; M += f * v.M; }
            return { N, V, M };
        },
    };
}

function withSupports(model, sg) {
    if (sg.mode !== 'fixed') return model;
    const bot = [...new Set(model.groups.bottom.flatMap(m => [model.members[m].i, model.members[m].j]))];
    return { ...model, springs: [], supports: bot.map((n, k) => ({ node: n, uy: true, ux: k === 0 })) };
}

export function analyze(p, c, checkIndex = 0, opts = {}) {
    const ch = getChecks(p, c);
    let k = Math.max(0, Math.min(ch.rows.length - 1, checkIndex | 0));
    // opts.block: 해당 블록의 첫 검토단면 사용 (배근 화면)
    if (opts.block != null) {
        const j = ch.rows.findIndex(r => (r.block | 0) === opts.block);
        if (j >= 0) k = j;
    }
    // 해석에 영향을 주는 입력만 키로 사용 (화면 보기 옵션 변경 시 재해석하지 않도록)
    const pickC = (({ type, startSta, joints, zones, offset, section, blockSections, ground, profile, cross, columns, foundType, foundation, cip, checks, loadDef, loadComb, wings }) =>
        ({ type, startSta, joints, zones, offset, section, blockSections, ground, profile, cross, columns, foundType, foundation, cip, checks, loadDef, loadComb, wings }))(c);
    const key = JSON.stringify([p.design, p.alignment.vip, p.alignment.groundLine, pickC, k]);
    if (cache.has(key)) return cache.get(key);
    if (cache.size > 30) cache.clear();

    const cond = checkCondition(p, c, k, 'calc');
    if (cond.cs) c = cond.cs;      // 지하차도: 검토 위치 종단 높이 단면
    const d = getDesign(p);
    // 사각암거 경사지간: 수평 치수를 1/sinθ 배 한 단면으로 해석 (지반반력계수·검토조건은 원래 단면)
    const sk = skewFactor(c, cond.bi, d.opt.skew);
    const c0 = c;
    if (sk.k > 1) {
        c = { ...c, section: skewSection(c.section, sk.k), blockSections: (c.blockSections || []).map(s => skewSection(s, sk.k)) };
    }
    const E = (+d.env.Ec || 26986) * 1000;
    const sg = subgrade(p, c0, cond);
    const gap = (+d.opt.springGap || 500) / 1000;
    const wallGap = (+d.opt.wallSpringGap || 500) / 1000;
    const cases = loadCases(p, c, k);
    const seisCase = cases.find(cs => cs.seis && cs.seis.method === '응답변위법');
    // 이동하중은 위치별 결과를 중첩하므로 상시 지반은 선형 Spring 으로 모델링 (매뉴얼: 이동하중 선택시 SPRING)
    const staticMode = isMoving(d) ? 'Spring' : d.opt.soil2dStatic;
    // 강역 (설계선택사항 '강역고려')
    let rigid = null;
    if (d.opt.rigid !== false) { try { rigid = rigidZones(c, cond.bi).zones; } catch { rigid = null; } }
    // 말뚝기초 블록: 말뚝 스프링 (설계선택사항 pileSpring 이 false 이면 지반 스프링)
    let ps = null;
    if (d.opt.pileSpring !== false) { try { ps = pileSprings(p, c0, cond.bi); } catch (e) { ps = null; } }
    if (ps && sk.k > 1) ps = { ...ps, lines: ps.lines.map(q => ({ ...q, x: q.x * sk.k })) };
    const pilesN = ps ? ps.lines.map(q => ({ x: q.x, kv: q.kv, kh: q.khN })) : null;
    const pilesE = ps ? ps.lines.map(q => ({ x: q.x, kv: q.kv, kh: q.khE })) : null;
    const sgP = ps ? { ...sg, mode: 'pile' } : sg;
    const model = withSupports(buildModel(c, cond.bi, { E, springGap: gap, wallGap, kv: sg.kv, springMode: staticMode, nlFix: d.opt.nlFix, rigid, piles: pilesN }), sgP);
    const modelEq = withSupports(buildModel(c, cond.bi, {
        E, springGap: gap, wallGap, kv: sg.kvEq || sg.kv, springMode: d.opt.soil2dSeis, nlFix: d.opt.nlFix, rigid, piles: pilesE,
        wallKh: seisCase ? seisCase.seis.kh : 0,
        shearLambda: seisCase && d.opt.eqShearSpring ? (+d.opt.eqLambda || 1 / 3) : 0,
        // 상부슬래브 연직 스프링: 슬래브 위에 흙이 있을 때만 (토피 ≤ 0 이면 없음 — 당진 수문#2 MIDAS 지진 모델)
        topSpring: !!(seisCase && d.opt.eqTopSpring && cond.cover > 0),
    }), sgP);

    // 이동하중: 위치(variant)마다 하중경우를 만든다 (key = 'LIVEMV#3'). 원래 key 는 첫 위치 결과.
    const solveCases = [];
    for (const cs of cases) {
        solveCases.push(cs);
        if (cs.moving) cs.moving.forEach((v, j) => solveCases.push({ ...cs, key: `${cs.key}#${j}`, name: `${cs.name} ${v.name}`, items: v.items, moving: null, variantOf: cs.key }));
    }
    const caseRes = [];
    for (const cs of solveCases) {
        const eq = cs.cat === '지진하중';
        const m = eq ? modelEq : model;
        let res = null, error = null;
        try { res = solve(m, toSolverLoad(m, cs)); } catch (e) { error = e.message; }
        caseRes.push({ key: cs.key, name: cs.name, cat: cs.cat, eq, lc: cs, res, error, model: m, variantOf: cs.variantOf || null });
    }
    const movingKeys = cases.filter(cs => cs.moving).map(cs => ({ key: cs.key, n: cs.moving.length, names: cs.moving.map(v => v.name) }));
    const cbs = comboList(p, c, k);
    const comboRes = [];
    const altRes = new Map();
    const runCombo = (cb) => {
        const eq = cb.kind === 'eqCollapse' || cb.kind === 'eqFunction';
        const m = eq ? modelEq : model;
        let res = null, error = null;
        const linear = !(m.springs || []).some(sp => sp.compressionOnly);
        if (linear) {
            // 선형 모델: 하중경우 결과를 계수로 중첩 (조합마다 다시 풀지 않는다)
            // 다른 모델(상시/지진시)로 푼 하중경우는 이 모델로 다시 푼다 (지진시 조합의 고정하중 등)
            const onModel = (r) => {
                if (!r || r.model === m) return r;
                const kk = r.key + '@' + (m === modelEq ? 'eq' : 'n');
                if (!altRes.has(kk)) {
                    const cs = solveCases.find(x => x.key === r.key);
                    let res2 = null, err2 = null;
                    try { res2 = solve(m, toSolverLoad(m, cs)); } catch (e) { err2 = e.message; }
                    altRes.set(kk, { ...r, res: res2, error: err2, model: m });
                }
                return altRes.get(kk);
            };
            const parts = Object.entries(cb.factors).map(([key, f]) => [onModel(caseRes.find(x => x.key === key)), f]).filter(([r, f]) => r && r.res && f);
            const bad = Object.keys(cb.factors).find(key => { const r = caseRes.find(x => x.key === key); return r && r.error; });
            if (bad) error = caseRes.find(x => x.key === bad).error;
            else res = superpose(parts, m);
        } else {
            try { res = solve(m, combineLoads(m, solveCases, cb.factors)); } catch (e) { error = e.message; }
        }
        comboRes.push({ ...cb, eq, res, error, model: m });
    };
    for (const cb of cbs) {
        const mv = movingKeys.find(x => cb.factors[x.key]);
        if (!mv) { runCombo(cb); continue; }
        // 이동하중이 들어간 조합 → 위치마다 하나씩 (이름 UL02-05), 포락은 envelope 가 한다
        for (let j = 0; j < mv.n; j++) {
            const factors = { ...cb.factors };
            const f = factors[mv.key];
            delete factors[mv.key];
            factors[`${mv.key}#${j}`] = f;
            runCombo({ ...cb, name: `${cb.name}-${String(j + 1).padStart(2, '0')}`, baseName: cb.name, movingPos: mv.names[j], factors });
        }
    }

    const find = (name) => caseRes.find(x => x.key === name) || comboRes.find(x => x.name === name);

    const gname = (g) => (g === 'mid' ? 'middle' : g);

    function force(name, group, s) {
        group = gname(group);
        const r = find(name);
        if (!r || !r.res) return { N: 0, V: 0, M: 0 };
        const loc = locate(r.model, group, s);
        if (!loc) return { N: 0, V: 0, M: 0 };
        return r.res.at(loc.m, loc.x);
    }

    function envelope(kinds, group, s) {
        // 호출 형식 2: envelope(group, s, { state: '평상시'|'지진시' })
        if (typeof kinds === 'string' && !Array.isArray(kinds)) {
            const o = (typeof s === 'object' ? s : group && typeof group === 'object' ? group : {}) || {};
            const gx = kinds, sx = typeof group === 'number' ? group : s;
            const eq = o.state === '지진시' || o.seismic;
            return envelope(eq ? ['eqCollapse', 'eqFunction'] : ['factored', 'factoredEcc'], gx, sx);
        }
        group = gname(group);
        const list = comboRes.filter(x => !kinds || kinds.includes(x.kind));
        const out = { Mmax: -Infinity, Mmin: Infinity, Vmax: -Infinity, Vmin: Infinity, Nmax: -Infinity, Nmin: Infinity, at: {} };
        for (const cb of list) {
            const f = force(cb.name, group, s);
            const upd = (key, v, cmp) => { if (cmp(v, out[key])) { out[key] = v; out.at[key] = cb.name; out.at[key + 'N'] = f.N; out.at[key + 'M'] = f.M; } };
            upd('Mmax', f.M, (a, b) => a > b); upd('Mmin', f.M, (a, b) => a < b);
            upd('Vmax', f.V, (a, b) => a > b); upd('Vmin', f.V, (a, b) => a < b);
            upd('Nmax', f.N, (a, b) => a > b); upd('Nmin', f.N, (a, b) => a < b);
        }
        return out;
    }

    function stations(group) {
        const pth = groupPath(model, group);
        const out = [0];
        for (const sgm of pth.segs) out.push(sgm.s1);
        return out;
    }

    if (model.fm) model.fm.skew = sk.k;
    if (modelEq.fm) modelEq.fm.skew = sk.k;
    const result = { cond, kv: sg, piles: ps, design: d, skew: sk, model, modelEq, cases: caseRes, combos: comboRes, force, envelope, stations, groupPath: (gname) => groupPath(model, gname), checkIndex: k };
    cache.set(key, result);
    return result;
}

export function clearCache() { cache.clear(); }
