// acuImport.js - ACulvert(한길아이티) .acu 파일에서 입력값 가져오기 (읽기 전용, 확인된 항목만)
//
// 파일 구조: 0x204 바이트 머리말 ("HangilIT ACulvert File Build ... Version 1072")
//            + [uint32 길이][zlib 블록] 반복 → 이어 붙이면 MFC CArchive 스트림 하나 (LE double, 정렬 없음)
// 버전: Build 20140327 Version 1072 (항양-창녕 샘플 7개), Build 20250801 Version 3344 (수로암거 4개소)
//       — 3344 는 헌치 +0x18, 재료 +0x18 밀림 (아래 LAYOUT)
// 확인한 항목 (각 계산서 xlsx·DXF 와 대조):
//   단면 블록: 0xFF×8 다음 double 배열
//     [0] H 내공높이, [2] 하부슬래브 LT, [3] 상부슬래브 UT, [4] 좌측벽 WL, [5] 우측벽 WR,
//     [7 + 4k] k번째 련 내공폭 B (0 이면 끝), [8 + 4k] k번째 중간벽 두께 C
//   단면 블록 앞 블록(신축이음) 기록: 0xA0 간격, 마지막 블록이 −0xAC
//     [끝 Station(mm), 블록 길이(mm), 끝 교차각(°), 이음 간격(mm)] — 시점 기록은 길이 0 (시점 Station·교차각)
//     (수로암거 STA767: 10128 + 20000×3 + 13481 = 83609, 시점 Station 20000 = 계산서 'STA. 0K+020')
//   1련: +0xC3C / +0xC4C 좌상 헌치 폭·높이, +0xC9C / +0xCAC 우상 헌치 (1072; 3344 는 +0x18) — 하부 헌치는 없던 샘플만 확인
//   재료: 스트림의 첫 Es(2,000,000 kgf/cm²) 뒤 +0x58 fck, +0x60 fy, +0x68 접속슬래브 fck, +0x70 fy (1072, kgf/cm² → MPa = /10)
//         3344: +0x70 fck, +0x78 fy (계산서 35 / 400 MPa 와 일치). 접속슬래브 재료 위치는 모름 (계산서는 본체와 같은 값)
//   설계법: 3344 스트림에 '극한한계상태Ⅰ' 하중계수표가 있으면 한계상태설계법 (앱은 강도설계법만 → 경고)
// 그 밖의 입력(하중, 지반, 토피, 배근, 날개벽, 접속슬래브 형상 등)은 아직 위치를 모른다 → 기본값을 쓰고 경고로 알린다.

import { createProject, defaultCulvert, defaultBoxSection, defaultHaunch } from '../core/model.js';
import { DEFAULT_DESIGN } from './design.js';
import { defaultWingPos, WING_KEYS } from './wingGeom.js';

const MAGIC = 'HangilIT ACulvert';

/** 파일 버전별 위치 (단면 블록 p, 첫 Es 기준) */
const LAYOUT = {
    1072: { haunch: [0xc3c, 0xc4c, 0xc9c, 0xcac], mat: { fck: 0x58, fy: 0x60, fckA: 0x68, fyA: 0x70 } },
    3344: { haunch: [0xc54, 0xc64, 0xcb4, 0xcc4], mat: { fck: 0x70, fy: 0x78 } },
};
/** 머리말 'Version N' → 위치표 (모르는 버전은 가까운 쪽) */
function layoutOf(version) {
    return version != null && version >= 2000 ? LAYOUT[3344] : LAYOUT[1072];
}

/** ArrayBuffer/Uint8Array 가 ACulvert 이진 파일인가 */
export function isAcuBinary(buf) {
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (u.length < 0x204) return false;
    let s = '';
    for (let i = 4; i < 4 + MAGIC.length; i++) s += String.fromCharCode(u[i]);
    return s === MAGIC;
}

/** 브라우저 기본 zlib 풀기 (DecompressionStream 'deflate' = zlib 형식) */
async function inflateBrowser(u8) {
    const ds = new DecompressionStream('deflate');
    const out = new Response(new Blob([u8]).stream().pipeThrough(ds));
    return new Uint8Array(await out.arrayBuffer());
}

