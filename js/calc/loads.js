// loads.js - 하중 정의 (구조 계산 > 하중 정의, 매뉴얼 4.4) — 2D 프레임 하중 케이스
//
// ── 계약 ──────────────────────────────────────────────────────────────
// loadCases(p, c, checkIndex) → LoadCase[]
//
//   LoadCase = {
//     key, mark,     SAP 하중 이름 (SW, PAVE, PAVEW, WATERV, LIVEFU, LIVEFUH, SOILBO, SOILBOW, WATERH,
//                    TEMPPLUS, TEMPMINUS, SHRINK, BUOYANCY, EQ, … , 사용자 하중 마크)
//     name,          '상부고정하중 : 지하수無' 등
//     cat,           하중 분류 ('고정하중' | '토압' | '수압' | '활하중' | '온도하중' | '지진하중' | '사용자하중')
//     item,          설계항목 (하중조합 열): 'D'|'Hv'|'L'|'Hh'|'T'|'F'|'E'|'U1'…  (하중정의 ▸ 설계항목 변경 반영)
//     gw,            'no' 지하수 無 조합에만 | 'yes' 지하수 有 조합에만 | 'any'
//     alt,           null | { group, opt }  같은 group 의 케이스는 서로 다른 조합으로 분리 (온도 ±, 편재 좌/우 …)
//     ecc,           true → 계수하중(최대편심) 조합에서만 사용 (편토압 / 편재활하중)
//     items: [
//       { target, kind:'dist', w1, w2, dir, a?, b? }     분포하중 kN/m (단위폭 1 m)
//       { target, kind:'point', pos, P, dir }            집중하중 kN (pos: 부재 시점에서 m)
//     ],
//     temp,          null | { dT (°C, 균일온도변화 + 팽창), grad (°C, 상하면 온도차 = 외측 − 내측), targets: [...] }
//     seis,          지진 케이스 부가정보 (응답변위법: { method, kh(지반 kN/m³), Tg, Sv, H, A }) — 해석기가 벽체 스프링에 사용
//     text: [..]     계산서용 산정식 줄
//     user,          사용자 추가 케이스 여부
//   }
//
//   target (부재군, loadHelpers.frameModel 참조):
//     'top' | 'bottom' | 'middle'(복층 중간슬래브) | 'left' | 'right' | 'mid:i'(중간벽 i, 복층은 1층) | 'midU:i'(복층 2층 중간벽)
//   부재 좌표: 원점 = 좌측벽 중심선 × 하부슬래브 중심선 (m).
//     슬래브는 왼쪽→오른쪽 (시점 = 좌측벽 중심선), 벽은 아래→위 (시점 = 하부슬래브 중심선).
//     w1/w2 = 구간 시점/종점 값. a/b 를 생략하면 부재군 전체 길이(0 ~ L), 주면 그 구간만 (부분 분포하중).
//     슬래브의 pos=0 / pos=L 점하중은 벽 중심선 바깥 내민부분(벽 두께/2, 부상방지저판)의 하중을 절점에 옮긴 것.
//   dir: 'gravity' (아래로 +) | 'x' (오른쪽 +) | 'normal' (구조물 안쪽 +: 상부슬래브 ↓, 하부슬래브 ↑, 좌측벽 →, 우측벽 ←)
//   지반반력(스프링)은 하중이 아니다 — 해석기가 처리.
//
// 데이터 c.loadDef (화면 loadDef 소유):
//   { condUser, cond: {k: {groundEl, gwlEl, topEl, surOn, sur}},
//     temp: { on, dT, gradOn, grad, shrinkOn, shrink, shrinkBottom, tempBottom },
//     itemOver: {key: 'Hv'}, over: {key: items[]}, user: [{key, name, cat, item, alt?, items[]}] }
//   점하중 item 에 M (kN·m, 반시계 +) 을 주면 그 위치에 집중 모멘트도 준다.

import { getDesign, isLsd, culvertK, K0, KaRankine, KaeMO, seisFor, DB_WHEEL, SITE_FA, SITE_FV, kdsAmp, kdsSiteOf } from './design.js';
import { checkCondition, frameModel, haunchArea } from './loadHelpers.js';
import { isMoving, movingLive } from './movingLoad.js';
import { culvertLength } from '../core/model.js';

export const LOAD_CATS = ['고정하중', '토압', '수압', '활하중', '온도하중', '지진하중', '사용자하중'];

/** 강도설계 설계항목 → 한계상태설계 하중 (사용자 하중의 기본 항목 환산용) */
const STR_ITEM_CODES = ['D', 'Hv', 'L', 'Hh', 'T', 'F', 'E'];
const LSD_ITEM_CODES = ['DC', 'DW', 'EH', 'EV', 'LL', 'LS', 'WA', 'TU', 'EQ'];
const STR2LSD = { D: 'DC', Hv: 'EV', L: 'LL', Hh: 'EH', T: 'TU', F: 'WA', E: 'EQ' };

/**
 * 한계상태설계법의 케이스별 하중 구분 (KDS 24 12 11 하중 기호, ACulvert 2025 s2k 의 [DC]/[DW]/[EV]… 표기와 같음).
 * 활하중에 의한 수평토압(LIVEFUH)은 ACulvert 처럼 LL 계수(1.8)를 받는다.
 */
function lsdItem(cs) {
    const k = cs.key;
    if (k === 'SW') return 'DC';
    if (k === 'DW') return 'DW';
    if (k === 'EV' || k === 'EVW') return 'EV';
    if (k === 'WATERV' || k === 'WATERH' || k === 'BUOYANCY') return 'WA';
    if (k === 'LIVEAB') return 'LS';
    if (/^LIVE/.test(k)) return 'LL';
    if (/^SOIL/.test(k)) return 'EH';
    if (/^TEMP|^SHRINK/.test(k)) return 'TU';
    if (/^EQ/.test(k)) return 'EQ';
    return STR2LSD[cs.item] || cs.item;
}

export const DEFAULT_TEMP = { on: true, dT: 10, gradOn: false, grad: 5, shrinkOn: true, shrink: 15, shrinkBottom: false, tempBottom: false };

const f3 = (v) => (Math.round(v * 1000) / 1000).toFixed(3);
const f4 = (v) => (v == null || !isFinite(v) ? "-" : (+v).toFixed(4));
const G_ACC = 9.81;

/** 깊이별 토층 연직응력 계산기 */
function stressFn({ tp, qp, gamma, gammaSub, zw, extra = 0 }) {
    // z: 지표에서의 깊이 (m). 포장 (두께 tp, 하중 qp) 아래는 흙 (지하수위 zw 아래는 수중단위중량)
    return (z) => {
        if (z <= 0) return extra;
        if (z <= tp) return extra + qp * z / (tp || 1);
        const dry = Math.max(0, Math.min(z, zw) - tp);
        const wet = Math.max(0, z - Math.max(tp, zw));
        return extra + qp + gamma * dry + (gammaSub ?? gamma) * wet;
    };
}

/** 벽체 분포하중 (꺾임점에서 분할) */
function wallItems(target, L, fn, breaks = [], dir = 'normal') {
    const pts = [0, ...breaks.filter(b => b > 1e-6 && b < L - 1e-6).sort((a, b) => a - b), L];
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const it = { target, kind: 'dist', w1: +fn(a).toFixed(4), w2: +fn(b).toFixed(4), dir };
        if (pts.length > 2) { it.a = +a.toFixed(4); it.b = +b.toFixed(4); }
        if (Math.abs(it.w1) > 1e-9 || Math.abs(it.w2) > 1e-9) out.push(it);
    }
    return out;
}

/** 도로 활하중 충격계수 (흙깊이 D, m) */
export function impactByDepth(D) {
    if (D < 0.3) return 0.3;
    if (D < 0.6) return 0.2;
    if (D < 0.9) return 0.1;
    return 0;
}

/** KL-510 노면 활하중 토피표 (도로설계편람, ACulvert 한계상태): [토피 m, kN/m²], 중간 토피는 상위 값 (얕은 쪽 큰 하중) */
export const KL510_TABLE = [[1, 39], [1.5, 25], [2, 18], [2.5, 14], [3, 11], [3.5, 10]];
export function kl510(D) {
    for (const [z, q] of KL510_TABLE) if (D <= z + 1e-9) return q;
    return 10;
}

/** 상재활하중 등가 높이 Heq (KDS 18 80 05 표 1.7-3): 벽체높이 1.5 → 1.85, 3.0 → 1.5, 6.0 이상 → 1.15 (선형 보간) */
export const HEQ_TABLE = [[1.5, 1.85], [3, 1.5], [6, 1.15]];
export function heqOf(H) {
    const t = HEQ_TABLE;
    if (H <= t[0][0]) return t[0][1];
    for (let i = 1; i < t.length; i++) {
        if (H <= t[i][0]) { const [x0, y0] = t[i - 1], [x1, y1] = t[i]; return y0 + (y1 - y0) * (H - x0) / (x1 - x0); }
    }
    return t[t.length - 1][1];
}

/**
 * 상재 활하중 (kN/m²) 과 산정식
 * 도로: Pvl = 2·P·(1+i) / (2.75·(0.2 + 2·D))   (P = 후륜하중, 2.75 = 차량점유폭, 0.2 = 접지길이)
 * 철도: q = Pd·(1+i) / (축거 × (2.4 + 2·D))     (침목길이 2.4 m 에서 1:1 분포)
 */
