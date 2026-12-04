// wallReport.js - 옹벽식 날개벽 구조계산서 (출력 > 옹벽 구조계산서)
//
// retainingWall.js 의 wallDesign(p, c, wingId) 결과를 report.js 와 같은 장/블록 구조로 바꾼다
// → 같은 HTML/Excel(SpreadsheetML)/DXF 출력 함수를 그대로 쓸 수 있다.
// retainingWall.js 는 다른 작업자가 소유 → 동적 import, 결과 형식은 방어적으로 읽는다.
//
// buildWallReport(p, c, wingId, opts) → Promise<report | { error }>
//   report = { title, project, checks:[], checkNames:[name], toc, chapters, figures, html, ok }

import { reportHtml, hBlocks } from './report.js';
import { Drawing } from '../cad/drawing.js';
import { WING_KEYS, WING_NAMES, installedWings } from './wingGeom.js';
import { barD } from './rebar.js';

export const WALL_CHAPTERS = [
    { id: 'summary', title: '해석결과요약' },
    { id: 'design', title: '설계조건' },
    { id: 'loads', title: '단면가정, 하중계산' },
    { id: 'stability', title: '안정검토' },
    { id: 'members', title: '단면설계' },
    { id: 'rebar', title: '철근량 검토' },
    { id: 'service', title: '사용성 검토' },
];

const n0 = (v) => (isFinite(+v) ? +v : 0);
const fx = (v, d = 2) => (v == null || !isFinite(v) ? '-' : (+v).toFixed(d));
const f2 = (v) => fx(v, 2), f3 = (v) => fx(v, 3);
const num = (v, d = 2) => ({ v: fx(v, d), cls: 'num' });
const OK = (b) => (b == null ? { v: '-' } : { v: b ? 'O.K' : 'N.G', cls: b ? 'ok' : 'ng' });

/** 옹벽식 날개벽 목록 [{ key, name }] */
export function wallWings(c) {
    try {
        return installedWings(c).filter(w => w.type === '옹벽식');
    } catch {
        const pos = (c && c.wings && c.wings.pos) || {};
        return WING_KEYS.filter(k => pos[k] && pos[k].type === '옹벽식').map(k => ({ key: k, name: `${WING_NAMES[k]}-옹벽식` }));
    }
}

let modCache = null;
async function wallModule() {
    if (modCache) return modCache;
    try { modCache = await import('./retainingWall.js'); } catch (e) { modCache = { error: e }; }
    return modCache;
}

function wallFigure(c, wingId, sections) {
    return import('../draw/wingDraw.js').then(m => {
        const rows = sections.map(s => s.row).filter(Boolean);
        if (!rows.length || !m.drawWallSection) return null;
        const maxW = Math.max(...rows.map(r => n0(r.B1) + n0(r.B2) + n0(r.B3)), 1000);
        const d = new Drawing({ textHeight: Math.max(80, maxW / 30) });
        rows.forEach((r, i) => {
            try { m.drawWallSection(d, r, i * maxW * 1.8, 0, i === 0 ? '_s' : '_e', { names: false, title: sections[i].label }); } catch { /* 형상 오류 무시 */ }
        });
        return d;
    }).catch(() => null);
}

