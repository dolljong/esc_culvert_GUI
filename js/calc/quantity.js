// quantity.js - 수량산출 (출력 > 수량산출서 일반 / 공통 / 토공, 매뉴얼 m3 3장)
//
// ── 공개 API ────────────────────────────────────────────────────────────
//   defaultQuantityOptions()            수량산출 옵션 기본값
//   getQuantityOptions(p, ci)           project.output.quantity.byCulvert[ci] 를 기본값에 병합
//   quantities(p, opts)                 opts = { ci, ...옵션 덮어쓰기 }
//     → { ci, name, opts, trees:{ 일반, 공통, 토공 }, totals, sheets:[sheet], sheet(id) }
//        sheet = { id, name, kind:'집계'|'산근', tab, rows (표시용 2차원 배열), fig, ... }
//          집계: cols:[열 이름], items:[{ key, group, spec, sub, unit, vals:[], refs:[{sheet,key}|null], total }]
//          산근: items:[{ no, key, group, spec, sub, unit, qty, caps:[{ cap, lines:[{ mark, text, expr, value }] }] }]
//        tree node = { id (sheet id), label, kind, children }
//   quantityToExcelXml(result, { sheets:[id] (선택), refSummary, refBasis })  → SpreadsheetML 2003 XML
//   quantityToXlsx(result, 같은 옵션)  → .xlsx (Uint8Array) — 화면 출력은 이것
//   evalExpr('10.500 x 0.500 x (9.990 + 9.990) / 2')  산출근거 식 계산 ('x' = 곱하기, { } = 괄호)
//
// 산출근거 식은 m 단위 소수 3자리 숫자로 쓰고, 수량은 그 식을 계산한 값이다 (엑셀 수식과 같은 값).
// 형상은 sectionGeom / blockFrame(사각 포함 블록 길이) / earthwork / wingGeom / approachGeom / parapetGeom 을 그대로 쓴다.

import { blocks, fmtSta } from '../core/model.js';
import { sectionGeom, concreteArea, polyArea, haunchProfile } from './sectionGeom.js';
import { normalizeCross, crossShapes, crossCells, BARRIER_H } from './crossGeom.js';
import { foundRowOfBlock } from './foundType.js';
import { installedWings, integralElevation, wallSection, defaultWallDim, defaultIntegral, WING_NAMES } from './wingGeom.js';
import { getApproach, approachSection, approachPlan } from './approachGeom.js';
import { hasApproach, approachDims } from './approachRebar.js';
import { getParapet, parapetSide, parapetApplicable } from './parapetGeom.js';
import { excavationAt, getEarthwork, digStages } from './earthwork.js';
import { scheduleSummary } from './barSchedule.js';
import { pileBlock } from './pileFound.js';
import { buildXlsx, uniqueSheetName, cellRef } from '../core/xlsxWriter.js';
import { pileList } from './cipBars.js';
import { normDia, barInfo, DIAS, diaLabel, fyOfCat } from './rebar.js';
import { getDesign } from './design.js';
import { blockFrame } from './rebarPlan.js';
import { columnWalls } from './beamCol.js';

const n0 = (v) => (v != null && v !== '' && isFinite(+v) ? +v : 0);
const K = 1000;
const f3 = (v) => (Math.abs(v) < 5e-4 ? 0 : v).toFixed(3);
const f4 = (v) => (Math.abs(v) < 5e-5 ? 0 : v).toFixed(4);
const m = (mm) => f3(mm / K);

// ── 옵션 ─────────────────────────────────────────────────────────────

export const DOWEL_RULES = ['INT(L/ctc)+1', 'ROUNDUP(L/ctc)'];
export const SPACER_RULES = ['벽체/슬래브', '수직/수평'];
export const NONWOVEN_RULES = ['감싸기', 'Drain Board 면적'];
export const BASIS = ['일반수량 산출기준', '실적수량 산출기준'];
export const REBAR_MODES = ['철근직경별로 구분하여 집계', '가공조립별로 구분하여 집계'];
export const ASSEMBLY = ['보통', '복잡', '매우복잡'];
export const FORM_TYPES = ['합판3회', '합판4회', '합판6회', '유로폼', '문양거푸집', '강재거푸집', '원형거푸집'];

/** 거푸집수량옵션 [그룹, 키, 부위, 기본값] */
export const FORM_PARTS = [
    ['본체', 'slab', '슬래브/헌치', '합판3회'],
    ['본체', 'wallIn', '외측벽체(내측)', '합판3회'],
    ['본체', 'wallOut', '외측벽체(외측)', '합판3회'],
    ['본체', 'mid', '기둥(중간벽체)', '합판3회'],
    ['본체', 'mass', "Mass Con'c", '합판3회'],
    ['본체', 'cut', '차수벽', '합판3회'],
    ['본체', 'rail', '난간벽', '합판3회'],
    ['본체', 'lean', '버림콘크리트', '합판6회'],
    ['본체', 'apron', '유출입부 접속판', '합판3회'],
    ['접속슬래브', 'approach', '접속슬래브', '합판4회'],
    ['날개벽', 'wingFront', '전면', '합판3회'],
    ['날개벽', 'wingBack', '배면', '합판3회'],
    ['옹벽', 'wallFront', '벽체(전면)', '합판3회'],
    ['옹벽', 'wallBack', '벽체(배면)', '합판3회'],
    ['옹벽', 'wallFoot', '저판', '합판4회'],
    ['옹벽', 'wallKey', '전단키', '합판4회'],
    ['옹벽', 'wallLean', '버림콘크리트', '합판6회'],
    ['옹벽', 'wallFinish', '마감', '합판3회'],
];
const PART_LABEL = Object.fromEntries(FORM_PARTS.map(([, k, l]) => [k, l]));

/** 출력선택사항 [키, 이름, 기본] */
export const OUTPUT_ITEMS = [
    ['concrete', '콘크리트', true], ['pour', '콘크리트 타설', true], ['scaffold', '비계', true], ['waterstop', '지수판', true],
    ['nonwoven', '부직포', true], ['spacer', '스페이서', true], ['sealant', '실런트', true], ['waterproof', '아스팔트 방수', true],
    ['form', '거푸집', true], ['dowel', 'DOWEL BAR', true], ['styro', '스티로폼', true], ['mortar', '보호몰탈', false],
    ['shore', '본체 동바리', true], ['cjoint', '시공이음 면정리', true], ['swell', '수팽창성 지수제', true], ['pvc', 'PVC Pipe', true],
    ['drainBoard', 'Drain Board', true], ['plateLoad', '평판재하시험', true], ['hardener', '표면강화제', false], ['asmGeneral', '철근가공조립 (일반수량)', true], ['pile', '말뚝', true],
];

/** 콘크리트 부위 [키, 이름] (굵은골재최대치수 / 슬럼프) */
export const CONC_PARTS = [['base', '기초'], ['body', '구체'], ['approach', '접속슬래브'], ['lean', '버림콘크리트'], ['mass', 'MASS'], ['cip', '현장타설말뚝']];

export function defaultQuantityOptions() {
    return {
        basis: BASIS[0],
        groundFig: false,               // 삽도출력시 지반정보 출력
        rebarMode: REBAR_MODES[0],
        refSummary: false,              // 엑셀: 집계표간 셀 참조
        refBasis: true,                 // 엑셀: 산출근거 셀 참조
        rebarWaste: true,               // 철근 할증율 적용
        wallInTotal: false,             // 옹벽수량을 총괄집계표에 합산
        parapetCol: false,              // 난간벽·차수벽을 총괄집계표 별도 열로 (ACulvert '난간벽' 열)
        acuSummary: false,              // 총괄집계표 ACulvert 형식: 공종 이름(스치로폴 등), 0 인 공종도 행 고정
        earthEnds: '양단',              // 토공 터파기 끝단(암거 시·종점) 경사부: '양단' | '시점만'(ACulvert 성과품) | '없음'
        items: Object.fromEntries(OUTPUT_ITEMS.map(([k, , v]) => [k, v])),
        general: {
            shore: '강관', scaffold: '강관', scaffoldDeduct: 500,
            waterstop: '230 x 9.5', sealant: '20 x 25', styro: 20,
            oldJoint: 0, styroOld: 10, sheetWp: 'T=2mm', sheetWpW: 400,   // 신구접합(기존 암거와 연결) 개소·스티로폼 두께·시트방수 규격·폭(mm)
            shoreHaunch: false,         // 동바리 헌치 공제 (ACulvert 2025: 내공 단면적 x L, 부체#3 은 공제 안 함)
            jointFormOnce: false,       // 신축이음 마구리 거푸집 한 번만 (이음부 1 + 시점·종점, ACulvert)
            dowelRule: 'INT(L/ctc)+1',  // 다웰바 개수 'INT(L/ctc)+1' | 'ROUNDUP(L/ctc)' (ACulvert 수로암거)
            spacerRule: '벽체/슬래브',   // 스페이서 구분 '벽체/슬래브' | '수직/수평' (ACulvert 수로암거)
            wingPattern: false,         // 옹벽식 날개벽 전면 앞성토 위쪽 무늬거푸집 (ACulvert 수로암거)
            wingFill: 1000,             // 옹벽식 날개벽 앞성토 높이 (기초 하면부터, mm)
            patternAdd: 0.03,           // 무늬거푸집 면적당 콘크리트 추가 (m³/m², 3cm)
            nonwovenRule: '감싸기',      // 부직포 '감싸기' ((h x 2 + 0.1) x L) | 'Drain Board 면적'
            apronInBody: false,         // 유출입부 접속저판을 본체 철근콘크리트(구체 규격)에 포함 (ACulvert 수로암거)
            assembly: { body: '복잡', approach: '복잡', wall: '복잡', wing: '복잡' },
            agg: { base: 25, body: 25, approach: 25, lean: 40, mass: 40, cip: 25 },
            slump: { base: 15, body: 15, approach: 15, lean: 8, mass: 15, cip: 15 },
        },
        form: Object.fromEntries(FORM_PARTS.map(([, k, , v]) => [k, v])),
        formUser: {},                   // 사용자입력 (설정값이 '사용자입력' 일 때 이름)
    };
}

function merge(a, b) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return b === undefined ? a : b;
    const out = Array.isArray(a) ? a.slice() : { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = (a && typeof a[k] === 'object' && a[k] && !Array.isArray(a[k])) ? merge(a[k], v) : v;
    return out;
}

export function getQuantityOptions(p, ci = 0) {
    const q = (p && p.output && p.output.quantity) || {};
    return merge(defaultQuantityOptions(), (q.byCulvert && q.byCulvert[ci]) || {});
}

// ── 식 계산 ──────────────────────────────────────────────────────────

/** '10.500 x 0.500 x (9.990 + 9.990) / 2' → 수치 */
export function evalExpr(expr) {
    const s = String(expr).replace(/,/g, '').replace(/[{[]/g, '(').replace(/[}\]]/g, ')').replace(/\s[x×]\s/g, ' * ');
    let i = 0;
    const ws = () => { while (s[i] === ' ') i++; };
    const num = () => {
        ws();
        if (s[i] === '(') { i++; const v = add(); ws(); if (s[i] === ')') i++; return v; }
        if (s[i] === '-') { i++; return -num(); }
        if (s[i] === '+') { i++; return num(); }
        const m0 = /^[0-9]*\.?[0-9]+(e[-+]?[0-9]+)?/i.exec(s.slice(i));
        if (!m0) return NaN;
        i += m0[0].length;
        return +m0[0];
    };
    const mul = () => {
        let v = num();
        for (;;) {
            ws();
            if (s[i] === '*') { i++; v *= num(); } else if (s[i] === '/') { i++; v /= num(); } else return v;
        }
    };
    const add = () => {
        let v = mul();
        for (;;) {
            ws();
            if (s[i] === '+') { i++; v += mul(); } else if (s[i] === '-') { i++; v -= mul(); } else return v;
        }
    };
    const v = add();
    return isFinite(v) ? v : 0;
}