/** 머리말 + zlib 블록들 → 스트림 바이트. inflate(u8) → Uint8Array|Promise 를 주면 그것을 쓴다 (Node 시험용) */
export async function unpackAcu(buf, inflate = inflateBrowser) {
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    const parts = [];
    let p = 0x204, total = 0;
    while (p + 4 <= u.length) {
        const n = dv.getUint32(p, true);
        if (!n || p + 4 + n > u.length) break;
        const raw = await inflate(u.subarray(p + 4, p + 4 + n));
        parts.push(raw); total += raw.length;
        p += 4 + n;
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const r of parts) { out.set(r, o); o += r.length; }
    return out;
}

function header(u) {
    let s = '';
    for (let i = 4; i < 0x60 && u[i]; i++) s += String.fromCharCode(u[i]);
    return s;
}

/** 머리말 → { build, version } */
export function acuVersion(h) {
    const m = /Build\s+(\d+)\s+Version\s+(\d+)/.exec(h || '');
    return m ? { build: +m[1], version: +m[2] } : { build: null, version: null };
}

/** CP949 CString(1바이트 길이 + 바이트) 이 스트림에 있는가 */
function hasCString(d, bytes) {
    const n = bytes.length;
    outer: for (let p = 0; p + 1 + n <= d.length; p++) {
        if (d[p] !== n) continue;
        for (let k = 0; k < n; k++) if (d[p + 1 + k] !== bytes[k]) continue outer;
        return true;
    }
    return false;
}
/** '극한한계상태Ⅰ' (CP949) */
const LSD_TAG = [0xb1, 0xd8, 0xc7, 0xd1, 0xc7, 0xd1, 0xb0, 0xe8, 0xbb, 0xf3, 0xc5, 0xc2, 0xa5, 0xb0];

/**
 * 단면 블록 앞의 블록 기록 → { startSta, angS, blocks:[{len, angE, gap}] } | null
 * 기록: [끝 Station, 길이, 끝 교차각, 이음 간격] 0xA0 간격, 마지막 블록 기록이 p−0xAC. 시점 기록은 길이 0.
 */
function parseBlocks(f64, p) {
    const angOk = (a) => isFinite(a) && a > 10 && a < 170;
    const rec = (q) => ({ sta: f64(q), len: f64(q + 8), ang: f64(q + 0x10), gap: f64(q + 0x18) });
    const out = [];
    let q = p - 0xac;
    for (let n = 0; n < 200; n++, q -= 0xa0) {
        const r = rec(q);
        if (!isFinite(r.sta) || !angOk(r.ang)) return null;
        if (Math.abs(r.len) < 1e-9) {                       // 시점 기록
            if (!out.length) return null;
            // 이어지는 Station 확인: 시점 + Σ길이 = 마지막 끝 Station
            const sum = out.reduce((s, b) => s + b.len, 0);
            if (Math.abs(r.sta + sum - out[0].staEnd) > 1) return null;
            out.reverse();
            return { startSta: r.sta, angS: r.ang, blocks: out.map(b => ({ len: b.len, angE: b.ang, gap: b.gap })) };
        }
        if (!(r.len > 500 && r.len < 1e6)) return null;
        // 앞 블록의 끝 Station = 이 블록 끝 − 길이 (다음 기록에서 확인)
        if (out.length) {
            const nxt = out[out.length - 1];
            if (Math.abs(nxt.staEnd - nxt.len - r.sta) > 1) return null;
        }
        out.push({ staEnd: r.sta, len: r.len, ang: r.ang, gap: isFinite(r.gap) && r.gap >= 0 && r.gap < 1000 ? r.gap : 0 });
    }
    return null;
}

const nice = (x) => isFinite(x) && x >= 50 && x <= 30000 && Math.abs(x % 10) < 1e-9;

/** 스트림에서 단면 블록 위치 (0xFF×8 + 8 double 이 모두 그럴듯한 치수) */
function findSection(d, dv) {
    for (let p = 0; p + 8 + 64 <= d.length; p++) {
        if (d[p] !== 0xff) continue;
        let ff = true;
        for (let k = 1; k < 8; k++) if (d[p + k] !== 0xff) { ff = false; break; }
        if (!ff) continue;
        let ok = true;
        for (let k = 0; k < 8; k++) if (!nice(dv.getFloat64(p + 8 + 8 * k, true))) { ok = false; break; }
        if (ok) return p;
    }
    return -1;
}

