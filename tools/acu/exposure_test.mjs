// L-7 노출등급: STA577 피복 100 (ACulvert 철근도심 100) 을 넣고 ACulvert '노출등급' 장과 대조
// 배근(.acu 가져오기 A-5 미완)은 앱 기본값이므로 주철근 직경은 행마다 그대로 쓰고 식만 확인한다
import { pathToFileURL } from 'node:url';
import fs from 'node:fs'; import zlib from 'node:zlib'; import path from 'node:path';
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const R = (m) => pathToFileURL(path.resolve('js', m)).href;
const M = await import(R('core/model.js'));
const { importAcu } = await import(R('calc/acuImport.js'));
const { exposureCheck } = await import(R('calc/exposure.js'));
const F = 'aculvert/수로암거설계자료/02.암거계산서/02.수로암거/INPUT/0+577.39/수로암거(STA577).acu';
const r = await importAcu(fs.readFileSync(F), 'x', (u) => zlib.inflateSync(u));
const p = M.normalizeProject(r.project);
const c = p.culverts[0];
const cv = { U: [100, 200, 300], L: [100, 200, 300], O: [100, 200, 300], I: [100, 200, 300] };
c.rebar = c.rebar || {}; c.rebar.settings = c.rebar.settings || [];
c.rebar.settings[0] = { ...(c.rebar.settings[0] || {}), cover: { top: cv, bottom: cv, left: cv, right: cv, midWall: cv, mid: cv } };
const ex = exposureCheck(p, c, 0);
let fail = 0;
const chk = (ok, msg) => { console.log(ok ? 'ok  ' : 'FAIL', msg); if (!ok) fail++; };
chk(ex.rows.length === 8, `면 8개 (${ex.rows.length})`);
for (const x of ex.rows) {
    const want = 100 - x.db / 2 - x.dh;
    chk(x.cls === 'EC4' && x.dur === 40 && x.tcMin === 40 && x.nominal === 50 && x.fckMin === 30 && x.grade === 'E' && x.wk === 0.3 && Math.abs(x.design - want) < 1e-9 && x.ok,
        `${x.name} EC4 tc,min 40 공칭 50 설계 ${x.design.toFixed(1)} (db ${x.db}, 배력 ${x.dh}) fck ≥ 30 등급 E 0.3`);
}
// ACulvert: 상부슬래브 H19 + 배력 H16 → 74.5, 벽체 전면 H16 → 76
const t = ex.rows.find(x => x.name === '상부슬래브상면');
chk(t.db === 19 && t.dh === 16 && Math.abs(t.design - 74.5) < 1e-9, `상부슬래브상면 ${t.design} (ACulvert 74.5)`);
// 면별 노출등급 (화면 입력 env.exposureFace): 방수면 EC3 → tc,min,dur 35, 최소 fck 27. '(공통)' 은 공통 등급
p.design = p.design || {}; p.design.env = { ...(p.design.env || {}), exposureFace: { topU: 'EC3', leftO: '(공통)' } };
const ex2 = exposureCheck(p, c, 0);
const tu = ex2.rows.find(x => x.member === 'top' && x.face === 'U'), lo = ex2.rows.find(x => x.member === 'left' && x.face === 'O');
chk(tu.cls === 'EC3' && tu.dur === 35 && tu.nominal === 45 && tu.fckMin === 27 && lo.cls === 'EC4', `면별 등급: 상부슬래브 상면 EC3 (공칭 ${tu.nominal}), 좌측벽 배면 (공통) → ${lo.cls}`);
console.log(`실패 ${fail}`);