/** 엑셀 수식 (= 없이) */
export function exprFormula(expr) {
    return String(expr).replace(/,/g, '').replace(/[{[]/g, '(').replace(/[}\]]/g, ')').replace(/\s[x×]\s/g, '*').replace(/\s+/g, '');
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚㉛㉜㉝㉞㉟㊱㊲㊳㊴㊵㊶㊷㊸㊹㊺㊻㊼㊽㊾㊿';
export const circled = (k) => (k >= 1 && k <= 50 ? [...CIRCLED][k - 1] : `(${k})`);

// ── 항목 묶음 (한 산출근거 시트) ─────────────────────────────────────

/** 공종 순서 (집계표 정렬) */
export const GROUP_ORDER = [
    '콘크리트', '콘크리트 타설', '거푸집', '동바리', '비계', '스페이서', '다웰바', '시공이음 면정리', '수팽창성 지수제', '지수판', '실런트',
    '스티로폼', '시트방수', '아스팔트 방수', '표면강화제', '평판재하시험', '말뚝', '말뚝 콘크리트', '보호몰탈', 'PVC Pipe', '부직포', 'Drain Board', '철근', '철근가공,조립',
    '터파기', '되메우기', '유용토', '잔토처리', '가시설', '기초잡석', '잡석채움',
];
const gIdx = (g) => { const k = Object.keys(ACU_NAMES).find(x => ACU_NAMES[x] === g); const i = GROUP_ORDER.indexOf(k || g); return i < 0 ? 999 : i; };
export const itemKey = (d) => `${d.group}|${d.spec || ''}|${d.sub || ''}|${d.unit || ''}`;

class QSet {
    constructor(id, name, tab, fig) { this.id = id; this.name = name; this.tab = tab; this.fig = fig; this.items = []; this.map = new Map(); }
    /** def = { group, spec, sub, unit }, cap = '(본체)', expr = 식, opt = { text } (표시문자가 식과 다를 때) */
    add(def, cap, expr, opt = {}) {
        const key = itemKey(def);
        let it = this.map.get(key);
        if (!it) { it = { ...def, key, caps: [], qty: 0, n: 0 }; this.map.set(key, it); this.items.push(it); }
        let cp = it.caps.find(x => x.cap === cap);
        if (!cp) { cp = { cap, lines: [] }; it.caps.push(cp); }
        const value = evalExpr(expr);
        it.n++;
        cp.lines.push({ expr: String(expr), text: opt.text || String(expr), value });
        it.qty += value;
        return value;
    }
    qty(def) { const it = this.map.get(itemKey(def)); return it ? it.qty : 0; }
    /** 집계용 정렬 + 번호 */
    finish() {
        this.items.sort((a, b) => gIdx(a.group) - gIdx(b.group));
        let no = 0;
        for (const it of this.items) {
            it.no = ++no;
            let k = 0;
            for (const cp of it.caps) for (const ln of cp.lines) ln.mark = circled(++k);
        }
        return this.toSheet();
    }
    toSheet() {
        const rows = [];
        for (const it of this.items) {
            rows.push([`${it.no}. ${it.group}`, '', it.sub ? (it.group === '터파기' ? `(${it.sub})` : `[${it.sub}]`) : '', '', '']);
            let first = true;
            for (const cp of it.caps) {
                rows.push([first && it.spec ? `(${it.spec})` : '', '', cp.cap, '', '']);
                first = false;
                for (const ln of cp.lines) rows.push(['', ln.mark, ln.text, ln.value, '']);
            }
            rows.push(['', '', '계', it.qty, it.unit]);
        }
        return { id: this.id, name: this.name, kind: '산근', tab: this.tab, fig: this.fig, items: this.items, rows };
    }
}

// ── 공용 수치 ─────────────────────────────────────────────────────────

function concSpec(o, d, part) {
    const e = d.env;
    const fck = { base: e.fckBase, body: e.fck, approach: e.fckApproach, lean: e.fckLean, mass: e.fckMass, road: e.fckRoad, cip: e.fck }[part];
    const k = part === 'road' ? 'mass' : part;     // 차도부 무근: 골재·슬럼프는 MASS 값
    return `${o.general.agg[k]}-${fck}-${o.general.slump[k]}`;
}
function formName(o, part) {
    const t = o.form[part] || '합판3회';
    return t === '사용자입력' ? (o.formUser[part] || '사용자입력') : t;
}
function band(hmm) { return hmm <= 7000 ? '0~7m' : hmm <= 10000 ? '7~10m' : '10m 이상'; }

/** 블록 길이 문자열 (사각이면 양단 평균): x0~x1 (단면 x mm) */
function spanL(fr, x0, x1) {
    const a = fr.lenAt(fr.vOfX(x0)) / K, b = fr.lenAt(fr.vOfX(x1 == null ? x0 : x1)) / K;
    return Math.abs(a - b) < 5e-4 ? f3(a) : `(${f3(a)} + ${f3(b)}) / 2`;
}

// ── 거푸집 면 분류 ───────────────────────────────────────────────────

/**
 * 단면의 거푸집 면. 반환 [{ part, len(mm), x0, x1, y0, y1 }]
 *   상향 수평면(상면/바닥)과 기초 하면은 제외. 실적 기준이면 하부 헌치 경사면도 제외.
 */
export function formEdges(g, opts = {}) {
    const out = [];
    const colX = new Set();
    for (const w of opts.colWalls || []) { colX.add(Math.round(w.x0)); colX.add(Math.round(w.x1)); }
    const af = g.antiFloat;
    const afH = af ? af.t + af.t1 : 0;
    const edges = (pts, hole, fn) => {
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i], q = pts[(i + 1) % pts.length];
            const dx = q[0] - p[0], dy = q[1] - p[1];
            const L = Math.hypot(dx, dy);
            if (L < 1e-6) continue;
            // 콘크리트 → 공기 방향 법선 (반시계 외곽: (dy,-dx), 반시계 구멍: (-dy,dx))
            let nx = dy / L, ny = -dx / L;
            if (hole) { nx = -nx; ny = -ny; }
            fn({ p, q, L, nx, ny });
        }
    };
    const orient = (pts) => {           // 반시계로
        let a = 0;
        for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; }
        return a < 0 ? pts.slice().reverse() : pts;
    };
    const push = (part, e, len = e.L) => { if (len > 1e-6) out.push({ part, len, x0: e.p[0], x1: e.q[0], y0: e.p[1], y1: e.q[1], nx: e.nx, ny: e.ny }); };
    const isU = g.kind === 'U';
    edges(orient(g.outer), false, (e) => {
        if (e.ny > 0.95) return;                                     // 상면
        if (e.ny < -0.95 && Math.max(e.p[1], e.q[1]) < 1) return;   // 기초 하면
        const xm = (e.p[0] + e.q[0]) / 2, ym = (e.p[1] + e.q[1]) / 2;
        if (isU && g.inner && xm > g.inner.x0 - 1 && xm < g.inner.x1 + 1 && ym > g.LT - 1) {
            // U형 내측 (벽 내면 / 헌치 / 중분대)
            if (Math.abs(e.nx) > 0.95) push('wallIn', e);
            else if (opts.basis !== 1 || e.ny < 0) push('slab', e);
            return;
        }
        let len = e.L;
        if (af && Math.abs(e.nx) > 0.95 && Math.min(e.p[1], e.q[1]) < 1 && (Math.abs(xm) < 1 || Math.abs(xm - g.W) < 1)) len = Math.max(0, len - afH);
        push('wallOut', e, len);
    });
    if (!isU) {
        const wl = g.WL, wr = g.W - g.WR;
        for (const cell of g.cells) {
            edges(orient(cell.poly), true, (e) => {
                if (e.ny > 0.95) return;                              // 바닥 (상향)
                const xm = (e.p[0] + e.q[0]) / 2;
                if (Math.abs(e.nx) > 0.95) {
                    if (colX.has(Math.round(xm))) return;             // 기둥 열: 기둥 거푸집으로 따로
                    push(Math.abs(xm - wl) < 1 || Math.abs(xm - wr) < 1 ? 'wallIn' : 'mid', e);
                } else if (e.ny < -0.95) push('slab', e);            // 슬래브 하면
                else if (e.ny < 0 || opts.basis !== 1) push('slab', e);  // 헌치 경사면 (실적: 하부헌치 제외)
            });
        }
    }
    if (af) {
        for (const poly of [af.left, af.right]) {
            edges(orient(poly), false, (e) => {
                const xm = (e.p[0] + e.q[0]) / 2;
                if (e.ny > 0.95 || (e.ny < -0.95 && Math.max(e.p[1], e.q[1]) < 1)) return;
                if (Math.abs(e.nx) > 0.95 && (Math.abs(xm) < 1 || Math.abs(xm - g.W) < 1)) return;
                if (e.ny > 0.3) return;                               // 경사 상면
                push('wallOut', e);
            });
        }
    }
    return out;
}

// ── 본체 블록 (일반) ─────────────────────────────────────────────────

function cellsOf(g) { return g.cells || []; }

/** 다웰바 개수 (옵션 dowelRule) */
function dowelCount(o, len, ctc) {
    return o.general.dowelRule === DOWEL_RULES[1] ? Math.ceil(len / ctc - 1e-9) : Math.floor(len / ctc + 1e-9) + 1;
}
function dowelText(o, len, ctc) {
    return o.general.dowelRule === DOWEL_RULES[1] ? `ROUNDUP(${m(len)} / ${m(ctc)})` : `INT(${m(len)} / ${m(ctc)}) + 1`;
}

