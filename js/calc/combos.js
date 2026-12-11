// combos.js - 하중 조합 (구조 계산 > 하중 조합, 매뉴얼 4.3 / 4.6.2 하중조합 상세)
//
// ── 계약 ──────────────────────────────────────────────────────────────
// combos(p, c, checkIndex = 0) → Combo[]
//   Combo = {
//     name,        'UL01'… (계수), 'UE01'… (계수-최대편심), 'SL01'… (사용), 'EC01'… (지진-붕괴), 'EF01'… (지진-기능)
//     kind,        'factored' | 'factoredEcc' | 'service' | 'eqCollapse' | 'eqFunction'
//     lc,          원본 행 이름 ('LC1' …)
//     gw, plate,   지하수 고려 / 3D Plate 내보내기
//     itemFactors: { D: 1.2, Hv: 1.58, … }   설계항목 계수 (원본 행)
//     factors:     { [loadCaseKey]: f }       하중케이스 계수 (loads.js 의 key) ← 해석기가 사용
//   }
//
// 확장 규칙 (매뉴얼 4.6.2):
//   설계항목 계수는 그 항목에 속한 모든 하중케이스에 적용 (케이스의 item 은 하중정의에서 바꿀 수 있음).
//   지하수 고려 행 → gw:'yes' 케이스 (PAVEW, WATERV, SOILBOW, WATERH, BUOYANCY), 그 외 행 → gw:'no' (PAVE, SOILBO).
//   alt.group 이 같은 케이스는 조합을 나눈다: 온도 (TEMPPLUS+SHRINK) / (SHRINK+TEMPMINUS),
//   지진 양방향 (EQL / EQR). 계수하중(최대편심) 은 편토압 (SOILUL / SOILUR) 과 편재활하중 (LIVEFUL / LIVEFUR) 을
//   SOILBO / LIVEFU 대신 각각 분리 조합 (하중조합 선택사항 '편토압 적용' / '편재 활하중 적용' 이 켜졌을 때).
//   '지하수위 고려' 가 꺼져 있으면 지하수 고려 행은 만들지 않는다. 적용(use=false) 행은 제외하고 번호를 다시 매긴다.
//
// 한계상태설계법 (design.env.method = '한계상태설계법'):
//   설계항목 = KDS 24 12 11 하중 기호 (DC, DW, EH, EV, LL, LS, WA, TU, EQ) — 하중 케이스 구분은 loads.js lsdItem.
//   조합 종류: factored = 극한한계상태Ⅰ (ST1), service = 사용한계상태Ⅰ (SE1), serviceV = 사용한계상태Ⅴ (SE5),
//             eqCollapse / eqFunction = 극단상황한계상태Ⅰ (EX1). 최대편심(factoredEcc) 조합은 없다.
//   조합 이름은 ACulvert 와 같이 ST1NB01 (N 지하수無 / W 지하수有, B 기본 / L·R 지진 방향).
//   기본표는 ACulvert 2025 성과품 s2k 의 조합 그대로 (γP 최대·최소 6행, 수압 WA 는 DC 와 같은 계수).
//   표는 c.loadCombLsd 에 따로 저장한다 (설계법을 바꿔도 강도설계 조합이 지워지지 않게).
//
// 데이터 c.loadComb (화면 loadComb 소유):
//   { items: [{ code, name, on, user }], opt: { gw, ecc, eccLive },
//     tables: { factored|factoredEcc|service|eqCollapse|eqFunction: [{ name, f: {code: factor}, gw, plate, use }] } }

import { getDesign, seisKinds, isLsd } from './design.js';
import { caseCatalog } from './loads.js';
import { sectionKind } from '../core/model.js';
import { getChecks } from './loadHelpers.js';
import { buildXlsx, uniqueSheetName } from '../core/xlsxWriter.js';

export const BASE_ITEMS = [
    { code: 'D', name: '고정하중' },
    { code: 'Hv', name: '연직하중' },
    { code: 'L', name: '활하중' },
    { code: 'Hh', name: '수평하중' },
    { code: 'T', name: '온도,크리프,부등침하,건조수축' },
    { code: 'F', name: '유체중량 및 압력' },
    { code: 'E', name: '지진하중' },
];