function findDouble(d, dv, v, from = 0) {
    for (let p = from; p + 8 <= d.length; p++) if (dv.getFloat64(p, true) === v) return p;
    return -1;
}

/**
 * 스트림 → 확인된 입력값.
 * 반환: { H, LT, UT, WL, WR, B:[], C:[], length, blocks:[{len,angE,gap}], startSta, angS, angE,
 *         haunch:{UL,UR}|null, fck, fy, fckA, fyA, method, warnings:[] }
 */
export function parseAcuStream(d, version = null) {
    const lay = layoutOf(version);
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const f64 = (p) => (p >= 0 && p + 8 <= d.length ? dv.getFloat64(p, true) : NaN);
    const warnings = [];
    const p = findSection(d, dv);
    if (p < 0) throw new Error('단면 제원 블록을 찾지 못했습니다 (지원하지 않는 ACulvert 버전일 수 있습니다).');
    const v = (i) => f64(p + 8 + 8 * i);
    const out = { H: v(0), LT: v(2), UT: v(3), WL: v(4), WR: v(5), B: [], C: [], warnings };
    for (let k = 0; k < 10; k++) {
        const b = v(7 + 4 * k);
        if (!nice(b)) break;
        out.B.push(b);
        if (k > 0) out.C.push(v(8 + 4 * (k - 1)));
    }
    if (!out.B.length) throw new Error('련 내공폭을 읽지 못했습니다.');
    if (out.C.some(x => !nice(x))) { warnings.push('중간벽 두께를 읽지 못해 외측벽 두께로 두었습니다.'); out.C = out.C.map(x => (nice(x) ? x : out.WL)); }
    // 블록(신축이음) 기록: 길이·교차각·이음 간격
    const bl = parseBlocks(f64, p);
    const angOk = (a) => isFinite(a) && a > 10 && a < 170;
    if (bl) {
        out.blocks = bl.blocks;
        out.startSta = bl.startSta;
        out.length = bl.blocks.reduce((s, b) => s + b.len, 0);
        out.angS = bl.angS;
        out.angE = bl.blocks[bl.blocks.length - 1].angE;
    } else {
        // 예전 방식: 마지막 블록 하나만
        const L = f64(p - 0xa4), aS = f64(p - 0x13c), aE = f64(p - 0x9c);
        out.length = isFinite(L) && L > 500 && L < 1e6 ? L : null;
        if (out.length == null) warnings.push('암거 길이를 읽지 못해 기본값을 썼습니다.');
        else out.blocks = [{ len: out.length, angE: angOk(aE) ? aE : 90, gap: 0 }];
        out.startSta = null;
        out.angS = angOk(aS) ? aS : 90;
        out.angE = angOk(aE) ? aE : out.angS;
        warnings.push('블록 구성을 읽지 못해 블록 하나로 두었습니다.');
    }
    // 헌치 (1련만 확인됨)
    out.haunch = null;
    if (out.B.length === 1) {
        // 0 이거나 1 이상 정수 mm (비정규 실수 2.6e-314 같은 쓰레기 값 거름)
        const hv = (o) => { const x = f64(p + o); return isFinite(x) && (x === 0 || (x >= 1 && x <= 2000)) && Math.abs(x % 1) < 1e-9 ? x : null; };
        const [a, b, c2, e] = lay.haunch;
        const UL = [hv(a), hv(b)], UR = [hv(c2), hv(e)];
        if (UL.every(x => x != null) && UR.every(x => x != null)) out.haunch = { UL, UR };
        else warnings.push('헌치 제원을 읽지 못했습니다.');
    } else warnings.push(`${out.B.length}련 암거의 헌치 위치는 아직 확인하지 못해 헌치를 넣지 않았습니다.`);
    // 재료 (kgf/cm²)
    const es = findDouble(d, dv, 2000000);
    const mat = (o, lo, hi) => { const x = f64(es + o); return es >= 0 && isFinite(x) && x >= lo && x <= hi ? x / 10 : null; };
    const M = lay.mat;
    out.fck = mat(M.fck, 150, 1000); out.fy = mat(M.fy, 2000, 7000);
    out.fckA = M.fckA != null ? mat(M.fckA, 150, 1000) : null;
    out.fyA = M.fyA != null ? mat(M.fyA, 2000, 7000) : null;
    if (out.fck == null || out.fy == null) warnings.push('재료 강도를 읽지 못해 기본값을 썼습니다.');
    else if (M.fckA == null) {
        out.fckA = out.fck; out.fyA = out.fy;
        warnings.push('이 버전의 접속슬래브 재료 위치는 확인하지 못해 본체 fck·fy 를 그대로 썼습니다.');
    }
    // 설계법
    out.method = hasCString(d, LSD_TAG) ? '한계상태설계법' : '강도설계법';
    if (out.method === '한계상태설계법') warnings.push('원본은 한계상태설계법(KDS 24) 프로젝트입니다. 설계법을 한계상태설계법으로 두었습니다 (하중조합·재료). 단면검토의 한계상태 식은 개발 중이라 결과가 ACulvert 계산서와 다를 수 있습니다.');
    return out;
}