function bodyGeneral(ctx, bi) {
    const { p, c, o, d, nb } = ctx;
    const fr = blockFrame(c, bi);
    const g = fr.g;
    const S = new QSet(`g-b${bi}`, `블럭${bi + 1} 산출근거`, '일반', { type: 'body', bi });
    const it = o.items;
    const L = spanL(fr, 0, g.W);
    const Lv = evalExpr(L);
    const bnd = band(g.Htot);
    const cBody = { group: '콘크리트', spec: concSpec(o, d, 'body'), unit: 'm³' };
    const cMass = { group: '콘크리트', spec: concSpec(o, d, 'road'), sub: '무근(차도부)', unit: 'm³' };
    const cBase = { group: '콘크리트', spec: concSpec(o, d, 'base'), sub: '접속저판', unit: 'm³' };
    const cLean = { group: '콘크리트', spec: concSpec(o, d, 'lean'), sub: '버림', unit: 'm³' };
    const F = (part) => ({ group: '거푸집', spec: formName(o, part), sub: bnd, unit: 'm²' });
    const formLines = [];   // [part, cap, expr]
    let cols = [];
    try { cols = g.kind === 'BOX' ? columnWalls(c, bi) : []; } catch { cols = []; }
    const colIdx = new Set(cols.map(x => x.index));
    const reinf = [];       // 철근콘크리트 수량 (타설)
    const plain = [];

    // ── 콘크리트 (본체) ──
    let bodyConc = 0;
    if (g.kind === 'BOX') {
        const cap = '(본체)';
        bodyConc += S.add(cBody, cap, `${m(g.W)} x ${m(g.UT)} x ${L}`, { text: `${m(g.W)} x ${m(g.UT)} x ${L}  (상부슬래브)` });
        bodyConc += S.add(cBody, cap, `${m(g.W)} x ${m(g.LT)} x ${L}`, { text: `${m(g.W)} x ${m(g.LT)} x ${L}  (하부슬래브)` });
        for (const w of g.walls) {
            if (w.kind === 'mid' && colIdx.has(w.index)) continue;
            const nm = w.kind === 'outer' ? (w.side === 'L' ? '좌측벽' : '우측벽') : `중간벽${w.index + 1}`;
            const e = `${m(w.t)} x ${m(g.H)} x ${spanL(fr, w.x0, w.x1)}`;
            bodyConc += S.add(cBody, cap, e, { text: `${e}  (${nm})` });
        }
        // 헌치
        const hmap = new Map();
        cellsOf(g).forEach((cell, i) => {
            const hs = (g.sec.haunch || [])[i] || {};
            for (const [k, x] of [['UL', cell.x0], ['UR', cell.x1], ['LL', cell.x0], ['LR', cell.x1]]) {
                const hc = hs[k];
                if (!hc || !hc.use) continue;
                const prof = haunchProfile(hc);
                const A = polyArea([[0, 0], ...prof]);
                if (A < 1) continue;
                const s = prof[prof.length - 1][0], w = prof[0][1];
                const tri = (hc.type || '삼각형') === '삼각형';
                const Lx = spanL(fr, x);
                const e = tri ? `{${m(s)} x ${m(w)} / 2 x ${Lx}}` : `{${f4(A / 1e6)} x ${Lx}}`;
                hmap.set(e, (hmap.get(e) || 0) + 1);
            }
        });
        for (const [e, n] of hmap) bodyConc += S.add(cBody, '(헌치)', n > 1 ? `${e} x ${n}` : e);
        // 기둥
        for (const cw of cols) {
            const e = cw.round ? `{3.1416 x ${m(cw.b)} x ${m(cw.b)} / 4 x ${m(cw.H)}} x ${cw.n}` : `{${m(cw.b)} x ${m(cw.D)} x ${m(cw.H)}} x ${cw.n}`;
            bodyConc += S.add(cBody, cw.round ? '(원형기둥)' : '(사각기둥)', e);
        }
    } else {
        const A = concreteArea(g) - (g.antiFloat ? polyArea(g.antiFloat.left) + polyArea(g.antiFloat.right) : 0);
        bodyConc += S.add(cBody, '(본체)', `${f4(A / 1e6)} x ${L}`, { text: `${f4(A / 1e6)} x ${L}  (단면적 x 길이)` });
    }
    if (g.antiFloat) {
        const af = g.antiFloat;
        const A = polyArea(af.left);
        const e = af.t1 > 0 ? `{${f4(A / 1e6)} x ${L}} x 2` : `{${m(af.brW)} x ${m(af.t)} x ${L}} x 2`;
        bodyConc += S.add(cBody, '(부상방지저판)', e);
    }
    // 차도부 / 측구
    try {
        const cr = normalizeCross(c, c.cross, bi);
        const { cells } = crossCells(c, bi);
        cells.forEach((cc, i) => {
            const cell = cr.cells[i];
            if (!cell || !(cr.all || cell.use)) return;
            const sh = crossShapes(g, cc, cell, g.sec);
            for (const poly of sh.road) { const A = polyArea(poly); if (A > 1) plain.push(S.add(cMass, '(차도부)', `${f4(A / 1e6)} x ${L}`)); }
            for (const poly of sh.barriers) { const A = polyArea(poly); if (A > 1) plain.push(S.add(cMass, '(방호벽)', `${f4(A / 1e6)} x ${L}`)); }
            for (const poly of sh.ditches) {
                const A = polyArea(poly);
                if (A > 1) bodyConc += S.add(cBody, '(측구 공제)', `-${f4(A / 1e6)} x ${L}`);
            }
            for (const poly of sh.barriers) {
                const hgt = (n0(cell.minT) + BARRIER_H);
                formLines.push(['mass', '(방호벽)', `${m(hgt)} x ${L} x 2`]);
                void poly;
            }
        });
    } catch (e) { /* 횡단 데이터 없음 */ }
    reinf.push(bodyConc);

    // ── 단부: 난간벽 / 차수벽 / 유출입부 접속판 ──
    const ends = [];
    if (bi === 0) ends.push(0);
    if (bi === nb - 1) ends.push(1);
    let apronConc = 0;
    // 난간벽·차수벽: parapetCol 이면 별도 산근(ctx.pp)에 넣는다
    const PP = o.parapetCol && ctx.pp ? ctx.pp : null;
    const ppAdd = (def, cap, ex) => { if (PP) ctx.ppConc.push(PP.add(def, cap, ex)); else reinf.push(S.add(def, cap, ex)); };
    if (parapetApplicable(c)) {
        const pr = getParapet(c);
        for (const ei of ends) {
            const e = pr.ends[ei];
            if (!e) continue;
            const j = (c.joints || [])[ei === 0 ? 0 : (c.joints || []).length - 1] || {};
            const sn = Math.sin((n0(j.angle) || 90) * Math.PI / 180) || 1;
            const Wl = g.W / sn;
            const nm = ei === 0 ? '시점' : '종점';
            const sd = parapetSide(e, g);
            if (sd.rail) {
                const Wh = n0(e.rail.Wh), t1 = n0(e.rail.Wt1), t2 = n0(e.rail.Wt2) || t1;
                const ex = t1 === t2 ? `(${m(t1)} x ${m(Wh)}) x ${m(Wl)}` : `{(${m(t1)} + ${m(t2)}) / 2 x ${m(Wh)}} x ${m(Wl)}`;
                ppAdd(cBody, `(난간벽-${nm})`, ex);
                formLines.push(['rail', `(난간벽-${nm})`, `${m(Wh)} x ${m(Wl)} x 2`]);
                formLines.push(['rail', `(난간벽-${nm} 마구리)`, `{(${m(t1)} + ${m(t2)}) / 2 x ${m(Wh)}} x 2`]);
            }
            if (sd.cut) {
                const H = n0(e.cut.H), c1 = n0(e.cut.CT1), c2 = n0(e.cut.CT2);
                const ex = c2 > 0 ? `{(${m(c1)} + ${m(c1 + c2)}) / 2 x ${m(H)}} x ${m(Wl)}` : `(${m(H)} x ${m(c1)}) x ${m(Wl)}`;
                ppAdd(cBody, `(차수벽-${nm})`, ex);
                formLines.push(['cut', `(차수벽-${nm})`, `${m(H)} x ${m(Wl)} x 2`]);
                formLines.push(['cut', `(차수벽-${nm} 마구리)`, c2 > 0 ? `{(${m(c1)} + ${m(c1 + c2)}) / 2 x ${m(H)}} x 2` : `(${m(c1)} x ${m(H)}) x 2`]);
            }
            if (sd.apron) {
                const T = n0(e.apron.T), L1 = n0(e.apron.L1), L2 = n0(e.apron.L2);
                const ap = S.add(o.general.apronInBody ? cBody : cBase, `(유출입부접속저판-${nm})`, `${m(Wl)} x (${m(L1)} + ${m(L2)}) / 2 x ${m(T)}`);
                if (o.general.apronInBody) reinf.push(ap); else apronConc += ap;
                formLines.push(['apron', `(유출입부접속저판-${nm})`, `${m(T)} x (${m(Wl)} + ${m(L1)} + ${m(L2)})`]);
            }
        }
    }
    if (apronConc) plain.push(apronConc);
    // ── 접속슬래브 받침 브래킷 (ACulvert 블럭 산출근거 ⑦⑧): 단면 (bH2 + bH2+bH3)/2 x bW, 길이 = 접속슬래브 폭 ──
    const brackets = [];
    if (hasApproach(c)) {
        getApproach(c).list.forEach((a, i) => {
            const abi = Math.max(0, Math.min(nb - 1, ((a.s && a.s.ref) | 0) - 1));
            if (abi !== bi) return;
            let D = null;
            try { D = approachDims(p, c, i); } catch { D = null; }
            const b = a.bracket || {};
            const bW = n0(b.bW), h2 = n0(b.bH2), h3 = n0(b.bH3);
            if (!D || !(bW > 0) || !(h2 + h3 > 0) || !(D.Wa > 0)) return;
            const nm = `브래킷-${a.side || i + 1}`;
            const Lb = m(D.Wa);
            reinf.push(S.add(cBody, `(${nm})`, `((${m(h2)} + ${m(h2 + h3)}) / 2 x ${m(bW)}) x ${Lb}`));
            formLines.push(['wallOut', `(${nm})`, `(${m(h2)} + ${m(Math.hypot(bW, h3))}) x ${Lb}`]);
            formLines.push(['wallOut', `(${nm} 마구리)`, `{(${m(h2)} + ${m(h2 + h3)}) / 2 x ${m(bW)}} x 2`]);
            const yb = D.sec.yBr - h2;                     // 외단 하면 (구조물 하면 기준)
            brackets.push({ nm, bW, Lb, hOut: yb, hIn: yb - h3 });
        });
    }
    // ── 버림콘크리트 (기초형식 구간의 시·종점 연장 포함: ACulvert 3.8 x 0.1 x 12.749) ──
    const fRow = foundRowOfBlock(c, bi);
    const ext0 = bi === 0 ? Math.max(0, -n0(fRow.s && fRow.s.off)) : 0;
    const ext1 = bi === nb - 1 ? Math.max(0, n0(fRow.e && fRow.e.off)) : 0;
    const Lf = ext0 + ext1 > 0 ? f3(Lv + (ext0 + ext1) / 1000) : L;      // 버림·잡석 길이
    const WlLean = g.lean ? g.baseX1 - g.baseX0 + 2 * g.lean.w : 0;
    if (g.lean) {
        plain.push(S.add(cLean, '(버림콘크리트)', `${m(WlLean)} x ${m(g.lean.t)} x ${Lf}`));
        if (g.H4 > 0) plain.push(S.add(cLean, '(측면 버림)', `{${m(g.lean.t)} x ${m(g.H4)} x ${L}} x 2`));
        formLines.push(['lean', '(버림콘크리트 : 측면)', `${m(g.lean.t)} x ${Lf} x 2`]);
        if (o.basis !== BASIS[1]) {
            const ends = [bi === 0 ? fr.sin0 || 1 : null, bi === nb - 1 ? fr.sin1 || 1 : null].filter(v => v != null);
            if (ends.length) formLines.push(['lean', '(버림콘크리트 : 시,종점면)', ends.map(sn => `${m(g.lean.t)} x ${m(WlLean / sn)}`).join(' + ')]);
        }
    }
    // 잡석채움 (잡석기초: 버림 하부, ACulvert 일반수량 '잡석채움')
    if (fRow.type === '잡석기초' && n0(fRow.rubble) > 0) {
        const Wr = WlLean || g.W;
        S.add({ group: '잡석채움', spec: `t=${n0(fRow.rubble)}mm`, unit: 'm³' }, '(기초 하부)', `${m(Wr)} x ${m(n0(fRow.rubble))} x ${Lf}`);
    }
    // 치환 콘크리트 (치환기초: 버림 하부, 폭 = 버림 폭, ACulvert '콘크리트(25-21-15) (1 * 3.2) * L', 측면 거푸집 합판6회 t x L x 2)
    if (fRow.type === '치환기초' && n0(fRow.replT) > 0) {
        const Wr = WlLean || g.W, T = n0(fRow.replT);
        plain.push(S.add({ group: '콘크리트', spec: concSpec(o, d, 'base'), sub: '치환', unit: 'm³' }, '(치환 콘크리트)', `(${m(T)} x ${m(Wr)}) x ${Lf}`));
        formLines.push(['lean', '(치환 콘크리트 : 측면)', `${m(T)} x ${Lf} x 2`]);
    }
    if (!it.concrete) for (const k of [...S.map.keys()]) if (k.startsWith('콘크리트|')) { S.items = S.items.filter(x => x.key !== k); S.map.delete(k); }

    // ── 콘크리트 타설 ──
    if (it.pour) {
        const rs = reinf.filter(v => v), ps = plain.filter(v => v);
        if (rs.length) S.add({ group: '콘크리트 타설', spec: '펌프카타설', sub: '0~15m', unit: 'm³' }, '(철근콘크리트)', rs.map(f3).join(' + '));
        if (ps.length) S.add({ group: '콘크리트 타설', spec: '무근', sub: 'VIB제외', unit: 'm³' }, '(무근콘크리트)', ps.map(f3).join(' + '));
    }

    // ── 거푸집 ──
    const fe = formEdges(g, { basis: o.basis === BASIS[1] ? 1 : 0, colWalls: g.walls.filter(w => w.kind === 'mid' && colIdx.has(w.index)) });
    const byPart = {};
    for (const e of fe) {
        const Lx = spanL(fr, (e.x0 + e.x1) / 2);
        const k = `${e.part}|${Lx}`;
        (byPart[k] || (byPart[k] = { part: e.part, Lx, lens: [] })).lens.push(e.len);
    }
    const wallArea = { wallOut: 0, wallIn: 0, mid: 0 };
    let slabArea = 0;
    const formOrder = ['wallOut', 'wallIn', 'mid', 'slab'];
    const pieces = Object.values(byPart).sort((a, b) => formOrder.indexOf(a.part) - formOrder.indexOf(b.part));
    const formVals = [];
    // 스페이서 '수직/수평': 수평 = 하향 면(슬래브 하면), 수직 = 나머지 (외측벽 전 높이·내측벽·헌치 경사면)
    const spc = { v: [], h: [] };
    for (const e of fe) {
        const Lx = spanL(fr, (e.x0 + e.x1) / 2);
        (Math.abs(e.ny || 0) > 0.95 ? spc.h : spc.v).push({ len: e.len, Lx });
    }
    for (const pc of pieces) {
        const sum = pc.lens.length > 1 ? `(${pc.lens.map(m).join(' + ')})` : m(pc.lens[0]);
        const v = it.form ? S.add(F(pc.part), `(${PART_LABEL[pc.part]})`, `${sum} x ${pc.Lx}`) : evalExpr(`${sum} x ${pc.Lx}`);
        if (wallArea[pc.part] != null) wallArea[pc.part] += v;
        if (pc.part === 'slab') slabArea += v;
        formVals.push(v);
    }
    for (const cw of cols) {
        const per = cw.round ? `3.1416 x ${m(cw.b)}` : `(${m(cw.b)} + ${m(cw.D)}) x 2`;
        const v = it.form ? S.add(F('mid'), cw.round ? '(원형기둥)' : '(사각기둥)', `${per} x ${m(cw.H)} x ${cw.n}`) : 0;
        wallArea.mid += v;
    }
    let endFace = 0, bracketForm = 0;
    if (it.form) {
        // 단부 마구리 (블록 양단, 실적기준 제외)
        if (o.basis !== BASIS[1]) {
            const A = concreteArea(g) / 1e6;
            const sn0 = fr.sin0 || 1, sn1 = fr.sin1 || 1;
            const once = o.general.jointFormOnce && bi > 0;     // 앞 블록 종점면에서 이미 셈
            const ex = once ? (Math.abs(sn1 - 1) < 1e-9 ? f4(A) : `${f4(A)} / ${f4(sn1)}`) : Math.abs(sn0 - sn1) < 1e-6 ? (Math.abs(sn0 - 1) < 1e-9 ? `${f4(A)} x 2` : `${f4(A)} / ${f4(sn0)} x 2`) : `${f4(A)} / ${f4(sn0)} + ${f4(A)} / ${f4(sn1)}`;
            endFace = S.add(F('wallOut'), once ? '(단부 마구리 - 종점면)' : '(단부 마구리)', ex);
        }
        for (const [part, cap, ex] of formLines) {
            if (PP && (part === 'rail' || part === 'cut')) {
                const v = PP.add(F(part), cap, ex);
                // 스페이서 (ACulvert 난간벽·차수벽 시트: 벽체용 = 옆면, 마구리 제외)
                if (it.spacer && !/마구리/.test(cap)) PP.add({ group: '스페이서', spec: o.general.spacerRule === SPACER_RULES[1] ? '수직용' : '벽체용', unit: 'm²' }, cap, f3(v));
                continue;
            }
            const v = S.add(F(part), cap, ex); if (/브래킷/.test(cap)) bracketForm += v;
        }
    }

    // ── 동바리 ──
    if (it.shore && g.kind !== 'U') {
        const shoreDef = { group: '동바리', spec: `${o.general.shore}동바리`, unit: '공m³' };
        for (const cell of cellsOf(g)) {
            if (cell.floor === 1 && g.kind === 'DOUBLE') { /* 하층도 중간슬래브 동바리 필요 */ }
            const Ac = polyArea(cell.poly);
            if (o.general.shoreHaunch && Ac > 1 && Math.abs(Ac - cell.B * (cell.y1 - cell.y0)) > 1) S.add(shoreDef, '(본체 내공, 헌치 공제)', `${f4(Ac / 1e6)} x ${spanL(fr, cell.x0, cell.x1)}`);
            else S.add(shoreDef, '(본체 내공)', `${m(cell.B)} x ${m(cell.y1 - cell.y0)} x ${spanL(fr, cell.x0, cell.x1)}`);
        }
        // 브래킷 동바리: 구조물 하면 ~ 브래킷 하면 (벽면·외단 평균) x 돌출폭 x 길이
        for (const br of brackets) S.add(shoreDef, `(${br.nm})`, `(${m(br.hIn)} + ${m(br.hOut)}) / 2 x ${m(br.bW)} x ${br.Lb}`);
    }
    // ── 비계 ──
    if (it.scaffold) {
        const ded = n0(o.general.scaffoldDeduct);
        S.add({ group: '비계', spec: `${o.general.scaffold}비계`, unit: 'm²' }, '(외측면)', `(${m(g.Htot)} - ${m(ded)}) x ${L} x 2`);
    }
    // ── 스페이서 ──
    // ACulvert: 벽체용 = 벽체 거푸집 (외측면은 슬래브 측면 제외) + 단부 마구리,
    //          슬래브 및 기초용 = 슬래브 거푸집 (하면·헌치·슬래브 측면) + 하부슬래브 저면 (폭 x 길이)
    if (it.spacer && o.general.spacerRule === SPACER_RULES[1]) {
        const ex = (list) => list.map(x => `${m(x.len)} x ${x.Lx}`).join(' + ');
        if (spc.v.length) S.add({ group: '스페이서', spec: '수직용', unit: 'm²' }, '(벽체·헌치 거푸집 면)', ex(spc.v));
        S.add({ group: '스페이서', spec: '수평용', unit: 'm²' }, '(슬래브 하면 + 저면)', [ex(spc.h), `${m(g.W)} x ${L}`].filter(Boolean).join(' + '));
    } else if (it.spacer) {
        const slabEdge = (n0(g.kind === 'U' ? 0 : g.UT) + n0(g.LT) + n0(g.kind === 'DOUBLE' ? g.MT : 0)) / 1000;
        const edgeA = g.kind === 'U' ? 0 : evalExpr(`${f3(slabEdge)} x ${L} x 2`);
        const wOut = Math.max(0, wallArea.wallOut - edgeA);
        const wa = [wOut, wallArea.wallIn, wallArea.mid, endFace, bracketForm].filter(v => v > 0);
        if (wa.length) S.add({ group: '스페이서', spec: '벽체용', unit: 'm²' }, '(벽체 거푸집 + 단부 마구리)', wa.map(f3).join(' + '));
        const sl = [slabArea, edgeA].filter(v => v > 0).map(f3);
        S.add({ group: '스페이서', spec: '슬래브 및 기초용', unit: 'm²' }, '(슬래브 거푸집 + 저면)', [...sl, `${m(g.W)} x ${L}`].join(' + '));
    }
    // ── 이음부 (블록 종점 신축이음: 마지막 블록 제외) ──
    const hasJoint = bi < nb - 1;
    if (hasJoint && it.dowel && c.dowel && c.dowel.use) {
        const dw = c.dowel, ctc = n0(dw.ctc) || 300;
        const cnt = (len) => dowelCount(o, len, ctc);
        const def = { group: '다웰바', spec: `${dw.dia}, L=${(n0(dw.len)).toLocaleString('en-US')}mm`, unit: 'EA' };
        S.add(def, '(하부슬래브)', String(cnt(g.W)), { text: `${dowelText(o, g.W, ctc)} = ${cnt(g.W)}` });
        if (dw.top && g.kind !== 'U') S.add(def, '(상부슬래브)', String(cnt(g.W)), { text: `${dowelText(o, g.W, ctc)} = ${cnt(g.W)}` });
        if (dw.wall) {
            const ws = g.walls.filter(w => !(w.kind === 'mid' && colIdx.has(w.index)));
            const hw = g.kind === 'U' ? g.H : g.H;
            const n = cnt(hw) * ws.length;
            S.add(def, '(벽체)', String(n), { text: `{${dowelText(o, hw, ctc)}} x ${ws.length} = ${n}` });
        }
    }
    // 시공이음
    const cj = c.cjoint && Array.isArray(c.cjoint.walls) ? c.cjoint.walls : null;
    const wallsLow = g.walls.filter(w => w.floor !== 2);
    const nAll = wallsLow.reduce((s, w, i) => s + (cj ? n0(cj[i] && cj[i].n) : 2), 0);
    const nOut = wallsLow.reduce((s, w, i) => s + (w.kind === 'outer' ? (cj ? n0(cj[i] && cj[i].n) : 2) : 0), 0);
    // 시공이음 면정리 = 벽두께 x 길이 x 이음수 (m², ACulvert '{0.3 x 12.549} x 2')
    if (it.cjoint && nAll > 0) {
        wallsLow.forEach((w, i) => {
            const n = cj ? n0(cj[i] && cj[i].n) : 2;
            if (!(n > 0) || (w.kind === 'mid' && colIdx.has(w.index))) return;
            const nm = w.kind === 'outer' ? (w.side === 'L' ? '좌측' : '우측') : `중간벽${w.index + 1}`;
            S.add({ group: '시공이음 면정리', unit: 'm²' }, `(${nm})`, `{${m(w.t)} x ${spanL(fr, w.x0, w.x1)}} x ${n}`);
        });
    }
    // 표면강화제 (시공이음면, ACulvert t x L x 이음수)
    if (it.hardener && nAll > 0) {
        wallsLow.forEach((w, i) => {
            const n = cj ? n0(cj[i] && cj[i].n) : 2;
            if (!(n > 0) || (w.kind === 'mid' && colIdx.has(w.index))) return;
            const nm = w.kind === 'outer' ? (w.side === 'L' ? '좌측' : '우측') : `중간벽${w.index + 1}`;
            S.add({ group: '표면강화제', unit: 'm²' }, `(${nm})`, `{${m(w.t)} x ${spanL(fr, w.x0, w.x1)}} x ${n}`);
        });
    }
    if (it.swell && nOut > 0) S.add({ group: '수팽창성 지수제', unit: 'm' }, '(외측벽체 시공이음)', `${nOut} x ${L}`);
    if (hasJoint) {
        if (it.waterstop) {
            const ex = g.kind === 'U'
                ? `${m(g.W - g.WL / 2 - g.WR / 2)} + ${m(g.Htot - g.LT / 2)} x 2`
                : `(${m(g.W - g.WL / 2 - g.WR / 2)} + ${m(g.Htot - g.UT / 2 - g.LT / 2)}) x 2`;
            S.add({ group: '지수판', spec: o.general.waterstop, unit: 'm' }, '(신축이음 - 부재 중심선)', ex);
        }
        if (it.sealant) {
            const inner = g.kind === 'U' ? [g.H * 2 + (g.inner ? g.inner.x1 - g.inner.x0 : 0)] : cellsOf(g).map(cc => perimeter(cc.poly));
            const outerEx = g.kind === 'U' ? `${m(g.Htot)} x 2` : `${m(g.W)} + ${m(g.Htot)} x 2`;
            S.add({ group: '실런트', spec: o.general.sealant, unit: 'm' }, '(신축이음 - 외면 + 내면)', `${outerEx} + ${inner.map(m).join(' + ')}`);
        }
        if (it.styro) S.add({ group: '스티로폼', spec: `${o.general.styro} mm`, unit: 'm²' }, '(신축이음 단면)', f4(concreteArea(g) / 1e6));
    }
    // ── 신구접합 (기존 암거와 연결, 시점 블록에 모아 산출 — ACulvert '기존암거와 연결') ──
    const nOld = bi === 0 ? Math.max(0, Math.round(n0(o.general.oldJoint))) : 0;
    if (nOld > 0) {
        if (it.styro) S.add({ group: '스티로폼', spec: `${n0(o.general.styroOld) || 10} mm`, unit: 'm²' }, '(신구접합 단면)', `${f4(concreteArea(g) / 1e6)} x ${nOld}`);
        if (it.sealant) {
            const inner = g.kind === 'U' ? [g.H * 2 + (g.inner ? g.inner.x1 - g.inner.x0 : 0)] : cellsOf(g).map(cc => perimeter(cc.poly));
            S.add({ group: '실런트', spec: o.general.sealant, unit: 'm' }, '(신구접합 - 내면)', `(${inner.map(m).join(' + ')}) x ${nOld}`);
        }
        const outer = g.kind === 'U' ? `${m(g.Htot)} x 2` : `${m(g.W)} + ${m(g.Htot)} x 2`;
        S.add({ group: '시트방수', spec: o.general.sheetWp || 'T=2mm', unit: 'm²' }, '(신구접합 - 상면 + 외측면)', `${m(n0(o.general.sheetWpW) || 400)} x (${outer}) x ${nOld}`);
        if (it.dowel && c.dowel && c.dowel.use) {
            const dw = c.dowel, ctc = n0(dw.ctc) || 300;
            const k = dowelCount(o, g.W, ctc);
            S.add({ group: '다웰바', spec: `${dw.dia}, L=${(n0(dw.len)).toLocaleString('en-US')}mm`, unit: 'EA' }, '(신구접합 - 하부슬래브)', `${k} x ${nOld}`, { text: `{${dowelText(o, g.W, ctc)}} x ${nOld} = ${k * nOld}` });
        }
    }
    // 방수 / 보호몰탈
    if (it.waterproof) {
        const ex = g.kind === 'U' ? `${m(g.Htot)} x 2 x ${L}` : `(${m(g.W)} + ${m(g.Htot)} x 2) x ${L}`;
        S.add({ group: '아스팔트 방수', spec: '2회', unit: 'm²' }, '(상면 + 외측면)', ex);
    }
    if (it.mortar && g.kind !== 'U') S.add({ group: '보호몰탈', spec: 't=50mm', unit: 'm²' }, '(상면)', `${m(g.W)} x ${L}`);
    if (it.plateLoad) {
        let pile = false;
        try { pile = foundRowOfBlock(c, bi).type === '말뚝기초'; } catch { pile = false; }
        if (!pile) S.add({ group: '평판재하시험', unit: '회' }, '(직접기초 블럭)', '1');
    }
    // 말뚝 (말뚝기초 블록): 본수·연장, 현장타설말뚝은 콘크리트 체적 (P3-11)
    if (it.pile !== false) {
        try {
            const pb = pileBlock(c, bi);
            const list = pb ? pileList(c, bi) : [];
            if (list.length) {
                const D = +pb.spec.D || 0;
                const spec = `${pb.kind} Φ${Math.round(D)}`;
                const byLen = new Map();
                for (const q of list) byLen.set(q.len, (byLen.get(q.len) || 0) + 1);
                for (const [len, n] of byLen) {
                    S.add({ group: '말뚝', spec, unit: '본' }, `(L = ${m(len)} m)`, String(n));
                    S.add({ group: '말뚝', spec: `${spec} 연장`, unit: 'm' }, `(L = ${m(len)} m)`, `${m(len)} x ${n}`);
                    if (pb.kind === '현장타설말뚝') S.add({ group: '말뚝 콘크리트', spec: `Φ${Math.round(D)}`, unit: 'm³' }, `(L = ${m(len)} m)`, `3.1416 x ${m(D)} x ${m(D)} / 4 x ${m(len)} x ${n}`);
                }
            }
        } catch { /* 말뚝 배치 없음 */ }
    }
    S.Lv = Lv;
    return S;
}

