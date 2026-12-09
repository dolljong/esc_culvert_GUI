// sheets.js - 도면출력 시트 생성 (매뉴얼 m3 1장 "도면출력", 4장 시트 구성)
//
// listSheets(p, opts) → [{ ci, culvert, category:'일반도'|'구조도'|'기타구조도', items:[{ no:'001', title, key, ci, category, number, build:() => Drawing }] }]
//   · 번호(no)는 프로젝트 전체에서 001 부터 연속. number = 도면번호 첫머리 문자 + no.
//   · build() 는 용지 mm (A1 841×594) 좌표의 Drawing 을 만든다: 도각(표제란) + 축척별로 배치한 도면(Drawing.merge).
//     반환 Drawing 에 sheetScale (대표 축척), sheetSize ({w,h}) 를 붙인다 (DXF 실척 출력용).
//   · 각 도면(뷰)은 try/catch 로 감싸 데이터/모듈이 없으면 건너뛴다.
//
// 시트 구성 (일반암거, 3 BLOCK 예):
//   일반도     001 일반암거 일반도(1)  평면도 · 종단면도 · 표준단면도 · 시공이음/신축이음/기둥/난간벽/차수벽 상세 · 노트
//              002 일반암거 일반도(2)  옹벽 평면도 · 날개벽 일반도 · 접속슬래브 상세 · 토공 상세
//   구조도     BLOCKn 구조도 (1) 주철근 조립도 (Cycle 별) · 일반단면도 · BMD/SFD(해석 결과가 있을 때) · 노트
//                          (2) 평면 배근도 (상부/하부(/중간) 슬래브) · 표준단면도
//                          (3) 수평철근 · 전단철근 배근도
//                          (4~) 철근상세 + 철근재료표 (테이블당 데이타수 마다 한 장) (직경별 소계·총계 포함)
//              BLOCKn 기둥부 구조도 (1~) 기둥 단면 · 거더 단면 · 철근상세 · 재료표 (기둥이 있을 때)
//   기타구조도 시점부(좌)-일체식 / 시점부(우)-옹벽식(1)(2) … · 접속슬래브 배근도(n)
//
// 설정: project.output.drawing = { general:{…}, culverts:{ [ci]: { gen, struct, wing, approach } } }
//   drawingSettings(p, ci) 가 기본값과 병합해 돌려준다. 항목 정의(설정 창 트리/표)는 SETTINGS_UI.

import { Drawing, COLOR, fmtLen, fmtNum } from '../cad/drawing.js';
import { drawSheetFrame, defaultTitleFields, scaleFieldText } from '../draw/titleBlock.js';
import { drawTable, drawNoteBox, drawViewTitle } from '../draw/tableDraw.js';
import { blocks, jointStations, sectionOf } from '../core/model.js';
import { sectionGeom, haunchSize } from './sectionGeom.js';
import { getDesign } from './design.js';
import { getQuantityOptions } from './quantity.js';
import { foundRowOfBlock } from './foundType.js';
import { getHorizontal } from './alignment.js';
import { drawSection } from '../draw/sectionDraw.js';
import { drawCulvertPlan, drawCenterLine, drawProfile } from '../draw/planDraw.js';
import { drawBars, drawBarMarks, drawSpliceTicks, drawDots, drawForceDiagram, drawHaunchBars, drawCornerBars, BAR_COLOR, OTHER_COLOR } from '../draw/rebarDraw.js';
import { groupShapes, drawBarShapeGroup } from '../draw/barShapes.js';
import { drawWingsPlan, drawWallPlan, drawIntegralElevation, drawIntegralSection, drawWallSection, drawWallElevation, drawDrainDetail } from '../draw/wingDraw.js';
import { mainBarLayout, syncMarks, getSettings, cyclesOf, zonesOf, getRebarCommon, materials, normDia, DIAS, barD, hText, fyOfCat } from './rebar.js';
import { horzLayout, horzMarks } from './rebarHorz.js';
import { shearLayout } from './shearBars.js';
import { scheduleRows } from './barSchedule.js';
import { columnWalls, getBeamCol, columnBars, girderBars, girderMembers } from './beamCol.js';
import { installedWings, wingBlock, wingPlan, integralElevation, wallSection, defaultWallRow, WING_NAMES } from './wingGeom.js';
import { getWingRebar, wingCoverOf, zonePositions, wingBars, haunchBarLine, bodyWallPlan, horzBarPlan, wingPlanView, wallMarks } from './wingRebar.js';
import { getApproach, approachPlan, approachSection, dowelVertical } from './approachGeom.js';
import { hasApproach, getApproachRebar, approachDims, bracketBars, approachLayout } from './approachRebar.js';
import { getParapet, parapetSide, parapetApplicable } from './parapetGeom.js';
import { normalizeCross, crossCells, crossShapes, segLengths } from './crossGeom.js';
import { loadFrame, memberForces } from './rebarForces.js';
import { blockFrame, zoneSin, planCounts } from './rebarPlan.js';
import { cipBlockData, cipPileOf, pileList, cipLevels, cipTies } from './cipBars.js';
import { footing, pileBlock } from './pileFound.js';

// 화면 모듈에만 있는 그리기 함수 (없으면 해당 도면 생략)
const SCR = {};
for (const [k, path] of [['plan', '../screens/rebarPlan.js'], ['cjoint', '../screens/cjoint.js'], ['approach', '../screens/approach.js'], ['earth', '../screens/earthwork.js']]) {
    try { SCR[k] = await import(path); } catch (e) { SCR[k] = null; }
}
try { loadFrame(); } catch { /* 해석 모듈 없음 */ }

export const CATEGORIES = ['일반도', '구조도', '기타구조도'];
export const SCALES = [1, 2, 5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 80, 100, 120, 125, 150, 200, 250, 300, 400, 500, 600, 750, 800, 1000, 1200, 1500, 2000, 2500, 3000, 4000, 5000];
export const EL_FORMATS = ['EL. ', 'EL.:', 'EL.='];
const BODY_CATS = ['암거본체', '암거기타', '암거상세부'];
const PAPER_TH = 2.5;          // 기본 문자 높이 (용지 mm)

// ── 설정 ──────────────────────────────────────────────────────────────

export function defaultGeneralSettings() {
    return {
        tableShadow: false, titleShadow: false, noBlock: false,
        fixScale: true,            // 설정 축척 고정: 도곽에 넘쳐도 뷰 축척을 키우지 않는다 (P3-8)
        titleTh: 5,                // 뷰 제목 글자 높이 (용지 mm). ACulvert 는 7 (축척 글자 5)
        el: 'EL. ', fc: '콘크리트 강도',
        dgk: 'KHCBLKA1-A.dgk', xref: '', prefix: '', size: 'A1',
        serial: '전체',             // 도면 연번: '전체' | '암거별' | '분류별' (암거 안에서 일반도·구조도·기타구조도 따로)
        fields: defaultTitleFields(),
    };
}

export function defaultCulvertDrawing() {
    return {
        gen: {
            show: {
                section: true, plan: true, profile: true, expTop: true, expBottom: true, expWall: true, cjoint: true, column: true,
                rail: true, cut: true, wingStart: true, wingEnd: true, wingPlan: true, wingSection: true, wingDrain: true, gutter: true, note: true,
                approach: true, earth: true, bracket: true,
            },
            page: 'all', blockN: 1, onePage: false, fillLine: true, fillDim: false, groundInfo: true,
            scales: { base: 100, cjoint: 20, rail: 20, cut: 20, column: 20, wingSection: 100, wingDrain: 20, gutter: 30, approach: 50, expJoint: 20, bracket: 30 },
        },
        struct: {
            show: {
                genSection: true, c1: true, c2: true, c3: true, c4: true, barLen: true, altLap: false, rail: true, bracket: true, cut: true, anti: true,
                median: true, bmd: true, sfd: true, note: true,
                planSection: true, planTop: true, planBottom: true, planMid: true, wallL: true, wallR: true, wallIn: true, planToMid: true, planDim: true,
                horz: true, shear: true, shapes: true, table: true, summary: true, pile: true,
            },
            planMode: 'split', page: 'block', unitM: true, acuLayout: false,
            colLayout: true,        // 구조도 (1) 열 묶음 배치: 일반도·BMD·SFD / 주철근 조립도(세로) / 상세 (P3-12)
            scales: { base: 50, main: 50, std: 50, genSection: 100, bmd: 100, sfd: 100, rail: 30, cut: 30, bracket: 30, anti: 30, median: 30, plan: 50, horz: 50, shear: 50, column: 20, pile: 50, pileSec: 20 },
            barGap: 800, rowsPerTable: 40,
        },
        wing: {
            show: {
                back: true, front: true, secA: true, secB: true, rail: true, shapes: true, table: true, secBFront: true,
                wBack: true, wFront: true, wStart: true, wEnd: true, fTop: true, fBottom: true, mainS: true, mainE: true, wKey: true, wShapes: true, wTable: true,
            },
            tableMode: 'all', scales: { base: 50, key: 20 }, acuForm: false, barGap: 1000, rowsPerTable: 70,
        },
        approach: {
            show: { plan: true, secA: true, secB: true, bracket: true, dowel: true, shapes: true, table: true },
            scales: { base: 50, bracket: 30, dowel: 30 }, barGap: 800, rowsPerTable: 40,
            acuForm: false,     // ACulvert 형식: 뷰 제목 '측 면 도 / 단 면 도 / 브래킷 상세도', 브래킷·다웰바 재료표 따로
        },
    };
}

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }
export function deepMerge(base, over) {
    if (!isObj(over)) return base;
    const out = Array.isArray(base) ? base.slice() : { ...base };
    for (const [k, v] of Object.entries(over)) {
        if (isObj(v) && isObj(base[k])) out[k] = deepMerge(base[k], v);
        else if (v !== undefined) out[k] = v;
    }
    return out;
}

/** 저장값 + 기본값 → { general, gen, struct, wing, approach } */
export function drawingSettings(p, ci = 0) {
    const o = (p && p.output && p.output.drawing) || {};
    const general = deepMerge(defaultGeneralSettings(), o.general || {});
    const cs = deepMerge(defaultCulvertDrawing(), (o.culverts && o.culverts[ci]) || {});
    return { general, ...cs };
}

/** 설정 창 정의 (탭 → 왼쪽 트리 / 오른쪽 표). key 는 탭 객체 기준 경로 */
export const SETTINGS_UI = {
    general: {
        title: '도면 일반', perCulvert: false,
        tree: [
            { group: '도면 출력', items: [['check', 'tableShadow', '테이블 테두리 입체 표현'], ['check', 'titleShadow', '중제목 박스 입체 표현'], ['check', 'noBlock', 'HCAD Block 사용 안함'], ['check', 'fixScale', '설정 축척 고정 (넘쳐도 축척을 키우지 않음)']] },
            { group: 'Elevation 표기 방법', items: [['radio', 'el', 'EL. 15.000', 'EL. '], ['radio', 'el', 'EL.:15.000', 'EL.:'], ['radio', 'el', 'EL.=15.000', 'EL.=']] },
            { group: '콘크리트강도 표기 방법', items: [['radio', 'fc', '콘크리트 강도', '콘크리트 강도'], ['radio', 'fc', '굵은 골재 최대치수', '굵은 골재 최대치수']] },
        ],
        grids: [
            { head: ['설정 항목', '설정 값'], rows: [['dgk', '도각 파일', 'text'], ['xref', '외부 참조 도각 파일', 'text'], ['prefix', '도면 번호 첫 머리 문자', 'text'], ['serial', '도면 연번', 'select', ['전체', '암거별', '분류별']], ['titleTh', '뷰 제목 글자 높이 (mm)', 'number'], ['size', '용지 크기', 'select', ['A1', 'A2', 'A3']]] },
            { head: ['설정 항목', '설정 값'], prefix: 'fields', rows: null },     // TITLE_FIELD_ROWS
        ],
    },
    gen: {
        title: '일반도', perCulvert: true,
        tree: [
            {
                group: '도면 출력', items: [
                    ['check', 'show.section', '표준단면도'], ['check', 'show.plan', '평면도'], ['check', 'show.profile', '종단면도'],
                    ['check', 'show.expTop', '신축이음 상부상세'], ['check', 'show.expBottom', '신축이음 하부상세'], ['check', 'show.expWall', '신축이음 벽체상세'],
                    ['check', 'show.cjoint', '시공이음 상세'], ['check', 'show.column', '기둥 단면상세'], ['check', 'show.rail', '난간벽 상세'], ['check', 'show.cut', '차수벽 상세'], ['check', 'show.bracket', '브래킷 상세'],
                    ['check', 'show.wingStart', '날개벽 시점 정면도'], ['check', 'show.wingEnd', '날개벽 종점 정면도'], ['check', 'show.wingPlan', '날개벽 평면도'],
                    ['check', 'show.wingSection', '날개벽 단면도'], ['check', 'show.wingDrain', '날개벽 배수상세도'], ['check', 'show.gutter', '측구 · 측구2 상세'],
                    ['check', 'show.approach', '접속슬래브 상세'], ['check', 'show.earth', '토공 상세'], ['check', 'show.note', 'Note'],
                ],
            },
            { group: '출력 옵션-페이지', items: [['radio', 'page', '전체 출력', 'all'], ['radio', 'page', 'BLOCK별로 출력', 'block']] },
            { group: '출력 옵션', items: [['check', 'onePage', '일반도 도면 한장에 출력'], ['check', 'fillLine', '옹벽단면도 성토라인 표시'], ['check', 'fillDim', '옹벽단면도 성토라인 치수'], ['check', 'groundInfo', '종단면도 지반정보 표시']] },
        ],
        grids: [
            { head: ['설정항목', '스케일'], scale: true, rows: [['scales.base', '기본스케일'], ['scales.cjoint', '시공이음 상세'], ['scales.expJoint', '신축이음 상세'], ['scales.rail', '난간벽 상세'], ['scales.cut', '차수벽 상세'], ['scales.column', '기둥 단면상세'], ['scales.wingSection', '날개벽 단면'], ['scales.wingDrain', '날개벽 배수파이프상세'], ['scales.gutter', '측구2 상세'], ['scales.approach', '접속슬래브 상세'], ['scales.bracket', '브래킷 상세']] },
            { head: ['설정항목', '설정값'], rows: [['blockN', '출력 BLOCK수', 'number']] },
        ],
    },
    struct: {
        title: '구조도', perCulvert: true,
        tree: [
            {
                group: '주철근 조립도', items: [
                    ['check', 'show.genSection', '일반단면도'], ['check', 'show.c1', '주철근조립도 1CYCLE'], ['check', 'show.c2', '주철근조립도 2CYCLE'],
                    ['check', 'show.c3', '주철근조립도 3CYCLE'], ['check', 'show.c4', '주철근조립도 4CYCLE'], ['check', 'show.barLen', '주철근 조립도 철근 길이표현'],
                    ['check', 'show.altLap', '1Cycle 이음길이를 교대로 표현'], ['check', 'show.rail', '난간벽상세'], ['check', 'show.bracket', '브래킷 상세'],
                    ['check', 'show.cut', '차수벽 상세'], ['check', 'show.anti', '부상방지저판 상세'], ['check', 'show.median', '중분대 상세'],
                    ['check', 'show.bmd', 'BMD'], ['check', 'show.sfd', 'SFD'], ['check', 'show.note', '노트사항'],
                ],
            },
            {
                group: '평면 배근도', items: [
                    ['check', 'show.planSection', '표준단면도'], ['check', 'show.planTop', '상부슬래브'], ['check', 'show.planBottom', '하부슬래브'], ['check', 'show.planMid', '중간슬래브'],
                    ['check', 'show.wallL', '좌측벽체'], ['check', 'show.wallR', '우측벽체'], ['check', 'show.wallIn', '내측벽체'],
                    ['check', 'show.planToMid', '평면배근도 출력시 블럭 중앙까지 표현'], ['check', 'show.planDim', '슬래브평면도 하단부 주철근Dim 표시'],
                    ['radio', 'planMode', '상,하면(내,외측) 분리표현', 'split'], ['radio', 'planMode', '상,하면(내,외측) 전체표현', 'all'],
                ],
            },
            { group: '수평/전단 철근', items: [['check', 'show.horz', '수평철근 배근도'], ['check', 'show.shear', '전단철근 배근도'], ['check', 'show.pile', '말뚝 배치도 · 현장타설말뚝 배근도']] },
            { group: '철근재료표', items: [['check', 'show.shapes', '철근상세'], ['check', 'show.table', '철근재료표'], ['check', 'show.summary', '재료표 총계']] },
            { group: '출력옵션-페이지', items: [['radio', 'page', 'BLOCK별 출력', 'block'], ['radio', 'page', '동일 BLOCK 통합 출력', 'merge'], ['check', 'acuLayout', 'ACulvert 구성 (BMD·SFD·난간벽·노트는 첫 BLOCK 만, 수평·전단 시트 생략, 표준단면도는 (1), 뷰 제목·BLOCK1 표기)']] },
            { group: '출력옵션', items: [['check', 'unitM', '재료표 길이 m 단위 출력'], ['check', 'colLayout', '구조도 (1) 열 배치 (일반도·BMD·SFD / 주철근 조립도 세로 / 상세)']] },
        ],
        grids: [
            { head: ['설정항목', '스케일'], scale: true, rows: [['scales.base', '기본스케일'], ['scales.main', '주철근 조립도'], ['scales.std', '표준 단면도'], ['scales.genSection', '일반단면도'], ['scales.plan', '평면 배근도'], ['scales.horz', '수평철근 배근도'], ['scales.shear', '전단철근 배근도'], ['scales.bmd', 'BMD'], ['scales.sfd', 'SFD'], ['scales.rail', '난간벽상세'], ['scales.cut', '차수벽상세'], ['scales.bracket', '브래킷상세'], ['scales.anti', '부상방지저판상세'], ['scales.median', '중분대 상세'], ['scales.column', '기둥/거더 단면'], ['scales.pile', '말뚝 측면도'], ['scales.pileSec', '말뚝 단면']] },
            { head: ['설정항목', '설정값'], rows: [['barGap', '철근제원간격', 'number'], ['rowsPerTable', '테이블당 데이타수', 'number']] },
        ],
    },
    wing: {
        title: '날개벽배근도', perCulvert: true,
        tree: [
            {
                group: '도면 출력', items: [
                    ['check', 'show.back', '배면 (일체식)'], ['check', 'show.front', '전면 (일체식)'], ['check', 'show.secA', '단면 A-A (일체식)'], ['check', 'show.secB', '단면 B-B (일체식)'],
                    ['check', 'show.rail', '난간벽상세 (일체식)'], ['check', 'show.shapes', '철근상세 (일체식)'], ['check', 'show.table', '철근재료표 (일체식)'], ['check', 'show.secBFront', '단면B-B정면도 (일체식)'],
                    ['check', 'show.wBack', '벽체배면 (옹벽식)'], ['check', 'show.wFront', '벽체전면 (옹벽식)'], ['check', 'show.wStart', '시점단면도 (옹벽식)'], ['check', 'show.wEnd', '종점단면도 (옹벽식)'],
                    ['check', 'show.fTop', '저판상면 (옹벽식)'], ['check', 'show.fBottom', '저판하면 (옹벽식)'], ['check', 'show.mainS', '주철근 조립도 시점측(옹벽식)'], ['check', 'show.mainE', '주철근 조립도 종점측(옹벽식)'], ['check', 'show.wKey', '활동방지벽 상세 (옹벽식)'],
                    ['check', 'show.wShapes', '철근상세 (옹벽식)'], ['check', 'show.wTable', '철근재료표 (옹벽식)'],
                ],
            },
            { group: '철근재료표 표현방법', items: [['radio', 'tableMode', '전체로 출력', 'all'], ['radio', 'tableMode', '주철근,기타철근 구분출력', 'split']] },
            { group: '출력 형식', items: [['check', 'acuForm', 'ACulvert 형식 (옹벽식 뷰 제목 단면도 (A-A)/(B-B), 저 판 상 면)']] },
        ],
        grids: [{ head: ['설정항목', '설정값'], rows: [['scales.base', '기본스케일', 'scale'], ['barGap', '철근제원간격', 'number'], ['rowsPerTable', '테이블당 데이타수', 'number']] }],
    },
    approach: {
        title: '접속슬래브', perCulvert: true,
        tree: [{ group: '도면 출력', items: [['check', 'show.plan', '평면도'], ['check', 'show.secA', '단면A-A'], ['check', 'show.secB', '단면B-B'], ['check', 'show.bracket', '브래킷 상세'], ['check', 'show.dowel', '다우웰바 상세'], ['check', 'show.shapes', '철근상세'], ['check', 'show.table', '철근재료표']] }, { group: '출력 형식', items: [['check', 'acuForm', 'ACulvert 형식 (뷰 제목, 브래킷·다웰바 재료표 따로)']] }],
        grids: [{ head: ['설정항목', '설정값'], rows: [['scales.base', '기본 스케일', 'scale'], ['scales.bracket', '브라켓 상세', 'scale'], ['scales.dowel', '다우웰바 상세', 'scale'], ['barGap', '철근제원 간격', 'number'], ['rowsPerTable', '테이블당 데이타수', 'number']] }],
    },
};

// ── 공용 그리기 도구 ─────────────────────────────────────────────────

const vd = (scale, th = PAPER_TH) => new Drawing({ textHeight: th * scale });
const nextScale = (s) => SCALES.find(v => v > s + 1e-9) || s * 1.5;
const n0 = (v) => (v != null && v !== '' && isFinite(+v) ? +v : 0);

/** 도면 회전 (deg, 원점 기준) — 엔티티를 직접 바꾼다 */
export function rotateDrawing(d, deg) {
    if (!deg) return d;
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const R = (x, y) => [x * c - y * s, x * s + y * c];
    const normRot = (r) => { let v = ((r % 360) + 360) % 360; if (v > 90 && v <= 270) v -= 180; if (v > 180) v -= 360; return v; };
    for (const e of d.entities) {
        switch (e.type) {
            case 'line': [e.x1, e.y1] = R(e.x1, e.y1); [e.x2, e.y2] = R(e.x2, e.y2); break;
            case 'pline': case 'hatch': e.pts = e.pts.map(p => R(p[0], p[1])); break;
            case 'circle': [e.cx, e.cy] = R(e.cx, e.cy); break;
            case 'arc': [e.cx, e.cy] = R(e.cx, e.cy); e.a0 += deg; e.a1 += deg; break;
            case 'text': [e.x, e.y] = R(e.x, e.y); e.rot = normRot((e.rot || 0) + deg); break;
        }
    }
    return d;
}

/** 출력용 사본: 변수명(노랑, 클릭용)·선택 강조 제거, 문자 높이 보정 */
function forSheet(d, scale, opts = {}) {
    const out = new Drawing({ textHeight: d.textHeight });
    const drop = new Set(opts.dropText || []);
    for (const e of d.entities) {
        if (e.layer === 'VAR' || e.layer === 'SEL' || (e.field && e.type === 'text' && e.color === 2)) continue;
        if (e.type === 'text' && drop.has(e.str)) continue;
        if (e.type === 'hatch' && e.pattern === 'solid') continue;
        const c = { ...e };
        delete c.field; delete c.tip;
        out.entities.push(c);
    }
    // 문자 높이: 용지에서 너무 작거나 크면 보정 (기호 원 포함)
    const hs = out.entities.filter(e => e.type === 'text').map(e => e.h).sort((a, b) => a - b);
    if (hs.length) {
        const med = hs[Math.floor(hs.length / 2)] / scale;
        const target = opts.th || PAPER_TH;
        if (med < target * 0.7 || med > target * 1.6) {
            const f = Math.max(0.35, Math.min(4, target / med));
            for (const e of out.entities) {
                if (e.type === 'text') e.h *= f;
                else if (e.type === 'circle' && e.layer === 'MARK') e.r *= f;
            }
        }
    }
    return out;
}

