// P2-9 기타 계산서: 강도설계 단면력도에 AFD, 수평철근 검토 계산 과정 (식 풀이)
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
import fs from 'fs'; import zlib from 'zlib'; import path from 'path'; import { pathToFileURL } from 'url';
const R = (m) => pathToFileURL(path.resolve('js', m)).href;
const M = await import(R('core/model.js'));
const store = (await import(R('core/store.js'))).default;
const { buildReport } = await import(R('calc/report.js'));
const { importAcu } = await import(R('calc/acuImport.js'));
let n = 0, fail = 0;
const chk = (ok, msg) => { n++; if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };

store.replace(M.normalizeProject(M.exampleProject()));
let rep = buildReport(store.project, store.project.culverts[0], { chapters: ['analysis', 'horz'], figures: true });
let txt = JSON.stringify(rep.chapters.map(x => x.blocks));
chk(/AFD - 계수하중/.test(txt) && !/AFD 오류/.test(txt), '강도설계 단면력도 AFD (계수하중)');
const rf = buildReport(store.project, store.project.culverts[0], { chapters: ['refs'], figures: false });
chk(rf.chapters.length === 1 && /강도설계법/.test(JSON.stringify(rf.chapters[0].blocks)), '강도설계법 참고문헌·설계방법');
const hz = rep.chapters.find(x => x.id === 'horz');
const lines = hz.blocks.filter(b => /As,req/.test(b.text || ''));
chk(lines.length > 0 && lines.every(b => /① As,req = .* mm² [≤>] .* \((O\.K|N\.G)\),  ② As,req = /.test(b.text)), `수평철근 계산 과정 ${lines.length}줄 — ${lines[0] ? lines[0].text : ''}`);

const a371 = 'aculvert/수로암거설계자료/02.암거계산서/02.수로암거/INPUT/0+371.42/수로암거(STA371).acu';
if (fs.existsSync(a371)) {
    const { project } = await importAcu(fs.readFileSync(a371), 'x', (u) => zlib.inflateSync(u));
    store.replace(M.normalizeProject(project));
    rep = buildReport(store.project, store.project.culverts[0], { chapters: ['horz'], figures: false });
    const l2 = rep.chapters[0].blocks.filter(b => /As,req/.test(b.text || ''));
    chk(l2.some(b => /0\.75 × 1000 × 300 \/ \d+ = /.test(b.text)), `한계상태 상부슬래브 0.75Ag/fy 식 — ${(l2.find(b => /상부/.test(b.text)) || {}).text || ''}`);
}
console.log(`${n}건 중 실패 ${fail}`);
