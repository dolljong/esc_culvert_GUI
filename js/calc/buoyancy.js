// buoyancy.js - 부력 및 지지력 검토 (구조 계산 > 검토 위치 설정 ▸ [부력 및 지지력 검토], 매뉴얼 4.2.2)
//
// 이전 앱(단일 단면판)의 부력검토를 개선:
//  · 단면 형상은 sectionGeom/concreteArea (헌치·부상방지저판·Box/U/복층 공통) 사용
//  · 지하수위 아래 흙은 포화단위중량(γsub + γw)으로 전체 양압력(γw·hw·B)과 일관되게 산정
//  · 측면마찰력 (지하수위 위/아래 분리), 부상방지턱(저판 날개) 위 흙 하중 포함
//  · 기초 지지력: Hansen 식 허용지지력 vs 최대 지반반력 (구체자중 + 상부하중 + 포장 + 활하중 + 내부하중)

import { getDesign, K0, isLsd } from './design.js';
import { checkCondition, getChecks, paveLoad } from './loadHelpers.js';
import { concreteArea } from './sectionGeom.js';
import { liveSurcharge, movingInfo } from './loads.js';
import { isMoving, movingLive } from './movingLoad.js';
import { culvertLength } from '../core/model.js';
import { foundRowOfBlock } from './foundType.js';
import { ultimateBearing } from './bearing.js';

const f3 = (v) => (Math.round(v * 1000) / 1000).toFixed(3);
const f0 = (v) => Math.round(v).toString();
const RAD = Math.PI / 180;

/** 측면 수평응력 적분 (z0 ~ z1 깊이, 지하수위 zw 위/아래 분리) — 유효응력 기준 */
function sideFriction(K, mu, gt, gsub, q0, z0, z1, zw) {
    // σv'(z) = q0 + γt·min(z,zw) + γsub·max(0, z − zw)
    const sv = (z) => q0 + gt * Math.min(z, zw) + gsub * Math.max(0, z - zw);
    const integ = (a, b) => (b > a ? (sv(a) + sv(b)) / 2 * (b - a) : 0);
    const above = integ(z0, Math.max(z0, Math.min(z1, zw)));
    const below = integ(Math.max(z0, Math.min(z1, zw)), z1);
    return { above: K * mu * above, below: K * mu * below };
}

/**
 * 검토단면 k 의 부력 검토. 반환 { fs, ok, total, U, lines }
 */
