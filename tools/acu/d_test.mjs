// 도면 D-2, D-4 (신축이음·시공이음 상세 표기), D-5 (접속슬래브 배근도), D-6 (옹벽식 날개벽 기호), D-7 (표기) (옹벽식 날개벽 활동방지벽 상세·주철근 조립도), D-3 (ACulvert 블록 구성: 공통 뷰는 첫 BLOCK, 블록당 4장)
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
// D-4: 신축이음·시공이음 상세 표기 (371 일반도)
const a371 = 'aculvert/수로암거설계자료/02.암거계산서/02.수로암거/INPUT/0+371.42/수로암거(STA371).acu';
if (fs.existsSync(a371)) {
    const { project } = await importAcu(fs.readFileSync(a371), 'x', (u) => zlib.inflateSync(u));
    store.replace(M.normalizeProject(project));
    const g1 = SH.flatSheets(SH.listSheets(store.project)).find(x => x.category === '일반도');
    const tt = txt(g1.build()).join('|');
    const need = ['실런트 20MMX25MM', '지수판 230MMX9.5MM', '방수재', 'DOWEL CAP', '녹막이 페인트(2회)', '우수유입방지벽', '채움재 (T=20MM)', '수팽창성 지수재', 'DOWEL BAR Φ'];
    const miss = need.filter(k => !tt.includes(k));
    chk(!miss.length, `신축이음·시공이음 상세 표기${miss.length ? ' 없음: ' + miss.join(', ') : ''}`);
}
// D-5: 접속슬래브 배근도 ACulvert 형식 (본체 기호 숫자, 브래킷·다웰바 D1~D3 별도 재료표, 뷰 제목)
{
    const BS = await import(R('calc/barSchedule.js'));
    const AG = await import(R('calc/approachGeom.js'));
    const p = M.normalizeProject(M.exampleProject());
    p.culverts[0].approach = AG.defaultApproach(p.culverts[0]);
    p.rebarCommon = { ...(p.rebarCommon || {}), marks: { apMain: '', apHorz: '', apShear: '', apBracket: 'D' } };
    p.output = { drawing: { culverts: { 0: { approach: { acuForm: true } } } } };
    store.replace(p);
    const rows = BS.scheduleRows(store.project, store.project.culverts[0], 0).filter(r => r.cat === '접속슬래브' && /접속슬래브1/.test(r.desc));
    const mk = rows.map(r => r.mark);
    chk(mk.filter(x => /^\d+$/.test(x)).length >= 4 && mk.filter(x => /^D\d+$/.test(x)).length >= 2 && rows.some(r => /다웰바/.test(r.desc)), `기호 ${mk.join(' ')}`);
    const sh = SH.flatSheets(SH.listSheets(store.project)).find(x => /접속슬래브 배근도\(1\)/.test(x.title));
    const tt = txt(sh.build());
    chk(['측 면 도', '단 면 도', '브래킷 상세도', '브래킷 및 다웰바 재료표'].every(k => tt.includes(k)), '뷰 제목·브래킷 및 다웰바 재료표');
}
// D-6: 옹벽식 날개벽 기호 W / F / K, ACulvert 형식 제목
{
    const BS = await import(R('calc/barSchedule.js'));
    const p = M.normalizeProject(M.exampleProject());
    const c = p.culverts[0];
    c.rebar = c.rebar || {};
    c.rebar.wing = { ...(c.rebar.wing || {}), marks: { wall: 'W', foot: 'F', key: 'K', shear: 'S' } };
    p.output = { drawing: { culverts: { 0: { wing: { acuForm: true } } } } };
    store.replace(p);
    const rows = BS.scheduleRows(store.project, store.project.culverts[0], 0).filter(r => r.cat === '날개벽' && /옹벽|벽체|기초|활동방지벽/.test(r.desc) && r.part === 'SR');
    const pre = (re) => rows.filter(r => re.test(r.desc) && (re.source === '전단' || !/전단/.test(r.desc))).map(r => r.mark);
    chk(pre(/벽체/).every(m => /^W\d/.test(m)) && pre(/기초/).every(m => /^F\d/.test(m)) && pre(/활동방지벽/).every(m => /^K\d/.test(m)) && pre(/전단/).every(m => /^S\d/.test(m)) && rows.length > 0,
        `옹벽식 기호 ${rows.map(r => r.mark).join(' ')}`);
    const w1 = SH.flatSheets(SH.listSheets(store.project)).find(x => /옹벽식\(1\)/.test(x.title));
    const tt = txt(w1.build());
    chk(['단면도 (A-A)', '단면도 (B-B)', '저 판 상 면', '저 판 하 면', 'W1', 'F1'].every(k => tt.includes(k)), '옹벽식 (1) 제목·기호');
}
// D-7: 표기 — 1 BLOCK 도 'BLOCK1', '일 반 도', 표준단면도 (1), '상 부 슬 래 브 - 1단', 종단 경사 %
const a237 = 'aculvert/수로암거설계자료/02.암거계산서/02.수로암거/INPUT/0+237.61/수로암거(STA237).acu';
if (fs.existsSync(a237)) {
    const { project } = await importAcu(fs.readFileSync(a237), 'x', (u) => zlib.inflateSync(u));
    const p = M.normalizeProject(project);
    p.output = { drawing: { culverts: { 0: { struct: { acuLayout: true } } } } };
    store.replace(p);
    const all = SH.flatSheets(SH.listSheets(store.project));
    const st = all.filter(x => x.category === '구조도');
    chk(st.length && st.every(x => /^BLOCK1 구조도/.test(x.title)), `1 BLOCK 제목 ${st.map(x => x.title).join(', ')}`);
    const t1 = txt(st[0].build()), t3 = st[2] ? txt(st[2].build()) : [];
    chk(t1.includes('일 반 도') && t1.includes('표준단면도') && t3.includes('상 부 슬 래 브 - 1단'), '뷰 제목 · 표준단면도 (1)');
    chk(txt(all.find(x => x.category === '일반도').build()).some(t => /^-?\d+\.\d{3}%$/.test(t)), '종단면도 경사 %');
}
// D-7 나머지: 신축이음 다웰바 재료표 따로, '주 철 근 조 립 도' 머리 제목, 도면 연번 분류별
if (fs.existsSync(a371)) {
    const { project } = await importAcu(fs.readFileSync(a371), 'x', (u) => zlib.inflateSync(u));
    const p = M.normalizeProject(project);
    p.output = { drawing: { general: { serial: '분류별' }, culverts: { 0: { struct: { acuLayout: true } } } } };
    store.replace(p);
    const all = SH.flatSheets(SH.listSheets(store.project));
    const b2 = all.filter(x => /^BLOCK2 구조도/.test(x.title));
    const t1 = txt(b2[0].build());
    const rest = b2.slice(1).flatMap(x => txt(x.build()));
    chk(t1.includes('신축이음 다웰바 재료표') && !rest.some(t => /^DW\d/.test(t)), '신축이음 다웰바 재료표 (1) 에 따로, 본체 재료표에서 뺌');
    chk(t1.some(t => /^주 철 근 조 립 도 : CYCLE - 1/.test(t)), "'주 철 근 조 립 도' 머리 제목");
    const firstOf = (cat) => (all.find(x => x.category === cat) || {}).no;
    chk(firstOf('일반도') === '001' && firstOf('구조도') === '001', '도면 연번 분류별 (일반도·구조도 모두 001 부터)');
}
// P3-4: 일반도 접속슬래브 (평면 fck·두께·경사·다웰바·사각, 종단 외곽)
{
    const AG = await import(R('calc/approachGeom.js'));
    const p = M.normalizeProject(M.exampleProject());
    const c = p.culverts[0];
    c.approach = AG.defaultApproach(c);
    c.approach.list[0].s.ang = 75;
    store.replace(p);
    const g1 = SH.flatSheets(SH.listSheets(store.project)).find(x => x.category === '일반도');
    const d = g1.build();
    const tt = txt(d);
    const need = ['접속슬래브 (좌측)', '접속슬래브 (우측)', 'S = -4.000 %', 'DOWEL BAR D25 CTC 400', 'θ = 75°', '접속슬래브'];
    const miss = need.filter(k => !tt.includes(k));
    chk(!miss.length && tt.some(t => /^fck = \d+ MPa, t = 400$/.test(t)), `일반도 접속슬래브 표기${miss.length ? ' 없음: ' + miss.join(', ') : ''}`);
    chk(d.entities.filter(e => e.layer === 'APPROACH').length >= 3, `접속슬래브 외곽 (평면 2 + 종단 1) ${d.entities.filter(e => e.layer === 'APPROACH').length}`);
}
// P3-5: 노트 — 되메움재 γ·φ·토압, 버림 두께·fck, 구조도 피복 문구
{
    const p = M.normalizeProject(M.exampleProject());
    store.replace(p);
    const all = SH.flatSheets(SH.listSheets(store.project));
    const tg = txt(all.find(x => x.category === '일반도').build()).join('|');
    chk(/되메움재 : 단위중량 γ = 19\.0 kN\/m³, 내부마찰각 φ = 30°/.test(tg) && /버림콘크리트 : 두께 \d+ mm, fck = \d+ MPa/.test(tg), '일반도 노트 되메움재·버림');
    const ts = txt(all.find(x => x.category === '구조도').build()).join('|');
    chk(/피복두께는 콘크리트 표면에서 주철근 중심까지의 거리이다 \(상부슬래브 상면 \d+/.test(ts), '구조도 노트 4 피복 문구·값');
}
// P3-6: 날개벽 일반도 — 좌우 함께 정면도, 평면 절단선 A~D ↔ 단면 제목, 성토 경사·부직포, 상세 A
{
    const WG = await import(R('calc/wingGeom.js'));
    const p = M.normalizeProject(M.exampleProject());
    const c = p.culverts[0];
    c.wings = c.wings || {};
    c.wings.pos = c.wings.pos || WG.defaultWingPosFor(c);
    c.wings.pos.SL.type = '옹벽식'; c.wings.pos.SR.type = '옹벽식';
    c.wings.dim = { ...(c.wings.dim || {}), SL: { ...((c.wings.dim || {}).SL || {}), wall: WG.defaultWallDim(c) }, SR: { ...((c.wings.dim || {}).SR || {}), wall: WG.defaultWallDim(c) } };
    store.replace(p);
    const g2 = SH.flatSheets(SH.listSheets(store.project)).find(x => /일반도\(2\)/.test(x.title));
    const tt = txt(g2.build());
    chk(tt.includes('시점부 날개벽 정면도') && !tt.some(t => /^시점부\((좌|우)\) 정면도$/.test(t)), '시점 좌·우 옹벽식 → 한 정면도');
    chk(['A', 'B', 'C', 'D'].every(k => tt.filter(t => t === k).length >= 2) && ['A', 'B', 'C', 'D'].every(k => tt.some(t => t.startsWith(`단면 ${k}-${k}`))), '평면 절단선 A~D ↔ 단면 A-A ~ D-D');
    chk(tt.filter(t => t === '성토 1:1.5').length === 4 && tt.some(t => /부직포/.test(t)), '단면 성토 경사 1:1.5·부직포');
    chk(tt.includes('상세 A (배수파이프 · DRAIN BOARD)') && tt.includes('DRAIN BOARD (T=20mm)') && tt.some(t => /^PVC Φ100/.test(t)), '상세 A (DRAIN BOARD)');
}
// P3-8: 시트 대표 축척 하나, 설정 축척 고정 (넘쳐도 축척을 키우지 않음)
{
    const p = M.normalizeProject(M.exampleProject());
    store.replace(p);
    const all = SH.flatSheets(SH.listSheets(store.project));
    const g1 = all.find(x => /일반도\(1\)/.test(x.title)).build(), s1 = all.find(x => /BLOCK1 구조도 \(1\)/.test(x.title)).build();
    const scTxt = (d) => d.entities.filter(e => e.type === 'text' && e.layer === 'FRAME-TEXT' && /^S=1:|^NONE$/.test(e.str)).map(e => e.str);
    chk(g1.sheetScale === 100 && s1.sheetScale === 50 && scTxt(s1).includes('S=1:50') && !scTxt(s1).some(t => /,/.test(t)), `대표 축척 일반도(1) 1:${g1.sheetScale}, 구조도(1) 1:${s1.sheetScale} (표제란 ${scTxt(s1).join(' ')})`);
    const titles = (d) => d.entities.filter(e => e.type === 'text' && /^S=1:\d+$/.test(e.str) && e.layer !== 'FRAME-TEXT').map(e => +e.str.slice(4));
    const p2 = M.normalizeProject(M.exampleProject());
    p2.output = { drawing: { general: { size: 'A3' } } };
    store.replace(p2);
    const a3 = SH.flatSheets(SH.listSheets(store.project)).find(x => /일반도\(1\)/.test(x.title)).build();
    const p3 = M.normalizeProject(M.exampleProject());
    p3.output = { drawing: { general: { size: 'A3', fixScale: false } } };
    store.replace(p3);
    const a3f = SH.flatSheets(SH.listSheets(store.project)).find(x => /일반도\(1\)/.test(x.title)).build();
    chk(titles(a3).includes(100) && Math.max(...titles(a3f)) > 100, `A3: 고정 ${[...new Set(titles(a3))].join(',')}${a3.overflow ? ' (넘침 표시)' : ''} / 해제 ${[...new Set(titles(a3f))].join(',')}`);
}
// P3-9: 쓰이지 않던 도면설정 — 부상방지저판·중분대 상세, 평면배근도 상하면 전체·하단 Dim, 성토라인 표시·치수
{
    const p = M.normalizeProject(M.exampleProject());
    const c = p.culverts[0];
    c.section.antiFloat = { ...(c.section.antiFloat || {}), use: true, brW: 300, brH2: 600 };
    store.replace(p);
    const s1 = SH.flatSheets(SH.listSheets(store.project)).find(x => /BLOCK1 구조도 \(1\)/.test(x.title));
    chk(txt(s1.build()).includes('부상방지저판 상세'), '구조도(1) 부상방지저판 상세');
    const pu = M.normalizeProject(M.exampleProject());
    const cu = M.defaultCulvert('U형수로', 'U형');
    cu.section.B = [2000, 2000]; cu.section.cells = 2; cu.section.median = { use: true, Gw: 400, Gh: 500 };
    pu.culverts = [cu];
    store.replace(M.normalizeProject(pu));
    const u1 = SH.flatSheets(SH.listSheets(store.project)).find(x => /구조도 \(1\)/.test(x.title));
    chk(u1 && txt(u1.build()).includes('중분대 상세'), 'U형 중분대 상세');
    const pa = M.normalizeProject(M.exampleProject());
    pa.output = { drawing: { culverts: { 0: { struct: { planMode: 'all', show: { planDim: true } } } } } };
    store.replace(pa);
    const tp = SH.flatSheets(SH.listSheets(store.project)).filter(x => /BLOCK1 구조도/.test(x.title)).flatMap(x => txt(x.build()));
    chk(['평면 배근도 (상부슬래브 상면)', '평면 배근도 (상부슬래브 하면)', '평면 배근도 (하부슬래브 상면)', '평면 배근도 (하부슬래브 하면)'].every(k => tp.includes(k)), '상,하면 전체표현 → 면별 뷰');
}
// P3-9: 성토라인 표시 끄기 / 치수
{
    const WG = await import(R('calc/wingGeom.js'));
    const mk = (gen) => {
        const p = M.normalizeProject(M.exampleProject());
        const c = p.culverts[0];
        c.wings = c.wings || {};
        c.wings.pos = c.wings.pos || WG.defaultWingPosFor(c);
        c.wings.dim = { ...(c.wings.dim || {}), SR: { ...((c.wings.dim || {}).SR || {}), wall: WG.defaultWallDim(c) } };
        p.output = { drawing: { culverts: { 0: { gen } } } };
        store.replace(p);
        return SH.flatSheets(SH.listSheets(store.project)).find(x => /일반도\(2\)/.test(x.title)).build();
    };
    const on = mk({}), off = mk({ fillLine: false }), dim = mk({ fillDim: true });
    const nSlope = (d) => txt(d).filter(t => t === '성토 1:1.5').length;
    const nDim = (d) => d.entities.filter(e => e.layer === 'DIM' || e.layer === 'DIMS').length;
    chk(nSlope(on) === 2 && nSlope(off) === 0, `성토라인 표시 켬 ${nSlope(on)} / 끔 ${nSlope(off)}`);
    chk(nDim(dim) > nDim(on), `성토라인 치수 ${nDim(on)} → ${nDim(dim)}`);
}
// P3-10: 표제란 분류코드·H/V 축척, 뷰 제목 글자 높이, 다웰바 상세(ST PIPE·TAR PAPER), 조립도 우각부 철근 기호
{
    const AG = await import(R('calc/approachGeom.js'));
    const p = M.normalizeProject(M.exampleProject());
    p.culverts[0].approach = AG.defaultApproach(p.culverts[0]);
    for (const a of p.culverts[0].approach.list) a.dowel = { type: '암거타입', dia: 'D25', ctc: 400, len: 400 };
    p.output = { drawing: { general: { titleTh: 7, fields: { hScale: '100', vScale: '1:20', classCode: 'F1234' } } } };
    store.replace(p);
    const all = SH.flatSheets(SH.listSheets(store.project));
    const ap = all.find(x => /접속슬래브 배근도\(1\)/.test(x.title)).build();
    const tt = txt(ap);
    chk(['ST PIPE Ø60×300', 'TAR PAPER 4-LAYER', '스티로폼 t=20mm', '다웰바 D25@400'].every(k => tt.includes(k)), '다웰바 상세도 ST PIPE·TAR PAPER·스티로폼');
    chk(tt.includes('H=1:100  V=1:20') && tt.includes('통합건설정보분류코드') && tt.includes('F1234'), '표제란 H/V 축척·분류코드');
    const vt = ap.entities.find(e => e.type === 'text' && e.str === '다웰바 상세도');
    chk(vt && Math.abs(vt.h - 7) < 1e-6, `뷰 제목 글자 높이 ${vt && vt.h} mm`);
    const s1 = all.find(x => /BLOCK1 구조도 \(1\)/.test(x.title)).build();
    chk(txt(s1).includes('R1'), '조립도 우각부 철근 기호 R1');
}
// P3-12: 구조도 (1) 열 배치 — 주철근 조립도는 같은 열에 세로로, 일반단면도는 그 왼쪽 열
{
    const mk = (col) => {
        const p = M.normalizeProject(M.exampleProject());
        p.output = { drawing: { culverts: { 0: { struct: { colLayout: col } } } } };
        store.replace(p);
        const d = SH.flatSheets(SH.listSheets(store.project)).find(x => /BLOCK1 구조도 \(1\)/.test(x.title)).build();
        const at = (re) => d.entities.find(e => e.type === 'text' && re.test(e.str));
        return { d, c1: at(/^CYCLE - 1/), c2: at(/^CYCLE - 2/), g: at(/^일반단면도$/) };
    };
    const on = mk(true), off = mk(false);
    chk(on.c1 && on.c2 && Math.abs(on.c1.x - on.c2.x) < 1 && on.c1.y - on.c2.y > 100 && on.g.x < on.c1.x - 100 && !on.d.overflow, `열 배치: CYCLE-1/2 세로 (x ${Math.round(on.c1.x)}, y ${Math.round(on.c1.y)} / ${Math.round(on.c2.y)})`);
    chk(Math.abs(off.c1.y - off.c2.y) < 1 && off.c2.x > off.c1.x + 100, '열 배치 끔: 종전 가로 배치');
}
// P3-9 (나머지): 측구 상세 (횡단 제원), 1Cycle 이음 교대 표현
{
    const CG = await import(R('calc/crossGeom.js'));
    const p = M.normalizeProject(M.exampleProject());
    const c = p.culverts[0];
    const cr = CG.normalizeCross(c, c.cross, 0);
    cr.all = true;
    c.cross = cr;
    c.rebar = c.rebar || {};
    p.output = { drawing: { culverts: { 0: { struct: { show: { altLap: true, c2: false, c3: false, c4: false } } } } } };
    store.replace(p);
    const all = SH.flatSheets(SH.listSheets(store.project));
    const g1 = txt(all.find(x => /일반도\(1\)/.test(x.title)).build());
    const hasDitch = CG.normalizeCross(c, c.cross, 0).cells.some(cl => cl.segs.some(sg => /측구/.test(sg.kind)));
    chk(!hasDitch || g1.some(t => /^측구2? 상세$/.test(t)), `일반도 측구 상세 (횡단 제원 측구 ${hasDitch ? '있음' : '없음'})`);
    const s1 = all.find(x => /BLOCK1 구조도 \(1\)/.test(x.title)).build();
    const a = s1.entities.find(e => e.type === 'text' && /^CYCLE - 1.*교대 배치$/.test(e.str));
    chk(!!a, '1Cycle 이음 교대 표현 뷰');
    chk(g1.includes('시공이음상세'), '표준단면도 시공이음 지시 (P3-3)');
}
// P4-6: 도면 편집 — 뷰 이동·노트
{
    const p = M.normalizeProject(M.exampleProject());
    store.replace(p);
    const find = () => SH.flatSheets(SH.listSheets(store.project)).find(x => /일반도\(1\)/.test(x.title));
    const it = find();
    const d0 = it.build();
    const v0 = d0.views.find(v => v.title === '표준단면도');
    const t0 = d0.entities.find(e => e.type === 'text' && e.str === '표준단면도');
    store.set('output.drawing.edits', { [SH.sheetEditKey(it.ci, it.title)]: { moves: { 표준단면도: [15, -20] }, notes: [{ text: '추가 노트\n둘째 줄', x: 40, y: 80, h: 3 }] } });
    const d1 = find().build();
    const v1 = d1.views.find(v => v.title === '표준단면도');
    const t1 = d1.entities.find(e => e.type === 'text' && e.str === '표준단면도');
    chk(v0 && v1 && Math.abs(v1.x - v0.x - 15) < 1e-6 && Math.abs(v1.y - v0.y + 20) < 1e-6 && Math.abs(t1.x - t0.x - 15) < 1e-6 && Math.abs(t1.y - t0.y + 20) < 1e-6, '뷰 이동 (ΔX 15, ΔY −20)');
    const nt = d1.entities.filter(e => e.type === 'text' && e.layer === 'NOTE' && /추가 노트|둘째 줄/.test(e.str));
    chk(nt.length === 2 && nt[0].x === 40 && nt[0].y === 80 && nt[1].y < 80, '노트 2줄 (용지 좌표)');
    chk(d1.views.every(v => v.key) && new Set(d1.views.map(v => v.key)).size === d1.views.length, `뷰 키 중복 없음 (${d1.views.length}개)`);
}
console.log(`${n}건 중 실패 ${fail}`);