/** 뷰 정의: { d, scale, title, fixed (용지 단위 표 등, 축척 고정), scaleText, dropText } */
function view(d, scale, title, extra = {}) {
    if (!d || !d.entities || !d.entities.length) return null;
    return { d, scale, title, ...extra };
}

function safe(label, fn) {
    try { return fn(); } catch (e) { console.warn(`[sheets] ${label} 생략:`, e && e.message ? e.message : e); return null; }
}

// 뷰 제목 글자 높이·공간 (용지 mm) — 도면 일반 설정 titleTh (시트를 만들 때 useTitle 로 맞춘다)
let TITLE_TH = 5, TITLE_H = 15;
function useTitle(G) {
    const v = +(G && G.titleTh);
    TITLE_TH = v >= 2 && v <= 12 ? v : 5;
    TITLE_H = TITLE_TH * 3;
}

function measure(v) {
    if (!v._bb) {
        v._src = v.fixed ? v.d : forSheet(v.d, v.scale, v);
        v._bb = v._src.bbox();
    }
    const bb = v._bb;
    if (!bb) return { w: 0, h: 0 };
    return { w: bb.w / v.scale, h: bb.h / v.scale + (v.title ? TITLE_H : 0) };
}

/** rows(선반) / cols(세로 쌓기) 배치 시도. 반환: [{v, x, yTop, w, h}] | null */
function tryLayout(items, area, gap, mode) {
    const out = [];
    if (mode === 'rows') {
        const rows = [];
        let cur = [], w = 0;
        for (const it of items) {
            if (it.w > area.w + 1e-6) return null;
            if (cur.length && w + gap + it.w > area.w) { rows.push(cur); cur = []; w = 0; }
            w += (cur.length ? gap : 0) + it.w;
            cur.push(it);
        }
        if (cur.length) rows.push(cur);
        const hs = rows.map(r => Math.max(...r.map(i => i.h)));
        const tot = hs.reduce((a, b) => a + b, 0);
        if (tot + gap * (rows.length - 1) > area.h + 1e-6) return null;
        const gy = Math.min(40, (area.h - tot) / Math.max(1, rows.length + 1));
        let y = area.y + area.h - gy * 0.6;
        rows.forEach((r, ri) => {
            const sw = r.reduce((a, i) => a + i.w, 0);
            const gx = Math.min(60, (area.w - sw) / (r.length + 1));
            let x = area.x + gx;
            for (const it of r) { out.push({ ...it, x, yTop: y }); x += it.w + gx; }
            y -= hs[ri] + gy;
        });
        return out;
    }
    const cols = [];
    let cur = [], h = 0;
    for (const it of items) {
        if (it.h > area.h + 1e-6) return null;
        if (cur.length && h + gap + it.h > area.h) { cols.push(cur); cur = []; h = 0; }
        h += (cur.length ? gap : 0) + it.h;
        cur.push(it);
    }
    if (cur.length) cols.push(cur);
    const ws = cols.map(c => Math.max(...c.map(i => i.w)));
    const tot = ws.reduce((a, b) => a + b, 0);
    if (tot + gap * (cols.length - 1) > area.w + 1e-6) return null;
    const gx = Math.min(60, (area.w - tot) / (cols.length + 1));
    let x = area.x + gx;
    cols.forEach((c, ci) => {
        const sh = c.reduce((a, i) => a + i.h, 0);
        const gy = Math.min(30, (area.h - sh) / (c.length + 1));
        let y = area.y + area.h - gy;
        for (const it of c) { out.push({ ...it, x: x + (ws[ci] - it.w) / 2, yTop: y }); y -= it.h + gy; }
        x += ws[ci] + gx;
    });
    return out;
}

/**
 * 열 묶음 배치 (ACulvert 구조도 (1): 왼쪽 일반도·BMD·SFD / 가운데 주철근 조립도 / 오른쪽 상세).
 * 뷰의 col (0, 1, 2 …) 이 같은 것끼리 위에서 아래로 쌓고, 높이가 넘치면 그 묶음을 옆 열로 이어 놓는다.
 * 반환: [{v, x, yTop, w, h}] | null (폭이 넘치면 null → 선반 배치로)
 */
function tryLayoutGroups(items, area, gap) {
    const keys = [...new Set(items.map(i => i.v.col ?? 0))].sort((a, b) => a - b);
    const cols = [];
    for (const k of keys) {
        let cur = [], h = 0;
        for (const it of items.filter(i => (i.v.col ?? 0) === k)) {
            if (it.h > area.h + 1e-6 || it.w > area.w + 1e-6) return null;
            if (cur.length && h + gap + it.h > area.h) { cols.push(cur); cur = []; h = 0; }
            h += (cur.length ? gap : 0) + it.h;
            cur.push(it);
        }
        if (cur.length) cols.push(cur);
    }
    const ws = cols.map(c => Math.max(...c.map(i => i.w)));
    const tot = ws.reduce((a, b) => a + b, 0);
    if (tot + gap * (cols.length - 1) > area.w + 1e-6) return null;
    const gx = Math.min(80, (area.w - tot) / (cols.length + 1));
    const out = [];
    let x = area.x + gx;
    cols.forEach((c, ci) => {
        const sh = c.reduce((a, i) => a + i.h, 0);
        const gy = Math.min(45, (area.h - sh) / (c.length + 1));
        let y = area.y + area.h - gy * 0.6;
        for (const it of c) { out.push({ ...it, x: x + (ws[ci] - it.w) / 2, yTop: y }); y -= it.h + gy; }
        x += ws[ci] + gx;
    });
    return out;
}

/** 뷰들을 영역에 배치 (넘치면 축척을 한 단계씩 키운다) 하고 시트에 합친다 */
/**
 * 도면 편집 (P4-6): 시트별 뷰 이동·노트. project.output.drawing.edits[`${ci}|${시트 제목}`] =
 *   { moves: { [뷰 키]: [dx, dy] }, notes: [{ text, x, y, h }] }   (용지 mm, y 는 위쪽 +. 뷰 키 = 뷰 제목, 같은 제목이 여럿이면 '제목#2' …)
 */
export function sheetEditKey(ci, title) { return `${ci}|${title}`; }
export function getSheetEdit(p, ci, title) {
    const e = p && p.output && p.output.drawing && p.output.drawing.edits && p.output.drawing.edits[sheetEditKey(ci, title)];
    return { moves: { ...((e && e.moves) || {}) }, notes: [...((e && e.notes) || [])] };
}

function packViews(sheet, area, views, G, moves = null) {
    views = views.filter(v => v && v.d && v.d.entities.length);
    if (!views.length) return [];
    const gap = 10;
    let placed = null;
    for (let iter = 0; iter < 16 && !placed; iter++) {
        const items = views.map(v => ({ v, ...measure(v) })).filter(i => i.w > 0);
        placed = (items.some(i => i.v.col != null) ? tryLayoutGroups(items, area, gap) : null) || tryLayout(items, area, gap, 'rows') || tryLayout(items, area, gap, 'cols');
        if (placed) break;
        const scalable = G && G.fixScale !== false ? [] : views.filter(v => !v.fixed);
        if (!scalable.length) break;
        // 가장 큰 축척 비율로 넘치는 만큼 키운다
        for (const v of scalable) { v.scale = nextScale(v.scale); v._bb = null; }
    }
    if (!placed) {
        // 그래도 넘치면 겹치지 않게 아래로 이어 배치 (영역 밖으로 나갈 수 있음)
        const items = views.map(v => ({ v, ...measure(v) }));
        let x = area.x, y = area.y + area.h, rowH = 0;
        placed = [];
        for (const it of items) {
            if (x > area.x && x + it.w > area.x + area.w) { x = area.x; y -= rowH + gap; rowH = 0; }
            placed.push({ ...it, x, yTop: y });
            x += it.w + gap; rowH = Math.max(rowH, it.h);
        }
        placed.overflow = true;
    }
    const seen = new Map();
    for (const it of placed) {
        const v = it.v;
        const bb = v._bb;
        if (!bb) continue;
        // 뷰 키 (편집용) 와 사용자 이동
        const base = v.title || '(제목 없음)';
        const nth = (seen.get(base) || 0) + 1;
        seen.set(base, nth);
        it.key = nth > 1 ? `${base}#${nth}` : base;
        const mv = moves && moves[it.key];
        if (mv) { it.x += n0(mv[0]); it.yTop += n0(mv[1]); }
        const s = 1 / v.scale;
        const top = it.yTop - (v.title ? TITLE_H : 0);
        sheet.merge(v._src, it.x - bb.minX * s, top - bb.maxY * s, s);
        if (v.title) drawViewTitle(sheet, it.x + it.w / 2, top + 1.5, v.title, v.fixed ? (v.scaleText || '') : (v.scaleText || `S=1:${v.scale}`), { box: true, shadow: G.titleShadow, th: TITLE_TH });
    }
    return placed;
}

function finalize(d, G) {
    const fmt = EL_FORMATS.includes(G.el) ? G.el : 'EL. ';
    for (const e of d.entities) {
        if (e.type !== 'text') continue;
        const m = /^EL\.\s?[:=]?\s?(-?[\d,]+(?:\.\d+)?)$/.exec(e.str);
        if (m) e.str = fmt + m[1];
        else if (/^EL\. /.test(e.str) && fmt !== 'EL. ') e.str = e.str.replace(/^EL\. /, fmt);
    }
    return d;
}

function today() {
    const t = new Date();
    return `${String(t.getFullYear()).slice(2)}/${String(t.getMonth() + 1).padStart(2, '0')}/${String(t.getDate()).padStart(2, '0')}`;
}

/** 시트 대표 축척: 축척별 뷰 용지 면적 합이 가장 큰 축척 (같으면 작은 축척) */
export function sheetRepScale(placed) {
    const area = new Map();
    for (const it of placed || []) {
        if (!it.v || it.v.fixed) continue;
        area.set(it.v.scale, (area.get(it.v.scale) || 0) + (it.w || 0) * (it.h || 0));
    }
    let best = 0, bestA = -1;
    for (const [s, a] of area) if (a > bestA + 1e-6 || (Math.abs(a - bestA) <= 1e-6 && s > best)) { best = s; bestA = a; }
    return best;
}

/** 시트 하나 구성 */
function composeSheet(p, c, S, meta, views) {
    const G = S.general;
    useTitle(G);
    const d = new Drawing({ textHeight: PAPER_TH });
    const info = p.info || {};
    const vs = views.filter(Boolean);
    const scales = [...new Set(vs.filter(v => !v.fixed).map(v => v.scale))].sort((a, b) => a - b);
    const fr = drawSheetFrame(d, {
        size: G.size, title: meta.title, projectName: info.projectName, client: info.client, designer: info.designer, contractor: info.contractor,
        site: info.siteName, name1: c.name, number: meta.number, date: today(), fields: G.fields, dgk: G.dgk,
        fileName: meta.fileName || '', scaleText: '',
    });
    const ed = getSheetEdit(p, (p.culverts || []).indexOf(c), meta.title);
    const placed = packViews(d, fr.area, vs, G, ed.moves);
    for (const nt of ed.notes) {
        const lines = String(nt.text || '').split('\n');
        const hh = n0(nt.h) || 3;
        lines.forEach((ln, i) => { if (ln) d.text(n0(nt.x), n0(nt.y) - i * hh * 1.6, ln, { color: COLOR.GREEN, h: hh, align: 'left', valign: 'top', layer: 'NOTE' }); });
    }
    d.views = placed.map(it => ({ key: it.key, title: it.v.title || '', x: it.x, y: it.yTop, w: it.w, h: it.h }));
    const rep = sheetRepScale(placed);
    // 축척 칸 (표제란) 다시 쓰기: 시트 대표 축척 하나 (용지 면적이 가장 큰 뷰들의 축척, ACulvert 도곽 ×축척)
    const sc = rep ? `S=1:${rep}` : 'NONE';
    if (!scaleFieldText(G.fields)) {
        // drawSheetFrame 은 scaleText 가 비면 칸을 비워둔다 → 축척 칸 위치에 직접 기입
        const P = fr.W, X0 = 15, sx = (P - 30) / 811;
        d.text(X0 + 504 * sx, 10 + 28 / 6, sc, { color: 6, layer: 'FRAME-TEXT', h: 2.4, valign: 'middle' });
    }
    if (!vs.length) d.text(fr.area.x + fr.area.w / 2, fr.area.y + fr.area.h / 2, '출력할 도면 객체가 없습니다 (도면 환경 설정 확인)', { color: 8, h: 6, valign: 'middle', layer: 'TEXT' });
    finalize(d, G);
    d.sheetScale = rep || scales[0] || 1;
    d.overflow = !!placed.overflow;
    if (d.overflow) console.warn(`[sheets] ${meta.title}: 뷰가 도곽을 넘칩니다 (설정 축척 고정)`);
    d.sheetSize = { w: fr.W, h: fr.H };
    d.title = meta.title;
    return d;
}

// ── 일반도 뷰 ────────────────────────────────────────────────────────

function planView(p, c, Sg) {
    const s = Sg.scales.base;
    const d = vd(s);
    drawCenterLine(d, p, c, 6);
    drawCulvertPlan(d, p, c, { dims: true });
    if (Sg.show.wingPlan) safe('날개벽 평면', () => drawWingsPlan(d, p, c, { names: false }));
    if (hasApproach(c)) safe('접속슬래브 평면', () => getApproach(c).list.forEach((a) => {
        const pl = approachPlan(p, c, a);
        d.pline(pl.poly, { color: COLOR.CYAN, layer: 'APPROACH', closed: true });
        d.pline(pl.inner, { color: COLOR.GREEN, dash: 'hidden', layer: 'HIDDEN' });
        approachPlanAnnot(d, p, c, a, pl);
    }));
    // 암거 축을 수평으로
    const st = jointStations(c);
    const h = getHorizontal(p.alignment);
    const q = h.pointAt((st[0] + st[st.length - 1]) / 2);
    rotateDrawing(d, -(q.th * 180 / Math.PI));
    return view(d, s, '평 면 도');
}

/** 일반도 평면: 접속슬래브 재료·두께·경사·다웰바·사각 표기 (P3-4) */
function approachPlanAnnot(d, p, c, a, pl) {
    const th = d.textHeight;
    const env = getDesign(p).env || {};
    const fck = +env.fckApproach || +env.fck;
    const h = getHorizontal(p.alignment);
    const rot = h.pointAt((pl.staS + pl.staE) / 2).th * 180 / Math.PI;
    const st = { color: COLOR.GREEN, h: th * 0.8, rot, layer: 'TEXT' };
    const [cx, cy] = pl.center;
    const nrm = (rot + 90) * Math.PI / 180;
    const at = (k) => [cx + Math.cos(nrm) * th * k, cy + Math.sin(nrm) * th * k];
    const t1 = +a.H1 || 0, t2 = +a.H2 || 0;
    d.text(...at(1.2), `접속슬래브 (${a.side || '좌측'})`, { ...st, h: th });
    d.text(...at(0), `fck = ${fck} MPa, t = ${t1 === t2 || !t2 ? t1 : `${t2}~${t1}`}`, st);
    d.text(...at(-1.2), `S = ${(+a.S || 0).toFixed(3)} %`, st);
    const dw = a.dowel || {};
    if (dw.dia) {
        const mid = pl.inner[Math.floor(pl.inner.length / 2)];
        const side = a.side === '우측' ? 1 : -1;
        const q = [mid[0] - Math.cos(nrm) * th * 0.8 * side, mid[1] - Math.sin(nrm) * th * 0.8 * side];
        d.text(q[0], q[1], `DOWEL BAR ${dw.dia} CTC ${dw.ctc || ''}`, { ...st, h: th * 0.7 });
    }
    for (const [e, pt] of [[a.s, pl.inner[0]], [a.e, pl.inner[pl.inner.length - 1]]]) {
        const ang = +(e && e.ang) || 90;
        if (Math.abs(ang - 90) > 1e-6) d.text(pt[0], pt[1] + th * 0.5, `θ = ${ang}°`, { ...st, h: th * 0.7 });
    }
}

/** 종단면도에 넣을 접속슬래브 범위 (측점·암거 하면 기준 높이 mm) */
function approachProfileBands(p, c) {
    if (!hasApproach(c)) return [];
    const g = sectionGeom(c, 0);
    const out = [];
    for (const a of getApproach(c).list) {
        const pl = approachPlan(p, c, a), sc = approachSection(c, a, g);
        const s0 = Math.min(pl.staS, pl.staE), s1 = Math.max(pl.staS, pl.staE);
        if (out.some(b => Math.abs(b.s0 - s0) < 1e-6 && Math.abs(b.s1 - s1) < 1e-6)) continue;
        const top = Math.max(sc.topNear, sc.topFar), bot = Math.min(sc.topNear - (+a.H2 || +a.H1 || 0), sc.topFar - (+a.H1 || 0));
        out.push({ s0, s1, top, bot });
    }
    return out;
}

function profileView(p, c, Sg) {
    const s = Sg.scales.base;
    const d = vd(s);
    drawProfile(d, p, c, { ground: !!Sg.groundInfo, approaches: safe('접속슬래브 종단', () => approachProfileBands(p, c)) || [] });
    return view(d, s, '종 단 면 도');
}

function sectionView(p, c, bi, s, title, opts = {}) {
    const d = vd(s);
    const b = blocks(c)[bi] || { sta0: c.startSta };
    const { annot, ...dopt } = opts;
    drawSection(d, c, bi, { alignment: p.alignment, alignName: p.alignment.name, sta: b.sta0, names: false, ...dopt });
    if (annot) safe('단면 재료 표기', () => sectionAnnot(d, p, c, bi));
    return view(d, s, title);
}

/** 일반도 표준단면도 재료·부재 표기 (ACulvert 일반도: 구체 fck, 버림 fck, 잡석채움 H, 헌치 치수) */
function sectionAnnot(d, p, c, bi) {
    const g = sectionGeom(c, bi);
    const env = getDesign(p).env;
    const th = d.textHeight;
    const st = { color: COLOR.GREEN, layer: 'TEXT' };
    const fmt = (v) => (Math.round(+v * 10) / 10).toString();
    // 구체: 상부(또는 하부) 슬래브 왼쪽 위 → 바깥 왼쪽으로
    const yS = g.kind === 'U' ? g.LT / 2 : g.Htot - (g.UT || 0) / 2;
    const xS = (g.WL || 0) + Math.min(800, (g.cells[0] ? g.cells[0].B : 1000) * 0.3);
    d.leader([[xS, yS], [xS - th * 2, g.Htot + th * 3], [-th * 4, g.Htot + th * 3]], `구체 콘크리트 fck = ${fmt(env.fck)} MPa`, st);
    // 버림콘크리트
    if (g.lean) {
        const xL = g.baseX0 - g.lean.w * 0.5;
        const yL = -g.lean.t / 2;
        d.leader([[xL, yL], [xL - th * 2, -g.lean.t - th * 3], [xL - th * 6, -g.lean.t - th * 3]], `버림콘크리트 fck = ${fmt(env.fckLean || 15)} MPa`, st);
    }
    // 잡석채움 (기초 형식이 잡석기초)
    let fr = null;
    try { fr = foundRowOfBlock(c, bi); } catch { fr = null; }
    if (fr && /잡석/.test(fr.type || '') && n0(fr.rubble) > 0) {
        const xR = g.baseX1 + (g.lean ? g.lean.w : 0) * 0.5;
        const y0 = -(g.lean ? g.lean.t : 0);
        d.leader([[xR, y0 - n0(fr.rubble) / 2], [xR + th * 2, y0 - n0(fr.rubble) - th * 2], [xR + th * 6, y0 - n0(fr.rubble) - th * 2]], `잡석채움 H=${Math.round(n0(fr.rubble))}mm`, st);
    }
    // 헌치 (첫 련 왼쪽 위/아래)
    const cell = g.cells && g.cells[0];
    const hs = cell && ((g.sec.haunch || [])[0] || {});
    if (cell && hs) {
        const tag = (k, x, y, dx, dy) => {
            const z = haunchSize(hs[k]);
            if (!(z.s > 0 && z.w > 0)) return;
            const px = x + dx * z.s / 3, py = y + dy * z.w / 3;
            d.leader([[px, py], [px + dx * th * 2.5, py + dy * th * 2.5], [px + dx * th * 5, py + dy * th * 2.5]], `헌치 ${Math.round(z.s)}X${Math.round(z.w)}`, st);
        };
        tag('UL', cell.x0, cell.y1, 1, -1);
        tag('LL', cell.x0, cell.y0, 1, 1);
    }
    // 시공이음 지시 (ACulvert 일반도 '시공이음상세': 좌측벽 첫 시공이음 위치를 원으로 두르고 지시선)
    if (cell && SCR.cjoint && g.kind !== 'U') {
        const cj = c.cjoint || SCR.cjoint.defaultCjoint(c);
        const w0 = cj && Array.isArray(cj.walls) ? cj.walls[0] : null;
        const H1 = w0 && (w0.n | 0) > 0 ? n0(w0.H1) : 0;
        if (H1 > 0 && H1 < g.Htot) {
            const xm = cell.x0 - n0(g.WL) / 2, r = Math.max(n0(g.WL) * 0.7, th * 1.2);
            d.circle(xm, H1, r, { color: COLOR.RED, layer: 'MARK' });
            const a = [xm + r * 0.707, H1 + r * 0.707];
            d.leader([a, [a[0] + th * 2, a[1] + th * 2], [a[0] + th * 6, a[1] + th * 2]], '시공이음상세', st);
        }
    }
}

/** 서로 다른 단면의 블록 목록 [{ bi, list:[bi..] }] */
function distinctSections(c, list) {
    const out = [];
    for (const bi of list) {
        const k = JSON.stringify(sectionOf(c, bi)) + '|' + (c.type === '지하차도' ? (c.zones || [])[bi] : '');
        const f = out.find(o => o.k === k);
        if (f) f.list.push(bi); else out.push({ k, bi, list: [bi] });
    }
    return out;
}

function cjointView(c, Sg) {
    if (!SCR.cjoint) return null;
    const cj = c.cjoint || SCR.cjoint.defaultCjoint(c);
    const d = SCR.cjoint.keywayDrawing(cj, { swell: true });
    return view(d, Sg.scales.cjoint, '시공이음 상세', { dropText: ['시공이음 상세'] });
}

