// report.js - 구조계산서 (출력 > 구조계산서, 매뉴얼 m3 2장)
//
// 계산 모듈(design/loads/combos/frame2d/designForces/rcDesign/rebar/buoyancy/pile)의 결과를
// 장(chapter) 단위의 블록 목록으로 모으고, 이것을 HTML(미리보기·인쇄) 과 SpreadsheetML 2003(.xls, 텍스트형) 으로 만든다.
//
// buildReport(p, c, opts) → {
//   title, toc: [{ id, no, title, subs:[...] }], html, chapters: [{ id, no, title, blocks }], figures: [{ no, title, drawing, chapter }]
// }
//   opts = { checks: [checkIndex...] (기본 [0]), chapters: [id...] (기본 전체), cover: true, toc: true,
//            figures: true, loadFigures: true, figWidth: 560 }
// reportToExcelXml(report) → SpreadsheetML 2003 XML 문자열 (장마다 워크시트 1개, 셀 참조 없는 텍스트)
// reportFiguresDrawing(report) → Drawing (모든 삽도를 격자로 배치, DXF 저장용)
//
// 블록 형식: { t:'h1'|'h2'|'h3'|'p'|'eq'|'note', text } | { t:'table', head:[[cell]], rows:[[cell]] } | { t:'fig', no, title, drawing }
//   cell = 문자열 | 숫자 | { v, cls:'ok'|'ng'|'num', cs, rs, dec }

import { rigidZones } from './rigidZone.js';
import { getDesign, culvertK, K0, KaRankine, isLsd } from './design.js';
import { loadCases } from './loads.js';
import { combos as comboList, comboTable, comboKinds } from './combos.js';
import { toSolverLoad } from './frameModel.js';
import { designForces } from './designForces.js';
import { flexure, requiredAs, pmCheck, shear as rcShear, crack as rcCrack, shrinkageRatio } from './rcDesign.js';
import { flexureLsd, requiredAsLsd, pmCheckLsd, shearLsd, serviceLsd } from './rcLsd.js';
import { mainBarLayout, steelAt, barArea, barD, memberThickness, hText, fyOfCat } from './rebar.js';
import { horzLayout, horzAsAt, getHorzSet } from './rebarHorz.js';
import { horzCheck } from './rebarCheck.js';
import { exposureCheck, TC_DUR_HEAD, GRADE_LIMIT } from './exposure.js';
import { stmModel, stmCheck, stmDrawing } from './stmCorner.js';
import { buoyancyCheck, bearingCheck } from './buoyancy.js';
import { pileSprings, pileCheck } from './pileFound.js';
import { getChecks, checkCondition, sectionName } from './loadHelpers.js';
import { sectionGeom, concreteArea, slabHaunchEff } from './sectionGeom.js';
import { columnWalls, beamColCheck, hasColumns } from './beamCol.js';
import { hasApproach, approachCheck, bracketCheck } from './approachRebar.js';
import { getHaunchRebar } from './rebarHaunch.js';
import { shearLayout, spacingAt, groupXToS } from './shearBars.js';
import { girderAnalysis } from './girder.js';
import { girderDrawing } from '../draw/girderDraw.js';
import { blocks as blockList } from '../core/model.js';
import { foundRowOfBlock } from './foundType.js';
import { Drawing, COLOR } from '../cad/drawing.js';
import { sectionDrawing, drawSection } from '../draw/sectionDraw.js';
import { sectionPieces } from './sectionPieces.js';
import { newFrameDrawing, drawModel, drawOutline, drawDiagram, drawLoadCase } from '../draw/frameDraw.js';
import { drawingToSvg } from '../draw/svgExport.js';
import { buildXlsx, uniqueSheetName, cellRef } from '../core/xlsxWriter.js';

// ── 장 목록 ──────────────────────────────────────────────────────────

export const CHAPTERS = [
    { id: 'summary', title: '해석 및 설계 요약', perCheck: true },
    { id: 'design', title: '설계조건', perCheck: false },
    { id: 'exposure', title: '노출등급', perCheck: true, lsdOnly: true },
    { id: 'section', title: '단면형상', perCheck: true },
    { id: 'loads', title: '하중산정', perCheck: true },
    { id: 'combos', title: '하중조합', perCheck: true },
    { id: 'analysis', title: '구조해석', perCheck: true },
    { id: 'forces', title: '단면력정리', perCheck: true, lsdOnly: true },
    { id: 'members', title: '단면검토', perCheck: true },
    { id: 'service', title: '사용성 검토', perCheck: true },
    { id: 'buoy', title: '부력 및 지지력 검토', perCheck: true },
    { id: 'found', title: '기초 검토', perCheck: true },
    { id: 'horz', title: '수평철근 검토', perCheck: true },
    { id: 'joint', title: '절점부 검토', perCheck: true },
    { id: 'stm', title: 'STM해석 우각부 검토', perCheck: true, lsdOnly: true },
    { id: 'approach', title: '접속슬래브 검토', perCheck: false },
    { id: 'girder', title: '기둥 및 종방향 거더 검토', perCheck: false },
    { id: 'refs', title: '참고문헌', perCheck: false },
];

/** 기본 철근 (배근 입력이 없을 때 가정) */
export const DEFAULT_BAR = { dia: 'D16', ctc: 250 };

// ── 숫자 형식 ────────────────────────────────────────────────────────