function perimeter(pts) {
    let s = 0;
    for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; s += Math.hypot(q[0] - p[0], q[1] - p[1]); }
    return s;
}

// ── 날개벽 ───────────────────────────────────────────────────────────

const SHORT = { SL: '시·좌', SR: '시·우', EL: '종·좌', ER: '종·우' };

function wingGeneral(ctx, w) {
    const { c, o, d } = ctx;
    const pos = (c.wings && c.wings.pos && c.wings.pos[w.key]) || {};
    const dim = (c.wings && c.wings.dim && c.wings.dim[w.key]) || {};
    const S = new QSet(`g-w-${w.key}`, `날개벽(${SHORT[w.key]}) 산출근거`, '일반', { type: w.type === '일체식' ? 'wingI' : 'wingW', key: w.key });
    const it = o.items;
    const cBody = { group: '콘크리트', spec: concSpec(o, d, 'body'), unit: 'm³' };
    const cLean = { group: '콘크리트', spec: concSpec(o, d, 'lean'), sub: '버림', unit: 'm³' };
    const conc = [], plain = [];
    if (w.type === '일체식') {
        const el = integralElevation(c, w.key);
        const it2 = dim.integral || defaultIntegral(c);
        const T1 = n0(it2.T1), T2 = n0(it2.T2) || T1;
        const F = (part) => ({ group: '거푸집', spec: formName(o, part), sub: band(el.hRoot), unit: 'm²' });
        const Aex = `(${m(el.hRoot)} + ${m(el.hTip)}) / 2 x ${m(el.L1)}`;
        const tex = T1 === T2 ? m(T1) : `(${m(T1)} + ${m(T2)}) / 2`;
        if (it.concrete) conc.push(S.add(cBody, '(날개벽)', `{${Aex}} x ${tex}`));
        const hu1 = n0(it2.Hu1), hu2 = n0(it2.Hu2);
        if (it.concrete && hu1 > 0 && hu2 > 0) conc.push(S.add(cBody, '(평면헌치)', `${m(hu1)} x ${m(hu2)} / 2 x ${m(el.hRoot)}`));
        if (it.form) {
            S.add(F('wingFront'), '(전면)', Aex);
            S.add(F('wingBack'), '(배면)', Aex);
            S.add(F('wingFront'), '(끝단 마구리)', `${m(el.hTip)} x ${tex}`);
        }
        if (it.spacer) S.add({ group: '스페이서', spec: '벽체용', unit: 'm²' }, '(전면 + 배면)', `${Aex} x 2`);
        if (it.scaffold) S.add({ group: '비계', spec: `${o.general.scaffold}비계`, unit: 'm²' }, '(전면 + 배면)', `${Aex} x 2`);
    } else {
        const wd = dim.wall || defaultWallDim(c);
        const rows = (wd.rows && wd.rows.length ? wd.rows : defaultWallDim(c).rows);
        const s0 = wallSection(rows[0]), s1 = wallSection(rows[1] || rows[0]);
        const len = n0(pos.len) || 5000;
        const Lm = m(len);
        const hmax = Math.max(s0.WH, s1.WH);
        const F = (part) => ({ group: '거푸집', spec: formName(o, part), sub: band(hmax), unit: 'm²' });
        const avg = (a, b, f = m) => (Math.abs(a - b) < 0.5 ? f(a) : `(${f(a)} + ${f(b)}) / 2`);
        const avg2 = (a, b) => (a + b) / 2;
        const A0 = polyArea(s0.poly) / 1e6, A1 = polyArea(s1.poly) / 1e6;
        if (it.concrete) {
            conc.push(S.add(cBody, '(옹벽 벽체+저판)', `${Math.abs(A0 - A1) < 5e-5 ? f4(A0) : `(${f4(A0)} + ${f4(A1)}) / 2`} x ${Lm}`));
            if (s0.key || s1.key) {
                const k0 = s0.key ? polyArea(s0.key) : 0, k1 = s1.key ? polyArea(s1.key) : 0;
                conc.push(S.add(cBody, '(전단키)', `${avg(k0 / 1e6, k1 / 1e6, f4)} x ${Lm}`));
            }
            if (s0.lean || s1.lean) {
                const l0 = s0.lean ? polyArea(s0.lean) : 0, l1 = s1.lean ? polyArea(s1.lean) : 0;
                plain.push(S.add(cLean, '(버림콘크리트)', `${avg(l0 / 1e6, l1 / 1e6, f4)} x ${Lm}`));
            }
        }
        if (it.form) {
            const stemF = (s) => Math.hypot(s.stem.xb1 - s.stem.xt1, s.WH - s.BB1);
            const stemB = (s) => Math.hypot(s.stem.xb0 - s.stem.xt0, s.WH - s.BF1);
            const G = o.general;
            if (G.wingPattern) {
                // 앞성토 위쪽 = 무늬거푸집, 아래쪽 = 일반 (경사 길이 비례)
                const fill = n0(G.wingFill);
                const up = (s) => { const h = s.WH - s.BB1; const hu = Math.max(0, Math.min(h, s.WH - fill)); return h > 0 ? stemF(s) * hu / h : 0; };
                const pv = S.add({ group: '거푸집', spec: '무늬거푸집', sub: band(hmax), unit: 'm²' }, '(벽체 전면 - 앞성토 위)', `${avg(up(s0), up(s1))} x ${Lm}`);
                const lo = (s) => stemF(s) - up(s);
                if (lo(s0) + lo(s1) > 1) S.add(F('wallFront'), '(벽체 전면 - 앞성토 아래)', `${avg(lo(s0), lo(s1))} x ${Lm}`);
                if (it.concrete && n0(G.patternAdd) > 0 && pv > 0) conc.push(S.add(cBody, '(무늬거푸집 추가)', `${f3(pv)} x ${f3(n0(G.patternAdd))}`));
            } else S.add(F('wallFront'), '(벽체 전면)', `${avg(stemF(s0), stemF(s1))} x ${Lm}`);
            S.add(F('wallBack'), '(벽체 배면)', `${avg(stemB(s0), stemB(s1))} x ${Lm}`);
            S.add(F('wallFoot'), '(저판 앞굽 + 뒷굽)', `(${avg(s0.BB2, s1.BB2)} + ${avg(s0.BF2, s1.BF2)}) x ${Lm}`);
            if (s0.key) S.add(F('wallKey'), '(전단키)', `${m(n0(rows[0].key.T))} x ${Lm} x 2`);
            if (s0.lean) S.add(F('wallLean'), '(버림콘크리트)', `${m(n0(rows[0].IH))} x ${Lm} x 2`);
            S.add(F('wallFinish'), '(마구리)', `${f4(A0)} + ${f4(A1)}`);
        }
        // 스페이서 (ACulvert: 벽체용 = 버림 외 거푸집 수량, 슬래브 및 기초용 = 저판 평면적)
        if (it.spacer) {
            const fq = S.items.filter(x => x.group === '거푸집').reduce((a, x) => a + x.caps.filter(cp => cp.cap !== '(버림콘크리트)').reduce((q, cp) => q + cp.lines.reduce((r, ln) => r + ln.value, 0), 0), 0);
            S.add({ group: '스페이서', spec: '벽체용', unit: 'm²' }, '(거푸집 수량과 동일, 버림 제외)', f3(fq));
            S.add({ group: '스페이서', spec: '슬래브 및 기초용', unit: 'm²' }, '(저판)', `${avg(s0.W, s1.W)} x ${Lm}`);
        }
        // 비계 (전면 노출부: 앞성토 위 + 버림 두께, ACulvert '(3.1 + 2.1) / 2 x L')
        if (it.scaffold) {
            const ex = (s, r) => Math.max(0, s.WH - n0(o.general.wingFill) + n0(r.IH));
            S.add({ group: '비계', spec: `${o.general.scaffold}비계`, unit: 'm²' }, '(전면)', `${avg(ex(s0, rows[0]), ex(s1, rows[1] || rows[0]))} x ${Lm}`);
        }
        // 벽체-저판 시공이음 (벽체 하단 두께 × 연장)
        const tJ = (s) => s.stem.xb1 - s.stem.xb0;
        if (it.cjoint) S.add({ group: '시공이음 면정리', unit: 'm²' }, '(벽체-저판)', `${avg(tJ(s0), tJ(s1))} x ${Lm}`);
        if (it.swell) S.add({ group: '수팽창성 지수제', unit: 'm' }, '(벽체-저판 시공이음)', Lm);
        const dr = wd.drain;
        if (dr && dr.use) {
            const ctcH = n0(dr.ctcH) || 3000;
            const dH = n0(dr.dH);
            // 정면도(wingDraw)와 같은 배치: 좌측 dH 부터 ctcH 간격, 끝에서 반지름 이내는 제외
            const rr = Math.max(30, n0(dr.dia) / 2);
            let n = 0;
            for (let x = dH; x < len - rr && n < 1000; x += Math.max(100, ctcH)) n++;
            n = Math.max(1, n);
            // 배수공 높이(기초 상단 + dV)의 벽 두께
            const tAt = (s) => { const y = s.BF1 + n0(dr.dV), k = (y - s.yJ) / ((s.WH - s.yJ) || 1); return (s.stem.xb1 + (s.stem.xt1 - s.stem.xb1) * k) - (s.stem.xb0 + (s.stem.xt0 - s.stem.xb0) * k); };
            if (it.pvc) S.add({ group: 'PVC Pipe', spec: `φ${n0(dr.dia)}mm`, unit: 'm' }, '(배수공)', `${f3(avg2(tAt(s0), tAt(s1)) / 1000)} x ${n}`);
            // Drain Board: 배면, 기초 상단 + dV ~ 벽체 상단 − T (경사 길이)
            const hB = (s) => {
                const y0 = s.BF1 + n0(dr.dV), y1 = s.WH - n0(dr.T);
                if (!(y1 > y0)) return 0;
                const dx = (s.stem.xt0 - s.stem.xb0) * (y1 - y0) / ((s.WH - s.BF1) || 1);
                return Math.hypot(dx, y1 - y0);
            };
            const h0 = hB(s0), h1 = hB(s1);
            if (h0 + h1 > 0) {
                if (it.nonwoven && o.general.nonwovenRule === NONWOVEN_RULES[1]) S.add({ group: '부직포', spec: '300 x 300mm', unit: 'm²' }, '(Drain Board 면적)', `(${m(h0)} + ${m(h1)}) / 2 x ${Lm}`);
                else if (it.nonwoven) S.add({ group: '부직포', spec: '300 x 300mm', unit: 'm²' }, '(Drain Board 감싸기)', `{(${m(h0)} + ${m(h1)}) / 2 x 2 + 0.1} x ${Lm}`);
                if (it.drainBoard !== false) S.add({ group: 'Drain Board', unit: 'm²' }, '(배면)', `(${m(h0)} + ${m(h1)}) / 2 x ${Lm}`);
            } else if (it.nonwoven) S.add({ group: '부직포', spec: '300 x 300mm', unit: 'EA' }, '(배수공)', String(n));
        }
    }
    if (it.pour) {
        const rs = conc.filter(v => v), ps = plain.filter(v => v);
        if (rs.length) S.add({ group: '콘크리트 타설', spec: '펌프카타설', sub: '0~15m', unit: 'm³' }, '(철근콘크리트)', rs.map(f3).join(' + '));
        if (ps.length) S.add({ group: '콘크리트 타설', spec: '무근', sub: 'VIB제외', unit: 'm³' }, '(무근콘크리트)', ps.map(f3).join(' + '));
    }
    return S;
}