/** 신축이음 상세: 두 블록 맞댐 + 채움재·실런트·지수판·방수재 + 다웰바(캡·녹막이), 상부는 우수유입방지벽 (ACulvert 일반도) */
function expJointView(p, c, part, Sg) {
    const g = sectionGeom(c, 0);
    const t = part === 'top' ? g.UT : part === 'bottom' ? g.LT : g.WL;
    if (!(t > 0)) return null;
    const joints = c.joints || [];
    const gap = Math.max(10, n0((joints[1] || {}).gap) || 20);
    const s = Sg.scales.expJoint || 20;
    const d = vd(s);
    const th = d.textHeight;
    const L = Math.max(600, t * 1.6);
    const cy = { color: COLOR.CYAN, layer: 'CONC' };
    const G = (() => { try { return getQuantityOptions(p, Math.max(0, (p.culverts || []).indexOf(c))).general; } catch { return {}; } })();
    const sealSpec = String(G.sealant || '20 x 25').replace(/\s*x\s*/i, 'MMX') + 'MM';
    const wsSpec = String(G.waterstop || '230 x 9.5').replace(/\s*x\s*/i, 'MMX') + 'MM';
    // 내면·외면 (상부: 위가 외면, 하부·벽체: 아래가 외면)
    const yIn = part === 'top' ? 0 : t, yOut = part === 'top' ? t : 0, sgOut = part === 'top' ? 1 : -1;
    d.rect(-gap / 2 - L, 0, L, t, cy);
    d.rect(gap / 2, 0, L, t, cy);
    // 절단선
    for (const x of [-gap / 2 - L, gap / 2 + L]) d.pline([[x, -th * 0.5], [x, t * 0.4], [x + th * 0.4 * Math.sign(x), t * 0.5], [x - th * 0.4 * Math.sign(x), t * 0.55], [x, t * 0.65], [x, t + th * 0.5]], { color: COLOR.CYAN, layer: 'CONC' });
    const G2 = { color: COLOR.GREEN };
    // 인출선: 외면/내면 바깥으로 단을 나눠 쌓는다 (side −1 왼쪽, +1 오른쪽)
    const lab = (pt, side, outer, k, str) => {
        const yb = outer ? yOut + sgOut * th * (1.6 + 1.6 * k) : yIn - sgOut * th * (1.6 + 1.6 * k);
        const xe = side * (gap / 2 + L * 0.35 + th * 2.5 * k);
        d.leader([pt, [xe, yb], [xe + side * th, yb]], str, G2);
    };
    // 채움재
    d.hatch([[-gap / 2, 0], [gap / 2, 0], [gap / 2, t], [-gap / 2, t]], { color: COLOR.YELLOW, pattern: 'dots', layer: 'FILL' });
    // 실런트 (내면)
    const sd = Math.min(25, t * 0.1);
    d.rect(-gap / 2, part === 'top' ? 0 : t - sd, gap, sd, { color: COLOR.YELLOW, fill: COLOR.YELLOW, layer: 'FILL' });
    lab([0, yIn], -1, false, 0, `실런트 ${sealSpec}`);
    // 지수판 (외면 쪽 1/3)
    const yW = yOut - sgOut * t / 3, wW = parseFloat(G.waterstop) || 230;
    d.line(-wW / 2, yW, wW / 2, yW, { color: COLOR.BLUE, layer: 'FILL', width: 2 });
    lab([wW / 2, yW], 1, true, 0, `지수판 ${wsSpec}`);
    // 방수재 (외면, 이음 양쪽)
    const wpL = Math.min(L * 0.8, 500);
    d.line(-wpL, yOut + sgOut * 4, wpL, yOut + sgOut * 4, { color: COLOR.MAGENTA, layer: 'FILL', width: 2 });
    lab([-wpL * 0.8, yOut + sgOut * 4], -1, true, 0, '방수재');
    lab([0, yOut - sgOut * t * 0.15], -1, true, 1, `채움재 (T=${gap}MM)`);
    // 우수유입방지벽 (상부 슬래브 위, 100 x 200)
    if (part === 'top') {
        d.rect(gap / 2, t + 8, 100, 200, { color: COLOR.CYAN, layer: 'CONC' });
        let fck = 24;
        try { fck = getDesign(p).env.fck || fck; } catch { /* 기본 */ }
        lab([gap / 2 + 100, t + 150], 1, true, 1, `우수유입방지벽 fck=${fck}MPa (100x200)`);
    }
    const dw = c.dowel || {};
    if (dw.use !== false && (part === 'bottom' || (part === 'top' && dw.top !== false) || (part === 'wall' && dw.wall !== false))) {
        const len = n0(dw.len) || 1000;
        const dia = dw.dia || 'D32';
        const yD = t / 2;
        d.line(-len / 2, yD, len / 2, yD, { color: COLOR.MAGENTA, layer: 'REBAR', width: 2 });
        // 다웰 캡 (끝 100) + 녹막이 페인트 (캡 쪽 절반)
        const capL = 100, r = barD(dia) * 0.7;
        d.rect(len / 2 - capL, yD - r, capL + 20, 2 * r, { color: COLOR.YELLOW, layer: 'REBAR' });
        d.rect(gap / 2, yD - r * 0.6, len / 2 - capL - gap / 2, r * 1.2, { color: COLOR.YELLOW, layer: 'REBAR', dash: 'hidden' });
        lab([-len / 4, yD], -1, false, 1, `DOWEL BAR ${dia.replace(/^D/, 'Φ')} C.T.C${dw.ctc || 150} L=${fmtLen(len)}`);
        lab([len / 4, yD], 1, false, 0, '녹막이 페인트(2회)');
        lab([len / 2, yD], 1, false, 1, 'DOWEL CAP');
    }
    d.dimV(0, t, -gap / 2 - L, -gap / 2 - L - th * 2.5);
    d.dimH(-gap / 2, gap / 2, yIn, yIn - sgOut * th * 2.2, String(gap));
    const nm = part === 'top' ? '상부 슬래브' : part === 'bottom' ? '하부 슬래브' : '벽체';
    return view(d, s, `신축이음 상세 (${nm})`);
}

function columnView(c, Sg) {
    const cws = columnWalls(c, 0);
    if (!cws.length) return null;
    const cw = cws[0];
    const s = Sg.scales.column;
    const d = vd(s);
    const cy = { color: COLOR.CYAN, layer: 'CONC' };
    if (cw.round) d.circle(cw.b / 2, cw.D / 2, cw.b / 2, cy);
    else {
        d.rect(0, 0, cw.b, cw.D, cy);
        d.line(0, 0, cw.b, cw.D, { ...cy, dash: 'hidden' });
        d.line(cw.b, 0, 0, cw.D, { ...cy, dash: 'hidden' });
    }
    d.dimH(0, cw.b, cw.D, cw.D + d.textHeight * 2.2);
    d.dimV(0, cw.D, 0, -d.textHeight * 2.2);
    d.text(cw.b / 2, -d.textHeight * 1.5, `${cw.n} EA @ ${fmtLen(Math.round(cw.ctc))}`, { color: COLOR.GREEN, valign: 'top', layer: 'TEXT' });
    return view(d, s, `기둥단면도 : 벽체${cw.index + 1}`);
}

/** 도면을 사각형으로 잘라낸 새 Drawing (선·폴리선은 잘라내고, 원·글자는 기준점이 안에 있을 때만) */
export function clipDrawing(src, x0, y0, x1, y1) {
    const d = new Drawing({ textHeight: src.textHeight });
    const inside = (x, y) => x >= x0 - 1e-6 && x <= x1 + 1e-6 && y >= y0 - 1e-6 && y <= y1 + 1e-6;
    const seg = (ax, ay, bx, by) => {      // Liang–Barsky
        let t0 = 0, t1 = 1;
        const dx = bx - ax, dy = by - ay;
        for (const [pp, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dy, ay - y0], [dy, y1 - ay]]) {
            if (Math.abs(pp) < 1e-12) { if (q < 0) return null; continue; }
            const r = q / pp;
            if (pp < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
        }
        return [ax + t0 * dx, ay + t0 * dy, ax + t1 * dx, ay + t1 * dy];
    };
    for (const e of src.entities) {
        const { type, ...st } = e;
        if (e.type === 'line') {
            const q = seg(e.x1, e.y1, e.x2, e.y2);
            if (q) d.entities.push({ ...e, x1: q[0], y1: q[1], x2: q[2], y2: q[3] });
        } else if (e.type === 'pline') {
            const pts = e.closed ? [...e.pts, e.pts[0]] : e.pts;
            if (pts.every(([x, y]) => inside(x, y))) { d.entities.push({ ...e, pts: e.pts.map(q => q.slice()) }); continue; }
            for (let i = 1; i < pts.length; i++) {
                const q = seg(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
                if (q) d.entities.push({ ...st, type: 'line', x1: q[0], y1: q[1], x2: q[2], y2: q[3], pts: undefined, closed: undefined });
            }
        } else if (e.type === 'hatch') {
            if (e.pts.every(([x, y]) => inside(x, y))) d.entities.push({ ...e });
        } else if (e.type === 'circle' || e.type === 'arc') {
            if (inside(e.cx, e.cy)) d.entities.push({ ...e });
        } else if (e.type === 'text') {
            if (inside(e.x, e.y)) d.entities.push({ ...e });
        }
    }
    // 잘린 경계: 파단선 (일점쇄선)
    d.pline([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], { color: COLOR.GRAY, layer: 'CUT', dash: 'center', closed: true });
    return d;
}

/** 단면 + 주철근(1 CYCLE) 을 그린 뒤 부위만 잘라낸 상세 */
function sectionDetail(p, c, bi, s, rect, extra) {
    const d = vd(s);
    drawSection(d, c, bi, { simple: true });
    try {
        const lay = syncMarks(p, c, bi, mainBarLayout(p, c, bi, { cycles: [1] }), 'straight');
        drawBars(d, lay, lay.bars, { color: BAR_COLOR });
    } catch { /* 배근 없음 */ }
    const out = clipDrawing(d, ...rect);
    if (extra) extra(out, out.textHeight);
    return out;
}

/** 부상방지저판 상세 (좌측 날개, 치수 brW · t · t1) */
function antiFloatView(p, c, bi, s) {
    const g = sectionGeom(c, bi);
    const af = g.antiFloat;
    if (!af) return null;
    const lean = g.lean ? g.lean.t : 0;
    const d = sectionDetail(p, c, bi, s, [-af.brW - 300, -lean - 150, g.WL + 700, af.t + af.t1 + 900], (o, th) => {
        o.dimH(-af.brW, 0, -lean, -lean - th * 2.2);
        o.dimV(0, af.t, -af.brW, -af.brW - th * 2.2);
        if (af.t1 > 0) o.dimV(af.t, af.t + af.t1, 0, -th * 1.2);
    });
    return view(d, s, '부상방지저판 상세');
}

/** 중분대 상세 (U형 수로 가운데 턱, 치수 Gw · Gh) */
function medianView(p, c, bi, s) {
    const g = sectionGeom(c, bi);
    const m = g.median;
    if (!m) return null;
    const LT = g.LT || (g.slabs && g.slabs[0] && g.slabs[0].t) || 0;
    const d = sectionDetail(p, c, bi, s, [m.x0 - 700, -150, m.x1 + 700, LT + m.h + 600], (o, th) => {
        o.dimH(m.x0, m.x1, LT + m.h, LT + m.h + th * 2.2);
        o.dimV(LT, LT + m.h, m.x1, m.x1 + th * 2.2);
    });
    return view(d, s, '중분대 상세');
}

/**
 * 측구 상세 (횡단 제원의 측구·측구2 — 지하차도 측구2 는 차도 쪽 b×h 턱): 하부슬래브 + 측구 단면을 잘라 폭·깊이 치수.
 * 측구2 가 있으면 그것을, 없으면 첫 측구를 그린다. 횡단 제원이 없으면 null.
 */
function gutterView(p, c, s) {
    const cr = normalizeCross(c, c.cross, 0);
    const { g, cells } = crossCells(c, 0);
    let hit = null;
    cells.forEach((cc, i) => {
        const cell = cr.cells[i];
        if (!cell || !(cr.all || cell.use)) return;
        const lens = segLengths(cell, cc.B);
        let x = cc.x0;
        lens.forEach((len, k) => {
            const sg = cell.segs[k], xa = x;
            x += len;
            if (len > 0 && (sg.kind === '측구' || sg.kind === '측구2') && (!hit || (hit.sg.kind !== '측구2' && sg.kind === '측구2'))) hit = { cc, cell, sg, xa, xb: x };
        });
    });
    if (!hit) return null;
    const { cc, cell, sg, xa, xb } = hit;
    const d = vd(s);
    drawSection(d, c, 0, { simple: true });
    const sh = crossShapes(g, cc, cell, g.sec);
    for (const q of sh.road) d.pline(q.slice(2), { color: COLOR.CYAN, layer: 'ROAD' });
    for (const q of sh.barriers) d.pline(q, { color: COLOR.CYAN, closed: true, layer: 'ROAD' });
    for (const q of sh.ditches) d.pline(q, { color: COLOR.CYAN, layer: 'ROAD' });
    for (const q of sh.links) d.pline(q, { color: COLOR.CYAN, layer: 'ROAD' });
    const dep = n0(sg.depth), minT = n0(cell.minT), y0 = cc.y0;
    const out = clipDrawing(d, xa - 500, y0 - n0(g.LT) - 150, xb + 500, y0 + Math.max(minT, 200) + 500);
    const th = out.textHeight;
    out.dimH(xa, xb, y0 - dep, y0 - dep - th * 2.2);
    if (dep > 0) out.dimV(y0 - dep, y0, xb, xb + th * 2.2);
    if (sg.kind === '측구2') {
        const dt = cell.detail || {};
        const b = Math.min(xb - xa, n0(dt.b)), hh = n0(dt.h);
        if (b > 0 && hh > 0) out.text((xa + xb) / 2, y0 + minT + th * 1.5, `턱 ${Math.round(b)} × ${Math.round(hh)}`, { color: COLOR.GREEN, h: th * 0.8, layer: 'TEXT' });
    }
    return view(out, s, sg.kind === '측구2' ? '측구2 상세' : '측구 상세');
}

function railView(c, kind, s, title) {
    if (!parapetApplicable(c)) return null;
    const pp = getParapet(c);
    const e = pp.ends[0] && pp.ends[0][kind] && pp.ends[0][kind].use ? pp.ends[0] : (pp.ends[1] && pp.ends[1][kind] && pp.ends[1][kind].use ? pp.ends[1] : null);
    if (!e) return null;
    const g = sectionGeom(c, 0);
    const sd = parapetSide(e, g);
    const d = vd(s);
    const th = d.textHeight;
    const cy = { color: COLOR.CYAN, layer: 'CONC' };
    const L = 1200;
    if (kind === 'rail' && sd.rail) {
        const yb = g.Htot - g.UT;
        d.pline([[L, yb], [0, yb], [0, g.Htot + n0(e.rail.Wh)]], cy);
        d.pline([...sd.rail.slice(1), [sd.rail[3][0], sd.rail[3][1]]], cy);
        d.line(sd.rail[1][0], g.Htot, L, g.Htot, cy);
        d.pline([[L, yb - th * 0.4], [L, yb + g.UT * 0.4], [L + th * 0.4, yb + g.UT * 0.5], [L - th * 0.4, yb + g.UT * 0.55], [L, yb + g.UT * 0.65], [L, g.Htot + th * 0.4]], cy);
        const Wh = n0(e.rail.Wh), t1 = n0(e.rail.Wt1), t2 = n0(e.rail.Wt2) || t1;
        d.dimH(0, t1, g.Htot + Wh, g.Htot + Wh + th * 2.2);
        if (t2 !== t1) d.dimH(0, t2, g.Htot, g.Htot - th * 2);
        d.dimV(g.Htot, g.Htot + Wh, Math.max(t1, t2), Math.max(t1, t2) + th * 3);
        d.dimV(yb, g.Htot, 0, -th * 2.4);
    } else if (kind === 'cut' && sd.cut) {
        d.pline([[L, 0], [sd.cut[3][0], 0]], cy);
        d.pline(sd.cut, cy);
        d.pline([[0, 0], [0, g.LT], [L, g.LT]], cy);
        d.pline([[L, -th * 0.4], [L, g.LT * 0.4], [L + th * 0.4, g.LT * 0.5], [L - th * 0.4, g.LT * 0.55], [L, g.LT * 0.65], [L, g.LT + th * 0.4]], cy);
        const H = n0(e.cut.H), c1 = n0(e.cut.CT1);
        d.dimV(-H, 0, 0, -th * 2.4);
        d.dimV(0, g.LT, 0, -th * 2.4);
        d.dimH(0, c1, -H, -H - th * 2.2);
    } else return null;
    return view(d, s, title);
}

function notes(p, c, G, kind = 'gen') {
    const m = materials(p);
    const fcTxt = G.fc === '굵은 골재 최대치수' ? `콘크리트 : 25-${m.fck}-120 (굵은골재최대치수-강도-슬럼프)` : `콘크리트 설계기준강도 fck = ${m.fck} MPa`;
    const base = [
        '1. 도면의 치수 단위는 mm 이며, EL. 및 STA. 는 m 단위이다.',
        `2. ${fcTxt}, 철근 항복강도 fy = ${m.fy} MPa`,
        '3. 철근조립시 이음이 한곳에 집중되지 않도록 분산하여야 한다.',
    ];
    if (kind === 'gen') {
        const st = jointStations(c);
        const des = getDesign(p);
        const cu = des.culvert || {}, env = des.env || {};
        const g0 = sectionGeom(c, 0);
        const lean = g0.lean ? g0.lean.t : n0((c.section && c.section.lean && c.section.lean.t));
        const ep = cu.earthP === '사용자입력' ? `K = ${cu.Kuser}` : `${cu.earthP || '정지'}토압`;
        base.push(`4. 되메움재 : 단위중량 γ = ${(+cu.gBack || 19).toFixed(1)} kN/m³, 내부마찰각 φ = ${+cu.phiBack || 30}°, 수평토압 ${ep}`);
        base.push(`5. 버림콘크리트 : 두께 ${lean > 0 ? `${lean} mm` : '없음'}${lean > 0 ? `, fck = ${+env.fckLean || 15} MPa` : ''}`);
        base.push(`6. 암거 연장 L = ${fmtLen((st[st.length - 1] - st[0]) * 1000)} (${blocks(c).length} BLOCK)`);
        base.push('7. 신축이음부에는 채움재 및 지수판을 설치한다.');
    } else {
        const cv = (getSettings(c, 0).cover) || {};
        const v = (m, f) => { const r = (cv[m] || {})[f]; return Array.isArray(r) ? r[0] : r; };
        const parts = [['상부슬래브 상면', v('top', 'U')], ['상부슬래브 하면', v('top', 'L')], ['하부슬래브 상면', v('bottom', 'U')], ['하부슬래브 하면', v('bottom', 'L')], ['벽체 외측', v('left', 'O')], ['벽체 내측', v('left', 'I')]]
            .filter(x => +x[1] > 0).map(([k, x]) => `${k} ${x}`);
        base.push(`4. 피복두께는 콘크리트 표면에서 주철근 중심까지의 거리이다${parts.length ? ` (${parts.join(', ')} mm)` : ''}.`);
        base.push('5. 철근 길이는 이음 길이를 포함한 값이다.');
    }
    const d = new Drawing({ textHeight: PAPER_TH });
    drawNoteBox(d, 0, 0, 150, '노트 사항', base, { shadow: G.tableShadow });
    return view(d, 1, null, { fixed: true });
}

// ── 일반도(2): 옹벽 평면 / 날개벽 / 접속슬래브 / 토공 ─────────────────────────────

function wingRows(c, key) {
    return (c.wings && c.wings.dim && c.wings.dim[key] && c.wings.dim[key].wall && c.wings.dim[key].wall.rows) || [defaultWallRow(c), defaultWallRow(c, true)];
}
function wingLen(c, key) {
    const pos = c.wings && c.wings.pos && c.wings.pos[key];
    return pos && n0(pos.len) > 0 ? n0(pos.len) : (key[1] === 'R' ? 4500 : 5000);
}

function wingGeneralViews(p, c, Sg) {
    const out = [];
    const s = Sg.scales.wingSection || 100;
    const wallW = installedWings(c).filter(w => w.type === '옹벽식');
    const drainOf = (key) => c.wings && c.wings.dim && c.wings.dim[key] && c.wings.dim[key].wall && c.wings.dim[key].wall.drain;
    const wallFillOf = (key) => c.wings && c.wings.dim && c.wings.dim[key] && c.wings.dim[key].wall && c.wings.dim[key].wall.fill;
    const qG = (() => { try { return getQuantityOptions(p, Math.max(0, (p.culverts || []).indexOf(c))).general; } catch { return {}; } })();
    const fill = { slope: +((getDesign(p).wing || {}).slope) || 0, nonwoven: qG.nonwovenRule, detailA: !!Sg.show.wingDrain, line: Sg.fillLine !== false, dims: !!Sg.fillDim };
    // 단면 절단선 문자: 끝(시점/종점)마다 옹벽식 날개벽 순서대로 A-B, C-D
    const cuts = {};
    for (const end of ['S', 'E']) wallW.filter(w => w.key[0] === end).forEach((w, i) => { cuts[w.key] = [String.fromCharCode(65 + i * 2), String.fromCharCode(66 + i * 2)]; });
    const usePlan = !!Sg.show.wingPlan;
    // 옹벽 평면도 (시점부/종점부, 옹벽식 날개벽이 있을 때)
    if (usePlan) {
        for (const end of ['S', 'E']) {
            if (end === 'S' ? !Sg.show.wingStart : !Sg.show.wingEnd) continue;
            out.push(safe(`${end} 옹벽 평면도`, () => { const d = vd(s); return drawWallPlan(d, p, c, end, (key) => wingRows(c, key), { cuts }) ? view(d, s, `${end === 'S' ? '시점부' : '종점부'} 옹벽 평면도`) : null; }));
        }
    }
    const done = new Set();
    for (const w of installedWings(c)) {
        const start = w.key[0] === 'S';
        if (start ? !Sg.show.wingStart : !Sg.show.wingEnd) continue;
        const nm = WING_NAMES[w.key];
        if (w.type === '일체식') {
            out.push(safe(`${nm} 정면도`, () => { const d = vd(s); drawIntegralElevation(d, c, w.key, 0, 0, { title: ' ', p }); return view(d, s, `${nm} 정면도`, { dropText: [' '] }); }));
            if (Sg.show.wingSection) out.push(safe(`${nm} 단면도`, () => { const d = vd(s * 0.5 >= 20 ? s / 2 : s); drawIntegralSection(d, c, w.key, 0, 0); return view(d, s * 0.5 >= 20 ? s / 2 : s, `${nm} 단면도`, { dropText: ['단면'] }); }));
            continue;
        }
        const rows = wingRows(c, w.key);
        const drain = drainOf(w.key);
        const end = w.key[0];
        // 정면도: 같은 끝의 좌·우가 모두 옹벽식이면 암거 단부를 사이에 두고 한 뷰로
        const pair = wallW.filter(x => x.key[0] === end);
        if (pair.length === 2) {
            if (!done.has(end)) {
                done.add(end);
                out.push(safe(`${end} 날개벽 정면도`, () => wallPairElevation(p, c, end, pair, s, Sg)));
            }
        } else out.push(safe(`${nm} 정면도`, () => { const d = vd(s); drawWallElevation(d, rows, wingLen(c, w.key), 0, 0, { drain: Sg.show.wingDrain ? drain : null }); return view(d, s, `${nm} 정면도`); }));
        if (Sg.show.wingSection) {
            const [a, b] = usePlan ? cuts[w.key] : [null, null];
            out.push(safe(`${nm} 시점단면`, () => { const d = vd(s); drawWallSection(d, rows[0], 0, 0, '', { names: false, drain: Sg.show.wingDrain ? drain : null, fill: { ...fill, shape: wallFillOf(w.key) } }); return view(d, s, a ? `단면 ${a}-${a} (${nm} 시점)` : `${nm} 단면 (시점)`); }));
            out.push(safe(`${nm} 종점단면`, () => { const d = vd(s); drawWallSection(d, rows[1], 0, 0, '', { names: false, drain: Sg.show.wingDrain ? drain : null, fill: { ...fill, shape: wallFillOf(w.key) } }); return view(d, s, b ? `단면 ${b}-${b} (${nm} 종점)` : `${nm} 단면 (종점)`); }));
        }
    }
    // 상세 A (배수파이프·DRAIN BOARD): 배수공이 있는 첫 옹벽식 날개벽
    const wd = Sg.show.wingDrain && wallW.find(w => (drainOf(w.key) || {}).use);
    if (wd) {
        const sd = Sg.scales.wingDrain || 20;
        out.push(safe('상세 A', () => { const d = vd(sd); drawDrainDetail(d, wingRows(c, wd.key)[0], drainOf(wd.key), { nonwoven: qG.nonwovenRule }); return view(d, sd, '상세 A (배수파이프 · DRAIN BOARD)'); }));
    }
    return out;
}

/** 같은 끝의 좌·우 옹벽식 날개벽 정면도 (암거 단부 단면을 사이에, 벽체 상단을 암거 상단에 맞춤) */
function wallPairElevation(p, c, end, pair, s, Sg) {
    const d = vd(s);
    const bi = end === 'S' ? 0 : blocks(c).length - 1;
    const g = sectionGeom(c, bi);
    drawSection(d, c, bi, { simple: true });
    const th = d.textHeight;
    const drainOf = (key) => c.wings && c.wings.dim && c.wings.dim[key] && c.wings.dim[key].wall && c.wings.dim[key].wall.drain;
    for (const w of pair) {
        const rows = wingRows(c, w.key);
        const L = wingLen(c, w.key);
        const left = w.key[1] === 'L';
        const rr = left ? [rows[1], rows[0]] : rows;          // 좌측은 끝단이 바깥(왼쪽)
        const root = rows[0];
        const oy = g.Htot - (+root.EL || 0) * 1000;
        const ox = left ? -L : g.W;
        drawWallElevation(d, rr, L, ox, oy, { drain: Sg.show.wingDrain ? drainOf(w.key) : null });
        const yl = Math.min(oy + ((+rows[0].EL || 0) * 1000 - (+rows[0].WH || 0)), oy + ((+rows[1].EL || 0) * 1000 - (+rows[1].WH || 0))) - th * 6;
        d.text(ox + L / 2, yl, WING_NAMES[w.key], { color: COLOR.GREEN, h: th * 0.8, layer: 'TEXT' });
    }
    d.text(g.W / 2, -th * 6, '암거 단부', { color: COLOR.GREEN, h: th * 0.8, layer: 'TEXT' });
    return view(d, s, `${end === 'S' ? '시점부' : '종점부'} 날개벽 정면도`);
}

function approachGeneralViews(p, c, Sg) {
    if (!hasApproach(c) || !SCR.approach || !Sg.show.approach) return [];
    const s = Sg.scales.approach || 50;
    return getApproach(c).list.map((a, i) => safe(`접속슬래브 ${i + 1}`, () => {
        const d = vd(s);
        SCR.approach.drawApproachSection(d, c, a, i);
        return view(d, s, `접속슬래브 상세 (${i + 1} : ${a.side})`, { dropText: [`접속${i + 1} : ${a.side}`] });
    }));
}

function earthView(p, c, Sg) {
    if (!SCR.earth || !Sg.show.earth) return null;
    const s = Sg.scales.base;
    const d = vd(s);
    const b = blocks(c)[0];
    SCR.earth.drawExcavation(d, p, c, 0, b.sta0, 'BLOCK 1 (시점)');
    return view(d, s, '토공 상세 (터파기)', { dropText: ['BLOCK 1 (시점)'] });
}

// ── 구조도 뷰 ────────────────────────────────────────────────────────

/** 도면 x 좌표만 k 배 (사각 단면: 경사 이음선을 따라 자른 단면 = 직각 단면 폭 / sinθ) */
function scaleXDrawing(d, k) {
    if (Math.abs(k - 1) < 1e-9) return d;
    for (const e of d.entities) {
        switch (e.type) {
            case 'line': e.x1 *= k; e.x2 *= k; break;
            case 'pline': case 'hatch': e.pts = e.pts.map(q => [q[0] * k, q[1]]); break;
            case 'circle': case 'arc': e.cx *= k; break;
            case 'text': e.x *= k; break;
        }
    }
    return d;
}

/** 도면 좌우 뒤집기 (x → W − x). 글자는 뒤집지 않고 위치·정렬만 바꾼다 */
function mirrorXDrawing(d, W) {
    const sw = { left: 'right', right: 'left' };
    for (const e of d.entities) {
        switch (e.type) {
            case 'line': e.x1 = W - e.x1; e.x2 = W - e.x2; break;
            case 'pline': case 'hatch': e.pts = e.pts.map(q => [W - q[0], q[1]]); break;
            case 'circle': e.cx = W - e.cx; break;
            case 'arc': { e.cx = W - e.cx; const a0 = 180 - e.a1, a1 = 180 - e.a0; e.a0 = a0; e.a1 = a1; break; }
            case 'text': e.x = W - e.x; if (sw[e.align]) e.align = sw[e.align]; if (e.rot) e.rot = -e.rot; break;
        }
    }
    return d;
}

const polyLen = (pts) => pts.reduce((a, q, i) => (i ? a + Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]) : 0), 0);

