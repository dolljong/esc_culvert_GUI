// .acu 가져오기 회귀 시험: node tools/acu/acu_import_test.mjs
// 샘플 폴더(aculvert/, 저장소에 넣지 않음)가 있을 때만 대조한다. 기댓값은 각 계산서·도면에서 확인한 값.
import fs from 'fs';
import zlib from 'zlib';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { importAcu } = await import(pathToFileURL(path.join(root, 'js/calc/acuImport.js')).href);
const { blocks } = await import(pathToFileURL(path.join(root, 'js/core/model.js')).href);

const S = 'aculvert/수로암거설계자료/02.암거계산서/02.수로암거/INPUT';
// 당진 수문#2 (3련 5.3×6.0, Version 3752/3767) — 저장소 밖 프로젝트 폴더. 기댓값: 수문#2 권양대구간·유입관로 계산서(0908·0909)
const DJ = 'C:/project/261211_PC암거검토/02 계산서최종/Aculvert data';
const B3 = 'aculvert/항양-창녕 9공구 수로암거 설계자료/01 부체도로#3 STA.0+098.709/부체#3 STA.0+090.451_구조계산.acu';
const cases = [
    { f: `${S}/0+371.42/수로암거(STA371).acu`, H: 2000, UT: 300, LT: 400, len: [12.1, 12.1], ang: [90, 90], hn: 300, fck: 35, fy: 400, method: '한계상태설계법', cv: [3000, 3000, false], soil: [19, 10, 25], w: [24.5, 21, 22.6, 9.8], geo: [5300, 15], bed: 30000, nu: 0.45, site: 'S2' },
    { f: `${S}/0+577.39/수로암거(STA577).acu`, H: 2500, UT: 500, LT: 600, len: [20, 20, 15.6], ang: [90, 90], hn: 300, fck: 35, fy: 400, method: '한계상태설계법', cv: [10600, 10600, true, -1000], soil: [19, 10, 25], w: [24.5, 21, 22.6, 9.8], geo: [13600, 15], bed: 30000, nu: 0.45, site: 'S2' },
    { f: `${S}/0+767.95/수로암거(STA767).acu`, H: 2500, UT: 500, LT: 600, len: [10.128, 20, 20, 20, 13.481], ang: [90, 79], hn: 300, fck: 35, fy: 400, method: '한계상태설계법', cv: [13500, 13500, false], soil: [19, 10, 25], w: [24.5, 21, 22.6, 9.8], geo: [16500, 15], bed: 30000, nu: 0.45, site: 'S4' },
    { f: `${S}/0+237.61/수로암거(STA237).acu`, H: 2000, UT: 300, LT: 400, len: [19.5], ang: [90, 90], hn: 300, fck: 35, fy: 400, method: '한계상태설계법', cv: [1500, 1500, false], soil: [19, 10, 25], w: [24.5, 21, 22.6, 9.8], geo: [3800, 15], bed: 30000, nu: 0.45, site: 'S2' },
    { f: B3, H: 3000, UT: 300, LT: 350, len: [12.549], ang: [84.468, 84.468], hn: 200, fck: 27, fy: 500, method: '강도설계법', cv: [1520, 815, false], soil: [20, 10, 30], w: [24.5, 21.5, 22.5, 10] },
    { f: 'aculvert/항양-창녕 9공구 수로암거 설계자료/03 지방도 907호선 STA.1+000/지방도 907호선 STA.1+000_암거구조계산.acu', cv: [690, 510, true, -1000], soil: [19, 10, 30] },
    // 상부슬래브 500 ≠ 벽 400 (단면 [1] = UT), 3련 헌치 300×300 ×12, 재료 fck 35 / fy 500 / 전단 400, 토피 −0.4 m (상면이 지반 위), GL −1.0
    { f: `${DJ}/02 수문2/Box2M 0901.acu`, H: 6000, UT: 500, LT: 500, WL: 400, B: [5300, 5300, 5300], C: [400, 400], len: [10], ang: [90, 90], hn: 300, hAll: [3, 300], fck: 35, fy: 500, fvy: 400, method: '강도설계법', cv: [-400, -400, true, -1000], soil: [19, 10, 30], w: [24.5, 21, 23, 10], site: 'S1',
      // 주철근 (계산서 S22-8.0EA·S19): [부재, 면, 위치 비율(슬래브 1경간 기준), As mm²/m], 피복 dc, ctc
      rb: { ctc: 250, cover: { top: { U: 70, L: 50 }, bottom: { U: 70, L: 50 }, left: { O: 40 } }, as: [['top', 'U', 0, 3096.8], ['top', 'L', 0.5, 3096.8], ['bottom', 'U', 0.5, 3096.8], ['bottom', 'L', 0, 3096.8], ['left', 'I', 0.5, 2292], ['left', 'O', 0, 3096.8], ['left', 'I', 0, 1146]] } },
    // 2련 헌치 200×200 ×8 (기록 쌍의 뒤쪽이 사용) — 단면 H 는 계산서(2.0)와 다른 이전 파일이라 재료·헌치·흙만 본다
    { f: `${DJ}/01 유출입관로/유출입관로(0812).acu`, hAll: [2, 200], fck: 35, fy: 400, soil: [19, 10, 30], site: 'S1' },
];

