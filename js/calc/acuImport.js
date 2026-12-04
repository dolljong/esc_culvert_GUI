// acuImport.js - ACulvert(한길아이티) .acu 파일에서 입력값 가져오기 (읽기 전용, 확인된 항목만)
//
// 파일 구조: 0x204 바이트 머리말 ("HangilIT ACulvert File Build ... Version 1072")
//            + [uint32 길이][zlib 블록] 반복 → 이어 붙이면 MFC CArchive 스트림 하나 (LE double, 정렬 없음)
// 확인한 항목 (샘플 7개, 각 계산서 xlsx 와 대조):
//   단면 블록: 0xFF×8 다음 double 배열
//     [0] H 내공높이, [2] 하부슬래브 LT, [3] 상부슬래브 UT, [4] 좌측벽 WL, [5] 우측벽 WR,
//     [7 + 4k] k번째 련 내공폭 B (0 이면 끝), [8 + 4k] k번째 중간벽 두께 C
//   단면 블록 앞: −0xA4 블록 길이 (mm), −0x13C / −0x9C 시점·종점 교차각 (°)
//   1련: +0xC3C / +0xC4C 좌상 헌치 폭·높이, +0xC9C / +0xCAC 우상 헌치 (하부 헌치는 없던 샘플만 확인)
//   재료: 스트림의 첫 Es(2,000,000 kgf/cm²) 뒤 +0x58 fck, +0x60 fy, +0x68 접속슬래브 fck, +0x70 fy (kgf/cm² → MPa = /10)
// 그 밖의 입력(하중, 지반, 배근, 날개벽, 접속슬래브 형상 등)은 아직 위치를 모른다 → 기본값을 쓰고 경고로 알린다.

import { createProject, defaultCulvert, defaultBoxSection, defaultHaunch } from '../core/model.js';
import { DEFAULT_DESIGN } from './design.js';

const MAGIC = 'HangilIT ACulvert';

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
 * 반환: { H, LT, UT, WL, WR, B:[], C:[], length, angS, angE, haunch:{UL,UR}|null, fck, fy, fckA, fyA, warnings:[] }
 */
export function parseAcuStream(d) {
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
    // 블록 길이, 교차각
    const L = f64(p - 0xa4), aS = f64(p - 0x13c), aE = f64(p - 0x9c);
    out.length = isFinite(L) && L > 500 && L < 1e6 ? L : null;
    if (out.length == null) warnings.push('암거 길이를 읽지 못해 기본값을 썼습니다.');
    const angOk = (a) => isFinite(a) && a > 10 && a < 170;
    out.angS = angOk(aS) ? aS : 90;
    out.angE = angOk(aE) ? aE : out.angS;
    // 헌치 (1련만 확인됨)
    out.haunch = null;
    if (out.B.length === 1) {
        const hv = (o) => { const x = f64(p + o); return isFinite(x) && x >= 0 && x <= 2000 && Math.abs(x % 1) < 1e-9 ? x : null; };
        const UL = [hv(0xc3c), hv(0xc4c)], UR = [hv(0xc9c), hv(0xcac)];
        if (UL.every(x => x != null) && UR.every(x => x != null)) out.haunch = { UL, UR };
        else warnings.push('헌치 제원을 읽지 못했습니다.');
    } else warnings.push(`${out.B.length}련 암거의 헌치 위치는 아직 확인하지 못해 헌치를 넣지 않았습니다.`);
    // 재료 (kgf/cm²)
    const es = findDouble(d, dv, 2000000);
    const mat = (o, lo, hi) => { const x = f64(es + o); return es >= 0 && isFinite(x) && x >= lo && x <= hi ? x / 10 : null; };
    out.fck = mat(0x58, 150, 1000); out.fy = mat(0x60, 2000, 7000);
    out.fckA = mat(0x68, 150, 1000); out.fyA = mat(0x70, 2000, 7000);
    if (out.fck == null || out.fy == null) warnings.push('재료 강도를 읽지 못해 기본값을 썼습니다.');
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
    const L = (r.length || 10000) / 1000;
    c.blockCount = 1; c.blockLen = L;
    c.joints = [{ dist: 0, gap: 0, angle: +r.angS.toFixed(3) }, { dist: L, gap: 0, angle: +r.angE.toFixed(3) }];
    p.culverts = [c];
    p.design = JSON.parse(JSON.stringify(DEFAULT_DESIGN));
    const env = p.design.env;
    if (r.fck) env.fck = r.fck;
    if (r.fy) env.fy = r.fy;
    if (r.fckA) env.fckApproach = r.fckA;
    if (r.fyA) env.fyApproach = r.fyA;
    p.acuImport = { warnings: r.warnings.slice(), at: new Date().toISOString() };
    return p;
}

/** .acu ArrayBuffer → { project, fields, header } */
export async function importAcu(buf, name, inflate) {
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (!isAcuBinary(u)) throw new Error('ACulvert 파일이 아닙니다.');
    const d = await unpackAcu(u, inflate);
    const r = parseAcuStream(d);
    const project = acuToProject(r, name);
    return { project, fields: r, header: header(u) };
}