// ── 접속슬래브 ───────────────────────────────────────────────────────

function approachGeneral(ctx, a, i) {
    const { p, c, o, d } = ctx;
    const S = new QSet(`g-a${i}`, `접속슬래브${i + 1} 산출근거`, '일반', { type: 'approach', idx: i });
    const g = sectionGeom(c, 0);
    const sec = approachSection(c, a, g);
    const it = o.items;
    // 평면 (ACulvert 접속슬래브 산출근거): 구조물쪽 변 Win, 먼 쪽 변 Wout, 옆변 = 길이 / sin(끝변 각도)
    const Lt = n0(a.L1) + n0(a.L2) + n0(a.L3) || sec.Ltot;
    let Win = 0, Wout = 0;
    try {
        const pl = approachPlan(p, c, a);
        Win = Math.abs(pl.staOn(pl.staE, a.e.ang, pl.vIn) - pl.staOn(pl.staS, a.s.ang, pl.vIn)) * K;
        Wout = Math.abs(pl.staOn(pl.staE, a.e.ang, pl.vOut) - pl.staOn(pl.staS, a.s.ang, pl.vOut)) * K;
    } catch { Win = Wout = 0; }
    if (!(Win > 0)) Win = g.W;
    if (!(Wout > 0)) Wout = Win;
    const sinOf = (ang) => Math.abs(Math.sin((n0(ang) || 90) * Math.PI / 180)) || 1;
    const Ls0 = Lt / sinOf(a.s && a.s.ang), Ls1 = Lt / sinOf(a.e && a.e.ang);
    const H1 = n0(a.H1), H2 = n0(a.H2);
    const A = polyArea(sec.slab) / 1e6;                 // 종단면적 (두께 변화 반영)
    const Wavg = `(${m(Win)} + ${m(Wout)}) / 2`;
    const cAp = { group: '콘크리트', spec: concSpec(o, d, 'approach'), unit: 'm³' };
    const cLean = { group: '콘크리트', spec: concSpec(o, d, 'lean'), sub: '버림', unit: 'm³' };
    const lean = (c.section && c.section.lean) || { t: 100, w: 100 };
    const lt = n0(lean.t), lw = n0(lean.w);
    let v = 0, vl = 0;
    if (it.concrete) {
        v = S.add(cAp, '(접속슬래브)', H1 === H2 ? `${m(Lt)} x ${m(H1)} x ${Wavg}` : `${f4(A)} x ${Wavg}`);
        if (lt > 0) vl = S.add(cLean, '(버림콘크리트)', `(${m(Lt)} + ${m(lw)}) x (${m(lw)} + ${m((Win + Wout) / 2)} + ${m(lw)}) x ${m(lt)}`);
    }
    if (it.pour) {
        if (v) S.add({ group: '콘크리트 타설', spec: '펌프카타설', sub: '0~15m', unit: 'm³' }, '(철근콘크리트)', f3(v));
        if (vl) S.add({ group: '콘크리트 타설', spec: '무근', sub: 'VIB제외', unit: 'm³' }, '(무근콘크리트)', f3(vl));
    }
    // 거푸집: 옆변 2 + 먼 쪽 변 (구조물쪽 변은 스티로폼). 두께가 변하면 옆면 = 종단면적 / sin
    let vForm = 0;
    if (it.form) {
        const fA = { group: '거푸집', spec: formName(o, 'approach'), sub: '0~7m', unit: 'm²' };
        const side = (Ls, ang) => (H1 === H2 ? `${m(Ls)} x ${m(H1)}` : `${f4(A)} / ${f4(sinOf(ang))}`);
        vForm += S.add(fA, '(접속슬래브 : 시점측면)', side(Ls0, a.s && a.s.ang));
        vForm += S.add(fA, '(접속슬래브 : 종점측면)', side(Ls1, a.e && a.e.ang));
        vForm += S.add(fA, '(접속슬래브 : 외측)', `${m(H1)} x ${m(Wout)}`);
        if (lt > 0) {
            const fL = { group: '거푸집', spec: formName(o, 'lean'), sub: '0~7m', unit: 'm²' };
            S.add(fL, '(버림 : 시점마감면)', `(${m(Ls0)} + ${m(lw)}) x ${m(lt)}`);
            S.add(fL, '(버림 : 종점마감면)', `(${m(Ls1)} + ${m(lw)}) x ${m(lt)}`);
            S.add(fL, '(버림 : 외측)', `(${m(lw)} + ${m(Wout)} + ${m(lw)}) x ${m(lt)}`);
        }
    }
    if (it.spacer) {
        if (vForm) S.add({ group: '스페이서', spec: '벽체용', unit: 'm²' }, '(거푸집 수직 수량과 동일)', f3(vForm));
        S.add({ group: '스페이서', spec: '슬래브 및 기초용', unit: 'm²' }, '(평면적)', `${m(Lt)} x ${Wavg}`);
    }
    // 다웰바: 구조물쪽 변 / 간격 (ACulvert INT(L / ctc))
    const dw = a.dowel || {};
    if (it.dowel && dw.dia && n0(dw.ctc) > 0) {
        const n = Math.floor(Win / n0(dw.ctc) + 1e-9);
        S.add({ group: '다웰바', spec: `${dw.dia}, L=${n0(dw.len).toLocaleString('en-US')}mm`, unit: 'EA' }, '(다웰바)', String(n), { text: `INT(${m(Win)} / ${m(n0(dw.ctc))}) = ${n}` });
    }
    // 스티로폼: 구조물쪽 단면 (Win x H2)
    if (it.styro) S.add({ group: '스티로폼', spec: `${o.general.styro} mm`, unit: 'm²' }, '(구조물 접속면)', `${m(Win)} x ${m(H2)}`);
    return S;
}

// ── 집계표 ───────────────────────────────────────────────────────────

// ACulvert 집계표 공종 이름 / 고정 행 [group, spec, unit]
const ACU_NAMES = { '스티로폼': '스치로폴', '수팽창성 지수제': '수팽창 지수제', '철근가공,조립': '철근 가공조립', '시공이음 면정리': '시공이음면정리' };
const ACU_FIXED = [
    ['거푸집', '무늬거푸집', 'm²'], ['철근 가공조립', '복잡', 'TON'], ['철근 가공조립', '보통', 'TON'], ['철근 가공조립', '간단', 'TON'],
    ['비계', '', 'm²'], ['동바리', '', '공m³'], ['잡석채움', '', 'm³'], ['지수판', '', 'm'], ['스치로폴', 'T=20mm', 'm²'], ['스치로폴', 'T=10mm', 'm²'],
    ['실런트', '', 'm'], ['다웰바', '', 'EA'], ['스페이서', '', 'm²'], ['부직포', '', 'm²'], ['Drain Board', '', 'm²'], ['PVC Pipe', '', 'm'],
    ['시트방수', '', 'm²'], ['시공이음면정리', '', 'm²'], ['수팽창 지수제', '', 'm'], ['평판재하시험', '', '회'],
];
/** 총괄집계표를 ACulvert 형식으로: 이름 바꾸고, 없는 공종은 0 행 (집계 시트 반환) */
export function acuForm(sh) {
    const nm = (g) => ACU_NAMES[g] || g;
    const spec = (it) => (it.group === '스티로폼' ? `T=${parseFloat(it.spec)}mm` : it.spec);
    const items = sh.items.map(it => ({ ...it, group: nm(it.group), spec: spec(it) }));
    const has = (g, sp) => items.some(it => it.group === g && (!sp || it.spec === sp));
    for (const [g, sp, u] of ACU_FIXED) {
        if (has(g, sp)) continue;
        if (!sp && has(g)) continue;
        const at = items.map(it => it.group).lastIndexOf(g);
        const row = { key: `${g}|${sp}||${u}|0`, group: g, spec: sp, sub: '', unit: u, vals: sh.cols.map(() => 0), refs: sh.cols.map(() => null), total: 0, zero: true };
        if (at >= 0) items.splice(at + 1, 0, row);
        else {
            const gi = gIdx(g);
            const pos = items.findIndex(it => gIdx(it.group) > gi);
            items.splice(pos < 0 ? items.length : pos, 0, row);
        }
    }
    const rows = items.map(r => [r.group, r.spec, r.sub, r.unit, ...r.vals.map(v => (v == null ? '-' : v)), r.total]);
    return { ...sh, items, rows };
}

/** parts = [{ sheet (산근 또는 집계), name }] → 집계 시트 */
function summarySheet(id, name, tab, parts, fig) {
    const keys = [], meta = new Map();
    for (const pt of parts) for (const itm of pt.sheet.items) if (!meta.has(itm.key)) { meta.set(itm.key, itm); keys.push(itm.key); }
    keys.sort((a, b) => gIdx(meta.get(a).group) - gIdx(meta.get(b).group));
    const items = keys.map(k => {
        const mt = meta.get(k);
        const vals = [], refs = [];
        for (const pt of parts) {
            const x = pt.sheet.items.find(y => y.key === k);
            const v = x ? (x.qty != null ? x.qty : x.total) : null;
            vals.push(v);
            refs.push(x ? { sheet: pt.sheet.id, key: k } : null);
        }
        const total = vals.reduce((s, v) => s + (v || 0), 0);
        return { key: k, group: mt.group, spec: mt.spec || '', sub: mt.sub || '', unit: mt.unit || '', vals, refs, total };
    });
    const cols = parts.map(pt => pt.name);
    const rows = items.map(r => [r.group, r.spec, r.sub, r.unit, ...r.vals.map(v => (v == null ? '-' : v)), r.total]);
    return { id, name, kind: '집계', tab, cols, items, rows, fig, parts: parts.map(pt => pt.sheet.id) };
}

// ── 공통 (철근) ──────────────────────────────────────────────────────

const BODY_CATS = ['암거본체', '암거기타', '암거상세부', '보,기둥철근', '현장타설말뚝'];

function rebarSheets(ctx, sum) {
    const { o } = ctx;
    const byDiaMode = o.rebarMode !== REBAR_MODES[1];
    const gradeOf = (cat) => (cat === '날개벽' ? o.general.assembly.wing : cat === '접속슬래브' ? o.general.assembly.approach : o.general.assembly.body);
    const sets = [];
    for (const b of sum.blocks) {
        const S = new QSet(`c-b${b.bi}`, `블럭${b.bi + 1} 철근 산출근거`, '공통', { type: 'rebar', bi: b.bi });
        // (cat, dia, factor) 묶음
        const grp = new Map();
        for (const r of b.rows) {
            const dk = normDia(r.dia);
            if (!dk) continue;
            const f = o.rebarWaste ? (n0(r.factor) || 1) : 1;
            const k = `${r.cat}|${dk}|${f}`;
            const e = grp.get(k) || { cat: r.cat, dia: dk, f, kg: 0, len: 0, mass: r.unitMass };
            e.kg += r.weight; e.len += r.length / K * n0(r.count);
            grp.set(k, e);
        }
        const list = [...grp.values()].sort((a, b2) => DIAS.indexOf(a.dia) - DIAS.indexOf(b2.dia));
        for (const e of list) {
            const dl = diaLabel(e.dia, fyOfCat(ctx.p, e.cat));
            const def = byDiaMode ? { group: '철근', spec: dl, unit: 'TON' } : { group: '철근', spec: gradeOf(e.cat), unit: 'TON' };
            const ex = e.f !== 1 ? `${f3(e.len)} x ${f3(e.mass)} x ${e.f} / 1000` : `${f3(e.len)} x ${f3(e.mass)} / 1000`;
            S.add(def, `(${e.cat}${byDiaMode ? '' : ' ' + dl})`, ex, { text: `${dl} : ${ex}  (길이 m x 단위중량 kg/m${e.f !== 1 ? ' x 할증' : ''} / 1000)` });
        }
        // 가공조립 (할증 제외 순중량)
        const asm = new Map();
        for (const e of list) { const gk = gradeOf(e.cat); asm.set(`${gk}|${e.cat}`, (asm.get(`${gk}|${e.cat}`) || 0) + e.kg); }
        for (const [k, kg] of asm) {
            const [gk, cat] = k.split('|');
            S.add({ group: '철근가공,조립', spec: gk, unit: 'TON' }, `(${cat})`, `${f3(kg)} / 1000`);
        }
        sets.push(S.finish());
    }
    return sets;
}

function rebarMatrix(sum, o, p) {
    const cats = Object.keys(sum.byCat);
    const dias = Object.keys(sum.byDia);
    const items = dias.map(dk => {
        const vals = cats.map(cat => {
            let kg = 0;
            for (const b of sum.blocks) for (const r of b.rows) if (normDia(r.dia) === dk && r.cat === cat) kg += o.rebarWaste ? r.weightF : r.weight;
            return kg ? kg / K : null;
        });
        const total = vals.reduce((s, v) => s + (v || 0), 0);
        const bi = barInfo(dk);
        // 이 직경이 쓰인 부위가 모두 fy ≥ 400 이면 H 표기
        const allH = cats.every((cat, j) => vals[j] == null || fyOfCat(p, cat) >= 400);
        return { key: `철근|${dk}||TON`, group: '철근', spec: diaLabel(dk, allH ? 400 : 0), sub: bi ? `${bi.mass.toFixed(3)} kg/m` : '', unit: 'TON', vals, refs: vals.map(() => null), total };
    });
    const rows = items.map(r => [r.group, r.spec, r.sub, r.unit, ...r.vals.map(v => (v == null ? '-' : v)), r.total]);
    return { id: 'c-matrix', name: '철근집계', kind: '집계', tab: '공통', cols: cats, items, rows, fig: { type: 'rebar', bi: 0 } };
}