/**
 * 주철근 조립도. zone = 'straight' | 'start'(시점경사) | 'end'(종점경사)
 * 경사 구간은 이음선과 평행하게 놓인 철근이므로 단면 폭을 1/sinθ 로 늘려 그리고, 기호는 재료표와 같이 -1 / -2 를 붙인다.
 */
function mainAssemblyView(p, c, bi, cyc, Ss, zone = 'straight', alt = false) {
    const s = Ss.scales.main;
    const d = vd(s);
    const sn = zone === 'straight' ? 1 : zoneSin(blockFrame(c, bi), zone);
    const k = sn > 0.05 ? 1 / sn : 1;
    drawSection(d, c, bi, { simple: true });
    const lay = syncMarks(p, c, bi, mainBarLayout(p, c, bi, { cycles: [cyc], zone }), zone);
    if (zone !== 'straight') {
        const suf = zone === 'start' ? '-1' : '-2';
        for (const b of lay.bars) {
            if (b.mark) b.mark = b.mark + suf;
            if (Array.isArray(b.pts) && b.pts.length > 1 && isFinite(b.length)) {
                const L0 = polyLen(b.pts), L1 = polyLen(b.pts.map(q => [q[0] * k, q[1]]));
                b.length = Math.round(b.length + (L1 - L0));
            }
        }
    }
    drawBars(d, lay, lay.bars, { color: BAR_COLOR });
    drawSpliceTicks(d, lay, lay.splices);
    drawBarMarks(d, lay, lay.bars.filter(b => b.layer === 1 || b.piece === 0));
    // 헌치철근(H)·우각부 철근(R): Cycle 마다 그 Cycle 에 배근된 것 (기호는 재료표와 같음)
    safe('헌치철근', () => drawHaunchBars(d, p, c, bi, cyc));
    safe('우각부 철근', () => drawCornerBars(d, p, c, bi, cyc));
    if (!Ss.show.barLen) d.entities = d.entities.filter(e => !(e.type === 'text' && /^L=/.test(e.str)));
    scaleXDrawing(d, k);
    // 1Cycle 이음 교대 표현: 이웃 철근은 이음 위치를 좌우 반대로 둔다 → 조립도를 좌우로 뒤집은 그림 (철근 길이·기호는 같다)
    if (alt) mirrorXDrawing(d, sectionGeom(c, bi).W * k);
    const ctc = mainCtc(p, c, bi);
    const zt = zone === 'start' ? ' : 시점경사' : zone === 'end' ? ' : 종점경사' : '';
    return view(d, s, `CYCLE - ${cyc}${ctc ? `(@${ctc})` : ''}${zt}${alt ? ' : 교대 배치' : ''}`);
}

/** 주철근 기본 간격 (철근 배치 직구간 첫 간격, 없으면 배근 설정 ctc) */
function mainCtc(p, c, bi) {
    try {
        const st = getSettings(c, bi);
        const v = +(st.ctc || 250);
        return v > 0 ? Math.round(v) : 0;
    } catch { return 0; }
}

/** 조립도를 그릴 경사 구간 (사각이고 그 구간에 철근이 있을 때) */
function skewZones(c, bi) {
    try {
        const fr = blockFrame(c, bi);
        const st = getSettings(c, bi);
        const en = zonesOf(c, bi, st).filter(z => z.enabled).map(z => z.id);
        const cnt = planCounts(c, bi);
        return ['start', 'end'].filter(z => en.includes(z) && zoneSin(fr, z) < 0.9999 && Object.values(cnt[z] || {}).some(v => v > 0));
    } catch { return []; }
}

function forceView(p, c, bi, diag, s) {
    const forces = memberForces(p, c, bi, { diag, state: '평상시' });
    if (!forces) return null;
    const d = vd(s);
    const g = drawSection(d, c, bi, { simple: true });
    drawForceDiagram(d, g, forces);
    return view(d, s, diag);
}

function planRebarView(p, c, bi, which, Ss) {
    const acuNm = { top: '상 부 슬 래 브', bottom: '하 부 슬 래 브', mid: '중 간 슬 래 브' }[which];
    if (!SCR.plan) return null;
    const s = Ss.scales.plan || Ss.scales.base;
    const nm = which === 'top' ? '상부슬래브' : which === 'bottom' ? '하부슬래브' : '중간슬래브';
    const one = (face) => {
        const d = SCR.plan.planDrawing(p, c, bi, { view: which, face, bottomDim: !!Ss.show.planDim });
        const drop = d.entities.filter(e => e.type === 'text' && /철근배치도$/.test(e.str)).map(e => e.str);
        const fn = face ? (face === 'U' ? ' 상면' : ' 하면') : '';
        return view(d, s, Ss.acuLayout ? `${acuNm}${fn} - 1단` : `평면 배근도 (${nm}${fn})`, { dropText: drop });
    };
    // 상,하면 전체표현 (planMode 'all'): 면마다 블록 전체 길이 뷰 2개
    return Ss.planMode === 'all' ? [one('U'), one('L')] : one(null);
}

function wallRebarView(p, c, bi, member, Ss) {
    if (!SCR.plan || !SCR.plan.wallDrawing) return null;
    const s = Ss.scales.plan || Ss.scales.base;
    const d = SCR.plan.wallDrawing(p, c, bi, member);
    if (!d) return null;
    const t = d.entities.filter(e => e.type === 'text' && / - 1단$/.test(e.str)).map(e => e.str);
    return view(d, s, t[0] || '벽체 배근도', { dropText: t });
}

function horzView(p, c, bi, Ss) {
    const s = Ss.scales.horz || Ss.scales.base;
    const d = vd(s);
    drawSection(d, c, bi, { simple: true });
    const lay = mainBarLayout(p, c, bi, { cycles: [1], layers: [1] });
    drawBars(d, lay, lay.bars, { color: OTHER_COLOR, lapOffset: 0 });
    const hl = horzLayout(p, c, bi);
    const th = d.textHeight;
    const pre = (getRebarCommon(p).marks && getRebarCommon(p).marks.horz) || 'D';
    let no = 0;
    for (const F of hl.faces) {
        drawDots(d, F.dots.map(x => ({ pt: x.pt, color: x.extra ? COLOR.YELLOW : BAR_COLOR })), Math.max(12, th * 0.12));
        const pick = F.dots.filter(x => !x.extra);
        if (!pick.length) continue;
        no = horzMarks(hl).no(F);
        const a = pick[Math.floor(pick.length / 2)].pt;
        const out = [-F.inward[0], -F.inward[1]];
        const q = [a[0] + out[0] * th * 3, a[1] + out[1] * th * 3];
        d.line(a[0], a[1], q[0], q[1], { color: COLOR.RED, layer: 'MARK' });
        d.bubble(q[0] + out[0] * th * 0.7, q[1] + out[1] * th * 0.7, `${pre}${no}`, { r: th * 0.7, color: COLOR.RED, textColor: COLOR.GREEN });
        d.text(q[0] + out[0] * th * 0.7 + th, q[1] + out[1] * th * 0.7 - th, `${F.dia} CTC ${F.f && F.f.ctc ? F.f.ctc : ''}`.trim(), { color: COLOR.GREEN, h: th * 0.6, align: 'left', layer: 'MARK' });
    }
    return view(d, s, '수평철근 배근도');
}

function shearView(p, c, bi, Ss) {
    const sl = shearLayout(p, c, bi);
    if (!sl.members.some(m => m.ties.length)) return null;
    const s = Ss.scales.shear || Ss.scales.base;
    const d = vd(s);
    const th = d.textHeight;
    drawSection(d, c, bi, { simple: true });
    const lay = mainBarLayout(p, c, bi, { cycles: [1], layers: [1] });
    drawBars(d, lay, lay.bars, { color: OTHER_COLOR, lapOffset: 0 });
    const pre = getRebarCommon(p).marks.shear || 'S';
    let no = 0;
    for (const M of sl.members) {
        if (!M.ties.length) continue;
        no++;
        for (const t of M.ties) d.line(t.p0[0], t.p0[1], t.p1[0], t.p1[1], { color: BAR_COLOR, layer: 'REBAR' });
        const tt = M.ties[Math.floor(M.ties.length / 2)];
        const mid = [(tt.p0[0] + tt.p1[0]) / 2, (tt.p0[1] + tt.p1[1]) / 2];
        const q = [mid[0] + th * 2, mid[1] + th * 2];
        d.line(mid[0], mid[1], q[0], q[1], { color: COLOR.RED, layer: 'MARK' });
        d.bubble(q[0] + th * 0.5, q[1] + th * 0.5, `${pre}${no}`, { r: th * 0.7, color: COLOR.RED, textColor: COLOR.GREEN });
        d.text(q[0] + th * 1.5, q[1] + th * 0.5, `${M.cfg.dia} (${M.cfg.type})`, { color: COLOR.GREEN, h: th * 0.6, align: 'left', valign: 'middle', layer: 'MARK' });
    }
    return view(d, s, '전단철근 배근도');
}

