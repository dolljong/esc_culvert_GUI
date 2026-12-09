/**
 * 노출등급·피복 검토 (한계상태설계법, KDS 24 14 21 표 4.4-1·4.4-2·4.4-4, 4.4.4.2, 표 4.2-1·4.2-2)
 * ACulvert 계산서 '노출등급' 장과 같은 순서:
 *   (1) 면별 노출등급  (2) tc,min,dur 표  (3) 최소 fck  (4) tc,min = max(tc,min,b; tc,min,dur + Δ; 10) + 편차 Δdev
 *   (5) 최소 설계등급  (6)(7) 설계등급별 한계 균열폭
 * 설계 피복(검토값) = 주철근 도심 피복 − db/2 − 배력철근 직경 (ACulvert: 배력철근을 주철근 바깥으로 본다)
 */
import { getDesign } from './design.js';
import { mainBarLayout, mainMembers, coverOf, barD, materials } from './rebar.js';
import { getHorzSet, horzDia } from './rebarHorz.js';

/** 공칭 직경 (D19 → 19; ACulvert 피복 검토는 공칭 직경을 쓴다) */
const nomD = (dia) => { const m = /(\d+)/.exec(String(dia || '')); return m ? +m[1] : barD(dia); };

export const EXPOSURE_CLASSES = ['E0', 'EC1', 'EC2', 'EC3', 'EC4', 'ES1', 'ES2', 'ES3', 'ES4', 'ED1', 'ED2', 'ED3'];

/** 표 4.4-4 철근 tc,min,dur (mm) */
export const TC_DUR = { E0: 20, EC1: 25, EC2: 35, EC3: 35, EC4: 40, ED1: 45, ES1: 45, ED2: 50, ES2: 50, ED3: 55, ES3: 55, ES4: 55 };
export const TC_DUR_HEAD = [['E0', 20, 20], ['EC1', 25, 35], ['EC2/EC3', 35, 45], ['EC4', 40, 50], ['ED1/ES1', 45, 55], ['ED2/ES2', 50, 60], ['ED3/ES3', 55, 65]];

/** 표 4.4-1 노출등급별 최소 콘크리트 강도 (MPa) */
export const FCK_MIN = { E0: 0, EC1: 21, EC2: 24, EC3: 27, EC4: 30, ES1: 30, ES2: 30, ES3: 35, ES4: 35, ED1: 30, ED2: 30, ED3: 35 };

/** 표 4.2-1 최소 설계등급 (철근콘크리트는 모든 노출등급에서 E) */
export function minDesignGrade(cls, kind = 'RC') {
    if (kind === 'RC') return 'E';
    if (cls === 'EC1') return 'D';
    return /^E[SD]/.test(cls) && kind === '프리텐션' ? 'B' : 'C';
}

/** 표 4.2-2 설계등급별 균열폭 한계상태 조합·한계 균열폭 */
export const GRADE_LIMIT = {
    A: { zero: '사용하중조합-Ⅰ', crack: '-', wk: null },
    B: { zero: '사용하중조합-Ⅲ/Ⅳ', crack: '사용하중조합-Ⅰ', wk: 0.2 },
    C: { zero: '사용하중조합-Ⅴ', crack: '사용하중조합-Ⅲ/Ⅳ', wk: 0.2 },
    D: { zero: '-', crack: '사용하중조합-Ⅲ/Ⅳ', wk: 0.3 },
    E: { zero: '-', crack: '사용하중조합-Ⅴ', wk: 0.3 },
};

/**
 * 면별 노출등급·피복 검토
 * 반환: { rows:[{ name, member, face, cls, fckMin, fck, okFck, bond, dur, add, tcMin, dev, nominal, design, applied, ok, grade, ...GRADE_LIMIT }], dev, fck }
 */
export function exposureCheck(p, c, bi = 0) {
    const d = getDesign(p);
    const env = d.env;
    const cls0 = EXPOSURE_CLASSES.includes(env.exposure) ? env.exposure : 'EC4';
    const faceCls = env.exposureFace || {};
    const dev = isFinite(+env.coverDev) ? +env.coverDev : 10;
    const add = isFinite(+env.coverAdd) ? +env.coverAdd : 0;   // Δtc,dur,γ − Δtc,dur,st − Δtc,dur,add (+ 증감량)
    const { fck } = materials(p);
    const lay = mainBarLayout(p, c, bi, {});
    const g = lay.g;
    const set = getHorzSet(c, bi);
    const rows = [];
    for (const m of mainMembers(g)) {
        if (m.key !== 'top' && m.key !== 'bottom' && m.key !== 'left' && m.key !== 'right' && m.key !== 'mid') continue;
        for (const f of m.faces) {
            const name = m.kind === 'slab' ? `${m.title}${f.title}` : `${m.title.replace(' ', '')}${f.key === 'O' ? '배면' : '전면'}`;
            const cls = EXPOSURE_CLASSES.includes(faceCls[`${m.key}${f.key}`]) ? faceCls[`${m.key}${f.key}`] : cls0;
            const bars = lay.bars.filter(b => b.member === m.key && b.face === f.key && (b.layer || 1) === 1);
            const db = bars.length ? Math.max(...bars.map(b => nomD(b.dia))) : 16;
            const dh = nomD(horzDia(set, m.key, f.key));
            const applied = coverOf(lay.settings, m.key, f.key, 1);
            const dur = TC_DUR[cls] ?? 40;
            const tcMin = Math.max(db, dur + add, 10);
            const nominal = tcMin + dev;
            const design = applied - db / 2 - dh;
            const grade = minDesignGrade(cls);
            const fckMin = FCK_MIN[cls] ?? 0;
            rows.push({ name, member: m.key, face: f.key, cls, db, dh, bond: db, dur, add, tcMin, dev, nominal, design, applied, ok: design >= nominal - 1e-9, fckMin, fck, okFck: fck >= fckMin, grade, ...GRADE_LIMIT[grade] });
        }
    }
    return { rows, dev, fck, cls: cls0 };
}
