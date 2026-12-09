// L-8 STM 우각부: ACulvert 2025 'STM해석 우각부 검토' 장 대조
// node tools/acu/stm_test.mjs   (aculvert/ 샘플이 없으면 2부는 건너뜀)
// 1부: ACulvert 우각부 모멘트를 넣고 STA577 계산서 값 (부재력·타이·스트럿·절점) 대조
// 2부: STA577 .acu 가져오기 + 피복 100 → 앱 해석 모멘트로 같은 장 (우각부 모멘트 차이만큼 허용)
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath, pathToFileURL } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const R = (p) => pathToFileURL(path.join(root, 'js', p)).href;
const { stmModel, stmCheck } = await import(R('calc/stmCorner.js'));
let fail = 0, n = 0;
const near = (a, b, tol) => Math.abs(a - b) <= Math.max(tol * Math.abs(b), 0.01);
const chk = (ok, msg) => { n++; console.log(ok ? 'ok  ' : 'FAIL', msg); if (!ok) fail++; };
const U = { c: 0.65, s: 0.9 }, X = { c: 1, s: 1 };
const mat = { fck: 35, fy: 400 };
const run = (pos, kind, ts, H, M, phi) => {
    const m = stmModel({ pos, kind, tw: 0.5, ts, hx: H, hy: H, cw: 0.1, cs: 0.1, M, phi });
    return { m, ck: stmCheck(m, mat, { tieD: 3438 }) };
};
const mem = (m, no) => m.members.find(q => q.no === no).F;
// 좌측상부 Closed 극한 (577:28)
{
    const { m, ck } = run('top', 'closed', 0.5, 0.3, 192.306, U);
    chk(near(m.Fs, 735.289, 0.001), `상부 Closed 극한 F ${m.Fs.toFixed(3)} (735.289)`);
    chk(near(mem(m, 5), 419.142, 0.003) && near(mem(m, 2), -529.606, 0.003) && near(mem(m, 6), -735.289, 0.001), `부재력 5 ${mem(m, 5).toFixed(3)} 2 ${mem(m, 2).toFixed(3)} 6 ${mem(m, 6).toFixed(3)} (419.142 / −529.606 / −735.289)`);
    const t = ck.ties[0];
    chk(t && t.m.no === 5 && near(t.req, 1164.3, 0.003), `타이 5 Ast ${t && t.req.toFixed(1)} (1164.3)`);
    const s2 = ck.struts.find(s => s.m.no === 2), s6 = ck.struts.find(s => s.m.no === 6);
    chk(s2.bottle && near(s2.fcd, 11.739, 0.001) && near(s2.wReq, 45.12, 0.003) && near(s2.wProv, 325, 0.01) && near(s2.alpha, 33.95, 0.002), `스트럿 2 fcd ${s2.fcd.toFixed(3)} Wreq ${s2.wReq.toFixed(2)} Wprov ${s2.wProv.toFixed(0)} α ${s2.alpha.toFixed(2)} (11.739 / 45.12 / 325 / 33.95)`);
    chk(!s6.bottle && near(s6.fcd, 19.337, 0.001) && near(s6.wReq, 38.02, 0.002) && near(s6.wProv, 276, 0.01), `스트럿 6 fcd ${s6.fcd.toFixed(3)} Wreq ${s6.wReq.toFixed(2)} Wprov ${s6.wProv.toFixed(0)} (19.337 / 38.02 / 276)`);
    const n3 = ck.nodes.find(q => q.n.no === 3), n1 = ck.nodes.find(q => q.n.no === 1);
    chk(n3.type === 'CCC' && near(n3.fcd, 19.565, 0.001) && near(n3.rows.find(r => r.m.no === 6).wReq, 34.17, 0.003), `절점 3 CCC fcd ${n3.fcd.toFixed(3)} 스트럿 6 Wreq ${n3.rows.find(r => r.m.no === 6).wReq.toFixed(2)} (19.565 / 34.17)`);
    chk(n1.type === 'CTT' && near(n1.fcd, 14.674, 0.001) && near(n1.rows[0].wReq, 36.09, 0.003), `절점 1 CTT fcd ${n1.fcd.toFixed(3)} Wreq ${n1.rows[0].wReq.toFixed(2)} (14.674 / 36.09)`);
}
// 좌측상부 Opening 극단 (577:31)
{
    const { m, ck } = run('top', 'opening', 0.5, 0.3, 17.49, X);
    chk(near(m.Fs, 58.3, 0.001) && ck.ties.length === 2 && ck.ties.every(t => near(t.F, 41.225, 0.002) && near(t.req, 103.1, 0.002)), `상부 Opening 극단 F ${m.Fs.toFixed(3)} 타이 3·6 ${ck.ties.map(t => t.req.toFixed(1)).join('/')} (58.3, 103.1)`);
    const s7 = ck.struts.find(s => s.m.no === 7);
    chk(s7.bottle && near(s7.fcd, 18.06, 0.001) && near(s7.wReq, 2.28, 0.01) && near(s7.alpha, 45, 0.001), `스트럿 7 fcd ${s7.fcd.toFixed(2)} Wreq ${s7.wReq.toFixed(2)} α ${s7.alpha.toFixed(1)} (18.06 / 2.28 / 45)`);
}
// 좌측하부 Closed 극한 (577:29) — ACulvert s2k 좌표가 3자리로 반올림돼 부재력 1~2 % 차이
{
    const { m, ck } = run('bottom', 'closed', 0.6, 0, 203.13, U);
    chk(near(m.Fw, 776.685, 0.002) && near(m.Fs, 561.858, 0.002), `하부 Closed 극한 F 벽 ${m.Fw.toFixed(3)} 슬래브 ${m.Fs.toFixed(3)} (776.685 / 561.858)`);
    const t = ck.ties[0];
    chk(t && t.m.no === 12 && near(t.req, 1453.1, 0.005), `타이 12 Ast ${t && t.req.toFixed(1)} (1453.1)`);
    chk(near(mem(m, 3), -776.685, 0.002) && near(mem(m, 5), -523.237, 0.003) && near(mem(m, 9), -416.817, 0.003), `부재력 3 ${mem(m, 3).toFixed(1)} 5 ${mem(m, 5).toFixed(1)} 9 ${mem(m, 9).toFixed(1)}`);
}
// 좌측하부 Opening 극단 (577:33)
{
    const { m, ck } = run('bottom', 'opening', 0.6, 0, 72.18, X);
    chk(near(m.Fw, 240.6, 0.001) && near(m.Fs, 180.45, 0.001) && ck.ties.length === 2 && ck.ties.every(t => near(t.req, 375.9, 0.002)), `하부 Opening 극단 F ${m.Fw.toFixed(2)} / ${m.Fs.toFixed(2)} 타이 7·12 ${ck.ties.map(t => `${t.m.no}:${t.req.toFixed(1)}`).join(' ')} (240.6 / 180.45, 375.9)`);
}
// 2부: 앱 해석 모멘트로 (STA577 가져오기)
const fp = path.join(root, 'aculvert/수로암거설계자료/02.암거계산서/02.수로암거/INPUT/0+577.39/수로암거(STA577).acu');
if (fs.existsSync(fp)) {
    const M = await import(R('core/model.js'));
    const store = (await import(R('core/store.js'))).default;
    const { importAcu } = await import(R('calc/acuImport.js'));
    const { stmCasesFor, buildReport } = await import(R('calc/report.js'));
    const { project } = await importAcu(fs.readFileSync(fp), 'x', (u) => zlib.inflateSync(u));
    const p = M.normalizeProject(project);
    p.design.seisBox = { ...p.design.seisBox, zone: 'II 구역', grade: 'II 등급' };
    const c = p.culverts[0];
    const cv = { U: [100, 200, 300], L: [100, 200, 300], O: [100, 200, 300], I: [100, 200, 300] };
    c.rebar = c.rebar || {}; c.rebar.settings = c.rebar.settings || [];
    c.rebar.settings[0] = { ...(c.rebar.settings[0] || {}), cover: { top: cv, bottom: cv, left: cv, right: cv, midWall: cv, mid: cv } };
    store.replace(p);
    const list = stmCasesFor(store.project, store.project.culverts[0], 0);
    const get = (corner, kind, state) => list.find(q => q.corner === corner && q.kind === kind && q.state === state);
    // [우각부, 경우, 한계상태, ACulvert M, 허용오차]
    for (const [corner, kind, state, Mw, tol] of [['TL', 'closed', '극한', 192.306, 0.02], ['BL', 'closed', '극한', 203.13, 0.02], ['BL', 'closed', '극단', 160.58, 0.03], ['TL', 'closed', '극단', 148.92, 0.10]]) {
        const q = get(corner, kind, state);
        chk(q && near(q.M, Mw, tol) && q.check && q.check.ties.length, `앱 ${corner} ${kind} ${state} M ${q ? q.M.toFixed(2) : '없음'} (ACulvert ${Mw}) 타이 Ast ${q && q.check.ties[0] ? q.check.ties[0].req.toFixed(1) : '-'}`);
    }
    chk(!list.some(q => q.corner[1] === 'R'), `좌우 대칭 — 우측 우각부 생략 (${list.length}건)`);
    const rep = buildReport(store.project, store.project.culverts[0], { chapters: ['stm'], figures: true });
    const ch = rep.chapters.find(x => x.id === 'stm');
    const txt = JSON.stringify(ch.blocks);
    chk(ch && !/출력 오류/.test(txt) && rep.figures.length === list.length, `계산서 'STM해석 우각부 검토' 장 (그림 ${rep.figures.length}, 절 ${ch ? ch.subs.length : 0})`);
} else console.log('2부 건너뜀 (파일 없음)');
console.log(`${n}건 중 실패 ${fail}`);
process.exit(fail ? 1 : 0);
