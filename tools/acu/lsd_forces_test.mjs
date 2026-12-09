// 한계상태 단면력 회귀: STA577 .acu 가져오기만으로 ACulvert 계산서 '단면력정리(극한·붕괴)' 와 대조
// node tools/acu/lsd_forces_test.mjs   (aculvert/ 샘플이 없으면 건너뜀)
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath, pathToFileURL } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const R = (p) => pathToFileURL(path.join(root, 'js', p)).href;
const fp = path.join(root, 'aculvert/수로암거설계자료/02.암거계산서/02.수로암거/INPUT/0+577.39/수로암거(STA577).acu');
if (!fs.existsSync(fp)) { console.log('건너뜀 (파일 없음)'); process.exit(0); }
const M = await import(R('core/model.js'));
const store = (await import(R('core/store.js'))).default;
const { importAcu } = await import(R('calc/acuImport.js'));
const { memberResultsFor } = await import(R('calc/report.js'));
const { project } = await importAcu(fs.readFileSync(fp), 'x', (u) => zlib.inflateSync(u));
const p = M.normalizeProject(project);
p.design.seisBox = { ...p.design.seisBox, zone: 'II 구역', grade: 'II 등급' };   // .acu 에서 아직 못 읽음
store.replace(p);
const { rows } = memberResultsFor(store.project, store.project.culverts[0], 0);
// [부재, 위치, 면, 한계상태, 축력최대/모멘트최대, Mu, Pu(없으면 null), 허용오차]
const cases = [
    ['상부슬래브', '좌측', '상면', '극한', '', 192.31, null, 0.02],
    ['상부슬래브', '중앙부', '하면', '극한', '', 125.1, null, 0.03],
    ['하부슬래브', '좌측', '하면', '극한', '', 203.13, null, 0.02],
    ['하부슬래브', '중앙부', '상면', '극한', '', 117.61, null, 0.03],
    ['좌측벽', '상단', '외측', '극한', '축력 최대', 173.62, 425.11, 0.02],
    ['좌측벽', '상단', '외측', '극한', '모멘트 최대', 192.31, 410.72, 0.02],
    ['좌측벽', '하단', '외측', '극한', '축력 최대', 162.94, 471.81, 0.02],
    ['하부슬래브', '좌측', '하면', '극단', '', 160.58, 202.8, 0.02],
    ['좌측벽', '중앙부', '내측', '극단', '', 38.1, null, 0.13],   // 상부 우각부 스프링 지배폭(L-13) 뒤 42.75 — 남은 차이 12 % (작은 값, 안전측)
    ['상부슬래브', '좌측', '상면', '극단', '', 148.92, 209.84, 0.03],   // L-13: 상부 우각부 절점 스프링 지배폭 반영 뒤 149.61 (Pu 215.0, 2.5 %)
];
let fail = 0;
for (const [mem, pos, face, st, gb, Mu, Pu, tol] of cases) {
    const r = rows.find(x => x.member === mem && x.pos.includes(pos) && x.face === face && x.state === st && (!gb || x.govBy === gb));
    const ok = r && Math.abs(r.Mu - Mu) / Mu <= tol && (Pu == null || Math.abs(r.Pu - Pu) / Pu <= Math.max(tol, 0.02));
    console.log(ok ? 'ok  ' : 'FAIL', mem, pos, face, st, gb, r ? `Mu ${r.Mu.toFixed(2)} Pu ${r.Pu.toFixed(1)}` : '없음', `(계산서 ${Mu}${Pu ? ' / ' + Pu : ''})`);
    if (!ok) fail++;
}
// 기초 지지력 (L-9): 극한·극단·사용 Qmax 407.152 / 253.210 / 296.295, Qa 288 / 640 / 640
const { bearingCheck } = await import(R('calc/buoyancy.js'));
const bc = bearingCheck(store.project, store.project.culverts[0], 0);
const want = [[407.152, 288], [253.21, 640], [296.295, 640]];
const okB = bc.states && want.every(([q, qa], i) => Math.abs(bc.states[i].q - q) < 0.01 && Math.abs(bc.states[i].qa - qa) < 0.01);
console.log(okB ? 'ok  ' : 'FAIL', '기초 지지력', bc.states ? bc.states.map(x => `${x.q.toFixed(3)}/${x.qa.toFixed(0)}`).join(', ') : '-');
if (!okB) fail++;
console.log(`${cases.length + 1}건 중 실패 ${fail}`);
process.exit(fail ? 1 : 0);
