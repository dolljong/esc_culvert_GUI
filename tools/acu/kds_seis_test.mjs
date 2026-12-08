// KDS 17 10 00 응답변위법 (한계상태설계법) — ACulvert 수로암거 계산서 '하중계산(지진시)' 값과 대조
// node tools/acu/kds_seis_test.mjs   (aculvert/ 샘플이 없으면 건너뜀)
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath, pathToFileURL } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const R = (p) => pathToFileURL(path.join(root, 'js', p)).href;
const { normalizeProject } = await import(R('core/model.js'));
const { importAcu } = await import(R('calc/acuImport.js'));
const { loadCases } = await import(R('calc/loads.js'));

const S = 'aculvert/수로암거설계자료/02.암거계산서/02.수로암거/INPUT';
// 계산서 값: Po (상부슬래브 지반변위), Vu·Vb·Vs (주면전단력), fu·fb·f1 (관성력: 상부·하부슬래브·측벽 하단)
const cases = [
    { f: `${S}/0+237.61/수로암거(STA237).acu`, Po: 13.024, Vu: 2.54, Vb: 6.12, Vs: 4.33, fu: 0.806, fb: 1.043, f1: 0.782 },
    { f: `${S}/0+371.42/수로암거(STA371).acu`, Po: 19.815, Vu: 4.85, Vb: 8.36, Vs: 6.6, fu: 0.791, fb: 1.022, f1: 0.767 },
    { f: `${S}/0+577.39/수로암거(STA577).acu`, Po: 62.091, Vu: 15.85, Vb: 19.6, Vs: 17.73, fu: 1.186, fb: 1.36, f1: 1.134 },
    { f: `${S}/0+767.95/수로암거(STA767).acu`, Po: 108.273, Vu: 28.52, Vb: 33.33, Vs: 30.93, fu: 1.136, fb: 1.301, f1: 1.084 },
];
let fail = 0, run = 0;
for (const t of cases) {
    const fp = path.join(root, t.f);
    if (!fs.existsSync(fp)) { console.log('건너뜀 (파일 없음):', t.f); continue; }
    run++;
    const { project } = await importAcu(fs.readFileSync(fp), 'x', (u) => zlib.inflateSync(u));
    const p = normalizeProject(project);
    // 지진구역·내진등급은 아직 .acu 에서 읽지 못함 (계산서: II 구역, II 등급)
    p.design.seisBox = { ...p.design.seisBox, zone: 'II 구역', grade: 'II 등급' };
    const c = p.culverts[0];
    const eq = loadCases(p, c, 0).find(x => /^EQ/.test(x.key));
    const its = eq.items;
    const xs = (tg) => its.filter(i => i.target === tg && i.dir === 'x' && i.a == null).map(i => Math.abs(i.w1));
    const top = xs('top'), bot = xs('bottom');
    const wallG = its.find(i => i.target === 'left' && i.dir === 'gravity');
    const fWall = its.filter(i => i.target === 'left' && i.dir === 'x' && i.a != null).slice(-6);   // 마지막 6 구간 = 관성력
    const got = { Po: top[0], Vu: top[1], fu: top[2], Vb: bot[0], fb: bot[1], Vs: Math.abs(wallG.w1), f1: Math.abs(fWall[0].w1) };
    const errs = [];
    for (const k of ['Po', 'Vu', 'Vb', 'Vs', 'fu', 'fb', 'f1']) {
        const e = Math.abs(got[k] - t[k]) / t[k];
        if (!(e < 0.006)) errs.push(`${k} ${got[k].toFixed(3)} (계산서 ${t[k]})`);
    }
    console.log(errs.length ? 'FAIL' : 'ok  ', path.basename(t.f), errs.join('; '));
    if (errs.length) fail++;
}
console.log(`${run}건 중 실패 ${fail}`);
process.exit(fail ? 1 : 0);