/**
 * 강종별 직경 x 열 철근수량표 (ACulvert '철근수량 집계표' 형식: (SD500) / (SD400) 표마다 직경별 NET · 할증 행, TOTAL).
 * entries: [{ col, grade (fy), dia, n (kg), g (kg, 할증 포함) }], cols: 열 이름 순서
 */
function gradeTable(id, name, entries, cols, fig) {
    const acc = new Map();   // grade → dia → col → { n, g }
    for (const e of entries) {
        const dk = normDia(e.dia);
        if (!dk) continue;
        const gk = `SD${e.grade}`;
        if (!acc.has(gk)) acc.set(gk, new Map());
        const m = acc.get(gk);
        if (!m.has(dk)) m.set(dk, new Map());
        const x = m.get(dk).get(e.col) || { n: 0, g: 0 };
        x.n += n0(e.n); x.g += n0(e.g) || n0(e.n);
        m.get(dk).set(e.col, x);
    }
    const items = [];
    const grades = [...acc.keys()].sort((a, b) => parseInt(b.slice(2)) - parseInt(a.slice(2)));
    const nz = (v) => (v ? v : null);
    for (const gk of grades) {
        const m = acc.get(gk);
        const tN = cols.map(() => 0), tG = cols.map(() => 0);
        for (const dk of [...m.keys()].sort((a, b) => DIAS.indexOf(b) - DIAS.indexOf(a))) {
            const vN = cols.map(cl => (m.get(dk).get(cl) || { n: 0 }).n / K);
            const vG = cols.map(cl => (m.get(dk).get(cl) || { g: 0 }).g / K);
            vN.forEach((v, i) => { tN[i] += v; tG[i] += vG[i]; });
            const sN = vN.reduce((a, v) => a + v, 0), sG = vG.reduce((a, v) => a + v, 0);
            const pct = sN > 0 ? Math.round((sG / sN - 1) * 100) : 0;
            const dl = diaLabel(dk, parseInt(gk.slice(2)));
            items.push({ key: `철근(${gk})|${dk}|NET|TON`, group: `철근 (${gk})`, spec: dl, sub: 'NET', unit: 'TON', vals: vN.map(nz), refs: cols.map(() => null), total: sN });
            items.push({ key: `철근(${gk})|${dk}|할증|TON`, group: `철근 (${gk})`, spec: dl, sub: `할증 ${pct}%`, unit: 'TON', vals: vG.map(nz), refs: cols.map(() => null), total: sG });
        }
        items.push({ key: `철근(${gk})|TOTAL|NET|TON`, group: `철근 (${gk})`, spec: 'TOTAL', sub: 'NET', unit: 'TON', vals: tN.map(nz), refs: cols.map(() => null), total: tN.reduce((a, v) => a + v, 0) });
        items.push({ key: `철근(${gk})|TOTAL|할증|TON`, group: `철근 (${gk})`, spec: 'TOTAL', sub: '할증 포함', unit: 'TON', vals: tG.map(nz), refs: cols.map(() => null), total: tG.reduce((a, v) => a + v, 0) });
    }
    const rows = items.map(r => [r.group, r.spec, r.sub, r.unit, ...r.vals.map(v => (v == null ? '-' : v)), r.total]);
    return { id, name, kind: '집계', tab: '공통', cols, items, rows, fig: fig || { type: 'rebar', bi: 0 } };
}

const WING_COLS = { SL: '시점좌측', SR: '시점우측', EL: '종점좌측', ER: '종점우측' };
const WING_DESC = [[/^시점부\s*\(좌\)/, 'SL'], [/^시점부\s*\(우\)/, 'SR'], [/^종점부\s*\(좌\)/, 'EL'], [/^종점부\s*\(우\)/, 'ER']];

/** 행의 부위 키: 날개벽 SL|SR|EL|ER, 접속슬래브 A0|A1.. (저장된 옛 행은 desc 로 판정) */
function rowPart(r) {
    if (r.part) return r.part;
    if (r.cat === '날개벽') { const h = WING_DESC.find(([re]) => re.test(r.desc || '')); return h ? h[1] : 'SL'; }
    if (r.cat === '접속슬래브') { const mm = /접속슬래브\s*(\d+)/.exec(r.desc || ''); return `A${mm ? +mm[1] - 1 : 0}`; }
    return '';
}

/**
 * 철근수량 집계표: 암거 (본체/날개벽/접속슬래브 열) + 부위별 (본체 = 블럭, 날개벽 = 시좌/시우/종좌/종우, 접속슬래브 = 번호).
 * 강종: 본체·일체식 날개벽 env.fy, 옹벽식 날개벽 옹벽 fy, 접속슬래브 env.fyApproach.
 */
function rebarGradeSheets(sum, p, c, cname) {
    const wtype = Object.fromEntries(installedWings(c).map(w => [w.key, w.type]));
    const gradeOf = (r) => (r.cat === '접속슬래브' ? fyOfCat(p, '접속슬래브') : r.cat === '날개벽' && wtype[rowPart(r)] === '옹벽식' ? fyOfCat(p, '옹벽') : fyOfCat(p, ''));
    const all = [], body = [], wing = [], appr = [];
    for (const b of sum.blocks) for (const r of b.rows) {
        if (!normDia(r.dia)) continue;
        const e = { grade: gradeOf(r), dia: r.dia, n: r.weight, g: n0(r.weightF) || r.weight };
        if (BODY_CATS.includes(r.cat)) { all.push({ ...e, col: '본체' }); body.push({ ...e, col: `블럭${b.bi + 1}` }); }
        else if (r.cat === '날개벽') {
            const k = rowPart(r);
            const wt = wtype[k] || '날개벽';
            all.push({ ...e, col: wt === '옹벽식' ? '옹벽식 날개벽' : '날개벽' });
            wing.push({ ...e, col: WING_COLS[k] || k, wt });
        } else if (r.cat === '접속슬래브') {
            all.push({ ...e, col: '접속슬래브' });
            appr.push({ ...e, col: `접속슬래브${+rowPart(r).slice(1) + 1}` });
        }
    }
    const order = ['본체', '날개벽', '옹벽식 날개벽', '접속슬래브'];
    const colsAll = order.filter(cl => all.some(e => e.col === cl));
    const out = [gradeTable('c-grade', `${cname} 철근수량 집계표`, all, colsAll)];
    out.push(gradeTable('c-part-body', '본체 철근수량 집계표', body, sum.blocks.map(b => `블럭${b.bi + 1}`)));
    if (wing.length) {
        const types = [...new Set(wing.map(e => e.wt))];
        const nm = types.length === 1 && types[0] === '옹벽식' ? '옹벽식 날개벽' : types.length === 1 && types[0] === '일체식' ? '일체식 날개벽' : '날개벽';
        out.push(gradeTable('c-part-wing', `${nm} 철근수량 집계표`, wing, Object.values(WING_COLS).filter(cl => wing.some(e => e.col === cl))));
    }
    if (appr.length) {
        const cols = [...new Set(appr.map(e => e.col))].sort((a, b) => parseInt(a.replace(/\D/g, '')) - parseInt(b.replace(/\D/g, '')));
        out.push(gradeTable('c-part-approach', '접속슬래브 철근수량 집계표', appr, cols));
    }
    return out;
}

// ── 토공 ─────────────────────────────────────────────────────────────

/** 다각형을 ylo ≤ y ≤ yhi 띠로 자른 다각형 */
export function clipBand(poly, ylo, yhi) {
    const clip = (pts, keep, yc) => {
        const out = [];
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i], q = pts[(i + 1) % pts.length];
            const pin = keep(p[1]), qin = keep(q[1]);
            if (pin) out.push(p);
            if (pin !== qin) {
                const t = (yc - p[1]) / (q[1] - p[1]);
                out.push([p[0] + t * (q[0] - p[0]), yc]);
            }
        }
        return out;
    };
    let pts = poly || [];
    if (pts.length >= 3 && isFinite(ylo)) pts = clip(pts, (y) => y >= ylo, ylo);
    if (pts.length >= 3 && isFinite(yhi)) pts = clip(pts, (y) => y <= yhi, yhi);
    return pts.length >= 3 ? pts : [];
}

/** 다각형을 ylo ≤ y ≤ yhi 로 자른 면적 */
export function clipBandArea(poly, ylo, yhi) {
    const pts = clipBand(poly, ylo, yhi);
    return pts.length ? polyArea(pts) : 0;
}

/** 블록 bi, Station sta 의 토공 단면 */
export function earthSection(p, c, bi, sta) {
    const ex = excavationAt(p, c, bi, sta);
    const g = ex.g;
    const yB = ex.yBottom, yG = ex.yGround;
    const sideX = (s, sgn) => {
        if (!s) {
            const x = sgn < 0 ? g.baseX0 - (g.lean ? g.lean.w : 0) : g.baseX1 + (g.lean ? g.lean.w : 0);
            return [[x, yB], [x, yG]];
        }
        if (s.type === '가시설') return [[s.x0, yB], [s.x0, yG]];
        return s.pts;
    };
    const L = sideX(ex.left, -1), R = sideX(ex.right, 1);
    const poly = yG > yB ? [...L.slice().reverse(), ...R] : [];
    // 지층 띠 (위에서 아래)
    const bands = [];
    const layers = ex.layers;
    for (let i = 0; i < layers.length; i++) {
        const yhi = Math.min(yG, ex.toY(layers[i].top));
        const ylo = i + 1 < layers.length ? ex.toY(layers[i + 1].top) : -Infinity;
        if (yhi <= ylo) continue;
        bands.push({ name: layers[i].name, ylo, yhi, area: poly.length ? clipBandArea(poly, ylo, yhi) : 0 });
    }
    if (!layers.length && poly.length) bands.push({ name: '토사', ylo: -Infinity, yhi: yG, area: polyArea(poly) });
    const excArea = bands.reduce((s, b) => s + b.area, 0);
    // 지층 × 굴착깊이 구간 (지표에서 최초굴착·단위굴착 깊이로 나눔, ACulvert '터파기 (0 ~ 4m)')
    const depthBands = [];
    const dz = depthZones(getEarthwork(c), yG - yB);
    for (const bd of bands) {
        for (const z of dz) {
            const lo = Math.max(bd.ylo, yG - z.d1), hi = Math.min(bd.yhi, yG - z.d0);
            if (hi <= lo) continue;
            const area = poly.length ? clipBandArea(poly, lo, hi) : 0;
            if (area > 1e-6) depthBands.push({ name: bd.name, depth: z.label, d0: z.d0, area });
        }
    }
    // 구조물 (지표 아래) 면적
    const solids = [g.kind === 'DOUBLE' ? g.outer : [[0, 0], [g.W, 0], [g.W, g.Htot], [0, g.Htot]]];
    if (g.antiFloat) solids.push(g.antiFloat.left, g.antiFloat.right);
    if (g.lean) solids.push(g.lean.poly);
    const structArea = solids.reduce((s, pl) => s + clipBandArea(pl, Math.max(yB, -Infinity), yG), 0);
    const sideH = (s) => (s && s.type === '가시설' ? (yG - yB + (s.embed || 0)) : 0);
    return { ex, g, poly, bands, depthBands, depthZones: dz, excArea, structArea, backArea: Math.max(0, excArea - structArea), yB, yG, shoreL: sideH(ex.left), shoreR: sideH(ex.right), sta };
}

/** 굴착깊이 구간 [{ d0, d1 (mm), label '0 ~ 4m' }] (마지막 구간은 바닥까지) */
export function depthZones(ew, depth) {
    const st = depth > 0 ? digStages(ew, depth) : [];
    const out = [];
    let d0 = 0;
    const fm = (v) => String(+(v / 1000).toFixed(2));
    for (let i = 0; i < st.length; i++) {
        // 라벨은 굴착 단계 경계 (깊이 끝이 아닌 단계 깊이): 마지막 구간도 단계 깊이로 표기
        const f = n0(ew.dig.first), u = n0(ew.dig.unit);
        const nominal = i === 0 ? (f > 0 ? f : st[0]) : (f > 0 ? f : 0) + i * u;
        out.push({ d0, d1: i === st.length - 1 ? Infinity : st[i], label: `${fm(d0)} ~ ${fm(Math.max(nominal, st[i]))}m` });
        d0 = st[i];
    }
    if (!out.length) out.push({ d0: 0, d1: Infinity, label: `0 ~ ${fm(n0(ew.dig.first) || 4000)}m` });
    return out;
}

/** 끝단 경사부: 단면 sc(earthSection) 의 상·하단 폭과 깊이, 이격거리·경사비로 연장 */
function endPiece(c, sc) {
    const pl = sc.poly;
    if (!pl || pl.length < 3) return null;
    const h = sc.yG - sc.yB;
    if (!(h > 1)) return null;
    const near = (y) => pl.filter(q => Math.abs(q[1] - y) < 1e-3).map(q => q[0]);
    const xt = near(sc.yG), xb = near(sc.yB);
    if (xt.length < 2 || xb.length < 2) return null;
    const wt = Math.max(...xt) - Math.min(...xt), wb = Math.max(...xb) - Math.min(...xb);
    const ew = getEarthwork(c);
    const top = sc.bands[0];
    const name = top ? top.name : '토사';
    const slope = n0((ew.slope || {})[name]) || 1;
    const sd = (sc.ex && (sc.ex.left || sc.ex.right)) || null;
    if (sd && sd.type === '가시설') return null;
    const lb = sd ? n0(sd.gap) : 500;
    const lt = lb + slope * h;
    return { wt, wb, lt, lb, h, name, vol: (wt * lt + wb * lb) / 2 * h / 1e9 };
}

