// 도면 D-2 (옹벽식 날개벽 활동방지벽 상세·주철근 조립도), D-3 (ACulvert 블록 구성: 공통 뷰는 첫 BLOCK, 블록당 4장)
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
import fs from 'fs'; import zlib from 'zlib'; import path from 'path'; import { pathToFileURL } from 'url';
const R = (m) => pathToFileURL(path.resolve('js', m)).href;
const M = await import(R('core/model.js'));
const store = (await import(R('core/store.js'))).default;
const SH = await import(R('calc/sheets.js'));
const { importAcu } = await import(R('calc/acuImport.js'));
let n = 0, fail = 0;
const chk = (ok, msg) => { n++; if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };
const txt = (d) => d.entities.map(e => e.text || e.str || '').filter(Boolean);

// D-2: 예제 (시점 우측 옹벽식)
store.replace(M.normalizeProject(M.exampleProject()));
const ws = SH.flatSheets(SH.listSheets(store.project)).filter(x => /옹벽식/.test(x.title));
const t1 = ws[0] ? txt(ws[0].build()) : [], t2 = ws[1] ? txt(ws[1].build()) : [];
chk(t1.filter(t => /^활동방지벽 상세 \(H=/.test(t)).length === 2, '옹벽식(1) 활동방지벽 상세 시점·종점');
chk(['시점측 (1Cycle)', '시점측 (2Cycle)', '종점측 (1Cycle)', '종점측 (2Cycle)'].every(k => t2.some(t => t === `주철근 조립도 ${k}`)), '옹벽식(2) 주철근 조립도 4뷰');

// D-3: 577 (3 BLOCK)
const acu = 'aculvert/수로암거설계자료/02.암거계산서/02.수로암거/INPUT/0+577.39/수로암거(STA577).acu';
if (fs.existsSync(acu)) {
    const { project } = await importAcu(fs.readFileSync(acu), 'x', (u) => zlib.inflateSync(u));
    const run = (on) => {
        const p = M.normalizeProject(JSON.parse(JSON.stringify(project)));
        p.output = { ...(p.output || {}), drawing: { culverts: { 0: { struct: { acuLayout: on } } } } };
        store.replace(p);
        return SH.flatSheets(SH.listSheets(store.project)).filter(x => x.category === '구조도');
    };
    const per = (st) => [1, 2, 3].map(b => st.filter(x => new RegExp(`BLOCK${b}\\b`).test(x.title)).length);
    const off = run(false), on = run(true);
    chk(per(on).every(v => v === 4) && per(off).every(v => v === 5), `블록당 장수 기본 ${per(off).join('/')} → ACulvert 구성 ${per(on).join('/')} (ACulvert 4/4/3)`);
    const common = (st, b) => txt(st.find(x => new RegExp(`BLOCK${b}\\b`).test(x.title)).build()).filter(t => /BMD|SFD|난간벽 상세/.test(t)).length;
    chk(common(on, 1) > 0 && common(on, 2) === 0 && common(off, 2) > 0, 'BMD·SFD·난간벽 상세는 첫 BLOCK 만');
}
console.log(`${n}건 중 실패 ${fail}`);
