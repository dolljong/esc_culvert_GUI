// Q-6 옹벽식 날개벽 수량: 무늬거푸집(앞성토 위)·무늬 콘크리트 3%·비계·부직포 = Drain Board, 유출입부 접속저판 본체 포함
// ACulvert 수로암거 0+577.39 시점 날개벽 (H=4 → 3, 연장 4 m): 무늬 10, 콘크리트 무늬 0.3, 비계 10.4, 부직포 = Drain Board
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
import path from 'path';
import { pathToFileURL } from 'url';
const R = (m) => pathToFileURL(path.resolve('js', m)).href;
const M = await import(R('core/model.js'));
const store = (await import(R('core/store.js'))).default;
const Q = await import(R('calc/quantity.js'));
let n = 0, fail = 0;
const chk = (ok, msg) => { n++; if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };

const p = M.normalizeProject(M.exampleProject());
const c = p.culverts[0];
const row = (WH, B2) => ({ batter: 0.02, WH, WT: 300, B1: 400, B2, B3: 400, BF1: 400, BF2: 400, BB1: 400, BB2: 400, EL: 0, addH: 0,
    key: { use: true, D: 1000, W: 400, T: 500 }, HU1: 0, HU2: 0, IO: 100, IH: 100 });
c.wings = c.wings || {};
c.wings.pos = { SL: { type: '옹벽식', len: 4000, angle: 90, front: '벽체외측', dist: 0 }, SR: { type: '설치안함' }, EL: { type: '설치안함' }, ER: { type: '설치안함' } };
c.wings.dim = { SL: { wall: { rows: [row(4000, 2200), row(3000, 2100)], drain: { use: true, dia: 100, dH: 1000, ctcH: 3000, dV: 300, T: 300 } } } };
const run = (gen) => {
    const q = JSON.parse(JSON.stringify(p));
    q.output = { quantity: { byCulvert: { 0: { general: gen } } } };
    store.replace(M.normalizeProject(q));
    return Q.quantities(store.project, { ci: 0 });
};
const val = (r, sid, grp, spec, cap) => {
    const it = r.sheet(sid).items.filter(x => x.group === grp && (!spec || x.spec === spec));
    return it.flatMap(x => x.caps).filter(cp => !cap || cap.test(cp.cap)).reduce((a, cp) => a + cp.lines.reduce((b, l) => b + l.value, 0), 0);
};
const r0 = run({});
const sid = r0.sheets.find(s => /^g-w-/.test(s.id)).id;
chk(val(r0, sid, '거푸집', '무늬거푸집') === 0, '기본: 무늬거푸집 없음');
chk(Math.abs(val(r0, sid, '비계') - 10.4) < 0.01, `옹벽식 비계 (3.1 + 2.1) / 2 x 4 = ${val(r0, sid, '비계').toFixed(3)} (10.4)`);
const r1 = run({ wingPattern: true, nonwovenRule: 'Drain Board 면적' });
const pv = val(r1, sid, '거푸집', '무늬거푸집');
chk(Math.abs(pv - 10.0) < 0.01, `무늬거푸집 ${pv.toFixed(3)} (10.0)`);
const add = val(r1, sid, '콘크리트', null, /무늬/);
chk(Math.abs(add - 0.3) < 0.002, `무늬 콘크리트 추가 ${add.toFixed(4)} (0.3001)`);
const fr0 = val(r0, sid, '거푸집', null, /벽체 전면/), fr1 = val(r1, sid, '거푸집', null, /벽체 전면/);
chk(Math.abs(fr0 - fr1) < 0.01, `전면 거푸집 합 유지 ${fr0.toFixed(3)} = 무늬 + 일반 ${fr1.toFixed(3)}`);
chk(Math.abs(val(r1, sid, '부직포') - val(r1, sid, 'Drain Board')) < 1e-9 && val(r1, sid, '부직포') > 0, `부직포 = Drain Board 면적 ${val(r1, sid, '부직포').toFixed(3)}`);
// 유출입부 접속저판 본체 포함
const ap0 = val(r0, 'g-b0', '콘크리트', null, /유출입부/), r2 = run({ apronInBody: true });
const it2 = r2.sheet('g-b0').items.find(x => x.group === '콘크리트' && x.caps.some(cp => /유출입부/.test(cp.cap)));
chk(ap0 === 0 || (it2 && !it2.sub && Math.abs(val(r2, 'g-b0', '콘크리트', null, /유출입부/) - ap0) < 1e-9), `유출입부 접속저판 본체 포함 (${ap0.toFixed(3)} m³, 규격 ${it2 ? it2.spec : '-'})`);
console.log(`${n}건 중 실패 ${fail}`);