const fx = (v, d = 3) => (v == null || !isFinite(v) ? '-' : (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toFixed(d));
const n0 = (v) => (isFinite(+v) ? +v : 0);
const f0 = (v) => fx(v, 0), f1 = (v) => fx(v, 1), f2 = (v) => fx(v, 2), f3 = (v) => fx(v, 3), f4 = (v) => fx(v, 4), f5 = (v) => fx(v, 5);
const OK = (b, txt) => (b == null ? { v: '-' } : { v: txt || (b ? 'O.K' : 'N.G'), cls: b ? 'ok' : 'ng' });
const num = (v, d = 3) => ({ v: fx(v, d), cls: 'num' });

// ── 문서 빌더 ────────────────────────────────────────────────────────

class Doc {
    constructor(rep, chapter) { this.rep = rep; this.ch = chapter; this.blocks = []; }
    h2(text) { this.blocks.push({ t: 'h2', text }); this.ch.subs.push(text); return this; }
    h3(text) { this.blocks.push({ t: 'h3', text }); return this; }
    p(text) { this.blocks.push({ t: 'p', text }); return this; }
    eq(text) { this.blocks.push({ t: 'eq', text }); return this; }
    lines(arr) { for (const s of arr || []) this.blocks.push({ t: /O\.K|N\.G/.test(s) ? 'eqk' : 'eq', text: s }); return this; }
    note(text) { this.blocks.push({ t: 'note', text }); return this; }
    table(head, rows) { this.blocks.push({ t: 'table', head, rows }); return this; }
    fig(drawing, title) {
        if (!this.rep.opts.figures || !drawing) return this;
        const no = this.rep.figures.length + 1;
        this.rep.figures.push({ no, title, drawing, chapter: this.ch.id });
        this.blocks.push({ t: 'fig', no, title, drawing });
        return this;
    }
}

// ── 공용 계산 (검토단면별 캐시) ─────────────────────────────────────

function ctxFor(rep, k) {
    if (rep.cache.has(k)) return rep.cache.get(k);
    const { p, c } = rep;
    const cond = checkCondition(p, c, k, 'calc');
    const x = { k, cond, bi: cond.bi, g: cond.g, name: cond.name || sectionName(k) };
    let dfv;
    Object.defineProperty(x, 'df', { get() { if (dfv === undefined) { try { dfv = designForces(p, c, k); } catch (e) { dfv = null; x.dfError = e.message; } } return dfv; } });
    let lay;
    Object.defineProperty(x, 'layout', { get() { if (lay === undefined) { try { lay = mainBarLayout(p, c, x.bi); } catch (e) { lay = null; } } return lay; } });
    rep.cache.set(k, x);
    return x;
}

// ── 1. 설계조건 ─────────────────────────────────────────────────────

function chDesign(rep, doc) {
    const d = rep.d, e = d.env, cu = d.culvert;
    doc.h2('적용기준');
    if (e.method === '한계상태설계법') {
        doc.table([['구분', '내용']], [
            ['설계방법', '한계상태설계법'],
            ['적용기준', '도로교 설계기준(한계상태설계법) KDS 24 10 11, 콘크리트교 설계기준 KDS 24 14 21, 도로암거 KDS 44 90 00, 하중조합 KDS 24 12 11'],
            ['구조해석', `2D Frame 해석 (내장 해석기, 지반스프링 ${d.opt.soil2dStatic})`],
        ]);
        doc.note('※ 본체 단면검토(휨·휨압축·전단·사용성)는 KDS 24 14 21 한계상태 식으로 검토합니다. 절점부(fctk)·수축온도철근(KDS 4.6.15)·직접기초 지지력(SPT, φb)도 한계상태 식입니다. 우각부는 스트럿-타이 모델(KDS 24 14 21 4.1.5)로 따로 검토합니다. 접속슬래브는 KDS 하중조합(1.25DC + 1.5DW + 1.8LL, 사용Ⅰ·Ⅴ)과 한계상태 식으로 검토합니다. 날개벽·브래킷·기둥·종방향 거더는 아직 강도설계법 식입니다.');
        const m = e.lsd;
        doc.h2('사용재료 (KDS 24 14 21)');
        doc.table([['구분', '기호', '값', '단위']], [
            ['콘크리트 설계기준압축강도', 'fck', num(m.fck, 1), 'MPa'],
            ['평균압축강도', 'fcm = fck + Δf', num(m.fcm, 1), 'MPa'],
            ['콘크리트 탄성계수', 'Ec', num(e.Ec, 0), 'MPa'],
            ['평균인장강도', 'fctm = 0.30·fcm^(2/3)', num(m.fctm, 2), 'MPa'],
            ['기준인장강도', 'fctk = 0.7·fctm', num(m.fctk, 2), 'MPa'],
            ['철근 항복강도', 'fy', num(e.fy, 1), 'MPa'],
            ['철근 탄성계수', 'Es', num(e.Es, 0), 'MPa'],
            ['탄성계수비', 'n = Es/Ec', String(m.n), ''],
            ['극한변형률', 'εcu', num(m.ecu, 4), ''],
            ['응력블록 계수', 'α / β', `${m.alpha.toFixed(2)} / ${m.beta.toFixed(2)}`, ''],
            ['재료계수 (극한한계상태)', 'φc / φs', `${m.phi.ult.c.toFixed(2)} / ${m.phi.ult.s.toFixed(2)}`, ''],
            ['재료계수 (극단상황한계상태)', 'φc / φs', `${m.phi.ext.c.toFixed(2)} / ${m.phi.ext.s.toFixed(2)}`, ''],
        ]);
        doc.eq(`Ec = ${e.EcAuto !== false ? '8500·∛fcm = 8500·∛' + m.fcm.toFixed(1) + ' = ' : ''}${f0(e.Ec)} MPa`);
    } else {
    doc.table([['구분', '내용']], [
        ['설계기준', e.code],
        ['콘크리트 기준', e.kci === 'KCI2003' ? '콘크리트구조설계기준 (2003)' : '콘크리트구조설계기준 (2007)'],
        ['설계방법', '강도설계법 (단면검토), 사용하중 (균열검토)'],
        ['구조해석', `2D Frame 해석 (내장 해석기, 지반스프링 ${d.opt.soil2dStatic})`],
    ]);
    doc.h2('사용재료');
    doc.table([['구분', '기호', '값', '단위']], [
        ['콘크리트 설계기준강도', 'fck', num(e.fck, 1), 'MPa'],
        ['콘크리트 탄성계수', 'Ec', num(e.Ec, 0), 'MPa'],
        ['철근 항복강도', 'fy', num(e.fy, 1), 'MPa'],
        ['철근 탄성계수', 'Es', num(e.Es, 0), 'MPa'],
        ['탄성계수비', 'n = Es/Ec', num(e.Es / e.Ec, 3), ''],
        ['강도감소계수 (휨)', 'φf', num(e.phiF, 2), ''],
        ['강도감소계수 (압축)', 'φc', num(e.phiC, 2), ''],
        ['강도감소계수 (전단)', 'φv', num(e.phiV, 2), ''],
    ]);
    doc.eq(`Ec = ${e.EcAuto !== false ? e.ecFormula + ' = ' : ''}${f0(e.Ec)} MPa`);
    }
    doc.h2('단위중량');
    doc.table([['구분', '단위중량 (kN/m³)']], [
        ['철근콘크리트', num(e.gRC, 1)], ['무근콘크리트', num(e.gPlain, 1)], ['강재', num(e.gSteel, 1)],
        ['몰탈', num(e.gMortar, 1)], ['아스팔트', num(e.gAsphalt, 1)], ['물', num(e.gWater, 1)],
        ['뒷채움흙 (습윤)', num(cu.gBack, 1)], ['뒷채움흙 (수중)', num(cu.gBackSub, 1)],
        ['성토 (습윤)', num(cu.gFill, 1)], ['성토 (수중)', num(cu.gFillSub, 1)],
    ]);
    doc.h2('토압계수');
    const K = culvertK(d);
    doc.eq(`뒷채움 내부마찰각 Φ = ${cu.phiBack}°, 적용토압 : ${cu.earthP}`);
    doc.eq(`정지토압계수 K0 = 1 − sinΦ = 1 − sin${cu.phiBack}° = ${f3(K0(cu.phiBack))}`);
    doc.eq(`주동토압계수 Ka = tan²(45° − Φ/2) = ${f3(KaRankine(cu.phiBack))}`);
    doc.eq(`적용 : ${K.label}`);
    doc.h2('하중');
    const lv = d.live;
    doc.table([['구분', '내용']], [
        ['활하중 적용방법', lv.method],
        ['활하중 종류', lv.kind === '철도' ? `${lv.kind} (${lv.railGrade})` : lv.kind === '도로' ? `${lv.kind} (${lv.grade}, ${lv.std})` : `${lv.kind} (${lv.userQ} kN/m²)`],
        ['활하중에 의한 수평토압', lv.hLive ? '고려' : '무시'],
        ['내진설계', d.seisBox.on ? `${d.seisBox.method} / ${d.seisBox.perf} / ${d.seisBox.grade}` : '내진해석 하지 않음'],
        ['지진가속도계수', d.seisBox.on ? `A = ${d.seisBox.zoneFactor} × ${d.seisBox.riskFactor} = ${d.seisBox.A}` : '-'],
        ['지반종류', cu.site],
        ['균열검토 환경', e.corrosion],
    ]);
}

// ── 2. 단면형상 ─────────────────────────────────────────────────────

function chSection(rep, doc, x) {
    const g = x.g, cond = x.cond;
    doc.h2(`단면제원 (${x.name}, BLOCK ${x.bi + 1})`);
    let dw = null;
    try { dw = sectionDrawing(rep.p, rep.c, x.bi, { sta: cond.sta }); } catch (e) { doc.note('단면도 생성 오류: ' + e.message); }
    doc.fig(dw, `단면도 - ${x.name}`);
    const rows = [['형식', g.kind === 'U' ? 'U형' : g.kind === 'DOUBLE' ? '복층형' : `BOX형 ${g.n || g.cells.length}련`, '']];
    rows.push(['전체 폭 W', num(g.W, 0), 'mm'], ['전체 높이 H', num(g.Htot, 0), 'mm']);
    if (g.kind !== 'U') rows.push(['상부슬래브 두께 UT', num(g.UT, 0), 'mm']);
    rows.push(['하부슬래브 두께 LT', num(g.LT, 0), 'mm']);
    if (g.WL != null) rows.push(['좌측벽 두께 WL', num(g.WL, 0), 'mm'], ['우측벽 두께 WR', num(g.WR, 0), 'mm']);
    g.cells.forEach((cc, i) => rows.push([`${i + 1}련 내공 B × H`, `${f0(cc.B)} × ${f0(cc.y1 - cc.y0)}`, 'mm']));
    for (const w of g.walls.filter(w => w.kind === 'mid')) rows.push([`중간벽 ${w.index + 1} 두께`, num(w.t, 0), `mm (${w.type})`]);
    rows.push(['단면적 (헌치 포함)', num(concreteArea(g) / 1e6, 3), 'm²']);
    doc.table([['구분', '값', '단위']], rows);
    doc.h3('검토 위치 조건');
    doc.table([['구분', '값']], [
        ['검토단면', `${x.name} (STA. ${f3(cond.sta)})`],
        ['지반고 EL', f3(cond.groundEl)], ['구조물 상단 EL', f3(cond.topEl)], ['구조물 하단 EL', f3(cond.botEl)],
        ['토피 (m)', f3(cond.cover)], ['지하수위 EL', cond.gwOn ? f3(cond.gwlEl) : '고려하지 않음'],
        ['포장', cond.pave && cond.pave.label ? `${cond.pave.label} t = ${f3(cond.pave.t)} m, q = ${f3(cond.pave.q)} kN/m²` : '-'],
        ...(cond.station ? [['종단 높이 (이 위치)', `${f0(cond.station.H)} mm (종단 제원 보간${cond.station.asym ? `, 좌 ${f3(cond.station.L)} / 우 ${f3(cond.station.R)} m 중 큰 값` : ''})`]] : []),
    ]);
    if (cond.station) doc.note('지하차도 종단 제원에 따라 이 검토단면은 블록 최대 높이가 아닌 해당 Station 의 높이로 해석한다.');
}

// ── 3. 하중산정 ─────────────────────────────────────────────────────

function chLoads(rep, doc, x) {
    let cases = [];
    try { cases = loadCases(rep.p, rep.c, x.k); } catch (e) { doc.note('하중 계산 오류: ' + e.message); return; }
    const df = rep.opts.loadFigures ? x.df : null;
    const model = df && df.r ? df.r.model : null;
    const modelEq = df && df.r ? df.r.modelEq : null;
    doc.h2('하중 케이스 목록');
    doc.table([['No', '하중명', '기호', '분류', '조합 항목']], cases.map((cs, i) => [String(i + 1), cs.name, cs.mark || cs.key, cs.cat, cs.item || '-']));
    cases.forEach((cs, i) => {
        doc.h2(`${i + 1}) ${cs.name} (${cs.mark || cs.key})`);
        for (const t of cs.text || []) doc.eq(t);
        if (model) {
            const m = cs.cat === '지진하중' ? modelEq : model;
            try {
                const dw = newFrameDrawing(m);
                drawOutline(dw, m);
                drawModel(dw, m, { restraint: false });
                drawLoadCase(dw, m, cs, toSolverLoad(m, cs));
                doc.fig(dw, `하중재하도 - ${cs.name} (${cs.key})`);
            } catch (e) { doc.note('하중재하도 오류: ' + e.message); }
        }
    });
}

// ── 4. 하중조합 ─────────────────────────────────────────────────────

function chCombos(rep, doc, x) {
    let list = [];
    try { list = comboList(rep.p, rep.c, x.k); } catch (e) { doc.note('하중조합 오류: ' + e.message); return; }
    for (const kd of comboKinds(rep.p)) {
        if (!list.some(cb => cb.kind === kd.id)) continue;
        const t = comboTable(rep.p, rep.c, kd.id, x.k);
        doc.h2(`${kd.title} 조합 (${kd.prefix})`);
        doc.table([['조합', '구분', ...t.keys]], t.rows.map(r => [r.name, r.lc || '', ...r.vals.map(v => (v == null ? '' : num(v, 3)))]));
    }
}

// ── 5. 구조해석 ─────────────────────────────────────────────────────

function envGetter(list, key, pick) {
    return (mi, xx) => {
        let best = pick === 'max' ? -Infinity : Infinity, out = { N: 0, V: 0, M: 0 };
        for (const cb of list) { const f = cb.res.at(mi, xx); const v = f[key]; if (pick === 'max' ? v > best : v < best) { best = v; out = f; } }
        return out;
    };
}

function envDrawing(model, list, key, title) {
    const d = newFrameDrawing(model);
    drawOutline(d, model);
    drawModel(d, model, { restraint: false });
    let mx = 0;
    for (const cb of list) for (let mi = 0; mi < model.members.length; mi++) {
        const a = cb.res.at(mi, 0)[key];
        mx = Math.max(mx, Math.abs(a));
    }
    if (mx > 0) {
        drawDiagram(d, model, envGetter(list, key, 'max'), key, { values: true, color: COLOR.CYAN, maxAbs: mx });
        drawDiagram(d, model, envGetter(list, key, 'min'), key, { values: true, color: COLOR.MAGENTA, maxAbs: mx });
    }
    const bb = d.bbox();
    if (bb) d.text((bb.minX + bb.maxX) / 2, bb.maxY + d.textHeight * 1.5, title, { color: COLOR.YELLOW, h: d.textHeight * 1.1 });
    return d;
}

/** 강역설정 (설계선택사항 '강역고려') — ACulvert '해석모델 및 단면제원 4) 강역설정' */
function chRigid(rep, doc, x) {
    doc.h2('강역설정');
    if (rep.d.opt.rigid === false) { doc.p('강역을 고려하지 않음 (설계선택사항).'); return; }
    let rz;
    try { rz = rigidZones(rep.c, x.bi | 0); } catch (e) { doc.note('강역 계산 오류: ' + e.message); return; }
    doc.eq('헌치 없음 : λ = D상대/2 − 0.25 × D자신,  헌치 있음 : λ = D상대/2 + a − D자신 × a / (2b)');
    doc.eq('D자신 : 강역을 두는 부재 두께, D상대 : 만나는 부재 두께, a : 부재 방향 헌치 길이, b : 직각 방향 헌치 길이 (mm)');
    let k = 0;
    const rows = [];
    for (const j of rz.joints) {
        for (const l of j.lines) {
            k++;
            doc.eq(`(${k}) ${j.slab}·${j.wall} 절점 — ${l.member} : ${l.text}`);
            rows.push([`${j.slab}·${j.wall}`, l.member, num(l.len, 0)]);
        }
    }
    doc.table([['절점', '부재', '강역 길이 (mm)']], rows);
    doc.note(`강역 구간 부재는 휨강성을 ${1000}배로 하여 모델링 (부재 길이의 1/2 이하).`);
}

function chAnalysis(rep, doc, x) {
    const df = x.df;
    if (!df) { doc.note('구조해석 오류: ' + (x.dfError || '해석 결과 없음')); return; }
    const r = df.r;
    doc.h2('해석 모델');
    doc.p(`절점 ${r.model.nodes.length}개, 부재 ${r.model.members.length}개, 지반스프링 ${r.model.springs.filter(s => !s.stab).length}개`);
    if (r.skew && r.skew.k > 1) doc.eq(`사각암거 경사지간 고려 (${rep.d.opt.skew}) : 교차각 θ = ${f3(r.skew.ang)}°, 지간방향 치수 × 1/sinθ = ${f4(r.skew.k)} (해석 모델만 적용, 단면검토 위치는 직각 단면으로 환산)`);
    try {
        const dm = newFrameDrawing(r.model);
        drawOutline(dm, r.model);
        drawModel(dm, r.model, { nodeNo: true, memNo: false, restraint: true });
        doc.fig(dm, `해석모델 - ${x.name}`);
    } catch (e) { doc.note('모델도 오류: ' + e.message); }
    chRigid(rep, doc, x);
    if (r.piles) {
        doc.h2('말뚝 스프링 (말뚝기초)');
        doc.p(`말뚝기초 블록이므로 하부슬래브 지반 스프링 대신 말뚝 ${r.piles.lines.length}열 위치에 연직·수평 스프링을 둔다 (상세는 '기초' 장).`);
        doc.lines([`Kv = ${r.piles.calc.Kv.toFixed(0)} kN/m/본, K1 = 4EIβ³ = ${r.piles.calc.K1.N.toFixed(0)} kN/m/본 (상시), ${r.piles.calc.K1.E.toFixed(0)} kN/m/본 (지진시), 블록길이 ${r.piles.L.toFixed(3)} m`]);
    } else {
        doc.h2('지반반력계수');
        doc.lines(r.kv.lines);
    }
    if (isLsd(rep.d)) {
        doc.note("※ 한계상태별 단면력도·단면력 정리·단면력 비교는 '단면력정리' 장에 있습니다.");
        analysisIo(rep, doc, r);
        return;
    }
    doc.h2('부재력 집계 (설계단면력)');
    if (df.plate) doc.note(`※ 휨모멘트·전단력은 3D Plate 해석 결과(${df.plate.name || 'MIDAS .anl'})의 Mxx·Vxx 를 블록 길이방향 ${df.plate.mode} 값으로 적용하였다. 축력과 하중조합 이름은 2D 골조 해석 값이다.`);
    const head = [['부재', '위치', '검토모델', 'Mu 상/외/좌 (kN·m)', 'Mu 하/내/우 (kN·m)', 'Nu (kN)', 'Vu (kN)', 'Ms 상/외/좌', 'Ms 하/내/우']];
    const rows = [];
    for (const g of df.groups) {
        g.cols.forEach((col, i) => rows.push([
            i === 0 ? g.label : '', `${col.label}${g.isSlab ? ` (${col.span + 1}경간)` : ''}`, col.govModel,
            num(col.M.A, 3), num(col.M.B, 3), num(Math.abs(col.N.A) > Math.abs(col.N.B) ? col.N.A : col.N.B, 3), num(col.V, 3), num(col.Ms.A, 3), num(col.Ms.B, 3),
        ]));
    }
    doc.table(head, rows);
    doc.note('부호: 모멘트는 해당 면 인장, 축력은 인장(+) / 압축(−).');
    // 단면력 비교 (상시 / 지진시 → 적용)
    const mdls = [...new Set(df.groups.flatMap(g => g.cols.flatMap(col => Object.keys(col.byModel || {}))))];
    if (mdls.length > 1) {
        doc.h2('단면력 비교 (상시 · 지진시)');
        const hd = ['부재', '위치', '면', ...mdls.map(m => `Mu ${m}`), '적용', ...mdls.map(m => `Vu ${m}`)];
        const rows2 = [];
        for (const g of df.groups) for (const col of g.cols) for (const AB of ['A', 'B']) {
            const vals = mdls.map(m => (col.byModel[m] ? col.byModel[m][AB] : 0));
            if (vals.every(v => Math.abs(v) < 1e-6)) continue;
            rows2.push([g.label, `${col.label}${g.isSlab ? ` (${col.span + 1}경간)` : ''}`, g.faces[AB === 'A' ? 0 : 1], ...vals.map(v => num(v, 2)), col.modelOf[AB],
                ...mdls.map(m => num(col.Vby ? col.Vby[m] : 0, 2))]);
        }
        doc.table([hd], rows2);
    }
    analysisIo(rep, doc, r);
    const kinds = [['factored', '계수하중'], ['factoredEcc', '계수하중(최대편심)'], ['service', '사용하중'], ['eqCollapse', '지진시(붕괴방지)'], ['eqFunction', '지진시(기능수행)']];
    for (const [kind, title] of kinds) {
        const list = r.combos.filter(cb => cb.kind === kind && cb.res);
        if (!list.length) continue;
        const m = list[0].model || r.model;
        if (!rep.opts.figures) continue;   // 그림을 넣지 않으면 포락도 계산 생략
        doc.h2(`단면력도 - ${title} (MAX/MIN)`);
        try { doc.fig(envDrawing(m, list, 'M', `BMD - ${title}`), `BMD - ${title}`); } catch (e) { doc.note('BMD 오류: ' + e.message); }
        if (kind === 'factored' || kind === 'eqCollapse') {
            try { doc.fig(envDrawing(m, list, 'V', `SFD - ${title}`), `SFD - ${title}`); } catch (e) { doc.note('SFD 오류: ' + e.message); }
            try { doc.fig(envDrawing(m, list, 'N', `AFD - ${title}`), `AFD - ${title}`); } catch (e) { doc.note('AFD 오류: ' + e.message); }
        }
    }
}

/** 해석 INPUT / OUTPUT (절점·부재·스프링, 사용하중 변위·지반반력) */
function analysisIo(rep, doc, r) {
    doc.h2('해석 INPUT (절점 · 부재)');
    const m0 = r.model;
    doc.table([['절점', 'x (m)', 'y (m)']], m0.nodes.map((n, i) => [i + 1, num(n.x, 3), num(n.y, 3)]));
    doc.table([['부재', 'i', 'j', '그룹', 'A (m²)', 'I (m⁴)']], m0.members.map((mb, i) => [i + 1, mb.i + 1, mb.j + 1, mb.group || '', num(mb.A, 4), num(mb.I, 6)]));
    const sp = m0.springs.filter(s => !s.stab);
    if (sp.length) doc.table([['스프링', '절점', '방향', 'k (kN/m)', '압축전용']], sp.map((s, i) => [i + 1, s.node + 1, s.dir, num(s.k, 1), s.compressionOnly ? 'Y' : '']));
    doc.h2('해석 OUTPUT (절점 변위 · 지반반력, 사용하중 조합)');
    const svc = r.combos.filter(cb => cb.kind === 'service' && cb.res);
    if (svc.length) {
        const rowsO = [];
        m0.nodes.forEach((n, i) => {
            let dyMin = Infinity, dyMax = -Infinity;
            for (const cb of svc) { const u = cb.res.u; if (!u) continue; const dy = u[3 * i + 1]; dyMin = Math.min(dyMin, dy); dyMax = Math.max(dyMax, dy); }
            if (isFinite(dyMin)) rowsO.push([i + 1, num(dyMax * 1000, 3), num(dyMin * 1000, 3)]);
        });
        if (rowsO.length) doc.table([['절점', 'δy max (mm)', 'δy min (mm)']], rowsO);
        const q = maxSoilReaction(r);
        if (q.q > 0) doc.eq(`최대 지반반력 q = ${f3(q.q)} kN/m² (${q.name})`);
    }
}

// ── 단면력정리 (한계상태) ──────────────────────────────────────────

/** 외측(구조물 바깥면) 인장이면 부호 − (ACulvert 단면력비교 부호) */
function outerFace(gid, fk) {
    if (gid === 'top') return fk === 'U';
    if (gid === 'bottom') return fk === 'L';
    if (gid === 'left' || gid === 'right') return fk === 'O';
    return false;
}

/** 한계상태 단면력 표 자료: 위치별 { slab: [{g, col, r, M, V, N, h}], wall: [...] } */
function lsdForceRows(res, state, model) {
    const byCol = new Map();
    for (const r of res) { if (!byCol.has(r.colKey)) byCol.set(r.colKey, []); byCol.get(r.colKey).push(r); }
    const slab = [], wall = [];
    for (const list of byCol.values()) {
        const r0 = list[0], col = r0.col;
        const V = col.Vby && col.Vby[model] != null ? Math.abs(col.Vby[model]) : Math.abs(col.V || 0);
        const rows = list.filter(r => r.state === state);
        const row = (r) => ({ r, M: (outerFace(r.gid, r.fk) ? -1 : 1) * r.Mu, V, N: r.Pu, h: r.h, note: r.govBy ? `${r.comb}(${r.govBy})` : '' });
        if (r0.isSlab) {
            if (!rows.length) { slab.push({ r: r0, M: 0, V, N: 0, h: r0.h, note: '' }); continue; }
            slab.push(row(rows.reduce((a, b) => (b.Mu > a.Mu ? b : a))));
        } else {
            const mm = rows.filter(r => r.govBy !== '축력 최대');
            const nm = rows.filter(r => r.govBy === '축력 최대');
            const out = [];
            if (nm.length) out.push(row(nm.reduce((a, b) => (b.Pu > a.Pu ? b : a))));
            if (mm.length) out.push(row(mm.reduce((a, b) => (b.Mu > a.Mu ? b : a))));
            if (!out.length) out.push({ r: r0, M: 0, V, N: 0, h: r0.h, note: '' });
            out.forEach((o, i) => { o.first = i === 0; wall.push(o); });
        }
    }
    return { slab, wall, byCol };
}

/** 사용한계상태 단면력: 위치별 균열판정 (사용Ⅰ) · 균열검토 (사용Ⅴ), 같은 면 */
function lsdServiceRows(byCol) {
    const out = [];
    for (const list of byCol.values()) {
        const r0 = list[0], col = r0.col;
        const ms = col.Ms || { A: 0, B: 0 }, m5 = col.Ms5 || { A: 0, B: 0 };
        const AB = Math.abs(ms.A || 0) + Math.abs(m5.A || 0) >= Math.abs(ms.B || 0) + Math.abs(m5.B || 0) ? 'A' : 'B';
        const fk = faceKey(r0.gid, AB);
        const s = outerFace(r0.gid, fk) ? -1 : 1;
        out.push({ r: r0, M1: s * Math.abs(ms[AB] || 0), M5: s * Math.abs(m5[AB] || 0), h: Math.max(...list.map(r => r.h)) });
    }
    return out;
}

function chForcesLsd(rep, doc, x) {
    const res = resOf(rep, x);
    if (!res.length) { doc.note('단면력 없음: ' + (x.dfError || '해석 결과 없음')); return; }
    const r = x.df.r;
    const pos = (q) => `${q.r.pos}`;
    const figs = (kind, title, keys) => {
        const list = r.combos.filter(cb => cb.kind === kind && cb.res);
        if (!list.length || !rep.opts.figures) return;
        const m = list[0].model || r.model;
        const nm = { M: '최대 휨 모멘트도 (B.M.D, kN·m)', V: '최대 전단력도 (S.F.D, kN)', N: '최대 축력도 (A.F.D, kN)' };
        for (const k of keys) {
            try { doc.fig(envDrawing(m, list, k, `${k === 'M' ? 'BMD' : k === 'V' ? 'SFD' : 'AFD'} - ${title}`), `${nm[k]} - ${title}`); } catch (e) { doc.note('단면력도 오류: ' + e.message); }
        }
    };
    const states = [
        { state: '극한', title: '극한한계상태', model: '상시', kind: 'factored' },
        { state: '극단', title: '지진시 (붕괴방지수준)', model: '지진(붕괴)', kind: 'eqCollapse' },
    ];
    const data = {};
    const tableFor = (st, signed) => {
        const d = lsdForceRows(res, st.state, st.model);
        data[st.state] = d;
        const sg = (v) => (signed ? v : Math.abs(v));
        doc.table([['부재', '위치', '모멘트 (kN·m)', '전단력 (kN)', '축력 (kN)', 'B (mm)', 'H (mm)']],
            d.slab.map(q => [q.r.member, pos(q), num(sg(q.M), 3), num(q.V, 3), num(q.N, 3), 1000, num(q.h, 0)]));
        if (d.wall.length) {
            doc.p('휨압축 단면');
            doc.table([['부재', '위치', '모멘트 (kN·m)', '전단력 (kN)', '축력 (kN)', 'B (mm)', 'H (mm)', '비고']],
                d.wall.map(q => [q.r.member, q.first ? pos(q) : '', num(sg(q.M), 3), num(q.V, 3), num(q.N, 3), 1000, num(q.h, 0), q.note]));
        }
        return d;
    };
    // 1. 극한한계상태
    doc.h2(`1) ${states[0].title}`);
    figs('factored', states[0].title, ['M', 'V', 'N']);
    doc.h3('단면력 정리');
    tableFor(states[0], false);
    // 2. 사용한계상태
    doc.h2('2) 사용한계상태');
    figs('service', '사용한계상태Ⅰ (균열 판정)', ['M']);
    figs('serviceV', '사용한계상태Ⅴ (균열 검토)', ['M']);
    doc.h3('단면력 정리');
    const sv = lsdServiceRows(data['극한'].byCol);
    doc.table([['부재', '위치', '균열판정 사용Ⅰ (kN·m)', '균열검토 사용Ⅴ (kN·m)', 'B (mm)', 'H (mm)']],
        sv.map(q => [q.r.member, q.r.pos, num(Math.abs(q.M1), 3), num(Math.abs(q.M5), 3), 1000, num(q.h, 0)]));
    // 3. 극단상황 (지진시 붕괴방지)
    const hasEq = res.some(q => q.state === '극단');
    if (hasEq) {
        doc.h2(`3) ${states[1].title}`);
        figs('eqCollapse', states[1].title, ['M', 'V', 'N']);
        doc.h3('단면력 정리');
        tableFor(states[1], false);
    }
    // 4. 단면력 비교
    doc.h2(`${hasEq ? 4 : 3}) 단면력 비교`);
    doc.h3('하중수정계수 ηi 집계표');
    doc.table([['하중조합', 'ηD', 'ηR', 'ηI', 'ηi 최대', 'ηi 표준', 'ηi 최소']],
        ['극한한계상태Ⅰ', ...(hasEq ? ['극단상황한계상태Ⅰ'] : []), '사용한계상태Ⅰ', '사용한계상태Ⅴ'].map(n => [n, 1, 1, 1, 1, 1, 1]));
    const cmp = (st, label) => {
        const d = data[st.state];
        doc.h3(label);
        doc.table([['부재', '위치', `모멘트 ${st.state === '극단' ? '붕괴' : '2D'}`, ...(st.state === '극단' ? [] : ['모멘트 3D']), `전단력 ${st.state === '극단' ? '붕괴' : '2D'}`, ...(st.state === '극단' ? [] : ['전단력 3D']), '적용 모멘트', '적용 전단력']],
            d.slab.map(q => [q.r.member, pos(q), num(q.M, 3), ...(st.state === '극단' ? [] : ['-']), num(q.V, 3), ...(st.state === '극단' ? [] : ['-']), num(q.M, 3), num(q.V, 3)]));
        if (d.wall.length) doc.table([['부재', '위치', '모멘트 (kN·m)', '전단력 (kN)', '축력 (kN)', '폭', '두께', '비고']],
            d.wall.map(q => [q.r.member, q.first ? pos(q) : '', num(q.M, 3), num(q.V, 3), num(q.N, 3), 1000, num(q.h, 0), q.note]));
    };
    cmp(states[0], '극한한계상태');
    if (hasEq) cmp(states[1], '극단상황한계상태');
    doc.h3('사용한계상태');
    doc.table([['부재', '위치', '균열판정 2D', '균열판정 3D', '균열검토 2D', '균열검토 3D', '적용 균열판정', '적용 균열검토']],
        sv.map(q => [q.r.member, q.r.pos, num(q.M1, 3), '-', num(q.M5, 3), '-', num(q.M1, 3), num(q.M5, 3)]));
    doc.note('부호 : 구조물 외측면 인장 (−), 내측면 인장 (+). 3D 해석은 하지 않으므로 2D 해석 값을 적용한다. 휨압축 단면은 위치마다 축력 최대·모멘트 최대 조합을 따로 둔다.');
}

// ── 6. 단면검토 ─────────────────────────────────────────────────────

const SLABS = ['top', 'bottom', 'middle'];

function rebarMember(gid) { return gid === 'middle' ? 'mid' : gid; }

function faceKey(gid, AB) {
    if (SLABS.includes(gid)) return AB === 'A' ? 'U' : 'L';
    if (gid === 'left' || gid === 'right') return AB === 'A' ? 'O' : 'I';
    return AB === 'A' ? 'L' : 'R';
}

/** 슬래브 주철근 좌표 s 의 기준 x (mm, 좌측벽 외면 기준) */
export function slabXRef(g) {
    const cells = g.kind === 'DOUBLE' ? g.cells.filter(cc => cc.floor === 1) : g.cells;
    return g.kind === 'U' ? g.inner.x0 : cells[0].x0;
}

/** 부재군 좌표 sM (m) → 주철근 이음 기준 좌표 s (mm) */
export function groupToRebarS(g, fm, gid, sM) {
    if (SLABS.includes(gid)) {
        const cells = g.kind === 'DOUBLE' ? g.cells.filter(cc => cc.floor === 1) : g.cells;
        const xRef = g.kind === 'U' ? g.inner.x0 : cells[0].x0;
        const k = fm.skew > 1 ? fm.skew : 1;              // 사각 경사지간 해석 좌표 → 단면 좌표
        return (sM * 1000 + fm.x0mm) / k - xRef;
    }
    const yTopIn = g.kind === 'U' ? g.Htot : g.LT + g.H;
    if (/^midU:/.test(gid)) return (g.LT + g.H) - (fm.yBmm + sM * 1000);
    if (g.kind === 'DOUBLE' && /^mid:/.test(gid)) return (g.LT + g.MH) - (fm.yBmm + sM * 1000);
    return yTopIn - fm.yBmm - sM * 1000;
}

function barText(st) {
    const map = new Map();
    for (const b of st.bars) map.set(`${b.dia}|${b.layer}|${b.cycle}`, b);
    const parts = [...map.values()].map(b => `${b.dia}@${Math.round(1000 / b.perMeter)}`);
    return parts.join(' + ');
}

function envName(corrosion) {
    return /고부식/.test(corrosion) ? '고부식성' : /부식/.test(corrosion) ? '부식성' : /습윤/.test(corrosion) ? '습윤' : '건조';
}

const MODEL_KINDS = { 상시: ['factored', 'factoredEcc'], '지진(기능)': ['eqFunction'], '지진(붕괴)': ['eqCollapse'] };

/** 모멘트 부호 → 인장면 (designForces 와 같은 규칙) */
function tensionFace(gid, M) {
    if (gid === 'right') return M > 0 ? 'A' : 'B';
    return M > 0 ? 'B' : 'A';
}

/**
 * 면(A/B)별 지배 모멘트 — 검토모델(상시/지진)을 면마다 따로 고른다.
 * (designForces 는 위치마다 한 모델만 골라 다른 모델의 반대면 모멘트가 빠질 수 있음)
 */
export function faceGoverning(r, gid, col) {
    const out = { M: { A: 0, B: 0 }, N: { A: 0, B: 0 }, comb: { A: '', B: '' }, model: { A: '-', B: '-' } };
    const models = !col.model || col.model === '자동' ? Object.keys(MODEL_KINDS) : [col.model];
    for (const m of models) {
        const kinds = (MODEL_KINDS[m] || []).filter(k => r.combos.some(x => x.kind === k));
        if (!kinds.length) continue;
        const e = r.envelope(kinds, gid, col.s);
        for (const [v, n, nm] of [[e.Mmax, e.at.MmaxN, e.at.Mmax], [e.Mmin, e.at.MminN, e.at.Mmin]]) {
            if (!isFinite(v) || Math.abs(v) < 1e-9) continue;
            const f = tensionFace(gid, v);
            if (Math.abs(v) > Math.abs(out.M[f])) { out.M[f] = v; out.N[f] = n; out.comb[f] = nm; out.model[f] = m; }
        }
    }
    return out;
}

/** 한계상태: 면별·해석모델별 최대 모멘트 { 모델: { M:{A,B}, N:{A,B}, comb:{A,B} } } (극한 = 상시, 극단 = 지진) */
export function faceByModel(r, gid, col) {
    const out = {};
    const models = !col.model || col.model === '자동' ? Object.keys(MODEL_KINDS) : [col.model];
    for (const m of models) {
        const kinds = (MODEL_KINDS[m] || []).filter(k => r.combos.some(x => x.kind === k));
        if (!kinds.length) continue;
        const e = r.envelope(kinds, gid, col.s);
        const o = { M: { A: 0, B: 0 }, N: { A: 0, B: 0 }, comb: { A: '', B: '' } };
        for (const [v, n, nm] of [[e.Mmax, e.at.MmaxN, e.at.Mmax], [e.Mmin, e.at.MminN, e.at.Mmin]]) {
            if (!isFinite(v) || Math.abs(v) < 1e-9) continue;
            const f = tensionFace(gid, v);
            if (Math.abs(v) > Math.abs(o.M[f])) { o.M[f] = v; o.N[f] = n; o.comb[f] = nm; }
        }
        // 축력 최대(압축 = N 최소) 조합과 그때의 모멘트 — ACulvert 휨압축 '축력 최대' 행
        o.Nmax = null;
        if (isFinite(e.Nmin) && e.at.Nmin) {
            const Mn = e.at.NminM || 0;
            if (Math.abs(Mn) > 1e-9) o.Nmax = { face: tensionFace(gid, Mn), M: Mn, N: e.Nmin, comb: e.at.Nmin };
        }
        out[m] = o;
    }
    return out;
}

/** 한계상태 재료계수: 상시 = 극한한계상태, 지진 = 극단상황한계상태 */
const lsdPhi = (lsd, model) => (model === '상시' || model === '-' || !model ? lsd.phi.ult : lsd.phi.ext);
const lsdState = (model) => (model === '상시' || model === '-' || !model ? '극한' : '극단');

/**
 * 보고서 없이 검토단면 k 의 단면검토 결과 (자동 배근 등에서 사용).
 * df 를 주면 해석을 다시 하지 않는다 (배근만 바뀐 경우). 반환 { rows, df, layout, bi }
 */
export function memberResultsFor(p, c, k = 0, df = null) {
    const rep = { p, c, d: getDesign(p), opts: {}, figures: [], cache: new Map() };
    const cond = checkCondition(p, c, k, 'calc');
    const x = { k, cond, bi: cond.bi, g: cond.g, name: cond.name || sectionName(k) };
    x.df = df || designForces(p, c, k);
    x.layout = mainBarLayout(p, c, x.bi);
    return { rows: memberResults(rep, x), df: x.df, layout: x.layout, bi: x.bi };
}

/** 검토단면 x 의 단면검토 결과 행 */
export function memberResults(rep, x) {
    const df = x.df;
    if (!df) return [];
    const d = rep.d, e = d.env;
    const fck = +e.fck, fy = +e.fy, code = e.kci;
    const lsd = isLsd(d) && !!e.lsd;
    const fm = df.r.model.fm;
    const g = x.g;
    const lay = x.layout;
    const out = [];
    const minShear = (isSlab) => (isSlab ? d.opt.minShearSlab : d.opt.minShearWall);
    let shLay = null;
    try { shLay = shearLayout(rep.p, rep.c, x.bi | 0); } catch { shLay = null; }
    for (const grp of df.groups) {
        const mem = rebarMember(grp.id);
        let h = memberThickness(g, mem) || grp.t * 1000;
        if (!h) h = grp.t * 1000;
        const isWall = !grp.isSlab;
        const asColumn = isWall && (d.opt.outerWall !== '슬래브로 검토' || !['left', 'right'].includes(grp.id));
        const useHaunch = (grp.id === 'top' && d.opt.hEffTop) || (grp.id === 'bottom' && d.opt.hEffBot);
        for (const col of grp.cols) {
            const sR = groupToRebarS(g, fm, grp.id, col.s);
            const gov = faceGoverning(df.r, grp.id, col);
            // 헌치 유효높이 (휨·균열 검토에만, 전단은 슬래브 두께)
            const hEff = useHaunch ? slabHaunchEff(g, grp.id, sR + slabXRef(g)) : 0;
            const hb = h;
            const hf = h + hEff;
            const byM = lsd ? faceByModel(df.r, grp.id, col) : null;
            for (const AB of ['A', 'B']) {
              // 강도설계: 지배 모델 1행, 한계상태: 극한(상시)·극단(지진) 모델별 행
              const cands = lsd
                  ? Object.entries(byM).flatMap(([m, o]) => {
                      const c0 = { Mu: Math.abs(o.M[AB] || 0), N: o.N[AB] || 0, comb: o.comb[AB], model: m, govBy: asColumn ? '모멘트 최대' : '' };
                      // 휨압축 부재: 축력 최대 조합을 따로 검토 (모멘트 최대 조합과 다를 때)
                      const nx = asColumn && o.Nmax && o.Nmax.face === AB && o.Nmax.comb !== o.comb[AB]
                          ? { Mu: Math.abs(o.Nmax.M), N: o.Nmax.N, comb: o.Nmax.comb, model: m, govBy: '축력 최대' } : null;
                      return nx ? [nx, c0] : [c0];
                  })
                  : [{ Mu: Math.abs(gov.M[AB] || 0), N: gov.N[AB] || 0, comb: gov.comb[AB], model: gov.model[AB] }];
              let first = true;
              for (const cand of cands) {
                const Mu = cand.Mu;
                if (Mu < 1e-3) continue;
                const phiL = lsd ? lsdPhi(e.lsd, cand.model) : null;
                const fk = faceKey(grp.id, AB);
                let st = lay ? steelAt(lay, mem, fk, sR) : { As: 0, cover: 80, bars: [] };
                let bars = st.As > 0 ? barText(st) : '';
                let assumed = false;
                if (!(st.As > 0)) {
                    assumed = true;
                    st = { As: barArea(DEFAULT_BAR.dia) * 1000 / DEFAULT_BAR.ctc, cover: st.cover || 80, bars: [] };
                    bars = `${DEFAULT_BAR.dia}@${DEFAULT_BAR.ctc} (가정)`;
                }
                const As = st.As, dd = hf - st.cover;
                const sec = { b: 1000, h: hf, d: dd, As, fck, fy, code };
                const fl = lsd ? flexureLsd(sec, e.lsd, phiL) : flexure(sec);
                const MuN = Mu * 1e6;
                const AsReq = lsd ? requiredAsLsd(sec, e.lsd, phiL, MuN) : requiredAs(sec, MuN);
                const Pu = -cand.N;   // 압축 +
                let pm = null;
                if (asColumn && Math.abs(Pu) > 1e-3) {
                    const opp = AB === 'A' ? 'B' : 'A';
                    const stC = lay ? steelAt(lay, mem, faceKey(grp.id, opp), sR) : { As: 0, cover: 80 };
                    const layers = [{ As, d: dd }];
                    if (stC.As > 0) layers.push({ As: stC.As, d: stC.cover });
                    try {
                        pm = lsd ? pmCheckLsd({ b: 1000, h: hf, layers }, e.lsd, phiL, Pu * 1e3, MuN)
                            : pmCheck({ b: 1000, h: hf, fck, fy, code, layers }, Pu * 1e3, MuN);
                    } catch { pm = null; }
                }
                const phiMn = pm ? pm.phiMn / 1e6 : fl.phiMn / 1e6;
                const okM = phiMn >= Mu && (!pm || !lsd || pm.ok);
                const rhoReq = AsReq / (1000 * dd);
                const okRhoMin = fl.rho >= fl.rhoMin || As >= 4 / 3 * AsReq;
                // 한계상태: 최대철근 = ρ ≤ 0.04 와 연성 (c ≤ c_max, εs ≥ εyd)
                const okRhoMax = pm ? true : fl.rho <= fl.rhoMax && (!lsd || (fl.okC && fl.okEs));
                // 균열 (한계상태: 극한 행의 슬래브만 — ACulvert 사용성 검토)
                let cr = null, crIn = null;
                const Ms = lsd && (!first || !grp.isSlab) ? 0 : Math.abs(col.Ms[AB] || 0);
                if (Ms > 1e-6) {
                    const dia = st.bars[0] ? st.bars[0].dia : DEFAULT_BAR.dia;
                    const perM = st.bars.length ? st.bars.reduce((a, b) => a + b.perMeter, 0) : 1000 / DEFAULT_BAR.ctc;
                    const spacing = 1000 / perM;
                    crIn = { dia, db: barD(dia), perM, spacing, cc: Math.max(10, st.cover - barD(dia) / 2), dc: st.cover };
                    try {
                        cr = lsd
                            ? serviceLsd({ ...sec, db: crIn.db, spacing }, e.lsd, Ms * 1e6, Math.abs((col.Ms5 || {})[AB] || 0) * 1e6 || Ms * 1e6, 0, { wk: 0.3 })
                            : rcCrack({ ...sec, cover: crIn.cc, dc: st.cover, spacing, env: envName(e.corrosion), Ec: e.Ec }, Ms * 1e6);
                    } catch { cr = null; }
                }
                first = false;
                out.push({
                    gid: grp.id, member: grp.label, isSlab: grp.isSlab, pos: `${col.label}${grp.isSlab ? ` (${col.span + 1}경간)` : ''}`,
                    face: grp.faces[AB === 'A' ? 0 : 1], h: hf, hBase: hb, hEff, dBase: hb - st.cover, d: dd, As, bars, assumed, cover: st.cover,
                    govBy: cand.govBy || '', Mu, Pu, Ms, Ms5: lsd ? Math.abs((col.Ms5 || {})[AB] || 0) : 0, comb: cand.comb, model: cand.model, fl, pm, phiMn, okM, AsReq, rhoReq, okRhoMin, okRhoMax, cr, crIn,
                    sf: Mu > 0 ? (pm && lsd && Pu > 0 ? Math.min(pm.sf, phiMn / Mu) : phiMn / Mu) : Infinity,
                    state: lsd ? lsdState(cand.model) : null,
                    col, colKey: `${grp.id}|${col.label}|${col.span}`, sR, fk, mem,
                });
              }
            }
        }
    }
    // 하부슬래브 중앙부 부모멘트 (설계선택사항 '부력앵커설치시' = 고려, 부력 N.G 로 앵커가 필요한 경우)
    //   앵커를 각 지간 중앙의 지점으로 보고 (지간 a = L/2 인 2경간 연속), 순 양압력 w = γw·hw − γc·LT
    //   M = w·a²/8 (지점부 하면 인장), 계수 1.4·양압력 − 0.9·자중 (LC6 부력 계수, 자중 하한)
    if (d.opt.negMoment === '고려' && x.k != null && g.kind !== 'U') {
        let b = null;
        try { b = buoyancyCheck(rep.p, rep.c, x.k); } catch { b = null; }
        const grp = df.groups.find(q => q.id === 'bottom');
        if (b && b.anchor && grp) {
            const mem = rebarMember('bottom');
            const h = memberThickness(g, mem) || grp.t * 1000;
            const wU = e.gWater * b.hw, wD = e.gRC * h / 1000;
            for (const col of grp.cols.filter(cc => cc.label === '중앙부')) {
                const xs = df.r.model.fm.xs;
                const span = (xs[col.span + 1] ?? xs[xs.length - 1]) - (xs[col.span] ?? 0);
                const a = span / 2;
                const Mu = Math.max(0, 1.4 * wU - 0.9 * wD) * a * a / 8, Ms = Math.max(0, wU - wD) * a * a / 8;
                if (Mu < 1e-3) continue;
                const sR = groupToRebarS(g, fm, 'bottom', col.s);
                const fk = faceKey('bottom', 'B');
                let st = lay ? steelAt(lay, mem, fk, sR) : { As: 0, cover: 80, bars: [] };
                let bars = st.As > 0 ? barText(st) : '', assumed = false;
                if (!(st.As > 0)) { assumed = true; st = { As: barArea(DEFAULT_BAR.dia) * 1000 / DEFAULT_BAR.ctc, cover: st.cover || 80, bars: [] }; bars = `${DEFAULT_BAR.dia}@${DEFAULT_BAR.ctc} (가정)`; }
                const dd = h - st.cover;
                const sec = { b: 1000, h, d: dd, As: st.As, fck, fy, code };
                const fl = flexure(sec);
                const AsReq = requiredAs(sec, Mu * 1e6);
                let cr = null;
                const dia = st.bars[0] ? st.bars[0].dia : DEFAULT_BAR.dia;
                const perM = st.bars.length ? st.bars.reduce((s2, q) => s2 + q.perMeter, 0) : 1000 / DEFAULT_BAR.ctc;
                try { cr = rcCrack({ ...sec, cover: Math.max(10, st.cover - barD(dia) / 2), dc: st.cover, spacing: 1000 / perM, env: envName(e.corrosion), Ec: e.Ec }, Ms * 1e6); } catch { cr = null; }
                out.push({
                    gid: 'bottom', member: grp.label, isSlab: true, pos: `중앙부 앵커 부모멘트 (${col.span + 1}경간)`, face: grp.faces[1], h, hBase: h, hEff: 0, dBase: dd, d: dd,
                    As: st.As, bars, assumed, cover: st.cover, Mu, Pu: 0, Ms, comb: `1.4U − 0.9D (w = ${f3(wU)} − ${f3(wD)} kN/m², a = ${f3(a)} m)`, model: '부력앵커',
                    fl, pm: null, phiMn: fl.phiMn / 1e6, okM: fl.phiMn / 1e6 >= Mu, AsReq, rhoReq: AsReq / (1000 * dd),
                    okRhoMin: fl.rho >= fl.rhoMin || st.As >= 4 / 3 * AsReq, okRhoMax: fl.rho <= fl.rhoMax, cr,
                    sf: fl.phiMn / 1e6 / Mu, col, colKey: `bottom|anchor|${col.span}`, sR, fk, anchorNeg: true,
                });
            }
        }
    }
    // 전단 (위치별 1회)
    const seen = new Set();
    for (const r of out) {
        if (r.anchorNeg) continue;
        if (seen.has(r.colKey)) continue;
        seen.add(r.colKey);
        const col = r.col;
        const Vu = Math.abs(col.V || 0);
        const N = -(col.NV || 0);           // 압축 +
        const Nu = r.isSlab ? Math.min(0, N) : N;   // 슬래브는 압축 무시 (안전측)
        const coef = r.isSlab && rep.g0cells === 1 && /0\.25/.test(d.opt.vcSingle) ? 0.25 : 1 / 6;
        const sec = { b: 1000, h: r.hBase, d: r.dBase, fck, fy, code };
        // 배치된 전단철근 (배근 입력 > 전단 철근): 위치 s 의 간격과 1 m 당 Av
        let bar = null;
        const SM = shLay && shLay.members.find(m => m.member === (r.gid === 'middle' ? 'mid' : r.gid));
        if (SM && SM.legs > 0) {
            const kS = r.isSlab && fm.skew > 1 ? fm.skew : 1;
            const sS = groupXToS(shLay.g, SM.member, (col.sV ?? col.s) / kS);
            const spacing = spacingAt(SM.pos, sS);
            if (spacing) bar = { dia: SM.cfg.dia, spacing, Av: SM.legs * barArea(SM.cfg.dia) * 1000 / SM.pitch, legs: SM.legs, pitch: SM.pitch };
        }
        if (lsd) {
            // 한계상태 (KDS 24 14 21 4.3): Vcd·Vcd,min, 전단철근은 가변각 트러스. 슬래브·벽체 모두 축압축 fn 반영
            const phiV = lsdPhi(e.lsd, col.govModelV);
            const secL = { ...sec, As: r.As };
            const NuL = N;
            const shL = shearLsd(secL, e.lsd, phiV, Vu * 1e3, NuL * 1e3, bar ? { Av: bar.Av, s: bar.spacing, fvy: fy } : {});
            const needBar = shL.needBar;
            const rhoV = bar ? bar.Av / (bar.spacing * 1000) : 0;
            const okMin = needBar ? (bar ? rhoV >= shL.rhoVMin - 1e-12 : false) : true;
            const chkGap = !!bar && needBar;
            const okS = chkGap ? bar.spacing <= shL.sMax + 1e-6 : true;
            const okV = Vu * 1e3 <= shL.Vr + 1e-6;
            r.shear = {
                Vu, Nu: NuL, phiVc: shL.Vcd / 1e3, phiVn: shL.Vr / 1e3, ok: okV && okS && okMin,
                okV, okS, okMin, chkGap, sMax: shL.sMax, AvMin: bar ? shL.rhoVMin * bar.spacing * 1000 : null, bar, needBar, half: needBar, needMin: needBar,
                coef: null, sh: shL, comb: col.combV, d: r.dBase, h: r.hBase, lsd: true, state: lsdState(col.govModelV), rhoV,
            };
            continue;
        }
        const sh0 = rcShear(sec, Vu * 1e3, Nu * 1e3, { coef });
        const sh = bar ? rcShear(sec, Vu * 1e3, Nu * 1e3, { coef, Av: bar.Av, s: bar.spacing, fyt: fy }) : sh0;
        const phiVc = sh0.phiVc / 1e3, phiVn = sh.phiVn / 1e3;
        const half = Vu > phiVc / 2;
        const needMin = half && minShear(r.isSlab);
        // 최소전단철근 Av,min = max(0.0625√fck, 0.35)·b·s/fyt, 최대간격 s ≤ d/2, 600 (Vs > √fck·b·d/3 이면 d/4, 300)
        const big = sh.Vs > Math.sqrt(fck) * 1000 * r.dBase / 3;
        const sMax = big ? Math.min(r.dBase / 4, 300) : Math.min(r.dBase / 2, 600);
        const AvMin = bar ? Math.max(0.0625 * Math.sqrt(fck), 0.35) * 1000 * bar.spacing / fy : null;
        const gapOpt = r.isSlab ? d.opt.shearGapSlab : d.opt.shearGapWall;
        const needBar = Vu > phiVc;
        // 간격검토: 전단철근이 필요한 위치는 '전단철근 최소간격 고려', 최소전단철근만 필요한 위치는 '최소전단철근 고려시 간격검토'
        const chkGap = bar && ((needBar && gapOpt !== false) || (!needBar && needMin && d.opt.minShearGap !== false));
        const okS = chkGap ? bar.spacing <= sMax + 1e-6 : true;
        const okMin = needMin ? (bar ? bar.Av >= AvMin - 1e-6 : false) : true;
        const okV = Vu <= phiVn;
        r.shear = {
            // 판정: φVn ≥ Vu, 간격, 최소전단철근 (배치가 없는 위치는 φVc 만으로 판정하고 '최소전단철근 필요' 로 표시)
            Vu, Nu, phiVc, phiVn, ok: okV && okS && (!needMin || !bar || okMin),
            okV, okS, okMin, chkGap, sMax, AvMin, bar, needBar, half, needMin, coef, sh, comb: col.combV, d: r.dBase, h: r.hBase,
        };
    }
    return out;
}

/** 검토단면 x 의 단면검토 결과 (한 번만 계산) */
function resOf(rep, x) {
    if (!x.memberRes) { try { x.memberRes = memberResults(rep, x); } catch { x.memberRes = []; } }
    return x.memberRes;
}

/** 한계상태 단면검토 (KDS 24 14 21) — ACulvert '단면검토 및 철근량 산정' / '휨압축단면 검토' / '전단' 형식 */
function chMembersLsd(rep, doc, x, res) {
    const e = rep.d.env, m = e.lsd;
    doc.h2('설계요약표');
    doc.table([['부재', '위치', '인장면', '한계상태', 'd (mm)', 'Mu (kN·m)', 'Mr (kN·m)', 'As,req (mm²)', 'As,use (mm²)', '사용철근', '안전율', '휨', '철근비·연성']],
        res.map(r => [r.member, r.pos, r.face, r.state, num(r.d, 1), num(r.Mu, 3), num(r.phiMn, 3), isFinite(r.AsReq) ? num(r.AsReq, 1) : '단면부족', num(r.As, 1), r.bars, num(r.sf, 3), OK(r.okM), OK(r.okRhoMin && r.okRhoMax)]));
    const nNG = res.filter(r => !r.okM || !r.okRhoMin || !r.okRhoMax || (r.shear && !r.shear.ok) || (r.cr && !r.cr.ok)).length;
    doc.p(nNG ? `검토 결과 N.G 항목 ${nNG}개 — 배근 또는 단면을 조정하십시오.` : '모든 검토 위치에서 O.K');
    if (res.some(r => r.assumed)) doc.note(`※ 배근 입력이 없는 위치는 ${DEFAULT_BAR.dia}@${DEFAULT_BAR.ctc} 로 가정하였음.`);

    doc.h2('설계 정수');
    doc.eq(`fck = ${e.fck} MPa, fy = ${e.fy} MPa, Es = ${e.Es} MPa, εcu = ${f4(m.ecu)}, α = ${f2(m.alpha)}, β = ${f2(m.beta)}, 단위폭 b = 1000 mm`);
    doc.eq(`재료계수 : 극한한계상태 φc = ${f2(m.phi.ult.c)}, φs = ${f2(m.phi.ult.s)} / 극단상황한계상태 φc = ${f2(m.phi.ext.c)}, φs = ${f2(m.phi.ext.s)}`);
    doc.eq('필요철근량 : β·φs²·fy² / (α·φc·0.85·fck·b) · As² − φs·fy·d·As + Mu = 0');
    doc.eq('c = φs·As·fy / (α·φc·0.85·fck·b),  c_max = (δ·εcu/0.0033 − 0.6)·d (δ = 1.0),  εs = (d − c)/c·εcu ≥ εyd = φs·fy/Es,  Mr = As·φs·fy·(d − β·c)');
    doc.eq('As,min = max(0.25√fck/fy, 1.4/fy)·b·d 또는 4/3·As,req,  As,max = 0.04·b·d');

    let cur = null;
    for (const r of res) {
        if (r.member !== cur) { doc.h2(`${r.member}`); cur = r.member; }
        const fl = r.fl, ph = fl.phiMat;
        doc.h3(`${r.pos} — ${r.face} 인장, ${r.state}한계상태 (${r.comb || '-'}${r.govBy ? ` ${r.govBy}` : ''})`);
        doc.eq(`단면 : b = 1000 mm, h = ${r.hEff > 0.5 ? `${f0(r.hBase)} + 헌치유효 ${f1(r.hEff)} = ` : ''}${f1(r.h)} mm, d = ${f1(r.d)} mm, φc = ${f2(ph.c)}, φs = ${f2(ph.s)}`);
        doc.eq(`사용철근 : ${r.bars}  →  As = ${f2(r.As)} mm²,  Mu = ${f3(r.Mu)} kN·m${r.Pu ? `, Pu = ${f3(r.Pu)} kN` : ''}`);
        doc.eq(`As,req = ${isFinite(r.AsReq) ? f1(r.AsReq) : '단면부족'} mm²,  As,min = ${f1(fl.rhoMin * 1000 * r.d)} mm² (4/3·As,req = ${isFinite(r.AsReq) ? f1(4 / 3 * r.AsReq) : '-'}),  As,max = ${f1(0.04 * 1000 * r.d)} mm²`);
        doc.eq(`c = ${f2(ph.s)} × ${f2(r.As)} × ${e.fy} / (${f2(m.alpha)} × ${f2(ph.c)} × 0.85 × ${e.fck} × 1000) = ${f2(fl.c)} mm ${fl.okC ? '≤' : '>'} c_max = ${f1(fl.cMax)} mm`);
        doc.eq(`εs = (${f1(r.d)} − ${f2(fl.c)}) / ${f2(fl.c)} × ${m.ecu} = ${f4(fl.es)} ${fl.okEs ? '≥' : '<'} εyd = ${f4(fl.eyd)}`);
        if (r.pm) {
            const pm = r.pm;
            doc.eq(`휨압축 : 소성중심 ${f3(pm.xp)} mm, cb = ${f2(pm.cb)} mm, Pb = ${f3(pm.Pb / 1e3)} kN, Mb = ${f3(pm.Mb / 1e6)} kN·m, eb = ${f3(pm.eb)} mm`);
            doc.eq(`e = Mu/Pu = ${f3(pm.e)} mm (≥ max(h/30, 20) = ${f1(pm.eMin)}) → ${pm.tensionFail ? '인장 파괴' : '압축 파괴'}, 반복시산 c = ${f2(pm.c)} mm`);
            doc.eq(`Pn = ${f3(pm.Pn / 1e3)} kN ${pm.Pn / 1e3 >= r.Pu ? '≥' : '<'} Pu = ${f3(r.Pu)} kN,  Mn = ${f3(pm.Mn / 1e6)} kN·m ${pm.Mn / 1e6 >= r.Mu ? '≥' : '<'} Mu = ${f3(r.Mu)} kN·m`);
        } else {
            doc.eq(`Mr = ${f2(r.As)} × ${f2(ph.s)} × ${e.fy} × (${f1(r.d)} − ${f2(m.beta)} × ${f2(fl.c)}) = ${f3(r.phiMn)} kN·m ${r.okM ? '≥' : '<'} Mu = ${f3(r.Mu)} kN·m (S.F ${f3(r.sf)})`);
        }
        doc.blocks.push({ t: 'eqk', text: `☞ 휨 ${r.okM ? 'O.K' : 'N.G'},  철근비·연성 ${r.okRhoMin && r.okRhoMax ? 'O.K' : 'N.G'}${r.cr ? `,  사용성 ${r.cr.ok ? 'O.K' : 'N.G'} — 상세는 '사용성 검토' 참조` : ''}` });
    }
    // 전단
    doc.h2('전단 검토');
    doc.eq('Vcd = [0.85·φc·k·(ρ·fck)^(1/3) + 0.15·fn]·b·d ≥ Vcd,min = (0.4·φc·fctk + 0.15·fn)·b·d,  k = 1 + √(200/d) ≤ 2,  ρ = As/(b·d) ≤ 0.02,  fn = Nu/Ag ≤ 0.2·φc·fck');
    doc.eq('Vu > Vcd 이면 전단철근 (가변각 트러스) : cotθ = Vu/(φs·fvy·z)·s/Av (1.0 ~ 2.5), Vsd = φs·fvy·Av·z/s·cotθ, Vsd,max = ν·φc·fck·b·z/(cotθ + tanθ), ν = 0.6(1 − fck/250), z = 0.9d');
    doc.eq(`ρv,min = 0.08√fck/fvy = ${f5(0.08 * Math.sqrt(m.fck) / m.fy)},  Smax = min(0.75d, 600) mm`);
    const shRows = [];
    const seen = new Set();
    for (const r of res) {
        if (!r.shear || seen.has(r.colKey)) continue;
        seen.add(r.colKey);
        const s = r.shear, sh = s.sh;
        const barTxt = s.bar ? `${s.bar.dia} ${s.bar.legs}다리 @${f0(s.bar.spacing)}` : '-';
        shRows.push([r.member, r.pos, s.state, num(s.d, 1), num(s.Nu, 2), num(s.Vu, 3), num(sh.Vcd / 1e3, 3), s.needBar ? '필요' : '불필요', barTxt,
            s.needBar && s.bar ? num(sh.Vsd / 1e3, 3) : '-', s.needBar && s.bar ? num(sh.VsdMax / 1e3, 3) : '-',
            s.needBar ? (s.bar ? `${f5(s.rhoV)} / ${f5(sh.rhoVMin)}` : '배치 없음') : '-', s.chkGap ? `${f0(s.bar.spacing)} / ${f0(s.sMax)}` : '-', OK(s.ok)]);
    }
    doc.table([['부재', '위치', '한계상태', 'd (mm)', 'Nu (kN)', 'Vu (kN)', 'Vcd (kN)', '전단보강', '전단철근', 'Vsd (kN)', 'Vsd,max (kN)', 'ρv / ρv,min', 'S / Smax', '판정']], shRows);
}

/** 한계상태 사용성 검토 (KDS 24 14 21 4.2.3) — ACulvert '사용성 검토' 형식 */
function chServiceLsd(rep, doc, x, res) {
    const e = rep.d.env, m = e.lsd;
    doc.h2('(1) 균열 검토');
    doc.table([['부재', '위치', '인장면', '균열', 'd (mm)', 'M 사용Ⅴ (kN·m)', 'As,min (mm²)', 'As,use (mm²)', 'fs,max (MPa)', 'fs (MPa)', '판정']],
        res.map(r => {
            const c = r.cr;
            return [r.member, r.pos, r.face, c.cracked ? '균열' : '비균열', num(r.d, 1), num(r.Ms5 || r.Ms, 3),
                c.minAs ? num(c.minAs.AsMin, 1) : '-', c.minAs ? num(r.As, 1) : '-', c.ind ? num(c.ind.fsMax, 0) : '-', c.ind ? num(c.ind.fs, 1) : '-', OK(c.ok)];
        }));
    doc.note('균열 판정은 사용한계상태Ⅰ, 응력 한계는 사용Ⅰ (fc ≤ 0.60fck, fs ≤ 0.80fy)·사용Ⅴ (fc ≤ 0.45fck), 간접 균열 검토는 사용한계상태Ⅴ 철근 응력. 설계등급 E, 한계균열폭 0.3 mm. 벽체는 검토하지 않는다 (ACulvert 와 같음).');
    let cur = null;
    for (const r of res) {
        if (r.member !== cur) { doc.h2(`${r.member}`); cur = r.member; }
        const c = r.cr, ci = r.crIn || {};
        const n = c.n;
        doc.h3(`${r.pos} — ${r.face} 인장`);
        doc.eq(`① 균열 발생 여부 : ft = M/(b·h²/6) = ${f3(r.Ms)} × 10⁶ / (1000 × ${f1(r.h)}² / 6) = ${f3(c.ft)} MPa ${c.cracked ? '≥' : '<'} fctk = ${f3(c.fctk)} MPa → ${c.cracked ? '균열 단면' : '비균열 단면 (응력만 검토)'}`);
        if (c.cracked) {
            doc.eq(`② 응력 : n = ${n}, x = −nAs/b + nAs/b·√(1 + 2bd/(nAs)) = ${f1(c.xCr)} mm, k = x/d = ${f3(c.st1.k)}`);
            doc.eq(`fc = 2M/((1 − k/3)·b·x·d) : 사용Ⅰ ${f3(c.st1.fc)} ${c.st1.fc <= c.fcLim1 ? '≤' : '>'} ${f1(c.fcLim1)} (0.60fck),  사용Ⅴ ${f3(c.st5.fc)} ${c.st5.fc <= c.fcLim5 ? '≤' : '>'} ${f1(c.fcLim5)} (0.45fck) MPa`);
            doc.eq(`fs = M/(As·(1 − k/3)·d) : 사용Ⅰ ${f3(c.st1.fs)} ${c.okFs ? '≤' : '>'} ${f1(c.fsLim)} (0.80fy),  사용Ⅴ ${f3(c.st5.fs)} MPa`);
            const a = c.minAs;
            doc.eq(`③ 최소철근량 As,min = kc·k·Act·fctm/fy = ${f3(a.kc)} × ${f3(a.k)} × ${f0(a.Act)} × ${f3(m.fctm)} / ${e.fy} = ${f1(a.AsMin)} mm² ${a.ok ? '≤' : '>'} As,use = ${f1(r.As)} mm²`);
            doc.eq(`Act = min[2.5(h − d), (h − x)/3, h/2]·b,  k = 0.65 + 0.35(800 − h)/500 (h 300~800),  kc = 0.4[1 − fn/(k1·(h/h')·fctm)], k1 = 1.5`);
            const ind = c.ind;
            doc.eq(`④ 간접 균열 검토 : 철근 지름 ${f0(ind.db)} mm → fs = ${f0(ind.fsDia)} MPa, 간격 ${f0(ind.spacing)} mm → fs = ${f0(ind.fsS)} MPa, MAX = ${f0(ind.fsMax)} ${ind.ok ? '≥' : '<'} fs (사용Ⅴ) = ${f1(ind.fs)} MPa`);
        } else {
            doc.eq(`② 환산단면 : n = ${n}, c = ${f1(c.st1.c)} mm, I = ${f0(c.st1.I)} mm⁴`);
            doc.eq(`fc = M·c/I = ${f3(c.st1.fc)} ${c.st1.fc <= c.fcLim1 ? '≤' : '>'} ${f1(c.fcLim1)} MPa (0.60fck),  fs = n·M·(d − c)/I = ${f3(c.st1.fs)} ${c.okFs ? '≤' : '>'} ${f1(c.fsLim)} MPa (0.80fy)`);
        }
        void ci;
        doc.blocks.push({ t: 'eqk', text: `☞ 사용성 : ${c.ok ? 'O.K' : 'N.G'}` });
    }
}

function chMembers(rep, doc, x) {
    const res = resOf(rep, x);
    if (!res.length) { doc.note('단면검토 결과 없음: ' + (x.dfError || '해석 결과 없음')); return; }
    if (isLsd(rep.d) && rep.d.env.lsd) { chMembersLsd(rep, doc, x, res); return; }
    const e = rep.d.env;
    x.memberRes = res;
    doc.h2('설계요약표');
    const sum = res.map(r => [r.member, r.pos, r.face, num(r.Mu, 2), num(r.phiMn, 2), num(r.sf, 3), OK(r.okM), OK(r.okRhoMin && r.okRhoMax),
        r.shear ? OK(r.shear.ok, r.shear.ok ? 'O.K' : 'N.G') : '-', r.cr ? OK(r.cr.ok) : '-', `${r.bars}`]);
    doc.table([['부재', '위치', '인장면', 'Mu (kN·m)', 'φMn (kN·m)', '안전율', '휨', '철근비', '전단', '균열', '사용철근']], sum);
    const nNG = res.filter(r => !r.okM || !r.okRhoMin || !r.okRhoMax || (r.shear && !r.shear.ok) || (r.cr && !r.cr.ok)).length;
    doc.p(nNG ? `검토 결과 N.G 항목 ${nNG}개 — 배근 또는 단면을 조정하십시오.` : '모든 검토 위치에서 O.K');
    if (res.some(r => r.assumed)) doc.note(`※ 배근 입력이 없는 위치는 ${DEFAULT_BAR.dia}@${DEFAULT_BAR.ctc} 로 가정하였음.`);

    doc.h2('설계 정수');
    doc.eq(`fck = ${e.fck} MPa, fy = ${e.fy} MPa, Es = ${e.Es} MPa, Ec = ${f0(e.Ec)} MPa, 단위폭 b = 1000 mm`);
    doc.eq(`β1 = ${f3(res[0].fl.c > 0 ? res[0].fl.a / res[0].fl.c : 0.85)}, ρmin = max(0.25√fck/fy, 1.4/fy) = ${f5(res[0].fl.rhoMin)}, ρmax = ${f5(res[0].fl.rhoMax)} (${e.kci})`);

    let cur = null;
    for (const r of res) {
        if (r.member !== cur) { doc.h2(`${r.member}`); cur = r.member; }
        doc.h3(`${r.pos} — ${r.face} 인장 (${r.model}, ${r.comb || '-'})`);
        doc.eq(`단면 : b = 1000 mm, h = ${r.hEff > 0.5 ? `${f0(r.hBase)} + 헌치유효 ${f1(r.hEff)} = ` : ''}${f1(r.h)} mm, d = h − dc = ${f1(r.h)} − ${f1(r.cover)} = ${f1(r.d)} mm`);
        doc.eq(`사용철근 : ${r.bars}  →  As = ${f2(r.As)} mm²`);
        doc.eq(`설계단면력 : Mu = ${f3(r.Mu)} kN·m, Pu = ${f3(r.Pu)} kN${r.Ms ? `, Ms = ${f3(r.Ms)} kN·m` : ''}`);
        // 휨
        const fl = r.fl;
        doc.eq(`a = As·fy / (0.85·fck·b) = ${f2(r.As)} × ${e.fy} / (0.85 × ${e.fck} × 1000) = ${f2(fl.a)} mm, c = ${f2(fl.c)} mm, εt = ${f5(fl.et)}`);
        if (r.pm) {
            doc.eq(`축력과 휨 (P-M) : e = Mu/Pu = ${f1(r.Pu ? r.Mu / r.Pu * 1000 : 0)} mm, φ = ${f3(r.pm.phi)}, c = ${f1(r.pm.c)} mm`);
            doc.eq(`φPn = ${f2(r.pm.phiPn / 1e3)} kN ${r.pm.phiPn / 1e3 >= r.Pu ? '≥' : '<'} Pu = ${f2(r.Pu)} kN`);
            doc.eq(`φMn = ${f2(r.phiMn)} kN·m ${r.okM ? '≥' : '<'} Mu = ${f2(r.Mu)} kN·m  (안전율 ${f3(r.sf)})`);
        } else {
            doc.eq(`φMn = φ·As·fy·(d − a/2) = ${f3(fl.phi)} × ${f2(r.As)} × ${e.fy} × (${f1(r.d)} − ${f2(fl.a)}/2) = ${f2(r.phiMn)} kN·m`);
            doc.eq(`φMn = ${f2(r.phiMn)} kN·m ${r.okM ? '≥' : '<'} Mu = ${f2(r.Mu)} kN·m  (안전율 ${f3(r.sf)})`);
        }
        doc.blocks.push({ t: 'eqk', text: `☞ 휨 검토 : ${r.okM ? 'O.K' : 'N.G'}` });
        // 철근비
        doc.eq(`ρ = As/(b·d) = ${f5(fl.rho)},  ρmin = ${f5(fl.rhoMin)},  ρmax = ${f5(fl.rhoMax)},  ρreq = ${f5(r.rhoReq)}`);
        doc.eq(`필요철근량 As,req = ${isFinite(r.AsReq) ? f2(r.AsReq) : '단면부족'} mm²,  4/3·As,req = ${isFinite(r.AsReq) ? f2(4 / 3 * r.AsReq) : '-'} mm²`);
        doc.blocks.push({ t: 'eqk', text: `☞ 최소철근비 : ${r.okRhoMin ? 'O.K' : 'N.G'},  최대철근비 : ${r.okRhoMax ? 'O.K' : 'N.G'}` });
        // 균열
        if (r.cr) {
            const cr = r.cr;
            doc.blocks.push({ t: 'eqk', text: `☞ 균열 검토 (${cr.method === '간격' ? `s = ${f1(cr.s)} ${cr.ok ? '≤' : '>'} ${f1(cr.sAllow)} mm` : `w = ${f4(cr.w)} ${cr.ok ? '≤' : '>'} ${f4(cr.wa)} mm`}) : ${cr.ok ? 'O.K' : 'N.G'} — 상세는 '사용성 검토' 참조` });
        }
    }
    // 전단
    doc.h2('전단 검토');
    const shRows = [];
    const seen = new Set();
    for (const r of res) {
        if (!r.shear || seen.has(r.colKey)) continue;
        seen.add(r.colKey);
        const s = r.shear;
        const minTxt = !s.half ? '불필요' : s.needMin ? (s.bar ? (s.okMin ? '최소전단철근 만족' : '최소전단철근 부족') : '최소전단철근 필요') : '규정 제외';
        const barTxt = s.bar ? `${s.bar.dia} ${s.bar.legs}다리 @${f0(s.bar.spacing)} (1 m 당 ${f1(s.bar.Av)} mm²)` : '-';
        shRows.push([r.member, r.pos, num(s.d, 1), num(s.Nu, 2), num(s.Vu, 2), num(s.phiVc, 2), barTxt, num(s.phiVn, 2), num(s.Vu > 0 ? s.phiVn / s.Vu : Infinity, 3), minTxt, OK(s.ok)]);
    }
    doc.eq(`Vc = ${res.some(r => r.shear && r.shear.coef === 0.25) ? '0.25' : '1/6'}·(1 + Nu/(14·Ag))·√fck·b·d,  φ = ${e.kci === 'KCI2003' ? '0.80' : '0.75'}  (슬래브 축압축력은 무시)`);
    doc.eq('φVn = φ(Vc + Vs), Vs = Av·fyt·d/s (배근 입력 > 전단 철근의 배치 간격, Av 는 1 m 당)');
    doc.table([['부재', '위치', 'd (mm)', 'Nu (kN)', 'Vu (kN)', 'φVc (kN)', '전단철근', 'φVn (kN)', '안전율', '최소전단철근', '판정']], shRows);
    const o = rep.d.opt;
    doc.note(`최소전단철근 고려 : 벽체 ${o.minShearWall ? '적용' : '미적용'}, 슬래브 ${o.minShearSlab ? '적용' : '미적용'} (Vu > φVc/2 인 경우, Av ≥ max(0.0625√fck, 0.35)·b·s/fyt)`);
    doc.note(`전단철근 간격검토 (s ≤ d/2, 600 mm · Vs > √fck·b·d/3 이면 d/4, 300 mm) : 전단철근 필요 위치 — 벽체 ${o.shearGapWall !== false ? '적용' : '미적용'}, 슬래브 ${o.shearGapSlab !== false ? '적용' : '미적용'} / 최소전단철근 위치 ${o.minShearGap !== false ? '적용' : '미적용'}`);
    // 전단철근 설계 (Vu > φVc/2 인 위치)
    const svRows = [];
    const seenV = new Set();
    for (const r of res) {
        if (!r.shear || seenV.has(r.colKey)) continue;
        seenV.add(r.colKey);
        const s = r.shear;
        if (!s.half) continue;
        const phi = s.sh.phi || 0.75, Vc = s.sh.Vc / 1e3;
        const Vs = Math.max(0, s.Vu / phi - Vc);
        const fyt = +e.fy;
        const AvsReq = Vs * 1e3 / (fyt * s.d);                  // mm²/mm
        const AvsMin = Math.max(0.0625 * Math.sqrt(+e.fck), 0.35) * 1000 / fyt;   // 최소 전단철근 (b = 1000)
        const sMax = s.sMax;
        const use = s.bar ? `${f1(s.bar.Av / s.bar.spacing * 1000)} (@${f0(s.bar.spacing)})` : '-';
        const gap = s.chkGap ? (s.okS ? 'O.K' : 'N.G') : '-';
        svRows.push([r.member, r.pos, num(s.Vu, 2), num(s.phiVc, 2), num(Vs, 2), num(AvsReq * 1000, 1), num(AvsMin * 1000, 1), use, num(sMax, 0), gap, s.needBar ? '전단철근 필요' : '최소철근', OK(s.ok)]);
    }
    if (svRows.length) {
        doc.h2('전단철근 설계');
        doc.eq('Vs = Vu/φ − Vc, Av/s = Vs / (fyt·d), 최소 Av/s = max(0.0625√fck, 0.35)·b/fyt, s ≤ min(d/2, 600 mm) (단위폭 1 m 당)');
        doc.table([['부재', '위치', 'Vu (kN)', 'φVc (kN)', 'Vs 필요 (kN)', 'Av/s 필요 (mm²/m)', 'Av/s 최소 (mm²/m)', 'Av/s 사용 (mm²/m)', 's max (mm)', '간격', '구분', '판정']], svRows);
    }
}

// ── 7. 부력 및 지지력 ───────────────────────────────────────────────

/** 구체 자중 산정 그림: 단면 + 구역 경계(점선) + 구역 번호 */
function piecesDrawing(c, bi, sp) {
    const g = sectionGeom(c, bi);
    const d = new Drawing({ textHeight: Math.max(g.W, g.Htot) / 45 });
    const th = d.textHeight;
    drawSection(d, c, bi, { simple: true });
    for (const [x0, y0, x1, y1] of sp.splits) d.line(x0, y0, x1, y1, { color: COLOR.GRAY, layer: 'SPLIT', dash: 'hidden' });
    for (const pc of sp.pieces) {
        const small = pc.A < (th * 2.2) ** 2;
        const r = th * (small ? 0.45 : 0.65);
        d.bubble(pc.cx, pc.cy, String(pc.no), { r, color: COLOR.RED, textColor: COLOR.GREEN });
    }
    return d;
}

/** 구체 자중 (단면 분할) — 표의 합계는 부력 검토의 구체자중과 같다 (concreteArea × γc) */
function selfWeightTable(rep, doc, x) {
    const cond = checkCondition(rep.p, rep.c, x.k, 'buoy');
    const g = cond.g;
    const sp = sectionPieces(g);
    const gc = +rep.d.env.gRC;
    doc.h2('구체 자중 산정 (단면 분할)');
    doc.fig(piecesDrawing(rep.c, cond.bi, sp), `구체 자중 산정 단면 분할 (${x.name})`);
    let sW = 0, sWx = 0;
    const rows = sp.pieces.map(pc => {
        const A = pc.A / 1e6, W = A * gc, xm = pc.cx / 1000;
        sW += W; sWx += W * xm;
        return [String(pc.no), pc.name, pc.shape, pc.b != null ? num(pc.b / 1000, 3) : '-', pc.h != null ? num(pc.h / 1000, 3) : '-', num(A, 4), num(gc, 1), num(W, 3), num(xm, 3), num(W * xm, 3)];
    });
    rows.push([{ v: '합 계', cs: 5 }, num(sp.A / 1e6, 4), '', num(sW, 3), '', num(sWx, 3)]);
    doc.table([['번호', '구분', '형상', 'b (m)', 'h (m)', 'A (m²)', 'γc (kN/m³)', 'W (kN/m)', 'x (m)', 'W·x (kN·m/m)']], rows);
    doc.eq(`x : 좌측 외면에서 각 구역 도심까지 거리, 합력 위치 x̄ = ΣW·x / ΣW = ${f3(sWx)} / ${f3(sW)} = ${f3(sW ? sWx / sW : 0)} m`);
    doc.eq(`구체자중 Wc = ΣW = ${f3(sW)} kN/m (ΣA = ${(sp.A / 1e6).toFixed(4)} m² × γc ${gc})`);
}

/** 사용성 검토 (균열) — ACulvert '사용성 검토': 요약표 + 위치별 χ, fs, Cc, 허용간격 식 */
function chService(rep, doc, x) {
    const res = resOf(rep, x).filter(r => r.cr);
    if (!res.length) { doc.note('사용하중 모멘트가 없어 균열 검토 위치가 없습니다.'); return; }
    if (res[0].cr.lsd) { chServiceLsd(rep, doc, x, res); return; }
    const e = rep.d.env;
    const kci = e.kci || 'KCI2007';
    const fsCap = 2 / 3 * e.fy;
    doc.h2('검토 결과 요약');
    const byWidth = res[0].cr.method === '균열폭';
    doc.table([byWidth
        ? ['부재', '위치', '인장면', 'Ms (kN·m)', 'fs (MPa)', 'w (mm)', 'wa (mm)', '판정']
        : ['부재', '위치', '인장면', 'Ms (kN·m)', '인장응력 fs (MPa)', '철근간격 S (mm)', '최대간격 Sa (mm)', '판정']],
        res.map(r => byWidth
            ? [r.member, r.pos, r.face, num(r.Ms, 3), num(Math.min(r.cr.fs, fsCap), 3), num(r.cr.w, 4), num(r.cr.wa, 4), OK(r.cr.ok)]
            : [r.member, r.pos, r.face, num(r.Ms, 3), num(Math.min(r.cr.fs, fsCap), 3), num(r.cr.s, 1), num(r.cr.sAllow, 3), OK(r.cr.ok)]));
    doc.h2('검토 방법');
    if (byWidth) {
        doc.eq(`${kci} : w = 1.08·βc·fs·∛(dc·A) × 10⁻⁵ ≤ wa (환경 '${e.corrosion}' 허용균열폭 = 계수 × 피복두께)`);
    } else {
        doc.eq(`${kci} : 철근 중심간격 S ≤ Sa = min[375(κcr/fs) − 2.5Cc, 300(κcr/fs)]`);
        doc.eq(`κcr = ${envName(e.corrosion) === '건조' ? 280 : 210} (${e.corrosion}), Cc : 인장철근 표면 ~ 콘크리트 표면 두께 (mm)`);
    }
    doc.eq(`fs = Ms / [As·(d − χ/3)],  χ = −nAs/b + (nAs/b)·√[1 + 2bd/(nAs)],  n = Es/Ec,  fs ≤ 2/3·fy = ${f1(fsCap)} MPa`);
    let cur = null;
    for (const r of res) {
        if (r.member !== cur) { doc.h2(`${r.member}`); cur = r.member; }
        const cr = r.cr, ci = r.crIn || {};
        const fsU = Math.min(cr.fs, fsCap);
        doc.h3(`${r.pos} — ${r.face} 인장`);
        doc.eq(`① 응력 산정 : Ms = ${f3(r.Ms)} kN·m, b = 1000 mm, d = ${f1(r.d)} mm, As = ${f2(r.As)} mm² (${r.bars}), n = ${cr.n}`);
        doc.eq(`χ = −${cr.n}×${f2(r.As)}/1000 + ${cr.n}×${f2(r.As)}/1000 × √[1 + 2×1000×${f1(r.d)}/(${cr.n}×${f2(r.As)})] = ${f3(cr.x)} mm`);
        doc.eq(`fs = ${f3(r.Ms)}×10⁶ / [${f2(r.As)} × (${f1(r.d)} − ${f3(cr.x)}/3)] = ${f3(cr.fs)} MPa${fsU < cr.fs - 1e-9 ? ` > 2/3·fy → fs = ${f1(fsU)} MPa 적용` : ''}`);
        if (cr.method === '균열폭') {
            doc.eq(`② 균열폭 : βc = (h − χ)/(d − χ) = ${f3(cr.betac)}, dc = ${f1(ci.dc)} mm, A = 2·dc·b / 철근수 = ${f1(2 * n0(ci.dc) * 1000 / n0(ci.perM || 1))} mm²`);
            doc.eq(`w = 1.08 × ${f3(cr.betac)} × ${f1(fsU)} × ∛(${f1(ci.dc)} × ${f1(2 * n0(ci.dc) * 1000 / n0(ci.perM || 1))}) × 10⁻⁵ = ${f4(cr.w)} mm`);
            doc.blocks.push({ t: 'eqk', text: `☞ w = ${f4(cr.w)} mm ${cr.ok ? '≤' : '>'} wa = ${f4(cr.wa)} mm  ∴ ${cr.ok ? 'O.K' : 'N.G'}` });
        } else {
            const cc = n0(ci.cc);
            doc.eq(`② 철근의 최대 중심간격 : Cc = ${f1(ci.dc)} − ${f1(ci.db)}/2 = ${f2(cc)} mm`);
            doc.eq(`375 × (${cr.kcr} / ${f2(fsU)}) − 2.5 × ${f2(cc)} = ${f2(375 * cr.kcr / fsU - 2.5 * cc)} mm,  300 × (${cr.kcr} / ${f2(fsU)}) = ${f2(300 * cr.kcr / fsU)} mm → Sa = ${f2(cr.sAllow)} mm`);
            doc.blocks.push({ t: 'eqk', text: `☞ S = 1000 / ${f2(ci.perM)} EA = ${f2(cr.s)} mm ${cr.ok ? '≤' : '>'} Sa = ${f2(cr.sAllow)} mm  ∴ ${cr.ok ? 'O.K' : 'N.G'}` });
        }
    }
}

function chBuoy(rep, doc, x) {
    try { selfWeightTable(rep, doc, x); } catch (e) { doc.note('구체 자중 산정 오류: ' + e.message); }
    doc.h2('부력 검토');
    try { const b = buoyancyCheck(rep.p, rep.c, x.k); doc.lines(b.lines); x.buoy = b; } catch (e) { doc.note('부력 검토 오류: ' + e.message); }
    doc.h2('기초 지지력 검토');
    try { const b = bearingCheck(rep.p, rep.c, x.k); doc.lines(b.lines); x.bear = b; } catch (e) { doc.note('지지력 검토 오류: ' + e.message); }
}

// ── 8. 기초 ─────────────────────────────────────────────────────────

function maxSoilReaction(r) {
    let q = 0, name = '';
    for (const cb of r.combos) {
        if (cb.kind !== 'service' || !cb.res || !cb.res.springForces) continue;
        cb.model.springs.forEach((s, i) => {
            if (s.dir !== 'y' || s.stab || s.shear || s.wall) return;
            const v = cb.res.springForces[i] / (s.trib || 1);
            if (v > q) { q = v; name = cb.name; }
        });
    }
    return { q, name };
}

function chFound(rep, doc, x) {
    const c = rep.c;
    let row;
    try { row = foundRowOfBlock(c, x.bi); } catch { row = { type: '직접기초' }; }
    doc.h2(`기초형식 : ${row.type}${row.type === '말뚝기초' ? ` (${row.pile})` : ''}`);
    const df = x.df;
    const W = (x.g.baseX1 - x.g.baseX0) / 1000;
    if (row.type !== '말뚝기초') {
        let bear = x.bear;
        if (!bear) { try { bear = bearingCheck(rep.p, c, x.k); } catch { bear = null; } }
        if (df) {
            const q = maxSoilReaction(df.r);
            doc.eq(`해석 결과 최대 지반반력 (사용하중 ${q.name || '-'}) qmax = ${f3(q.q)} kN/m²`);
            if (bear) {
                // 한계상태: 사용한계상태 Qa (φb = 1.0) 와 해석 지반반력(사용) 비교
                const qa = bear.lsd ? bear.qaSvc : bear.qa;
                const ok = qa >= q.q;
                doc.blocks.push({ t: 'eqk', text: `☞ qa${bear.lsd ? ' (사용한계상태)' : ''} = ${f3(qa)} kN/m² ${ok ? '≥' : '<'} qmax = ${f3(q.q)} kN/m² : ${ok ? 'O.K' : 'N.G'}` });
            }
        }
        if (bear) doc.eq(`등분포 가정 지반반력 Qmax = ${f3(bear.qmax)} kN/m² (7장 참조)`);
        return;
    }
    chPile(rep, doc, x);
}

/** 말뚝기초 검토 (매뉴얼 2.8): 지지력·특성치 → 2D 해석 말뚝 스프링 → 반력·수평변위·본체 응력 */
function chPile(rep, doc, x) {
    const { p, c } = rep;
    let ps = null;
    try { ps = pileSprings(p, c, x.bi); } catch (e) { doc.note('말뚝 계산 오류: ' + e.message); return; }
    if (!ps) { doc.note('말뚝 배치가 없어 검토를 생략함 (기초부 설정 > 말뚝배치).'); return; }
    const k = ps.calc, sp = k.sp, sec = k.sec, cap = k.cap, pr = k.prop;
    const o = rep.d.opt || {};
    doc.h3('1) 말뚝 제원');
    doc.table([['말뚝 종류', '직경 D (mm)', '두께 t (mm)', '부식 (mm)', '길이 L (m)', '머리 N', '선단 N', '머리 EL (m)', '선단 EL (m)']],
        [[k.kind, f0(+sp.D), sec.solid ? '-' : f1(+sp.t || 0), sec.solid ? '-' : f1(+sp.corr || 0), f3(((+sp.L || 0) - 100) / 1000), f0(sp.Nhead), f0(sp.Ntip), f3(k.head), f3(k.tip)]]);
    doc.eq(`단면 : A = ${f4(sec.A)} m², I = ${(sec.I * 1e6).toFixed(2)}×10⁻⁶ m⁴, 선단 폐색면적 Ap = ${f4(sec.Atip)} m², 주면장 U = ${f3(sec.U)} m, Ep = ${(pr.Ep / 1e3).toFixed(0)} MPa`);
    doc.h3('2) 허용지지력 · 인발력');
    doc.eq(`Ru = qd·Ap + U·Σ(Li·fi),  qd = ${(ps.blk.pile.coef || 300)} × N = ${(ps.blk.pile.coef || 300)} × ${f0(cap.Ntip)} = ${f1(cap.qd)} kN/m²`);
    doc.eq(`Rp = qd·Ap = ${f1(cap.qd)} × ${f4(sec.Atip)} = ${f2(cap.tip)} kN`);
    if (cap.rows.length) {
        doc.table([['토층', 'N', 'f (kN/m²)', 'L (m)', 'U·f·L (kN)']], [...cap.rows.map(q => [q.soil, f0(q.N), f1(q.f), f3(q.len), f2(q.v)]), ['계', '', '', '', f2(cap.fr)]]);
    } else doc.eq('주면마찰력 : 고려하지 않음 (설계선택 \'주면 마찰력고려\' 미적용)');
    doc.eq(`Ru = ${f2(cap.tip)} + ${f2(cap.fr)} = ${f2(cap.Ru)} kN → Ra = Ru/3 = ${f2(cap.RaN)} kN (상시), Ru/2 = ${f2(cap.RaE)} kN (지진시)${cap.groupNote ? `, 군말뚝 효율 E = ${f3(cap.groupNote.eff)} 적용` : ''}`);
    doc.eq(`허용인발력 Pa = U·ΣLi·fi / n + W = ${f2(cap.PaN)} kN (상시, n = 6), ${f2(cap.PaE)} kN (지진시, n = 3)  (말뚝 자중 W = ${f2(k.W)} kN)`);
    if (k.manualP) doc.eq(`사용자 입력 적용 : Ra = ${f2(k.Ra.N)} / ${f2(k.Ra.E)} kN, Pa = ${f2(k.Pa.N)} / ${f2(k.Pa.E)} kN (상시 / 지진시)`);
    doc.h3('3) 말뚝 특성치');
    doc.eq(`축방향 스프링정수 Kv = a·A·Ep / L = ${f3(pr.a)} × ${f4(sec.A)} × ${(pr.Ep / 1e3).toFixed(0)}×10³ / ${f3(pr.L)} = ${f0(pr.Kv)} kN/m${k.manualK && Math.abs(k.Kv - pr.Kv) > 1e-6 ? ` → 사용자 입력 Kv = ${f0(k.Kv)} kN/m` : ''}`);
    doc.eq(`수평지반반력계수 kH = kH0·(BH/0.3)^(−3/4), kH0 = (1/0.3)·α·Eo, BH = √(D/β),  Eo = ${f0(pr.Eo)} kN/m²`);
    doc.table([['구분', 'α', 'kH (kN/m³)', 'β (m⁻¹)', 'βL', 'K1 = 4EIβ³ (kN/m)']], [
        ['상시', f0(+ps.blk.prop.alphaN || 1), f0(k.kH.N), f4(k.beta.N), f3(k.beta.N * pr.L), f0(k.K1.N)],
        ['지진시', f0(+ps.blk.prop.alphaE || 2), f0(k.kH.E), f4(k.beta.E), f3(k.beta.E * pr.L), f0(k.K1.E)],
    ]);
    doc.eq(`EI = ${f1(k.EI)} kN·m², βL ${k.beta.N * pr.L >= 3 ? '≥ 3 → 반무한장 말뚝' : '< 3 → 유한장 말뚝 (반무한장 식 적용, 확인 필요)'}, 말뚝머리 고정 (확대기초에 묻힘)`);
    doc.h3('4) 해석 모델의 말뚝 스프링');
    doc.p(`하부슬래브의 지반 스프링 대신 말뚝 위치에 스프링을 둔다. 단위폭 스프링 = 말뚝 1본 값 × 본수 / 블록길이 (L = ${f3(ps.L)} m${ps.blk.defaultLayout ? ', 말뚝배치 미입력 → 기본 배치' : ''}).`);
    doc.table([['열', '위치 x (m)', '본수', 'kv (kN/m/m)', 'kh 상시 (kN/m/m)', 'kh 지진시 (kN/m/m)']],
        ps.lines.map((q, i) => [String(i + 1), f3(q.xs) + (q.snapped ? ` → ${f3(q.x)}` : ''), f0(q.n), f0(q.kv), f0(q.khN), f0(q.khE)]));
    if (ps.lines.some(q => q.snapped)) doc.note('벽 중심선 바깥의 말뚝은 하부슬래브 끝 절점에 둔다 (편심 모멘트 무시).');
    const df = x.df;
    if (!df) { doc.note('해석 결과가 없어 말뚝 반력 검토를 생략함.'); return; }
    let ck;
    try { ck = pileCheck(p, c, x.bi, df.r, { deltaN: o.pileDeltaN, deltaE: o.pileDeltaE, fa: o.pileFa }); } catch (e) { doc.note('말뚝 반력 계산 오류: ' + e.message); return; }
    if (!ck || !ck.rows.length) { doc.note('말뚝 스프링 결과가 없습니다 (설계선택사항 말뚝 스프링 미사용).'); return; }
    doc.h3('5) 말뚝 반력 검토');
    doc.p('말뚝 1본 반력 P = 스프링력 × L / 본수 (상시 : 사용하중 조합, 지진시 : 지진시 조합). 압축 +, 인발 −.');
    const sumRows = [];
    for (const [nm, g] of [['상시', ck.normal], ['지진시', ck.seismic]]) {
        if (!g) continue;
        sumRows.push([nm, '최대 압축', g.Pmax.comb, `${g.Pmax.line}열`, f2(g.Pmax.P), `Ra = ${f2(g.Pmax.Ra)}`, OK(g.Pmax.okP)]);
        sumRows.push([nm, '최소 (인발)', g.Pmin.comb, `${g.Pmin.line}열`, f2(g.Pmin.P), g.Pmin.P < 0 ? `Pa = ${f2(g.Pmin.Pa)}` : '압축', OK(g.Pmin.okT)]);
    }
    doc.table([['구분', '항목', '조합', '위치', 'P (kN/본)', '허용 (kN/본)', '판정']], sumRows);
    doc.h3('6) 수평변위 · 말뚝 본체 검토');
    doc.eq('말뚝머리 수평변위 δ = H / K1,  말뚝머리 모멘트 Mt = H / (2β) (말뚝머리 고정, 반무한장)');
    const hRows = [];
    for (const [nm, g] of [['상시', ck.normal], ['지진시', ck.seismic]]) {
        if (!g) continue;
        const r0 = g.Hmax;
        hRows.push([nm, r0.comb, f2(r0.H), f3(r0.delta), f1(r0.dA), OK(r0.okD), f2(r0.M)]);
    }
    doc.table([['구분', '조합', 'H (kN/본)', 'δ (mm)', 'δa (mm)', '판정', 'Mt (kN·m)']], hRows);
    if (ck.steel) {
        doc.eq(`강관 응력 σ = P/A + Mt/Z ≤ fa (Z = ${(ck.Z * 1e6).toFixed(1)}×10⁻⁶ m³, fa = ${o.pileFa || 140} MPa, 지진시 1.5배)`);
        const sRows = [];
        for (const [nm, g] of [['상시', ck.normal], ['지진시', ck.seismic]]) {
            if (!g || !g.Smax) continue;
            const r0 = g.Smax;
            sRows.push([nm, r0.comb, `${r0.line}열`, f2(r0.P), f2(r0.M), f1(r0.sigma), f0(r0.fa), OK(r0.okS)]);
        }
        doc.table([['구분', '조합', '위치', 'P (kN)', 'Mt (kN·m)', 'σ (MPa)', 'fa (MPa)', '판정']], sRows);
    } else doc.note(`${k.kind} 본체 응력 검토는 지원하지 않음 (Mt 값만 표시).`);
    const bad = ck.rows.filter(q => !q.okP || !q.okT || !q.okD || q.okS === false);
    doc.blocks.push({ t: 'eqk', text: bad.length ? `☞ 말뚝 검토 N.G ${bad.length}건 (위 표 참조)` : '☞ 말뚝 검토 : 모든 조합 O.K' });
}

// ── 9. 수평철근 ─────────────────────────────────────────────────────

/** 수평철근 사용량 조회 함수 (member, face|null, s) → mm²/m */
function horzAtFor(p, c, bi) {
    const hl = horzLayout(p, c, bi);
    const face = (m, f) => hl.faces.find(q => q.member === m && q.face === f);
    return (member, f, s) => {
        if (f) { const F = face(member, f); return F ? horzAsAt(F, s) : 0; }
        return hl.faces.filter(q => q.member === member).reduce((a, F) => a + horzAsAt(F, s), 0);
    };
}

function chHorz(rep, doc, x) {
    const p = rep.p, c = rep.c, bi = x.bi;
    let rows = [];
    try {
        const horzAt = horzAtFor(p, c, bi);
        const mres = resOf(rep, x);
        const mainReq = (pos) => {
            const gid = pos.member === 'mid' ? 'middle' : pos.member;
            const cand = mres.filter(r => r.gid === gid && r.fk === pos.face && isFinite(r.AsReq));
            if (!cand.length) return null;
            cand.sort((a, b) => Math.abs(a.sR - pos.s) - Math.abs(b.sR - pos.s));
            return cand[0].AsReq;
        };
        rows = horzCheck(p, c, bi, horzAt, { dia: getHorzSet(c, bi).dia.outerWall, layout: x.layout || undefined, mainReq });
    } catch (e) { doc.note('수평철근 검토 오류: ' + e.message); return; }
    const fy = +rep.d.env.fy;
    const o = rep.d.opt || {};
    doc.h2('수축·온도 철근 (배력철근) 검토');
    if (isLsd(rep.d)) doc.eq('① 건조수축 및 온도철근 [KDS 24 14 21 4.6.15] : 상부슬래브 As ≥ 0.75Ag/fy, 하부슬래브·벽체 300 mm 이하 간격으로 ΣAb ≥ 0.0015Ag (양면 합)');
    else doc.eq(`① 단면적비 : 슬래브 ρ = ${f4(shrinkageRatio(fy))} (fy = ${fy} MPa, 1800 mm²/m 이하 [콘.설 5.7.2]), 벽체 ρ = 0.0020 ~ 0.0025 (0.0015hs 이상) — 필요량 = ρ × 1000 × h (양면 합)`);
    doc.eq(`② 해당 면 : 주철근(${o.distBase === '필요철근' ? '필요철근량' : '사용철근량'})의 20%, 도.설 4.7.5.7(2) 배력철근비 (선택시, 슬래브 정모멘트부), 300 mm²/m 이상 (설계조건 ▸ 철근비검토 선택 항목)`);
    doc.eq(`위험단면 위치 : ${o.horzCrit || '연단'}`);
    doc.table([['부재', '위치', '① 필요 (mm²)', '사용 (mm²)', '판정', '② 필요 (mm²)', '사용 (mm²)', '판정', '② 기준']],
        rows.map(r => [r.title, r.label, num(r.req1, 1), num(r.use1, 1), OK(r.ok1), num(r.req2, 1), num(r.use2, 1), OK(r.ok2), r.basis2]));
    // 식 풀이 (위치마다 ① 단면적비, ② 해당 면)
    doc.h2('계산 과정');
    const f1 = (v) => (+v).toFixed(1);
    doc.lines(rows.map(r => {
        const rho = r.h > 0 ? r.req1 / (1000 * r.h) : 0;
        const e1 = /0\.75Ag\/fy/.test(r.basis1) ? `0.75 × 1000 × ${r.h} / ${fy} = ${f1(r.req1)}`
            : /1800/.test(r.basis1) ? `min(ρ × 1000 × h, 1800) = ${f1(r.req1)}`
                : `${(Math.round(rho * 1e5) / 1e5).toString()} × 1000 × ${r.h} = ${f1(r.req1)}`;
        const pc = r.mainBase > 0 ? r.req2 / r.mainBase * 100 : 0;
        const e2 = /300mm²/.test(r.basis2) && Math.abs(r.req2 - 300) < 1e-6 ? '300 (최소)' : `${f1(r.mainBase)} × ${pc.toFixed(1)}% = ${f1(r.req2)}`;
        return `${r.title} ${r.label} : ① As,req = ${e1} mm² ${r.ok1 ? '≤' : '>'} ${f1(r.use1)} mm² (${r.ok1 ? 'O.K' : 'N.G'}),  ② As,req = ${e2} mm² ${r.ok2 ? '≤' : '>'} ${f1(r.use2)} mm² (${r.ok2 ? 'O.K' : 'N.G'})`;
    }));
}

// ── 기둥 및 종방향 거더 ─────────────────────────────────────────────

function chGirder(rep, doc) {
    const { p, c } = rep;
    if (!hasColumns(c)) { doc.note('중간벽체가 기둥(사각기둥/원형기둥)인 블록이 없어 검토하지 않습니다.'); return; }
    const ch = getChecks(p, c);
    const o = rep.d.opt || {};
    doc.h2('검토 방법');
    doc.p('횡방향 2D Frame 해석의 중간벽체 단위폭 축력 N (kN/m)을 기둥 위치 거더의 등분포하중 w 로 보고, 기둥 중심을 지점으로 하는 종방향 연속보로 해석한다.');
    doc.lines([
        '상부거더 : w = 중간벽체 상단 압축력 (아래 방향)',
        '하부거더 : w = 중간벽체 하단 압축력 (위 방향, 지반반력이 거더를 거쳐 기둥으로 전달)',
        '중간거더 : w = 하층 벽체 상단 − 상층 벽체 하단 압축력',
        `단면력 산정 : ${o.girderMethod || '연속보 해석'}${/계수법/.test(o.girderMethod || '') ? ` (정 wL²/${o.girderPos || 14}, 부 wL²/${o.girderNeg || 10}, 전단 ${o.girderV || 1.15}·wL/2)` : ''}, 전단 검토위치 : ${o.girderShear || '지점 연단에서 d 위치'}`,
        '기둥 축력 Pu = 거더 지점반력 최대값, 기둥 모멘트 Mu = 중간벽체 단위폭 모멘트 × 기둥 간격',
    ]);
    for (const b of blockList(c)) {
        const bi = b.index;
        const cws = columnWalls(c, bi);
        if (!cws.length) continue;
        const k = Math.max(0, ch.rows.findIndex(r => (r.block | 0) === bi));
        const x = ctxFor(rep, k);
        for (const cw of cws) {
            const ga = girderAnalysis(p, c, bi, cw.index);
            if (!ga) continue;
            doc.h2(`블록 ${bi + 1} · 벽체 ${cw.index + 1} (${cw.round ? `원형기둥 D = ${cw.b}` : `사각기둥 ${cw.b} × ${cw.D}`})`);
            if (ga.err) doc.note('2D Frame 해석 오류: ' + ga.err);
            for (const g of ga.girders) {
                doc.h3(`${g.title} (bw × h = ${g.bw} × ${g.h} mm)`);
                const cols = g.layout.cols;
                doc.table([['지점', '위치 (mm)', '기둥 두께 (mm)', '좌측 경간 (mm)', '반력 Ru (kN)']],
                    cols.map((q, i) => [String(i + 1), num(q.u, 0), num(q.t, 0), num(i ? q.u - cols[i - 1].u : q.u, 0), num(g.reactions && g.reactions[i], 1)]));
                doc.eq(`극한 w = ${f2(g.ult && g.ult.wMax)} kN/m (${g.ult ? g.ult.at : '-'}), 사용 w = ${f2(g.sv && g.sv.wMax)} kN/m (${g.sv ? g.sv.at : '-'})`);
                if (g.beam && /연속보/.test(g.method)) { doc.fig(girderDrawing(g, 'BMD'), `${g.title} 휨모멘트도 (블록 ${bi + 1}, 벽체 ${cw.index + 1})`); doc.fig(girderDrawing(g, 'SFD'), `${g.title} 전단력도 (블록 ${bi + 1}, 벽체 ${cw.index + 1})`); }
                doc.table([['검토위치', '인장면', 'As (mm²)', 'ρ', '판정', 'Mu (kN·m)', 'φMn (kN·m)', '판정', 'Vu (kN)', 'φVn (kN)', '판정', 'Ms (kN·m)', '균열', '판정']],
                    g.sections.map(s => [s.label, s.face, num(s.As, 0), num(s.rho, 4), OK(s.okRho), num(s.Mu, 1), num(s.phiMn, 1), OK(s.okM),
                        s.vUnit ? num(s.Vu, 1) : '-', s.vUnit ? num(s.phiVn, 1) : '-', OK(s.okV), num(s.Ms, 1),
                        !s.cr ? '-' : s.cr.method === '균열폭' ? `${f3(s.cr.w)} ≤ ${f3(s.cr.wa)}` : `${f0(s.cr.s)} ≤ ${f0(s.cr.sAllow)}`, OK(s.okCr)]));
            }
            const r = beamColCheck(p, c, bi, cw.index, x.df, ga);
            const C = r && r.col;
            if (C) {
                doc.h3('기둥');
                doc.table([['ρ', '판정', 'Pu (kN)', 'Mu (kN·m)', 'φPn (kN)', 'φMn (kN·m)', '판정', 'Vu (kN)', 'φVn (kN)', '판정', '띠철근 s', 's max', '판정']],
                    [[num(C.rho, 4), OK(C.okRho), num(C.Pu, 1), num(C.Mu, 1), num(C.phiPn, 1), num(C.phiMn, 1), OK(C.okPM), num(C.Vu, 1), num(C.phiVn, 1), OK(C.okV), num(C.hoopS, 0), num(C.sMax, 0), OK(C.okS)]]);
            }
        }
    }
}

// ── 해석 및 설계 요약 (앞장) ────────────────────────────────────────

/** 한계상태 해석 및 설계 요약 — ACulvert 2025 '해석결과요약' 형식 */
function chSummaryLsd(rep, doc, x) {
    const { p, c } = rep;
    doc.h2('기초 검토');
    try {
        const b = bearingCheck(p, c, x.k); x.bear = x.bear || b;
        if (b.states) doc.table([['구분', 'Qmax (kN/m²)', 'Qa (kN/m²)', '비고']], b.states.map(s => [s.name, num(s.q, 1), num(s.qa, 1), OK(s.ok)]));
        else doc.table([['구분', 'Qmax (kN/m²)', 'Qa (kN/m²)', '비고']], [['지지력', num(b.qmax, 1), num(b.qa, 1), OK(b.ok)]]);
    } catch (e) { doc.note('지지력 검토 오류: ' + e.message); }
    try { const b = buoyancyCheck(p, c, x.k); x.buoy = x.buoy || b; doc.eq(`부력 : Fs = ${f3(b.fs)} ${b.ok ? '≥' : '<'} ${+rep.d.opt.buoyFS > 0 ? rep.d.opt.buoyFS : 1.2}  ∴ ${b.ok ? 'O.K' : 'N.G'}`); } catch { /* 부력 검토 없음 */ }
    const res = resOf(rep, x);
    if (!res.length) { doc.note('단면검토 결과 없음: ' + (x.dfError || '해석 결과 없음')); return; }
    // 단면 휨 설계 (휨부재): 위치·한계상태마다 지배 행
    const pick = new Map();
    for (const r of res) {
        if (r.pm) continue;
        const k = `${r.colKey}|${r.state}`;
        if (!pick.has(k) || r.Mu > pick.get(k).Mu) pick.set(k, r);
    }
    doc.h2('단면 휨 설계');
    doc.table([['부재', '위치', '한계상태', 'd (mm)', 'Mu (kN·m)', 'Mr (kN·m)', "req'd As (mm²)", 'BAR', "use'd As (mm²)", 'S.F', '판정']],
        [...new Set([...pick.values()].map(r => r.colKey))].flatMap(k => ['극한', '극단'].map(st => pick.get(`${k}|${st}`)).filter(Boolean)).map(r => [r.member, r.pos, r.state, num(r.d, 0), num(r.Mu, 1), num(r.phiMn, 1), isFinite(r.AsReq) ? num(r.AsReq, 0) : '단면부족', r.bars, num(r.As, 0), num(r.sf, 2), OK(r.okM && r.okRhoMin && r.okRhoMax)]));
    // 수평철근
    try {
        const hr = horzCheck(p, c, x.bi, horzAtFor(p, c, x.bi), { dia: getHorzSet(c, x.bi).dia.outerWall, layout: x.layout || undefined });
        doc.h2('수평철근 검토');
        doc.table([['부재', '위치', '필요철근량 (mm²)', '사용철근량 (mm²)', '비고']], hr.map(r => [r.title, r.label, num(r.req1, 1), num(r.use1, 1), OK(r.ok1 && r.ok2)]));
    } catch { /* 수평철근 배근 없음 */ }
    // 전단철근
    const seen = new Set(), shRows = [];
    for (const r of res) {
        if (!r.shear || seen.has(r.colKey)) continue;
        seen.add(r.colKey);
        const s = r.shear, sh = s.sh || {};
        shRows.push([r.member, r.pos, s.state || r.state, num((sh.Vcd || 0) / 1e3, 1), s.needBar && s.bar ? num(sh.Vsd / 1e3, 1) : '-', num(s.Vu, 1),
            s.needBar && s.bar ? f5(sh.rhoVMin) : '-', s.needBar && s.bar ? f5(s.rhoV) : '-', s.chkGap ? f0(s.sMax) : '-', s.chkGap ? f0(s.bar.spacing) : '-', OK(s.ok)]);
    }
    if (shRows.length) {
        doc.h2('전단철근 검토');
        doc.table([['부재', '위치', '한계상태', 'Vcd (kN)', 'Vsd (kN)', 'Vu (kN)', 'ρv,min', 'ρv,use', 'S_max (mm)', 'S (mm)', '비고']], shRows);
    }
    // 사용성
    const crSeen = new Set(), crRows = [];
    for (const r of res) {
        if (!r.cr || !r.cr.lsd) continue;
        const k = `${r.colKey}|${r.fk}`;
        if (crSeen.has(k)) continue;
        crSeen.add(k);
        const cr = r.cr;
        crRows.push([r.member, r.pos, r.face, cr.cracked ? '균열' : '비균열', num(r.d, 0), num(r.Ms5 || r.Ms, 2), cr.minAs ? num(cr.minAs.AsMin, 1) : '-', cr.minAs ? num(r.As, 0) : '-',
            cr.ind ? num(cr.ind.fsMax, 0) : '-', cr.ind ? num(cr.ind.fs, 1) : '-', OK(cr.ok)]);
    }
    if (crRows.length) {
        doc.h2('사용성 검토 (균열)');
        doc.table([['부재', '위치', '인장면', '균열', 'd (mm)', 'M (kN·m)', 'As,min', 'As,use', 'fs,max', 'fs', '비고']], crRows);
    }
    // 휨압축
    const pmRows = res.filter(r => r.pm).map(r => [r.member, r.pos, r.face, `${r.state}한계`, `${r.comb || '-'}${r.govBy ? ` (${r.govBy})` : ''}`,
        num(r.pm.Pn / 1e3, 1), num(r.Pu, 1), num(r.Pu > 0 ? r.pm.Pn / 1e3 / r.Pu : Infinity, 3), OK(r.okM && r.okRhoMin && r.okRhoMax)]);
    if (pmRows.length) {
        doc.h2('휨압축 검토');
        doc.table([['부재', '위치', '인장면', '한계상태', '하중조합', 'Pn (kN)', 'Pu (kN)', '안전도', '비고']], pmRows);
    }
    const nNG = res.filter(r => !r.okM || !r.okRhoMin || !r.okRhoMax || (r.shear && !r.shear.ok) || (r.cr && !r.cr.ok)).length;
    doc.p(nNG ? `단면검토 N.G ${nNG} 개소` : '단면검토 전 위치 O.K');
}

function chSummary(rep, doc, x) {
    if (isLsd(rep.d)) { chSummaryLsd(rep, doc, x); return; }
    const { p, c } = rep;
    doc.h2('기초 및 부력');
    const rows = [];
    try { const b = buoyancyCheck(p, c, x.k); x.buoy = x.buoy || b; rows.push(['부력', `Fs = ${f3(b.fs)}`, `≥ ${+rep.d.opt.buoyFS > 0 ? rep.d.opt.buoyFS : 1.2}`, OK(b.ok)]); } catch (e) { rows.push(['부력', '-', e.message, '-']); }
    try { const b = bearingCheck(p, c, x.k); x.bear = x.bear || b; rows.push(['지지력', `Qmax = ${f3(b.qmax)} kN/m²`, `Qa = ${f3(b.qa)} kN/m²`, OK(b.ok)]); } catch (e) { rows.push(['지지력', '-', e.message, '-']); }
    doc.table([['구분', '발생', '허용', '판정']], rows);
    const res = resOf(rep, x);
    if (!res.length) { doc.note('단면검토 결과 없음: ' + (x.dfError || '해석 결과 없음')); return; }
    doc.h2('휨 · 전단 · 균열');
    const byMember = new Map();
    for (const r of res) { if (!byMember.has(r.member)) byMember.set(r.member, []); byMember.get(r.member).push(r); }
    const sum = [];
    for (const [m, list] of byMember) {
        const gm = list.reduce((a, b) => (b.Mu / b.phiMn > a.Mu / a.phiMn ? b : a));
        const sh = list.filter(r => r.shear).reduce((a, b) => (!a || b.shear.Vu / b.shear.phiVc > a.shear.Vu / a.shear.phiVc ? b : a), null);
        const crs = list.filter(r => r.cr);
        const cw = crs.length ? (crs.find(r => !r.cr.ok) || crs[0]) : null;
        sum.push([m, `${gm.pos} ${gm.face}`, num(gm.Mu, 2), num(gm.phiMn, 2), OK(gm.okM && gm.okRhoMin && gm.okRhoMax),
            sh ? num(sh.shear.Vu, 2) : '-', sh ? num(sh.shear.phiVc, 2) : '-', sh ? OK(sh.shear.ok, sh.shear.ok ? 'O.K' : (sh.shear.needMin ? '보강' : 'N.G')) : '-',
            cw ? OK(cw.cr.ok) : '-', gm.bars]);
    }
    doc.table([['부재', '휨 지배위치', 'Mu', 'φMn', '휨', 'Vu', 'φVc', '전단', '균열', '사용철근']], sum);
    try {
        const hr = horzCheck(p, c, x.bi, horzAtFor(p, c, x.bi), { dia: getHorzSet(c, x.bi).dia.outerWall, layout: x.layout || undefined });
        const ng = hr.filter(r => !r.ok1 || !r.ok2).length;
        doc.h2('수평철근');
        doc.p(ng ? `수평(배력)철근 N.G ${ng} 개소 — 수평철근 검토 장 참조` : '모든 위치 O.K (수평철근 검토 장 참조)');
    } catch { /* 수평철근 배근 없음 */ }
    const nNG = res.filter(r => !r.okM || !r.okRhoMin || !r.okRhoMax || (r.shear && !r.shear.ok && !r.shear.needMin) || (r.cr && !r.cr.ok)).length;
    doc.p(nNG ? `단면검토 N.G ${nNG} 개소` : '단면검토 전 위치 O.K');
}

// ── 절점부 검토 ─────────────────────────────────────────────────────

/** 허용 인장응력 (설계선택사항 ft) */
function jointFt(opt, fck, lsd = null) {
    if (lsd) return { k: 0, ft: lsd.fctk, label: 'fctk' };   // 한계상태: 콘크리트 인장강도 특성값 (ACulvert)
    const k = { '0.08√fck': 0.08, '0.13√fck': 0.13, '0.17√fck': 0.17 }[opt.ft] || 0.08;
    return { k, ft: k * Math.sqrt(fck), label: opt.ft || '0.08√fck' };
}

function chJoint(rep, doc, x) {
    const res = resOf(rep, x);
    if (!res.length) { doc.note('단면력 없음: ' + (x.dfError || '')); return; }
    const g = x.g, e = rep.d.env, fck = +e.fck, fy = +e.fy;
    const fsa = Math.min(0.5 * fy, 180);
    const ft = jointFt(rep.d.opt, fck, isLsd(rep.d) ? e.lsd : null);
    let hr = null;
    try { hr = getHaunchRebar(rep.c, x.bi, g); } catch { hr = null; }
    const corners = g.kind === 'U' ? ['BL', 'BR'] : ['TL', 'TR', 'BL', 'BR'];
    const title = { TL: '좌측상단', TR: '우측상단', BL: '좌측하단', BR: '우측하단' };
    doc.eq(`fck = ${fck} MPa, fy = ${fy} MPa, fsa = min(0.5fy, 180) = ${f1(fsa)} MPa, 판정 인장응력 ft = ${ft.label} = ${f3(ft.ft)} MPa`);
    doc.eq('Mo : 절점에 접한 슬래브 끝·벽체 끝의 사용하중 모멘트(외측 인장) 중 큰 값');
    const sumRows = [];
    for (const k of corners) {
        const top = k[0] === 'T', left = k[1] === 'L';
        const slabId = top ? 'top' : 'bottom', wallId = left ? 'left' : 'right';
        const slabFace = top ? 'U' : 'L';
        const pick = (gid, fk, end) => {
            const list = res.filter(r => r.gid === gid && r.fk === fk);
            if (!list.length) return null;
            return list.reduce((a, b) => (end === 'min' ? (b.sR < a.sR ? b : a) : (b.sR > a.sR ? b : a)));
        };
        const rs = pick(slabId, slabFace, left ? 'min' : 'max');
        const rw = pick(wallId, 'O', top ? 'min' : 'max');
        const Mo = Math.max(rs ? rs.Ms : 0, rw ? rw.Ms : 0);
        doc.h2(`${title[k]}`);
        if (!(Mo > 0)) { doc.p('외측 인장 사용 모멘트 없음 — 검토 생략'); sumRows.push([title[k], '-', '-', '-', '-', '-', '-']); continue; }
        const T1 = top ? g.UT : g.LT, T2 = left ? g.WL : g.WR;
        // 내공측 헌치 (해당 모서리 련)
        const cells = g.kind === 'DOUBLE' ? g.cells.filter(cc => cc.floor === (top ? 2 : 1)) : g.cells;
        const cell = left ? cells[0] : cells[cells.length - 1];
        const hk = (top ? 'U' : 'L') + (left ? 'L' : 'R');
        const hc = g.kind === 'DOUBLE' ? {} : (((g.sec && g.sec.haunch) || [])[cell ? cell.index : 0] || {})[hk];
        const prof = hc && hc.use ? haunchProfileOf(hc) : null;
        const A = prof ? prof.s : 0, B = prof ? prof.w : 0;
        let R;
        doc.eq(`Mo = ${f3(Mo)} kN·m  (${rs && rs.Ms >= (rw ? rw.Ms : 0) ? `${rs.member} ${rs.pos}` : `${rw.member} ${rw.pos}`})`);
        if (A > 0 && B > 0) {
            R = (T1 * B + T2 * A + A * B) * Math.SQRT2 / (A + B);
            doc.eq(`R = (T1×B + T2×A + A×B)·√2 / (A + B) = (${f0(T1)}×${f0(B)} + ${f0(T2)}×${f0(A)} + ${f0(A)}×${f0(B)})·√2 / (${f0(A)} + ${f0(B)}) = ${f3(R)} mm`);
        } else {
            R = Math.hypot(T1, T2);
            doc.eq(`R = √(T1² + T2²) = √(${f0(T1)}² + ${f0(T2)}²) = ${f3(R)} mm`);
        }
        // 절점부 보강철근으로 볼 수 있는 철근 (헌치철근) — 주철근 간격으로 배치된다고 본다
        const perM = rs && rs.As > 0 && rs.bars ? perMeterOf(x, slabId, slabFace, rs.sR) : 4;
        let Asb = 0, asbTxt = '헌치철근 없음';
        const hcol = hr && hr.haunch && hr.haunch[slabId] && hr.haunch[slabId][left ? 'L' : 'R'];
        if (prof && hcol && hcol.c1) { Asb = barArea(hcol.c1) * perM; asbTxt = `헌치철근 ${hcol.c1} × ${f2(perM)} EA/m`; }
        doc.eq(`절점부 보강철근으로 볼 수 있는 철근 : ${asbTxt} → Asb = ${f1(Asb)} mm²`);
        const Ft = 5 * Mo * 1e6 / (R * R * 1000);
        const need = Ft > ft.ft;
        doc.eq(`Ftmax = 5·Mo / (R²·W) = 5 × ${f3(Mo)}×10⁶ / (${f3(R)}² × 1000) = ${f3(Ft)} MPa ${need ? '>' : '≤'} ${ft.label} (= ${f3(ft.ft)})`);
        if (!need) { doc.p('∴ 절점부 보강철근 불필요'); sumRows.push([title[k], num(Mo, 2), num(R, 1), num(Ft, 3), num(ft.ft, 3), '-', OK(true)]); continue; }
        const AsReq = 2 * Mo * 1e6 / (R * fsa);
        const req = Math.max(0, AsReq - Asb);
        doc.eq(`As = 2·Mo / (R·fsa) = 2 × ${f3(Mo)}×10⁶ / (${f3(R)} × ${f1(fsa)}) = ${f1(AsReq)} mm²,  Req'd As = As − Asb = ${f1(req)} mm²`);
        // 사용 보강철근 = 단절점부철근 (1~3단)
        let used = 0;
        const parts = [];
        if (hr && hr.corner) (hr.corner.layers || []).forEach((ly) => {
            if (!ly || !ly.use) return;
            const dia = (ly.d || {})[`${k}1`];
            if (!dia) return;
            used += barArea(dia) * perM;
            parts.push(`${dia} × ${f2(perM)}`);
        });
        const ok = used >= req - 1e-6;
        doc.lines([`사용 보강철근 (단절점부철근) : ${parts.join(' + ') || '없음'} → As = ${f1(used)} mm² ${ok ? '≥' : '<'} Req'd As (= ${f1(req)} mm²) -------> ${ok ? 'O.K' : 'N.G'}`]);
        sumRows.push([title[k], num(Mo, 2), num(R, 1), num(Ft, 3), num(ft.ft, 3), num(req, 1), OK(ok)]);
    }
    doc.h2('절점부 검토 요약');
    doc.table([['위치', 'Mo (kN·m)', 'R (mm)', 'Ftmax (MPa)', 'ft (MPa)', "Req'd As (mm²)", '판정']], sumRows);
}

function haunchProfileOf(hc) {
    const t = hc.type || '삼각형';
    const v = (k) => (isFinite(+hc[k]) ? +hc[k] : 0);
    let s = v('S1') + v('S2') + v('S3'), w = v('W1') + v('W2') + v('W3');
    if (t === '삼각형') { s = v('S2'); w = v('W2'); }
    if (t === '사각형') { s = v('S1') + v('S3'); w = v('W1') + v('W3'); }
    return { s, w };
}

function perMeterOf(x, member, face, sR) {
    try {
        const st = steelAt(x.layout, member, face, sR);
        // 헌치·단절점부 철근은 주철근 1 Cycle 간격으로 배치 (ACulvert: H16@250 - 4EA)
        const n = st.bars && st.bars[0] ? st.bars[0].perMeter : 0;
        return n > 0 ? n : 4;
    } catch { return 4; }
}

// ── STM 우각부 (한계상태설계법, L-8) ───────────────────────────────

/**
 * 검토단면 x 의 우각부 STM 검토 목록 (계산서·회귀 공용).
 * 반환 [{ corner:'TL'|..., title, kind:'closed'|'opening', state:'극한'|'극단', M, src, model, check, asTie, asTxt }]
 */
export function stmCases(rep, x) {
    const res = resOf(rep, x);
    const g = x.g, e = rep.d.env;
    if (!res.length || !e.lsd || g.kind === 'DOUBLE') return [];
    let hr = null;
    try { hr = getHaunchRebar(rep.c, x.bi, g); } catch { hr = null; }
    const corners = g.kind === 'U' ? ['BL', 'BR'] : ['TL', 'BL', 'TR', 'BR'];
    const title = { TL: '좌측상부', TR: '우측상부', BL: '좌측하부', BR: '우측하부' };
    const out = [];
    const sig = {};
    for (const k of corners) {
        const top = k[0] === 'T', left = k[1] === 'L';
        const slabId = top ? 'top' : 'bottom', wallId = left ? 'left' : 'right';
        const outS = top ? 'U' : 'L', inS = top ? 'L' : 'U';
        const endOf = (gid, end) => {
            const list = res.filter(r => r.gid === gid);
            if (!list.length) return null;
            return list.reduce((a, b) => (end === 'min' ? (b.sR < a.sR ? b : a) : (b.sR > a.sR ? b : a))).sR;
        };
        const sS = endOf(slabId, left ? 'min' : 'max'), sW = endOf(wallId, top ? 'min' : 'max');
        if (sS == null || sW == null) continue;
        const near = (r, s) => Math.abs(r.sR - s) < 1;
        const pickM = (gid, fk, s, state) => res.filter(r => r.gid === gid && r.fk === fk && r.state === state && near(r, s) && !r.anchorNeg)
            .reduce((a, b) => (!a || b.Mu > a.Mu ? b : a), null);
        const steel = (gid, fk, s) => {
            try { const st = steelAt(x.layout, rebarMember(gid), fk, s); return st.As > 0 ? st : { As: 0, cover: st.cover || 100, bars: [] }; } catch { return { As: 0, cover: 100, bars: [] }; }
        };
        const tS = (top ? g.UT : g.LT) / 1000, tW = (left ? g.WL : g.WR) / 1000;
        const cells = g.cells;
        const cell = left ? cells[0] : cells[cells.length - 1];
        const hk = (top ? 'U' : 'L') + (left ? 'L' : 'R');
        const hc = (((g.sec && g.sec.haunch) || [])[cell ? cell.index : 0] || {})[hk];
        const prof = hc && hc.use ? haunchProfileOf(hc) : null;
        const hx = prof ? prof.w / 1000 : 0, hy = prof ? prof.s / 1000 : 0;
        for (const kind of ['closed', 'opening']) {
            const fS = kind === 'closed' ? outS : inS, fW = kind === 'closed' ? 'O' : 'I';
            const stS = steel(slabId, fS, sS), stW = steel(wallId, fW, sW);
            for (const state of ['극한', '극단']) {
                const rs = pickM(slabId, fS, sS, state), rw = pickM(wallId, fW, sW, state);
                const M = Math.max(rs ? rs.Mu : 0, rw ? rw.Mu : 0);
                if (!(M > 1e-3)) continue;
                const src = rs && rs.Mu >= (rw ? rw.Mu : 0) ? rs : rw;
                const phi = state === '극한' ? e.lsd.phi.ult : e.lsd.phi.ext;
                const model = stmModel({ pos: top ? 'top' : 'bottom', kind, tw: tW, ts: tS, hx, hy, cw: stW.cover / 1000, cs: stS.cover / 1000, M, phi });
                // 대각 타이 사용 철근: 닫힘 = 우각부를 감아 도는 외측 주철근 (슬래브·벽체 중 작은 쪽),
                //   열림 = 헌치철근 (없으면 내측 주철근 중 작은 쪽)
                let asTie, asTxt;
                if (kind === 'closed') {
                    asTie = Math.min(stS.As, stW.As);
                    asTxt = `외측 주철근 ${stS.As <= stW.As ? '슬래브' : '벽체'} (${stS.bars && stS.bars.length ? barText(stS.As <= stW.As ? stS : stW) : '-'})`;
                } else {
                    const hcol = hr && hr.haunch && hr.haunch[slabId] && hr.haunch[slabId][left ? 'L' : 'R'];
                    if (prof && hcol && hcol.c1) {
                        const perM = perMeterOf(x, slabId, outS, sS);
                        asTie = barArea(hcol.c1) * perM;
                        asTxt = `헌치철근 ${hcol.c1} × ${f2(perM)} EA/m`;
                    } else {
                        asTie = Math.min(stS.As, stW.As);
                        asTxt = `내측 주철근 ${stS.As <= stW.As ? '슬래브' : '벽체'} (${stS.bars && stS.bars.length ? barText(stS.As <= stW.As ? stS : stW) : '-'})`;
                    }
                }
                let check = null;
                try { check = stmCheck(model, { fck: +e.fck, fy: +e.fy }, { tieD: asTie }); } catch (err) { check = { error: err.message }; }
                const item = { corner: k, title: title[k], kind, state, M, src, model, check, asTie, asTxt };
                // 우측 우각부: 좌측과 형상·모멘트가 같으면 생략 (좌우 대칭)
                const key = `${top ? 'T' : 'B'}|${kind}|${state}`;
                const sg = [tS, tW, hx, hy, model.cw, model.cs, asTie, M].map(v => v.toFixed(4)).join(',');
                if (!left && sig[key] && (() => { const a = sig[key].split(',').map(Number), b = sg.split(',').map(Number); return a.every((v, i) => Math.abs(v - b[i]) <= Math.max(1e-4, Math.abs(v) * 0.005)); })()) continue;
                if (left) sig[key] = sg;
                out.push(item);
            }
        }
    }
    return out;
}

/** 보고서 없이 검토단면 k 의 우각부 STM 검토 (회귀 시험용) */
export function stmCasesFor(p, c, k = 0) {
    const rep = { p, c, d: getDesign(p), opts: {}, figures: [], cache: new Map() };
    return stmCases(rep, ctxFor(rep, k));
}

function chStm(rep, doc, x) {
    const e = rep.d.env, fck = +e.fck, fy = +e.fy;
    if (x.g.kind === 'DOUBLE') { doc.note('2층 암거는 STM 우각부 검토를 지원하지 않습니다.'); return; }
    const list = stmCases(rep, x);
    if (!list.length) { doc.note('단면력 없음: ' + (x.dfError || '우각부 모멘트가 없습니다')); return; }
    doc.h2('설계조건');
    doc.eq(`본체강도 fck = ${fck} MPa,  철근강도 fy = ${fy} MPa`);
    doc.eq(`재료계수 극한한계상태 φc = ${e.lsd.phi.ult.c}, φs = ${e.lsd.phi.ult.s} / 극단상황한계상태 φc = ${e.lsd.phi.ext.c}, φs = ${e.lsd.phi.ext.s}`);
    doc.note('우각부 모멘트를 슬래브 끝·벽체 끝에 우력 F = M / z 로 재하한 8절점 핀 트러스 (Closed: 외측 인장, Opening: 내측 인장). 타이는 철근 도심(피복 c), 압축절점은 a = min(c, (t − c)/4)·φs/φc 깊이, 모델 범위 D = tw + ts + 헌치, 외측 대각 타이 u + v = 0.4D, 내측 대각 스트럿 u + v = 0.9D. 우측 우각부는 좌측과 같으면 생략.');
    const sumRows = [];
    for (const it of list) {
        const { model: m, check: ck } = it;
        const name = `${it.title}우각부 ${it.kind === 'closed' ? 'Closed' : 'Opening'} ${it.state}`;
        doc.h2(name);
        if (!ck || ck.error) { doc.note(`STM 풀이 오류: ${ck ? ck.error : ''}`); continue; }
        const phi = m.phi;
        doc.h3('해석 모델링');
        doc.eq(`M = ${f3(it.M)} kN·m  (${it.src ? `${it.src.member} ${it.src.pos} ${it.src.face}, ${it.src.comb || ''}` : ''})`);
        doc.eq(`슬래브 ts = ${f0(m.ts * 1000)} mm, 벽체 tw = ${f0(m.tw * 1000)} mm, 헌치 ${f0((m.hx || 0) * 1000)} × ${f0((m.hy || 0) * 1000)} mm → D = ${f0(m.D * 1000)} mm`);
        doc.eq(`타이 위치 c = ${f1(m.cs * 1000)} (슬래브) / ${f1(m.cw * 1000)} (벽체) mm,  압축절점 a = min(c, (t − c)/4) × φs/φc = ${f1(m.as * 1000)} / ${f1(m.aw * 1000)} mm`);
        doc.eq(`z = t − c − a : 슬래브 ${f1(m.zs * 1000)} mm, 벽체 ${f1(m.zw * 1000)} mm  →  F = M / z = ${f3(m.Fs)} kN (슬래브 끝), ${f3(m.Fw)} kN (벽체 끝)`);
        doc.fig(stmDrawing(m), `STM 모델 - ${x.name} ${name}`);
        const nodes = [...m.nodes].sort((a, b) => a.no - b.no);
        const half = Math.ceil(nodes.length / 2);
        const nRows = [];
        for (let i = 0; i < half; i++) {
            const a = nodes[i], b = nodes[i + half];
            nRows.push([a.no, num(a.u, 3), num(m.pos === 'top' ? -a.v : a.v, 3), b ? b.no : '', b ? num(b.u, 3) : '', b ? num(m.pos === 'top' ? -b.v : b.v, 3) : '']);
        }
        doc.table([['절점', 'X (m)', 'Z (m)', '절점', 'X (m)', 'Z (m)']], nRows);
        doc.h3(`스트럿/타이 단면력 (ηi = 1.000)`);
        const mem = [...m.members].sort((a, b) => a.no - b.no);
        doc.table([['부재', '절점', '길이 (m)', '부재력 (kN)', '구분']], mem.map(q => [q.no, `${q.ni}-${q.nj}`, num(q.L, 3), num(q.F, 3), q.F > 0 ? '타이' : q.F < 0 ? '스트럿' : '-']));
        doc.h3('인장타이의 강도 검토');
        for (const t of ck.ties) {
            doc.eq(`타이 ${t.m.no} : Ast = Ft / (φs·fy) = ${f3(t.F)}×10³ / (${phi.s.toFixed(2)} × ${fy}) = ${f1(t.req)} mm²`);
            doc.lines([`사용 철근 : ${it.asTxt} = ${f1(t.use)} mm² ${t.ok ? '≥' : '<'} ${f1(t.req)} mm² -------> ${t.ok ? 'O.K' : 'N.G'}`]);
        }
        if (!ck.ties.length) doc.p('대각 타이 인장력 없음');
        doc.h3('스트럿 강도 검토');
        doc.eq(`횡방향 인장 없음 : fcd,max = 0.85 × φc × fck = 0.85 × ${phi.c} × ${fck} = ${f3(ck.fcdStrut.plain)} MPa`);
        doc.eq(`횡방향 인장 (CTT 절점에 닿는 스트럿, ρ < 0.004) : fcd,max = 0.60 × (1 − fck/250) × φc × fck = ${f3(ck.fcdStrut.bottle)} MPa`);
        doc.note('ρ ≥ 0.004 이면 θ ≥ 75°: 0.85, 60° ~ 75°: 0.70, θ < 60°: 0.60 × (1 − fck/250)·φc·fck 이나, 우각부 스트럿을 가로지르는 보강철근은 없는 것으로 본다 (ACulvert 와 같음).');
        doc.table([['부재', 'Fu (kN)', 'α (°)', 'fcd,max (MPa)', 'b (mm)', 'Wreq (mm)', '유효폭 I', '유효폭 J', 'Wprov (mm)', '판정']],
            ck.struts.map(s2 => [s2.m.no, num(s2.Fu, 3), s2.alpha == null ? '-' : num(s2.alpha, 2), num(s2.fcd, 3), 1000, num(s2.wReq, 2), num(s2.m.wI, 0), num(s2.m.wJ, 0), num(s2.wProv, 0), OK(s2.ok)]));
        doc.note('Wreq = Fu / (fcd,max × b). 유효폭: 압축대·내측 대각 스트럿 = 2a, 타이 = 2c, 그 밖의 스트럿은 절점마다 w = w1·cosθ + (w2 / sinφ)·sinθ 의 작은 값.');
        doc.h3('절점영역의 강도 검토');
        doc.eq(`C-C-C : fcd,max = 1.00 × (1 − fck/250) × φc × fck = ${f3(ck.fcdNode.CCC)} MPa (α = 1.1, KDS 24 14 21 4.1.5.4(6))`);
        doc.eq(`C-C-T : fcd,max = 0.85 × (1 − fck/250) × φc × fck = ${f3(ck.fcdNode.CCT)} MPa`);
        doc.eq(`C-T-T : fcd,max = 0.75 × (1 − fck/250) × φc × fck = ${f3(ck.fcdNode.CTT)} MPa`);
        const ndRows = [];
        for (const nd of ck.nodes) nd.rows.forEach((r, i) => ndRows.push([i ? '' : nd.n.no, i ? '' : nd.type, r.m.no, num(r.Fu, 3), num(nd.fcd, 3), nd.alpha.toFixed(1), num(r.wReq, 2), num(r.wProv, 0), OK(r.ok)]));
        doc.table([['절점', '타입', '스트럿', 'Fu (kN)', 'fcd,max', 'α', 'Wreq (mm)', 'Wprov (mm)', '판정']], ndRows);
        const tr = ck.ties.reduce((a, t) => Math.max(a, t.use > 0 ? t.req / t.use : Infinity), 0);
        const sr = ck.struts.reduce((a, s2) => Math.max(a, s2.wProv ? s2.wReq / s2.wProv : 0), 0);
        const nr = ck.nodes.reduce((a, nd) => Math.max(a, ...nd.rows.map(r => (r.wProv ? r.wReq / r.wProv : 0))), 0);
        sumRows.push([`${it.title}`, `${it.kind === 'closed' ? 'Closed' : 'Opening'} ${it.state}`, num(it.M, 3), num(Math.max(m.Fs, m.Fw), 3),
            ck.ties.length ? `${f1(Math.max(...ck.ties.map(t => t.req)))} / ${f1(it.asTie)}` : '-', num(sr, 3), num(nr, 3), OK(ck.ok && tr <= 1 + 1e-9)]);
    }
    doc.h2('STM 우각부 검토 요약');
    doc.table([['위치', '경우', 'M (kN·m)', 'F (kN)', '타이 As,req / As,use (mm²)', '스트럿 Wreq/Wprov', '절점 Wreq/Wprov', '판정']], sumRows);
}

// ── 접속슬래브 ──────────────────────────────────────────────────────

function chApproach(rep, doc) {
    const list = (rep.c.approach && rep.c.approach.list) || [];
    list.forEach((a, i) => {
        doc.h2(`${a.name || `접속슬래브 ${i + 1}`}`);
        let r;
        try { r = approachCheck(rep.p, rep.c, i); } catch (e) { doc.note('접속슬래브 검토 오류: ' + e.message); return; }
        if (!r) { doc.note('배근 입력 없음'); return; }
        if (r.lsd) { approachLsdBlocks(rep, doc, r, i); return; }
        doc.h3('지간 및 하중 산정');
        doc.eq(`접속판 길이(교축방향)의 70% 를 지간으로 하는 단순보 : Lp = 0.7 × ${f3(r.Ltot)} / sin θ (= ${f4(r.ang)}) = ${f3(r.L)} m`);
        doc.eq(`두께 t = ${f0(r.t)} mm, d = ${f1(r.d)} mm, 노면 ~ 접속판 상면 깊이 D = ${f3(r.D)} m`);
        doc.eq(`W1 = ${r.pave.label} ${f3(r.pave.q)}${r.fillT > 0 ? ` + ${f3(r.gFill)} × ${f3(r.fillT)}` : ''} = ${f3(r.W1)} kN/m² (포장·흙), W2 = γc × t = ${f3(r.W2)} kN/m² (자중), Wd = ${f3(r.wD)} kN/m²`);
        doc.eq(`Md = Wd·Lp²/8 = ${f3(r.MD)} kN·m/m`);
        doc.eq(`활하중 (후륜 2개) : i = 15/(40+Lp) ≤ 0.3 → ${f3(r.imp)}, Le = 0.2 + 2D = ${f3(r.Le)} m`);
        doc.eq(`Ps = 2 × ${f1(r.P)} × (1+i) / [3 × Le] = ${f3(r.Ps)} kN/m²`);
        doc.eq(`Ml = Ps·c·(2Lp − c)/8 (c = min(Le, Lp) = ${f3(Math.min(r.Le, r.L))} m, 지간 중앙 재하) = ${f3(r.ML)} kN·m/m`);
        doc.eq(`전단 하중산정위치 : ${r.shPos} (x = ${f3(r.xV)} m) → Vd = Wd·(Lp/2 − x) = ${f3(r.VD)} kN/m, Vl = Ps·c'·(Lp − x − c'/2)/Lp = ${f3(r.VL)} kN/m`);
        doc.eq(`Mu = 1.3Md + 2.15Ml = ${f3(r.Mu)} kN·m/m, Vu = 1.3Vd + 2.15Vl = ${f3(r.Vu)} kN/m, Ms = Md + Ml = ${f3(r.Ms)} kN·m/m`);
        const sh = r.shear;
        doc.h3('단면 검토');
        doc.eq(`전단 : φVc = ${f2(sh.phiVc)} kN, 전단철근 Av = ${f1(sh.Av)} mm²/m @${f0(sh.s)} → φVn = ${f2(sh.phiVn)} kN`);
        if (sh.needMin) doc.eq(`최소전단철근 (Vu > φVc/2) : Av,min = max(0.0625√fck, 0.35)·b·s/fyt = ${f1(sh.AvMin)} mm² → ${sh.okMin ? 'O.K' : 'N.G'}`);
        if (sh.chkGap) doc.eq(`전단철근 간격 s = ${f0(sh.s)} mm ${sh.okS ? '≤' : '>'} s,max = ${f0(sh.sMax)} mm → ${sh.okS ? 'O.K' : 'N.G'}`);
        doc.table([['검토', '발생', '저항', '판정']], [
            ['휨', num(r.Mu, 2), num(r.flex.phiMn, 2), OK(r.flex.ok)],
            ['철근비', f5(r.flex.rho), `${f5(r.flex.rhoMin)} ~ ${f5(r.flex.rhoMax)}`, OK(r.flex.okRho)],
            ['전단', num(r.Vu, 2), num(r.shear.phiVn, 2), OK(r.shear.ok)],
            r.crack && r.crack.method === '간격'
                ? ['균열 (철근간격)', `s = ${f0(r.crack.s)} mm`, `${f1(r.crack.sAllow)} mm`, OK(r.crack.ok)]
                : ['균열', r.crack ? `${f3(r.crack.w)} mm` : '-', r.crack ? `${f3(r.crack.wa)} mm` : '-', r.crack ? OK(r.crack.ok) : '-'],
            ['받침 지압', `${f3(r.bearing.fb)} MPa`, `${f3(r.bearing.fbAllow)} MPa`, OK(r.bearing.ok)],
        ]);
        // 받침부 (브래킷) 설계
        let bk = null;
        try { bk = bracketCheck(rep.p, rep.c, i); } catch (e) { doc.note('브래킷 설계 오류: ' + e.message); }
        if (bk) {
            doc.h3(`받침부 (브래킷) 설계 — ${bk.side === 'L' ? '좌측' : '우측'} 브래킷`);
            for (const l of bk.lines) doc.eq(l);
            doc.table([['검토', '판정']], [
                ['a/d ≤ 1 (브래킷)', OK(bk.ok.ad)], ['외단깊이 ≥ 0.5d', OK(bk.ok.outer)], ['φVn,max ≥ Vu', OK(bk.ok.Vn)],
                ['주인장철근 As', OK(bk.ok.As)], ['폐합스터럽 Ah', OK(bk.ok.Ah)],
            ]);
        }
    });
}

// ── 노출등급 (한계상태설계법, L-7) ─────────────────────────────────

/** 참고문헌 (한계상태설계법) */
function chRefs(rep, doc) {
    if (!isLsd(rep.d)) {
        doc.p('설계방법 : 강도설계법 (단면 휨·전단·축력 검토), 사용하중에 의한 균열 검토');
        doc.table([['번호', '기준', '내용']], [
            [1, '도로교설계기준 (도.설)', '하중·하중조합, 배력철근 (4.7.5.7), 강재 저항계수 (6.5.4.2)'],
            [2, '콘크리트구조기준 (콘.설)', '휨·전단·축력 강도설계, 균열, 수축·온도철근 (5.7.2), 정착·이음'],
            [3, 'KDS 44 90 00', '도로 배수시설 및 암거 설계기준 — 암거 하중·구조해석'],
            [4, 'KDS 17 10 00', '내진설계 일반 — 응답변위법·지반 분류·설계응답스펙트럼'],
            [5, 'KDS 11 50 15', '얕은기초 설계기준 — 직접기초 지지력'],
        ]);
        return;
    }
    doc.table([['번호', '기준', '내용']], [
        [1, 'KDS 24 10 11', '교량 설계 일반사항 (한계상태설계법) — 한계상태·하중수정계수'],
        [2, 'KDS 24 12 11', '교량 설계하중조합 (한계상태설계법) — 하중계수·하중조합'],
        [3, 'KDS 24 12 21', '교량 설계하중 (한계상태설계법) — KL-510 활하중·충격·토압'],
        [4, 'KDS 24 14 21', '콘크리트교 설계기준 (한계상태설계법) — 휨·전단·사용성·노출등급·스트럿-타이 모델'],
        [5, 'KDS 44 90 00', '도로 배수시설 및 암거 설계기준 — 암거 하중·구조해석'],
        [6, 'KDS 17 10 00', '내진설계 일반 — 응답변위법·지반 분류·설계응답스펙트럼'],
        [7, 'KDS 11 50 15', '얕은기초 설계기준 — 직접기초 지지력'],
    ]);
}

/** 한계상태 접속슬래브 — ACulvert 2025 '접속슬래브 좌측부 검토' 형식 */
function approachLsdBlocks(rep, doc, r, i) {
    const m = r.m, ph = r.phi, F = r.F;
    const fy = m.fy, bar = r.r.main.bottom;
    const H = (s) => hText(s, fy);
    doc.h3('1) 지간 및 하중 산정');
    doc.eq(`① 설계조건 : 접속판 길이(교축방향)의 70% 를 지간으로 하는 단순보 — Lp = 0.7 × ${f3(r.Ltot)} / sin θ (= ${f4(r.ang)}) = ${f3(r.L)} m`);
    doc.eq(`W1 = γc × t = ${f3(r.W2)} kN/m² (접속판의 자중, DC)`);
    doc.eq(`W2 = ${r.pave.label} ${f3(r.pave.q)}${r.fillT > 0 ? ` + ${f3(r.gFill)} × ${f3(r.fillT)}` : ''} = ${f3(r.W1)} kN/m² (접속판의 포장·흙, DW)`);
    doc.eq(`② 고정하중 : Vd1 = W1·(Lp/2 − x) = ${f3(r.Vd1)} kN/m, Md1 = W1·Lp²/8 = ${f3(r.Md1)} kN·m,  Vd2 = ${f3(r.Vd2)} kN/m, Md2 = W2·Lp²/8 = ${f3(r.Md2)} kN·m`);
    doc.eq(`③ 활하중 (KL-510, 충격계수 i = ${f2(r.imp)}) : Ps = 2 × ${r.P} × (1 + i) / [3 × (0.2 + 2D)] = 2 × ${r.P} × ${f3(1 + r.imp)} / [3 × (0.2 + 2 × ${f3((r.Le - 0.2) / 2)})] = ${f3(r.Ps)} kN/m²`);
    doc.eq(`Le = min(0.2 + 2D, Lp) = ${f3(Math.min(r.Le, r.L))} m,  Vl = ${f3(r.VL)} kN/m,  Ml = Ps·Le·(2Lp − Le)/8 = ${f3(r.ML)} kN·m  (전단 위치 ${r.shPos}, x = ${f3(r.xV)} m)`);
    doc.eq(`④ 극한한계상태 ST1NB01 = ${f2(F.DC)}DC + ${f2(F.DW)}DW + ${f2(F.LL)}LL, ηi = 1.00 : Vu = ${f3(r.Vu)} kN,  Mu = (${f2(F.DC)} × ${f3(r.Md1)} + ${f2(F.DW)} × ${f3(r.Md2)} + ${f2(F.LL)} × ${f3(r.ML)}) = ${f3(r.Mu)} kN·m`);
    doc.eq(`사용한계상태(검토) SE5NB01 = DC + DW : V = ${f3(r.Vs5)} kN, M = ${f3(r.Ms5)} kN·m,  사용한계상태(판정) SE1NB01 = DC + DW + LL : V = ${f3(r.Vs)} kN, M = ${f3(r.Ms)} kN·m`);
    doc.h3('2) 단면력 검토 (극한한계상태)');
    doc.eq(`fck = ${m.fck} MPa, fy = ${fy} MPa, φc = ${f2(ph.c)}, φs = ${f2(ph.s)}, εcu = ${f4(m.ecu)}, α = ${f2(m.alpha)}, β = ${f2(m.beta)}`);
    doc.table([['B (mm)', 'H (mm)', 'd (mm)', '피복 (mm)', 'Mu (kN·m)', 'Vu (kN)']], [[1000, num(r.t, 0), num(r.d, 1), num(r.t - r.d, 1), num(r.Mu, 3), num(r.Vu, 3)]]);
    const fl = r.flex;
    doc.eq(`필요철근량 : β·φs²·fy²/(α·φc·0.85·fck·b)·As² − φs·fy·d·As + Mu = 0 → As,req = ${isFinite(r.AsReq) ? f3(r.AsReq) : '단면부족'} mm²`);
    doc.eq(`사용철근 : ${H(`${bar.dia} @${bar.ctc}`)} → As = ${f1(r.As)} mm² (사용률 ${isFinite(r.AsReq) ? f3(r.As / r.AsReq) : '-'})`);
    doc.eq(`As,min = min[max(0.25√fck/fy, 1.4/fy)·b·d = ${f1(fl.rhoMin * 1000 * r.d)}, 4/3·As,req = ${isFinite(r.AsReq) ? f1(4 / 3 * r.AsReq) : '-'}] = ${f1(r.AsMin)} mm² ${r.As >= r.AsMin - 1e-6 ? '≤' : '>'} As,use,  As,max = 0.04bd = ${f1(0.04 * 1000 * r.d)} mm²  ∴ ${fl.okRho ? 'O.K' : 'N.G'}`);
    doc.eq(`c = φs·As·fy/(α·φc·0.85·fck·b) = ${f1(fl.c)} mm ${fl.okC ? '≤' : '>'} c_max = (εcu/0.0033 − 0.6)·d = ${f1(fl.cMax)} mm,  εs = ${f4(fl.es)} ${fl.okEs ? '≥' : '<'} εyd = ${f4(fl.eyd)}`);
    doc.eq(`Mr = As·φs·fy·(d − β·c) = ${f3(r.Mr)} kN·m ${fl.ok ? '≥' : '<'} Mu = ${f3(r.Mu)} kN·m  (Ratio ${f3(r.Mr / r.Mu)})`);
    const sh = r.shear;
    doc.eq(`전단 : Vcd = [0.85·φc·k·(ρ·fck)^(1/3) + 0.15fn]·b·d = ${f0(sh.Vcd1)} N (k = ${f3(sh.k)}, ρ = ${f5(sh.rho)}),  Vcd,min = (0.4·φc·fctk + 0.15fn)·b·d = ${f0(sh.VcdMin)} N`);
    doc.eq(sh.needBar
        ? `Vcd = ${f3(sh.phiVc)} kN < Vu = ${f3(r.Vu)} kN → 전단철근 ${sh.Av ? `Vsd = ${f3(sh.Vsd / 1e3)} kN, Vsd,max = ${f3(sh.VsdMax / 1e3)} kN` : '배치 없음'}  ∴ ${sh.ok ? 'O.K' : 'N.G'}`
        : `Vcd = ${f3(sh.phiVc)} kN ≥ Vu = ${f3(r.Vu)} kN  ∴ 전단보강 불필요`);
    const t = r.temp;
    doc.eq(`건조수축 및 온도철근 [KDS 24 14 21 4.6.15] : As ≥ 0.75Ag/fy = 0.75 × ${f0(r.t * 1000)} / ${fy} = ${f1(t.req)} mm² — 수평방향 ${H(`${r.r.horz.top.dia} @${r.r.horz.top.ctc} + ${r.r.horz.bottom.dia} @${r.r.horz.bottom.ctc}`)} = ${f1(t.horz)} mm², 수직방향 ${f1(t.vert)} mm²  ∴ ${t.ok ? 'O.K' : 'N.G'}`);
    const c = r.crack;
    if (c) {
        doc.h3('3) 사용성 검토');
        doc.eq(`설계등급 E : 균열 판정 사용한계상태Ⅰ, 균열폭 검토 사용한계상태Ⅴ, 한계균열폭 ${c.wk} mm`);
        doc.eq(`ft = M/(b·h²/6) = ${f3(r.Ms)} × 10⁶ / (1000 × ${f0(r.t)}² / 6) = ${f3(c.ft)} MPa ${c.cracked ? '≥' : '<'} fctk = ${f3(c.fctk)} MPa → ${c.cracked ? '균열 단면' : '비균열 단면이므로 균열검토 생략하며 응력만 검토'}`);
        if (c.cracked) {
            doc.eq(`fc (사용Ⅰ) = ${f3(c.st1.fc)} ≤ ${f1(c.fcLim1)}, fc (사용Ⅴ) = ${f3(c.st5.fc)} ≤ ${f1(c.fcLim5)}, fs = ${f3(c.st1.fs)} ≤ ${f1(c.fsLim)} MPa`);
            if (c.minAs) doc.eq(`As,min = kc·k·Act·fctm/fy = ${f1(c.minAs.AsMin)} mm² ${c.minAs.ok ? '≤' : '>'} ${f1(r.As)} mm²,  간접 균열 fs,max = ${f0(c.ind.fsMax)} ${c.ind.ok ? '≥' : '<'} fs = ${f1(c.ind.fs)} MPa`);
        } else {
            doc.eq(`n = ${c.n}, c = ${f1(c.st1.c)} mm, I = ${f0(c.st1.I)} mm⁴ → fc = M·c/I = ${f3(c.st1.fc)} MPa ≤ ${f1(c.fcLim1)} (0.60fck),  fs = n·M·(d − c)/I = ${f3(c.st1.fs)} MPa ≤ ${f1(c.fsLim)} (0.80fy)`);
        }
        doc.blocks.push({ t: 'eqk', text: `☞ 사용성 ${c.ok ? 'O.K' : 'N.G'}` });
    }
    doc.table([['검토', '발생', '저항', '판정']], [
        ['휨', num(r.Mu, 3), num(r.Mr, 3), OK(fl.ok)],
        ['철근량', num(r.As, 1), `${f1(r.AsMin)} ~ ${f1(0.04 * 1000 * r.d)}`, OK(fl.okRho)],
        ['전단', num(r.Vu, 3), num(sh.phiVn, 3), OK(sh.ok)],
        ['사용성', c ? `ft ${f3(c.ft)}` : '-', c ? `fctk ${f3(c.fctk)}` : '-', c ? OK(c.ok) : '-'],
        ['수축·온도철근', num(t.req, 1), num(Math.min(t.horz, t.vert), 1), OK(t.ok)],
        ['받침 지압', `${f3(r.bearing.fb)} MPa`, `${f3(r.bearing.fbAllow)} MPa`, OK(r.bearing.ok)],
    ]);
    let bk = null;
    try { bk = bracketCheck(rep.p, rep.c, i); } catch (e) { doc.note('브래킷 설계 오류: ' + e.message); }
    if (bk) {
        doc.h3(`4) 받침부 설계 — ${bk.side === 'L' ? '좌측' : '우측'} 브래킷`);
        doc.eq(`작용하중 : Vu = ${f2(F.DC)} × ${f3(r.W2 * r.L / 2)} + ${f2(F.DW)} × ${f3(r.W1 * r.L / 2)} + ${f2(F.LL)} × ${f3((r.bearing.R - F.DC * r.W2 * r.L / 2 - F.DW * r.W1 * r.L / 2) / F.LL)} = ${f3(r.bearing.R)} kN (지점 반력, x = 0)`);
        doc.note('※ 브래킷은 아직 콘크리트구조설계기준 브래킷 식으로 검토합니다 (ACulvert 는 스트럿-타이 모델).');
        for (const l of bk.lines) doc.eq(l);
        doc.table([['검토', '판정']], [
            ['a/d ≤ 1 (브래킷)', OK(bk.ok.ad)], ['외단깊이 ≥ 0.5d', OK(bk.ok.outer)], ['φVn,max ≥ Vu', OK(bk.ok.Vn)],
            ['주인장철근 As', OK(bk.ok.As)], ['폐합스터럽 Ah', OK(bk.ok.Ah)],
        ]);
    }
}

function chExposure(rep, doc, x) {
    const ex = exposureCheck(rep.p, rep.c, x.bi);
    const R = ex.rows;
    doc.h2('환경 조건에 따른 노출등급 [KDS 24 14 21 표 4.4-2]');
    doc.table([['부재', '부식 (탄산화)', '염화물', '해수 염화물', '동결/융해', '화학적 침투', '결정 노출등급']],
        R.map(r => [r.name, /^EC/.test(r.cls) ? r.cls : '-', /^ED/.test(r.cls) ? r.cls : '-', /^ES/.test(r.cls) ? r.cls : '-', '-', '-', r.cls]));
    doc.note('노출등급은 각 노출등급 중 내구성에 대한 피복규정이 가장 두꺼운 등급으로 적용 (설계조건 ▸ 노출등급).');
    doc.h2('철근의 내구성을 고려한 최소피복두께 tc,min,dur [KDS 24 14 21 표 4.4-4]');
    doc.table([['피복 등급', ...TC_DUR_HEAD.map(t => t[0])]], [['철근', ...TC_DUR_HEAD.map(t => f0(t[1]))], ['프리스트레싱강재', ...TC_DUR_HEAD.map(t => f0(t[2]))]]);
    doc.h2('노출등급에 따른 최소 콘크리트 강도 [KDS 24 14 21 표 4.4-1]');
    doc.table([['부재', '노출등급', '최소 강도 (MPa)', '적용 강도 (MPa)', '판정']], R.map(r => [r.name, r.cls, f0(r.fckMin), f0(r.fck), OK(r.okFck)]));
    doc.h2('콘크리트 최소피복두께 tc,min [KDS 24 14 21 4.4.4.2]');
    doc.table([['부재', '부착 tc,min,b', '환경 tc,min,dur+Δ', 'tc,min', '편차허용 Δdev', '공칭 피복', '설계 피복', '적용 피복', '판정']],
        R.map(r => [r.name, f0(r.bond), f0(r.dur + r.add), f0(r.tcMin), f0(r.dev), f0(r.nominal), f1(r.design), f0(r.applied), OK(r.ok)]));
    doc.note('tc,min = max{tc,min,b; tc,min,dur + Δtc,dur,γ − Δtc,dur,st − Δtc,dur,add; 10 mm}, 공칭피복 = tc,min + Δdev');
    doc.note('설계 피복 = 적용 피복 (주철근 도심) − 주철근 직경/2 − 배력철근 직경 (배력철근을 바깥으로 보는 ACulvert 방식, 안전측). tc,min,b = 주철근 직경.');
    doc.h2('노출 환경에 따라 요구되는 최소 설계등급 [KDS 24 14 21 표 4.2-1]');
    doc.table([['노출 환경', '포스트텐션', '프리텐션', '비부착 프리스트레싱', '철근콘크리트']], [
        ['건조 또는 영구적 수중 환경 (EC1)', 'D', 'D', 'E', 'E'],
        ['부식성 환경 (EC2, EC3, EC4)', 'C', 'C', 'E', 'E'],
        ['고부식성 환경 (ED1~3, ES1~3)', 'C', 'B', 'E', 'E'],
    ]);
    doc.h2('설계등급에 따른 사용 한계값 [KDS 24 14 21 표 4.2-2]');
    doc.table([['설계등급', '영(0)응력 한계상태', '균열폭 한계상태', '표면 한계 균열폭 (mm)']], Object.entries(GRADE_LIMIT).map(([k, v]) => [k, v.zero, v.crack, v.wk == null ? '-' : f1(v.wk)]));
    doc.h2('균열폭 검토를 위한 설계등급 및 표면 한계 균열폭');
    doc.table([['부재', '설계등급', '영(0)응력 한계상태', '균열폭 한계상태', '표면 한계 균열폭 (mm)']], R.map(r => [r.name, r.grade, r.zero, r.crack, r.wk == null ? '-' : f1(r.wk)]));
}

const BUILDERS = { forces: chForcesLsd, refs: chRefs, stm: chStm, exposure: chExposure, summary: chSummary, joint: chJoint, approach: chApproach, design: chDesign, section: chSection, loads: chLoads, combos: chCombos, analysis: chAnalysis, members: chMembers, service: chService, buoy: chBuoy, found: chFound, horz: chHorz, girder: chGirder };

// ── 메인 ─────────────────────────────────────────────────────────────

export function buildReport(p, c, opts = {}) {
    const o = { cover: true, toc: true, figures: true, loadFigures: true, figWidth: 560, ...opts };
    const ch = getChecks(p, c);
    const checks = (o.checks && o.checks.length ? o.checks : [0]).filter(k => k >= 0 && k < ch.rows.length);
    if (!checks.length) checks.push(0);
    const sel = (o.chapters && o.chapters.length ? CHAPTERS.filter(x => o.chapters.includes(x.id)) : CHAPTERS).filter(x => (x.id !== 'girder' || hasColumns(c)) && (x.id !== 'approach' || hasApproach(c)) && (!x.lsdOnly || isLsd(getDesign(p))));
    const rep = { p, c, d: getDesign(p), opts: o, figures: [], cache: new Map(), g0cells: 0 };
    try { rep.g0cells = sectionGeom(c, 0).cells.length; } catch { rep.g0cells = 0; }
    const chapters = [];
    sel.forEach((meta, i) => {
        const chap = { id: meta.id, no: i + 1, title: meta.title, subs: [], blocks: [] };
        const doc = new Doc(rep, chap);
        const run = (fn) => { try { fn(); } catch (e) { doc.note(`[${meta.title}] 출력 오류: ${e.message}`); console.error(e); } };
        if (!meta.perCheck) run(() => BUILDERS[meta.id](rep, doc, ctxFor(rep, checks[0])));
        else for (const k of checks) {
            const x = ctxFor(rep, k);
            if (checks.length > 1) doc.blocks.push({ t: 'h2', text: `[${x.name}]` });
            run(() => BUILDERS[meta.id](rep, doc, x));
        }
        chap.blocks = hBlocks(doc.blocks, fyOfCat(p, meta.id === 'approach' ? '접속슬래브' : ''));
        chapters.push(chap);
    });
    const info = p.info || {};
    const title = `${c.name || '암거'} 구조계산서`;
    const checkNames = checks.map(k => ctxFor(rep, k).name);
    const report = {
        title, project: info.projectName || '', checks, checkNames,
        toc: chapters.map(x => ({ id: x.id, no: x.no, title: x.title, subs: x.subs })),
        chapters, figures: rep.figures,
        summary: summarize(rep, checks),
    };
    report.html = reportHtml(report, o);
    return report;
}

/** 철근 직경 출력 표기 (fy ≥ 400 → H16 …): 문장·표 칸·그림 글자 */
export function hBlocks(blocks, fy) {
    if (!(fy >= 400)) return blocks;
    const cell = (v) => (typeof v === 'string' ? hText(v, fy) : v && typeof v === 'object' && typeof v.v === 'string' ? { ...v, v: hText(v.v, fy) } : v);
    for (const b of blocks) {
        if (typeof b.text === 'string') b.text = hText(b.text, fy);
        if (b.t === 'table') { b.head = (b.head || []).map(r => r.map(cell)); b.rows = (b.rows || []).map(r => (Array.isArray(r) ? r.map(cell) : r)); }
        if (b.t === 'fig' && b.drawing && Array.isArray(b.drawing.entities)) for (const e of b.drawing.entities) if (e.type === 'text' && e.layer !== 'MARK') e.str = hText(e.str, fy);
    }
    return blocks;
}

function summarize(rep, checks) {
    const out = [];
    for (const k of checks) {
        const x = rep.cache.get(k);
        if (!x || !x.memberRes) continue;
        for (const r of x.memberRes) out.push({ check: x.name, member: r.member, pos: r.pos, face: r.face, Mu: r.Mu, phiMn: r.phiMn, okM: r.okM, okRho: r.okRhoMin && r.okRhoMax, okV: r.shear ? r.shear.ok : null, okCrack: r.cr ? r.cr.ok : null });
    }
    return out;
}

// ── HTML ─────────────────────────────────────────────────────────────

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function cellHtml(cell, tag = 'td') {
    if (cell == null) return `<${tag}></${tag}>`;
    if (typeof cell === 'object') {
        const cls = cell.cls ? ` class="${cell.cls}"` : '';
        const span = (cell.cs ? ` colspan="${cell.cs}"` : '') + (cell.rs ? ` rowspan="${cell.rs}"` : '');
        return `<${tag}${cls}${span}>${esc(cell.v)}</${tag}>`;
    }
    if (typeof cell === 'number') return `<${tag} class="num">${esc(fx(cell))}</${tag}>`;
    return `<${tag}>${esc(cell)}</${tag}>`;
}

function markOkNg(text) {
    return esc(text).replace(/(O\.K\s*!?)/g, '<span class="ok">$1</span>').replace(/(N\.G\s*!?)/g, '<span class="ng">$1</span>');
}

export function blocksHtml(blocks, chap, figWidth = 560) {
    const out = [];
    for (const b of blocks) {
        switch (b.t) {
            case 'h2': out.push(`<h3 class="rep-h2">${esc(b.text)}</h3>`); break;
            case 'h3': out.push(`<h4 class="rep-h3" style="margin:8px 0 2px;font-size:12px">${esc(b.text)}</h4>`); break;
            case 'p': out.push(`<p style="margin:3px 0">${markOkNg(b.text)}</p>`); break;
            case 'eq': out.push(`<div class="eq">${markOkNg(b.text)}</div>`); break;
            case 'eqk': out.push(`<div class="eq" style="font-weight:bold">${markOkNg(b.text)}</div>`); break;
            case 'note': out.push(`<div style="color:#555;font-size:11px;margin:2px 0">${esc(b.text)}</div>`); break;
            case 'table':
                out.push('<table>' + (b.head || []).map(r => '<tr>' + r.map(c => cellHtml(c, 'th')).join('') + '</tr>').join('') +
                    b.rows.map(r => '<tr>' + r.map(c => cellHtml(c)).join('') + '</tr>').join('') + '</table>');
                break;
            case 'fig':
                out.push(`<figure style="margin:6px 0 10px;text-align:center;page-break-inside:avoid" data-fig="${b.no}">${drawingToSvg(b.drawing, { width: figWidth, maxHeight: 520, title: b.title })}<figcaption style="font-size:11px">[그림 ${b.no}] ${esc(b.title)}</figcaption></figure>`);
                break;
        }
    }
    return out.join('\n');
}

export function chapterHtml(chap, figWidth) {
    return `<section data-chapter="${chap.id}"><h2>${chap.no}. ${esc(chap.title)}</h2>\n${blocksHtml(chap.blocks, chap, figWidth)}</section>`;
}

export function reportHtml(report, o = {}) {
    const parts = [];
    if (o.cover !== false) {
        parts.push(`<div class="rep-cover" style="text-align:center;padding:40px 0 30px;page-break-after:always"><h1 style="border:none;font-size:24px">${esc(report.project)}</h1><h1 style="font-size:22px">${esc(report.title)}</h1><p>${esc(report.checkNames.join(', '))}</p></div>`);
    }
    if (o.toc !== false) {
        parts.push('<h2>목 차</h2><ol style="margin:4px 0 12px 18px;padding:0">' + report.toc.map(t => `<li>${esc(t.title)}${t.subs.length ? `<span style="color:#666;font-size:11px"> — ${esc(t.subs.slice(0, 6).join(', '))}${t.subs.length > 6 ? ' …' : ''}</span>` : ''}</li>`).join('') + '</ol>');
    }
    for (const chap of report.chapters) parts.push(chapterHtml(chap, o.figWidth));
    return `<div class="report">${parts.join('\n')}</div>`;
}

/** 인쇄용 독립 HTML 문서 (새 창) */
export function reportDocument(report, css = '') {
    const base = `body{margin:0;background:#fff}
.report{background:#fff;color:#000;font:12px/1.6 'Malgun Gothic','Dotum',sans-serif;padding:16px 22px;max-width:900px}
.report h1{font-size:18px;border-bottom:2px solid #000;margin:4px 0 10px}
.report h2{font-size:15px;margin:16px 0 6px;border-left:4px solid #2f5fa7;padding-left:6px}
.report h3{font-size:13px;margin:10px 0 4px}
.report table{border-collapse:collapse;margin:4px 0 8px}
.report th,.report td{border:1px solid #888;padding:2px 6px}
.report th{background:#e8eef7}
.report td.num{text-align:right}
.report .ok{color:#070;font-weight:bold}
.report .ng{color:#c00;font-weight:bold}
.report .eq{font-family:'Cambria Math','Times New Roman',serif;padding-left:14px}
@media print{section{page-break-before:always}.report{max-width:none}}`;
    return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(report.title)}</title><style>${base}${css}</style></head><body>${report.html}</body></html>`;
}

// ── Excel (SpreadsheetML 2003) ──────────────────────────────────────

const xesc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

function sheetName(s, used) {
    let n = String(s).replace(/[\[\]:*?/\\]/g, ' ').slice(0, 31).trim() || 'Sheet';
    let k = 2;
    const base = n;
    while (used.has(n)) n = (base.slice(0, 28) + ' ' + k++).slice(0, 31);
    used.add(n);
    return n;
}

function xcell(v, style, opts = {}) {
    const st = style ? ` ss:StyleID="${style}"` : '';
    const idx = opts.index ? ` ss:Index="${opts.index}"` : '';
    const mg = opts.across ? ` ss:MergeAcross="${opts.across}"` : '';
    return `<Cell${idx}${st}${mg}><Data ss:Type="String">${xesc(v)}</Data></Cell>`;
}

function cellText(c) {
    if (c == null) return '';
    if (typeof c === 'object') return c.v;
    if (typeof c === 'number') return fx(c);
    return c;
}

function cellStyle(c) {
    if (c && typeof c === 'object') return c.cls === 'ok' ? 'ok' : c.cls === 'ng' ? 'ng' : c.cls === 'num' ? 'num' : 'td';
    if (typeof c === 'number') return 'num';
    return 'td';
}

export function reportToExcelXml(report) {
    const used = new Set();
    const sheets = [];
    const okStyle = (t) => (/N\.G/.test(t) ? 'ngText' : /O\.K/.test(t) ? 'okText' : 'eq');
    for (const chap of report.chapters) {
        const rows = [];
        rows.push(`<Row ss:Height="20">${xcell(`${chap.no}. ${chap.title}`, 'h1')}</Row>`);
        rows.push('<Row/>');
        let maxCols = 1;
        for (const b of chap.blocks) {
            switch (b.t) {
                case 'h2': rows.push(`<Row>${xcell(b.text, 'h2')}</Row>`); break;
                case 'h3': rows.push(`<Row>${xcell(b.text, 'h3', { index: 2 })}</Row>`); break;
                case 'p': rows.push(`<Row>${xcell(b.text, okStyle(b.text), { index: 2 })}</Row>`); break;
                case 'eq': case 'eqk': rows.push(`<Row>${xcell(b.text, okStyle(b.text), { index: 3 })}</Row>`); break;
                case 'note': rows.push(`<Row>${xcell(b.text, 'note', { index: 2 })}</Row>`); break;
                case 'fig': rows.push(`<Row>${xcell(`[그림 ${b.no}] ${b.title}  (삽입도면 DXF 참조)`, 'note', { index: 3 })}</Row>`); break;
                case 'table': {
                    for (const r of b.head || []) {
                        maxCols = Math.max(maxCols, r.length + 2);
                        rows.push(`<Row>${r.map((c, i) => xcell(cellText(c), 'th', i === 0 ? { index: 3 } : {})).join('')}</Row>`);
                    }
                    for (const r of b.rows) {
                        maxCols = Math.max(maxCols, r.length + 2);
                        rows.push(`<Row>${r.map((c, i) => xcell(cellText(c), cellStyle(c), i === 0 ? { index: 3 } : {})).join('')}</Row>`);
                    }
                    rows.push('<Row/>');
                    break;
                }
            }
        }
        const cols = '<Column ss:Width="18"/><Column ss:Width="18"/>' + Array.from({ length: Math.max(1, maxCols - 2) }, () => '<Column ss:Width="78"/>').join('');
        sheets.push(`<Worksheet ss:Name="${xesc(sheetName(`${chap.no}.${chap.title}`, used))}"><Table>${cols}${rows.join('')}</Table><WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><PageSetup><Layout x:Orientation="Portrait"/></PageSetup><FitToPage/><Print><FitWidth>1</FitWidth><FitHeight>0</FitHeight><PaperSizeIndex>9</PaperSizeIndex></Print></WorksheetOptions></Worksheet>`);
    }
    const font = 'ss:FontName="맑은 고딕" x:CharSet="129"';
    const border = '<Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/></Borders>';
    const styles = `<Styles>
<Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Vertical="Center"/><Font ${font} ss:Size="10"/></Style>
<Style ss:ID="h1"><Font ${font} ss:Size="14" ss:Bold="1"/></Style>
<Style ss:ID="h2"><Font ${font} ss:Size="11" ss:Bold="1" ss:Color="#1F3F7F"/></Style>
<Style ss:ID="h3"><Font ${font} ss:Size="10" ss:Bold="1"/></Style>
<Style ss:ID="eq"><Font ss:FontName="Times New Roman" ss:Size="10"/></Style>
<Style ss:ID="okText"><Font ${font} ss:Size="10" ss:Bold="1" ss:Color="#007700"/></Style>
<Style ss:ID="ngText"><Font ${font} ss:Size="10" ss:Bold="1" ss:Color="#CC0000"/></Style>
<Style ss:ID="note"><Font ${font} ss:Size="9" ss:Color="#555555"/></Style>
<Style ss:ID="th"><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:WrapText="1"/>${border}<Font ${font} ss:Size="9" ss:Bold="1"/><Interior ss:Color="#E8EEF7" ss:Pattern="Solid"/></Style>
<Style ss:ID="td">${border}<Font ${font} ss:Size="9"/></Style>
<Style ss:ID="num"><Alignment ss:Horizontal="Right"/>${border}<Font ${font} ss:Size="9"/></Style>
<Style ss:ID="ok"><Alignment ss:Horizontal="Center"/>${border}<Font ${font} ss:Size="9" ss:Bold="1" ss:Color="#007700"/></Style>
<Style ss:ID="ng"><Alignment ss:Horizontal="Center"/>${border}<Font ${font} ss:Size="9" ss:Bold="1" ss:Color="#CC0000"/></Style>
</Styles>`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet" xmlns:html="http://www.w3.org/TR/REC-html40">
<DocumentProperties xmlns="urn:schemas-microsoft-com:office:office"><Title>${xesc(report.title)}</Title></DocumentProperties>
${styles}
${sheets.join('\n')}
</Workbook>`;
}

