// L-12 계산서 장 구성 (한계상태): 단면력정리·단면력비교, 접속슬래브 KDS 조합, 해석결과요약, 참고문헌
// node tools/acu/l12_test.mjs   (aculvert/ 샘플이 없으면 2부는 건너뜀)
// 1부: STA237 접속슬래브 좌측부 계산서 입력 (Lp = 0.7 × 3.3 / sin103°, t 400, D 1.5 m) → approachLsd
// 2부: STA577 .acu 가져오기 → '단면력정리' 장 표 값 (계산서 단면력정리(극한/사용)·단면력비교)
globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem() {}, removeItem() {} };
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath, pathToFileURL } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const R = (m) => pathToFileURL(path.join(root, 'js', m)).href;
let n = 0, fail = 0;
const chk = (ok, msg) => { n++; if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };
const near = (a, b, tol) => Math.abs(a - b) <= Math.abs(b) * tol + 1e-9;
const cv = (c) => (c && typeof c === 'object' ? c.v : c);

// 1부
{
    const { approachLsd } = await import(R('calc/approachRebar.js'));
    const r = { main: { bottom: { dia: 'D16', ctc: 125 }, top: { dia: 'D16', ctc: 250 } }, horz: { top: { dia: 'D16', ctc: 300 }, bottom: { dia: 'D16', ctc: 150 } }, shear: { dia: '', ctc: 300, n: 4 } };
    const L = 0.7 * 3.3 / Math.sin(103 * Math.PI / 180);
    const o = approachLsd({ r, Dm: { sin: 1, sec: null, a: { St: 0 } }, des: { env: {} }, fckA: 35, fyA: 400, Ltot: 3.3, L, t: 400, d: 320, D: 1.5,
        W1: 22.6 * 0.5 + 19, W2: 24.5 * 0.4, pave: { t: 0.5, q: 11.3, label: '포장' }, fillT: 1, gFill: 19, xV: 0, shPos: '지점', As: 1588.8 });
    chk(near(o.Ps, 25, 1e-4) && near(o.ML, 17.564, 1e-3) && near(o.Md1, 6.885, 1e-3) && near(o.Md2, 21.288, 1e-3), `Ps ${o.Ps.toFixed(3)} Md1 ${o.Md1.toFixed(3)} Md2 ${o.Md2.toFixed(3)} Ml ${o.ML.toFixed(3)} (25 / 6.885 / 21.288 / 17.564)`);
    chk(near(o.Mu, 72.153, 1e-4) && near(o.Vu, 121.739, 1e-4), `ST1 Mu ${o.Mu.toFixed(3)} Vu ${o.Vu.toFixed(3)} (72.153 / 121.739)`);
    chk(near(o.Ms, 45.737, 1e-4) && near(o.Ms5, 28.173, 1e-4) && near(o.Vs, 77.168, 1e-4) && near(o.Vs5, 47.534, 1e-4), `SE1 ${o.Ms.toFixed(3)} / ${o.Vs.toFixed(3)}, SE5 ${o.Ms5.toFixed(3)} / ${o.Vs5.toFixed(3)} (45.737/77.168, 28.173/47.534)`);
    chk(near(o.AsReq, 638.178, 1e-4) && near(o.AsMin, 850.9, 1e-3) && near(o.Mr, 174.571, 1e-3), `As,req ${o.AsReq.toFixed(3)} As,min ${o.AsMin.toFixed(1)} Mr ${o.Mr.toFixed(3)} (638.178 / 850.9 / 174.571)`);
    chk(near(o.shear.VcdMin, 200934, 1e-4) && near(o.shear.Vcd1, 176659, 2e-3) && !o.shear.needBar, `Vcd ${o.shear.Vcd1.toFixed(0)} Vcd,min ${o.shear.VcdMin.toFixed(0)} 전단보강 불필요 (176,659 / 200,934)`);
    chk(o.crack && !o.crack.cracked && near(o.crack.ft, 1.715, 1e-3) && near(o.crack.st1.fc, 1.696, 2e-3) && near(o.crack.st1.fs, 6.863, 2e-3), `ft ${o.crack.ft.toFixed(3)} 비균열, fc ${o.crack.st1.fc.toFixed(3)} fs ${o.crack.st1.fs.toFixed(3)} (1.715 / 1.696 / 6.863)`);
    chk(near(o.temp.req, 750, 1e-9) && near(o.temp.horz, 1986, 2e-3) && o.temp.ok, `수축·온도철근 ${o.temp.req} ≤ 수평 ${o.temp.horz.toFixed(1)} (1986.0)`);
}