export const COMBO_KINDS = [
    { id: 'factored', title: '계수하중', prefix: 'UL' },
    { id: 'factoredEcc', title: '계수하중(최대편심)', prefix: 'UE' },
    { id: 'service', title: '사용하중', prefix: 'SL' },
    { id: 'serviceV', title: '사용하중Ⅴ', prefix: 'SV' },
    { id: 'eqCollapse', title: '지진하중(붕괴)', prefix: 'EC' },
    { id: 'eqFunction', title: '지진하중(기능)', prefix: 'EF' },
];

/** 한계상태설계법 설계항목 (KDS 24 12 11 하중 기호) */
export const LSD_ITEMS = [
    { code: 'DC', name: '구조부재 자중' },
    { code: 'DW', name: '포장과 시설물' },
    { code: 'EH', name: '수평토압' },
    { code: 'EV', name: '연직토압' },
    { code: 'LL', name: '차량활하중' },
    { code: 'LS', name: '상재활하중' },
    { code: 'WA', name: '수압·부력' },
    { code: 'TU', name: '온도·건조수축' },
    { code: 'EQ', name: '지진하중' },
];

export const LSD_KINDS = [
    { id: 'factored', title: '극한한계상태Ⅰ', prefix: 'ST1' },
    { id: 'service', title: '사용한계상태Ⅰ', prefix: 'SE1' },
    { id: 'serviceV', title: '사용한계상태Ⅴ', prefix: 'SE5' },
    { id: 'eqCollapse', title: '극단상황한계상태Ⅰ (붕괴방지)', prefix: 'EX1' },
    { id: 'eqFunction', title: '극단상황한계상태Ⅰ (기능수행)', prefix: 'EXF' },
];

/** 설계법에 맞는 조합 종류 목록 (제목·접두어) */
export function comboKinds(p) {
    return isLsd(getDesign(p)) ? LSD_KINDS : COMBO_KINDS.filter(k => k.id !== 'serviceV');
}

/** 조합 종류 id → {id, title, prefix} */
export function kindMeta(p, id) {
    return comboKinds(p).find(k => k.id === id) || COMBO_KINDS.find(k => k.id === id) || { id, title: id, prefix: id };
}

/** 지진 설계항목 기호 */
const seisItem = (lsd) => (lsd ? 'EQ' : 'E');

// [D, Hv, L, Hh, T, F, E, 지하수]
const R = (name, D, Hv, L, Hh, T, F, E, gw) => {
    const f = {};
    [['D', D], ['Hv', Hv], ['L', L], ['Hh', Hh], ['T', T], ['F', F], ['E', E]].forEach(([k, v]) => { if (v) f[k] = v; });
    return { name, f, gw: !!gw, plate: false, use: true };
};

/** 콘크리트 구조설계기준 권고 조합 (매뉴얼 4.3.2 ~ 4.3.6) */
export function defaultTables() {
    const fac = () => [
        R('LC1', 1.4, 1.4, 0, 0, 0, 0, 0, false),
        R('LC2', 1.2, 1.58, 1.6, 1.6, 1.2, 0, 0, false),
        R('LC3', 1.2, 0, 1.0, 0, 0, 0, 0, false),
        R('LC4', 1.2, 1.58, 1.6, 0.8, 1.2, 0, 0, false),
        R('LC5', 0.9, 1.58, 0, 1.6, 0, 0, 0, false),
        R('LC6', 1.4, 1.4, 0, 0, 0, 1.4, 0, true),
        R('LC7', 1.2, 1.58, 1.6, 1.6, 1.2, 1.2, 0, true),
        R('LC8', 1.2, 1.58, 1.6, 0.8, 1.2, 1.2, 0, true),
        R('LC9', 0.9, 1.58, 0, 1.6, 0, 0, 0, true),
    ];
    return {
        factored: fac(),
        factoredEcc: fac(),
        service: [
            R('LC1', 1.0, 1.0, 0, 0, 0, 0, 0, false),
            R('LC2', 1.0, 0.988, 1.0, 1.0, 1.0, 0, 0, false),
            R('LC3', 1.0, 0, 1.0, 0, 0, 0, 0, false),
            R('LC4', 1.0, 0.988, 1.0, 0.5, 1.0, 0, 0, false),
            R('LC5', 1.0, 0.988, 0, 1.0, 0, 0, 0, false),
            R('LC6', 1.0, 1.0, 0, 0, 0, 1.0, 0, true),
            R('LC7', 1.0, 0.988, 1.0, 1.0, 1.0, 1.0, 0, true),
            R('LC8', 1.0, 0.988, 1.0, 0.5, 1.0, 1.0, 0, true),
            R('LC9', 1.0, 0.988, 0, 1.0, 0, 0, 0, true),
        ],
        eqCollapse: [
            R('LC1', 1.0, 0, 1.0, 0, 0, 0, 1.0, false),
            R('LC2', 1.0, 0.988, 0, 1.0, 0, 0, 1.0, false),
            R('LC3', 1.0, 0.988, 0, 1.0, 0, 0, 1.0, true),
        ],
        eqFunction: [
            R('LC1', 1.2, 0, 1.0, 0, 0, 0, 1.4, false),
            R('LC2', 0.9, 1.58, 0, 1.6, 0, 0, 1.4, false),
            R('LC3', 1.2, 0, 1.0, 0, 0, 0, 1.4, true),
            R('LC4', 0.9, 1.58, 0, 1.6, 0, 0, 1.4, true),
        ],
    };
}

