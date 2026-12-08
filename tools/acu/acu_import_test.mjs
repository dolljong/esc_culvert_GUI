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
const B3 = 'aculvert/항양-창녕 9공구 수로암거 설계자료/01 부체도로#3 STA.0+098.709/부체#3 STA.0+090.451_구조계산.acu';
const cases = [
    { f: `${S}/0+371.42/수로암거(STA371).acu`, H: 2000, UT: 300, LT: 400, len: [12.1, 12.1], ang: [90, 90], hn: 300, fck: 35, fy: 400, method: '한계상태설계법' },
    { f: `${S}/0+577.39/수로암거(STA577).acu`, H: 2500, UT: 500, LT: 600, len: [20, 20, 15.6], ang: [90, 90], hn: 300, fck: 35, fy: 400, method: '한계상태설계법' },
    { f: `${S}/0+767.95/수로암거(STA767).acu`, H: 2500, UT: 500, LT: 600, len: [10.128, 20, 20, 20, 13.481], ang: [90, 79], hn: 300, fck: 35, fy: 400, method: '한계상태설계법' },
    { f: `${S}/0+237.61/수로암거(STA237).acu`, H: 2000, UT: 300, LT: 400, len: [19.5], ang: [90, 90], hn: 300, fck: 35, fy: 400, method: '한계상태설계법' },
    { f: B3, H: 3000, UT: 300, LT: 350, len: [12.549], ang: [84.468, 84.468], hn: 200, fck: 27, fy: 500, method: '강도설계법' },
];

let fail = 0, run = 0;
const near = (a, b) => Math.abs(a - b) < 1e-6;
for (const t of cases) {
    const fp = path.join(root, t.f);
    if (!fs.existsSync(fp)) { console.log('건너뜀 (파일 없음):', t.f); continue; }
    run++;
    const { project, fields: r } = await importAcu(fs.readFileSync(fp), 'x', (u) => zlib.inflateSync(u));
    const c = project.culverts[0];
    const bl = blocks(c).map(b => +b.length.toFixed(4));
    const errs = [];
    if (r.H !== t.H || r.UT !== t.UT || r.LT !== t.LT) errs.push(`단면 ${r.H}/${r.UT}/${r.LT}`);
    if (bl.length !== t.len.length || bl.some((x, i) => !near(x, t.len[i]))) errs.push(`블록 ${bl.join(',')}`);
    if (!near(r.angS, t.ang[0]) || !near(r.angE, t.ang[1])) errs.push(`교차각 ${r.angS}/${r.angE}`);
    if (!r.haunch || r.haunch.UL[0] !== t.hn || r.haunch.UR[1] !== t.hn) errs.push(`헌치 ${JSON.stringify(r.haunch)}`);
    if (r.fck !== t.fck || r.fy !== t.fy) errs.push(`재료 ${r.fck}/${r.fy}`);
    if (r.method !== t.method) errs.push(`설계법 ${r.method}`);
    console.log(errs.length ? 'FAIL' : 'ok  ', path.basename(t.f), errs.join('; '));
    if (errs.length) fail++;
}
console.log(`${run}건 중 실패 ${fail}`);
process.exit(fail ? 1 : 0);