function earthBlock(ctx, b) {
    const { p, c, o } = ctx;
    const S = new QSet(`e-b${b.index}`, `블럭${b.index + 1} 토공 산출근거`, '토공', { type: 'earth', bi: b.index, sta: b.sta0 });
    const s0 = earthSection(p, c, b.index, b.sta0), s1 = earthSection(p, c, b.index, b.sta1);
    const Lm = f3(b.length);
    const cap = `(STA. ${fmtSta(b.sta0)} ~ STA. ${fmtSta(b.sta1)})`;
    // 1. 터파기: 지층 × 굴착깊이 구간
    const keys = [];
    for (const bd of [...s0.depthBands, ...s1.depthBands]) if (!keys.some(q => q.name === bd.name && q.depth === bd.depth)) keys.push(bd);
    keys.sort((a, b) => a.d0 - b.d0);
    const exc = [];
    const excBy = new Map();
    const addExc = (name, depth, cp, expr) => {
        const v = S.add({ group: '터파기', spec: name, sub: depth, unit: 'm³' }, cp, expr);
        exc.push(v);
        excBy.set(name, (excBy.get(name) || 0) + v);
    };
    for (const k of keys) {
        const ar = (sc) => (sc.depthBands.find(x => x.name === k.name && x.depth === k.depth) || { area: 0 }).area / 1e6;
        const a0 = ar(s0), a1 = ar(s1);
        if (a0 + a1 < 1e-6) continue;
        addExc(k.name, k.depth, cap, `(${f3(a0)} + ${f3(a1)}) / 2 x ${Lm}`);
    }
    // 암거 시·종점 끝단의 종방향 경사부 (ACulvert: (상단폭 × 상단연장 + 하단폭 × 하단연장)/2 × 깊이, 연장 = 이격거리 + 경사비 × 깊이)
    // 굴착깊이 구간마다 그 구간 위·아래의 폭·연장으로 나눠 계산 (한 구간이면 ACulvert 식과 같음)
    const endMode = o.earthEnds || '양단';
    const ends = [];
    if (endMode !== '없음' && b.index === 0) ends.push(['시점', s0]);
    if (endMode === '양단' && b.index === ctx.nb - 1) ends.push(['종점', s1]);
    for (const [lab, sc] of ends) {
        const pc = endPiece(c, sc);
        if (!pc) continue;
        // 깊이 경계 = 굴착깊이 구간 + 지층 경계 (지표에서 mm)
        const cuts = new Set([0, pc.h]);
        for (const z of sc.depthZones) if (z.d0 > 0 && z.d0 < pc.h) cuts.add(z.d0);
        for (const bd of sc.bands) { const d = sc.yG - bd.ylo; if (isFinite(d) && d > 1e-6 && d < pc.h - 1e-6) cuts.add(d); }
        const cs = [...cuts].sort((x, y) => x - y);
        const at = (d) => ({ w: pc.wt + (pc.wb - pc.wt) * d / pc.h, l: pc.lt + (pc.lb - pc.lt) * d / pc.h });
        for (let q = 0; q + 1 < cs.length; q++) {
            const d0 = cs[q], d1 = cs[q + 1];
            if (d1 - d0 < 1) continue;
            const ym = sc.yG - (d0 + d1) / 2;
            const bd = sc.bands.find(x => ym >= x.ylo && ym <= x.yhi);
            const z = sc.depthZones.find(x => (d0 + d1) / 2 >= x.d0 && (d0 + d1) / 2 < x.d1) || sc.depthZones[sc.depthZones.length - 1];
            const A = at(d0), B = at(d1);
            addExc(bd ? bd.name : pc.name, z.label, `(${lab})`,
                `(${f3(A.w / 1000)} x ${f3(A.l / 1000)} + ${f3(B.w / 1000)} x ${f3(B.l / 1000)}) / 2 x ${f3((d1 - d0) / 1000)}`);
        }
    }
    // 2. 되메우기 = 터파기 − 지반선 이하의 구체 (ACulvert: 구체공제 행 + 터파기 행)
    let back = 0;
    if (exc.length) {
        back += S.add({ group: '되메우기', unit: 'm³' }, '(구체공제)', `-((${f3(s0.structArea / 1e6)} + ${f3(s1.structArea / 1e6)}) / 2 x ${Lm})`);
        back += S.add({ group: '되메우기', unit: 'm³' }, '(터파기)', exc.map(f3).join(' + '));
    }
    // 3. 유용토 = 터파기 − 되메우기 (지층별: 구체공제를 지층별 터파기 비율로 나눔)
    if (exc.length) {
        const tot = [...excBy.values()].reduce((a, v) => a + v, 0);
        const ded = tot - back;
        for (const [nm, v] of excBy) {
            const share = tot > 0 ? ded * v / tot : 0;
            if (share < 1e-9) continue;
            S.add({ group: '유용토', spec: nm, unit: 'm³' }, '(터파기 - 되메우기)',
                excBy.size === 1 ? `${f3(v)} - ${f3(back)}` : `${f3(v)} - ${f3(v - share)}`);
        }
    }
    for (const [side, k] of [['좌측', 'shoreL'], ['우측', 'shoreR']]) {
        if (s0[k] > 0 || s1[k] > 0) S.add({ group: '가시설', spec: 'H-Pile + 토류판', unit: 'm²' }, `(${side})`, `(${m(s0[k])} + ${m(s1[k])}) / 2 x ${Lm}`);
    }
    // 기초잡석: 일반수량 '잡석채움' 으로 옮김 (ACulvert 와 같게, bodyGeneral)
    const g = s0.g;
    // 유출입부 접속판 하부 잡석채움
    if (parapetApplicable(c)) {
        const pr = getParapet(c);
        const nb = ctx.nb;
        for (const ei of [0, 1]) {
            if ((ei === 0 && b.index !== 0) || (ei === 1 && b.index !== nb - 1)) continue;
            const e = pr.ends[ei];
            if (!e || !e.apron || !e.apron.use || !e.rubble || !e.rubble.use || !(n0(e.rubble.T) > 0)) continue;
            S.add({ group: '잡석채움', spec: `t=${n0(e.rubble.T)}mm`, unit: 'm³' }, `(유출입부-${ei === 0 ? '시점' : '종점'})`,
                `${m(g.W)} x (${m(n0(e.apron.L1))} + ${m(n0(e.apron.L2))}) / 2 x ${m(n0(e.rubble.T))}`);
        }
    }
    void o;
    const sh = S.finish();
    sh.sections = [s0, s1];
    return sh;
}

// ── 전체 ─────────────────────────────────────────────────────────────

/**
 * 수량산출.  opts = { ci, ...옵션 덮어쓰기 }
 */
export function quantities(p, opts = {}) {
    const ci = opts.ci | 0;
    const c = p.culverts[ci];
    const o = merge(getQuantityOptions(p, ci), opts);
    const d = getDesign(p);
    const bl = blocks(c);
    const ctx = { p, c, ci, o, d, nb: bl.length, pp: null, ppConc: [] };
    if (o.parapetCol && parapetApplicable(c)) ctx.pp = new QSet('g-pp', '난간벽·차수벽 산출근거', '일반', { type: 'body', bi: 0 });
    const sheets = [];
    const cname = c.name || `암거${ci + 1}`;

    // 철근 제원 집계 (공통 탭 + 일반수량의 철근가공조립)
    let sum = { blocks: [], byDia: {}, byCat: {}, total: { net: 0, gross: 0 } };
    try { sum = scheduleSummary(p, c); } catch (e) { console.warn('[quantity] 철근', e); }
    // 철근가공조립 (일반수량, ACulvert '철근 복잡 tonf'): 순중량, 조건에 맞는 철근 행만
    const asm = (S, spec, pick) => {
        if (!o.items.asmGeneral) return S;
        let kg = 0;
        for (const b of sum.blocks) for (const r of b.rows) if (normDia(r.dia) && pick(r, b)) kg += n0(r.weight);
        if (kg > 0) S.add({ group: '철근가공,조립', spec, unit: 'TON' }, '(철근 순중량)', `${f3(kg)} / 1000`);
        return S;
    };

    // ── 일반 ──
    const bodySets = bl.map(b => asm(bodyGeneral(ctx, b.index), o.general.assembly.body, (r, rb) => rb.bi === b.index && BODY_CATS.includes(r.cat)).finish());
    sheets.push(...bodySets);
    const gBody = summarySheet('g-body', `${cname} 일반수량 집계표`, '일반', bodySets.map((s, i) => ({ sheet: s, name: `Block${i + 1}` })), { type: 'body', bi: 0 });
    sheets.push(gBody);
    const groups = [{ sheet: gBody, name: o.parapetCol ? '암거' : cname }];
    const treeG = [{ id: gBody.id, label: gBody.name, kind: '집계', children: bodySets.map(s => ({ id: s.id, label: s.name, kind: '산근' })) }];
    if (ctx.pp && ctx.pp.items.length) {
        const rs = ctx.ppConc.filter(v => v);
        if (o.items.pour && rs.length) ctx.pp.add({ group: '콘크리트 타설', spec: '펌프카타설', sub: '0~15m', unit: 'm³' }, '(철근콘크리트)', rs.map(f3).join(' + '));
        const pp = ctx.pp.finish();
        sheets.push(pp);
        groups.push({ sheet: pp, name: '난간벽' });
        treeG.push({ id: pp.id, label: pp.name, kind: '산근' });
    }
    const wings = installedWings(c);
    for (const type of ['일체식', '옹벽식']) {
        const ws = wings.filter(w => w.type === type);
        if (!ws.length) continue;
        const sets = ws.map(w => asm(wingGeneral(ctx, w), o.general.assembly.wing, (r) => r.cat === '날개벽' && rowPart(r) === w.key).finish());
        sheets.push(...sets);
        const id = type === '일체식' ? 'g-wi' : 'g-ww';
        const sm = summarySheet(id, `${type} 날개벽 집계표`, '일반', sets.map((s, i) => ({ sheet: s, name: `${WING_NAMES[ws[i].key]}` })), sets[0].fig);
        sm.isWall = type === '옹벽식';
        sheets.push(sm);
        groups.push({ sheet: sm, name: `${type} 날개벽`, isWall: sm.isWall });
        treeG.push({ id, label: sm.name, kind: '집계', children: sets.map(s => ({ id: s.id, label: s.name, kind: '산근' })) });
    }
    if (hasApproach(c)) {
        const list = getApproach(c).list;
        const sets = list.map((a, i) => asm(approachGeneral(ctx, a, i), o.general.assembly.approach, (r) => r.cat === '접속슬래브' && rowPart(r) === `A${i}`).finish());
        sheets.push(...sets);
        const sm = summarySheet('g-ap', '접속슬래브 집계표', '일반', sets.map((s, i) => ({ sheet: s, name: `접속슬래브${i + 1}` })), sets[0] && sets[0].fig);
        sheets.push(sm);
        groups.push({ sheet: sm, name: '접속슬래브' });
        treeG.push({ id: 'g-ap', label: sm.name, kind: '집계', children: sets.map(s => ({ id: s.id, label: s.name, kind: '산근' })) });
    }
    let gTot = summarySheet('g-total', '일반수량 총괄집계표', '일반', groups.filter(x => o.wallInTotal || !x.isWall), { type: 'body', bi: 0 });
    if (o.acuSummary) gTot = acuForm(gTot);
    sheets.push(gTot);

    // ── 공통 (철근) ──
    // 철근은 철근 제원(블록별 행, 날개벽·접속슬래브 포함)을 그대로 집계한다
    const rSets = rebarSheets(ctx, sum);
    sheets.push(...rSets);
    const cBody = summarySheet('c-body', `${cname} 철근 집계표`, '공통', rSets.map((s, i) => ({ sheet: s, name: `Block${i + 1}` })), { type: 'rebar', bi: 0 });
    sheets.push(cBody);
    const cMat = rebarMatrix(sum, o, p);
    sheets.push(cMat);
    const gSheets = rebarGradeSheets(sum, p, c, cname);
    const cGrade = gSheets[0];
    sheets.push(...gSheets);
    const cTot = summarySheet('c-total', '공통수량 총괄집계표', '공통', [{ sheet: cBody, name: cname }], { type: 'rebar', bi: 0 });
    sheets.push(cTot);
    const treeC = [{ id: 'c-body', label: cBody.name, kind: '집계', children: rSets.map(s => ({ id: s.id, label: s.name, kind: '산근' })) }, { id: 'c-matrix', label: '철근집계 (직경 x 부위)', kind: '집계', children: [] }, { id: 'c-grade', label: cGrade.name, kind: '집계', children: gSheets.slice(1).map(x => ({ id: x.id, label: x.name, kind: '집계' })) }];

    // ── 토공 ──
    let eSets = [];
    try { eSets = bl.map(b => earthBlock(ctx, b)); } catch (e) { console.warn('[quantity] 토공', e); }
    sheets.push(...eSets);
    const eBody = summarySheet('e-body', `${cname} 토공 집계표`, '토공', eSets.map((s, i) => ({ sheet: s, name: `Block${i + 1}` })), { type: 'earth', bi: 0, sta: bl[0] && bl[0].sta0 });
    sheets.push(eBody);
    const eTot = summarySheet('e-total', '토공수량 총괄집계표', '토공', [{ sheet: eBody, name: cname }], eBody.fig);
    sheets.push(eTot);
    const treeE = [{ id: 'e-body', label: eBody.name, kind: '집계', children: eSets.map(s => ({ id: s.id, label: s.name, kind: '산근' })) }];

    const trees = {
        일반: [{ id: 'g-total', label: gTot.name, kind: '집계', children: treeG }],
        공통: [{ id: 'c-total', label: cTot.name, kind: '집계', children: treeC }],
        토공: [{ id: 'e-total', label: eTot.name, kind: '집계', children: treeE }],
    };
    const sumGroup = (sh, grp) => sh.items.filter(r => r.group === grp).reduce((s, r) => s + r.total, 0);
    const totals = {
        concrete: sumGroup(gTot, '콘크리트'),
        concreteBody: bodySets.reduce((s, x) => s + x.items.filter(r => r.group === '콘크리트' && !r.sub).reduce((a, r) => a + r.qty, 0), 0),
        formwork: sumGroup(gTot, '거푸집'),
        rebar: sumGroup(cBody, '철근'),
        rebarNet: sum.total.net / K, rebarGross: sum.total.gross / K,
        excavation: sumGroup(eTot, '터파기'),
        backfill: sumGroup(eTot, '되메우기'),
        surplus: sumGroup(eTot, '유용토'),
        length: bl.reduce((s, b) => s + b.length, 0),
    };
    const map = new Map(sheets.map(s => [s.id, s]));
    return { ci, name: cname, opts: o, trees, totals, sheets, sheet: (id) => map.get(id) };
}

/**
 * 여러 암거 총괄 집계표 (ACulvert '수량집계표': 공종 행 × 암거(STA) 열 + 계).
 *   m-general : 각 암거 '일반수량 총괄집계표'
 *   m-rebar   : 강종(SD…)별 직경 NET / 할증 행 × 암거 열 (각 암거 '철근수량 집계표' 합)
 *   m-earth   : 각 암거 '토공수량 총괄집계표'
 * 반환은 quantities() 와 같은 꼴 (quantityToExcelXml 에 그대로 넘긴다). 암거 하나가 실패하면 errors 에 적고 건너뛴다.
 */
export function quantitiesAll(p, opts = {}) {
    const list = [], errors = [];
    const used = new Map();
    (p.culverts || []).forEach((c, ci) => {
        try {
            const r = quantities(p, { ...opts, ci });
            let nm = r.name;
            const k = used.get(nm) || 0;
            used.set(nm, k + 1);
            if (k) nm = `${nm} (${k + 1})`;
            list.push({ ci, name: nm, r });
        } catch (e) { errors.push({ ci, name: c.name || `암거${ci + 1}`, error: e.message }); }
    });
    const cols = list.map(x => x.name);
    const detach = (sh) => { sh.items.forEach(it => { it.refs = it.refs.map(() => null); }); sh.parts = []; return sh; };
    const gen = detach(summarySheet('m-general', '총괄 일반수량 집계표', '일반', list.map(x => ({ sheet: x.r.sheet('g-total'), name: x.name })), null));
    const earth = detach(summarySheet('m-earth', '총괄 토공수량 집계표', '토공', list.map(x => ({ sheet: x.r.sheet('e-total'), name: x.name })), null));
    // 철근: 각 암거 강종표의 직경별 NET·할증 합계 → 암거 열
    const entries = [];
    for (const x of list) {
        const sh = x.r.sheet('c-grade');
        if (!sh) continue;
        const acc = new Map();
        for (const it of sh.items) {
            const m = /^철근\(SD(\d+)\)\|([^|]+)\|(NET|할증)\|/.exec(it.key);
            if (!m || m[2] === 'TOTAL') continue;
            const k = `${m[1]}|${m[2]}`;
            const e = acc.get(k) || { col: x.name, grade: +m[1], dia: m[2], n: 0, g: 0 };
            if (m[3] === 'NET') e.n = it.total * K; else e.g = it.total * K;
            acc.set(k, e);
        }
        entries.push(...acc.values());
    }
    const rebar = gradeTable('m-rebar', '총괄 철근수량 집계표', entries, cols, null);
    const sheets = [gen, rebar, earth];
    const map = new Map(sheets.map(s => [s.id, s]));
    const sumOf = (sh, grp) => sh.items.filter(r => r.group === grp).reduce((s, r) => s + r.total, 0);
    return {
        name: '전체 암거', opts: { ...getQuantityOptions(p, 0), ...opts, refSummary: false, refBasis: false }, cols, errors, sheets, sheet: (id) => map.get(id),
        culverts: list.map(x => ({ ci: x.ci, name: x.name, totals: x.r.totals })),
        totals: { concrete: sumOf(gen, '콘크리트'), formwork: sumOf(gen, '거푸집'), rebarNet: list.reduce((s, x) => s + x.r.totals.rebarNet, 0), rebarGross: list.reduce((s, x) => s + x.r.totals.rebarGross, 0) },
    };
}

