// Q-1 여러 암거 총괄 집계표 (quantitiesAll), Q-2 신구접합, Q-3 누락 공종, Q-4 규칙 옵션, Q-5 치환기초, Q-7 형식: 수로암거 4개소 .acu 를 한 프로젝트로 모아 열·합계·강종표·Excel 확인
// node tools/acu/q1_test.mjs   (aculvert/ 샘플이 없으면 예제 2개 암거로)
globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem() {}, removeItem() {} };
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath, pathToFileURL } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const R = (m) => pathToFileURL(path.join(root, 'js', m)).href;
const M = await import(R('core/model.js'));
const store = (await import(R('core/store.js'))).default;
const Q = await import(R('calc/quantity.js'));
let n = 0, fail = 0;
const chk = (ok, msg) => { n++; if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };
const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));

const D = path.join(root, 'aculvert/수로암거설계자료/02.암거계산서/02.수로암거/INPUT');
const stas = ['0+237.61/수로암거(STA237)', '0+371.42/수로암거(STA371)', '0+577.39/수로암거(STA577)', '0+767.95/수로암거(STA767)'];
let p;
if (fs.existsSync(path.join(D, stas[0] + '.acu'))) {
    const { importAcu } = await import(R('calc/acuImport.js'));
    for (const s of stas) {
        const { project } = await importAcu(fs.readFileSync(path.join(D, s + '.acu')), 'x', (u) => zlib.inflateSync(u));
        const q = M.normalizeProject(project);
        q.culverts[0].name = s.slice(0, 8);
        if (!p) p = q; else p.culverts.push(q.culverts[0]);
    }
} else {
    p = M.normalizeProject(M.exampleProject());
    const c2 = JSON.parse(JSON.stringify(p.culverts[0]));
    c2.name = '암거2';
    p.culverts.push(c2);
}
store.replace(M.normalizeProject(p));
const P = store.project;
const all = Q.quantitiesAll(P);
chk(all.errors.length === 0 && all.cols.length === P.culverts.length, `암거 열 ${all.cols.join(', ')}`);
// 열 값 = 각 암거 단독 산출 총괄집계표 값, 합계 = 열 합
const singles = P.culverts.map((c, ci) => Q.quantities(P, { ci }));
let okG = true, okT = true;
for (const it of all.sheet('m-general').items) {
    it.vals.forEach((v, k) => { const x = singles[k].sheet('g-total').items.find(y => y.key === it.key); if (!near(v || 0, x ? x.total : 0)) okG = false; });
    if (!near(it.total, it.vals.reduce((s, v) => s + (v || 0), 0))) okT = false;
}
chk(okG && okT, `일반 총괄 ${all.sheet('m-general').items.length}행: 열 = 암거별 총괄집계표, 계 = 열 합`);
const ge = all.sheet('m-earth');
chk(ge.items.every(it => it.vals.every((v, k) => { const x = singles[k].sheet('e-total').items.find(y => y.key === it.key); return near(v || 0, x ? x.total : 0); })), `토공 총괄 ${ge.items.length}행`);
// 철근: 강종 TOTAL NET 열 = 암거별 순중량
const rb = all.sheet('m-rebar');
const tot = rb.items.filter(it => /\|TOTAL\|NET\|/.test(it.key));
const netCol = all.cols.map((_, k) => tot.reduce((s, it) => s + (it.vals[k] || 0), 0));
chk(netCol.every((v, k) => Math.abs(v - singles[k].totals.rebarNet) < 1e-6), `철근 TOTAL NET ${netCol.map(v => v.toFixed(3)).join(' / ')} = 암거별 순중량`);
chk(rb.items.some(it => /할증 \d+%/.test(it.sub)), '직경별 NET / 할증 행');
// 참조 없는 독립 시트 (다른 암거 시트 id 와 섞이지 않음)
chk(all.sheets.every(s => s.items.every(it => it.refs.every(r => r == null))), '셀 참조 없음');
const xml = Q.quantityToExcelXml(all, { sheets: all.sheets.map(s => s.id) });
chk((xml.match(/<Worksheet /g) || []).length === 3 && !/undefined|NaN/.test(xml), 'Excel 3 시트 (일반·철근·토공)');
// Q-2 신구접합: 개소 입력 → 시점 블록에 스티로폼(10 mm)·내면 실런트·시트방수·다웰바 (ACulvert 371 2개소, 577 1개소, 767 2개소)
{
    const nOld = P.culverts.map((_, i) => [0, 2, 1, 2][i] || 0);
    const p2 = JSON.parse(JSON.stringify(P));
    p2.output = { ...(p2.output || {}), quantity: { byCulvert: Object.fromEntries(nOld.map((v, i) => [i, { general: { oldJoint: v } }])) } };
    store.replace(M.normalizeProject(p2));
    const a2 = Q.quantitiesAll(store.project);
    const g2 = a2.sheet('m-general');
    const row = (grp, spec) => g2.items.find(it => it.group === grp && (!spec || it.spec === spec));
    const sw = row('시트방수');
    if (P.culverts.length === 4) chk(sw && [6.4, 4.08, 8.16].every((v, k) => Math.abs(sw.vals[k + 1] - v) < 1e-6) && sw.vals[0] == null, `시트방수 ${sw ? sw.vals.map(v => (v == null ? '-' : v.toFixed(2))).join(' / ') : '없음'} (ACulvert - / 6.40 / 4.08 / 8.16)`);
    const st = row('스티로폼', '10 mm');
    chk(st && nOld.every((k, i) => (k ? Math.abs(st.vals[i] - k * singles[i].sheet('g-b0').items.find(it => it.group === '스티로폼').qty) < 1e-6 : st.vals[i] == null)), '스티로폼 10 mm = 단면적 × 신구 개소');
    const se = row('실런트'), se0 = all.sheet('m-general').items.find(it => it.group === '실런트');
    chk(se && nOld.every((k, i) => (k ? se.vals[i] > (se0.vals[i] || 0) : Math.abs((se.vals[i] || 0) - (se0.vals[i] || 0)) < 1e-9)), '실런트: 신구접합 내면 추가');
    chk(!all.sheet('m-general').items.some(it => it.group === '시트방수'), '신구접합 0 이면 시트방수 없음');
}
// Q-3 누락 공종: 평판재하시험(직접기초 블록 수), 철근가공조립(일반, 순중량), 표면강화제(옵션, = 시공이음 면정리)
{
    const gi = (grp) => all.sheet('m-general').items.find(it => it.group === grp);
    const pl = gi('평판재하시험');
    const nbk = P.culverts.map(c => M.blocks(c).length);
    chk(pl && pl.vals.every((v, k) => v === nbk[k]), `평판재하시험 ${pl ? pl.vals.join(' / ') : '없음'} = 블록 수 ${nbk.join(' / ')}${P.culverts.length === 4 ? ' (ACulvert 1 / 2 / 3 / 5)' : ''}`);
    const as = gi('철근가공,조립');
    chk(as && as.vals.every((v, k) => Math.abs(v - singles[k].totals.rebarNet) < 1e-5), '일반 집계 철근가공조립 = 철근 순중량');
    chk(!gi('표면강화제'), '표면강화제 기본 출력 안 함');
    const p3 = JSON.parse(JSON.stringify(P));
    p3.output = { ...(p3.output || {}), quantity: { byCulvert: Object.fromEntries(P.culverts.map((_, i) => [i, { items: { hardener: true } }])) } };
    store.replace(M.normalizeProject(p3));
    const a3 = Q.quantitiesAll(store.project).sheet('m-general').items;
    const hd = a3.find(it => it.group === '표면강화제'), cj = a3.find(it => it.group === '시공이음 면정리');
    chk(hd && cj && hd.vals.every((v, k) => Math.abs(v - cj.vals[k]) < 1e-9), `표면강화제 (선택) ${hd ? hd.total.toFixed(3) : '-'} = 시공이음 면정리`);
}
// Q-4 규칙 옵션 (ACulvert 수로암거): 동바리 헌치 공제, 마구리 한 번, 다웰바 ROUNDUP, 스페이서 수직/수평
if (P.culverts.length === 4) {
    const gen = { shoreHaunch: true, jointFormOnce: true, dowelRule: 'ROUNDUP(L/ctc)', spacerRule: '수직/수평' };
    const p4 = JSON.parse(JSON.stringify(P));
    p4.output = { ...(p4.output || {}), quantity: { byCulvert: Object.fromEntries(P.culverts.map((_, i) => [i, { general: gen }])) } };
    store.replace(M.normalizeProject(p4));
    const a4 = Q.quantitiesAll(store.project).sheet('m-general').items;
    const v = (grp, spec, k) => (a4.find(it => it.group === grp && (!spec || it.spec === spec)) || { vals: [] }).vals[k];
    const rel = (a, b, t) => a != null && Math.abs(a - b) <= Math.abs(b) * t;
    chk(rel(v('동바리', null, 1), 94.62, 0.002) && rel(v('동바리', null, 0), 76.25, 0.002), `동바리 헌치 공제 371 ${v('동바리', null, 1)?.toFixed(3)} (94.62), 237 ${v('동바리', null, 0)?.toFixed(3)} (76.25)`);
    chk(rel(v('스페이서', '수직용', 1), 233.5, 0.002) && rel(v('스페이서', '수평용', 1), 96.8, 0.002) && rel(v('스페이서', '수직용', 2), 692.1, 0.002) && rel(v('스페이서', '수평용', 2), 244.6, 0.002),
        `스페이서 수직/수평 371 ${v('스페이서', '수직용', 1)?.toFixed(2)}/${v('스페이서', '수평용', 1)?.toFixed(2)} (233.5/96.8), 577 ${v('스페이서', '수직용', 2)?.toFixed(2)}/${v('스페이서', '수평용', 2)?.toFixed(2)} (구체 692.1/244.6)`);
    const q1 = Q.quantities(store.project, { ci: 1 });
    const ends = [0, 1].map(bi => q1.sheet(`g-b${bi}`).items.filter(it => it.group === '거푸집').flatMap(it => it.caps).filter(c => /단부 마구리/.test(c.cap)).reduce((s, c) => s + c.lines.reduce((a, l) => a + l.value, 0), 0));
    chk(Math.abs(ends[0] - 2 * ends[1]) < 1e-6 && ends[1] > 0, `마구리 한 번: 블럭1 ${ends[0].toFixed(3)} (시점+이음), 블럭2 ${ends[1].toFixed(3)} (종점)`);
    const dw = q1.sheet('g-b0').items.find(it => it.group === '다웰바');
    chk(dw && dw.caps.some(c => /하부슬래브/.test(c.cap) && c.lines[0].value === 18), '다웰바 ROUNDUP(2.6 / 0.15) = 18');
}
// Q-5 치환기초: 577·767 치환 콘크리트 1.0 x 3.2 x L (ACulvert 177 / 269.3, L 55.3 / 84.17)
if (P.culverts.length === 4) {
    const p5 = JSON.parse(JSON.stringify(P));
    const FT = await import(pathToFileURL(path.resolve('js/calc/foundType.js')).href);
    for (const k of [2, 3]) { const c5 = p5.culverts[k]; c5.foundType = FT.getFoundType(c5); for (const r of c5.foundType.rows) { r.type = '치환기초'; r.replT = 1000; } }
    store.replace(M.normalizeProject(p5));
    const a5 = Q.quantitiesAll(store.project).sheet('m-general').items;
    const rp = a5.find(it => it.group === '콘크리트' && it.sub === '치환');
    const ok = rp && rp.vals[0] == null && Math.abs(rp.vals[2] - 177) < 177 * 0.01 && Math.abs(rp.vals[3] - 269.3) < 269.3 * 0.01;
    chk(ok, `치환 콘크리트 577 ${rp?.vals[2]?.toFixed(2)} (177), 767 ${rp?.vals[3]?.toFixed(2)} (269.3)`);
}
// Q-7 형식: 난간벽·차수벽 별도 열 (371: 콘크리트 1.248, 거푸집 9.84, 스페이서 9.36), ACulvert 이름·0 행
if (P.culverts.length === 4) {
    const p7 = JSON.parse(JSON.stringify(P));
    p7.output = { quantity: { byCulvert: Object.fromEntries(P.culverts.map((_, i) => [i, { parapetCol: true, acuSummary: true }])) } };
    // ACulvert 371 난간벽 0.2 x 0.3, 차수벽 0.3 x 0.6 (가져오기에는 난간벽 치수가 없다)
    const PG = await import(pathToFileURL(path.resolve('js/calc/parapetGeom.js')).href);
    const pa = JSON.parse(JSON.stringify(PG.getParapet(p7.culverts[1])));
    for (const e of pa.ends) { e.rail = { ...e.rail, use: true, Wh: 300, Wt1: 200, Wt2: 200 }; e.cut = { ...e.cut, use: true, H: 600, CT1: 300, CT2: 0 }; }
    p7.culverts[1].parapet = pa;
    store.replace(M.normalizeProject(p7));
    const r7 = Q.quantities(store.project, { ci: 1 });
    const t7 = r7.sheet('g-total');
    const k = t7.cols.indexOf('난간벽');
    const v = (g, sp) => t7.items.filter(it => it.group === g && (!sp || it.spec === sp)).reduce((a, it) => a + (it.vals[k] || 0), 0);
    chk(k === 1 && t7.cols[0] === '암거', `열 ${t7.cols.join(' / ')}`);
    chk(Math.abs(v('콘크리트') - 1.248) < 1e-3 && Math.abs(v('거푸집') - (9.84 + 0.48)) < 1e-3 && Math.abs(v('스페이서') - 9.36) < 1e-3,
        `난간벽 열 콘크리트 ${v('콘크리트').toFixed(3)} (1.248), 거푸집 ${v('거푸집').toFixed(3)} (9.84 + 마구리 0.48: ACulvert 는 양끝 합쳐 2개), 스페이서 ${v('스페이서').toFixed(3)} (9.36)`);
    const p7b = JSON.parse(JSON.stringify(p7)); p7b.output = {};
    store.replace(M.normalizeProject(p7b));
    const base = Q.quantities(store.project, { ci: 1 }).sheet('g-total');
    store.replace(M.normalizeProject(p7));
    const sumAll = (sh, g) => sh.items.filter(it => it.group === g).reduce((a, it) => a + it.total, 0);
    chk(['콘크리트', '거푸집'].every(g => Math.abs(sumAll(t7, g) - sumAll(base, g)) < 1e-6), '난간벽 분리 전후 합계 같음 (콘크리트·거푸집)');
    const names = t7.items.map(it => it.group);
    chk(names.includes('스치로폴') && names.includes('수팽창 지수제') && !names.includes('스티로폼') && t7.items.some(it => it.group === '철근 가공조립' && it.spec === '보통' && it.total === 0),
        'ACulvert 이름 (스치로폴, 수팽창 지수제) + 0 행 (철근 가공조립 보통)');
    const sty = t7.items.filter(it => it.group === '스치로폴').map(it => it.spec).join(', ');
    chk(/T=20mm/.test(sty) && /T=10mm/.test(sty), `스치로폴 ${sty}`);
    Q.quantityToExcelXml(r7);
    const all7 = Q.quantitiesAll(store.project);
    chk(all7.sheet('m-general').items.some(it => it.group === '스치로폴'), '총괄 집계도 ACulvert 이름');
}
// 수량 xlsx: 시트 수·수식 수가 .xls(XML) 출력과 같다
{
    const r = Q.quantities(store.project, { ci: 0 });
    const bytes = Q.quantityToXlsx(r, {});
    const xml = Q.quantityToExcelXml(r, {});
    const txt = Buffer.from(bytes).toString('latin1');
    const nSheet = (txt.match(/xl\/worksheets\/sheet\d+\.xml/g) || []).length / 2;   // 로컬 헤더 + 중앙 디렉터리
    const nF = (txt.match(/<f>/g) || []).length, nFx = (xml.match(/ss:Formula=/g) || []).length;
    chk(bytes[0] === 0x50 && bytes[1] === 0x4b && nSheet === r.sheets.length && nF === nFx && nF > 0, `수량 xlsx: 시트 ${nSheet}, 수식 ${nF} (.xls ${nFx})`);
}
console.log(`${n}건 중 실패 ${fail}`);
process.exit(fail ? 1 : 0);