export function buoyancyCheck(p, c, k = 0) {
    const d = getDesign(p);
    const cond = checkCondition(p, c, k, 'buoy');
    const g = cond.g;
    const env = d.env, cu = d.culvert;
    const gw = env.gWater;
    const W = g.W / 1000;
    const wing = g.antiFloat ? { w: g.antiFloat.brW / 1000, t: g.antiFloat.t / 1000 } : null;
    const B = W + (wing ? 2 * wing.w : 0);
    const G = cond.groundEl, top = cond.topEl, bot = cond.botEl;
    const zw = cond.gwOn ? Math.max(0, G - cond.gwlEl) : Infinity;
    const lines = [];
    const add = (s = '') => lines.push(s);
    add(`<< 부력검토 >>  ${cond.name} (STA. ${f3(cond.sta)})`);
    add(`지반고 EL.${f3(G)}, 구조물 상단 EL.${f3(top)}, 하단 EL.${f3(bot)}, 지하수위 ${cond.gwOn ? 'EL.' + f3(cond.gwlEl) : '미고려'}`);
    add('');
    const Ac = concreteArea(g) / 1e6;
    const Wc = Ac * env.gRC;
    add(`구체자중 = A × γc = ${Ac.toFixed(4)} m² × ${env.gRC} = ${f3(Wc)} kN/m`);
    // 상부 슬래브 하중 (포장 + 몰탈 + 흙, 지하수위 아래는 포화단위중량)
    const pv = cond.pave, tm = cond.mortar;
    const hs = Math.max(0, cond.cover - pv.t - tm);
    const gsat = cu.gFillSub + gw;
    const dryS = Math.max(0, Math.min(hs, zw - pv.t));
    const wetS = hs - dryS;
    const qTop = pv.q + tm * env.gMortar + cu.gFill * dryS + gsat * wetS;
    const Wtop = g.kind === 'U' ? 0 : qTop * W;
    add(`상부 슬래브에 작용하는 하중 = (포장 ${f3(pv.q)} + 몰탈 ${f3(tm * env.gMortar)} + γt×${f3(dryS)} + γsat×${f3(wetS)}) × ${f3(W)} = ${f3(Wtop)} kN/m`);
    // 부상방지턱 (저판 날개) 위 흙기둥
    let Wwing = 0;
    if (wing) {
        const z = G - (bot + wing.t);
        const dry = Math.max(0, Math.min(z, zw) - pv.t);
        const wet = Math.max(0, z - Math.max(zw, pv.t));
        const q = pv.q + cu.gBack * dry + (cu.gBackSub + gw) * wet;
        Wwing = 2 * q * wing.w;
        add(`부상방지턱에 작용하는 하중 = 2 × (포장 ${f3(pv.q)} + γt×${f3(dry)} + γsat×${f3(wet)}) × ${f3(wing.w)} = ${f3(Wwing)} kN/m`);
    }
    // 측면마찰력
    //  '토피구간만' (ACulvert): 구조물 상단 위 흙(지표 ~ 상단)의 파괴면 마찰만, 구조물 벽체와 뒷채움 사이 마찰은 무시
    //                          [철도설계기준(노반편): 재질간 접촉 불확실성] — F = Ku·γ·D²·tanδ (양측 합이 아닌 1개 파괴면)
    //  '구조물 측면 전체'     : 지표 ~ 구조물 하단(또는 저판 상면) 양측면
    const K = K0(cu.phiBack), mu = Math.tan(cu.phiBack * 2 / 3 * RAD);
    let Fs;
    if ((d.opt.buoyFriction || '토피구간만') === '토피구간만') {
        const zB = Math.max(0, G - top);
        const sf = sideFriction(K, mu, cu.gBack, cu.gBackSub, 0, 0, zB, zw);
        Fs = 2 * (sf.above + sf.below);
        add(`측면마찰력 F = Ku × γ × D² × tanδ (양측, δ = 2/3·Φ, 토피구간 D = ${f3(zB)} m${zw < zB ? ', 지하수위 아래 γsub' : ''})`);
        add(`   = 2 × ${K.toFixed(3)} × ∫γz dz × tan(2/3×${cu.phiBack}°) = ${f3(Fs)} kN/m   (구조물 벽체와 뒷채움 사이 마찰은 무시)`);
    } else {
        const zA = G - top, zB = wing ? G - (bot + wing.t) : G - bot;
        const sf = sideFriction(K, mu, cu.gBack, cu.gBackSub, pv.q, zA, zB, zw);
        Fs = 2 * (sf.above + sf.below);
        add(`측면마찰력 = 2 × K0 × tan(2Φ/3) × ∫σv'dz = ${f3(2 * sf.above)}(지하수위 이상) + ${f3(2 * sf.below)}(지하수위 이하) = ${f3(Fs)} kN/m`);
        add(`   (K0 = ${K.toFixed(3)}, tan(2/3×${cu.phiBack}°) = ${mu.toFixed(3)}, 깊이 ${f3(zA)} ~ ${f3(zB)} m)`);
    }
    // Mass 기초 (설계선택사항 'Mass 기초 부력검토 적용'): 기초형식의 버림/매스콘크리트 (두께 t, 돌출 w) 를 구조물과 일체로 본다
    //   자중 + 돌출부 위 흙을 저항력에, 부력은 매스 하면 기준 (폭 B + 2w)
    let Wmass = 0, Bu = B, botU = bot;
    if (d.opt.massBuoy) {
        let fr = null;
        try { fr = foundRowOfBlock(c, cond.bi | 0); } catch { fr = null; }
        const tm2 = fr ? (+fr.t || 0) / 1000 : 0, wm = fr ? (+fr.w || 0) / 1000 : 0;
        if (tm2 > 0) {
            Bu = B + 2 * wm;
            botU = bot - tm2;
            const gP = +env.gPlain || 23;
            Wmass = Bu * tm2 * gP;
            add(`Mass 기초 자중 = (${f3(B)} + 2×${f3(wm)}) × ${f3(tm2)} × ${gP} = ${f3(Wmass)} kN/m`);
            if (wm > 0) {
                const z = G - bot;
                const dry = Math.max(0, Math.min(z, zw) - pv.t);
                const wet = Math.max(0, z - Math.max(zw, pv.t));
                const q = pv.q + cu.gBack * dry + (cu.gBackSub + gw) * wet;
                const Wl = 2 * q * wm;
                add(`Mass 기초 돌출부 위 흙 = 2 × (포장 ${f3(pv.q)} + γt×${f3(dry)} + γsat×${f3(wet)}) × ${f3(wm)} = ${f3(Wl)} kN/m`);
                Wmass += Wl;
            }
        } else add('Mass 기초 부력검토 적용 : 기초형식에 버림/매스콘크리트 두께가 없어 제외');
    }
    add('='.repeat(64));
    const total = Wc + Wtop + Wwing + Fs + Wmass;
    add(`Total = ${f3(total)} kN/m`);
    const hw = cond.gwOn ? Math.max(0, cond.gwlEl - botU) : 0;
    const U = gw * hw * Bu;
    add(`부력 = γw × hw × B = ${gw} × ${f3(hw)} × ${f3(Bu)} = ${f3(U)} kN/m${botU < bot ? ' (Mass 기초 하면 기준)' : ''}`);
    const req = +d.opt.buoyFS > 0 ? +d.opt.buoyFS : 1.2;
    let fs = Infinity, ok = true, anchor = null;
    if (U > 0) {
        fs = total / U;
        ok = fs >= req;
        add(`☞ 안전률 : ${f3(fs)} ${ok ? '>' : '<'} ${req} =============> ${ok ? 'O.K !' : 'N.G !'}`);
        if (!ok) {
            // 부력방지앵커 소요량: (ΣW + T) / U ≥ Fs → T = Fs·U − ΣW, 앵커 극한인발력 Tu ≥ 안전율 × T
            const aFS = +d.opt.anchorFS > 0 ? +d.opt.anchorFS : 1.2;
            const T = req * U - total;
            anchor = { T, fs: aFS, Tu: aFS * T };
            add('');
            add('<< 부력방지앵커 소요 인발력 >>');
            add(`T = Fs × U − ΣW = ${req} × ${f3(U)} − ${f3(total)} = ${f3(T)} kN/m (암거 연장 1 m 당)`);
            add(`앵커 안전율 ${aFS} → 소요 극한인발력 Tu = ${aFS} × ${f3(T)} = ${f3(aFS * T)} kN/m`);
            add('   (앵커 1 본의 극한인발력 Tu1 에 대해 1 m 당 앵커 수 n ≥ Tu / Tu1 로 배치)');
        }
    } else add('☞ 지하수위가 구조물 하단보다 낮아 부력이 발생하지 않음 =====> O.K !');
    return { fs, ok, total, U, hw, Bu, Wc, Wtop, Wwing, Fs, Wmass, anchor, lines };
}