// ── Excel (SpreadsheetML 2003) ───────────────────────────────────────

const xesc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\n/g, '&#10;');

function sheetName(name, used) {
    let s = String(name).replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || 'Sheet';
    let k = 2;
    const base = s;
    while (used.has(s)) s = `${base.slice(0, 27)}(${k++})`;
    used.add(s);
    return s;
}

/**
 * opts: { sheets:[id] (없으면 전체), refSummary, refBasis, title }
 * 산근: A 공종 | B 번호 | C 산출근거 | D 수량 | E 단위   ('계' 행 = SUM)
 * 집계: A 공종 | B 규격 | C 구분 | D 단위 | E.. 구조물/블록 | 합계
 */
export function quantityToExcelXml(result, opts = {}) {
    const o = { refSummary: result.opts.refSummary, refBasis: result.opts.refBasis, ...opts };
    const want = opts.sheets ? new Set(opts.sheets) : null;
    // 시트 순서: 탭별 (총괄 → 집계 → 산근)
    const rank = (s) => ({ 일반: 0, 공통: 1, 토공: 2 }[s.tab] ?? 3) * 10 + (s.id.endsWith('total') ? 0 : s.kind === '집계' ? 1 : 2);
    const list = result.sheets.filter(s => !want || want.has(s.id)).slice().sort((a, b) => rank(a) - rank(b));
    const used = new Set();
    const names = new Map(list.map(s => [s.id, sheetName(s.name, used)]));
    // 1차: 주소 (행 번호) 배치
    const addr = new Map();   // `${sheetId}|${key}` → { r, c }
    for (const s of list) {
        if (s.kind === '산근') {
            let r = 4;           // 1 제목, 2 빈 줄, 3 머리
            for (const it of s.items) {
                r++;              // 공종
                for (const cp of it.caps) { r++; r += cp.lines.length; }
                r++;              // 계
                addr.set(`${s.id}|${it.key}`, { r: r - 1, c: 4 });
                r++;              // 빈 줄
            }
        } else {
            s.items.forEach((it, i) => addr.set(`${s.id}|${it.key}`, { r: 4 + i, c: 5 + s.cols.length }));
        }
    }
    const ref = (rf) => {
        if (!rf || !names.has(rf.sheet)) return null;
        const a = addr.get(`${rf.sheet}|${rf.key}`);
        if (!a) return null;
        const target = result.sheet(rf.sheet);
        if (target.kind === '산근' && !o.refBasis) return null;
        if (target.kind === '집계' && !o.refSummary) return null;
        return `='${names.get(rf.sheet).replace(/'/g, "''")}'!R${a.r}C${a.c}`;
    };
    const cell = (v, style, extra = '') => {
        if (v == null || v === '') return `<Cell ss:StyleID="${style}"${extra}/>`;
        if (typeof v === 'number') return `<Cell ss:StyleID="${style}"${extra}><Data ss:Type="Number">${+v.toFixed(6)}</Data></Cell>`;
        return `<Cell ss:StyleID="${style}"${extra}><Data ss:Type="String">${xesc(v)}</Data></Cell>`;
    };
    const fcell = (formula, v, style) => `<Cell ss:StyleID="${style}" ss:Formula="${xesc(formula)}"><Data ss:Type="Number">${+(+v || 0).toFixed(6)}</Data></Cell>`;
    const ws = [];
    for (const s of list) {
        const rows = [];
        let widths;
        if (s.kind === '산근') {
            widths = [130, 34, 380, 90, 50];
            rows.push(`<Row ss:Height="22">${cell(s.name, 'title', ' ss:MergeAcross="4"')}</Row>`, '<Row/>');
            rows.push(`<Row>${['공 종', '', '산 출 근 거', '수 량', '단위'].map(t => cell(t, 'th')).join('')}</Row>`);
            let r = 4;
            for (const it of s.items) {
                rows.push(`<Row>${cell(`${it.no}. ${it.group}`, 'grp')}${cell('', 'tx')}${cell(it.sub ? `[${it.sub}]` : '', 'tx')}${cell('', 'tx')}${cell('', 'tx')}</Row>`); r++;
                const first = r + 1;
                let firstCap = true;
                for (const cp of it.caps) {
                    rows.push(`<Row>${cell(firstCap && it.spec ? `(${it.spec})` : '', 'tx')}${cell('', 'tx')}${cell(cp.cap, 'cap')}${cell('', 'tx')}${cell('', 'tx')}</Row>`); r++;
                    firstCap = false;
                    for (const ln of cp.lines) {
                        r++;
                        const val = o.refBasis ? fcell(`=${exprFormula(ln.expr)}`, ln.value, 'num') : cell(ln.value, 'num');
                        rows.push(`<Row>${cell('', 'tx')}${cell(ln.mark, 'mark')}${cell(ln.text, 'tx')}${val}${cell('', 'tx')}</Row>`);
                    }
                }
                r++;
                const sumF = `=SUM(R${first}C4:R${r - 1}C4)`;
                rows.push(`<Row>${cell('', 'tx')}${cell('', 'tx')}${cell('계', 'sum')}${o.refBasis ? fcell(sumF, it.qty, 'sumnum') : cell(it.qty, 'sumnum')}${cell(it.unit, 'sum')}</Row>`);
                rows.push('<Row/>'); r++;
            }
        } else {
            const nc = s.cols.length;
            widths = [110, 100, 80, 40, ...s.cols.map(() => 80), 90];
            rows.push(`<Row ss:Height="22">${cell(s.name, 'title', ` ss:MergeAcross="${4 + nc}"`)}</Row>`, '<Row/>');
            rows.push(`<Row>${['공 종', '규 격', '구 분', '단위', ...s.cols, '합 계'].map(t => cell(t, 'th')).join('')}</Row>`);
            s.items.forEach((it, i) => {
                const r = 4 + i;
                const vals = it.vals.map((v, k) => {
                    const f = ref(it.refs[k]);
                    if (v == null) return cell('-', 'numc');
                    return f ? fcell(f, v, 'num') : cell(v, 'num');
                }).join('');
                const tot = nc ? fcell(`=SUM(R${r}C5:R${r}C${4 + nc})`, it.total, 'sumnum') : cell(it.total, 'sumnum');
                rows.push(`<Row>${cell(it.group, 'grp')}${cell(it.spec, 'tx')}${cell(it.sub, 'tx')}${cell(it.unit, 'txc')}${vals}${tot}</Row>`);
            });
        }
        ws.push(`<Worksheet ss:Name="${xesc(names.get(s.id))}"><Table>${widths.map(w => `<Column ss:Width="${w}"/>`).join('')}${rows.join('')}</Table>`
            + '<WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><PageSetup><Layout x:Orientation="Landscape"/></PageSetup><FitToPage/></WorksheetOptions></Worksheet>');
    }
    const bd = '<Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders>';
    const font = 'ss:FontName="맑은 고딕" x:CharSet="129"';
    const styles = `<Styles>
<Style ss:ID="Default" ss:Name="Normal"><Font ${font} ss:Size="10"/></Style>
<Style ss:ID="title"><Font ${font} ss:Size="14" ss:Bold="1"/></Style>
<Style ss:ID="th"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/>${bd}<Font ${font} ss:Bold="1"/><Interior ss:Color="#DCE6F1" ss:Pattern="Solid"/></Style>
<Style ss:ID="grp">${bd}<Font ${font} ss:Bold="1"/></Style>
<Style ss:ID="cap">${bd}<Font ${font} ss:Color="#1F4E79"/></Style>
<Style ss:ID="tx">${bd}</Style>
<Style ss:ID="txc"><Alignment ss:Horizontal="Center"/>${bd}</Style>
<Style ss:ID="mark"><Alignment ss:Horizontal="Center"/>${bd}</Style>
<Style ss:ID="num"><Alignment ss:Horizontal="Right"/>${bd}<NumberFormat ss:Format="#,##0.000"/></Style>
<Style ss:ID="numc"><Alignment ss:Horizontal="Center"/>${bd}</Style>
<Style ss:ID="sum"><Alignment ss:Horizontal="Center"/>${bd}<Font ${font} ss:Bold="1"/><Interior ss:Color="#F2F2F2" ss:Pattern="Solid"/></Style>
<Style ss:ID="sumnum"><Alignment ss:Horizontal="Right"/>${bd}<Font ${font} ss:Bold="1"/><Interior ss:Color="#F2F2F2" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0.000"/></Style>
</Styles>`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet" xmlns:html="http://www.w3.org/TR/REC-html40">
<DocumentProperties xmlns="urn:schemas-microsoft-com:office:office"><Title>${xesc(opts.title || `${result.name} 수량산출서`)}</Title></DocumentProperties>
${styles}
${ws.join('\n')}
</Workbook>`;
}

/**
 * 수량산출서 → .xlsx (Uint8Array). 내용·수식 연결은 quantityToExcelXml 과 같다 (산근 수량 = 산식, 계 = SUM, 집계 = 산근·집계 시트 참조).
 * opts: { sheets:[id], refSummary, refBasis, title }
 */
export function quantityToXlsx(result, opts = {}) {
    const o = { refSummary: result.opts.refSummary, refBasis: result.opts.refBasis, ...opts };
    const want = opts.sheets ? new Set(opts.sheets) : null;
    const rank = (s) => ({ 일반: 0, 공통: 1, 토공: 2 }[s.tab] ?? 3) * 10 + (s.id.endsWith('total') ? 0 : s.kind === '집계' ? 1 : 2);
    const list = result.sheets.filter(s => !want || want.has(s.id)).slice().sort((a, b) => rank(a) - rank(b));
    const used = new Set();
    const names = new Map(list.map(s => [s.id, uniqueSheetName(s.name, used)]));
    const A1 = (r, c) => cellRef(r - 1, c - 1);    // 1부터 → 'D5'
    const addr = new Map();
    for (const s of list) {
        if (s.kind === '산근') {
            let r = 4;
            for (const it of s.items) {
                r++;
                for (const cp of it.caps) { r++; r += cp.lines.length; }
                r++;
                addr.set(`${s.id}|${it.key}`, { r: r - 1, c: 4 });
                r++;
            }
        } else s.items.forEach((it, i) => addr.set(`${s.id}|${it.key}`, { r: 4 + i, c: 5 + s.cols.length }));
    }
    const ref = (rf) => {
        if (!rf || !names.has(rf.sheet)) return null;
        const a = addr.get(`${rf.sheet}|${rf.key}`);
        if (!a) return null;
        const target = result.sheet(rf.sheet);
        if (target.kind === '산근' && !o.refBasis) return null;
        if (target.kind === '집계' && !o.refSummary) return null;
        return `'${names.get(rf.sheet).replace(/'/g, "''")}'!${A1(a.r, a.c)}`;
    };
    const num = (v, s, f) => (f ? { v: +(+v || 0).toFixed(6), f, s } : v == null || v === '' ? { s } : { v: typeof v === 'number' ? +v.toFixed(6) : v, s });
    const tx = (v, s = 'td') => (v == null || v === '' ? { s } : { v: String(v), s });
    const sheets = [];
    for (const s of list) {
        const rows = [];
        let cols;
        if (s.kind === '산근') {
            cols = [24, 6, 70, 16, 8];
            rows.push({ height: 22, cells: [{ v: s.name, s: 'h1', across: 4 }] }, []);
            rows.push(['공 종', '', '산 출 근 거', '수 량', '단위'].map(t => ({ v: t || ' ', s: 'th' })));
            let r = 4;
            for (const it of s.items) {
                rows.push([tx(`${it.no}. ${it.group}`, 'grp'), tx(''), tx(it.sub ? `[${it.sub}]` : ''), tx(''), tx('')]); r++;
                const first = r + 1;
                let firstCap = true;
                for (const cp of it.caps) {
                    rows.push([tx(firstCap && it.spec ? `(${it.spec})` : ''), tx(''), tx(cp.cap), tx(''), tx('')]); r++;
                    firstCap = false;
                    for (const ln of cp.lines) {
                        r++;
                        rows.push([tx(''), tx(ln.mark, 'tdc'), tx(ln.text), o.refBasis ? num(ln.value, 'qnum', exprFormula(ln.expr)) : num(ln.value, 'qnum'), tx('')]);
                    }
                }
                r++;
                rows.push([tx(''), tx(''), tx('계', 'qsum'), o.refBasis ? num(it.qty, 'qsumnum', `SUM(${A1(first, 4)}:${A1(r - 1, 4)})`) : num(it.qty, 'qsumnum'), tx(it.unit, 'qsum')]);
                rows.push([]); r++;
            }
        } else {
            const nc = s.cols.length;
            cols = [20, 18, 14, 7, ...s.cols.map(() => 14), 16];
            rows.push({ height: 22, cells: [{ v: s.name, s: 'h1', across: 4 + nc }] }, []);
            rows.push(['공 종', '규 격', '구 분', '단위', ...s.cols, '합 계'].map(t => ({ v: t || ' ', s: 'th' })));
            s.items.forEach((it, i) => {
                const r = 4 + i;
                const vals = it.vals.map((v, k) => (v == null ? tx('-', 'tdc') : num(v, 'qnum', ref(it.refs[k]))));
                const tot = nc ? num(it.total, 'qsumnum', `SUM(${A1(r, 5)}:${A1(r, 4 + nc)})`) : num(it.total, 'qsumnum');
                rows.push([tx(it.group, 'grp'), tx(it.spec), tx(it.sub), tx(it.unit, 'tdc'), ...vals, tot]);
            });
        }
        sheets.push({ name: names.get(s.id), cols, rows, landscape: true });
    }
    return buildXlsx({ title: opts.title || `${result.name} 수량산출서`, sheets });
}

/** 시트 그대로 텍스트 표 (미리보기/검증용) */
export function sheetText(sheet) {
    const fmt = (v) => (typeof v === 'number' ? v.toFixed(3) : String(v ?? ''));
    const head = sheet.kind === '산근' ? ['공 종', '', '산 출 근 거', '수 량', '단위'] : ['공 종', '규 격', '구 분', '단위', ...sheet.cols, '합 계'];
    return [head, ...sheet.rows].map(r => r.map(fmt).join('\t')).join('\n');
}
