// P4-1: 3D Plate 결과(.anl) → 단면검토 설계 단면력 (Center / 평균 / 최대)
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
import path from 'path'; import { pathToFileURL } from 'url';
const R = (m) => pathToFileURL(path.resolve('js', m)).href;
const M = await import(R('core/model.js'));
const store = (await import(R('core/store.js'))).default;
const PM = await import(R('calc/plateMct.js'));
const DF = await import(R('calc/designForces.js'));
let n = 0, fail = 0;
const chk = (ok, msg) => { n++; if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };
store.replace(M.normalizeProject(M.exampleProject()));
const p = store.project, c = p.culverts[0];
const base = DF.designForces(p, c, 0);
const model = PM.plateModel(p, c, 0, {});
const mesh = model.mesh, r = base.r;
// 가짜 ANL 결과: 판 Mxx = −1.1 × 2D 포락 모멘트 (부호 반대), 길이방향으로 가운데가 1.0, 끝이 0.8 배
const elems = new Map();
const yMid = (mesh.ys[0] + mesh.ys[mesh.ys.length - 1]) / 2;
const kindsOf = { ENVULT: ['factored'], ENVECC: ['factoredEcc'], ENVUSE: ['service'], ENVEQC: ['eqCollapse'], ENVEQF: ['eqFunction'] };
for (const e of mesh.plates) {
    const g = mesh.groupDefs.find(q => q.id === e.group);
    const s = (e.s0 + e.s1) / 2 - (g.kind === 'slab' ? 0 : g.y0);
    const fy = yMid >= e.y0 && yMid <= e.y1 ? 1 : 0.8;
    const er = {};
    for (const [nm, kinds] of Object.entries(kindsOf)) {
        if (!r.combos.some(x => kinds.includes(x.kind))) continue;
        const en = r.envelope(kinds, e.group, s);
        if (!isFinite(en.Mmax)) continue;
        er[`${nm}(max)`] = { cent: { Mxx: -1.1 * fy * en.Mmin, Vxx: 1.1 * fy * Math.max(Math.abs(en.Vmax), Math.abs(en.Vmin)), Fxx: 0 }, nodes: {} };
        er[`${nm}(min)`] = { cent: { Mxx: -1.1 * fy * en.Mmax, Vxx: 0, Fxx: 0 }, nodes: {} };
    }
    elems.set(e.id, er);
}
const res = { loads: [...new Set([...elems.values()].flatMap(er => Object.keys(er)))], elems, count: elems.size };
chk(PM.envelopeLoads(res, ['factored']).length === 2 && PM.envelopeLoads(res, ['service']).every(l => /^ENVUSE/.test(l)), `포락 하중 이름 ${res.loads.length}개 인식`);
PM.setPlateResult(0, model.checkIndex, { res, mesh, name: 'fake.anl' });
chk(DF.plateApplied(p, c, 0) === null, "적용 '사용 안 함' → 2D 값 그대로");
const ratio = (mode) => {
    c.plate3d = { ...(c.plate3d || {}), apply: mode };
    const d = DF.designForces(p, c, 0);
    const out = [];
    d.groups.forEach((g, gi) => g.cols.forEach((col, ci) => {
        const b = base.groups[gi].cols[ci];
        // 요소 중앙값이라 위치가 반 칸 어긋난다 → 모멘트가 큰 열(경간 중앙·단부)만 비율 비교
        for (const f of ['A', 'B']) if (Math.abs(b.M[f]) > 50 && col.plate) out.push({ k: col.M[f] / b.M[f], f, id: g.id, s: col.s });
    }));
    return { d, out };
};
const ce = ratio('Center'), av = ratio('평균'), mx = ratio('최대');
const med = (a) => { const v = a.map(x => x.k).sort((x, y) => x - y); return v[Math.floor(v.length / 2)]; };
chk(ce.out.length > 4 && ce.out.every(x => x.k > 0), `부호 맞춤: 판 Mxx 부호가 반대여도 같은 인장면 (${ce.out.length}곳)`);
chk(Math.abs(med(ce.out) - 1.1) < 0.12 && Math.abs(med(mx.out) - 1.1) < 0.12, `Center·최대 ≈ 1.1 × 2D (중앙값 ${med(ce.out).toFixed(3)}, ${med(mx.out).toFixed(3)})`);
chk(med(av.out) < med(ce.out) - 0.05 && med(av.out) > 0.8, `평균 < Center (${med(av.out).toFixed(3)})`);
const col0 = ce.d.groups[0].cols[0];
chk(col0.plate === 'Center' && col0.frame && isFinite(col0.frame.M.A), '열에 plate 방식·2D 값(frame) 보존');
PM.setPlateResult(0, model.checkIndex, null);
chk(DF.plateApplied(p, c, 0) === null && !DF.designForces(p, c, 0).groups[0].cols[0].plate, '결과가 없으면 2D 값');
// P4-7: 전체 암거 일괄 해석, 하중조합 xlsx
{
    const CB = await import(R('calc/combos.js'));
    const rows = DF.analyzeAll(p);
    chk(rows.length >= p.culverts.length && rows.every(x => x.ok && x.M > 0 && x.V > 0 && x.Mat), `일괄 해석 ${rows.length}건 (${rows.map(x => `${x.culvert} ${x.name} M ${x.M.toFixed(1)}`).join(', ').slice(0, 80)})`);
    const b = CB.comboXlsx(p, c, 0);
    const txt = Buffer.from(b).toString('latin1');
    chk(b[0] === 0x50 && b[1] === 0x4b && (txt.match(/<sheet name=/g) || []).length >= 2, `하중조합 xlsx 시트 ${(txt.match(/<sheet name=/g) || []).length}개`);
}
console.log(`${n}건 중 실패 ${fail}`);
process.exit(fail ? 1 : 0);