/** Hansen 지지력계수 */
export function hansenFactors(phi) {
    const t = Math.tan(phi * RAD);
    const Nq = Math.exp(Math.PI * t) * Math.tan((45 + phi / 2) * RAD) ** 2;
    const Nc = phi > 0 ? (Nq - 1) / t : 5.14;
    const Ng = 1.5 * (Nq - 1) * t;
    return { Nq, Nc, Ng };
}

/** Terzaghi 지지력계수 (Nγ 는 Coduto 근사) */
export function terzaghiFactors(phi) {
    const r = phi * RAD, t = Math.tan(r);
    const a = Math.exp((0.75 * Math.PI - r / 2) * t);
    const Nq = a * a / (2 * Math.cos((45 + phi / 2) * RAD) ** 2);
    const Nc = phi > 0 ? (Nq - 1) / t : 5.7;
    const Ng = 2 * (Nq + 1) * t / (1 + 0.4 * Math.sin(4 * r));
    return { Nq, Nc, Ng };
}

/**
 * 검토단면 k 의 기초 지지력 검토. 반환 { qa, qmax, ok, lines }
 */
export function bearingCheck(p, c, k = 0) {
    const d = getDesign(p);
    const cond = checkCondition(p, c, k, 'calc');
    const g = cond.g;
    const env = d.env, cu = d.culvert;
    const W = g.W / 1000;
    const wing = g.antiFloat ? g.antiFloat.brW / 1000 : 0;
    const B = W + 2 * wing;
    const lines = [];
    const add = (s = '') => lines.push(s);
    add(`<< 기초 지지력 검토 >>  ${cond.name}`);
    {
        const fb0 = ((c.foundation || {}).blocks || [])[cond.bi | 0];
        const m0 = fb0 && fb0.direct && fb0.direct.method;
        add(`기초지반 허용 지지력 산정식 : ${m0 ? `${m0} (기초부 설정)` : d.opt.bearingMethod === 'Terzaghi' ? 'Terzaghi 식 (형상계수 적용)' : 'Hansen 식'} 사용`);
    }
    add('');
    const items = [];
    const Wc = concreteArea(g) / 1e6 * env.gRC;
    items.push(['구체 자중', Wc / B, 'DC']);
    const pv = cond.pave, tm = cond.mortar;
    const hs = Math.max(0, cond.cover - pv.t - tm);
    if (g.kind !== 'U') {
        if (isLsd(d)) {
            // 한계상태: 포장·방수(DW) 와 흙(EV) 을 나눈다 (ACulvert, 할증 α 없음)
            if (pv.q > 0 || tm > 0) items.push([`${pv.label || '포장'}·방수`, (pv.q + tm * env.gMortar) * W / B, 'DW']);
            items.push(['상재하중 (흙)', cu.gFill * hs * W / B, 'EV']);
        } else {
            items.push(['상부연직하중', (cu.gFill * hs + tm * env.gMortar) * W / B, 'EV']);
            if (pv.q > 0) items.push([pv.label || '포장', pv.q * W / B, 'DW']);
        }
        if (isMoving(d)) {
            // 이동하중: DB (후축 2개) 와 DL (등분포 + Ps) 중 큰 값 (ACulvert 기초 지지력 검토)
            const Lf = (g.W - ((g.WL || 0) + (g.WR || 0)) / 2) / 1000;
            const mv = movingLive(d, movingInfo(c, g, Lf, (g.WL || 0) / 2000, (g.WR || 0) / 2000));
            for (const s of mv.bearing.lines) add(`  ${s}`);
            items.push(['도로 노면 활하중 (이동하중)', mv.bearing.q * W / B, 'LL']);
        } else items.push(['도로 노면 활하중', liveSurcharge(d, cond.cover).q * W / B, 'LL']);
    }
    if (g.kind === 'U' && g.sec && g.sec.cover && g.sec.cover.use && +g.sec.cover.load > 0) items.push(['덮개 하중 (양 측벽)', 2 * +g.sec.cover.load / B, 'DC']);
    const inn = (cond.row && cond.row.inner) || {};
    const inner = g.cells.reduce((s, cc) => s + cc.B / 1000, 0);
    if (inn.dead && inn.dead.on) items.push(['암거 내부 고정하중', (+inn.dead.q || 0) * (isLsd(d) ? 1 : inner / B), 'DW']);
    if (inn.live && inn.live.on) {
        const lv = inn.live;
        const t = (+lv.t || 0) / 1000, LT = g.LT / 1000;
        let q;
        if (lv.kind === '철도하중') {
            const bw = (+lv.B + 2 * (+lv.D + +lv.H)) / 1000 + 2 * LT, aw = (+lv.B1 + 2 * (+lv.D + +lv.H)) / 1000 + 2 * LT;
            q = (+lv.Pr || 0) / (bw * aw);
        } else {
            const bw = (+lv.b || 0) / 1000 + 2 * (t + LT), aw = (+lv.a || 0) / 1000 + 2 * (t + LT);
            q = (+lv.P || 0) * (isLsd(d) ? 1 : 1.3) / (bw * aw);   // 한계상태: 충격 없음 (ACulvert)
        }
        items.push(['암거 내부 활하중', q, 'LL']);
    }
    if (inn.water && inn.water.on) items.push(['암거 내부 수압', env.gWater * (+inn.water.h || 0) * inner / B, 'WA']);
    for (const [n, v, cat] of items) add(`* ${n}${isLsd(d) ? ` (${cat})` : ''} = ${f3(v)} kN/m²`);
    if (isLsd(d)) return bearingLsd(d, cond, B, items, lines);
    const qmax = items.reduce((s, x) => s + x[1], 0);
    // 기초지반 (기초 하면 위치의 지층)
    const bo = (cond.row && cond.row.boring) || { layers: [] };
    const zBase = cond.groundEl - cond.botEl;
    let lay = null, acc = 0;
    for (const l of bo.layers || []) { if (zBase <= (+l.dH || 0) + 1e-9) { lay = l; break; } acc = +l.dH; }
    if (!lay) lay = (bo.layers || [])[Math.max(0, (bo.layers || []).length - 1)] || { N: 30, gamma: 19 };
    const N = Math.min(50, +lay.N || 0);
    const phi = Math.min(45, Math.sqrt(15 * N) + 15);
    const sub = cond.gwOn && cond.gwlEl > cond.botEl;
    const gam = (+lay.gamma || 19) - (sub ? env.gWater : 0);
    const Df = Math.max(0, zBase);
    const qOver = gam * Df;
    // 기초부 설정(매뉴얼 2.8)의 직접기초 입력이 있으면 그 산정식·점착력·상한값·사용자 허용지지력을 쓴다
    const fb = ((c.foundation || {}).blocks || [])[cond.bi | 0];
    const dr = fb && fb.direct && (!fb.kind || !/말뚝/.test(fb.kind)) ? fb.direct : null;
    const terz = dr ? /^Terzaghi/.test(dr.method || '') : d.opt.bearingMethod === 'Terzaghi';
    let qu, Nc, eqLines;
    if (dr && !/^Terzaghi/.test(dr.method || '')) {
        let Lc = 0;
        try { Lc = culvertLength(c); } catch { Lc = 0; }
        const u = ultimateBearing({ method: dr.method || 'Hansen 식', B, L: Lc > B ? Lc : B, Df, g1: gam, g2: gam, c: +dr.c || 0, phi });
        qu = u.qu; Nc = u.Nc;
        eqLines = [
            `${u.method} 지지력계수 : Nc = ${u.Nc.toFixed(2)}, Nq = ${u.Nq.toFixed(2)}, Nγ = ${u.Ng.toFixed(2)}  (B/L = ${f3(B)}/${f3(u.L)})`,
            `형상계수 sc = ${u.sc.toFixed(3)}, sq = ${u.sq.toFixed(3)}, sγ = ${u.sg.toFixed(3)} / 깊이계수 dc = ${u.dc.toFixed(3)}, dq = ${u.dq.toFixed(3)}, dγ = ${u.dg.toFixed(3)}`,
            `qu = c·Nc·sc·dc + q·Nq·sq·dq + ½γ'·B·Nγ·sγ·dγ = ${f3(u.terms.c)} + ${f3(u.terms.q)} + ${f3(u.terms.g)} = ${f3(qu)} kN/m²  (c = ${f3(+dr.c || 0)}, q = γ'Df = ${f3(gam * Df)})`,
        ];
    } else if (terz) {
        // Terzaghi (형상계수): qu = α·c·Nc + β·γ'·B·Nγ + γ'·Df·Nq, 연속기초에 가까운 직사각형 B × L (L = 암거 연장)
        let Lc = 0;
        try { Lc = culvertLength(c); } catch { Lc = 0; }
        const BL = Lc > B ? B / Lc : 1;
        const al = 1 + 0.3 * BL, be = 0.5 - 0.1 * BL;
        const tf = terzaghiFactors(phi);
        Nc = tf.Nc;
        qu = be * gam * B * tf.Ng + qOver * tf.Nq;
        eqLines = [
            `Terzaghi 지지력계수 : Nc = ${tf.Nc.toFixed(2)}, Nq = ${tf.Nq.toFixed(2)}, Nγ = ${tf.Ng.toFixed(2)}`,
            `형상계수 (B/L = ${f3(B)}/${f3(Lc || B)} = ${BL.toFixed(3)}) : α = 1 + 0.3B/L = ${al.toFixed(3)}, β = 0.5 − 0.1B/L = ${be.toFixed(3)}`,
            `qu = α·c·Nc + β·γ'·B·Nγ + γ'·Df·Nq = 0 + ${be.toFixed(3)}×${f3(gam)}×${f3(B)}×${tf.Ng.toFixed(2)} + ${f3(gam)}×${f3(Df)}×${tf.Nq.toFixed(2)} = ${f3(qu)} kN/m²  (사질토 c = 0)`,
        ];
    } else {
        const hf = hansenFactors(phi);
        Nc = hf.Nc;
        const kD = Df / B <= 1 ? Df / B : Math.atan(Df / B);
        const dq = 1 + 2 * Math.tan(phi * RAD) * (1 - Math.sin(phi * RAD)) ** 2 * kD;
        qu = qOver * hf.Nq * dq + 0.5 * gam * B * hf.Ng;
        eqLines = [`Nq = ${hf.Nq.toFixed(2)}, Nγ = ${hf.Ng.toFixed(2)}, dq = ${dq.toFixed(3)} → qu = q·Nq·dq + ½γ'BNγ = ${f3(qu)} kN/m²`];
    }
    let qa = qu / 3;
    // 상한값: 기초부 설정 값, 입력이 없으면 기본 600 kN/m² (매뉴얼 2.8)
    const cap = dr ? (+dr.cap > 0 ? +dr.cap : 0) : 600;
    const capped = cap > 0 && qa > cap;
    const qaUser = dr && dr.auto === false && +dr.qaN > 0 ? +dr.qaN : null;
    add('='.repeat(64));
    add(`기초지반: ${lay.name || ''} N = ${N}, Φ = √(15N)+15 = ${phi.toFixed(1)}°, γ' = ${f3(gam)} kN/m³, Df = ${f3(Df)} m, B = ${f3(B)} m`);
    for (const s of eqLines) add(s);
    let qaTxt = 'qu/3 = ';
    if (qaUser) { add(`허용지지력: 기초부 설정 입력값 ${f3(qaUser)} kN/m² 적용 (qu/3 = ${f3(qa)})`); qa = qaUser; qaTxt = ''; }
    else if (capped) { add(`허용지지력: qu/3 = ${f3(qa)} kN/m² > 상한값 ${f3(cap)} kN/m² → 상한값 적용${dr ? ' (기초부 설정)' : ''}`); qa = cap; qaTxt = ''; }
    const ok = qa >= qmax;
    add(`Qa = ${qaTxt}${f3(qa)} kN/m² ${ok ? '>' : '<'} Qmax = ${f3(qmax)} kN/m²   ======> ${ok ? 'O.K !' : 'N.G !'}`);
    return { qa, qmax, ok, lines, Nc };
}