// 한계상태 행 [이름, DC, DW, EH, EV, LL, LS, WA, TU, EQ, 지하수]
const RL = (name, DC, DW, EH, EV, LL, LS, WA, TU, EQ, gw) => {
    const f = {};
    [['DC', DC], ['DW', DW], ['EH', EH], ['EV', EV], ['LL', LL], ['LS', LS], ['WA', WA], ['TU', TU], ['EQ', EQ]].forEach(([k, v]) => { if (v) f[k] = v; });
    return { name, f, gw: !!gw, plate: false, use: true };
};

/**
 * 한계상태설계법 기본 조합 (KDS 24 12 11 표 2.3-1·2, ACulvert 2025 s2k 와 같은 행).
 * 극한Ⅰ: γP 최대/최소 (DC 1.25/0.90, DW 1.50/0.65, EH 1.35/0.90, EV 1.30/0.90), LL·LS 1.80.
 * 수압(WA)은 ACulvert 처럼 DC 와 같은 계수 — KDS 표의 WA 1.0 과 다르다 (계획서 '확인 필요').
 * 사용Ⅴ (SE5): DC + DW + EH + EV, 수압 제외 (ACulvert SE5WB01 — 지하수는 수중 토압·연직토압 케이스로만).
 * 극단Ⅰ: 고정하중 1.0 + 지진 1.0, 정적 수평토압·활하중 제외 (ACulvert EX1NL01 …).
 */
export function defaultTablesLsd() {
    const ult = (gw) => {
        const w = (dc) => (gw ? dc : 0);
        return [
            RL('ST1-1', 1.25, 1.50, 1.35, 1.30, 1.8, 1.8, w(1.25), 0, 0, gw),
            RL('ST1-2', 1.25, 1.50, 0.90, 1.30, 1.8, 1.8, w(1.25), 0, 0, gw),
            RL('ST1-3', 0.90, 0.65, 1.35, 0.90, 1.8, 1.8, w(0.90), 0, 0, gw),
            RL('ST1-4', 0.90, 0.65, 0.90, 0.90, 1.8, 1.8, w(0.90), 0, 0, gw),
            RL('ST1-5', 0.90, 0.65, 1.35, 0.90, 0, 1.8, w(0.90), 0, 0, gw),
            RL('ST1-6', 1.25, 1.50, 0.90, 1.30, 1.8, 0, w(1.25), 0, 0, gw),
        ];
    };
    const ext = () => [RL('EX1-1', 1, 1, 0, 1, 0, 0, 0, 0, 1, false), RL('EX1-2', 1, 1, 0, 1, 0, 0, 1, 0, 1, true)];
    return {
        factored: [...ult(false), ...ult(true)],
        factoredEcc: [],
        service: [RL('SE1-1', 1, 1, 1, 1, 1, 1, 0, 0, 0, false), RL('SE1-2', 1, 1, 1, 1, 1, 1, 1, 0, 0, true)],
        serviceV: [RL('SE5-1', 1, 1, 1, 1, 0, 0, 0, 0, 0, false), RL('SE5-2', 1, 1, 1, 1, 0, 0, 0, 0, 0, true)],
        eqCollapse: ext(),
        eqFunction: ext(),
    };
}