export function liveSurcharge(d, D) {
    const lv = d.live;
    const lines = [];
    let q = 0;
    const i = impactByDepth(D);
    if (lv.kind === '사용자상재하중') {
        q = +lv.userQ || 0;
        lines.push(`사용자 상재하중 q = ${f3(q)} kN/m²`);
    } else if (lv.kind === '철도') {
        const Pd = +d.rail.drive || 180, ax = +d.rail.axle || 1.5;
        q = Pd * (1 + i) / (ax * (2.4 + 2 * D));
        lines.push(`철도하중 ${lv.railGrade}: 동륜하중 Pd = ${f3(Pd)} kN, 축거 = ${f3(ax)} m, 토피 D = ${f3(D)} m, i = ${i.toFixed(2)}`);
        lines.push(`q = Pd·(1+i) / (축거 × (2.4 + 2D)) = ${f3(Pd)}×${(1 + i).toFixed(2)} / (${f3(ax)} × ${f3(2.4 + 2 * D)}) = ${f3(q)} kN/m²`);
    } else {
        const P = DB_WHEEL[lv.grade] || 96;
        q = 2 * P * (1 + i) / (2.75 * (0.2 + 2 * D));
        lines.push(`도로하중 ${lv.grade}: 후륜하중 P = ${f3(P)} kN, 토피 D = ${f3(D)} m, 충격계수 i = ${i.toFixed(2)}`);
        lines.push(`Pvl = 2·P·(1+i) / (2.75·(0.2 + 2D)) = 2×${f3(P)}×${(1 + i).toFixed(2)} / (2.75 × ${f3(0.2 + 2 * D)}) = ${f3(q)} kN/m²`);
    }
    if (lv.min10 && q < 10) {
        lines.push(`활하중산정시 최소 10 kN/m² 적용 → q = 10.000 kN/m²`);
        q = 10;
    }
    return { q, lines, impact: i };
}

/** 전단파속도 (m/s): 입력값 또는 N 치 경험식 (사질토 80·N^(1/3), 점성토 100·N^(1/3)) */
function layerVs(l, clayCoef = 100) {
    if (+l.vs > 0) return +l.vs;
    const N = Math.max(1, Math.min(50, +l.N || 1));
    return (l.soil === '점성토' ? clayCoef : 80) * Math.cbrt(N);
}

/**
 * 응답변위법 지반 변수 (ACulvert '지반반력계수(지진시)·하중계산(지진시)' 와 같은 순서).
 * 지층별: Vo (초기 전단파속도) → Vs = r·Vo → Gd = γ/g·Vs² → Ed = 2(1+ν)·Gd.  고유주기는 Vo 로 TG' = Σ4Hi/Vsi, TG = 할증·TG'.
 * 설계선택 '지진시 지반반력계수 동적 Ed 사용'(eqKvDyn) 이면 r = 전단파속도 비율(eqVsRatio, 붕괴방지 0.5) 이고
 * 주면전단력·측벽 지반반력계수에 부재 심도 지층의 Gd·Ed (α = 지진시 α) 를 쓴다 (ACulvert 방식).
 * 끄면 r = 1, 전 깊이 평균 G (Vs = 4H/TG) 와 E0 = 2(1+ν)G (α = 1) — 이전 방식.
 * 반환 { H, Tg0, Tg, Vs, G, E0, Sv, Sa, A, Fa, Ca, Cv, Ts, To, Cd, vsRatio, layers:[...], at(z) (그 깊이의 지층),
 *        u(z), tau(z), acc(z), lines }
 */
export function responseDisp(d, cond, kind = 'BOX') {
    const s = seisFor(d, kind);
    const cu = d.culvert;
    const H = Math.max(1, +cu.bedrock || 20);
    const bo = (cond.row && cond.row.boring) || { layers: [] };
    const layers = (bo.layers || []).length ? bo.layers : [{ soil: '사질토', N: 15, gamma: 19, dH: H }];
    const nu = +d.env.nuS || 0.4;
    const dyn = !!(d.opt && d.opt.eqKvDyn);
    // 한계상태설계법 → KDS 17 10 00 (2018) 지진계수·설계응답스펙트럼. 강도설계법도 선택사항 eqKds 로 같은 방식 (당진 수문#2 계산서)
    const kds = isLsd(d) || !!(d.opt && d.opt.eqKds);
    const vsRatio = dyn ? (+d.opt.eqVsRatio > 0 ? +d.opt.eqVsRatio : 0.5) : 1;
    const alphaE = dyn ? (+d.opt.alphaSeis || 2) : 1;
    let z = 0, sumT = 0, sumG = 0;
    const lines = [];
    const out = [];
    for (let i = 0; i < layers.length && z < H - 1e-9; i++) {
        const l = layers[i];
        const bot = i === layers.length - 1 ? H : Math.min(H, +l.dH || 0);
        const h = Math.max(0, bot - z);
        if (h <= 0) continue;
        const Vo = layerVs(l, d.opt.clayVs);
        const Vsd = vsRatio * Vo;
        const gam = +l.gamma || 19;
        const Gd = gam / G_ACC * Vsd * Vsd;
        const Ed = 2 * (1 + nu) * Gd;
        const Tgi = 4 * h / (kds ? Vsd : Vo);   // KDS 17 10 00: 설계 전단파속도 Vs 로
        sumT += Tgi;
        sumG += gam * h;
        out.push({ no: i + 1, name: l.name || `층${i + 1}`, soil: l.soil, z0: z, z1: bot, h, N: +l.N || 0, user: +l.vs > 0, gamma: gam, Vo, Vs: Vsd, Gd, Ed, Tgi });
        z = bot;
    }
    const at = (zz) => out.find(L => zz >= L.z0 - 1e-9 && zz <= L.z1 + 1e-9) || (zz < 0 ? out[0] : out[out.length - 1]);
    lines.push(`1) 지반 탄성계수 (${dyn ? `동적 Ed, 설계 전단파속도 Vs = ${vsRatio} × Vo` : '지층별 참고값, 하중은 전 깊이 평균 G 사용'})`);
    for (const L of out) {
        const coef = L.soil === '점성토' ? (+d.opt.clayVs || 100) : 80;
        lines.push(`  ※ ${L.name} (심도 ${f3(L.z0)} ~ ${f3(L.z1)} m, γ = ${L.gamma} kN/m³, N = ${L.N})`);
        lines.push(L.user ? `    Vo (초기 전단파속도, 입력) = ${L.Vo.toFixed(1)} m/s` : `    Vo = ${coef} × N^(1/3) = ${coef} × ${Math.max(1, Math.min(50, L.N || 1))}^(1/3) = ${L.Vo.toFixed(1)} m/s`);
        if (vsRatio !== 1) lines.push(`    Vs = ${vsRatio} × Vo = ${vsRatio} × ${L.Vo.toFixed(1)} = ${L.Vs.toFixed(1)} m/s`);
        lines.push(`    Gd = γ/g × Vs² = ${L.gamma} / ${G_ACC} × ${L.Vs.toFixed(1)}² = ${L.Gd.toFixed(1)} kN/m²,  Ed = 2(1+ν)Gd = 2 × (1 + ${nu}) × ${L.Gd.toFixed(1)} = ${L.Ed.toFixed(1)} kN/m²`);
    }
    const Tg0 = sumT;
    const Tg = Tg0 * (+s.tgFactor || 1);
    if (kds) return responseDispKds(d, s, cu, H, nu, dyn, vsRatio, out, at, Tg0, Tg, lines);
    const Vs = 4 * H / Tg;
    const gamAvg = sumG / H;
    const Gm = gamAvg / G_ACC * Vs * Vs;
    const E0 = 2 * (1 + nu) * Gm;
    const Fa = SITE_FA[cu.site] || 1.4;
    const o = d.opt || {};
    const Ca = Fa * s.A, Cv = (SITE_FV[cu.site] || 2.0) * s.A;
    const Ts = Cv / (2.5 * Ca), To = 0.2 * Ts;
    const hD = +o.eqDampH || 0.2;
    const Cd = o.eqCd ? 1.5 / (40 * hD + 1) + 0.5 : 1;
    lines.push(`2) 고유주기 : TG' = Σ 4Hi / Vsi (Vsi = 초기 전단파속도 Vo)`);
    for (const L of out) lines.push(`    ${L.name} : Hi = ${f3(L.h)} m, Vsi = ${L.Vo.toFixed(1)} m/s → 4 × ${f3(L.h)} / ${L.Vo.toFixed(1)} = ${f3(L.Tgi)} s`);
    lines.push(`  TG' = ${f3(Tg0)} s, TG = ${s.tgFactor} × TG' = ${f3(Tg)} s`);
    if (!dyn) lines.push(`  평균 Vs = 4H/TG = ${Vs.toFixed(1)} m/s, 평균 γ = ${f3(gamAvg)} kN/m³ → G = γ/g·Vs² = ${Gm.toFixed(0)} kN/m², E0 = 2(1+ν)G = ${E0.toFixed(0)} kN/m²`);
    lines.push(`3) 지진계수 : 지반종류 ${cu.site}, Ca = Fa·A = ${Fa} × ${s.A} = ${f3(Ca)}, Cv = Fv·A = ${f3(Cv)}`);
    let Sa, saTxt;
    if (o.eqTsBranch) {
        lines.push(`  통제주기 Ts = Cv / (2.5Ca) = ${f3(Cv)} / (2.5 × ${f3(Ca)}) = ${f3(Ts)} s, To = 0.2Ts = ${f3(To)} s`);
        if (Tg < To) { Sa = (Ca + 1.5 * Ca / To * Tg) * G_ACC * Cd; saTxt = `TG < To → Sa = [Ca + (2.5Ca − Ca)/To × TG] × g × Cd`; }
        else if (Tg < Ts) { Sa = 2.5 * Ca * G_ACC * Cd; saTxt = `To ≤ TG < Ts → Sa = 2.5 × Ca × g × Cd = 2.5 × ${f3(Ca)} × ${G_ACC} × ${f3(Cd)}`; }
        else { Sa = Cv * G_ACC * Cd / Tg; saTxt = `TG ≥ Ts → Sa = Cv × g × Cd / TG = ${f3(Cv)} × ${G_ACC} × ${f3(Cd)} / ${f3(Tg)}`; }
    } else { Sa = 2.5 * Fa * s.A * G_ACC * Cd; saTxt = `Sa = 2.5 × Fa × A × g${o.eqCd ? ' × Cd' : ''}`; }
    if (o.eqCd) lines.push(`  감쇠율 보정계수 Cd = 1.5/(40h+1) + 0.5 = 1.5/(40 × ${hD} + 1) + 0.5 = ${f3(Cd)} (h = ${hD})`);
    const Sv = Sa * Tg / (2 * Math.PI);
    lines.push(`4) 가속도 응답스펙트럼 : ${saTxt} = ${f3(Sa)} m/s²`);
    lines.push(`5) 속도 응답스펙트럼 : Sv = TG / 2π × Sa = ${f3(Tg)} / 2π × ${f3(Sa)} = ${f3(Sv)} m/s`);
    const u = (zz) => 2 / (Math.PI ** 2) * Sv * Tg * Math.cos(Math.PI * zz / (2 * H));
    const Gat = (zz) => (dyn ? at(zz).Gd : Gm);
    const tau = (zz) => Gat(zz) / (Math.PI * H) * Sv * Tg * Math.sin(Math.PI * zz / (2 * H));
    const acc = (zz) => (2 * Math.PI / Tg) ** 2 * u(zz);
    lines.unshift(`응답변위법: 기반면 깊이 H = ${f3(H)} m, 지진가속도계수 A = ${s.A}, 지반종류 ${cu.site} (Fa = ${Fa}), 포아송비 ν = ${nu}`);
    return { H, Tg0, Tg, Vs, G: Gm, E0, Sv, Sa, A: s.A, Fa, Ca, Cv, Ts, To, Cd, vsRatio, dyn, alphaE, layers: out, at, Gat, u, tau, acc, lines };
}