// ── Excel (.xlsx) : 표지·목차·상시/지진 시트 분리·그림 삽입 ─────────────

/** 지진시 절(h2) 판정: '지진' 이 들어가고 '상시' 와 함께 쓴 비교 절은 아니다 */
const isEqSection = (t) => /지진/.test(t) && !/상시|평상/.test(t);

/** 장 → 시트 단위 [{ name, blocks }]. 상시·지진시 절이 섞인 장은 (상시)/(지진시) 두 시트로 나눈다 */
export function reportSheetParts(chap) {
    const secs = [];
    let cur = { eq: false, blocks: [] };
    for (const b of chap.blocks) {
        if (b.t === 'h2') { secs.push(cur); cur = { eq: isEqSection(b.text), blocks: [b] }; } else cur.blocks.push(b);
    }
    secs.push(cur);
    const nEq = secs.filter(x => x.eq).length, nN = secs.filter(x => !x.eq && x.blocks.length).length;
    if (!nEq || !nN) return [{ name: `${chap.no}.${chap.title}`, title: `${chap.no}. ${chap.title}`, blocks: chap.blocks }];
    return [
        { name: `${chap.no}.${chap.title}(상시)`, title: `${chap.no}. ${chap.title} (상시)`, blocks: secs.filter(x => !x.eq).flatMap(x => x.blocks) },
        { name: `${chap.no}.${chap.title}(지진시)`, title: `${chap.no}. ${chap.title} (지진시)`, blocks: secs.filter(x => x.eq).flatMap(x => x.blocks) },
    ];
}