export function defaultLoadComb(lsd = false) {
    return {
        items: (lsd ? LSD_ITEMS : BASE_ITEMS).map(it => ({ ...it, on: true, user: false })),
        opt: lsd ? { gw: true, ecc: false, eccLive: false } : { gw: true, ecc: true, eccLive: true },
        tables: lsd ? defaultTablesLsd() : defaultTables(),
    };
}

/** 하중조합 저장 위치 (설계법별) */
export function loadCombKey(p) {
    return isLsd(getDesign(p)) ? 'loadCombLsd' : 'loadComb';
}

/** 저장값 + 기본값. p 를 주면 그 설계법의 조합 (없으면 강도설계법) */
export function getLoadComb(c, p = null) {
    const lsd = !!p && isLsd(getDesign(p));
    const lc = lsd ? c.loadCombLsd : c.loadComb;
    const d = defaultLoadComb(lsd);
    if (!lc) return d;
    return {
        items: Array.isArray(lc.items) && lc.items.length ? lc.items : d.items,
        opt: { ...d.opt, ...(lc.opt || {}) },
        tables: { ...d.tables, ...(lc.tables || {}) },
    };
}

/** 성능목표/형식에 따라 사용되는 조합 종류 */
export function activeKinds(p, c, bi = 0) {
    const d = getDesign(p);
    const kind = sectionKind(c, bi) === 'U' ? 'U' : 'BOX';
    if (isLsd(d)) return ['factored', 'service', 'serviceV', ...seisKinds(d, kind)];
    return ['factored', 'factoredEcc', 'service', ...seisKinds(d, kind)];
}

function cartesian(groups) {
    let out = [[]];
    for (const g of groups) {
        const next = [];
        for (const a of out) for (const opt of g) next.push([...a, opt]);
        out = next;
    }
    return out;
}

/**
 * 하중조합 목록 (해석기 입력). checkIndex 는 하중 케이스 목록을 얻는 데만 쓴다 (케이스 key 는 단면과 무관).
 */