/**
 * KDS 17 10 00 (2018) 응답변위법 지진계수 (ACulvert 한계상태 '하중계산(지진시)'):
 *   S = Z·I, 기반면 지반종류(입력) Fa·Fv 를 S 로 보간 → Ts = Fv/(2.5Fa), To = 0.2Ts, TL = 3.0 s
 *   Cd = [6.42/(1.42 + ξ)]^0.48 (T ≥ To, ξ % : 붕괴방지 20, 기능수행 10), 0 ~ To 는 1.0 에서 직선보간
 *   Sa = 2.5·Fa·S·(0.4 + 0.6T/To) | 2.5·Fa·S | Fv·S/T | Fv·S·TL/T² (× Cd × g)
 *   지표면 지반종류 = 기반암 깊이 H·토층평균 Vo 로 분류 → KH = S·Fa(지표), 관성력 Cu = 1 − (KH − S)/(KH·H)·z
 */
function responseDispKds(d, s, cu, H, nu, dyn, vsRatio, out, at, Tg0, Tg, lines) {
    const S = s.A;
    const cls = cu.siteKds || 'S4';
    const { Fa, Fv } = kdsAmp(cls, S);
    let SDS = 2.5 * Fa * S, SD1 = Fv * S;
    let Ts = Fv / (2.5 * Fa), To = 0.2 * Ts;
    // S1 (암반): 기반암 표준설계응답스펙트럼 — 평탄부 2.8S, To 0.06 s, Ts 0.3 s, 하강부 0.84S/T (KDS 17 10 00 4.2.1, 당진 수문#2 계산서)
    if (cls === 'S1') { SDS = 2.8 * S; SD1 = 0.84 * S; Ts = 0.3; To = 0.06; }
    const TL = 3.0;
    const xi = s.perf === '기능수행' ? 10 : 20;
    const CdL = Math.pow(6.42 / (1.42 + xi), 0.48);
    const Cd = Tg >= To ? CdL : 1 + (CdL - 1) * Tg / To;
    let SaG, saTxt;
    if (Tg < To) { SaG = SDS * (0.4 + 0.6 * Tg / To); saTxt = `T < To : Sa = 2.5·Fa·S·(0.4 + 0.6T/To) × Cd × g`; }
    else if (Tg <= Ts) { SaG = SDS; saTxt = cls === 'S1' ? `To ≤ T ≤ Ts : Sa = 2.8 × S × Cd × g` : `To ≤ T ≤ Ts : Sa = 2.5 × Fa × S × Cd × g = 2.5 × ${f3(Fa)} × ${f3(S)} × ${f3(Cd)} × ${G_ACC}`; }
    else if (Tg <= TL) { SaG = SD1 / Tg; saTxt = cls === 'S1' ? `Ts ≤ T < TL : Sa = 0.84 / T × S × Cd × g = 0.84 / ${f3(Tg)} × ${f3(S)} × ${f3(Cd)} × ${G_ACC}` : `Ts ≤ T < TL : Sa = Fv × S / T × Cd × g = ${f3(Fv)} × ${f3(S)} / ${f3(Tg)} × ${f3(Cd)} × ${G_ACC}`; }
    else { SaG = SD1 * TL / (Tg * Tg); saTxt = `T ≥ TL : Sa = Fv × S × TL / T² × Cd × g`; }
    const Sa = SaG * Cd * G_ACC;
    const Sv = Sa * Tg / (2 * Math.PI);
    // 지표면 지반분류 (토층평균 Vo = Σdi / Σ(di/Voi))
    const sumH = out.reduce((a, L) => a + L.h, 0), sumHV = out.reduce((a, L) => a + L.h / L.Vo, 0);
    const VoAvg = sumHV > 0 ? sumH / sumHV : 0;
    const clsS = kdsSiteOf(H, VoAvg);
    const FaS = kdsAmp(clsS, S).Fa;
    const KH = S * FaS;
    lines.push(`2) 고유주기 : TG' = Σ 4Hi / Vsi (Vsi = 설계 전단파속도 ${vsRatio}·Vo)`);
    for (const L of out) lines.push(`    ${L.name} : Hi = ${f3(L.h)} m, Vsi = ${L.Vs.toFixed(1)} m/s → 4 × ${f3(L.h)} / ${L.Vs.toFixed(1)} = ${f3(L.Tgi)} s`);
    lines.push(`  TG' = ${f3(Tg0)} s, T = ${s.tgFactor} × TG' = ${f3(Tg)} s`);
    lines.push(`3) 지진계수 (KDS 17 10 00) : S = Z × I = ${f3(s.zoneFactor)} × ${f3(s.riskFactor)} = ${f3(S)}, 기반면 지반종류 ${cls} → Fa = ${f3(Fa)}, Fv = ${f3(Fv)}`);
    lines.push(cls === 'S1' ? `  기반암 표준설계응답스펙트럼 : Ts = ${f3(Ts)} s, To = ${f3(To)} s, TL = ${TL.toFixed(1)} s`
        : `  통제주기 Ts = Fv / (2.5 × Fa) = ${f3(Fv)} / (2.5 × ${f3(Fa)}) = ${f3(Ts)} s, To = 0.2 × Ts = ${f3(To)} s, TL = ${TL.toFixed(1)} s`);
    lines.push(`  감쇠율 보정계수 (ξ = ${xi}%) : Cd = (6.42 / (1.42 + ${xi}))^0.48 = ${f3(CdL)}${Tg < To ? ` → T < To 직선보간 ${f3(Cd)}` : ''}`);
    lines.push(`4) 가속도 응답스펙트럼 : ${saTxt} = ${f3(Sa)} m/s²`);
    lines.push(`5) 속도 응답스펙트럼 : Sv = T / 2π × Sa = ${f3(Tg)} / 2π × ${f3(Sa)} = ${f3(Sv)} m/s`);
    lines.push(`  지표면 지반종류 : 토층평균 Vo = Σdi / Σ(di/Voi) = ${f3(sumH)} / ${sumHV.toFixed(6)} = ${VoAvg.toFixed(1)} m/s, 기반암 깊이 ${f3(H)} m → ${clsS} (Fa = ${f3(FaS)})`);
    lines.push(`  설계 수평 지진계수 KH = S × Fa = ${f3(S)} × ${f3(FaS)} = ${f3(KH)}`);
    lines.unshift(`응답변위법 (KDS 17 10 00): 기반면 깊이 H = ${f3(H)} m, S = ${f3(S)}, 기반면 지반종류 ${cls}, 포아송비 ν = ${nu}`);
    const u = (zz) => 2 / (Math.PI ** 2) * Sv * Tg * Math.cos(Math.PI * zz / (2 * H));
    const Gat = (zz) => at(zz).Gd;
    const tau = (zz) => Gat(zz) / (Math.PI * H) * Sv * Tg * Math.sin(Math.PI * zz / (2 * H));
    const acc = (zz) => (2 * Math.PI / Tg) ** 2 * u(zz);
    const alphaE = dyn ? (+d.opt.alphaSeis || 2) : 1;
    const Cu = (zz) => Math.max(0, 1 - (KH - S) / (KH * H) * zz);
    return {
        H, Tg0, Tg, Vs: VoAvg * vsRatio, G: Gat(H / 2), E0: at(H / 2).Ed, Sv, Sa, A: S, Fa, Fv, Ca: KH, Cv: SD1, Ts, To, TL, Cd, xi,
        vsRatio, dyn, alphaE, layers: out, at, Gat, u, tau, acc, lines, kds: true, S, KH, Cu, cls, clsS, FaS, VoAvg,
    };
}