/**
 * 한계상태설계법 직접기초 지지력 (ACulvert '기초 지지력 검토', KDS 24 14 51 3.2.3.1 ② 식 3.2-35):
 *   Qmax: 극한 1.25DC + 1.5DW + 1.8LL + 1.3EV (+1.25WA), 극단 DC + DW + EV (+WA), 사용 전부 1.0
 *   qu = 3.2×10⁻⁵·N·B·(CW1 + CW2·Df/B)·Ri (N/mm², B·Df mm), Qa = φb·qu (φb 극한 0.45, 극단·사용 1.0)
 *   N·Df·CW1·CW2·Ri 는 설계선택(opt.lsdBearing), 기본값은 ACulvert 수로암거 4개소 값 (N 10, Df 1000, 0.5, 0.5, 1.0)
 */
function bearingLsd(d, cond, B, items, lines) {
    const o = { N: 10, Df: 1000, cw1: 0.5, cw2: 0.5, Ri: 1, phiU: 0.45, phiE: 1, phiS: 1, ...((d.opt && d.opt.lsdBearing) || {}) };
    const sum = (cat) => items.filter(x => x[2] === cat).reduce((a, x) => a + x[1], 0);
    const C = { DC: sum('DC'), DW: sum('DW'), EV: sum('EV'), LL: sum('LL'), WA: sum('WA') };
    const add = (t = '') => lines.push(t);
    const Bmm = B * 1000;
    const qu = 3.2e-5 * o.N * Bmm * (o.cw1 + o.cw2 * o.Df / Bmm) * o.Ri * 1000;   // kN/m²
    const term = (f, k) => (C[k] > 0 ? `${f.toFixed(2)} × ${f3(C[k])}` : null);
    const states = [
        ['극한한계상태', { DC: 1.25, DW: 1.5, LL: 1.8, EV: 1.3, WA: 1.25 }, o.phiU],
        ['극단상황한계상태', { DC: 1, DW: 1, LL: 0, EV: 1, WA: 1 }, o.phiE],
        ['사용한계상태', { DC: 1, DW: 1, LL: 1, EV: 1, WA: 1 }, o.phiS],
    ].map(([name, fac, phi]) => {
        const q = Object.keys(fac).reduce((a, k) => a + fac[k] * C[k], 0);
        const qa = phi * qu;
        return { name, q, qa, phi, ok: qa >= q, txt: Object.keys(fac).filter(k => fac[k] > 0).map(k => term(fac[k], k)).filter(Boolean).join(' + ') };
    });
    add('='.repeat(64));
    add('1) 최대 지반 반력');
    for (const s of states) add(`  ${s.name} : Qmax = ${s.txt} = ${f3(s.q)} kN/m²`);
    add('2) 지반의 연직지지력 : 표준관입시험(SPT) [KDS 24 14 51 3.2.3.1 ② 식 3.2-35]');
    add(`  qu = 3.2×10⁻⁵ × N × B × (CW1 + CW2 × Df / B) × Ri = 3.2×10⁻⁵ × ${o.N} × ${f0(Bmm)} × (${o.cw1.toFixed(2)} + ${o.cw2.toFixed(2)} × ${f0(o.Df)} / ${f0(Bmm)}) × ${o.Ri.toFixed(2)} = ${f3(qu / 1000)} N/mm² = ${f3(qu)} kN/m²`);
    add('  N : 기초저면~1.5B 깊이 보정 SPT 평균, B : 기초 폭, CW1·CW2 : 지하수 영향 보정계수, Df : 근입 깊이, Ri : 하중경사 보정계수');
    add(`3) 허용연직지지력 Qa = Φb × qu (Φb : 극한 ${o.phiU.toFixed(2)}, 극단 ${o.phiE.toFixed(2)}, 사용 ${o.phiS.toFixed(2)})`);
    for (const s of states) add(`  ${s.name} : Qa = ${f3(qu)} × ${s.phi.toFixed(2)} = ${f3(s.qa)} kN/m² ${s.ok ? '≥' : '<'} Qmax = ${f3(s.q)} kN/m²   ======> ${s.ok ? 'O.K' : 'N.G'}`);
    const u = states[0];
    return { qa: u.qa, qmax: u.q, ok: states.every(s => s.ok), lines, states, qaSvc: states[2].qa, qu, lsd: true };
}

/** 모든 검토단면 */
export function buoyancyAll(p, c) {
    return getChecks(p, c).rows.map((r, k) => ({ name: r.name, buoy: buoyancyCheck(p, c, k), bear: bearingCheck(p, c, k) }));
}

export { paveLoad };