export function combos(p, c, checkIndex = 0) {
    const lc = getLoadComb(c, p);
    const lsd = isLsd(getDesign(p));
    const EQ = seisItem(lsd);
    const ch = getChecks(p, c);
    const k = Math.min(checkIndex, ch.rows.length - 1);
    const bi = (ch.rows[k] && ch.rows[k].block) || 0;
    const cat = caseCatalog(p, c, k);
    const itemOn = {};
    for (const it of lc.items) itemOn[it.code] = it.on !== false;
    const out = [];
    const dOpt = (getDesign(p).opt) || {};
    for (const kd of activeKinds(p, c, bi)) {
        const meta = kindMeta(p, kd);
        const cnt = {};   // 한계상태: 지하수無/有 따로 번호
        const rows = lc.tables[kd] || [];
        const seis = kd === 'eqCollapse' || kd === 'eqFunction';
        const ecc = kd === 'factoredEcc';
        let n = 0;
        for (const row of rows) {
            if (row.use === false) continue;
            if (row.gw && !lc.opt.gw) continue;
            // 이 행에 들어가는 케이스
            const sel = cat.filter(cs => {
                const f = +(row.f || {})[cs.item] || 0;
                if (!f || itemOn[cs.item] === false) return false;
                if (cs.item === EQ && !seis) return false;
                if (cs.gw === 'yes' && !row.gw) return false;
                if (cs.gw === 'no' && row.gw) return false;
                if (cs.ecc) {
                    if (!ecc) return false;
                    if (cs.alt && cs.alt.group === 'soil' && !lc.opt.ecc) return false;
                    if (cs.alt && cs.alt.group === 'live' && !lc.opt.eccLive) return false;
                }
                return true;
            });
            // 최대편심: 편토압/편재활하중이 있으면 양토압/전폭활하중을 대신한다
            let use = sel;
            if (ecc) {
                if (sel.some(cs => cs.ecc && cs.alt && cs.alt.group === 'soil')) use = use.filter(cs => !/^SOILBO/.test(cs.key));
                if (sel.some(cs => cs.ecc && cs.alt && cs.alt.group === 'live')) use = use.filter(cs => cs.key !== 'LIVEFU');
            }
            const fixed = use.filter(cs => !cs.alt);
            // 같은 그룹·같은 방향(opt) 케이스는 한 조합에 함께 (예: 지진 EQL + 사용자 지진하중 L)
            const groups = {};
            for (const cs of use.filter(cs => cs.alt)) {
                const g = (groups[cs.alt.group] = groups[cs.alt.group] || {});
                (g[cs.alt.opt] = g[cs.alt.opt] || []).push(cs);
            }
            const variants = cartesian(Object.values(groups).map(m => Object.values(m)));
            for (const v of variants) {
                const factors = {};
                // 붕괴방지 + 응답수정계수 R = 3.0 적용 선택시 지진하중 계수 ÷ R
                const Rdiv = kd === 'eqCollapse' && dOpt.applyR ? 3.0 : 1.0;
                for (const cs of [...fixed, ...v.flat()]) factors[cs.key] = +(row.f[cs.item]) / (cs.item === EQ ? Rdiv : 1);
                if (!Object.keys(factors).length) continue;
                n++;
                let name = `${meta.prefix}${String(n).padStart(2, '0')}`;
                if (lsd) {
                    // ST1NB01 / ST1WB01 / EX1NL01 (지진 방향 L·R)
                    const eqc = v.flat().find(cs => cs.alt && cs.alt.group === 'eq');
                    const tag = (row.gw ? 'W' : 'N') + (eqc ? eqc.alt.opt : (seis ? 'L' : 'B'));
                    cnt[tag] = (cnt[tag] || 0) + 1;
                    name = `${meta.prefix}${tag}${String(cnt[tag]).padStart(2, '0')}`;
                }
                out.push({
                    name,
                    kind: kd, lc: row.name, gw: !!row.gw, plate: !!row.plate,
                    itemFactors: { ...row.f },
                    factors,
                });
            }
        }
    }
    return out;
}

/** 조합 상세표 (하중조합 상세 화면/계산서): { keys, rows: [{name, lc, kind, vals:[]}] } */
/** 하중조합 상세 → .xlsx (조합 종류마다 한 시트: LC | 조합 | 하중별 계수) — P4-7 */
export function comboXlsx(p, c, checkIndex = 0) {
    const sheets = [];
    const used = new Set();
    for (const k of ['factored', 'factoredEcc', 'service', 'serviceV', 'eqCollapse', 'eqFunction']) {
        const t = comboTable(p, c, k, checkIndex);
        if (!t.rows.length) continue;
        const meta = kindMeta(p, k);
        const title = (meta && (meta.title || meta.name)) || k;
        sheets.push({
            name: uniqueSheetName(title, used), landscape: true,
            cols: [8, 22, ...t.keys.map(() => 9)],
            rows: [
                { height: 22, cells: [{ v: `하중조합 상세 — ${title}`, s: 'h1', across: Math.min(8, 1 + t.keys.length) }] }, [],
                ['LC', '조합', ...t.keys].map(v => ({ v, s: 'th' })),
                ...t.rows.map(rw => [{ v: rw.lc || ' ', s: 'td' }, { v: rw.name || ' ', s: 'td' }, ...rw.vals.map(v => (v == null ? { s: 'td' } : { v: +v, s: 'num' }))]),
            ],
        });
    }
    if (!sheets.length) sheets.push({ name: '하중조합', rows: [['하중조합이 없습니다.']] });
    return buildXlsx({ title: `${c.name || '암거'} 하중조합`, sheets });
}

export function comboTable(p, c, kind, checkIndex = 0) {
    const list = combos(p, c, checkIndex).filter(x => !kind || x.kind === kind);
    const keys = [];
    for (const cb of list) for (const k of Object.keys(cb.factors)) if (!keys.includes(k)) keys.push(k);
    return { keys, rows: list.map(cb => ({ name: cb.name, lc: cb.lc, kind: cb.kind, vals: keys.map(k => cb.factors[k] ?? null) })) };
}