export async function buildWallReport(p, c, wingId, opts = {}) {
    const mod = await wallModule();
    if (!mod || typeof mod.wallDesign !== 'function') return { error: '옹벽 구조계산 모듈(retainingWall.js)을 불러올 수 없습니다.' };
    let r;
    try { r = mod.wallDesign(p, c, wingId); } catch (e) { return { error: '옹벽 구조계산 오류: ' + e.message }; }
    if (!r || r.error) return { error: (r && r.error) || '계산 결과 없음' };
    const sections = Array.isArray(r.sections) ? r.sections : [];
    const P = r.params || {};
    const figures = [];
    const sel = opts.chapters && opts.chapters.length ? WALL_CHAPTERS.filter(x => opts.chapters.includes(x.id)) : WALL_CHAPTERS;
    const fig = opts.figures === false ? null : await wallFigure(c, wingId, sections);
    const chapters = sel.map((meta, i) => {
        const B = [];
        const subs = [];
        const h2 = (t) => { B.push({ t: 'h2', text: t }); subs.push(t); };
        const eq = (t) => B.push({ t: /O\.K|N\.G/.test(t) ? 'eqk' : 'eq', text: t });
        const table = (head, rows) => B.push({ t: 'table', head, rows });
        try {
            if (meta.id === 'summary') {
                h2('안정검토');
                const rows = [];
                for (const s of sections) {
                    for (const seis of [false, true]) {
                        const L = (s.stability || []).filter(st => !!st.seis === seis);
                        if (!L.length) continue;
                        const tag = seis ? '지진시' : '평상시';
                        const o = L.reduce((a, b) => (b.FSo < a.FSo ? b : a));
                        const sl = L.reduce((a, b) => (b.FSs < a.FSs ? b : a));
                        const bq = L.reduce((a, b) => (b.qmax / b.qa > a.qmax / a.qa ? b : a));
                        const ee = L.reduce((a, b) => (Math.abs(b.e) / b.eAllow > Math.abs(a.e) / a.eAllow ? b : a));
                        rows.push([s.label, tag, '전도 (S.F = Mr/Mo)', `${o.fsO} 이상`, num(o.FSo), o.name, OK(o.okO)]);
                        rows.push([s.label, tag, '편심 (e)', `${f3(ee.eAllow)} m 이내`, num(Math.abs(ee.e), 3), ee.name, OK(Math.abs(ee.e) <= ee.eAllow)]);
                        rows.push([s.label, tag, '활동 (S.F = Hu/H)', `${sl.fsS} 이상`, num(sl.FSs), sl.name, OK(sl.okS)]);
                        rows.push([s.label, tag, '지지력 (kN/m²)', `Qa = ${f2(bq.qa)}`, num(bq.qmax), bq.name, OK(bq.okB)]);
                    }
                }
                table([['단면', '구분', '검토항목', '허용값', '발생값', '조합', '판정']], rows);
                h2('단면 휨 설계');
                table([['단면', '단면위치', 'H (mm)', 'dc (mm)', 'Req. As (mm²)', '사용철근량 (mm²)', 'Mu (kN·m)', 'ΦMn (kN·m)', '안전도', '판정']],
                    sections.flatMap(s => (s.members || []).map(m => [s.label, m.name, num(m.h, 0), num(m.h - m.d, 1), num(m.AsNeed, 1), num(m.rebar && m.rebar.As, 1),
                        num(m.Mu, 3), num(m.phiMn, 3), num(m.Mu > 0 ? m.phiMn / m.Mu : null, 3), OK(m.okM)])));
                h2('전단 검토');
                table([['단면', '단면위치', 'Vu (kN)', 'ΦVc (kN)', '판정']],
                    sections.flatMap(s => (s.members || []).map(m => [s.label, m.name, num(m.Vu, 3), num(m.phiVc, 3), OK(m.okV)])));
                h2('사용성 검토');
                table([['단면', '단면위치', 'Ms (kN·m)', '인장응력 fs (MPa)', '철근간격 S (mm)', '최대간격 Sa (mm)', '판정']],
                    sections.flatMap(s => (s.members || []).map(m => {
                        const cr = m.crack;
                        if (!cr) return [s.label, m.name, num(m.Ms, 3), '-', num(m.rebar && m.rebar.ctc, 0), '-', OK(null)];
                        if (cr.method === '균열폭') return [s.label, m.name, num(m.Ms, 3), num(cr.fs, 3), `w = ${f3(cr.w)} mm`, `wa = ${f3(cr.wa)} mm`, OK(cr.ok)];
                        return [s.label, m.name, num(m.Ms, 3), num(cr.fs, 3), num(cr.s, 0), num(cr.sAllow, 3), OK(cr.ok)];
                    })));
                eq(`종합 판정 : ${r.ok ? 'O.K' : 'N.G'}`);
            } else if (meta.id === 'design') {
                const F = P.found || {};
                h2('일반 사항');
                eq('(1) 구조 형식 : 역T형 옹벽');
                for (const s of sections) eq(`(2) 옹벽 높이·총폭 (${s.label}) : H = ${f3(s.geom.WH)} m, B = ${f3(s.geom.B)} m (벽체높이 ${f3(s.geom.hStem)} m)`);
                eq(`(3) 기초 형식 : ${F.type || '직접기초'}${F.type === '잡석기초' && F.rubbleT ? ` (잡석 두께 ${F.rubbleT} mm)` : ''}`);
                h2('설계기준 강도');
                eq(`(1) 콘크리트 설계기준강도 : fck = ${f2(P.fck)} MPa, 탄성계수 Ec = ${f2(P.Ec)} MPa`);
                eq(`(2) 철근 항복강도 (SD${P.fy}) : fy = ${f2(P.fy)} MPa, 탄성계수 Es = 200000.0 MPa`);
                h2('작용 하중');
                eq(`(1) 철근콘크리트 단위중량 : γc = ${f3(P.gc)} kN/m³`);
                eq(`(2) 상재 하중 : q = ${f3(P.q)} kN/m² (상재하중 토압 하중계수: ${P.surFactor || '토압계수'})`);
                h2('뒷채움 재료');
                eq(`(1) 뒷채움재 단위중량 : γs = ${f3(P.gamma)} kN/m³`);
                eq(`(2) 뒷채움재 내부마찰각 : φ = ${f3(P.phi)}°`);
                for (const s of sections) {
                    const g = s.geom || {};
                    eq(`(3) 배면 성토 (${s.label}) : 경사각 α = ${f3(g.alpha)}°${g.SH ? `, 성토높이 ${f3(g.SH)} m` : ''}${g.inf ? ' (무한사면)' : ''}`);
                }
                eq(`(4) 토압 : ${P.earthP || '주동'}토압 — 평상시 ${P.method || ''}, 지진시 ${P.seisMethod || ''}`);
                eq(`(5) 벽면마찰각 δ : 안정검토 ${f3(P.delta && P.delta.stabN)}° (지진시 ${f3(P.delta && P.delta.stabE)}°), 벽체설계 ${f3(P.delta && P.delta.wallN)}° (지진시 ${f3(P.delta && P.delta.wallE)}°)`);
                h2('지반 조건');
                eq(`(1) 기초지반 단위중량 : γ = ${f3(F.gamma)} kN/m³, 근입부 γ = ${f3(F.gEmbed)} kN/m³`);
                if (F.N) eq(`(2) 기초지반 N치 : N = ${f2(F.N)}`);
                eq(`(3) 기초지반 내부마찰각 : φ = ${f3(F.phi)}°${F.N && !(P.w && n0(P.w.phiFound)) ? ' {φ = √(15N) + 15}' : ''}`);
                eq(`(4) 기초지반 점착력 : c = ${f3(F.c)} kN/m²`);
                eq(`(5) 최대 허용지지력 : Qa = ${F.qaMax ? f2(F.qaMax) : '제한 없음'} kN/m²${F.qu ? ` (일축압축강도 qu = ${f2(F.qu)} kN/m²)` : ''}`);
                const st0 = sections[0] && sections[0].stability && sections[0].stability[0];
                if (st0) eq(`(6) 기초 마찰계수 : μ = tanφ = ${f3(st0.mu)}${F.type === '잡석기초' ? ' (잡석기초 0.6 이하)' : ''}`);
                eq(`(7) 근입 깊이 : Df = ${f3(F.Df)} m, 지지력 공식 ${F.method || 'Hansen'}`);
                h2('지진 계수');
                eq(P.seisOn ? `지반가속도계수 A = ${f3(P.A)}, 수평지진계수 kh = A/2 = ${f3(P.kh)} (변위를 허용하는 조건)` : '내진해석 하지 않음');
                h2('안전율');
                if (P.fs) table([['구분', '평상시', '지진시']], [['전도 (Mr/Mo)', P.fs.overN, P.fs.overE], ['활동 (Hu/H)', P.fs.slideN, P.fs.slideE], ['편심 (e)', 'B/6 이내', 'B/3 이내'], ['지지력 (qu/qa)', 3, 2]]);
                h2('설계 방법');
                eq('(1) 안정성 검토 : 허용응력 설계법 (사용하중조합)');
                eq(`(2) 단면 설계 : 극한강도 설계법 (계수하중조합), 균열 검토 사용하중조합 (${P.code || 'KCI2007'})`);
                h2('참고 문헌');
                for (const t of ['콘크리트구조 설계기준 (한국콘크리트학회)', '도로교 설계기준 (국토교통부)', '구조물기초 설계기준 (국토교통부)', '도로설계편람 (국토교통부)', '도로옹벽 표준도 (국토교통부)']) eq(`- ${t}`);
            } else if (meta.id === 'loads') {
                if (fig) {
                    const no = figures.length + 1;
                    figures.push({ no, title: `${r.name} 단면`, drawing: fig, chapter: 'loads' });
                    B.push({ t: 'fig', no, title: `${r.name} 단면`, drawing: fig });
                }
                for (const s of sections) {
                    const g = s.geom || {};
                    h2(s.label);
                    eq(`기초폭 B = ${f3(g.B)} m (앞굽 ${f3(g.B1)}, 벽체 ${f3(g.B3)}, 뒷굽 ${f3(g.B2)}), 전체높이 H = ${f3(g.WH)} m, 벽체높이 ${f3(g.hStem)} m`);
                    // 1) 자중 및 관성력
                    const wt = s.weight;
                    if (wt && wt.pieces && typeof mod.weightRows === 'function') {
                        B.push({ t: 'h3', text: '1) 자중 및 관성력 (단면 분할, 기준점 = 앞굽 끝)' });
                        const wfig = opts.figures === false || typeof mod.weightFigure !== 'function' ? null : mod.weightFigure(s);
                        if (wfig) {
                            const no = figures.length + 1, title = `${r.name} ${s.label} 자중 분할`;
                            figures.push({ no, title, drawing: wfig, chapter: 'loads' });
                            B.push({ t: 'fig', no, title, drawing: wfig });
                        }
                        const dg = mod.WEIGHT_DIGITS || [];
                        table([mod.WEIGHT_HEAD], mod.weightRows(wt).map(row => row.cells.map((v, k) => (dg[k] == null ? v : v == null ? '' : num(v, dg[k])))));
                        eq(`자중 합력 위치 x̄ = ΣW·x / ΣW = ${f2(wt.total.M)} / ${f2(wt.total.W)} = ${f3(wt.total.x)} m (앞굽 끝에서)`);
                        if (P.kh > 0) eq(`수평력(지진시 관성력) Hi = kh × Vi (kh = A/2 = ${f3(P.kh)}) : 구체 ${f3(P.kh * n0(s.conc && s.conc.W))} kN, 뒷굽 위 흙 ${f3(P.kh * n0(s.soil && s.soil.W))} kN`);
                    }
                    // 2) 토압계수
                    const ks = s.kStab, kw = s.kWall;
                    if (ks && kw) {
                        B.push({ t: 'h3', text: '2) 배면토에 의한 토압 — 토압계수 산정' });
                        B.push({ t: 'note', text: 'φ : 뒷채움 흙의 내부마찰각, α : 지표면 경사각, δ : 벽면마찰각, θ = tan⁻¹[kh/(1−kv)] (kv = 0), ω : 시행쐐기 활동면각' });
                        const seis = P.kh > 0;
                        const col = (k, e) => (e ? [f3(k.phi), f3(k.alpha), f3(k.deltaE), f3(k.theta), f3(k.kh), k.omegaE == null ? '-' : f2(k.omegaE), f3(k.KAE)]
                            : [f3(k.phi), f3(k.alpha), f3(k.delta), '-', '-', k.omega == null ? '-' : f2(k.omega), f3(k.K)]);
                        const cols = [col(ks, false), col(kw, false), ...(seis ? [col(ks, true), col(kw, true)] : [])];
                        const names = ['φ (°)', 'α (°)', 'δ (°)', 'θ (°)', 'kh', 'ω (°)', '토압계수'];
                        table([['구분', '평상시 안정검토', '평상시 벽체설계', ...(seis ? ['지진시 안정검토', '지진시 벽체설계'] : [])]],
                            names.map((n, i) => [n, ...cols.map(c => c[i])]));
                        const pres = (k, title, x) => {
                            B.push({ t: 'h3', text: `${title} (H = ${f3(k.H)} m, ${k.method})` });
                            for (const l of k.lines || []) eq(l);
                            const qe = k.qEq > 1e-6 ? ` + K × qe × H (qe = ${f2(k.qEq)})` : '';
                            eq(`평상시 토압 P = ½ × γ × H² × K${qe} = ½ × ${f3(P.gamma)} × ${f3(k.H)}² × ${f3(k.K)}${k.qEq > 1e-6 ? ` + ${f3(k.K)} × ${f2(k.qEq)} × ${f3(k.H)}` : ''} = ${f3(k.P0)} kN`);
                            eq(`  Ph = ${f3(k.P0)} × cos(${f3(k.incl)}°) = ${f3(k.Ph)} kN, Pv = ${f3(k.P0)} × sin(${f3(k.incl)}°) = ${f3(k.Pv)} kN, 작용위치 y = ${f3(k.yP)} m${x}`);
                            if (k.Pq > 1e-9) eq(`상재하중 토압 Pq = ${k.method === '시행쐐기토압' ? '시행쐐기 (q 재하 − 무재하)' : `K × q × H = ${f3(k.K)} × ${f3(P.q)} × ${f3(k.H)}`} = ${f3(k.Pq)} kN → Ph = ${f3(k.Pqh)}, Pv = ${f3(k.Pqv)} kN, y = H/2 = ${f3(k.yq)} m`);
                            if (k.dP > 1e-9) eq(`지진시 토압 증분 ΔPAE = ${f3(k.dP)} kN → ΔPh = ${f3(k.dPh)}, ΔPv = ${f3(k.dPv)} kN, 작용위치 y = 0.6H = ${f3(k.yE)} m`);
                        };
                        pres(ks, '안정검토시 토압 (뒷굽 끝 가상배면)', ', x = 뒷굽 끝');
                        pres(kw, '단면검토시 토압 (벽체 배면, 기초 상단)', '');
                    }
                }
                const cb = r.comb || {};
                const rows = [];
                for (const [k, t] of [['factored', '계수하중'], ['service', '사용하중']]) for (const row of cb[k] || []) rows.push([t, row.name, ...['D', 'L', 'H', 'E'].map(x => (n0(row.f && row.f[x]) ? num(row.f[x]) : '')), row.found !== false ? '●' : '', row.wall !== false ? '●' : '']);
                if (rows.length) {
                    h2('하중조합');
                    table([['구분', '조합', '고정하중 D', '활하중 L', '토압 H', '지진 E', '기초', '벽체']], rows);
                    B.push({ t: 'note', text: 'D-고정하중 (구체·뒷굽 위 흙), L-활하중 (상재하중), H-토압, E-지진하중 (관성력 + 지진시 토압 증분)' });
                }
            } else if (meta.id === 'stability') {
                for (const s of sections) {
                    const g = s.geom || {};
                    h2(s.label);
                    B.push({ t: 'h3', text: '1) 작용하중 집계표 (모멘트 중심 = 앞굽 끝)' });
                    if (s.items && s.items.length) {
                        table([['구분', '분류', '수직력 V (kN)', '수평력 H (kN)', 'X (m)', 'Y (m)', 'Mr (kN·m)', 'Mo (kN·m)']],
                            s.items.map((it, k) => [`${k + 1}. ${it.name}`, it.cat, num(it.V, 3), num(it.H, 3), num(n0(g.B) - n0(it.x), 3), num(it.y, 3), num(n0(it.V) * (n0(g.B) - n0(it.x)), 3), num(n0(it.H) * n0(it.y), 3)]));
                    }
                    const sts = s.stability || [];
                    const fstr = (f) => ['D', 'L', 'H', 'E'].filter(k => n0(f && f[k])).map(k => `${f3(f[k])}${k}`).join(' + ');
                    table([['조합', '하중계수', 'V (kN)', 'H (kN)', 'Mr (kN·m)', 'Mo (kN·m)']], sts.map(st => [st.name, fstr(st.f), num(st.V, 3), num(st.H, 3), num(st.Mr, 3), num(st.Mo, 3)]));
                    B.push({ t: 'h3', text: '2) 전도에 대한 안정' });
                    B.push({ t: 'note', text: '합력 작용위치는 평상시 기초폭 중심에서 B/6 이내, 지진시 B/3 이내. 저항모멘트는 전도모멘트의 평상시 ' + (P.fs ? P.fs.overN : 2) + '배, 지진시 ' + (P.fs ? P.fs.overE : 1.5) + '배 이상 [도로교설계기준 5.6.2]' });
                    table([['조합', 'Mr (kN·m)', 'Mo (kN·m)', 'V (kN)', 'S.F', '허용 S.F', 'e (m)', '허용폭 (m)', '판정']],
                        sts.map(st => [st.name, num(st.Mr, 3), num(st.Mo, 3), num(st.V, 3), num(st.FSo, 3), st.fsO, num(st.e, 3), num(st.eAllow, 3), OK(st.okO && st.okE)]));
                    eq(`註) B = ${f3(g.B)} m, M = Mr − Mo, e = B/2 − M/V, S.F = Mr / Mo`);
                    B.push({ t: 'h3', text: '3) 활동에 대한 안정' });
                    table([['조합', 'V (kN)', 'μ', 'Pp (kN)', 'Hu (kN)', 'H (kN)', 'S.F', '허용 S.F', '판정']],
                        sts.map(st => [st.name, num(st.V, 3), num(st.mu, 3), num(st.Pp, 3), num(st.Hr, 3), num(st.H, 3), num(st.FSs, 3), st.fsS, OK(st.okS)]));
                    const F = P.found || {};
                    eq(`註) Hu = V × tanφB + cB × B + Pp = V × ${f3(sts[0] ? sts[0].mu : 0)} + ${f3(F.c)} × ${f3(g.B)}${sts.some(st => st.Pp) ? ' + Pp (활동방지벽 수동토압)' : ''}, S.F = Hu / H`);
                    B.push({ t: 'h3', text: '4) 지지력에 대한 안정' });
                    table([['조합', 'V (kN)', 'M (kN·m)', 'e (m)', 'Qmax (kN/m²)', 'Qmin (kN/m²)', 'Qa (kN/m²)', '판정']],
                        sts.map(st => [st.name, num(st.V, 3), num(st.M, 3), num(st.e, 3), num(st.qmax, 3), num(st.qmin, 3), num(st.qa, 3), OK(st.okB)]));
                    const tri = sts.filter(st => Math.abs(st.e) > g.B / 6).map(st => st.name);
                    const trap = sts.filter(st => Math.abs(st.e) <= g.B / 6).map(st => st.name);
                    if (trap.length) eq(`- 합력이 저면 핵 내 (|e| ≤ B/6, 사다리꼴 분포) : Q = V/B × (1 ± 6e/B) → ${trap.join(', ')}`);
                    if (tri.length) eq(`- 합력이 저면 핵 밖 (|e| > B/6, 삼각형 분포) : Qmax = 2V / [3(B/2 − |e|)] → ${tri.join(', ')}`);
                    const withAb = sts.filter(st => st.ab);
                    if (withAb.length) {
                        const a0 = withAb[0].ab;
                        B.push({ t: 'h3', text: `5) 지반의 허용지지력 (${a0.method})` });
                        eq(`Qu = α·c·Nc + q·Nq + β·γ1·B'·Nγ (형상·깊이 계수 포함), q = γ2 × Df = ${f3(a0.g2)} × ${f3(a0.Df)} = ${f3(a0.g2 * a0.Df)} kN/m²`);
                        eq(`c = ${f3(a0.c)} kN/m², φ = ${f3(a0.phi)}°, γ1 = ${f3(a0.g1)}, γ2 = ${f3(a0.g2)} kN/m³ → Nc = ${f3(a0.Nc)}, Nq = ${f3(a0.Nq)}, Nγ = ${f3(a0.Ng)}`);
                        table([['조합', 'e (m)', "B' = B − 2e (m)", 'qu (kN/m²)', 'S.F', 'qu/S.F', 'Qa (kN/m²)']],
                            withAb.map(st => [st.name, num(st.e, 3), num(st.Be, 3), num(st.ab.qu, 3), st.seis ? 2 : 3, num(st.seis ? st.ab.qaEraw : st.ab.qaNraw, 3), num(st.qa, 3)]));
                        if (withAb.some(st => st.ab.capped)) eq(`※ Qa = min(qu / S.F, 최대 허용지지력 ${f2(F.qaMax)} kN/m²)`);
                    } else for (const st of sts) if (st.qaLine) eq(`${st.name} : ${st.qaLine}`);
                    const rg = s.rigid;
                    if (rg) {
                        B.push({ t: 'h3', text: '6) 확대기초 두께에 대한 강체 검토 [도로교설계기준 5.4.5.2] : βλ ≤ 1.0' });
                        eq(`kv0 = 1/0.3 × α × Eo = 1/0.3 × 1.0 × ${f3(rg.Eo)} = ${f2(rg.kv0)} kN/m³`);
                        eq(`kv = kv0 × (√(B × L) / 0.3)^(−3/4) = ${f2(rg.kv0)} × (√(${f3(rg.B)} × ${f3(rg.L)}) / 0.3)^(−3/4) = ${f3(rg.kv)} kN/m³`);
                        eq(`E = ${f2(rg.E)} kN/m², 확대기초 평균두께 h = ${f3(rg.h)} m`);
                        eq(`β = ⁴√[3kv / (E h³)] = ⁴√[(3 × ${f3(rg.kv)}) / (${f2(rg.E)} × ${f3(rg.h)}³)] = ${f3(rg.beta)} m⁻¹`);
                        eq(`λ = b = min(max(앞굽, 뒷굽), B/2) = min(${f3(rg.b)}, ${f3(rg.B / 2)}) = ${f3(rg.lambda)} m (벽 확대기초, l = 0)`);
                        eq(`βλ = ${f3(rg.beta)} × ${f3(rg.lambda)} = ${f3(rg.val)} ${rg.ok ? '≤ 1.0  ∴ O.K' : '> 1.0  ∴ N.G (탄성체로 검토 필요)'}`);
                    }
                }
            } else if (meta.id === 'members') {
                for (const s of sections) {
                    h2(s.label);
                    table([['부재', 'h (mm)', 'Mu (kN·m)', '조합', 'Vu (kN)', '조합', 'Pu (kN)', 'Ms (kN·m, 사용)']],
                        (s.members || []).map(m => [m.name, num(m.h, 0), num(m.Mu, 3), m.combo || '-', num(m.Vu, 3), m.comboV || m.combo || '-', num(m.Pu, 3), num(m.Ms, 3)]));
                    const sts = (s.stability || []);
                    if (sts.length) B.push({ t: 'note', text: '저판 단면력 = 계수하중조합의 지반반력(사다리꼴/삼각형) − 저판 자중·뒷굽 위 흙·상재하중 (지반반력 산정에 하중계수가 적용되었으므로 반력에는 하중계수를 다시 곱하지 않음)' });
                    eq(`벽체 : 기초 상단 위 토압·관성력에 의한 모멘트, 앞굽 : 벽체 전면, 뒷굽 : 벽체 배면 위치 (전단 위치 — 앞굽 ${P.shearToe || ''}, 뒷굽 ${P.shearHeel || ''})`);
                    for (const m of s.members || []) if (m.note) B.push({ t: 'note', text: `※ ${m.name}: ${m.note}` });
                }
            } else if (meta.id === 'rebar') {
                for (const s of sections) {
                    h2(s.label);
                    for (const m of s.members || []) {
                        const fl = m.flex || {};
                        const rb = m.rebar || {};
                        B.push({ t: 'h3', text: `${m.name} (h = ${f2(m.h)} mm)` });
                        table([['B (mm)', 'H (mm)', 'd (mm)', 'dc (mm)', 'Mu (kN·m)', 'Vu (kN)', '사용철근']], [[num(1000, 0), num(m.h, 0), num(m.d, 1), num(m.h - m.d, 1), num(m.Mu, 3), num(m.Vu, 3), `${rb.dia}@${rb.ctc} (${f2(m.nBars)} EA/m)`]]);
                        const b1 = fl.a && fl.c ? fl.a / fl.c : 0.85;
                        eq(`＊ 강도감소계수 : T = As × fy = ${f3(rb.As)} × ${f2(P.fy)} = ${f3(rb.As * P.fy)} N, C = 0.85 × fck × a × b`);
                        eq(`  a = ${f3(fl.a)} mm, c = a / β1 = ${f3(fl.a)} / ${f3(b1)} = ${f3(fl.c)} mm, εt = 0.003 × (d − c) / c = ${fx(fl.et, 5)} → Φ = ${f3(fl.phi)}`);
                        eq(`＊ 필요철근량 : Mu/Φ = As·fy·(d − a/2), a = As·fy / (0.85·fck·b) → As = ${f3(m.AsReq)} mm²`);
                        eq(`  최소철근 : ρmin = max(1.4/fy, 0.25√fck/fy) = ${fx(m.rhoMinUsed, 5)}, 수축·온도 ${fx(m.AsMinRatio / (1000 * m.h), 4)} × b × h = ${f3(m.AsMinRatio)} mm²`);
                        eq(`  필요 As = max(As, min(4/3·As, ρmin·b·d), 수축·온도) = ${f3(m.AsNeed)} mm² ≤ 사용 ${f3(rb.As)} mm² [사용률 ${f3(rb.As / (m.AsNeed || 1))}]`);
                        eq(`＊ 철근비 : ρuse = As/(b·d) = ${fx(fl.rho, 5)}, ρmax = ${fx(fl.rhoMax, 5)} → ${fl.rho <= fl.rhoMax ? 'ρuse ≤ ρmax  ∴ O.K' : 'ρuse > ρmax  ∴ N.G'}`);
                        if (m.pm) eq(`＊ 휨 (축력 무시) : ΦMn = Φ × As × fy × (d − a/2) = ${f3(fl.phi)} × ${f3(rb.As)} × ${f2(P.fy)} × (${f3(m.d)} − ${f3(fl.a)}/2) = ${f3(m.phiMn0)} kN·m → 축력 Pu = ${f3(m.Pu)} kN 을 고려한 P-M 상관 강도 사용`);
                        eq(`＊ 휨 : ΦMn${m.pm ? ' (P-M 상관, Pu 고려)' : ` = Φ × As × fy × (d − a/2) = ${f3(fl.phi)} × ${f3(rb.As)} × ${f2(P.fy)} × (${f3(m.d)} − ${f3(fl.a)}/2)`} = ${f3(m.phiMn)} kN·m ${m.okM ? '≥' : '<'} Mu = ${f3(m.Mu)}  ∴ ${m.okM ? 'O.K' : 'N.G'} [안전율 ${f3(m.Mu > 0 ? m.phiMn / m.Mu : null)}]`);
                        const sh = m.shear || {};
                        eq(`＊ 전단 : ΦVc = ${f3(sh.phi)} × 1/6 × √fck × b × d = ${f3(sh.phi)} × 1/6 × √${f2(P.fck)} × 1000 × ${f3(m.d)} = ${f3(m.phiVc)} kN ${m.okV ? '≥' : '<'} Vu = ${f3(m.Vu)}  ∴ ${m.okV ? 'O.K' : 'N.G'}${sh.needStirrup === false ? ' (전단보강 불필요)' : ''}`);
                        eq(`＊ 수축·온도철근 : ${fx(m.shrink, 4)} × h × b = ${fx(m.shrink, 4)} × ${f2(m.h)} × 1000 = ${f3(m.shrink * m.h * 1000)} mm² (양면 합, 노출면에 1/2 ~ 2/3 배치)`);
                        if (m.note) B.push({ t: 'note', text: `※ ${m.note}` });
                    }
                }
            } else if (meta.id === 'service') {
                for (const s of sections) {
                    h2(s.label);
                    for (const m of s.members || []) {
                        const cr = m.crack;
                        const rb = m.rebar || {};
                        B.push({ t: 'h3', text: `${m.name}` });
                        if (!cr) { eq('사용하중 모멘트가 없어 균열 검토 생략'); continue; }
                        eq(`① 응력 산정 : Ms = ${f3(m.Ms)} kN·m, n = Es/Ec = ${cr.n}`);
                        eq(`  χ = −nAs/b + (nAs/b)·√[1 + 2bd/(nAs)] = −${cr.n}×${f3(rb.As)}/1000 + ${cr.n}×${f3(rb.As)}/1000 × √[1 + 2×1000×${f3(m.d)}/(${cr.n}×${f3(rb.As)})] = ${f3(cr.x)} mm`);
                        eq(`  fs = Ms / [As × (d − χ/3)] = ${f3(m.Ms)}×10⁶ / [${f3(rb.As)} × (${f3(m.d)} − ${f3(cr.x)}/3)] = ${f3(cr.fs)} MPa`);
                        if (cr.method === '균열폭') {
                            eq(`② 균열폭 : w = 1.08 βc fs ∛(dc·A) × 10⁻⁵ = ${fx(cr.w, 4)} mm ${cr.ok ? '≤' : '>'} wa = ${fx(cr.wa, 4)} mm  ∴ ${cr.ok ? 'O.K' : 'N.G'}`);
                        } else {
                            const ccv = m.cover - barD(rb.dia) / 2;
                            const fsU = Math.min(cr.fs, 2 / 3 * P.fy);
                            if (fsU < cr.fs - 1e-9) eq(`  fs > 2/3 × fy 이므로 fs = 2/3 × ${f2(P.fy)} = ${f2(fsU)} MPa 적용`);
                            eq(`② 철근의 최대 중심간격 : Cc = ${f2(m.cover)} − ${f2(barD(rb.dia))}/2 = ${f2(ccv)} mm (철근 표면 ~ 콘크리트 표면), κcr = ${cr.kcr}`);
                            eq(`  S1 = 375 × (κcr / fs) − 2.5 × Cc = 375 × (${cr.kcr} / ${f2(fsU)}) − 2.5 × ${f2(ccv)} = ${f2(375 * cr.kcr / fsU - 2.5 * ccv)} mm`);
                            eq(`  S2 = 300 × (κcr / fs) = 300 × (${cr.kcr} / ${f2(fsU)}) = ${f2(300 * cr.kcr / fsU)} mm → Sa = ${f2(cr.sAllow)} mm`);
                            eq(`  S = 1000 / ${f2(m.nBars)} EA = ${f2(cr.s)} mm ${cr.ok ? '≤' : '>'} Sa = ${f2(cr.sAllow)} mm  ∴ ${cr.ok ? 'O.K' : 'N.G'}`);
                        }
                    }
                }
            }
        } catch (e) { B.push({ t: 'note', text: `[${meta.title}] 출력 오류: ${e.message}` }); }
        return { id: meta.id, no: i + 1, title: meta.title, subs, blocks: hBlocks(B, +P.fy || 0) };
    });
    const report = {
        title: `${c.name || ''} ${r.name} 구조계산서`.trim(), project: (p.info && p.info.projectName) || '',
        checks: [], checkNames: [r.name], chapters, figures, ok: r.ok, raw: r,
        toc: chapters.map(x => ({ id: x.id, no: x.no, title: x.title, subs: x.subs })),
    };
    report.html = reportHtml(report, { cover: opts.cover !== false, toc: opts.toc !== false, figWidth: opts.figWidth || 560 });
    return report;
}