/**
 * 계산서 → .xlsx (Uint8Array). opts.raster: async (drawing) => { png: Uint8Array, w, h } | null — 그림을 PNG 로 넣는다
 * (없거나 null 이면 그림 자리에 제목만). opts.figWidth: 그림 폭 px (기본 620)
 */
export async function reportToXlsx(report, opts = {}) {
    const used = new Set();
    const figW = opts.figWidth || 620;
    const okS = (t) => (/N\.G/.test(t) ? 'ngText' : /O\.K/.test(t) ? 'okText' : 'eq');
    const cS = (c) => (c && typeof c === 'object' ? (c.cls === 'ok' ? 'ok' : c.cls === 'ng' ? 'ng' : c.cls === 'num' ? 'num' : 'td') : typeof c === 'number' ? 'num' : 'td');
    const parts = report.chapters.flatMap(ch => reportSheetParts(ch).map(x => ({ ...x, ch })));
    for (const x of parts) x.sheet = uniqueSheetName(x.name, used);
    const coverName = uniqueSheetName('표지', used), tocName = uniqueSheetName('목차', used);
    // 표지
    const cover = { name: coverName, cols: [4, 14, 14, 14, 14, 14, 14], rows: [] };
    for (let i = 0; i < 10; i++) cover.rows.push([]);
    if (report.project) cover.rows.push({ height: 24, cells: [{ v: report.project, s: 'coverSub', col: 2, across: 5 }] }, []);
    cover.rows.push({ height: 40, cells: [{ v: report.title, s: 'cover', col: 2, across: 5 }] }, []);
    if ((report.checkNames || []).length) cover.rows.push({ cells: [{ v: `검토 위치 : ${report.checkNames.join(', ')}`, s: 'coverSub', col: 2, across: 5 }] });
    // 목차 (하이퍼링크)
    const toc = { name: tocName, cols: [4, 8, 48, 22], rows: [[{ v: '목    차', s: 'h1', col: 2 }], []], links: [] };
    for (const x of parts) {
        const r = toc.rows.length;
        toc.rows.push([{ v: x.title, s: 'link', col: 2, across: 1 }, { v: x.sheet, s: 'note', col: 4 }]);
        toc.links.push({ ref: cellRef(r, 1), sheet: x.sheet, text: x.title });
        for (const sub of x.blocks.filter(b => b.t === 'h2').map(b => b.text)) toc.rows.push([{ v: sub, s: 'note', col: 3 }]);
    }
    const sheets = [cover, toc];
    for (const x of parts) {
        const rows = [[{ v: x.title, s: 'h1' }], []];
        const images = [];
        let maxCols = 1;
        for (const b of x.blocks) {
            switch (b.t) {
                case 'h2': rows.push([{ v: b.text, s: 'h2' }]); break;
                case 'h3': rows.push([{ v: b.text, s: 'h3', col: 2 }]); break;
                case 'p': rows.push([{ v: b.text, s: okS(b.text), col: 2 }]); break;
                case 'eq': case 'eqk': rows.push([{ v: b.text, s: okS(b.text), col: 3 }]); break;
                case 'note': rows.push([{ v: b.text, s: 'note', col: 2 }]); break;
                case 'fig': {
                    let im = null;
                    if (opts.raster && b.drawing) { try { im = await opts.raster(b.drawing); } catch { im = null; } }
                    if (im && im.png && im.w > 0 && im.h > 0) {
                        const w = Math.min(figW, im.w), h = Math.round(im.h * w / im.w);
                        images.push({ png: im.png, row: rows.length, col: 2, w, h });
                        for (let k = Math.ceil(h / 20); k > 0; k--) rows.push([]);
                    }
                    rows.push([{ v: `[그림 ${b.no}] ${b.title}`, s: 'note', col: 3 }]);
                    break;
                }
                case 'table': {
                    for (const r of b.head || []) { maxCols = Math.max(maxCols, r.length + 2); rows.push(r.map((c, i) => ({ v: cellText(c), s: 'th', ...(i === 0 ? { col: 3 } : {}) }))); }
                    for (const r of b.rows) { maxCols = Math.max(maxCols, r.length + 2); rows.push(r.map((c, i) => ({ v: cellText(c), s: cS(c), ...(i === 0 ? { col: 3 } : {}) }))); }
                    rows.push([]);
                    break;
                }
            }
        }
        sheets.push({ name: x.sheet, cols: [3, 3, ...Array.from({ length: Math.max(1, maxCols - 2) }, () => 14)], rows, images });
    }
    return buildXlsx({ title: report.title, sheets });
}