/** 확인된 입력값 → 새 프로젝트 (나머지는 기본값) */
export function acuToProject(r, name = 'ACulvert 가져오기') {
    const p = createProject();
    p.info.projectName = name;
    const c = defaultCulvert('일반암거', 'Box형');
    const n = r.B.length;
    const s = defaultBoxSection(n);
    Object.assign(s, { H: r.H, LT: r.LT, UT: r.UT, WL: r.WL, WR: r.WR, B: r.B.slice() });
    s.walls = r.C.map(C => ({ type: '연속벽체', C }));
    const hn = (S, W, use) => ({ ...defaultHaunch('삼각형'), use, S1: 0, W1: 0, S2: S, W2: W, S3: 0, W3: 0 });
    if (r.haunch) {
        const [ULs, ULw] = r.haunch.UL, [URs, URw] = r.haunch.UR;
        s.haunchAll = false;
        s.haunch = [{ UL: hn(ULs, ULw, ULs > 0 && ULw > 0), UR: hn(URs, URw, URs > 0 && URw > 0), LL: hn(0, 0, false), LR: hn(0, 0, false) }];
    } else {
        s.haunchAll = false;
        s.haunch = r.B.map(() => ({ UL: hn(0, 0, false), UR: hn(0, 0, false), LL: hn(0, 0, false), LR: hn(0, 0, false) }));
    }
    s.antiFloat = { ...s.antiFloat, use: false };
    c.section = s;
    // 날개벽 위치는 아직 해독하지 못했다 → 기본 배치(시점 일체식·옹벽식)가 생기지 않도록 모두 '설치안함'
    const wpos = defaultWingPos();
    for (const k of WING_KEYS) wpos[k].type = '설치안함';
    c.wings = { ...(c.wings || {}), pos: wpos };
    r.warnings.push('날개벽·접속슬래브 입력은 아직 읽지 못해 설치하지 않은 상태로 두었습니다.');
    const bl = r.blocks && r.blocks.length ? r.blocks : [{ len: r.length || 10000, angE: r.angE, gap: 0 }];
    c.joints = [{ dist: 0, gap: 0, angle: +r.angS.toFixed(3) }].concat(bl.map((b, i) => ({
        dist: +(b.len / 1000).toFixed(4),
        gap: i < bl.length - 1 ? (b.gap || 0) : 0,
        angle: +b.angE.toFixed(3),
    })));
    c.blockCount = bl.length;
    c.blockLen = +(bl[0].len / 1000).toFixed(4);
    if (r.startSta != null && isFinite(r.startSta)) c.startSta = +(r.startSta / 1000).toFixed(4);
    p.culverts = [c];
    p.design = JSON.parse(JSON.stringify(DEFAULT_DESIGN));
    const env = p.design.env;
    if (r.fck) env.fck = r.fck;
    if (r.fy) env.fy = r.fy;
    if (r.fckA) env.fckApproach = r.fckA;
    if (r.fyA) env.fyApproach = r.fyA;
    if (r.method === '한계상태설계법') env.method = '한계상태설계법';
    p.acuImport = { warnings: r.warnings.slice(), at: new Date().toISOString() };
    return p;
}

/** .acu ArrayBuffer → { project, fields, header } */
export async function importAcu(buf, name, inflate) {
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (!isAcuBinary(u)) throw new Error('ACulvert 파일이 아닙니다.');
    const d = await unpackAcu(u, inflate);
    const h = header(u);
    const ver = acuVersion(h);
    const r = parseAcuStream(d, ver.version);
    r.version = ver.version;
    const project = acuToProject(r, name);
    return { project, fields: r, header: h };
}