// 2부
const fp = path.join(root, 'aculvert/수로암거설계자료/02.암거계산서/02.수로암거/INPUT/0+577.39/수로암거(STA577).acu');
if (fs.existsSync(fp)) {
    const M = await import(R('core/model.js'));
    const store = (await import(R('core/store.js'))).default;
    const { importAcu } = await import(R('calc/acuImport.js'));
    const { buildReport } = await import(R('calc/report.js'));
    const { project } = await importAcu(fs.readFileSync(fp), 'x', (u) => zlib.inflateSync(u));
    const p = M.normalizeProject(project);
    p.design.seisBox = { ...p.design.seisBox, zone: 'II 구역', grade: 'II 등급' };
    store.replace(p);
    const rep = buildReport(store.project, store.project.culverts[0], { chapters: ['summary', 'analysis', 'forces', 'refs'], figures: true });
    const ch = rep.chapters.find(x => x.id === 'forces');
    chk(ch && rep.chapters.some(x => x.id === 'refs'), `한계상태 장: 단면력정리·참고문헌 (${rep.chapters.map(x => x.title).join(', ')})`);
    const txt = JSON.stringify(rep.chapters.map(x => x.blocks));
    chk(!/(출력|단면력도) 오류/.test(txt), '출력 오류 없음');
    const tabs = ch.blocks.filter(b => b.t === 'table');
    const row = (t, mem, pos) => t.rows.find(r => cv(r[0]) === mem && String(cv(r[1])).startsWith(pos));
    // 극한 슬래브 표 (첫 표): 상부 좌측 192.3 / 204.1 / 403.7
    const u = row(tabs[0], '상부슬래브', '좌측');
    chk(u && near(+cv(u[2]), 192.306, 0.01) && near(+cv(u[4]), 403.7, 0.01) && near(+cv(u[3]), 204.1, 0.04), `극한 상부 좌측 M ${cv(u[2])} V ${cv(u[3])} N ${cv(u[4])} H ${cv(u[6])} (192.3 / 204.1 / 403.7 / 600)`);
    // 사용 표: 균열판정 145.0 / 균열검토 117.3, 중앙 74.94 / 74.94, 하부 좌측 153.2 / 106.7
    const sv = tabs.find(t => t.head && JSON.stringify(t.head).includes('균열판정 사용Ⅰ'));
    const s1 = row(sv, '상부슬래브', '좌측'), s2 = row(sv, '상부슬래브', '중앙'), s3 = row(sv, '하부슬래브', '좌측');
    chk(near(+cv(s1[2]), 145.0, 0.01) && near(+cv(s1[3]), 117.3, 0.01), `사용 상부 좌측 판정 ${cv(s1[2])} 검토 ${cv(s1[3])} (145.0 / 117.3, SE5 수압 제외)`);
    chk(near(+cv(s2[2]), 74.94, 0.01) && near(+cv(s2[3]), 74.94, 0.01), `사용 상부 중앙 판정 ${cv(s2[2])} 검토 ${cv(s2[3])} (74.94 / 74.94, 판정 = SE1·SE5 포락)`);
    chk(near(+cv(s3[2]), 153.2, 0.01) && near(+cv(s3[3]), 106.7, 0.015), `사용 하부 좌측 판정 ${cv(s3[2])} 검토 ${cv(s3[3])} (153.2 / 106.7)`);
    // 단면력 비교 극한 (부호): 상부 좌측 −, 중앙 +
    const cmp = tabs.find(t => t.head && JSON.stringify(t.head).includes('모멘트 3D'));
    chk(cmp && +cv(row(cmp, '상부슬래브', '좌측')[2]) < 0 && +cv(row(cmp, '상부슬래브', '중앙')[2]) > 0, '단면력 비교 부호: 외측 인장 (−), 내측 인장 (+)');
    // 휨압축 단면 (극한): 좌측벽 상단 축력 최대 / 모멘트 최대 두 행
    const wt = tabs[1];
    const wi = wt.rows.findIndex(r => cv(r[0]) === '좌측벽' && cv(r[1]) === '상단');
    chk(wi >= 0 && /축력 최대/.test(cv(wt.rows[wi][7])) && /모멘트 최대/.test(cv(wt.rows[wi + 1][7])) && near(+cv(wt.rows[wi][4]), 425.11, 0.01), `휨압축 좌측벽 상단 축력 최대 Pu ${cv(wt.rows[wi][4])} (425.11) · 모멘트 최대 행`);
    chk(rep.figures.length >= 8, `단면력도 ${rep.figures.length}개 (극한·사용Ⅰ·사용Ⅴ·붕괴)`);
    const sm = rep.chapters.find(x => x.id === 'summary');
    chk(sm && sm.blocks.some(b => b.t === 'h2' && b.text === '휨압축 검토') && sm.blocks.some(b => b.t === 'table' && b.rows.length === 3 && cv(b.rows[0][0]) === '극한한계상태'), '해석결과요약: 기초(극한·극단·사용)·휨·수평·전단·사용성·휨압축');
    // 강도설계 예제에는 한계상태 전용 장이 없다
    store.replace(M.normalizeProject(M.exampleProject()));
    const r2 = buildReport(store.project, store.project.culverts[0], { figures: false });
    chk(!r2.chapters.some(x => x.id === 'forces') && r2.chapters.some(x => x.id === 'refs'), '강도설계법: 단면력정리 장 없음, 참고문헌 있음 (P2-9)');
} else console.log('2부 건너뜀 (파일 없음)');
console.log(`${n}건 중 실패 ${fail}`);
process.exit(fail ? 1 : 0);