/** 이동하중 산정용 단면 정보: 설계유효지간 = 최대 (내공폭 + 평균 벽두께), 구조물 폭, 차도폭 자동값(암거 연장) */
export function movingInfo(c, g, L, WLh, WRh) {
    const ts = [g.WL, g.WR, ...(g.walls || []).filter(w => w.kind === 'mid').map(w => w.t)].filter(t => +t > 0);
    const tAvg = ts.length ? ts.reduce((a, b) => a + +b, 0) / ts.length : 0;
    const cells = g.kind === 'DOUBLE' ? g.cells.filter(cc => cc.floor === 2) : g.cells;
    const Bmax = Math.max(...cells.map(cc => cc.B || 0), 0);
    let roadWAuto = 0;
    try { roadWAuto = culvertLength(c); } catch { roadWAuto = 0; }
    return { L, span: (Bmax + tAvg) / 1000, W: g.W / 1000, WLh, WRh, roadWAuto };
}

// ── 메인 ─────────────────────────────────────────────────────────────

/**
 * 검토단면 checkIndex 의 하중 케이스 목록 (계약은 파일 머리 참조)
 */
export function loadCases(p, c, checkIndex = 0) {
    const d = getDesign(p);
    const cond = checkCondition(p, c, checkIndex, 'calc');
    const fm = frameModel(c, cond.bi);
    const g = fm.g;
    const ld = c.loadDef || {};
    const T = { ...DEFAULT_TEMP, ...(ld.temp || {}) };
    const env = d.env, cu = d.culvert;
    const lsd = isLsd(d);
    const gc = env.gRC, gw = env.gWater;
    const mm = (v) => v / 1000;
    const L = fm.L;
    const hasTop = !!fm.group('top');
    // 벽 중심선 바깥 슬래브 길이 (내민부 하중을 절점하중으로) — opt.edgeLoad === false 이면 무시 (ACulvert: 중심선 사이만 재하)
    const WLh0 = mm(g.WL) / 2, WRh0 = mm(g.WR) / 2;
    const edgeOn = !(d.opt && d.opt.edgeLoad === false);
    const WLh = edgeOn ? WLh0 : 0, WRh = edgeOn ? WRh0 : 0;
    const wing = g.antiFloat ? { w: mm(g.antiFloat.brW), t: mm(g.antiFloat.t) } : null;
    const Gel = cond.groundEl, topEl = cond.topEl, botEl = cond.botEl;
    const zTop = Gel - topEl;                 // 토피
    const zw = cond.gwOn ? Math.max(0, Gel - cond.gwlEl) : Infinity;   // 지하수위 깊이
    const gwlAbove = (el) => cond.gwOn ? Math.max(0, cond.gwlEl - el) : 0;
    const zOfY = (y) => Gel - (botEl + mm(fm.yBmm) + y);   // 프레임 높이 y (하부슬래브 중심선 기준) → 깊이
    const wallH = (gr) => gr.L;
    const walls = fm.groups.filter(q => q.kind === 'wall');
    const outerWalls = walls.filter(q => q.id === 'left' || q.id === 'right');
    const cases = [];
    const add = (cs) => { cases.push({ alt: null, ecc: false, gw: 'any', temp: null, seis: null, user: false, text: [], ...cs, mark: cs.key }); };

    // 상재 연직하중 성분
    const tp = cond.pave.t, qp = cond.pave.q;
    const tm = cond.mortar, qm = tm * env.gMortar;
    const hs = Math.max(0, zTop - tp - tm);        // 상부 흙 두께
    // 연직토압 할증계수: 수동 입력 또는 자동 αH = 1.05 − 0.025·h ≥ 0.875 (토피 h > 2 m, h ≤ 2 m 는 1.0)
    //   한계상태설계법: α = 1 + 0.2·H/Bo ≤ 1.15 (도로설계편람 308.10, H 토피, Bo 구조물 외측 폭) — 포장·몰탈에도 적용 (ACulvert)
    const Bo = mm(g.W || 0);
    const alphaLsd = Bo > 0 ? Math.min(1.15, 1 + 0.2 * zTop / Bo) : 1;
    const alpha = d.live.vAuto ? (lsd ? alphaLsd : (zTop > 2 ? Math.max(0.875, 1.05 - 0.025 * zTop) : 1.0)) : (+d.live.vFactor || 1);
    const alphaDW = lsd ? alpha : 1;
    const alphaTxt = lsd ? `1 + 0.2·H/Bo = 1 + 0.2×${f3(zTop)}/${f3(Bo)} ≤ 1.15` : `1.05 − 0.025×${f3(zTop)} ≥ 0.875`;
    const sur = cond.surcharge || 0;

    // ── SW 구체자중 ──
    {
        const items = [], text = [`γc = ${gc} kN/m³ (철근콘크리트)`];
        const slabSW = (id, t, label, hKey) => {
            const w = gc * t;
            items.push({ target: id, kind: 'dist', w1: +w.toFixed(4), w2: +w.toFixed(4), dir: 'gravity' });
            items.push({ target: id, kind: 'point', pos: 0, P: +(w * WLh).toFixed(4), dir: 'gravity' });
            items.push({ target: id, kind: 'point', pos: L, P: +(w * WRh).toFixed(4), dir: 'gravity' });
            text.push(`${label}: w = γc × t = ${gc} × ${f3(t)} = ${f3(w)} kN/m (벽 바깥 내민부 절점하중 ${f3(w * WLh)} / ${f3(w * WRh)} kN)`);
            // 헌치
            if (g.kind === 'BOX' || g.kind === 'DOUBLE' || g.kind === 'U') {
                const hsArr = g.kind === 'DOUBLE' ? null : (g.sec.haunch || []);
                const cells = g.kind === 'DOUBLE' ? [] : g.cells;
                cells.forEach((cell, i) => {
                    const hc = (hsArr || [])[i] || {};
                    const keys = hKey === 'top' ? ['UL', 'UR'] : ['LL', 'LR'];
                    keys.forEach((k, j) => {
                        const ha = haunchArea(hc[k]);
                        if (!(ha.A > 0 && ha.s > 0)) return;
                        const wMax = gc * 2 * mm(mm(ha.A)) / mm(ha.s);
                        const xFace = mm((j === 0 ? cell.x0 : cell.x1) - fm.x0mm);
                        const a = j === 0 ? xFace : xFace - mm(ha.s), b = j === 0 ? xFace + mm(ha.s) : xFace;
                        items.push({ target: id, kind: 'dist', a: +a.toFixed(4), b: +b.toFixed(4), w1: +(j === 0 ? wMax : 0).toFixed(4), w2: +(j === 0 ? 0 : wMax).toFixed(4), dir: 'gravity' });
                        text.push(`  헌치 ${i + 1}련 ${k}: A = ${mm(mm(ha.A)).toFixed(4)} m², 삼각분포 w = 2γA/s = ${f3(wMax)} kN/m (구간 ${f3(a)}~${f3(b)} m)`);
                    });
                });
            }
        };
        slabSW('bottom', mm(g.LT), '하부슬래브', 'bot');
        if (hasTop) slabSW('top', mm(g.UT), '상부슬래브', 'top');
        if (fm.group('middle')) slabSW('middle', mm(g.MT), '중간슬래브', 'mid');
        for (const w of walls) {
            const clear = w.id.startsWith('midU') ? mm(g.H - g.MH - g.MT) : g.kind === 'DOUBLE' && w.id.startsWith('mid:') ? mm(g.MH) : g.kind === 'U' ? mm(g.H) : mm(g.H);
            const tAvg = g.kind === 'U' ? (mm(g.WB) + mm(g.WT)) / 2 : w.t;
            const ww = gc * tAvg * w.colFactor * clear / wallH(w);
            items.push({ target: w.id, kind: 'dist', w1: +ww.toFixed(4), w2: +ww.toFixed(4), dir: 'gravity' });
            text.push(`${w.label}: w = γc × t${w.colFactor < 1 ? ' × (기둥 환산비 Σt/Lb)' : ''} × (순높이/부재길이) = ${gc} × ${f3(tAvg)}${w.colFactor < 1 ? ' × ' + w.colFactor.toFixed(3) : ''} × ${f3(clear)}/${f3(wallH(w))} = ${f3(ww)} kN/m`);
        }
        // U형 덮개 (단면 제원 > 기타제원): 덮개 하중 kN/m 를 양 측벽 상단에 각각 절점하중으로 (덮개 받침 반력으로 봄)
        const cov = g.kind === 'U' && g.sec && g.sec.cover;
        if (cov && cov.use && +cov.load > 0) {
            const P = +cov.load;
            for (const w of walls.filter(x => x.id === 'left' || x.id === 'right')) {
                items.push({ target: w.id, kind: 'point', pos: +wallH(w).toFixed(4), P: +P.toFixed(4), dir: 'gravity' });
            }
            text.push(`덮개 하중: P = ${f3(P)} kN/m → 좌·우 측벽 상단 절점에 각각 ${f3(P)} kN`);
        }
        if (wing) {
            const P = gc * wing.w * wing.t;
            items.push({ target: 'bottom', kind: 'point', pos: 0, P: +P.toFixed(4), dir: 'gravity' });
            items.push({ target: 'bottom', kind: 'point', pos: L, P: +P.toFixed(4), dir: 'gravity' });
            text.push(`부상방지저판 (양측): P = γc × brW × t = ${gc} × ${f3(wing.w)} × ${f3(wing.t)} = ${f3(P)} kN (하부슬래브 양 끝 절점)`);
        }
        add({ key: 'SW', name: '구체자중', cat: '고정하중', item: 'D', items, text });
    }

    // ── PAVE / PAVEW 상부고정하중 ──
    // part: 'all' 포장+몰탈+토사+상재 (강도설계법 PAVE), 'dw' 포장+몰탈+상재 (한계상태 DW), 'ev' 토사 (한계상태 EV)
    const paveCase = (withGW, part = 'all') => {
        const items = [], text = [];
        const hDry = withGW ? Math.max(0, Math.min(hs, zw - tp - (zw < Infinity ? 0 : 0))) : hs;
        const hWet = withGW ? Math.max(0, hs - hDry) : 0;
        const useDW = part !== 'ev', useEV = part !== 'dw';
        const qsoil = useEV ? alpha * (cu.gFill * hDry + cu.gFillSub * hWet) : 0;
        const q = (useDW ? alphaDW * (qp + qm) + sur : 0) + qsoil;
        text.push(`검토단면 ${cond.name}: 토피 = ${f3(zTop)} m (지반고 EL.${f3(Gel)} − 구조물상단 EL.${f3(topEl)})`);
        if (useDW && qp > 0) text.push(`포장: ${cond.pave.lines.join(', ')} kN/m²`);
        if (useDW && qm > 0) text.push(`방수몰탈: ${f3(tm)} × ${env.gMortar} = ${f3(qm)} kN/m²`);
        if (useDW && alphaDW !== 1 && qp + qm > 0) text.push(`포장·몰탈 할증: α × ${f3(qp + qm)} = ${f3(alphaDW)} × ${f3(qp + qm)} = ${f3(alphaDW * (qp + qm))} kN/m² (α = ${alphaTxt})`);
        if (!useEV) { /* 토사 없음 */ }
        else if (withGW && hWet > 0) text.push(`토사: α × (γt × ${f3(hDry)} + γsub × ${f3(hWet)}) = ${alpha} × (${cu.gFill} × ${f3(hDry)} + ${cu.gFillSub} × ${f3(hWet)}) = ${f3(qsoil)} kN/m²`);
        else text.push(`토사: α × γt × h = ${alpha} × ${cu.gFill} × ${f3(hDry)} = ${f3(qsoil)} kN/m²${alpha !== 1 ? ` (연직토압할증계수 α${d.live.vAuto ? ` = ${alphaTxt}` : ''})` : ''}`);
        if (useDW && sur) text.push(`상재고정하중: ${f3(sur)} kN/m²`);
        text.push(`합계 q = ${f3(q)} kN/m²`);
        if (hasTop) {
            items.push({ target: 'top', kind: 'dist', w1: +q.toFixed(4), w2: +q.toFixed(4), dir: 'gravity' });
            items.push({ target: 'top', kind: 'point', pos: 0, P: +(q * WLh).toFixed(4), dir: 'gravity' });
            items.push({ target: 'top', kind: 'point', pos: L, P: +(q * WRh).toFixed(4), dir: 'gravity' });
        }
        if (wing && useEV) {
            // 부상방지저판 위 흙기둥 (지표 ~ 저판 상면)
            const zWing = Gel - (botEl + wing.t);
            const sv = stressFn({ tp, qp, gamma: cu.gBack, gammaSub: withGW ? cu.gBackSub : cu.gBack, zw: withGW ? zw : Infinity, extra: sur })(zWing);
            const P = sv * wing.w;
            items.push({ target: 'bottom', kind: 'point', pos: 0, P: +P.toFixed(4), dir: 'gravity' });
            items.push({ target: 'bottom', kind: 'point', pos: L, P: +P.toFixed(4), dir: 'gravity' });
            text.push(`부상방지저판 상부 흙: σv(${f3(zWing)} m) × brW = ${f3(sv)} × ${f3(wing.w)} = ${f3(P)} kN (양측)`);
        }
        return { items, text };
    };
    if (lsd) {
        // 한계상태설계법: 포장(DW)과 연직토압(EV)의 하중계수가 다르므로 나눈다 (ACulvert DEAD-DW / DEAD-EV / DEADW-EV)
        add({ key: 'DW', name: '포장하중 (DW)', cat: '고정하중', item: 'Hv', ...paveCase(false, 'dw') });
        add({ key: 'EV', name: '연직토압 (EV) : 지하수無', cat: '고정하중', item: 'Hv', gw: 'no', ...paveCase(false, 'ev') });
        add({ key: 'EVW', name: '연직토압 (EV) : 지하수有', cat: '고정하중', item: 'Hv', gw: 'yes', ...paveCase(true, 'ev') });
    } else {
        const a = paveCase(false);
        add({ key: 'PAVE', name: '상부고정하중 : 지하수無', cat: '고정하중', item: 'Hv', gw: 'no', ...a });
        const b = paveCase(true);
        add({ key: 'PAVEW', name: '상부고정하중 : 지하수有', cat: '고정하중', item: 'Hv', gw: 'yes', ...b });
    }

    // ── WATERV 연직수압 (상부) ──
    {
        const items = [], text = [];
        const hTop = gwlAbove(topEl);
        if (hasTop && hTop > 0) {
            const q = gw * hTop;
            items.push({ target: 'top', kind: 'dist', w1: +q.toFixed(4), w2: +q.toFixed(4), dir: 'gravity' });
            items.push({ target: 'top', kind: 'point', pos: 0, P: +(q * WLh).toFixed(4), dir: 'gravity' });
            items.push({ target: 'top', kind: 'point', pos: L, P: +(q * WRh).toFixed(4), dir: 'gravity' });
            text.push(`상부 연직수압 = γw × hw = ${gw} × ${f3(hTop)} = ${f3(q)} kN/m²`);
        } else text.push('지하수위가 구조물 상단보다 낮으므로 상부 연직수압 없음');
        if (wing && gwlAbove(botEl + wing.t) > 0) {
            const P = gw * gwlAbove(botEl + wing.t) * wing.w;
            items.push({ target: 'bottom', kind: 'point', pos: 0, P: +P.toFixed(4), dir: 'gravity' });
            items.push({ target: 'bottom', kind: 'point', pos: L, P: +P.toFixed(4), dir: 'gravity' });
            text.push(`부상방지저판 상면 수압 = ${gw} × ${f3(gwlAbove(botEl + wing.t))} × ${f3(wing.w)} = ${f3(P)} kN (양측)`);
        }
        add({ key: 'WATERV', name: '연직수압', cat: '수압', item: 'Hv', gw: 'yes', items, text });
    }

    // ── 활하중 ──
    const moving = hasTop && isMoving(d) ? movingLive(d, { ...movingInfo(c, g, L, WLh0, WRh0), exposed: hs <= 1e-6 }) : null;
    let live = moving ? { q: 1, lines: moving.lines, impact: moving.i } : liveSurcharge(d, zTop);
    // 한계상태설계법 도로 상재하중: KL-510 토피표 (D/Bo ≥ 0.5, ACulvert). D/Bo < 0.5 는 윤하중 분포식 그대로
    if (lsd && !moving && d.live.kind === '도로' && Bo > 0 && zTop / Bo >= 0.5) {
        const q = kl510(zTop);
        live = { q, impact: 0, lines: [`노면 활하중 (KL-510, 도로설계편람 토피표 ${KL510_TABLE.map(([z, v]) => `${z}${z === 3.5 ? ' 이상' : ''}→${v}`).join(', ')} kN/m², 중간 값은 상위 값)`,
            `D / Bo = ${f3(zTop)} / ${f3(Bo)} = ${f3(zTop / Bo)} ≥ 0.5 → Wl1 = ${f3(q)} kN/m²`] };
    }
    if (moving) {
        const v0 = moving.variants[0] || { items: [] };
        add({
            key: 'LIVEMV', name: '이동하중 (DB/DL)', cat: '활하중', item: 'L', items: v0.items.map(x => ({ ...x })),
            moving: moving.variants, text: [...moving.lines, `(하중재하도는 첫 위치 '${v0.name || '-'}' 를 표시)`],
        });
    } else if (hasTop) {
        const q = live.q;
        const mk = (a, b) => {
            const it = [{ target: 'top', kind: 'dist', w1: +q.toFixed(4), w2: +q.toFixed(4), dir: 'gravity' }];
            if (a != null) Object.assign(it[0], { a: +a.toFixed(4), b: +b.toFixed(4) });
            if (a == null || a <= 1e-9) it.push({ target: 'top', kind: 'point', pos: 0, P: +(q * WLh).toFixed(4), dir: 'gravity' });
            if (b == null || b >= L - 1e-9) it.push({ target: 'top', kind: 'point', pos: L, P: +(q * WRh).toFixed(4), dir: 'gravity' });
            return it;
        };
        add({ key: 'LIVEFU', name: '활하중', cat: '활하중', item: 'L', items: mk(), text: [...live.lines, `상부슬래브 전폭 재하 q = ${f3(q)} kN/m²`] });
        add({ key: 'LIVEFUL', name: '편재활하중(좌)', cat: '활하중', item: 'L', ecc: true, alt: { group: 'live', opt: 'L' }, items: mk(0, L / 2), text: [...live.lines, `상부슬래브 좌측 1/2 (0 ~ ${f3(L / 2)} m) 재하`] });
        add({ key: 'LIVEFUR', name: '편재활하중(우)', cat: '활하중', item: 'L', ecc: true, alt: { group: 'live', opt: 'R' }, items: mk(L / 2, L), text: [...live.lines, `상부슬래브 우측 1/2 (${f3(L / 2)} ~ ${f3(L)} m) 재하`] });
    }
    const kk = culvertK(d);
    {
        const Kh = d.live.kind === '철도' && d.opt.railK04 ? 0.4 : kk.K0;
        // 한계상태: 측벽 수평 활하중 Wl2 = Wl1·Ko (ACulvert), 강도설계: 10·Ko
        const qv = lsd && !moving ? live.q : 10;
        const q = d.live.hLive ? (live.q > 0 ? qv : 0) * Kh : 0;
        const items = [];
        if (q > 0) for (const w of outerWalls) items.push({ target: w.id, kind: 'dist', w1: +q.toFixed(4), w2: +q.toFixed(4), dir: 'normal' });
        const kTxt = `K${d.live.kind === '철도' && d.opt.railK04 ? '(0.4)' : 'o'}`;
        add({
            key: 'LIVEFUH', name: '활하중에 의한 수평토압', cat: '토압', item: 'Hh', items,
            text: d.live.hLive ? [lsd && !moving ? `활하중에 의한 수평토압 Wl2 = Wl1 × ${kTxt} = ${f3(qv)} × ${f3(Kh)} = ${f3(q)} kN/m² (양측벽)` : `활하중에 의한 수평토압 = 10 × ${kTxt} = 10 × ${f3(Kh)} = ${f3(q)} kN/m² (양측벽)`] : ['활하중에 의한 수평토압 적용 안함'],
        });
        // 한계상태: 상재활하중 LS (등가 높이, KDS 18 80 05 표 1.7-3), q = Ko·γ·Heq 양측벽 등분포 (ACulvert LIVEA-B)
        if (lsd && outerWalls.length) {
            const Hw = Gel - botEl;
            const heq = heqOf(Hw);
            const qs = kk.K0 * cu.gBack * heq;
            const it = outerWalls.map(w => ({ target: w.id, kind: 'dist', w1: +qs.toFixed(4), w2: +qs.toFixed(4), dir: 'normal' }));
            add({
                key: 'LIVEAB', name: '상재활하중 (LS)', cat: '토압', item: 'Hh', items: it,
                text: [`벽체 높이 H = 지반고 − 구조물 하단 = ${f3(Gel)} − ${f3(botEl)} = ${f3(Hw)} m → Heq = ${f3(heq)} m (KDS 18 80 05 표 1.7-3: ${HEQ_TABLE.map(([h, v]) => `${h}→${v}`).join(', ')}, 6.0 이상 1.15)`,
                    `q = Ko × γ × Heq = ${f3(kk.K0)} × ${f3(cu.gBack)} × ${f3(heq)} = ${f3(qs)} kN/m² (양측벽)`],
            });
        }
    }

    // ── 수평토압 ──
    const yTopFrame = Math.max(...walls.map(w => w.y1));
    const soilCase = (withGW, side = 'both') => {
        const sv = stressFn({ tp, qp, gamma: cu.gBack, gammaSub: withGW ? cu.gBackSub : cu.gBack, zw: withGW ? zw : Infinity, extra: sur });
        const K = kk.K;
        const items = [];
        const text = [`토압계수: ${kk.label}`, `σh(z) = K × σv(z), σv = 포장 ${f3(qp)} kN/m² + γ${withGW ? '(지하수위 아래 γsub)' : ''} × z${sur ? ' + 상재 ' + f3(sur) : ''}`];
        for (const w of outerWalls) {
            const factor = side === 'both' ? 1 : ((side === 'L') === (w.id === 'left') ? 1 : 0.5);
            const yw = withGW && zw < Infinity ? (Gel - zw) - (botEl + mm(fm.yBmm)) : null;
            const fn = (y) => K * factor * sv(zOfY(y));
            items.push(...wallItems(w.id, w.L, fn, yw != null ? [yw] : [], 'normal'));
            text.push(`${w.label}${factor !== 1 ? ' (편토압 50%)' : ''}: 하단 z=${f3(zOfY(0))} m → ${f3(fn(0))} kN/m², 상단 z=${f3(zOfY(w.L))} m → ${f3(fn(w.L))} kN/m²`);
        }
        return { items, text };
    };
    add({ key: 'SOILBO', name: '양토압 : 지하수無', cat: '토압', item: 'Hh', gw: 'no', ...soilCase(false) });
    add({ key: 'SOILBOW', name: '양토압 : 지하수有', cat: '토압', item: 'Hh', gw: 'yes', ...soilCase(true) });
    add({ key: 'SOILUL', name: '편토압(좌) : 지하수無', cat: '토압', item: 'Hh', gw: 'no', ecc: true, alt: { group: 'soil', opt: 'L' }, ...soilCase(false, 'L') });
    add({ key: 'SOILUR', name: '편토압(우) : 지하수無', cat: '토압', item: 'Hh', gw: 'no', ecc: true, alt: { group: 'soil', opt: 'R' }, ...soilCase(false, 'R') });
    add({ key: 'SOILULW', name: '편토압(좌) : 지하수有', cat: '토압', item: 'Hh', gw: 'yes', ecc: true, alt: { group: 'soil', opt: 'L' }, ...soilCase(true, 'L') });
    add({ key: 'SOILURW', name: '편토압(우) : 지하수有', cat: '토압', item: 'Hh', gw: 'yes', ecc: true, alt: { group: 'soil', opt: 'R' }, ...soilCase(true, 'R') });

    // ── WATERH 수평수압 ──
    {
        const items = [], text = [];
        if (cond.gwOn) {
            const yw = (cond.gwlEl) - (botEl + mm(fm.yBmm));    // 지하수위의 프레임 높이
            for (const w of outerWalls) {
                const fn = (y) => gw * Math.max(0, yw - y);
                items.push(...wallItems(w.id, w.L, fn, [yw], 'normal'));
                text.push(`${w.label}: p = γw × (GWL − y): 하단 ${f3(fn(0))} kN/m², 상단 ${f3(fn(w.L))} kN/m²`);
            }
        } else text.push('지하수위 미고려');
        add({ key: 'WATERH', name: '수평수압', cat: '수압', item: 'Hh', gw: 'yes', items, text });
    }

    // ── BUOYANCY 부력 (양압력) ──
    {
        const items = [], text = [];
        const hw = gwlAbove(botEl);
        if (hw > 0) {
            const u = gw * hw;
            items.push({ target: 'bottom', kind: 'dist', w1: +(-u).toFixed(4), w2: +(-u).toFixed(4), dir: 'gravity' });
            const ext = wing ? wing.w : 0;
            items.push({ target: 'bottom', kind: 'point', pos: 0, P: +(-u * (WLh + ext)).toFixed(4), dir: 'gravity' });
            items.push({ target: 'bottom', kind: 'point', pos: L, P: +(-u * (WRh + ext)).toFixed(4), dir: 'gravity' });
            text.push(`양압력 u = γw × hw = ${gw} × ${f3(hw)} = ${f3(u)} kN/m² (상향)`);
        } else text.push('지하수위가 구조물 하단보다 낮으므로 부력 없음');
        add({ key: 'BUOYANCY', name: '부력', cat: '수압', item: 'F', gw: 'yes', items, text });
    }

    // ── 온도 / 건조수축 ──
    {
        const tTargets = (bottom) => fm.groups.filter(q => bottom || q.id !== 'bottom').map(q => q.id);
        if (T.on) {
            const grad = T.gradOn ? +T.grad || 0 : 0;
            add({ key: 'TEMPPLUS', name: '온도변화(+)', cat: '온도하중', item: 'T', alt: { group: 'temp', opt: '+' }, items: [], temp: { dT: +T.dT, grad, targets: tTargets(T.tempBottom) }, text: [`균일 온도변화 +${T.dT} °C${grad ? `, 상하면 온도차 ${grad} °C` : ''}${T.tempBottom ? '' : ' (하부슬래브 제외)'}`] });
            add({ key: 'TEMPMINUS', name: '온도변화(-)', cat: '온도하중', item: 'T', alt: { group: 'temp', opt: '-' }, items: [], temp: { dT: -T.dT, grad: -grad, targets: tTargets(T.tempBottom) }, text: [`균일 온도변화 −${T.dT} °C${grad ? `, 상하면 온도차 −${grad} °C` : ''}`] });
        }
        if (T.shrinkOn) {
            add({ key: 'SHRINK', name: '건조수축', cat: '온도하중', item: 'T', items: [], temp: { dT: -(+T.shrink), grad: 0, targets: tTargets(T.shrinkBottom) }, text: [`건조수축: 등가 온도강하 −${T.shrink} °C${T.shrinkBottom ? '' : ' (하부슬래브 제외)'}`] });
        }
    }

    // ── 지진 ──
    const kind = g.kind === 'U' ? 'U' : 'BOX';
    const s = seisFor(d, kind);
    if (s && s.on) {
        const dirs = d.opt.eqDir === '양쪽에서 재하' ? ['L', 'R'] : d.opt.eqDir === '우측에서 좌측으로 재하' ? ['R'] : ['L'];
        const multi = dirs.length > 1;
        const method = kind === 'U' ? '등가정적하중법' : s.method;
        if (method === '응답변위법') {
            const rd = responseDisp(d, cond, kind);
            const Hs = mm(g.Htot);
            // KDS (ACulvert 한계상태): 상·하부슬래브 심도는 부재 중심선, 그 외에는 외면
            const zB = rd.kds ? zOfY(0) : Gel - botEl;
            const zT = rd.kds && hasTop ? zOfY(fm.group('top').y) : Gel - topEl;
            // 측벽 지반반력계수 Kh = 1/0.3·α·E·(H/0.3)^(-3/4) — 동적 Ed 면 지층별 (α = 지진시 α), 아니면 평균 E0 (α = 1)
            const khOf = (L) => 1 / 0.3 * rd.alphaE * (rd.dyn ? L.Ed : rd.E0) * Math.pow(Math.max(0.3, Hs) / 0.3, -0.75);
            const wallLayers = rd.layers.filter(L => L.z1 > zT + 1e-9 && L.z0 < zB - 1e-9);
            const khMid = khOf(rd.at((zT + zB) / 2));
            const khAt = (zz) => khOf(rd.at(zz));
            const inertiaKH = !rd.kds && /KH/.test(d.opt.eqInertia || '');
            for (const dirLR of dirs) {
                const sg = dirLR === 'L' ? 1 : -1;
                const items = [];
                const text = [...rd.lines];
                text.push(`6) 측벽 지반반력계수 (α = ${rd.alphaE}) : Bh = √(H × H) = ${f3(Hs)} m`);
                if (rd.dyn) {
                    for (const L of (wallLayers.length ? wallLayers : [rd.at((zT + zB) / 2)])) {
                        const kh = khOf(L), kss = kh / 3;
                        text.push(`  ${L.name} : Kh = 1/0.3 × ${rd.alphaE} × ${L.Ed.toFixed(1)} × (${f3(Hs)}/0.3)^(-3/4) = ${kh.toFixed(0)} kN/m³, Kss = Kh/3 = ${kss.toFixed(0)} kN/m³`);
                    }
                    text.push(`  (해석 모델 측벽 스프링 Kh = ${khMid.toFixed(0)} kN/m³ : 측벽 중앙 심도 지층)`);
                } else {
                    text.push(`  Kh = E0/0.3 × (H/0.3)^(-3/4) = ${rd.E0.toFixed(0)}/0.3 × (${f3(Hs)}/0.3)^(-3/4) = ${khMid.toFixed(0)} kN/m³, Kss = Kh/3 = ${(khMid / 3).toFixed(0)} kN/m³`);
                }
                const uB = rd.u(zB);
                const nSeg = rd.kds ? 6 : 1;   // ACulvert: 측벽 6 분할 절점값
                for (const w of outerWalls) {
                    const fn = (y) => sg * khAt(zOfY(y)) * (rd.u(zOfY(y)) - uB);
                    items.push(...wallItems(w.id, w.L, fn, Array.from({ length: nSeg - 1 }, (_, k) => w.L * (k + 1) / nSeg), 'x'));
                }
                if (rd.kds && hasTop) {
                    // 상부슬래브 지반변위 하중 Po = Ksb × (U(zU) − U(zB)), Ksb = Kv/3, Kv = 1/0.3·α·Ed·(Bv/0.3)^(-3/4)
                    // Bv = √(B × min(B, L)), L = 블록 길이 (ACulvert: 수로암거 L ≥ B → √(B·B), 당진 수문#2 B 17.5·L 10 → 13.23)
                    const jL = c.joints && c.joints[cond.bi + 1] ? +c.joints[cond.bi + 1].dist : 0;
                    const Lb = jL > 0 ? Math.min(Bo, jL) : Bo;
                    const Bv = Math.max(0.3, Math.sqrt(Bo * Lb)), Lt = rd.at(zT);
                    const kv = 1 / 0.3 * rd.alphaE * Lt.Ed * Math.pow(Bv / 0.3, -0.75), ksb = kv / 3;
                    const Po = ksb * (rd.u(zT) - uB);
                    items.push({ target: 'top', kind: 'dist', w1: +(sg * Po).toFixed(4), w2: +(sg * Po).toFixed(4), dir: 'x' });
                    text.push(`6-1) 상부슬래브 지반반력계수 : Bv = √(B × ${Lb < Bo ? 'L' : 'B'}) = √(${f3(Bo)} × ${f3(Lb)}) = ${f3(Bv)} m, Kv = 1/0.3 × ${rd.alphaE} × ${Lt.Ed.toFixed(1)} × (${f3(Bv)}/0.3)^(-3/4) = ${kv.toFixed(2)} kN/m³, Ksb = Kv/3 = ${ksb.toFixed(2)} kN/m³`);
                    text.push(`  상부슬래브 지반변위 하중 Po = Ksb × (U(zU) − U(zB)) = ${ksb.toFixed(2)} × (${rd.u(zT).toFixed(6)} − ${uB.toFixed(6)}) = ${f3(Po)} kN/m²`);
                }
                text.push(`7) 지반변위 : U(z) = 2/π² × Sv × TG × cos(πz / 2H), 상부슬래브 심도 zU = ${f3(zT)} m, 하부슬래브 심도 zB = ${f3(zB)} m`);
                text.push(`  U(zU) = 2/π² × ${f3(rd.Sv)} × ${f3(rd.Tg)} × cos(π × ${f3(zT)} / (2 × ${f3(rd.H)})) = ${(rd.u(zT)).toFixed(6)} m`);
                text.push(`  U(zB) = 2/π² × ${f3(rd.Sv)} × ${f3(rd.Tg)} × cos(π × ${f3(zB)} / (2 × ${f3(rd.H)})) = ${uB.toFixed(6)} m`);
                text.push(`8) 측벽 지반변위 하중 P(z) = Kh × (U(z) − U(zB))`);
                const nz = 6;
                for (let k = 0; k <= nz; k++) {
                    const zz = zT + (zB - zT) * k / nz;
                    const du = rd.u(zz) - uB;
                    text.push(`  z = ${f3(zz)} m : Kh = ${khAt(zz).toFixed(0)}, U(z) = ${rd.u(zz).toFixed(5)}, ΔU = ${du.toFixed(6)} m → P = ${f3(khAt(zz) * du)} kN/m²`);
                }
                const tU = rd.tau(zT), tB = rd.tau(zB), tS = (tU + tB) / 2;
                if (hasTop) items.push({ target: 'top', kind: 'dist', w1: +(sg * tU).toFixed(4), w2: +(sg * tU).toFixed(4), dir: 'x' });
                items.push({ target: 'bottom', kind: 'dist', w1: +(-sg * tB).toFixed(4), w2: +(-sg * tB).toFixed(4), dir: 'x' });
                // 측벽 주면전단력: 상·하부슬래브 전단(좌→우: 상부 +x, 하부 −x)의 짝힘과 평형 → 좌측벽 ↓, 우측벽 ↑ (ACulvert COLMS)
                if (outerWalls[0]) items.push({ target: 'left', kind: 'dist', w1: +(sg * tS).toFixed(4), w2: +(sg * tS).toFixed(4), dir: 'gravity' });
                if (outerWalls[1]) items.push({ target: 'right', kind: 'dist', w1: +(-sg * tS).toFixed(4), w2: +(-sg * tS).toFixed(4), dir: 'gravity' });
                text.push(`9) 주면 전단력 τ(z) = Gd / (πH) × Sv × TG × sin(πz / 2H)`);
                text.push(`  τU = ${rd.Gat(zT).toFixed(1)} / (π × ${f3(rd.H)}) × ${f3(rd.Sv)} × ${f3(rd.Tg)} × sin(π × ${f3(zT)} / (2 × ${f3(rd.H)})) = ${f3(tU)} kN/m²${rd.dyn ? ` (${rd.at(zT).name})` : ''}`);
                text.push(`  τB = ${rd.Gat(zB).toFixed(1)} / (π × ${f3(rd.H)}) × ${f3(rd.Sv)} × ${f3(rd.Tg)} × sin(π × ${f3(zB)} / (2 × ${f3(rd.H)})) = ${f3(tB)} kN/m²${rd.dyn ? ` (${rd.at(zB).name})` : ''}`);
                text.push(`  측벽 τS = (τU + τB) / 2 = (${f3(tU)} + ${f3(tB)}) / 2 = ${f3(tS)} kN/m²`);
                // 관성력
                text.push(rd.kds
                    ? `10) 구체 관성력 fi = ti × γc × KH × Cu, Cu = 1 − (KH − S)/(KH × H) × z = 1 − ${((rd.KH - rd.S) / (rd.KH * rd.H)).toFixed(5)} × z, KH = ${f3(rd.KH)}`
                    : inertiaKH
                    ? `10) 구체 관성력 fi = ti × γc × KH × (1 − 0.015 × zi), KH = Ca = ${f3(rd.Ca)}`
                    : `10) 구체 관성력 fi = ti × γc × kh(zi), kh(z) = a(z)/g, a(z) = (2π/TG)² × U(z)`);
                for (const gr of fm.groups) {
                    const zc = gr.kind === 'slab' ? zOfY(gr.y) : zOfY((gr.y0 + gr.y1) / 2);
                    const kh = rd.kds ? rd.KH * rd.Cu(zc) : inertiaKH ? rd.Ca * Math.max(0, 1 - 0.015 * zc) : rd.acc(zc) / G_ACC;
                    const t = gr.kind === 'wall' ? gr.t * gr.colFactor : gr.t;
                    const w = sg * kh * gc * t;
                    if (rd.kds && gr.kind === 'wall') {
                        // 측벽 관성력: 6 분할 절점 심도의 Cu 로 선형 분포 (ACulvert)
                        const fw = (y) => sg * rd.KH * rd.Cu(zOfY((gr.y0 || 0) + y)) * gc * t;
                        items.push(...wallItems(gr.id, gr.L, fw, Array.from({ length: 5 }, (_, k) => gr.L * (k + 1) / 6), 'x'));
                    } else items.push({ target: gr.id, kind: 'dist', w1: +w.toFixed(4), w2: +w.toFixed(4), dir: 'x' });
                    text.push(rd.kds
                        ? `  ${gr.label} : ${f3(t)} × ${gc} × ${f3(rd.KH)} × ${f4(rd.Cu(zc))} (z = ${f3(zc)} m) = ${f3(Math.abs(w))} kN/m²`
                        : inertiaKH
                        ? `  ${gr.label} : ${f3(t)} × ${gc} × ${f3(rd.Ca)} × (1 − 0.015 × ${f3(zc)}) = ${f3(Math.abs(w))} kN/m²`
                        : `  ${gr.label} : z = ${f3(zc)} m, kh = ${f4(kh)} → ${f3(t)} × ${gc} × ${f4(kh)} = ${f3(Math.abs(w))} kN/m²`);
                }
                const khSoil = khMid;
                add({ key: multi ? `EQ${dirLR}` : 'EQ', name: `지진하중(응답변위법${multi ? (dirLR === 'L' ? ', 좌→우' : ', 우→좌') : ''})`, cat: '지진하중', item: 'E', alt: multi ? { group: 'eq', opt: dirLR } : null, items, text, seis: { method, kh: khSoil, Tg: rd.Tg, Sv: rd.Sv, H: rd.H, A: rd.A, dir: dirLR } });
            }
        } else {
            const kh = s.A * (+s.khRate || 100) / 100;
            const phi = cu.phiBack;
            const kae = KaeMO(phi, 0, 0, 0, kh, 0);
            const ka = KaRankine(phi);
            const dK = isFinite(kae) ? Math.max(0, kae - ka) : 0;
            const sv = stressFn({ tp, qp, gamma: cu.gBack, gammaSub: cu.gBack, zw: Infinity });
            for (const dirLR of dirs) {
                const sg = dirLR === 'L' ? 1 : -1;
                const items = [], text = [`등가정적하중법: kh = A × 적용률 = ${s.A} × ${s.khRate}% = ${kh.toFixed(4)}`];
                for (const gr of fm.groups) {
                    const t = gr.kind === 'wall' ? gr.t * gr.colFactor : gr.t;
                    const w = sg * kh * gc * t;
                    items.push({ target: gr.id, kind: 'dist', w1: +w.toFixed(4), w2: +w.toFixed(4), dir: 'x' });
                }
                if (hasTop) {
                    const qv = qp + qm + cu.gFill * hs;
                    const w = sg * kh * qv;
                    items.push({ target: 'top', kind: 'dist', w1: +w.toFixed(4), w2: +w.toFixed(4), dir: 'x' });
                    text.push(`상부 토피 관성력 = kh × ${f3(qv)} = ${f3(Math.abs(w))} kN/m`);
                }
                text.push(`구체 관성력 = kh × γc × t (각 부재, 수평)`);
                const push = outerWalls.find(w => w.id === (dirLR === 'L' ? 'left' : 'right'));
                if (push && dK > 0) {
                    items.push(...wallItems(push.id, push.L, (y) => dK * sv(zOfY(y)), [], 'normal'));
                    text.push(`지진시 토압증분 (Mononobe-Okabe): KAE = ${f3(kae)}, Ka = ${f3(ka)}, ΔK = ${f3(dK)} → ${push.label}`);
                }
                add({ key: multi ? `EQ${dirLR}` : 'EQ', name: `지진하중(등가정적${multi ? (dirLR === 'L' ? ', 좌→우' : ', 우→좌') : ''})`, cat: '지진하중', item: 'E', alt: multi ? { group: 'eq', opt: dirLR } : null, items, text, seis: { method: '등가정적하중법', kh, A: s.A, dir: dirLR } });
            }
        }
        if (method === '응답변위법' && s.eqSoil) {
            const sv = stressFn({ tp, qp, gamma: cu.gBack, gammaSub: cu.gBack, zw: Infinity });
            const kh = s.A;
            const kae = KaeMO(cu.phiBack, 0, 0, 0, kh, 0), ka = KaRankine(cu.phiBack);
            const dK = isFinite(kae) ? Math.max(0, kae - ka) : 0;
            const items = [];
            const w0 = outerWalls[0];
            if (w0 && dK > 0) items.push(...wallItems(w0.id, w0.L, (y) => dK * sv(zOfY(y)), [], 'normal'));
            add({ key: 'EQSOIL', name: '지진시 토압', cat: '토압', item: 'E', items, text: [`지진시 토압증분 ΔK = KAE − Ka = ${f3(kae)} − ${f3(ka)} = ${f3(dK)} (kh = A = ${kh})`] });
        }
    }

    // ── 사용자 하중 / 덮어쓰기 ──
    for (const u of ld.user || []) {
        if (!u || !u.key) continue;
        // alt: 지진 방향별 사용자 하중 ({group:'eq', opt:'L'|'R'}) — 같은 방향의 자동 지진하중과만 조합된다
        const alt = u.alt && u.alt.group && u.alt.opt ? { group: u.alt.group, opt: u.alt.opt } : null;
        add({ key: u.key, name: u.name || u.key, cat: u.cat || '사용자하중', item: u.item || 'D', alt, items: (u.items || []).map(x => ({ ...x })), text: ['사용자 정의 하중'], user: true });
    }
    // 설계항목: 한계상태설계법은 DC/DW/EH/EV/LL/WA/TU/EQ 로. 덮어쓰기는 현재 설계법의 항목 기호일 때만
    const validItems = new Set(lsd ? LSD_ITEM_CODES : STR_ITEM_CODES);
    for (const it of (lsd ? (c.loadCombLsd || {}).items : (c.loadComb || {}).items) || []) if (it && it.code) validItems.add(it.code);
    for (const cs of cases) {
        if (lsd) cs.item = lsdItem(cs);
        const ov = ld.itemOver && ld.itemOver[cs.key];
        if (ov && validItems.has(ov)) cs.item = ov;
        if (ld.over && Array.isArray(ld.over[cs.key])) {
            cs.items = ld.over[cs.key].map(x => ({ ...x }));
            cs.text = [...cs.text, '※ 사용자 입력 하중으로 대체됨'];
            cs.overridden = true;
        }
    }
    return cases;
}