let fail = 0, run = 0;
const near = (a, b) => Math.abs(a - b) < 1e-6;
for (const t of cases) {
    const fp = path.resolve(root, t.f);
    if (!fs.existsSync(fp)) { console.log('건너뜀 (파일 없음):', t.f); continue; }
    run++;
    const { project, fields: r } = await importAcu(fs.readFileSync(fp), 'x', (u) => zlib.inflateSync(u));
    const c = project.culverts[0];
    const bl = blocks(c).map(b => +b.length.toFixed(4));
    const errs = [];
    // 토피·흙·단위중량 (A-4)
    const k0 = r.checks && r.checks[0];
    if (t.cv && (!k0 || k0.cover !== t.cv[0] || k0.coverB !== t.cv[1] || k0.gwOn !== t.cv[2] || (t.cv[3] != null && k0.gwl !== t.cv[3]))) errs.push(`토피·지하수 ${JSON.stringify(k0)}`);
    if (t.soil && (!r.soil || r.soil.g !== t.soil[0] || r.soil.gSub !== t.soil[1] || r.soil.phi !== t.soil[2])) errs.push(`흙 ${JSON.stringify(r.soil)}`);
    if (t.w && (!r.unitW || [r.unitW.gRC, r.unitW.gMortar, r.unitW.gAsphalt, r.unitW.gWater].join() !== t.w.join())) errs.push(`단위중량 ${JSON.stringify(r.unitW)}`);
    // 지반 정보·기반암·흙 포아송비·지반종류 (L-11)
    const g0 = r.geo && r.geo[0];
    if (t.geo && (!g0 || g0.el !== t.geo[0] || g0.N !== t.geo[1] || r.geo.slice(1).some(x => x.use))) errs.push(`지반 ${JSON.stringify(r.geo)}`);
    if (t.bed && r.bedrock !== t.bed) errs.push(`기반암 ${r.bedrock}`);
    if (t.nu && r.nuSoil !== t.nu) errs.push(`ν ${r.nuSoil}`);
    if (t.site && r.site !== t.site) errs.push(`지반종류 ${r.site}`);
    // 부체#3: 평면 주철근 위치 107 (직구간 1C 50 + 2C 47, 사각 구간 5씩 겹침 — P3-14)
    if (t.f === B3) {
        globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem() {}, removeItem() {} };
        const RP = await import(pathToFileURL(path.join(root, 'js/calc/rebarPlan.js')).href);
        const cn = RP.planCounts(c, 0);
        const tot = Object.values(cn).reduce((a, z) => a + Object.values(z).reduce((x, y) => x + y, 0), 0);
        if (tot !== 107 || cn.straight[1] !== 50 || cn.straight[2] !== 47 || cn.start[1] + cn.start[2] !== 5) errs.push(`평면 위치 ${JSON.stringify(cn)}`);
    }
    // 헌치표: 련 수 × 4 모서리가 모두 같은 값
    if (t.hAll) {
        const [n, v] = t.hAll;
        const all = (r.haunch || []).flatMap(h => [h.UL, h.UR, h.LL, h.LR]);
        if (r.haunch?.length !== n || all.some(x => x[0] !== v || x[1] !== v)) errs.push(`헌치표 ${JSON.stringify(r.haunch)}`);
        const sh = c.section.haunch;
        if (sh.length !== n || sh.some(h => ['UL', 'UR', 'LL', 'LR'].some(k => !h[k].use || h[k].S2 !== v || h[k].W2 !== v))) errs.push('단면 헌치 반영');
    }
    if (t.fvy != null && r.fvy !== t.fvy) errs.push(`전단철근 fy ${r.fvy}`);
    // 주철근 (3752 위치별 지름·개수·dc → 2Cycle 배근)
    if (t.rb) {
        globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem() {}, removeItem() {} };
        const RB = await import(pathToFileURL(path.join(root, 'js/calc/rebar.js')).href);
        const st = c.rebar && c.rebar.settings && c.rebar.settings[0];
        if (!st || st.ctc !== t.rb.ctc || st.cycle !== '2Cycle') errs.push(`배근설정 ${st && st.cycle}/${st && st.ctc}`);
        for (const [m, fs] of Object.entries(t.rb.cover)) for (const [f, v] of Object.entries(fs)) if (!st || st.cover[m][f][0] !== v) errs.push(`피복 ${m}.${f} ${st && st.cover[m][f]}`);
        const lay = RB.mainBarLayout(project, c, 0);
        const g = lay.g;
        for (const [m, f, x, As] of t.rb.as) {
            const sp = RB.spansOf(g, m)[0];
            const sv = m === 'top' || m === 'bottom' ? sp.s0 + (sp.s1 - sp.s0) * x : RB.faceRefSpan(g, m) * x;
            const got = RB.steelAt(lay, m, f, sv).As;
            if (Math.abs(got - As) > 1) errs.push(`As ${m}.${f}@${x} ${got.toFixed(1)}`);
        }
    }
    if (t.WL != null && (r.WL !== t.WL || r.WR !== t.WL)) errs.push(`벽 ${r.WL}/${r.WR}`);
    if (t.B && (r.B.join() !== t.B.join() || r.C.join() !== t.C.join())) errs.push(`련 ${r.B}/${r.C}`);
    if (t.H == null) {
        if (t.fck != null && (r.fck !== t.fck || r.fy !== t.fy)) errs.push(`재료 ${r.fck}/${r.fy}`); console.log(errs.length ? 'FAIL' : 'ok  ', path.basename(t.f), errs.join('; ')); if (errs.length) fail++; continue; }
    if (r.H !== t.H || r.UT !== t.UT || r.LT !== t.LT) errs.push(`단면 ${r.H}/${r.UT}/${r.LT}`);
    if (bl.length !== t.len.length || bl.some((x, i) => !near(x, t.len[i]))) errs.push(`블록 ${bl.join(',')}`);
    if (!near(r.angS, t.ang[0]) || !near(r.angE, t.ang[1])) errs.push(`교차각 ${r.angS}/${r.angE}`);
    if (!r.haunch || r.haunch[0].UL[0] !== t.hn || r.haunch[0].UR[1] !== t.hn) errs.push(`헌치 ${JSON.stringify(r.haunch)}`);
    if (r.fck !== t.fck || r.fy !== t.fy) errs.push(`재료 ${r.fck}/${r.fy}`);
    if (r.method !== t.method) errs.push(`설계법 ${r.method}`);
    console.log(errs.length ? 'FAIL' : 'ok  ', path.basename(t.f), errs.join('; '));
    if (errs.length) fail++;
}
console.log(`${run}건 중 실패 ${fail}`);
process.exit(fail ? 1 : 0);