function columnRebarViews(p, c, bi, Ss) {
    const out = [];
    const s = Ss.scales.column || 20;
    for (const cw of columnWalls(c, bi)) {
        out.push(safe('기둥 단면', () => {
            const col = getBeamCol(c, bi, cw.index, 'col');
            if (!col) return null;
            const d = vd(s);
            const th = d.textHeight;
            const cy = { color: COLOR.CYAN, layer: 'CONC' };
            if (cw.round) d.circle(cw.b / 2, cw.D / 2, cw.b / 2, cy); else d.rect(0, 0, cw.b, cw.D, cy);
            const bars = columnBars(cw, col);
            const r = Math.max(8, barD(bars[0] ? bars[0].dia : 'D22') / 2);
            for (const b of bars) d.circle(b.x, b.y, r, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
            if (!cw.round) d.rect(80 - r, 80 - r, cw.b - 160 + 2 * r, cw.D - 160 + 2 * r, { color: BAR_COLOR, layer: 'REBAR' });
            d.dimH(0, cw.b, cw.D, cw.D + th * 2.2);
            d.dimV(0, cw.D, 0, -th * 2.2);
            const dias = [...new Set(bars.map(b => b.dia))];
            d.text(cw.b / 2, -th * 1.2, `주철근 ${bars.length}-${dias.join(',')}  띠철근 ${col.hoop && col.hoop.dia ? col.hoop.dia : ''}`, { color: COLOR.GREEN, h: th * 0.8, valign: 'top', layer: 'TEXT' });
            return view(d, s, `기둥 단면 (벽체${cw.index + 1})`);
        }));
        for (const [mem, title] of girderMembers(cw.g).filter(m => m[0] !== 'col')) {
            out.push(safe(title, () => {
                const gd = getBeamCol(c, bi, cw.index, mem);
                if (!gd) return null;
                const gb = girderBars(cw, mem, gd);
                if (!(gb.h > 0)) return null;
                const d = vd(s);
                const th = d.textHeight;
                d.rect(0, 0, gb.bw, gb.h, { color: COLOR.CYAN, layer: 'CONC' });
                for (const b of gb.bars) d.circle(b.x, b.y, Math.max(8, barD(b.dia) / 2), { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
                d.rect(80, 80, Math.max(10, gb.bw - 160), Math.max(10, gb.h - 160), { color: BAR_COLOR, layer: 'REBAR' });
                d.dimH(0, gb.bw, gb.h, gb.h + th * 2.2);
                d.dimV(0, gb.h, 0, -th * 2.2);
                return view(d, s, `${title} 단면 (벽체${cw.index + 1})`);
            }));
        }
    }
    return out;
}

// ── 현장타설말뚝 배근도 (매뉴얼 2.9, P3-11) ─────────────────────────────

const cipMark = (rows, re) => { const r = (rows || []).find(x => re.test(x.desc || '')); return r ? r.mark : ''; };

/** 말뚝 측면도: 머리(기초 하면)가 위, 주철근 구간·띠철근 구간 치수, 기초 안 정착 uL */
function cipElevationView(c, bi, s, rows) {
    const b = cipBlockData(c, bi);
    if (!b) return null;
    const { D } = cipPileOf(c, bi);
    const L = (pileList(c, bi)[0] || {}).len || cipPileOf(c, bi).L;
    const m = b.main, hz = b.hoop || {};
    const d = vd(s);
    const th = d.textHeight;
    const cy = { color: COLOR.CYAN, layer: 'CONC' }, bar = { color: BAR_COLOR, layer: 'REBAR' };
    const R = D / 2, dc = n0(m.dc1), vb = R - dc, uL = n0(m.uL), end = L - dc;
    const g = sectionGeom(c, bi);
    const tF = Math.max(uL + 100, n0(g.LT) || 600);
    // 기초 (하부슬래브 일부) · 말뚝 몸체 (y = −깊이)
    d.pline([[-R - 600, 0], [-R, 0], [-R, -L], [R, -L], [R, 0], [R + 600, 0]], cy);
    d.pline([[-R - 600, 0], [-R - 600, tF], [R + 600, tF], [R + 600, 0]], cy);
    // 주철근 (양쪽 외곽 가닥) + 구간 이음 표시
    for (const v of [-vb, vb]) d.line(v, uL, v, -end, bar);
    if ((b.layers | 0) === 2) { const v2 = R - n0(m.dc2 || dc + 100); for (const v of [-v2, v2]) d.line(v, 0, v, -(L - n0(m.dc2 || dc)), { ...bar, dash: 'hidden' }); }
    // 띠철근
    for (const u of cipLevels(end, [hz.L1, hz.L2], hz.ctc)) d.line(-vb, -u, vb, -u, bar);
    // 치수: 오른쪽 = 주철근 구간, 왼쪽 = 띠철근 구간
    const xr = R + th * 3, xl = -R - th * 3;
    d.dimV(0, uL, R, xr, `uL ${fmtLen(uL)}`, { h: th * 0.7 });
    let u0 = 0;
    const zs = Math.max(1, b.zones | 0);
    for (let k = 0; k < zs; k++) {
        const u1 = k === zs - 1 ? end : Math.min(end, u0 + n0(m.L[k]));
        if (u1 - u0 > 1) {
            d.dimV(-u1, -u0, R, xr, `L${k + 1} ${fmtLen(u1 - u0)}`, { h: th * 0.7 });
            const mk = cipMark(rows, new RegExp(`주철근 ${k + 1}구간`));
            const ym = -(u0 + u1) / 2;
            d.line(vb, ym, R + th * 6, ym, { color: COLOR.RED, layer: 'MARK' });
            if (mk) d.bubble(R + th * 6.8, ym, mk, { r: th * 0.8, color: COLOR.RED, textColor: COLOR.GREEN });
            d.text(R + th * 8, ym, `${(k === 0 ? m.dia1 : m.dia[k]) || m.dia1} - ${n0(m.ea1)}EA`, { color: COLOR.GREEN, h: th * 0.7, align: 'left', valign: 'middle', layer: 'MARK' });
        }
        u0 = u1;
    }
    d.dimV(-L, 0, R, xr + th * 9, `L = ${fmtLen(L)}`, { h: th * 0.8 });
    const z1 = Math.min(end, n0(hz.L1)), z2 = Math.min(end, z1 + n0(hz.L2));
    const hm = cipMark(rows, /띠철근/);
    [[0, z1, 0], [z1, z2, 1], [z2, end, 2]].forEach(([a, e, k]) => { if (e - a > 1) d.dimV(-e, -a, -R, xl, `${hm ? hm + ' ' : ''}${hz.dia} C.T.C ${n0((hz.ctc || [])[k])}`, { h: th * 0.7 }); });
    d.dimH(-R, R, -L, -L - th * 2.4, `Φ${fmtLen(D)}`, { h: th * 0.8 });
    // 단면 표시
    const ya = -Math.min(L * 0.5, z1 + 500);
    for (const sg of [-1, 1]) { d.line(sg * (R + th * 0.5), ya, sg * (R + th * 2), ya, { color: COLOR.RED, layer: 'MARK', width: 2 }); d.text(sg * (R + th * 1.5), ya + th * 0.3, 'A', { color: COLOR.RED, h: th, layer: 'MARK', valign: 'bottom' }); }
    return view(d, s, '말뚝 측면도');
}

/** 말뚝 단면 A-A: 주철근 원형 배치, 띠철근, 크로스 타이 */
function cipSectionView(c, bi, s, rows) {
    const b = cipBlockData(c, bi);
    if (!b) return null;
    const { D } = cipPileOf(c, bi);
    const m = b.main, t = b.tie || {}, hz = b.hoop || {};
    const d = vd(s);
    const th = d.textHeight;
    const bar = { color: BAR_COLOR, layer: 'REBAR' };
    const R = D / 2, dc = n0(m.dc1), vb = R - dc;
    d.circle(0, 0, R, { color: COLOR.CYAN, layer: 'CONC' });
    d.circle(0, 0, vb + barD(m.dia1) / 2 + barD(hz.dia) / 2, bar);
    const ring = (r, n, dia, a0) => { for (let k = 0; k < n; k++) { const a = 2 * Math.PI * k / n + a0; d.circle(r * Math.cos(a), r * Math.sin(a), Math.max(barD(dia) / 2, th * 0.12), { ...bar, fill: BAR_COLOR }); } };
    ring(vb, Math.max(1, n0(m.ea1)), m.dia1, Math.PI / 2);
    if ((b.layers | 0) === 2) ring(R - n0(m.dc2 || dc + 100), Math.max(1, n0(m.ea2)), m.dia2, Math.PI / 2);
    const T = cipTies(b, D);
    for (const x of T.xs) { const hh = Math.sqrt(T.r * T.r - x * x); d.line(x, -hh, x, hh, bar); }
    for (const y of T.ys) { const ww = Math.sqrt(T.r * T.r - y * y); d.line(-ww, y, ww, y, bar); }
    const lead = (ang, r, mk, txt, k) => {
        const a = ang * Math.PI / 180, pt = [r * Math.cos(a), r * Math.sin(a)];
        const q = [(R + th * 3) * Math.sign(Math.cos(a) || 1), R * 0.9 - th * 2.6 * k];
        d.line(pt[0], pt[1], q[0], q[1], { color: COLOR.RED, layer: 'MARK' });
        if (mk) d.bubble(q[0] + Math.sign(q[0]) * th * 0.8, q[1], mk, { r: th * 0.8, color: COLOR.RED, textColor: COLOR.GREEN });
        d.text(q[0] + Math.sign(q[0]) * th * 2, q[1], txt, { color: COLOR.GREEN, h: th * 0.7, align: q[0] > 0 ? 'left' : 'right', valign: 'middle', layer: 'MARK' });
    };
    lead(40, vb, cipMark(rows, /주철근 1구간/), `${m.dia1} - ${n0(m.ea1)}EA`, 0);
    lead(15, vb + barD(m.dia1), cipMark(rows, /띠철근/), `${hz.dia || ''} 띠철근`, 1);
    if (T.xs.length || T.ys.length) lead(0, T.xs.length ? Math.abs(T.xs[0]) : 0, cipMark(rows, /크로스 타이/), `${t.dia || ''} 크로스 타이`, 2);
    d.dimH(-R, R, -R, -R - th * 2.6, `Φ${fmtLen(D)}`);
    d.dimH(-R, -vb, -R, -R - th * 1.2, String(Math.round(dc)), { h: th * 0.6 });
    return view(d, s, '단면 A-A');
}

/** 말뚝 배치도 (기초 평면: x = 블록 길이방향, y = 단면방향) */
function pilePlanView(c, bi, s) {
    const pb = pileBlock(c, bi);
    const list = pileList(c, bi);
    if (!pb || !list.length) return null;
    const f = footing(c, bi);
    const D = n0(pb.spec.D) || 500;
    const d = vd(s);
    const th = d.textHeight;
    d.rect(0, 0, f.L, f.W, { color: COLOR.CYAN, layer: 'CONC' });
    for (const q of list) {
        d.circle(q.x, q.y, D / 2, { color: BAR_COLOR, layer: 'REBAR' });
        d.line(q.x - D * 0.7, q.y, q.x + D * 0.7, q.y, { color: COLOR.RED, dash: 'center', layer: 'CENTER' });
        d.line(q.x, q.y - D * 0.7, q.x, q.y + D * 0.7, { color: COLOR.RED, dash: 'center', layer: 'CENTER' });
    }
    const xs = [...new Set(list.map(q => Math.round(q.x)))].sort((a, b2) => a - b2);
    const ys = [...new Set(list.map(q => Math.round(q.y)))].sort((a, b2) => a - b2);
    const chain = (vals, total, fn) => { const pts = [0, ...vals, total]; for (let k = 0; k < pts.length - 1; k++) if (pts[k + 1] - pts[k] > 0.5) fn(pts[k], pts[k + 1]); };
    chain(xs, f.L, (a, e) => d.dimH(a, e, 0, -th * 2.4, undefined, { h: th * 0.7 }));
    chain(ys, f.W, (a, e) => d.dimV(a, e, 0, -th * 2.4, undefined, { h: th * 0.7 }));
    d.dimH(0, f.L, 0, -th * 4.6);
    d.dimV(0, f.W, 0, -th * 4.6);
    d.text(f.L / 2, f.W + th * 1.2, `${pb.kind} Φ${fmtLen(D)} × ${list.length}본 (L = ${fmtLen(list[0].len)})`, { color: COLOR.GREEN, h: th, layer: 'TEXT' });
    return view(d, s, '말뚝 배치도');
}

// ── 철근상세 / 재료표 ───────────────────────────────────────────────

/** 철근상세 모음 (용지 mm, fixed 뷰) */
function shapesBlock(rows, cols = 4) {
    if (!rows.length) return null;
    const d = new Drawing({ textHeight: 2.2 });
    const cw = 92, gap = 8;
    // 같은 모양은 그림 하나 + 아래 제원표. 그림마다 표 길이가 달라 행 단위로 높이를 맞춘다.
    const cells = groupShapes(rows).map((grp) => {
        const g = new Drawing({ textHeight: 2.2 });
        drawBarShapeGroup(g, grp.rows, { x: 0, y: 0, w: 58, th: 2.0 });
        return { g, bb: g.bbox() };
    });
    let yTop = 0;
    for (let i = 0; i < cells.length; i += cols) {
        const row = cells.slice(i, i + cols);
        const h = Math.max(...row.map(c => c.bb.maxY - c.bb.minY));
        row.forEach((c, k) => d.merge(c.g, k * cw - c.bb.minX, yTop - c.bb.maxY));
        yTop -= h + gap;
    }
    return view(d, 1, '철 근 상 세', { fixed: true });
}

function fmtM(mm, unitM) { return unitM ? (mm / 1000).toFixed(3) : fmtNum(mm); }

/** 재료표 (용지 mm, fixed) */
function tableBlock(rows, G, opts = {}) {
    if (!rows.length) return null;
    const d = new Drawing({ textHeight: PAPER_TH });
    const unitM = opts.unitM !== false;
    const k = DT.colScale || 1;
    const cols = detailCols(unitM).map(c => ({ ...c, w: c.w / k }));
    const body = detailTableBlocks(rows, unitM, !!opts.summary, opts.summary || null).flatMap(b => b.lines);
    drawTable(d, 0, 0, cols, body, { rowH: opts.rowH || 5.5, th: 2.2, shadow: G.tableShadow, title: opts.title });
    if (opts.grade) {
        const tW = cols.reduce((a, c) => a + c.w, 0);
        d.text(tW, -2.2 * 2.6 + 2.2 * 0.8, `(${opts.grade})`, { color: 3, layer: 'TABLE-TEXT', h: 2.0, align: 'right', valign: 'bottom' });
    }
    return view(d, 1, null, { fixed: true });
}

function summarize(rows) {
    const by = {};
    let net = 0, gross = 0;
    for (const r of rows) {
        const k = normDia(r.dia);
        if (!k) continue;
        const e = by[k] || (by[k] = { dia: k, length: 0, net: 0, gross: 0 });
        e.length += r.length / 1000 * n0(r.count);
        e.net += r.weight || 0;
        e.gross += r.weightF || r.weight || 0;
        net += r.weight || 0; gross += r.weightF || r.weight || 0;
    }
    return { list: DIAS.filter(d => by[d]).map(d => by[d]), net, gross };
}

/** 철근상세+재료표 페이지 분할: [{ rows, last }] */
function detailChunks(rows, per) {
    per = Math.max(5, per | 0 || 40);
    const out = [];
    for (let i = 0; i < rows.length; i += per) out.push({ rows: rows.slice(i, i + per), last: i + per >= rows.length });
    return out;
}

/** 철근상세 + 재료표 고정 배치 페이지 */
function detailPage(p, c, S, meta, chunk, allRows, show) {
    const G = S.general;
    useTitle(G);
    const d = new Drawing({ textHeight: PAPER_TH });
    const info = p.info || {};
    const fr = drawSheetFrame(d, { size: G.size, title: meta.title, projectName: info.projectName, client: info.client, designer: info.designer, contractor: info.contractor, site: info.siteName, name1: c.name, number: meta.number, date: today(), fields: G.fields, dgk: G.dgk });
    const A = fr.area;
    const views = [];
    if (show.table !== false) views.push(safe('재료표', () => tableBlock(chunk.rows, G, { title: '철 근 재 료 표', summary: chunk.last && show.summary !== false ? allRows : null, unitM: show.unitM, grade: show.grade })));
    const tW = views[0] ? 124 : 0;
    const placed = [];
    if (views[0]) {
        const v = views[0];
        const bb = v.d.bbox();
        d.merge(v.d, A.x + A.w - tW - bb.minX, A.y + A.h - bb.maxY);
        placed.push(v);
    }
    if (show.shapes !== false) {
        const cols = Math.max(1, Math.floor((A.w - tW - 10) / 92));
        const sv = shapesBlock(chunk.rows, cols);
        if (sv) {
            const bb = sv.d.bbox();
            const top = A.y + A.h - TITLE_H;
            const sc = Math.min(1, (top - A.y) / Math.max(1, bb.h), (A.w - tW - 10) / Math.max(1, bb.w));
            d.merge(sv.d, A.x - bb.minX * sc, top - bb.maxY * sc, sc);
            drawViewTitle(d, A.x + bb.w * sc / 2, top + 1.5, '철 근 상 세', '', { box: true, shadow: G.titleShadow, th: TITLE_TH });
        }
    }
    if (!scaleFieldText(G.fields)) d.text(15 + 504 * (fr.W - 30) / 811, 10 + 28 / 6, 'NONE', { color: 6, layer: 'FRAME-TEXT', h: 2.4, valign: 'middle' });
    finalize(d, G);
    d.sheetScale = 1;
    d.sheetSize = { w: fr.W, h: fr.H };
    d.title = meta.title;
    return d;
}

// ── 철근상세 + 재료표 장 배치 (본체·기둥부) ──────────────────────────
// 출력 기준 문자 2.5~3mm(용지 mm) 가 되도록 크기를 고정하고 줄이지 않는다.
//  · 재료표는 하나: 높이가 넘치면 직경 단위로 끊어 오른쪽부터 좌우로 나란히 놓는다 (이어지는 열은 제목 없이).
//  · 철근상세는 남는 왼쪽 영역에 채우고, 넘치면 다음 장으로 이어진다.
const DT = {
    shapeTh: 3.6,       // 철근상세 기준 문자 (가장 작은 문자 = 0.7배 ≈ 2.5mm)
    shapeW: 104,        // 철근상세 그림 폭
    tableTh: 2.8,       // 재료표 문자
    rowH: 7,            // 재료표 행 높이
    colScale: 1.25,     // 재료표 열 폭 배율 (기본 열 폭 기준)
    gap: 10,            // 표·그림 사이 간격
};

function detailCols(unitM) {
    const k = DT.colScale;
    // ACulvert 철근재료표: 기호, 직경, 길이, 개수, 총길이, 단위무게, 총무게(TON), 할증(%,TON)
    return [
        { t: '기 호', w: 13 * k }, { t: '직 경', w: 11 * k }, { t: unitM ? '길 이\n(M)' : '길 이\n(MM)', w: 15 * k, align: 'right' }, { t: '개 수', w: 11 * k, align: 'right' },
        { t: '총길이\n(M)', w: 17 * k, align: 'right' }, { t: '단위무게\n(KG/M)', w: 15 * k, align: 'right' }, { t: '총무게\n(TON)', w: 15 * k, align: 'right' },
        { t: '할 증\n(%,TON)', w: 19 * k, align: 'right' },
    ];
}

/** 할증 표기: 0.174(3%) */
function wasteCell(net, gross) {
    if (!(net > 0)) return '';
    const pct = Math.round((gross / net - 1) * 100);
    return `${(gross / 1000).toFixed(3)}(${pct}%)`;
}

/**
 * 재료표 행을 직경 묶음으로: [{ dia, lines:[행...] }] (각 묶음 끝에 소계), 마지막에 총계 묶음.
 * ACulvert 형식: 같은 직경이 이어지면 직경 칸에 ", 소계에 단위무게·총무게(TON)·할증, 총계에 총길이·총무게·할증.
 * totalRows: 총계를 낼 전체 행 (여러 장으로 나뉜 재료표의 마지막 장), 없으면 rows
 */
function detailTableBlocks(rows, unitM, withTotal, totalRows = null) {
    const di = (r) => { const k = DIAS.indexOf(normDia(r.dia)); return k < 0 ? 999 : k; };
    const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => di(a.r) - di(b.r) || a.i - b.i).map(x => x.r);
    const blocks = [];
    let cur = null;
    for (const r of sorted) {
        const k = normDia(r.dia) || r.dia;
        if (!cur || cur.dia !== k) { cur = { dia: k, lines: [], L: 0, W: 0, WF: 0, um: r.unitMass || 0 }; blocks.push(cur); }
        const len = r.length / 1000 * n0(r.count);
        cur.L += len; cur.W += r.weight || 0; cur.WF += r.weightF || r.weight || 0;
        cur.lines.push([r.mark, cur.lines.length ? '"' : r.dia, fmtM(r.length, unitM), fmtNum(r.count), len.toFixed(3), '', '', '']);
    }
    for (const b of blocks) b.lines.push({ cells: ['소   계', '', '', '', b.L.toFixed(3), (b.um || 0).toFixed(3), (b.W / 1000).toFixed(3), wasteCell(b.W, b.WF)], color: 3 });
    const all = totalRows || rows;
    if (withTotal && all.length) {
        const S = summarize(all);
        const L = S.list.reduce((a, e) => a + e.length, 0);
        const lines = [];
        if (totalRows && totalRows.length !== rows.length) {
            for (const e of S.list) lines.push({ cells: ['전체 계', e.dia, '', '', e.length.toFixed(3), '', (e.net / 1000).toFixed(3), wasteCell(e.net, e.gross)], color: 3 });
        }
        lines.push({ cells: ['총   계', '', '', '', L.toFixed(3), '', (S.net / 1000).toFixed(3), (S.gross / 1000).toFixed(3)], color: 2, bold: true });
        blocks.push({ dia: '계', lines });
    }
    return blocks;
}

/** 재료표 열 나누기: 높이 H 안에 들어가도록 직경 묶음 단위로 (한 묶음이 넘치면 그 묶음만 행 단위로 자름) */
function splitTableColumns(blocks, H) {
    const titleH = DT.tableTh * 2.6, headH = DT.rowH * 1.4;
    const maxRows = Math.max(3, Math.floor((H - titleH - headH) / DT.rowH));
    const cols = [];
    let cur = [];
    for (const b of blocks) {
        let lines = b.lines;
        if (cur.length && cur.length + lines.length > maxRows) { cols.push(cur); cur = []; }
        while (lines.length > maxRows) { cols.push(lines.slice(0, maxRows)); lines = lines.slice(maxRows); }
        cur = cur.concat(lines);
    }
    if (cur.length) cols.push(cur);
    return cols;
}

function tableColumnDrawing(lines, G, unitM, first, grade = '') {
    const d = new Drawing({ textHeight: DT.tableTh });
    const titleH = DT.tableTh * 2.6;
    // 이어지는 열은 제목 자리를 비워 머리글 높이를 맞춘다
    drawTable(d, 0, first ? 0 : -titleH, detailCols(unitM), lines, { rowH: DT.rowH, th: DT.tableTh, shadow: G.tableShadow, title: first ? '철 근 재 료 표' : null });
    if (grade) {
        const tW = detailCols(unitM).reduce((a, c) => a + c.w, 0);
        d.text(tW, -titleH + DT.tableTh * 0.8, `(${grade})`, { color: 3, layer: 'TABLE-TEXT', h: DT.tableTh * 0.9, align: 'right', valign: 'bottom' });
    }
    return d;
}

/** 빈 도곽의 배치 영역 (용지 mm) */
function frameArea(G) {
    const d = new Drawing({ textHeight: PAPER_TH });
    return drawSheetFrame(d, { size: G.size, fields: G.fields, dgk: G.dgk }).area;
}

/**
 * 철근상세 장 계획: [{ tables:[Drawing], cells:[{ g, bb, x, y }] }]
 * x, y 는 영역 왼쪽 위 기준 오프셋 (용지 mm).
 */
function planDetailPages(rows, G, show) {
    if (!rows.length) return [];
    useTitle(G);
    const A = frameArea(G);
    const unitM = show.unitM !== false;
    // 재료표 열
    let tcols = [];
    if (show.table !== false) {
        const cols = splitTableColumns(detailTableBlocks(rows, unitM, show.summary !== false), A.h);
        tcols = cols.map((lines, i) => tableColumnDrawing(lines, G, unitM, i === 0, show.grade || ''));
    }
    const tW = detailCols(unitM).reduce((s, c) => s + c.w, 0);
    // 철근상세 그림 (같은 모양 하나씩)
    const cells = show.shapes === false ? [] : groupShapes(rows).map((grp) => {
        const g = new Drawing({ textHeight: DT.shapeTh });
        drawBarShapeGroup(g, grp.rows, { x: 0, y: 0, w: DT.shapeW, th: DT.shapeTh });
        return { g, bb: g.bbox() };
    });
    const pages = [];
    let ti = 0, ci = 0;
    // 표는 좌우로 나란히 (도곽 폭에 들어가는 만큼), 그림은 남는 자리나 다음 장으로
    const maxTablesPerPage = Math.max(1, Math.floor((A.w + DT.gap) / (tW + DT.gap)));
    while (ti < tcols.length || ci < cells.length) {
        const page = { tables: [], cells: [] };
        const nT = Math.min(tcols.length - ti, maxTablesPerPage);
        page.tables = tcols.slice(ti, ti + nT);
        ti += nT;
        const leftW = A.w - (nT ? nT * (tW + DT.gap) : 0);
        const H = A.h - TITLE_H;
        // 그림 채우기 (행 단위, 행 높이 = 그 행에서 가장 큰 그림)
        let y = 0;
        while (ci < cells.length) {
            let x = 0, rowH = 0;
            const row = [];
            while (ci + row.length < cells.length) {
                const c = cells[ci + row.length];
                const w = c.bb.maxX - c.bb.minX, h = c.bb.maxY - c.bb.minY;
                if (x + w > leftW && (row.length || nT)) break;   // 표가 있는 장에서는 표 영역을 넘지 않는다
                row.push({ ...c, x, h });
                x += w + DT.gap;
                rowH = Math.max(rowH, h);
            }
            if (!row.length || (page.cells.length && y + rowH > H)) break;
            for (const c of row) page.cells.push({ g: c.g, bb: c.bb, x: c.x, y });
            ci += row.length;
            y += rowH + DT.gap;
        }
        if (!page.tables.length && !page.cells.length) break;   // 안전장치
        pages.push(page);
    }
    return pages;
}

/** 계획된 한 장을 도곽에 그린다 */
function detailPlannedPage(p, c, S, meta, page) {
    const G = S.general;
    useTitle(G);
    const d = new Drawing({ textHeight: PAPER_TH });
    const info = p.info || {};
    const fr = drawSheetFrame(d, { size: G.size, title: meta.title, projectName: info.projectName, client: info.client, designer: info.designer, contractor: info.contractor, site: info.siteName, name1: c.name, number: meta.number, date: today(), fields: G.fields, dgk: G.dgk });
    const A = fr.area;
    // 재료표: 오른쪽 끝부터 왼쪽으로 첫 열 → 다음 열 (읽는 순서는 왼쪽→오른쪽이 되도록 마지막에 뒤집지 않고 왼쪽부터 놓는다)
    const tbs = page.tables.map(t => ({ t, bb: t.bbox() }));
    const totalW = tbs.reduce((s, x) => s + (x.bb.maxX - x.bb.minX), 0) + Math.max(0, tbs.length - 1) * DT.gap;
    let tx = A.x + A.w - totalW;
    const top = A.y + A.h;
    for (const { t, bb } of tbs) {
        d.merge(t, tx - bb.minX, top);   // 표의 y=0 이 머리(제목) 위
        tx += (bb.maxX - bb.minX) + DT.gap;
    }
    if (page.cells.length) {
        const yTop = A.y + A.h - TITLE_H;
        let wMax = 0;
        for (const cl of page.cells) {
            d.merge(cl.g, A.x + cl.x - cl.bb.minX, yTop - cl.y - cl.bb.maxY);
            wMax = Math.max(wMax, cl.x + (cl.bb.maxX - cl.bb.minX));
        }
        drawViewTitle(d, A.x + wMax / 2, yTop + 1.5, '철 근 상 세', '', { box: true, shadow: G.titleShadow, th: TITLE_TH });
    }
    if (!scaleFieldText(G.fields)) d.text(15 + 504 * (fr.W - 30) / 811, 10 + 28 / 6, 'NONE', { color: 6, layer: 'FRAME-TEXT', h: 2.4, valign: 'middle' });
    finalize(d, G);
    d.sheetScale = 1;
    d.sheetSize = { w: fr.W, h: fr.H };
    d.title = meta.title;
    return d;
}

// ── 날개벽 배근 뷰 ───────────────────────────────────────────────────

function integralFaceView(p, c, key, face, s) {
    const ev = integralElevation(c, key);
    const r = getWingRebar(c, key);
    const f = r[face];
    if (!f) return null;
    const { cover: cv, marks } = wingCoverOf(c, key);
    const d = vd(s);
    const th = d.textHeight;
    const mir = face === 'back';
    const X = (x) => (mir ? ev.L1 - x : x);
    d.pline(ev.poly.map(([x, y]) => [X(x), y]), { color: COLOR.CYAN, layer: 'CONC', closed: true });
    d.line(X(0), 0, X(0), ev.hRoot, { color: COLOR.GREEN, dash: 'hidden', layer: 'HIDDEN' });
    const xs = zonePositions(f.V, 0).filter(x => x < ev.L1 - 1);
    for (const x of xs) d.line(X(x), cv.bottom, X(x), ev.topAt(x) - cv.top, { color: BAR_COLOR, layer: 'REBAR' });
    const ys = zonePositions(f.H, 0).filter(y => y < ev.hRoot - 1);
    const ext = (y) => (y <= ev.hTip ? ev.L1 : ev.L1 * (ev.hRoot - y) / Math.max(1, ev.hRoot - ev.hTip));
    for (const y of ys) d.line(X(-th * 1.5), y, X(Math.max(0, ext(y) - cv.end)), y, { color: BAR_COLOR, layer: 'REBAR' });
    d.dimH(0, ev.L1, 0, -th * 2.5);
    d.dimV(0, ev.hRoot, mir ? ev.L1 : 0, mir ? ev.L1 + th * 2.5 : -th * 2.5);
    const bub = (pt, txt, dia) => {
        const q = [pt[0] + th * 2, pt[1] + th * 1.6];
        d.line(pt[0], pt[1], q[0], q[1] - th * 0.7, { color: COLOR.RED, layer: 'MARK' });
        d.bubble(q[0], q[1], txt, { r: th * 0.7, color: COLOR.RED, textColor: COLOR.GREEN });
        d.text(q[0] + th, q[1], dia || '', { color: COLOR.GREEN, h: th * 0.6, align: 'left', valign: 'middle', layer: 'MARK' });
    };
    if (xs.length) { const x = xs[Math.floor(xs.length / 2)]; bub([X(x), ev.topAt(x) * 0.6], `${marks.main}1`, f.dia && f.dia.v); }
    if (ys.length) { const y = ys[Math.floor(ys.length / 3)]; bub([X(ext(y) * 0.4), y], `${marks.main}2`, f.dia && f.dia.h1); }
    return view(d, s, face === 'front' ? '전 면' : '배 면');
}

function integralSecAView(c, key, s) {
    const ev = integralElevation(c, key);
    const r = getWingRebar(c, key);
    const { cover: cv } = wingCoverOf(c, key);
    const d = vd(s);
    const th = d.textHeight;
    const T1 = ev.T1 || 300, T2 = ev.T2 || 300, H = ev.hRoot;
    d.pline([[0, 0], [T2, 0], [T1, H], [0, H]], { color: COLOR.CYAN, layer: 'CONC', closed: true });
    const xb = (y) => T2 + (T1 - T2) * y / H;
    d.line(cv.front, cv.bottom, cv.front, H - cv.top, { color: BAR_COLOR, layer: 'REBAR' });
    d.line(xb(cv.bottom) - cv.back, cv.bottom, xb(H - cv.top) - cv.back, H - cv.top, { color: BAR_COLOR, layer: 'REBAR' });
    const rr = Math.max(10, th * 0.12);
    for (const y of zonePositions(r.front.H, 0).filter(y => y < H)) d.circle(cv.front + barD(r.front.dia.v), y, rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
    for (const y of zonePositions(r.back.H, 0).filter(y => y < H)) d.circle(xb(y) - cv.back - barD(r.back.dia.v), y, rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
    d.dimH(0, T1, H, H + th * 2);
    d.dimH(0, T2, 0, -th * 2);
    d.dimV(0, H, 0, -th * 2);
    return view(d, s, '단면 A-A');
}

function integralSecBView(p, c, key, s) {
    const wp = wingPlan(p, c, key);
    const r = getWingRebar(c, key);
    const { cover: cv } = wingCoverOf(c, key);
    const d = vd(s);
    const th = d.textHeight;
    // 평면 배치 그대로 회전만 해서 날개벽을 수평으로
    const pv = wingPlanView(wp);
    const Q = pv.Q;
    d.pline(wp.poly.map(Q), { color: COLOR.CYAN, layer: 'CONC', closed: true });
    if (wp.haunch) d.line(...Q(wp.haunch[0]), ...Q(wp.haunch[1]), { color: COLOR.CYAN, layer: 'CONC' });
    const hb = r.back && r.back.dia && r.back.dia.hu ? haunchBarLine(wp, cv) : null;
    // 암거 벽체 (일부)
    const bw = bodyWallPlan(wp, hb);
    for (const sg of [bw.outer, bw.inner, bw.end]) d.line(...Q(sg[0]), ...Q(sg[1]), { color: COLOR.CYAN, layer: 'CONC' });
    d.line(...Q(bw.cut[0]), ...Q(bw.cut[1]), { color: COLOR.GRAY, layer: 'CUT', dash: 'center' });
    if (hb) d.pline(hb.pts.map(Q), { color: BAR_COLOR, layer: 'REBAR' });
    const L = wp.len, T = wp.thick;
    const dev = Math.max(300, 40 * barD(r.front.dia.h1));
    // 수평철근: 암거 벽체 내측 피복까지 연장, 끝 100 꺾음
    for (const fk of ['front', 'back']) {
        const hp = horzBarPlan(wp, cv, fk);
        const off = fk === 'front' ? cv.front : T - cv.back;
        if (hp) d.pline(hp.pts.map(Q), { color: BAR_COLOR, layer: 'REBAR' });
        else d.line(...Q(pv.at(-dev, off)), ...Q(pv.at(L - cv.end, off)), { color: BAR_COLOR, layer: 'REBAR' });
    }
    const rr = Math.max(10, th * 0.12);
    for (const x of zonePositions(r.front.V, 0).filter(x => x < L)) d.circle(...Q(pv.at(x, cv.front + barD(r.front.dia.h1))), rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
    for (const x of zonePositions(r.back.V, 0).filter(x => x < L)) d.circle(...Q(pv.at(x, T - cv.back - barD(r.back.dia.h1))), rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
    const xb = Q(pv.at(L, 0))[0];
    d.dimH(Math.min(0, xb), Math.max(0, xb), 0, -pv.sy * th * 2);
    return view(d, s, '단면 B-B');
}

function wallFaceView(c, key, face, s) {
    const rows = wingRows(c, key);
    const L = wingLen(c, key);
    const r = getWingRebar(c, key);
    const d = vd(s);
    const e = drawWallElevation(d, rows, L, 0, 0, {});
    const ctc = n0(r.std) || 250;
    const cv = 80;
    const yb = (x) => e.botS + (e.botE - e.botS) * x / (L || 1);
    const yt = (x) => e.topS + (e.topE - e.topS) * x / (L || 1);
    for (let x = cv; x <= L - cv + 1e-6; x += ctc) d.line(x, yb(x) + cv, x, yt(x) - cv, { color: BAR_COLOR, layer: 'REBAR' });
    const hz = r.horz && r.horz.wall;
    const hc = n0(hz && hz.ctc) || 300;
    const yMin = Math.max(e.botS, e.botE) + 700, yMax = Math.min(e.topS, e.topE) - cv;
    for (let y = yMin; y <= yMax; y += hc) d.line(cv, y, L - cv, y, { color: BAR_COLOR, layer: 'REBAR' });
    const m = r.main && r.main.wall;
    const th = d.textHeight;
    const q = [L * 0.5 + th * 2, yt(L * 0.5) + th * 2];
    d.line(L * 0.5, yt(L * 0.5) - th, q[0], q[1] - th * 0.7, { color: COLOR.RED, layer: 'MARK' });
    d.bubble(q[0], q[1], `${wingCoverOf(c, key).marks.main}${face === 'back' ? 1 : 2}`, { r: th * 0.7, color: COLOR.RED, textColor: COLOR.GREEN });
    d.text(q[0] + th, q[1], (m && (face === 'back' ? m.back : m.front)) || '', { color: COLOR.GREEN, h: th * 0.6, align: 'left', valign: 'middle', layer: 'MARK' });
    return view(d, s, face === 'back' ? '벽체 배면' : '벽체 전면');
}

/**
 * 옹벽식 저판 배근도 (평면). face: 'top' 상면 / 'bottom' 하면.
 * 국부 좌표: x = 옹벽 길이방향 (시점단면 0 → 종점단면 L), y = 앞굽 끝에서 뒷굽 쪽 거리 (앞굽 끝 0).
 * 단면 폭이 시·종점에서 다르면 직선 보간. 주철근 = 단면 방향 (std 간격), 배력철근 = 길이 방향 (horz.foot.ctc).
 */
function footingPlanView(c, key, face, s, acu = false) {
    const rows = wingRows(c, key);
    const S0 = wallSection(rows[0]), S1 = wallSection(rows[1] || rows[0]);
    const L = wingLen(c, key);
    const r = getWingRebar(c, key);
    const { marks } = wingCoverOf(c, key);
    const d = vd(s);
    const th = d.textHeight;
    const cy = { color: COLOR.CYAN, layer: 'CONC' };
    const hid = { ...cy, dash: 'hidden' };
    const lerp = (a, b, x) => a + (b - a) * x / (L || 1);
    const Wx = (x) => lerp(S0.W, S1.W, x);
    // 단면 좌표 u (뒷굽 끝 0) → y
    const Y = (x, f) => Wx(x) - lerp(f(S0), f(S1), x);
    const edge = (f, st) => d.line(0, Y(0, f), L, Y(L, f), st);
    // 기초 외곽
    d.pline([[0, 0], [L, 0], [L, S1.W], [0, S0.W]], { ...cy, closed: true });
    // 벽체 하단 (상면도: 실선, 하면도: 은선), 전단키 (하면도: 은선)
    const stemSt = face === 'top' ? cy : hid;
    edge(S => S.stem.xb1, stemSt);
    edge(S => S.stem.xb0, stemSt);
    if (face === 'bottom' && S0.key && S1.key) { edge(S => S.key[0][0], hid); edge(S => S.key[1][0], hid); }
    const cv = 80;
    const m = (r.main && r.main.foot) || {};
    const hz = (r.horz && r.horz.foot) || {};
    const ctc = n0(r.std) || 250;
    const mainDia = face === 'top' ? m.top : m.bottom;
    const distDia = face === 'top' ? hz.back : hz.front;
    const hc = n0(hz.ctc) || 300;
    // 주철근 (단면 방향): 상면은 '저판 끊기' 시 벽체 앞면까지
    if (m.place !== false && mainDia) {
        for (let x = cv; x <= L - cv + 1e-6; x += ctc) {
            const y0 = face === 'top' && m.gap ? Y(x, S => S.B2 + S.B3) + cv : cv;
            d.line(x, y0, x, Wx(x) - cv, { color: BAR_COLOR, layer: 'REBAR' });
        }
    }
    // 배력철근 (길이 방향)
    if (distDia) {
        const yMax = Math.min(S0.W, S1.W) - cv;
        for (let y = cv; y <= yMax + 1e-6; y += hc) d.line(cv, y, L - cv, y, { color: OTHER_COLOR, layer: 'REBAR' });
    }
    // 철근 표기
    const xm = L * 0.35, ym = Wx(xm) + th * 2.5;
    if (mainDia) {
        d.line(xm, Wx(xm) - cv, xm, ym - th * 0.7, { color: COLOR.RED, layer: 'MARK' });
        d.bubble(xm, ym, `${marks.main}${face === 'top' ? 3 : 4}`, { r: th * 0.7, color: COLOR.RED, textColor: COLOR.GREEN });
        d.text(xm + th, ym, `${mainDia} CTC ${ctc}`, { color: COLOR.GREEN, h: th * 0.6, align: 'left', valign: 'middle', layer: 'MARK' });
    }
    if (distDia) {
        const yq = cv + hc * Math.max(0, Math.floor(((Math.min(S0.W, S1.W) - 2 * cv) / hc) / 2));
        d.line(L - cv, yq, L + th * 2, yq, { color: COLOR.RED, layer: 'MARK' });
        d.text(L + th * 2.3, yq, `${distDia} CTC ${hc} (배력)`, { color: COLOR.GREEN, h: th * 0.6, align: 'left', valign: 'middle', layer: 'MARK' });
    }
    // 치수
    d.dimH(0, L, 0, -th * 2.2);
    d.dimV(0, S0.W, 0, -th * 2.2);
    if (Math.abs(S1.W - S0.W) > 1) d.dimV(0, S1.W, L, L + th * 9);
    return view(d, s, acu ? (face === 'top' ? '저 판 상 면' : '저 판 하 면') : (face === 'top' ? '저판 상면 배근도' : '저판 하면 배근도'));
}

/** opt = { cycle: 1|2 (주철근 조립도), title } */
function wallSectionRebarView(c, key, end, s, opt = {}) {
    const rows = wingRows(c, key);
    const row = rows[end] || rows[0];
    const r = getWingRebar(c, key);
    const { marks } = wingCoverOf(c, key);
    const sct = wallSection(row);
    const d = vd(s);
    const th = d.textHeight;
    const cy = { color: COLOR.CYAN, layer: 'CONC' };
    d.pline(sct.poly, { ...cy, closed: true });
    if (sct.keyLine) d.pline(sct.keyLine, cy);
    if (sct.leanParts) for (const lp of sct.leanParts) d.pline(lp, { ...cy, closed: true });
    const cv = 80, st = sct.stem;
    const backAt = (y) => st.xb0 + (st.xt0 - st.xb0) * (y - sct.BF1) / ((sct.WH - sct.BF1) || 1);
    const frontAt = (y) => st.xb1 + (st.xt1 - st.xb1) * (y - sct.yJ) / ((sct.WH - sct.yJ) || 1);
    const m = r.main || {};
    const wm = wallMarks(marks);
    const pts = [];
    if (m.wall && m.wall.place) {
        const yb0 = cv, yt0 = sct.WH - cv;
        // 2Cycle: 배면 주철근 상단을 dR 만큼 내린다 (wingBars '벽체 배면 주철근(2Cycle)')
        const ytB = opt.cycle === 2 && n0(m.wall.dR) > 0 ? yt0 - n0(m.wall.dR) : yt0;
        d.pline([[backAt(ytB) + cv, ytB], [st.xb0 + cv, Math.max(yb0, sct.BF1)], [st.xb0 + cv, yb0], [st.xb0 + cv - 400, yb0]], { color: BAR_COLOR, layer: 'REBAR' });
        d.pline([[frontAt(yt0) - cv, yt0], [st.xb1 - cv, sct.yJ], [st.xb1 - cv, yb0], [st.xb1 - cv + 400, yb0]], { color: BAR_COLOR, layer: 'REBAR' });
        const yl = Math.min(sct.WH * 0.6, ytB - 100);
        const two = n0(m.wall.dR) > 0;
        pts.push([[backAt(yl) + cv, yl], `${wm.wall}${opt.cycle === 2 && two ? 2 : 1}`, m.wall.back, -1], [[frontAt(sct.WH * 0.6) - cv, sct.WH * 0.6], `${wm.wall}${two ? 3 : 2}`, m.wall.front, 1]);
        if (opt.cycle && ytB < yt0) d.dimV(ytB, yt0, backAt(yt0) + cv, backAt(yt0) - th * 2, fmtLen(yt0 - ytB));
    }
    if (m.foot && m.foot.place) {
        const yT = (x) => (x <= st.xb0 ? sct.BF2 + (sct.BF1 - sct.BF2) * x / (st.xb0 || 1) : sct.BB1 + (sct.BB2 - sct.BB1) * (x - st.xb1) / ((sct.W - st.xb1) || 1)) - cv;
        d.pline([[cv, yT(cv)], [st.xb0, yT(st.xb0)], [m.foot.gap ? st.xb1 : sct.W - cv, m.foot.gap ? sct.BB1 - cv : yT(sct.W - cv)]], { color: BAR_COLOR, layer: 'REBAR' });
        d.line(cv, cv, sct.W - cv, cv, { color: BAR_COLOR, layer: 'REBAR' });
        const f0 = wm.foot === wm.wall && m.wall && m.wall.place ? (n0(m.wall.dR) > 0 ? 3 : 2) : 0;
        pts.push([[sct.W * 0.2, yT(sct.W * 0.2)], `${wm.foot}${f0 + 1}`, m.foot.top, -1], [[sct.W * 0.75, cv], `${wm.foot}${f0 + 2}`, m.foot.bottom, 1]);
    }
    const hz = r.horz || {};
    const rr = Math.max(10, th * 0.12);
    for (let y = sct.yJ + 100; y < sct.WH - cv; y += n0(hz.wall && hz.wall.ctc) || 300) {
        d.circle(backAt(y) + cv + 25, y, rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
        d.circle(frontAt(y) - cv - 25, y, rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
    }
    for (let x = cv + 100; x < sct.W - cv; x += n0(hz.foot && hz.foot.ctc) || 300) d.circle(x, cv + 25, rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
    for (const [pt, t, dia, sg] of pts) {
        const q = [pt[0] + sg * th * 3, pt[1] + th * 1.5];
        d.line(pt[0], pt[1], q[0] - sg * th * 0.7, q[1], { color: COLOR.RED, layer: 'MARK' });
        d.bubble(q[0], q[1], t, { r: th * 0.7, color: COLOR.RED, textColor: COLOR.GREEN });
        d.text(q[0] + sg * th, q[1], dia || '', { color: COLOR.GREEN, h: th * 0.6, align: sg > 0 ? 'left' : 'right', valign: 'middle', layer: 'MARK' });
    }
    d.dimH(0, sct.W, 0, -th * 2.5);
    d.dimV(0, sct.WH, sct.W, sct.W + th * 2.5);
    return view(d, s, opt.title || (opt.acu ? (end === 0 ? '단면도 (A-A)' : '단면도 (B-B)') : (end === 0 ? '시점 단면도' : '종점 단면도')));
}

/** 옹벽식 주철근 조립도 (시점측/종점측, 1Cycle/2Cycle) */
function wallMainAssemblyView(c, key, end, cycle, s) {
    return wallSectionRebarView(c, key, end, s, { cycle, title: `주철근 조립도 ${end === 0 ? '시점측' : '종점측'} (${cycle}Cycle)` });
}

/** 옹벽식 활동방지벽 상세 (전단키 부근 저판 + 키, ㄷ형 수직철근·수평철근) */
function wallKeyDetailView(c, key, end, s) {
    const row = (wingRows(c, key)[end]) || wingRows(c, key)[0];
    const sct = wallSection(row);
    if (!sct.key) return null;
    const r = getWingRebar(c, key);
    const hz = (r && r.horz && r.horz.key) || {};
    const d = vd(s);
    const th = d.textHeight;
    const cy = { color: COLOR.CYAN, layer: 'CONC' };
    const kp = sct.key;
    const x0 = kp[0][0], x1 = kp[1][0], T = Math.abs(kp[2][1]);
    const yT = (x) => (x <= sct.stem.xb0 ? sct.BF2 + (sct.BF1 - sct.BF2) * x / (sct.stem.xb0 || 1) : x >= sct.stem.xb1 ? sct.BB1 + (sct.BB2 - sct.BB1) * (x - sct.stem.xb1) / ((sct.W - sct.stem.xb1) || 1) : Math.max(sct.BF1, sct.BB1));
    const ext = Math.max(400, (x1 - x0) * 0.8);
    const xa = Math.max(0, x0 - ext), xb = Math.min(sct.W, x1 + ext);
    // 저판 일부 (양끝 절단선) + 활동방지벽
    d.pline([[xa, yT(xa)], [xb, yT(xb)]], cy);
    d.pline([[xa, 0], [x0, 0], [x0, -T], [x1, -T], [x1, 0], [xb, 0]], cy);
    for (const xe of [xa, xb]) if (xe > 0 && xe < sct.W) d.line(xe, -th * 0.3, xe, yT(xe) + th * 0.3, { color: COLOR.CYAN, dash: 'center', layer: 'CENTER' });
    if (xa <= 0) d.line(0, 0, 0, yT(0), cy);
    if (xb >= sct.W) d.line(sct.W, 0, sct.W, yT(sct.W), cy);
    const cv = 80;
    const yTop = Math.min(yT(x0), yT(x1)) - cv;
    const bar = { color: BAR_COLOR, layer: 'REBAR' };
    if (hz.v) {
        d.pline([[x0 + cv, yTop], [x0 + cv, -T + cv], [x1 - cv, -T + cv], [x1 - cv, yTop]], bar);
        const q = [x1 + th * 3, -T / 2];
        d.line(x1 - cv, -T / 2, q[0] - th * 0.7, q[1], { color: COLOR.RED, layer: 'MARK' });
        d.text(q[0], q[1], `${hz.v} CTC ${n0(hz.ctc) || 300}`, { color: COLOR.GREEN, h: th * 0.6, align: 'left', valign: 'middle', layer: 'MARK' });
    }
    if (hz.h) {
        const rr = Math.max(10, th * 0.12);
        const step = n0(hz.ctc) || 300;
        const ys = [];
        for (let y = -T + cv + 25; y < -cv; y += step) ys.push(y);
        for (const y of ys) for (const x of [x0 + cv + 25, x1 - cv - 25]) d.circle(x, y, rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
        if (ys.length) {
            const q = [x0 - th * 3, ys[0]];
            d.line(x0 + cv + 25, ys[0], q[0] + th * 0.7, q[1], { color: COLOR.RED, layer: 'MARK' });
            d.text(q[0], q[1], hz.h, { color: COLOR.GREEN, h: th * 0.6, align: 'right', valign: 'middle', layer: 'MARK' });
        }
    }
    d.dimH(x0, x1, -T, -T - th * 2.5, fmtLen(x1 - x0));
    d.dimV(-T, 0, x0, x0 - th * 5, fmtLen(T));
    return view(d, s, `활동방지벽 상세 (H=${(sct.WH / 1000).toFixed(3)}m)`);
}

// ── 접속슬래브 배근 뷰 ───────────────────────────────────────────────

function approachPlanRebarView(p, c, i, s) {
    const r = getApproachRebar(c, i);
    const Y = approachLayout(p, c, i);
    const L = Y.L;
    const d = vd(s);
    const th = d.textHeight;
    // 도면 좌표: x = u (구조물 길이방향), y = L − (구조물쪽 변에서 거리) → 구조물쪽 변이 위
    const P = (u, y) => [u, L - y];
    const corners = [P(Y.uS(0), 0), P(Y.uE(0), 0), P(Y.uE(L), L), P(Y.uS(L), L)];
    d.pline(corners, { color: COLOR.CYAN, layer: 'CONC', closed: true });
    const xm = (Y.uS(L / 2) + Y.uE(L / 2)) / 2;
    d.line(...P(xm, -th), ...P(xm, L + th), { color: COLOR.CYAN, dash: 'center', layer: 'CENTER' });
    d.text(...P(xm - th, L + th * 0.5), '상 면', { color: COLOR.GREEN, h: th, align: 'right', layer: 'TEXT' });
    d.text(...P(xm + th, L + th * 0.5), '하 면', { color: COLOR.GREEN, h: th, align: 'left', layer: 'TEXT' });
    const bar = (u0, y0, u1, y1) => d.line(...P(u0, y0), ...P(u1, y1), { color: BAR_COLOR, layer: 'REBAR' });
    // 주철근: 상면 = 중심선 왼쪽, 하면 = 오른쪽
    const MT = Y.main.top, MB = Y.main.bottom;
    for (const u of MT.xs) if (u <= xm) bar(u, Y.y0, u, Y.y1);
    for (const u of MB.xs) if (u >= xm) bar(u, Y.y0, u, Y.y1);
    // 끝변과 나란한 주철근: 넓은 쪽 끝변 피복선에서 첫 주철근까지 고르게
    const fan = (M, n, start) => {
        if (!n) return;
        const k = start ? Y.kS : Y.kE;
        const yw = start ? (Y.uS(Y.y0) < Y.uS(Y.y1) ? Y.y0 : Y.y1) : (Y.uE(Y.y0) > Y.uE(Y.y1) ? Y.y0 : Y.y1);
        const uw = start ? Y.uS(yw) + Y.cS : Y.uE(yw) - Y.cE;
        const gap = start ? M.gapS : M.gapE;
        for (let j = 0; j < n; j++) {
            const off = (start ? 1 : -1) * gap * j / n;
            const at = (y) => uw + off + k * (y - yw);
            bar(at(Y.y0), Y.y0, at(Y.y1), Y.y1);
        }
    };
    fan(MT, MT.nFanS, true);
    fan(MB, MB.nFanE, false);
    // 수평철근: 위치마다 끝변 피복선 사이
    Y.horz.top.ys.forEach(y => bar(Y.uS(y) + Y.cS, y, xm, y));
    Y.horz.bottom.ys.forEach(y => bar(xm, y, Y.uE(y) - Y.cE, y));
    const bub = (pt, txt, dia, q) => {
        d.line(pt[0], pt[1], q[0], q[1], { color: COLOR.RED, layer: 'MARK' });
        d.bubble(q[0], q[1], txt, { r: th * 0.8, color: COLOR.RED, textColor: COLOR.GREEN });
        d.text(q[0], q[1] - th, dia, { color: COLOR.GREEN, h: th * 0.6, valign: 'top', layer: 'MARK' });
    };
    const uT = MT.xs[Math.min(2, MT.xs.length - 1)] || xm, uB = MB.xs[Math.max(0, MB.xs.length - 3)] || xm;
    bub(P(uT, L * 0.7), 'AS1', r.main.top.dia, P(uT, L + th * 6));
    bub(P(uB, L * 0.7), 'AS2', r.main.bottom.dia, P(uB, L + th * 6));
    const yh = Y.horz.top.ys[1] ?? Y.y0, yb = Y.horz.bottom.ys[1] ?? Y.y0;
    bub(P((Y.uS(yh) + xm) / 2, yh), 'AH1', r.horz.top.dia, P(Math.min(Y.uS(0), Y.uS(L)) - th * 3, L * 0.3));
    bub(P((Y.uE(yb) + xm) / 2, yb), 'AH2', r.horz.bottom.dia, P(Math.max(Y.uE(0), Y.uE(L)) + th * 3, L * 0.3));
    // 치수: 구조물쪽 변(아래) · 바깥 변(위) 길이, 슬래브 길이
    d.dimH(Y.uS(0), Y.uE(0), L, L + th * 3);
    d.dimH(Y.uS(L), Y.uE(L), 0, -th * 2.5);
    d.dimV(0, L, Math.min(Y.uS(0), Y.uS(L)), Math.min(Y.uS(0), Y.uS(L)) - th * 4.5);
    return view(d, s, '평 면 도');
}

function approachSecRebarView(p, c, i, s, title = '단면 B-B') {
    const D = approachDims(p, c, i);
    const r = getApproachRebar(c, i);
    const g = sectionGeom(c, 0);
    const sec = approachSection(c, D.a, g);
    const d = vd(s);
    const th = d.textHeight;
    const cv = r.cover;
    d.pline(sec.slab, { color: COLOR.CYAN, layer: 'CONC', closed: true });
    d.pline(sec.bracket, { color: COLOR.CYAN, layer: 'CONC', closed: true });
    d.line(0, sec.yBr - 1200, 0, g.Htot, { color: COLOR.CYAN, layer: 'CONC' });
    const yTop = (x) => sec.topAt(x), yBot = (x) => sec.topAt(x) - sec.thick(x);
    const sx = [sec.x0 + cv.side, sec.x1 - cv.side];
    d.line(sx[0], yTop(sx[0]) - cv.top, sx[1], yTop(sx[1]) - cv.top, { color: BAR_COLOR, layer: 'REBAR' });
    d.line(sx[0], yBot(sx[0]) + cv.bottom, sx[1], yBot(sx[1]) + cv.bottom, { color: BAR_COLOR, layer: 'REBAR' });
    const rr = Math.max(12, th * 0.1);
    const ht = n0(r.horz.top.ctc) || 300, hb = n0(r.horz.bottom.ctc) || 150;
    for (let x = sx[0]; x <= sx[1]; x += ht) d.circle(x, yTop(x) - cv.top - barD(r.main.top.dia), rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
    for (let x = sx[0]; x <= sx[1]; x += hb) d.circle(x, yBot(x) + cv.bottom + barD(r.main.bottom.dia), rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
    if (r.shear.dia) for (let x = sx[0] + 150; x < sx[1]; x += n0(r.shear.ctc) || 300) d.line(x, yBot(x) + cv.bottom - 20, x, yTop(x) - cv.top + 20, { color: COLOR.YELLOW, layer: 'REBAR' });
    d.dimH(sec.x0, sec.x1, sec.topFar, Math.max(sec.topNear, sec.topFar) + th * 2);
    d.dimV(yBot(sec.x1), yTop(sec.x1), sec.x1, sec.x1 + th * 2.4);
    return view(d, s, title);
}

/**
 * 재료표에서 날개벽 key 의 행.
 * (wingBars 의 desc 에 날개벽 이름이 빠져 있어 — `{ desc: name+…, ...o }` 순서 — 같은 블록의 날개벽 행을 생성 순서로 나눈다.)
 */
function wingScheduleRows(p, c, key, blockRows) {
    const all = blockRows.filter(r => r.cat === '날개벽');
    const named = all.filter(r => String(r.desc || '').startsWith(WING_NAMES[key]));
    if (named.length) return named;
    const bi = wingBlock(c, key);
    const ws = installedWings(c).filter(w => wingBlock(c, w.key) === bi);
    const counts = ws.map(w => safe('wingBars', () => wingBars(p, c, w.key).filter(o => o.count > 0 && o.dia).length) || 0);
    const tot = counts.reduce((a, b) => a + b, 0);
    const k = ws.findIndex(w => w.key === key);
    if (k < 0) return [];
    if (tot === all.length) {
        const start = counts.slice(0, k).reduce((a, b) => a + b, 0);
        return all.slice(start, start + counts[k]);
    }
    // 사용자가 행을 고친 경우: 설명이 일치하는 행 (중복 시 앞쪽)
    const descs = new Set((safe('wingBars', () => wingBars(p, c, key)) || []).map(o => o.desc));
    return ws.length === 1 ? all : all.filter(r => descs.has(r.desc));
}

/** 브래킷 / 다우웰바 상세 (구조물 외면 부근만) */
/** 접속슬래브 단면 A-A (구조물 길이방향 = 폭 Wa 방향 단면, ACulvert '측면도'): 주철근 점, 수평철근 선 */
function approachSecARebarView(p, c, i, s, title = '단면 A-A') {
    const D = approachDims(p, c, i);
    const r = getApproachRebar(c, i);
    const Y = approachLayout(p, c, i);
    // 구조물쪽 변(y = 0) 단면 — ACulvert '측면도'
    const x0 = Y.uS(0), W = Y.uE(0), t = Math.max(D.H1, D.H2);
    const d = vd(s);
    const th = d.textHeight;
    const cv = r.cover;
    d.pline([[x0, 0], [W, 0], [W, t], [x0, t]], { color: COLOR.CYAN, layer: 'CONC', closed: true });
    const dT = barD(r.main.top.dia), dB = barD(r.main.bottom.dia);
    const hT = barD(r.horz.top.dia), hB = barD(r.horz.bottom.dia);
    // 수평철근 (폭 방향 선) — 주철근 안쪽, 끝변 피복선 사이
    const yHT = t - cv.top - dT - hT / 2, yHB = cv.bottom + dB + hB / 2;
    const ha = Y.uS(Y.y0) + Y.cS, hb = Y.uE(Y.y0) - Y.cE;
    d.line(ha, yHT, hb, yHT, { color: BAR_COLOR, layer: 'REBAR' });
    d.line(ha, yHB, hb, yHB, { color: BAR_COLOR, layer: 'REBAR' });
    // 주철근 (점)
    const rr = Math.max(12, th * 0.1);
    const MT = Y.main.top, MB = Y.main.bottom;
    for (const x of MT.xs) d.circle(x, t - cv.top - dT / 2, rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
    for (const x of MB.xs) d.circle(x, cv.bottom + dB / 2, rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' });
    const lt = MT.xs[1] ?? MT.xs[0] ?? x0, lb = MB.xs[MB.xs.length - 2] ?? W;
    d.leader([[lt, t - cv.top], [lt + th * 2, t + th * 2]], `주철근(상면) ${r.main.top.dia} @${MT.ctc}`, { color: COLOR.GREEN, h: th * 0.6 });
    d.leader([[lb, cv.bottom], [lb - th * 2, -th * 2]], `주철근(하면) ${r.main.bottom.dia} @${MB.ctc}`, { color: COLOR.GREEN, h: th * 0.6 });
    // 간격 치수: 끝 ~ 첫 철근, 첫 간격, n@ctc, 끝 간격, 끝 (ACulvert '70 193 29@250=7.250 192 44')
    const chain = (xs, ctc, y, yd) => {
        if (xs.length < 2) return;
        const pts = [x0, ...xs, W];
        let k = 0;
        while (k < pts.length - 1) {
            let j = k + 1;
            const step = pts[k + 1] - pts[k];
            if (k > 0 && Math.abs(step - ctc) < 1) { while (j < pts.length - 1 && Math.abs(pts[j + 1] - pts[j] - ctc) < 1) j++; }
            const n = j - k, len = pts[j] - pts[k];
            const txt = n > 1 ? `${n}@${ctc}=${fmtM(len, true)}` : String(Math.round(len));
            if (len > 0.5) d.dimH(pts[k], pts[j], y, yd, txt, { h: th * 0.55 });
            k = j;
        }
    };
    chain(MT.xs, MT.ctc, t, t + th * 4.2);
    d.dimH(x0, W, t, t + th * 6, undefined, { h: th * 0.7 });
    chain(MB.xs, MB.ctc, 0, -th * 4.2);
    d.dimV(0, t, W, W + th * 2, undefined, { h: th * 0.6 });
    return view(d, s, title);
}

/** 다웰바 상세 (접속슬래브 ↔ 브래킷): 길이, 직경, 간격, 한쪽 절반 스티로폼(슬리브) — ACulvert '다웰바 상세도' */
function dowelDetailView(a, s) {
    const dw = a.dowel || {};
    const L = n0(dw.len) || 1000, dia = dw.dia || 'D25', ctc = n0(dw.ctc) || 400;
    const dd = barD(dia) || 25;
    const d = vd(s);
    const th = d.textHeight;
    // 암거타입(또는 짧은 다웰바): 브래킷에 세워 묻고 슬래브 쪽은 강관 슬리브 — ACulvert '다웰바 상세도' (STA237: D25@400 L=400, ST PIPE Ø60×300, TAR PAPER 4-LAYER, 스티로폼 t=20mm)
    if (dowelVertical(dw)) {
        const b = a.bracket || {};
        const bW = n0(b.bW) || 300, bH2 = n0(b.bH2) || 300, bH3 = n0(b.bH3), H2 = n0(a.H2) || n0(a.H1) || 400;
        const St = Math.max(10, n0(a.St) || 20), tp = 20;
        const cy = { color: COLOR.CYAN, layer: 'CONC' }, gr = { color: COLOR.GREEN, h: th * 0.6 };
        const xr = bW + Math.max(400, bW);                       // 슬래브 절단 위치
        // 벽체 외면 · 브래킷
        d.pline([[0, tp + H2 + 250], [0, 0], [bW, 0], [bW, -bH2], [0, -bH2 - bH3], [0, -bH2 - bH3 - 250]], cy);
        d.pline([[-th * 0.4, -bH2 - bH3 - 250], [th * 0.4, -bH2 - bH3 - 250]], { color: COLOR.GRAY, layer: 'CUT' });
        // 접속슬래브 (브래킷 위, 벽체와 St 이격)
        d.pline([[xr, tp], [St, tp], [St, tp + H2], [xr, tp + H2]], cy);
        d.pline([[xr, tp - th * 0.3], [xr, tp + H2 * 0.45], [xr + th * 0.4, tp + H2 * 0.5], [xr - th * 0.4, tp + H2 * 0.55], [xr, tp + H2 * 0.6], [xr, tp + H2 + th * 0.3]], cy);
        // 스티로폼 (벽체 ~ 슬래브 끝)
        d.pline([[0, 0], [St, 0], [St, tp + H2], [0, tp + H2]], { color: COLOR.YELLOW, layer: 'FILL', closed: true });
        d.line(St / 2, 0, St / 2, tp + H2, { color: COLOR.YELLOW, layer: 'FILL' });
        // 다웰바 (세움): 절반은 브래킷, 절반은 슬래브
        const xd = (St + bW) / 2, y0 = -L / 2, y1 = L / 2;
        d.pline([[xd - dd / 2, y0], [xd + dd / 2, y0], [xd + dd / 2, y1], [xd - dd / 2, y1]], { color: COLOR.MAGENTA, layer: 'REBAR', closed: true });
        // 강관 슬리브 (슬래브 안)
        const pD = 60, pL = Math.max(100, Math.min(300, H2 - 50));
        d.pline([[xd - pD / 2, tp], [xd - pD / 2, tp + pL], [xd + pD / 2, tp + pL], [xd + pD / 2, tp]], { color: BAR_COLOR, layer: 'REBAR' });
        // TAR PAPER (브래킷 상면, 강관 양옆)
        for (const [xa, xb] of [[St, xd - pD / 2], [xd + pD / 2, bW]]) {
            if (xb - xa < 5) continue;
            d.pline([[xa, 0], [xb, 0], [xb, tp], [xa, tp]], { color: COLOR.BLUE, layer: 'FILL', closed: true });
            d.line(xa, tp / 2, xb, tp / 2, { color: COLOR.BLUE, layer: 'FILL' });
        }
        const xl = -th * 9;
        d.leader([[St / 2, tp + H2 * 0.8], [xl + th * 6, tp + H2 + th * 2.4], [xl, tp + H2 + th * 2.4]], `스티로폼 t=${Math.round(St)}mm`, gr);
        d.leader([[xd, y1 - 20], [xl + th * 6, tp + H2 * 0.75], [xl, tp + H2 * 0.75]], `다웰바 ${dia}@${ctc}`, gr);
        d.leader([[xd - pD / 2, tp + pL * 0.5], [xl + th * 6, tp + H2 * 0.3], [xl, tp + H2 * 0.3]], `ST PIPE Ø${pD}×${pL}`, gr);
        d.leader([[(St + xd - pD / 2) / 2, tp / 2], [xl + th * 6, -th * 2.4], [xl, -th * 2.4]], 'TAR PAPER 4-LAYER', gr);
        d.dimV(y0, y1, xr, xr + th * 2.6, `L = ${Math.round(L)}`, { h: th * 0.6 });
        d.dimH(0, St, tp + H2, tp + H2 + th * 1.6, String(Math.round(St)), { h: th * 0.55 });
        d.dimH(0, bW, -bH2 - bH3, -bH2 - bH3 - 250 - th * 1.2, undefined, { h: th * 0.55 });
        return view(d, s, '다웰바 상세도');
    }
    const H = Math.max(200, dd * 8);
    // 이음부 (줄눈) 와 양쪽 콘크리트
    const gap = 20;
    d.pline([[-L / 2 - 150, -H / 2], [-gap / 2, -H / 2], [-gap / 2, H / 2], [-L / 2 - 150, H / 2]], { color: COLOR.CYAN, layer: 'CONC' });
    d.pline([[L / 2 + 150, -H / 2], [gap / 2, -H / 2], [gap / 2, H / 2], [L / 2 + 150, H / 2]], { color: COLOR.CYAN, layer: 'CONC' });
    d.pline([[-gap / 2, -H / 2], [gap / 2, -H / 2], [gap / 2, H / 2], [-gap / 2, H / 2]], { color: COLOR.YELLOW, layer: 'CONC', closed: true });
    // 다웰바
    d.pline([[-L / 2, -dd / 2], [L / 2, -dd / 2], [L / 2, dd / 2], [-L / 2, dd / 2]], { color: COLOR.MAGENTA, layer: 'REBAR', closed: true });
    // 신축측 절반: 스티로폼(슬리브) — 해치 대신 바깥 사각형
    const sl = dd * 1.6;
    d.pline([[gap / 2, -sl / 2], [L / 2 + 20, -sl / 2], [L / 2 + 20, sl / 2], [gap / 2, sl / 2]], { color: COLOR.GREEN, layer: 'MARK', closed: true, dash: 'hidden' });
    d.leader([[L / 4, sl / 2], [L / 4 + th * 2, H / 2 + th * 2]], '스티로폼 (또는 슬리브)', { color: COLOR.GREEN, h: th * 0.4 });
    d.leader([[-L / 4, dd / 2], [-L / 4 - th * 2, H / 2 + th * 2]], `다웰바 ${dia} CTC ${ctc}`, { color: COLOR.GREEN, h: th * 0.4 });
    d.dimH(-L / 2, 0, -H / 2, -H / 2 - th * 2.4, undefined, { h: th * 0.55 });
    d.dimH(0, L / 2, -H / 2, -H / 2 - th * 2.4, undefined, { h: th * 0.55 });
    d.dimH(-L / 2, L / 2, -H / 2, -H / 2 - th * 4.2, `L = ${L}`, { h: th * 0.6 });
    return view(d, s, '다웰바 상세도');
}

function approachBracketView(c, a, s, withDowel = true, ctx = null, title = '브래킷 및 다우웰바 상세') {
    const g = sectionGeom(c, 0);
    const sec = approachSection(c, a, g);
    const b = a.bracket || {};
    const d = vd(s);
    const th = d.textHeight;
    const cy = { color: COLOR.CYAN, layer: 'CONC' };
    const L = Math.min(sec.x1, sec.x0 + 1500);
    const yTop = (x) => sec.topAt(x), yBot = (x) => sec.topAt(x) - sec.thick(x);
    d.pline(sec.bracket, { ...cy, closed: true });
    let bb0 = null;
    if (ctx) { try { bb0 = bracketBars(ctx.p, c, ctx.i); } catch (e) { bb0 = null; } }
    const tw = /우/.test(a.side || '') ? n0(g.WR) : n0(g.WL);
    const yLow = Math.min(sec.yBr - n0(b.bH2) - n0(b.bH3) - 600, bb0 && bb0.main ? bb0.main.pts[bb0.main.pts.length - 1][1] - 300 : Infinity);
    d.line(0, yLow, 0, g.Htot, cy);
    if (bb0 && tw > 0) {
        d.line(-tw, yLow, -tw, g.Htot, cy);
        d.line(0, g.Htot, -tw, g.Htot, cy);
        d.pline([[0, yLow], [-tw * 0.45, yLow], [-tw * 0.5, yLow + th * 0.4], [-tw * 0.5, yLow - th * 0.4], [-tw * 0.55, yLow], [-tw, yLow]], cy);
    } else d.line(0, g.Htot, -600, g.Htot, cy);
    d.pline([[L, yBot(L)], [sec.x0, yBot(sec.x0)], [sec.x0, yTop(sec.x0)], [L, yTop(L)]], cy);
    const ym = (yTop(L) + yBot(L)) / 2;
    d.pline([[L, yBot(L) - th * 0.3], [L, ym - th * 0.3], [L + th * 0.4, ym], [L - th * 0.4, ym + th * 0.2], [L, ym + th * 0.5], [L, yTop(L) + th * 0.3]], cy);
    if (withDowel) {
        const dw = a.dowel || {};
        const yD = sec.yBr + n0(a.H2) / 2;
        const dl = Math.min(n0(dw.len) || 1000, 1400);
        if (dowelVertical(dw)) {
            const xd = (sec.x0 + n0(b.bW)) / 2;
            d.line(xd, sec.yBr - dl / 2, xd, sec.yBr + dl / 2, { color: COLOR.MAGENTA, layer: 'REBAR', width: 2 });
            d.leader([[xd, sec.yBr + dl * 0.4], [xd + th * 2, yTop(sec.x0) + th * 2.5]], `다웰바 ${dw.dia || ''} CTC ${dw.ctc || ''}`, { color: COLOR.GREEN });
        } else {
            d.line(sec.x0 - Math.min(dl / 2, sec.x0 + n0(b.bW)), yD, sec.x0 + dl / 2, yD, { color: COLOR.MAGENTA, layer: 'REBAR', width: 2 });
            d.leader([[sec.x0 + dl * 0.3, yD], [sec.x0 + dl * 0.3 + th * 2, yTop(sec.x0) + th * 2.5]], `다웰바 ${dw.dia || ''} CTC ${dw.ctc || ''}`, { color: COLOR.GREEN });
        }
    }
    // 브래킷 철근 (BR: 주철근·폐합스터럽·수평철근), 기호는 재료표 행과 같게
    if (ctx) {
        const bb = bb0;
        if (bb) {
            const markOf = (re) => { const r = (ctx.rows || []).find(x => re.test(x.desc || '')); return r ? r.mark : ''; };
            const rb = { color: BAR_COLOR, layer: 'REBAR' };
            const hT = th * 0.55;
            if (bb.main) {
                d.pline(bb.main.pts, rb);
                const q = bb.main.pts[1];
                d.leader([[q[0] - th * 0.5, q[1]], [q[0] + th * 2.5, sec.yBr + th * 3.2]], `${markOf(/브래킷 주철근/)} ${bb.main.dia} C.T.C ${Math.round(bb.main.ctc)}`.trim(), { color: COLOR.GREEN, h: hT });
            }
            bb.stirrups.forEach((sp, k) => {
                d.line(sp.x0, sp.y, sp.x1, sp.y, { ...rb, color: COLOR.RED });
                if (k === bb.stirrups.length - 1) d.leader([[sp.x0 + 40, sp.y], [sp.x0 - th * 3, sp.y - th * 2.5]], `${markOf(/브래킷 폐합스터럽/)} ${sp.dia} (${bb.stirrups.length}단)`.trim(), { color: COLOR.GREEN, h: hT });
            });
            const rr = Math.max(10, th * 0.08);
            bb.horz.forEach(hz => d.circle(hz.pt[0], hz.pt[1], rr, { color: BAR_COLOR, fill: BAR_COLOR, layer: 'REBAR' }));
            // 폐합스터럽 깊이 치수 (브래킷 상단 기준)
            let yPrev = sec.yBr;
            const xd = n0(b.bW) + th * 3.2;
            for (const sp of bb.stirrups) { d.dimV(sp.y, yPrev, n0(b.bW), xd, String(Math.round(yPrev - sp.y)), { h: th * 0.5 }); yPrev = sp.y; }
        }
    }
    d.dimH(0, n0(b.bW), sec.yBr - n0(b.bH2) - n0(b.bH3), sec.yBr - n0(b.bH2) - n0(b.bH3) - th * 2.4);
    d.dimV(sec.yBr - n0(b.bH2), sec.yBr, n0(b.bW), n0(b.bW) + th * 1.5);
    d.dimV(yBot(sec.x0), yTop(sec.x0), sec.x0, -th * 2.6);
    d.dimH(0, sec.x0, yTop(sec.x0), yTop(sec.x0) + th * 2.2);
    return view(d, s, title);
}

/** 본체 브래킷 상세 (일반도·구조도) — 형상이 같은 접속슬래브 브래킷은 하나로 (ACulvert 일반도(1)·구조도(1) '브래킷 상세 S=1:30') */
function bodyBracketViews(p, c, s, rowsOf) {
    if (!hasApproach(c)) return [];
    const g = sectionGeom(c, 0);
    const nbk = blocks(c).length;
    const seen = new Map();
    getApproach(c).list.forEach((a, i) => {
        const tw = /우/.test(a.side || '') ? n0(g.WR) : n0(g.WL);
        const k = JSON.stringify([a.bracket || {}, tw, rowsOf ? (a.rebar && a.rebar.bracket) || null : null]);
        if (!seen.has(k)) seen.set(k, { a, i, list: [] });
        seen.get(k).list.push(i + 1);
    });
    const many = seen.size > 1;
    return [...seen.values()].map(({ a, i, list }) => safe('브래킷 상세', () => {
        let ctx = null;
        if (rowsOf) {
            const bi = Math.max(0, Math.min(nbk - 1, ((a.s && a.s.ref) | 0) - 1));
            const rows = rowsOf(bi).filter(r => r.cat === '접속슬래브' && String(r.desc || '').startsWith(`접속슬래브${i + 1}(`));
            ctx = { p, i, rows };
        }
        return approachBracketView(c, a, s, false, ctx, `브래킷 상세${many ? ` (접속슬래브 ${list.join(',')})` : ''}`);
    }));
}

// ── 시트 목록 ────────────────────────────────────────────────────────

const isDowelRow = (r) => /신축이음 다웰바/.test(String(r.desc || ''));

function blockLabel(list, nb, always = false) {
    if (nb <= 1 && !always) return '';
    return `BLOCK${list.map(b => b + 1).join(',')} `;
}

/**
 * 시트 목록.
 * opts: { culverts: [ci...] (생략 시 전체) }
 */
export function listSheets(p, opts = {}) {
    const groups = [];
    let no = 0;
    const want = opts.culverts ? new Set(opts.culverts) : null;
    (p.culverts || []).forEach((c, ci) => {
        if (want && !want.has(ci)) return;
        const S = drawingSettings(p, ci);
        const G = S.general;
        const nb = blocks(c).length;
        const rowsMemo = new Map();
        const rowsOf = (bi) => { if (!rowsMemo.has(bi)) rowsMemo.set(bi, safe(`철근제원 BLOCK${bi + 1}`, () => scheduleRows(p, c, bi)) || []); return rowsMemo.get(bi); };
        // 철근 직경 출력 표기 (fy ≥ 400 → H): 접속슬래브 도면은 접속슬래브 fy, 그 외는 본체 fy. 철근 기호(재료표 기호와 같은 낱말)는 그대로
        let markSet = null;
        const marks = () => {
            if (!markSet) { markSet = new Set(); for (let bi = 0; bi < nb; bi++) for (const r of rowsOf(bi)) if (r.mark) markSet.add(String(r.mark)); }
            return markSet;
        };
        const hSheet = (d, title) => {
            const fy = fyOfCat(p, /접속슬래브/.test(title) ? '접속슬래브' : /옹벽식/.test(title) ? '옹벽' : '');
            if (!d || !(fy >= 400) || !Array.isArray(d.entities)) return d;
            const ms = marks();
            for (const e of d.entities) if (e.type === 'text') e.str = hText(e.str, fy, ms);   // 철근 기호는 ms 로 걸러진다
            return d;
        };
        const serial = (p.output && p.output.drawing && p.output.drawing.general && p.output.drawing.general.serial) || G.serial || '전체';
        if (serial !== '전체') no = 0;
        const catNo = {};
        const mkItem = (category, title, build) => {
            const n = String(serial === '분류별' ? (catNo[category] = (catNo[category] || 0) + 1) : ++no).padStart(3, '0');
            const meta = { no: n, title, number: `${G.prefix || ''}${n}`, fileName: '' };
            return { no: n, title, ci, category, key: `${ci}|${category}|${title}`, number: meta.number, build: () => hSheet(build(meta), title) };
        };
        const gen = [], str = [], etc = [];
        const Sg = S.gen, Ss = S.struct;

        // ── 일반도 ──
        const v1 = (bisForSection) => {
            const vs = [];
            if (Sg.show.plan) vs.push(safe('평면도', () => planView(p, c, Sg)));
            if (Sg.show.section) {
                for (const ds of distinctSections(c, bisForSection)) {
                    const lbl = distinctSections(c, blocks(c).map(b => b.index)).length > 1 ? ` (BLOCK${ds.list.map(b => b + 1).join(',')})` : '';
                    vs.push(safe('표준단면도', () => sectionView(p, c, ds.bi, Sg.scales.base, `표준단면도${lbl}`, { annot: true })));
                }
            }
            if (Sg.show.profile) vs.push(safe('종단면도', () => profileView(p, c, Sg)));
            return vs;
        };
        const details = () => {
            const vs = [];
            if (Sg.show.cjoint) vs.push(safe('시공이음', () => cjointView(c, Sg)));
            if (nb > 1) {
                if (Sg.show.expTop && sectionGeom(c, 0).kind !== 'U') vs.push(safe('신축이음 상부', () => expJointView(p, c, 'top', Sg)));
                if (Sg.show.expBottom) vs.push(safe('신축이음 하부', () => expJointView(p, c, 'bottom', Sg)));
                if (Sg.show.expWall) vs.push(safe('신축이음 벽체', () => expJointView(p, c, 'wall', Sg)));
            }
            if (Sg.show.column) vs.push(safe('기둥', () => columnView(c, Sg)));
            if (Sg.show.rail) vs.push(safe('난간벽', () => railView(c, 'rail', Sg.scales.rail, '난간벽 상세')));
            if (Sg.show.cut) vs.push(safe('차수벽', () => railView(c, 'cut', Sg.scales.cut, '차수벽 상세')));
            if (Sg.show.bracket !== false) vs.push(...bodyBracketViews(p, c, Sg.scales.bracket || 30, null));
            if (Sg.show.gutter) vs.push(safe('측구', () => gutterView(p, c, Sg.scales.gutter || 30)));
            return vs;
        };
        const page2 = () => [...wingGeneralViews(p, c, Sg), ...approachGeneralViews(p, c, Sg), safe('토공', () => earthView(p, c, Sg))];
        const allB = blocks(c).map(b => b.index);
        const note = () => (Sg.show.note ? safe('노트', () => notes(p, c, G, 'gen')) : null);
        const nm = c.name || `암거${ci + 1}`;
        if (Sg.onePage) {
            gen.push(mkItem('일반도', `${nm} 일반도`, (m) => composeSheet(p, c, S, m, [...v1(allB), ...details(), ...page2(), note()])));
        } else if (Sg.page === 'block' && nb > 1) {
            gen.push(mkItem('일반도', `${nm} 일반도(1)`, (m) => composeSheet(p, c, S, m, [Sg.show.plan ? safe('평면도', () => planView(p, c, Sg)) : null, Sg.show.profile ? safe('종단면도', () => profileView(p, c, Sg)) : null, note()])));
            const per = Math.max(1, Sg.blockN | 0);
            let k = 2;
            for (let i = 0; i < nb; i += per) {
                const list = allB.slice(i, i + per);
                gen.push(mkItem('일반도', `${nm} 일반도(${k++})`, (m) => composeSheet(p, c, S, m, [
                    ...(Sg.show.section ? list.map(bi => safe('표준단면도', () => sectionView(p, c, bi, Sg.scales.base, `표준단면도 (BLOCK${bi + 1})`, { annot: true }))) : []),
                    ...(i === 0 ? details() : []),
                ])));
            }
            const v2 = page2();
            if (v2.some(Boolean)) gen.push(mkItem('일반도', `${nm} 일반도(${k})`, (m) => composeSheet(p, c, S, m, page2())));
        } else {
            gen.push(mkItem('일반도', `${nm} 일반도(1)`, (m) => composeSheet(p, c, S, m, [...v1(allB), ...details(), note()])));
            const has2 = installedWings(c).length || hasApproach(c) || (SCR.earth && Sg.show.earth);
            if (has2) gen.push(mkItem('일반도', `${nm} 일반도(2)`, (m) => composeSheet(p, c, S, m, page2())));
        }

        // ── 구조도 ──
        let units = allB.map(bi => [bi]);
        if (Ss.page === 'merge') {
            const sig = new Map();
            for (const bi of allB) {
                const k = JSON.stringify(sectionOf(c, bi)) + JSON.stringify(rowsOf(bi).filter(r => BODY_CATS.includes(r.cat)).map(r => [r.mark, r.dia, r.length, r.count]));
                if (sig.has(k)) sig.get(k).push(bi); else sig.set(k, [bi]);
            }
            units = [...sig.values()];
        }
        for (const list of units) {
            const bi = list[0];
            const lbl = blockLabel(list, nb, !!Ss.acuLayout);
            let k = 1;
            const T = () => `${lbl}구조도 (${k++})`;
            const st = getSettings(c, bi);
            const cycs = cyclesOf(st).filter(cy => Ss.show[`c${cy}`] !== false);
            const first = list === units[0] || !Ss.acuLayout;      // ACulvert: 공통 뷰는 첫 BLOCK 에만
            // (1) 주철근 조립도
            // 열 묶음 (P3-12, ACulvert 구조도 (1)): 0 = 일반도·표준단면도·BMD·SFD, 1 = 주철근 조립도 (세로로), 2 = 상세·노트·표
            const inCol = (k, v) => { for (const x of [].concat(v)) if (x && Ss.colLayout !== false) x.col = k; return v; };
            const colOf = (v) => (!v ? v : inCol(/^(일 반 도|일반단면도|표준단면도|BMD|SFD)/.test(v.title || '') ? 0 : /CYCLE - /.test(v.title || '') ? 1 : 2, v));
            str.push(mkItem('구조도', T(), (m) => composeSheet(p, c, S, m, [
                Ss.show.genSection ? safe('일반단면도', () => sectionView(p, c, bi, Ss.scales.genSection, Ss.acuLayout ? '일 반 도' : '일반단면도')) : null,
                Ss.acuLayout && Ss.show.planSection ? safe('표준단면도', () => sectionView(p, c, bi, Ss.scales.std, '표준단면도')) : null,
                ...cycs.flatMap((cy, ci2) => [safe(`주철근 ${cy}C`, () => { const v = mainAssemblyView(p, c, bi, cy, Ss); if (v && Ss.acuLayout && ci2 === 0) v.title = `주 철 근 조 립 도 : ${v.title}`; return v; }), ...skewZones(c, bi).map(z => safe(`주철근 ${cy}C ${z}`, () => mainAssemblyView(p, c, bi, cy, Ss, z))),
                    Ss.show.altLap && cycs.length === 1 ? safe(`주철근 ${cy}C 교대`, () => mainAssemblyView(p, c, bi, cy, Ss, 'straight', true)) : null]),
                Ss.show.bmd && first ? safe('BMD', () => forceView(p, c, bi, 'BMD', Ss.scales.bmd)) : null,
                Ss.show.sfd && first ? safe('SFD', () => forceView(p, c, bi, 'SFD', Ss.scales.sfd)) : null,
                Ss.show.rail && first ? safe('난간벽', () => railView(c, 'rail', Ss.scales.rail, '난간벽 상세')) : null,
                Ss.show.cut && first ? safe('차수벽', () => railView(c, 'cut', Ss.scales.cut, '차수벽 상세')) : null,
                Ss.show.anti && first ? safe('부상방지저판', () => antiFloatView(p, c, bi, Ss.scales.anti || 30)) : null,
                Ss.show.median && first ? safe('중분대', () => medianView(p, c, bi, Ss.scales.median || 30)) : null,
                ...(Ss.show.bracket && bi === 0 ? bodyBracketViews(p, c, Ss.scales.bracket || 30, rowsOf) : []),
                Ss.show.note && first ? safe('노트', () => notes(p, c, G, 'struct')) : null,
                ...(Ss.acuLayout && Ss.show.table ? (() => { const dr = rowsOf(bi).filter(isDowelRow); return dr.length ? [safe('다웰바 재료표', () => tableBlock(dr, G, { title: '신축이음 다웰바 재료표', summary: dr, unitM: Ss.unitM, grade: `SD${fyOfCat(p, '')}` }))] : []; })() : []),
            ].map(colOf))));
            // (2) 평면 배근도
            const g0 = safe('단면', () => sectionGeom(c, bi));
            // (2) 벽체 배근도 (ACulvert 구조도 (2): 표준단면도 + 좌/우측 벽체 외측·내측), 이어서 슬래브 평면 배근도
            const wallKeys = g0 ? [
                ...(Ss.show.wallL !== false ? ['left'] : []),
                ...(Ss.show.wallR !== false ? ['right'] : []),
                ...(Ss.show.wallIn !== false ? g0.walls.filter(w => w.kind === 'mid' && w.floor !== 2).map((w, j) => `mid:${j}`) : []),
            ] : [];
            const wallSheet = SCR.plan && SCR.plan.wallDrawing && wallKeys.length > 0;
            if (wallSheet) str.push(mkItem('구조도', T(), (m) => composeSheet(p, c, S, m, [
                Ss.show.planSection && !Ss.acuLayout ? safe('표준단면도', () => sectionView(p, c, bi, Ss.scales.std, '표준단면도')) : null,
                ...wallKeys.map(key => safe('벽체 배근도', () => wallRebarView(p, c, bi, key, Ss))),
            ])));
            const planViews = (m) => composeSheet(p, c, S, m, [
                Ss.show.planSection && !wallSheet && !Ss.acuLayout ? safe('표준단면도', () => sectionView(p, c, bi, Ss.scales.std, '표준단면도')) : null,
                ...[].concat(Ss.show.planTop && g0 && g0.kind !== 'U' ? safe('상부 평면', () => planRebarView(p, c, bi, 'top', Ss)) : null),
                ...[].concat(Ss.show.planMid && g0 && g0.kind === 'DOUBLE' ? safe('중간 평면', () => planRebarView(p, c, bi, 'mid', Ss)) : null),
                ...[].concat(Ss.show.planBottom ? safe('하부 평면', () => planRebarView(p, c, bi, 'bottom', Ss)) : null),
            ]);
            if (SCR.plan && (Ss.show.planTop || Ss.show.planBottom || (Ss.show.planSection && !wallSheet))) str.push(mkItem('구조도', T(), planViews));
            // (3) 수평 / 전단
            if ((Ss.show.horz || Ss.show.shear) && !Ss.acuLayout) str.push(mkItem('구조도', T(), (m) => composeSheet(p, c, S, m, [
                Ss.show.horz ? safe('수평철근', () => horzView(p, c, bi, Ss)) : null,
                Ss.show.shear ? safe('전단철근', () => shearView(p, c, bi, Ss)) : null,
            ])));
            // (4~) 철근상세 + 재료표
            if (Ss.show.shapes || Ss.show.table) {
                const rows = rowsOf(bi).filter(r => BODY_CATS.includes(r.cat) && !(Ss.acuLayout && isDowelRow(r)));
                for (const pg of planDetailPages(rows, G, { ...Ss.show, unitM: Ss.unitM, grade: `SD${fyOfCat(p, '')}` })) str.push(mkItem('구조도', T(), (m) => detailPlannedPage(p, c, S, m, pg)));
            }
            // 말뚝 배치도 · 현장타설말뚝 배근도 (말뚝기초 블록)
            if (Ss.show.pile !== false && safe('말뚝', () => pileList(c, bi).length)) {
                const prow = rowsOf(bi).filter(r => r.cat === '현장타설말뚝');
                const cip = safe('현장타설말뚝', () => cipBlockData(c, bi));
                const sP = Ss.scales.pile || 50, sPs = Ss.scales.pileSec || 20;
                const ptitle = cip ? '현장타설말뚝 배근도' : '말뚝 배치도';
                const chunks = cip ? detailChunks(prow, Ss.rowsPerTable) : [];
                str.push(mkItem('구조도', `${lbl}${ptitle}`, (m) => composeSheet(p, c, S, m, [
                    safe('말뚝 배치도', () => pilePlanView(c, bi, Ss.scales.genSection || 100)),
                    cip ? safe('말뚝 측면도', () => cipElevationView(c, bi, sP, prow)) : null,
                    cip ? safe('말뚝 단면', () => cipSectionView(c, bi, sPs, prow)) : null,
                    cip && Ss.show.shapes ? safe('철근상세', () => shapesBlock(chunks[0] ? chunks[0].rows : [], 2)) : null,
                    cip && Ss.show.table ? safe('재료표', () => tableBlock(chunks[0] ? chunks[0].rows : [], G, { title: '철 근 재 료 표', summary: prow, unitM: Ss.unitM, grade: `SD${n0(cip.main.fy) || fyOfCat(p, '')}` })) : null,
                ])));
            }
            // 기둥부 구조도
            const cws = safe('기둥', () => columnWalls(c, bi)) || [];
            if (cws.length) {
                const rows = rowsOf(bi).filter(r => r.cat === '보,기둥철근');
                let kc = 1;
                str.push(mkItem('구조도', `${lbl}기둥부 구조도 (${kc++})`, (m) => composeSheet(p, c, S, m, columnRebarViews(p, c, bi, Ss))));
                for (const pg of planDetailPages(rows, G, { ...Ss.show, unitM: Ss.unitM, grade: `SD${fyOfCat(p, '')}` })) str.push(mkItem('구조도', `${lbl}기둥부 구조도 (${kc++})`, (m) => detailPlannedPage(p, c, S, m, pg)));
            }
        }

        // ── 기타구조도: 날개벽 ──
        const Sw = S.wing;
        for (const w of installedWings(c)) {
            const nmW = `${WING_NAMES[w.key]}-${w.type}`;
            const rows = wingScheduleRows(p, c, w.key, rowsOf(wingBlock(c, w.key)));
            const s = Sw.scales.base;
            const sorted = Sw.tableMode === 'split' ? [...rows.filter(r => r.main), ...rows.filter(r => !r.main)] : rows;
            if (w.type === '일체식') {
                const chunks = detailChunks(sorted, Sw.rowsPerTable);
                etc.push(mkItem('기타구조도', nmW, (m) => composeSheet(p, c, S, m, [
                    Sw.show.back ? safe('배면', () => integralFaceView(p, c, w.key, 'back', s)) : null,
                    Sw.show.front ? safe('전면', () => integralFaceView(p, c, w.key, 'front', s)) : null,
                    Sw.show.secA ? safe('단면 A-A', () => integralSecAView(c, w.key, s)) : null,
                    Sw.show.secB ? safe('단면 B-B', () => integralSecBView(p, c, w.key, s)) : null,
                    Sw.show.shapes ? safe('철근상세', () => shapesBlock(chunks[0] ? chunks[0].rows : [], 3)) : null,
                    Sw.show.table ? safe('재료표', () => tableBlock(chunks[0] ? chunks[0].rows : [], G, { title: '철 근 재 료 표', summary: chunks.length <= 1 ? sorted : null, grade: `SD${fyOfCat(p, '')}` })) : null,
                ])));
                chunks.slice(1).forEach((ch, j) => etc.push(mkItem('기타구조도', `${nmW}(${j + 2})`, (m) => detailPage(p, c, S, m, ch, sorted, { shapes: Sw.show.shapes, table: Sw.show.table, grade: `SD${fyOfCat(p, '')}` }))));
            } else {
                let k = 1;
                etc.push(mkItem('기타구조도', `${nmW}(${k++})`, (m) => composeSheet(p, c, S, m, [
                    Sw.show.wBack ? safe('벽체배면', () => wallFaceView(c, w.key, 'back', s)) : null,
                    Sw.show.wFront ? safe('벽체전면', () => wallFaceView(c, w.key, 'front', s)) : null,
                    Sw.show.wStart ? safe('시점단면', () => wallSectionRebarView(c, w.key, 0, s, { acu: Sw.acuForm })) : null,
                    Sw.show.wEnd ? safe('종점단면', () => wallSectionRebarView(c, w.key, 1, s, { acu: Sw.acuForm })) : null,
                    Sw.show.fTop ? safe('저판상면', () => footingPlanView(c, w.key, 'top', s, Sw.acuForm)) : null,
                    Sw.show.fBottom ? safe('저판하면', () => footingPlanView(c, w.key, 'bottom', s, Sw.acuForm)) : null,
                    Sw.show.wKey !== false ? safe('활동방지벽 시점', () => wallKeyDetailView(c, w.key, 0, Sw.scales.key || 20)) : null,
                    Sw.show.wKey !== false ? safe('활동방지벽 종점', () => wallKeyDetailView(c, w.key, 1, Sw.scales.key || 20)) : null,
                ])));
                const asmViews = [];
                for (const [end, on] of [[0, Sw.show.mainS], [1, Sw.show.mainE]]) if (on !== false) for (const cy of [1, 2]) asmViews.push(safe(`주철근 조립도 ${end}-${cy}`, () => wallMainAssemblyView(c, w.key, end, cy, s)));
                if (asmViews.some(Boolean)) etc.push(mkItem('기타구조도', `${nmW}(${k++})`, (m) => composeSheet(p, c, S, m, asmViews)));
                if (Sw.show.wShapes || Sw.show.wTable) for (const ch of detailChunks(sorted, Sw.rowsPerTable)) etc.push(mkItem('기타구조도', `${nmW}(${k++})`, (m) => detailPage(p, c, S, m, ch, sorted, { shapes: Sw.show.wShapes, table: Sw.show.wTable, grade: `SD${fyOfCat(p, '옹벽')}` })));
            }
        }
        // ── 기타구조도: 접속슬래브 ──
        const Sa = S.approach;
        if (hasApproach(c)) {
            const nbk = blocks(c).length;
            getApproach(c).list.forEach((a, i) => {
                const bi = Math.max(0, Math.min(nbk - 1, ((a.s && a.s.ref) | 0) - 1));
                const rows = rowsOf(bi).filter(r => r.cat === '접속슬래브' && String(r.desc || '').startsWith(`접속슬래브${i + 1}(`));
                const s = Sa.scales.base;
                const acu = !!Sa.acuForm;
                const isBr = (r) => /브래킷|다웰바/.test(String(r.desc || ''));
                const mainRows = acu ? rows.filter(r => !isBr(r)) : rows, brRows = acu ? rows.filter(isBr) : [];
                const chunks = detailChunks(mainRows, Sa.rowsPerTable);
                const grade = `SD${fyOfCat(p, '접속슬래브')}`;
                etc.push(mkItem('기타구조도', `접속슬래브 배근도(${i + 1})`, (m) => composeSheet(p, c, S, m, [
                    Sa.show.plan ? safe('평면', () => approachPlanRebarView(p, c, i, s)) : null,
                    Sa.show.secA ? safe('단면 A-A', () => approachSecARebarView(p, c, i, s, acu ? '측 면 도' : '단면 A-A')) : null,
                    Sa.show.secB ? safe('단면 B-B', () => approachSecRebarView(p, c, i, s, acu ? '단 면 도' : '단면 B-B')) : null,
                    Sa.show.bracket ? safe('브래킷', () => approachBracketView(c, a, Sa.scales.bracket || 30, Sa.show.dowel, { p, i, rows }, ...(acu ? ['브래킷 상세도'] : []))) : null,
                    Sa.show.dowel ? safe('다웰바', () => dowelDetailView(a, Sa.scales.dowel || 30)) : null,
                    Sa.show.shapes ? safe('철근상세', () => shapesBlock([...(chunks[0] ? chunks[0].rows : []), ...brRows], 3)) : null,
                    Sa.show.table ? safe('재료표', () => tableBlock(chunks[0] ? chunks[0].rows : [], G, { title: '철 근 재 료 표', summary: mainRows, grade })) : null,
                    Sa.show.table && brRows.length ? safe('브래킷·다웰바 재료표', () => tableBlock(brRows, G, { title: '브래킷 및 다웰바 재료표', summary: brRows, grade })) : null,
                ])));
            });
        }

        if (gen.length) groups.push({ ci, culvert: nm, category: '일반도', items: gen });
        if (str.length) groups.push({ ci, culvert: nm, category: '구조도', items: str });
        if (etc.length) groups.push({ ci, culvert: nm, category: '기타구조도', items: etc });
    });
    return groups;
}

/** 그룹 트리 → 평탄 목록 */
export function flatSheets(groups) {
    return groups.flatMap(g => g.items);
}

/**
 * 여러 시트를 한 Drawing 으로 (가로로 나란히). opts.trueScale: 시트별 대표 축척을 곱해 실척(모형 공간) 으로.
 */
export function combineSheets(drawings, opts = {}) {
    const out = new Drawing({ textHeight: PAPER_TH });
    let x = 0;
    for (const d of drawings) {
        const k = opts.trueScale ? (d.sheetScale || 1) : 1;
        const w = (d.sheetSize ? d.sheetSize.w : 841) * k;
        out.merge(d, x, 0, k);
        x += w + 50 * k;
    }
    return out;
}

/** 시트 하나를 실척으로 (도각크기 동일적용이 꺼져 있을 때 DXF 용) */
export function scaledSheet(d, trueScale) {
    if (!trueScale || !(d.sheetScale > 1)) return d;
    const out = new Drawing({ textHeight: PAPER_TH * d.sheetScale });
    out.merge(d, 0, 0, d.sheetScale);
    out.sheetScale = d.sheetScale; out.sheetSize = d.sheetSize; out.title = d.title;
    return out;
}