/** 하중 케이스 메타데이터만 (조합 생성용) */
export function caseCatalog(p, c, checkIndex = 0) {
    return loadCases(p, c, checkIndex).map(({ items, text, moving, ...m }) => ({ ...m, moving: !!moving }));
}

/** 보고서용 텍스트 */
export function loadReport(p, c, checkIndex = 0) {
    const cs = loadCases(p, c, checkIndex);
    const out = [];
    for (const k of cs) {
        out.push(`■ ${k.name} (${k.mark}) [${k.item}]`);
        for (const t of k.text) out.push('   ' + t);
    }
    return out.join('\n');
}

/** 하중 케이스 합력 검산 (연직 kN/m, 수평 kN/m) */
export function caseResultant(cs, fm) {
    let V = 0, Hx = 0;
    for (const it of cs.items) {
        const gr = fm.group(it.target);
        if (!gr) continue;
        let F;
        if (it.kind === 'point') F = it.P;
        else {
            const a = it.a ?? 0, b = it.b ?? gr.L;
            F = (it.w1 + it.w2) / 2 * (b - a);
        }
        if (it.dir === 'gravity') V += F;
        else if (it.dir === 'x') Hx += F;
        else if (it.dir === 'normal') {
            if (it.target === 'top') V += F;
            else if (it.target === 'bottom') V -= F;
            else if (it.target === 'left') Hx += F;
            else if (it.target === 'right') Hx -= F;
        }
    }
    return { V, H: Hx };
}

export { K0 };
