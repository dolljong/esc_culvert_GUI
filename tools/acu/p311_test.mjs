// P3-11: 현장타설말뚝 — 철근 제원(주철근 구간·띠철근·크로스 타이 × 본수), 배근도 시트, 말뚝 수량(본수·연장·콘크리트)
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
import path from 'path'; import { pathToFileURL } from 'url';
const R = (m) => pathToFileURL(path.resolve('js', m)).href;
const M = await import(R('core/model.js'));
const store = (await import(R('core/store.js'))).default;
const SH = await import(R('calc/sheets.js'));
const BS = await import(R('calc/barSchedule.js'));
const CB = await import(R('calc/cipBars.js'));
const FT = await import(R('calc/foundType.js'));
const Q = await import(R('calc/quantity.js'));
let n = 0, fail = 0;
const chk = (ok, msg) => { n++; if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };
const mk = (pile) => {
    const p = M.normalizeProject(M.exampleProject());
    const c = p.culverts[0];
    const ft = FT.getFoundType(c);
    ft.rows[0].type = '말뚝기초'; ft.rows[0].pile = pile;
    c.foundType = ft;
    store.replace(p);
    return store.project;
};
{
    const p = mk('현장타설말뚝'), c = p.culverts[0];
    const piles = CB.pileList(c, 0);
    const b = CB.cipBlockData(c, 0);
    const rows = BS.scheduleRows(p, c, 0).filter(r => r.cat === '현장타설말뚝');
    const z1 = rows.find(r => /주철근 1구간/.test(r.desc)), z2 = rows.find(r => /주철근 2구간/.test(r.desc)), hp = rows.find(r => /띠철근/.test(r.desc)), tie = rows.filter(r => /크로스 타이/.test(r.desc));
    chk(piles.length > 0 && z1 && z1.count === b.main.ea1 * piles.length, `말뚝 ${piles.length}본, 주철근 1구간 ${z1 && z1.count} = ${b.main.ea1} × ${piles.length}`);
    const L = piles[0].len, end = L - b.main.dc1;
    chk(z2 && z2.dims.A === Math.round(end - b.main.L[0]) && z1.dims.A > b.main.L[0] + b.main.uL, `주철근 길이 1구간 ${z1.dims.A} (uL + L1 + 이음), 2구간 ${z2 && z2.dims.A}`);
    const lv = CB.cipLevels(end, [b.hoop.L1, b.hoop.L2], b.hoop.ctc).length;
    chk(hp && hp.shape === 12 && hp.count === lv * piles.length, `띠철근 원형 ${hp && hp.count} = ${lv}단 × ${piles.length}`);
    chk(tie.length > 0 && tie.every(r => r.shape === 9), `크로스 타이 ${tie.map(r => `${r.dims.A}×${r.count}`).join(', ')}`);
    const sh = SH.flatSheets(SH.listSheets(p)).find(x => /BLOCK1 현장타설말뚝 배근도/.test(x.title));
    const tt = sh ? sh.build().entities.filter(e => e.type === 'text').map(e => e.str) : [];
    chk(['말뚝 배치도', '말뚝 측면도', '단면 A-A', '철 근 재 료 표'].every(k => tt.includes(k)) && tt.includes(z1.mark), '배근도 시트: 배치도·측면도·단면·재료표·기호');
}
{
    // 수량: 말뚝 본수·연장 (현장타설말뚝만 콘크리트)
    const txtOf = (pile) => JSON.stringify(Q.quantities(mk(pile), { ci: 0 }).sheet('g-total'));
    const a = txtOf('현장타설말뚝'), b = txtOf('타입강관말뚝');
    chk(/"말뚝"/.test(a) && /말뚝 콘크리트/.test(a) && /현장타설말뚝 Φ1000/.test(a), '총괄집계표: 말뚝 본수·연장·말뚝 콘크리트 (현장타설말뚝)');
    chk(/"말뚝"/.test(b) && !/말뚝 콘크리트/.test(b) && /타입강관말뚝 Φ508/.test(b), '총괄집계표: 강관말뚝 본수·연장 (콘크리트 없음)');
    const q0 = Q.quantities(M.normalizeProject(M.exampleProject()), { ci: 0 });
    chk(!/"말뚝"/.test(JSON.stringify(q0.sheet('g-total'))), '직접기초: 말뚝 항목 없음');
}
// P4-8: 철도 도상 — 포장 종류 '도상(자갈)' 은 재료특성 도상 단위중량으로 포장하중
{
    const LH = await import(R('calc/loadHelpers.js'));
    const D = await import(R('calc/design.js'));
    const p = M.normalizeProject(M.exampleProject());
    const d = D.getDesign(p);
    d.env.gBallast = 19;
    const q = LH.paveLoad(d, { type: LH.PAVE_BALLAST, t: 600 });
    const qa = LH.paveLoad(d, { type: '아스팔트 포장', t: 600 });
    chk(Math.abs(q.q - 0.6 * 19) < 1e-9 && Math.abs(qa.q - 0.6 * d.env.gAsphalt) < 1e-9, `도상 0.6 m × 19 = ${q.q.toFixed(2)} kN/m² (아스팔트 ${qa.q.toFixed(2)})`);
}
// P4-3: 3D 보기 — 말뚝·잡석
{
    const M3 = await import(R('calc/model3d.js'));
    const p = mk('PHC말뚝');
    const m = M3.buildModel3d(p, p.culverts[0]);
    const pile = m.parts.find(x => x.key === 'pile');
    const np = [0, 1, 2].reduce((a, bi) => a + CB.pileList(p.culverts[0], bi).length, 0);
    const zmin = pile ? Math.min(...pile.faces.flatMap(f => f.pts.map(q => q[2]))) : 0;
    chk(pile && pile.faces.length === np * 14 && zmin < -1000, `3D 말뚝 ${np}본 (면 ${pile && pile.faces.length}, 선단 z ${zmin})`);
    const p2 = M.normalizeProject(M.exampleProject());
    const ft = FT.getFoundType(p2.culverts[0]); ft.rows[0].type = '잡석기초'; p2.culverts[0].foundType = ft;
    store.replace(p2);
    const m2 = M3.buildModel3d(store.project, store.project.culverts[0]);
    chk(m2.parts.some(x => x.key === 'rubble' && x.faces.length > 0) && !m2.parts.some(x => x.key === 'pile'), '3D 잡석 (잡석기초), 말뚝 없음');
}
// P4-3: 3D 보기 — 기둥형 중간벽, 옹벽식 날개벽 기초
{
    const M3 = await import(R('calc/model3d.js'));
    const BC = await import(R('calc/beamCol.js'));
    const WG = await import(R('calc/wingGeom.js'));
    const p = M.normalizeProject(M.exampleProject());
    const c = p.culverts[0];
    const before = M3.buildModel3d(p, c);
    const setType = (o) => { if (o && typeof o === 'object') { if (Array.isArray(o.walls)) o.walls.forEach(w => { if (w && 'C' in w) w.type = '사각기둥'; }); Object.values(o).forEach(setType); } };
    setType(c);
    store.replace(p);
    const c2 = store.project.culverts[0];
    const nCol = M.blocks(c2).reduce((a, b) => a + BC.columnWalls(c2, b.index).reduce((x, cw) => x + cw.n, 0), 0);
    const m = M3.buildModel3d(store.project, c2);
    const body = m.parts.find(x => x.key === 'body');
    chk(nCol > 0 && !m.warnings.some(w => /기둥형/.test(w)) && body.faces.length !== before.parts.find(x => x.key === 'body').faces.length, `3D 기둥형 중간벽: 기둥 ${nCol}개 (경고 ${m.warnings.length})`);
    // 기둥 사이 열린 곳: 벽체 중심선(x = 5250)·높이 중간에 세로 면(벽면)이 없어야 한다 → 기둥 옆면만 (기둥 수 × 4 + 구멍 면)
    const pos = WG.installedWings(c2);
    const p3 = M.normalizeProject(M.exampleProject());
    const c3 = p3.culverts[0];
    c3.wings = c3.wings || {}; c3.wings.pos = c3.wings.pos || WG.defaultWingPosFor(c3);
    for (const k of Object.keys(c3.wings.pos)) if (c3.wings.pos[k].type !== '설치안함') c3.wings.pos[k].type = '옹벽식';
    store.replace(p3);
    const m3 = M3.buildModel3d(store.project, store.project.culverts[0]);
    const wing = m3.parts.find(x => x.key === 'wing');
    const nW = WG.installedWings(store.project.culverts[0]).length;
    chk(nW === 0 || (wing && wing.faces.length > nW * 6 && !m3.warnings.some(w => /날개벽/.test(w))), `3D 옹벽식 날개벽 ${nW}개 단면 밀어내기 (면 ${wing ? wing.faces.length : 0}, 경고 ${m3.warnings.join('; ') || '없음'})`);
    void pos;
}
console.log(`${n}건 중 실패 ${fail}`);
