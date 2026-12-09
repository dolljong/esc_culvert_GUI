// P2-8 Excel 형식: .xlsx 표지·목차(링크)·상시/지진 시트 분리·그림(PNG) 삽입 — openpyxl 로 열어 확인
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
import fs from 'fs'; import os from 'os'; import path from 'path'; import { execFileSync } from 'child_process'; import { pathToFileURL } from 'url';
const R = (m) => pathToFileURL(path.resolve('js', m)).href;
const M = await import(R('core/model.js'));
const store = (await import(R('core/store.js'))).default;
const { buildReport, reportToXlsx, reportSheetParts } = await import(R('calc/report.js'));
let n = 0, fail = 0;
const chk = (ok, msg) => { n++; if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };

store.replace(M.normalizeProject(M.exampleProject()));
const rep = buildReport(store.project, store.project.culverts[0], { figures: true });
const an = rep.chapters.find(x => x.id === 'analysis');
const pa = reportSheetParts(an);
chk(pa.length === 2 && /상시/.test(pa[0].name) && /지진시/.test(pa[1].name) && pa[1].blocks.every(b => b.t !== 'h2' || /지진/.test(b.text)), `구조해석 장 → ${pa.map(x => x.name).join(', ')}`);
chk(reportSheetParts(rep.chapters.find(x => x.id === 'design')).length === 1, '지진 절 없는 장은 한 시트');
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
let calls = 0;
const bytes = await reportToXlsx(rep, { raster: async () => { calls++; return { png, w: 800, h: 400 }; } });
const fp = path.join(os.tmpdir(), 'p28_test.xlsx');
fs.writeFileSync(fp, bytes);
const py = `import sys,json,openpyxl
wb=openpyxl.load_workbook(sys.argv[1])
t=wb['목차']
print(json.dumps({'names':wb.sheetnames,'imgs':sum(len(ws._images) for ws in wb.worksheets),'links':[c.hyperlink.location for r in t.iter_rows() for c in r if c.hyperlink],'cover':[c.value for r in wb['표지'].iter_rows() for c in r if c.value]}))`;
const out = JSON.parse(execFileSync('python', ['-I', '-c', py, fp], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }));
chk(out.names[0] === '표지' && out.names[1] === '목차', `시트 순서 ${out.names.slice(0, 5).join(', ')} … (${out.names.length})`);
chk(out.names.some(x => /구조해석\(상시\)/.test(x)) && out.names.some(x => /구조해석\(지진시\)/.test(x)), '구조해석 상시/지진시 시트');
chk(out.cover.some(v => /구조계산서/.test(v)), `표지 제목 ${out.cover.join(' | ')}`);
chk(out.links.length === out.names.length - 2 && out.links.every(l => out.names.includes(l.replace(/^'|'!A1$/g, '').replace(/''/g, "'"))), `목차 링크 ${out.links.length}개 → 시트`);
chk(calls === rep.figures.length && out.imgs === rep.figures.length, `그림 ${out.imgs} / ${rep.figures.length}`);
const b2 = await reportToXlsx(rep);
chk(b2.length > 1000 && b2[0] === 0x50 && b2[1] === 0x4b, '그림 없이도 생성');
fs.unlinkSync(fp);
console.log(`${n}건 중 실패 ${fail}`);