// ── 출력 화면 미리보기 그림 (장별 대표 그림, 계산서 전체를 만들지 않고) ──────

export function chapterFigure(p, c, k = 0, chapterId = 'section') {
    const cond = checkCondition(p, c, k, 'calc');
    const sec = () => sectionDrawing(p, c, cond.bi, { sta: cond.sta });
    if (!['loads', 'combos', 'analysis'].includes(chapterId)) return sec();
    const df = designForces(p, c, k);
    const r = df.r;
    if (chapterId === 'loads') {
        const cs = r.cases.find(x => x.lc && !x.eq) || r.cases[0];
        if (!cs) return sec();
        const d = newFrameDrawing(r.model);
        drawOutline(d, r.model);
        drawModel(d, r.model, { restraint: false });
        drawLoadCase(d, r.model, cs.lc, toSolverLoad(r.model, cs.lc));
        const bb = d.bbox();
        if (bb) d.text((bb.minX + bb.maxX) / 2, bb.maxY + d.textHeight * 1.5, `하중재하도 - ${cs.name} (${cs.key})`, { color: COLOR.YELLOW, h: d.textHeight * 1.1 });
        return d;
    }
    const list = r.combos.filter(cb => cb.kind === 'factored' && cb.res);
    if (!list.length) return sec();
    const d = envDrawing(r.model, list, 'M', 'BMD - 계수하중 (MAX/MIN)');
    return d;
}

// ── 삽도 → 하나의 Drawing (DXF) ─────────────────────────────────────

export function reportFiguresDrawing(report, opts = {}) {
    const figs = (report.figures || []).filter(f => !opts.chapter || f.chapter === opts.chapter);
    const out = new Drawing({ textHeight: 250 });
    if (!figs.length) return out;
    const cell = 20000;     // 한 칸 (mm, 축척 맞춤)
    const perRow = opts.perRow || 4;
    figs.forEach((f, i) => {
        const bb = f.drawing.bbox();
        if (!bb) return;
        const s = (cell * 0.85) / Math.max(bb.w, bb.h, 1);
        const cx = (i % perRow) * cell, cy = -Math.floor(i / perRow) * cell * 1.1;
        out.merge(f.drawing, cx - bb.minX * s + (cell * 0.85 - bb.w * s) / 2, cy - bb.minY * s + (cell * 0.85 - bb.h * s) / 2, s);
        out.text(cx + cell * 0.425, cy - cell * 0.06, `[그림 ${f.no}] ${f.title}`, { color: 7, h: cell * 0.025, layer: 'FIG_TITLE' });
    });
    return out;
}

export default buildReport;
