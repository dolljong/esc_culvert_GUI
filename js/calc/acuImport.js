// acuImport.js - ACulvert .acu 파일에서 입력값 가져오기 (읽기 전용, 확인된 항목만)
//
// 파일 구조: 0x204 바이트 머리말 ("HangilIT ACulvert File Build ... Version 1072")
//            + [uint32 길이][zlib 블록] 반복 → 이어 붙이면 MFC CArchive 스트림 하나 (LE double, 정렬 없음)
// 버전: Build 20140327 Version 1072 (항양-창녕 샘플 7개), Build 20250801 Version 3344 (수로암거 4개소),
//       Build 20260625 Version 3752 (당진 수문#2 3련 Box2M 0901) — 재료 위치가 버전마다 다르다 (아래 LAYOUT)
// 확인한 항목 (각 계산서 xlsx·DXF 와 대조):
//   단면 블록: 0xFF×8 다음 double 배열
//     [0] H 내공높이, [1] 상부슬래브 UT, [2] 하부슬래브 LT, [4] 좌측벽 WL, [5] 우측벽 WR,
//     ([3] 은 예전 샘플 15개 모두 [1] 과 같아 UT 로 읽었으나, Box2M 0901 (UT 500, 벽 400) 에서 [3] = 400 → [1] 이 UT)
//     [7 + 4k] k번째 련 내공폭 B (0 이면 끝), [8 + 4k] k번째 중간벽 두께 C
//   단면 블록 앞 블록(신축이음) 기록: 0xA0 간격, 마지막 블록이 −0xAC
//     [끝 Station(mm), 블록 길이(mm), 끝 교차각(°), 이음 간격(mm)] — 시점 기록은 길이 0 (시점 Station·교차각)
//     (수로암거 STA767: 10128 + 20000×3 + 13481 = 83609, 시점 Station 20000 = 계산서 'STA. 0K+020')
//   헌치표: 단면 블록 뒤 첫 [01 00 00 00 FF FF FF FF] 부터 0x30 간격 기록 160개 (세 버전 같음; 1072 p+0xC28, 3344 p+0xC40,
//     3752 3련 p+0x1A40). 기록 = [표지 8][int 사용][S1][S2][W1][W2] (double, mm) — 폭 S2·높이 W2 만 값이 있었다.
//     련마다 8개 = 모서리 UL, UR, LL, LR 순서로 2개씩; 한 쌍 중 사용=1 인 쪽이 실제 헌치 (3752 수문2 는 앞, 3767 유출입관로는 뒤).
//     (1련 UL/UR 은 계산서 대조; 3련 300×300·2련 200×200 은 모든 모서리가 같아 모서리 순서는 미확인)
//   재료: 스트림의 첫 Es(2,000,000 kgf/cm²) 뒤 +0x58 fck, +0x60 fy, +0x68 접속슬래브 fck, +0x70 fy (1072, kgf/cm² → MPa = /10)
//         3344: +0x70 fck, +0x78 fy (계산서 35 / 400 MPa 와 일치). 접속슬래브 재료 위치는 모름 (계산서는 본체와 같은 값)
//         3752 이후: +0x58 fck, +0x60 fy, +0x68 전단철근 fy (수문#2 계산서 35 / 500 / 400 MPa 와 일치), +0x70·+0x78 은 미확인
//   단위중량표: 첫 Es 뒤 +0x804 (1072) / +0x81C (3344), kgf/m³ 14개
//     [0] 강재 [3] 철근콘크리트 [4] 도상 [5] 몰탈 [8] 아스팔트 [9] 무근콘크리트 [10] 물 (÷100 → kN/m³; 계산서 24.5·21·22.6·9.8 과 일치)
//   흙: 철근 직경표 CString ('H51'·'S51') 다음 CString '없음' 의 길이 바이트 뒤 +0x15 습윤 γ, +0x1D 수중 γ (tf/m³, ×10 → kN/m³),
//       +0x25 내부마찰각 φ (°). (1072·3344 는 그 앞 double −101344.262… 로도 찾았으나 3752 에는 그 값이 없다)
//       (수로암거 4개소 1.9/1.0/25°, 1072 샘플 30° — 각 계산서와 일치). 그 뒤 CString 'S2'·'Sd' 가 지반종류
//   검토단면: CString '단면 A-A' 뒤 [double 위치, 구조계산 토피 mm ×2, int, 부력검토 토피 mm ×2, int 지하수 유무, double 지하수위 (GL 기준 mm)]
//       토피는 음수일 수 있다 (수문#2: −400 = 상부슬래브 상면이 지반선보다 0.4 m 위)
//       (1072 부체#3 류는 구조계산 1520 / 부력 815 처럼 다르다. 부력검토 지하수위 위치는 모름 → 구조계산 값을 같이 쓴다)
//       (토피 1.5/3.0/10.6/13.5 m, STA577 지하수 GL −1.0 m, 1072 샘플 0.633 m — 계산서와 일치)
//   설계법: 3344 스트림에 '극한한계상태Ⅰ' 하중계수표가 있으면 한계상태설계법
// 그 밖의 입력(포장 두께, 지진, 배력철근, 날개벽, 접속슬래브 형상 등)은 아직 위치를 모른다 → 기본값을 쓰고 경고로 알린다.

import { createProject, defaultCulvert, defaultBoxSection, defaultHaunch } from '../core/model.js';
import { DEFAULT_DESIGN, SITE_CLASSES } from './design.js';
import { defaultChecks } from './loadHelpers.js';
import { defaultGround } from './ground.js';
import { sectionGeom } from './sectionGeom.js';
import { defaultWingPos, WING_KEYS } from './wingGeom.js';
import { defaultMainFace, spansOf, faceRefSpan, mainMembers, defaultSettings } from './rebar.js';

const MAGIC = 'HangilIT ACulvert';

/** 파일 버전별 위치 (단면 블록 p, 첫 Es 기준) */
const LAYOUT = {
    1072: { mat: { fck: 0x58, fy: 0x60, fckA: 0x68, fyA: 0x70 }, unitW: 0x804 },
    3344: { mat: { fck: 0x70, fy: 0x78 }, unitW: 0x81c },
    3752: { mat: { fck: 0x58, fy: 0x60, fvy: 0x68 }, unitW: 0x81c },
};
/** 흙 정수 앞의 고정 double (1072·3344) — 3752 는 '없음' CString 으로 찾는다 */
const SOIL_ANCHOR = -101344.26201370363;
/** CString '없음' (CP949, 길이 4) */
const NONE_TAG = [0x04, 0xbe, 0xf8, 0xc0, 0xbd];
/** 헌치표 기록 표지 (int 1, int −1) */
const HAUNCH_MARK = [0x01, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff];
/** 단위중량표 순서 → design.env 키 */
const UNIT_W = [[0, 'gSteel'], [3, 'gRC'], [4, 'gBallast'], [5, 'gMortar'], [8, 'gAsphalt'], [9, 'gPlain'], [10, 'gWater']];
/** 머리말 'Version N' → 위치표 (모르는 버전은 가까운 쪽) */
function layoutOf(version) {
    if (version == null || version < 2000) return LAYOUT[1072];
    return version < 3700 ? LAYOUT[3344] : LAYOUT[3752];   // 3344 와 3752 사이 경계는 샘플이 없어 가운데로 둠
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

const bytesAt = (d, q, bytes) => bytes.every((b, k) => d[q + k] === b);

/** 흙 습윤 γ 위치: 철근 직경표 끝 CString 'x51' 다음 '없음' + 0x15. 못 찾으면 예전 고정 double + 0x19 */
function findSoil(d, dv) {
    for (let q = 4; q + 0x30 <= d.length; q++) {
        if (d[q] !== 0x04 || !bytesAt(d, q, NONE_TAG)) continue;
        if (d[q - 4] !== 3 || d[q - 2] !== 0x35 || d[q - 1] !== 0x31) continue;   // 앞 CString 'H51'·'S51'
        return q + 0x15;
    }
    const a = findDouble(d, dv, SOIL_ANCHOR);
    return a >= 0 ? a + 0x19 : -1;
}

/**
 * 헌치표 → 련별 [{ UL:[S,W], UR, LL, LR }] | null
 * 단면 블록 p 뒤 0xB00~0x3000 에서 첫 표지부터 0x30 간격 기록 (련 n 개면 8n 개 필요)
 */
function parseHaunch(d, dv, f64, p, n) {
    let q = -1;
    for (let k = p + 0xb00; k + 8 <= Math.min(d.length, p + 0x3000); k++) if (bytesAt(d, k, HAUNCH_MARK)) { q = k; break; }
    if (q < 0) return null;
    for (let i = 0; i < 8 * n; i++) if (!bytesAt(d, q + 0x30 * i, HAUNCH_MARK)) return null;
    const mmv = (x) => (isFinite(x) && x >= 0 && x <= 3000 && Math.abs(x % 1) < 1e-9 ? x : null);
    const rec = (i) => {
        const o = q + 0x30 * i;
        const use = dv.getInt32(o + 8, true);
        return { use, S: mmv(f64(o + 20)), W: mmv(f64(o + 36)) };
    };
    const out = [];
    for (let c = 0; c < n; c++) {
        const h = {};
        for (const [j, k] of ['UL', 'UR', 'LL', 'LR'].entries()) {
            const a = rec(8 * c + 2 * j), b = rec(8 * c + 2 * j + 1);
            if ([a, b].some(r => !(r.use === 0 || r.use === 1) || r.S == null || r.W == null)) return null;
            const r = a.use === 1 ? a : b.use === 1 ? b : null;
            h[k] = r ? [r.S, r.W] : [0, 0];
        }
        out.push(h);
    }
    return out;
}

// ── 검토 위치별 주철근 (3752 이후) ─────────────────────────────────────
// 위치 기록 표지: double 0.3 + [01 44] 다음 CString 이름 (빈 이름 = 미사용). 기록 앞 −0x28 int = 그룹 첫 기록이면 그룹 기록 수 N.
// 이름 끝(p) 기준: +0x78 폭 b, +0x80 두께 h, +0x118 [면1: dc, 지름, 개수, 지름2, 개수2], +0x140 [면2: 같은 형식] (double, mm·EA/m)
// 면1 = 그 그룹의 인장면. 그룹 순서 (Box2M 0901·Box2 0820·유출입관로 0812 대조):
//   0 상부 지점부(면1 상면) 1 상부 중앙부(면1 하면) 2 하부 중앙부(면1 상면) 3 하부 지점부(면1 하면) 4·5 중간슬래브
//   6 좌측벽 내측인장 7 좌측벽 외측인장 8 우측벽 내측인장 9 우측벽 외측인장 (층마다 3칸: 상부·중앙부·하부) … 13 중간벽 (벽마다 2칸)
//   슬래브는 경간마다 3칸 (좌측·중앙부·우측). (Box2M 계산서 S22-8.0EA·dc 70/50, Box2 측벽 중앙 S19-8.0EA 와 일치)
const RB_MARK = [0x33, 0x33, 0x33, 0x33, 0x33, 0x33, 0xd3, 0x3f, 0x01, 0x44];
function parseRebar(d, dv) {
    const f64 = (q) => dv.getFloat64(q, true);
    const groups = [];
    let left = 0;
    for (let q = 0x2c; q + 0x200 < d.length; q++) {
        if (d[q] !== 0x33 || !bytesAt(d, q, RB_MARK)) continue;
        const N = dv.getInt32(q - 0x28, true);
        if (left <= 0) {
            if (!(N > 0 && N < 100)) continue;
            groups.push([]); left = N;
        }
        const n = d[q + 10];
        let name = '';
        try { name = new TextDecoder('euc-kr').decode(d.subarray(q + 11, q + 11 + n)); } catch { name = ''; }
        const p = q + 11 + n;
        const face = (o) => {
            const sets = [[f64(p + o + 8), f64(p + o + 16)], [f64(p + o + 24), f64(p + o + 32)]]
                .filter(([dia, k]) => dia >= 10 && dia <= 51 && k > 0 && k < 100);
            return { dc: f64(p + o), sets };
        };
        const used = name.length > 0 && dv.getInt32(q - 0x20, true) === 5;
        groups[groups.length - 1].push({ name, used, h: f64(p + 0x80), f1: face(0x118), f2: face(0x140) });
        left--;
        q = p + 0x190;
    }
    return groups.length >= 10 ? groups : null;
}

function findDouble(d, dv, v, from = 0) {
    for (let p = from; p + 8 <= d.length; p++) if (dv.getFloat64(p, true) === v) return p;
    return -1;
}

/**
 * 스트림 → 확인된 입력값.
 * 반환: { H, LT, UT, WL, WR, B:[], C:[], length, blocks:[{len,angE,gap}], startSta, angS, angE,
 *         haunch:[{UL:[S,W],UR,LL,LR}]|null (련별), fck, fy, fvy, fckA, fyA, method, warnings:[] }
 */
export function parseAcuStream(d, version = null) {
    const lay = layoutOf(version);
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const f64 = (p) => (p >= 0 && p + 8 <= d.length ? dv.getFloat64(p, true) : NaN);
    const warnings = [];
    const p = findSection(d, dv);
    if (p < 0) throw new Error('단면 제원 블록을 찾지 못했습니다 (지원하지 않는 ACulvert 버전일 수 있습니다).');
    const v = (i) => f64(p + 8 + 8 * i);
    const out = { H: v(0), UT: v(1), LT: v(2), WL: v(4), WR: v(5), B: [], C: [], warnings };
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
    // 헌치표: 련마다 모서리 UL, UR, LL, LR × 기록 2개 (사용=1 인 쪽)
    out.haunch = parseHaunch(d, dv, f64, p, out.B.length);
    if (!out.haunch) warnings.push('헌치 제원을 읽지 못해 헌치를 넣지 않았습니다.');
    else if (out.B.length > 1 && out.haunch.some(h => h.UL[0] > 0 || h.LL[0] > 0)) warnings.push('다련 암거 헌치의 모서리 순서(UL·UR·LL·LR)는 모든 모서리가 같은 샘플로만 확인했습니다. 단면 제원에서 확인하세요.');
    // 재료 (kgf/cm²)
    const es = findDouble(d, dv, 2000000);
    const mat = (o, lo, hi) => { const x = f64(es + o); return es >= 0 && isFinite(x) && x >= lo && x <= hi ? x / 10 : null; };
    const M = lay.mat;
    out.fck = mat(M.fck, 150, 1000); out.fy = mat(M.fy, 2000, 7000);
    out.fvy = M.fvy != null ? mat(M.fvy, 2000, 7000) : null;
    if (out.fvy != null && out.fy != null && out.fvy !== out.fy) warnings.push(`원본은 전단철근 fy = ${out.fvy} MPa (주철근 ${out.fy} MPa) 입니다. 이 프로그램은 전단철근에도 주철근 fy 를 씁니다.`);
    out.fckA = M.fckA != null ? mat(M.fckA, 150, 1000) : null;
    out.fyA = M.fyA != null ? mat(M.fyA, 2000, 7000) : null;
    if (out.fck == null || out.fy == null) warnings.push('재료 강도를 읽지 못해 기본값을 썼습니다.');
    else if (M.fckA == null) {
        out.fckA = out.fck; out.fyA = out.fy;
        warnings.push('이 버전의 접속슬래브 재료 위치는 확인하지 못해 본체 fck·fy 를 그대로 썼습니다.');
    }
    // 단위중량 (kgf/m³ → kN/m³)
    if (es >= 0 && lay.unitW) {
        const w = UNIT_W.map(([i]) => f64(es + lay.unitW + 8 * i));
        if (w.every(x => isFinite(x) && x >= 500 && x <= 9000)) out.unitW = Object.fromEntries(UNIT_W.map(([, k], j) => [k, +(w[j] / 100).toFixed(2)]));
        else warnings.push('재료 단위중량을 읽지 못해 기본값을 썼습니다.');
    }
    // 흙 (tf/m³ → kN/m³, φ °) 과 지반종류
    const sa = findSoil(d, dv);
    if (sa >= 0) {
        const g = f64(sa), gs = f64(sa + 8), phi = f64(sa + 0x10);
        if (g > 1 && g < 2.6 && gs > 0.3 && gs < 1.6 && phi >= 10 && phi <= 50) out.soil = { g: +(g * 10).toFixed(2), gSub: +(gs * 10).toFixed(2), phi };
        for (let q = sa; q < Math.min(d.length - 3, sa + 0x800); q++) {
            if (d[q] === 2 && d[q + 1] === 0x53 && /[1-6a-f]/.test(String.fromCharCode(d[q + 2]))) { out.site = 'S' + String.fromCharCode(d[q + 2]); break; }
        }
    }
    if (!out.soil) warnings.push('흙 단위중량·내부마찰각을 읽지 못해 기본값을 썼습니다.');
    // 흙 포아송비 (3344: Es +0x28, 콘크리트 ν 다음)
    if (es >= 0 && lay.unitW === 0x81c) {
        const nu = f64(es + 0x28);
        if (nu >= 0.2 && nu <= 0.5) out.nuSoil = nu;
    }
    // 지반 정보: CString 층이름 + [int 사용, sta, EL, int n, n × (double, int, sta 끝, int, EL, int, N, int 사용)] (mm)
    const GEO = [['토사', [0xc5, 0xe4, 0xbb, 0xe7]], ['풍화암', [0xc7, 0xb3, 0xc8, 0xad, 0xbe, 0xcf]], ['연암', [0xbf, 0xac, 0xbe, 0xcf]], ['경암', [0xb0, 0xe6, 0xbe, 0xcf]], ['지하수위', [0xc1, 0xf6, 0xc7, 0xcf, 0xbc, 0xf6, 0xc0, 0xa7]]];
    const geoAt = (q, bytes) => d[q] === bytes.length && bytes.every((b, k) => d[q + 1 + k] === b);
    for (let q = 0; q + 200 < d.length && !out.geo; q++) {
        if (!geoAt(q, GEO[0][1])) continue;
        const geo = [];
        let o = q;
        for (const [name, bytes] of GEO) {
            // 다음 층 이름을 앞 층 뒤 400 바이트 안에서 찾는다 (구간 0 개인 층은 길이가 다름)
            let k = o;
            while (k < o + 400 && !geoAt(k, bytes)) k++;
            if (!geoAt(k, bytes)) break;
            const r0 = k + 1 + bytes.length;
            const use = dv.getInt32(r0, true), el = f64(r0 + 12), n = dv.getInt32(r0 + 20, true);
            if (!(use === 0 || use === 1) || !(n >= 0 && n < 50) || !isFinite(el)) break;
            const N = n > 0 ? f64(r0 + 24 + 36) : null;
            geo.push({ name, use: use === 1, el: Math.round(el * 1000) / 1000, N: isFinite(N) && N >= 1 && N <= 100 ? N : null });
            o = r0 + 24;
        }
        if (geo.length === GEO.length) out.geo = geo;
    }
    // 기반암 깊이: 지반선 EL 쌍 (G, G, 기반암 EL, 기반암 EL) 뒤 +0x78 에 깊이 쌍 (3344)
    const top = out.geo && out.geo[0];
    if (top && lay.unitW === 0x81c) {
        for (let q = 0; q + 0x88 <= d.length; q++) {
            if (f64(q) !== top.el || f64(q + 8) !== top.el) continue;
            const b = f64(q + 16), H = top.el - b;
            if (f64(q + 24) === b && H >= 1000 && H <= 200000 && f64(q + 0x78) === H && f64(q + 0x80) === H) { out.bedrock = H; break; }
        }
    }
    // 검토단면 (토피·지하수위): CString '단면…' + [위치, 토피 ×2, int, 토피 ×2, int 지하수, 지하수위]
    out.checks = [];
    for (let q = 0; q + 80 < d.length; q++) {
        const L = d[q];
        if (L < 4 || L > 30 || d[q + 1] !== 0xb4 || d[q + 2] !== 0xdc || d[q + 3] !== 0xb8 || d[q + 4] !== 0xe9) continue;
        const o = q + 1 + L;
        const c1 = f64(o + 8), c2 = f64(o + 16), c3 = f64(o + 28), c4 = f64(o + 36);
        const ok = (x) => isFinite(x) && x >= -20000 && x <= 100000;   // 음수 = 구조물 상면이 지반선 위
        if (!(ok(c1) && ok(c3) && c1 === c2 && c3 === c4)) continue;
        const gwOn = dv.getInt32(o + 44, true) === 1;
        const gwl = f64(o + 48);
        let nm = '';
        try { nm = new TextDecoder('euc-kr').decode(d.subarray(q + 1, q + 1 + L)); } catch { nm = ''; }
        out.checks.push({ name: nm, cover: c1, coverB: c3, gwOn, gwl: isFinite(gwl) && Math.abs(gwl) < 1e6 ? gwl : -1000 });
    }
    if (!out.checks.length) warnings.push('검토단면의 토피·지하수위를 읽지 못해 지반선에서 자동 계산합니다.');
    // 주철근 (검토 위치별 지름·개수·dc) — 3752 이후 단면만
    out.rebar = version != null && version >= 3700 ? parseRebar(d, dv) : null;
    // 설계법
    out.method = hasCString(d, LSD_TAG) ? '한계상태설계법' : '강도설계법';
    if (out.method === '한계상태설계법') warnings.push('원본은 한계상태설계법(KDS 24) 프로젝트라 설계법을 한계상태설계법으로 두었습니다. 노출등급은 EC4 로 두었고(.acu 위치 미확인), 배근·피복은 아직 읽지 않아 기본값입니다. STM 우각부 검토는 아직 ACulvert 와 다릅니다.');
    return out;
}

/**
 * 위치별 주철근 → 배근 입력 (c.rebar.settings·main, 모든 블록 같게). 단층 BOX 만.
 * 기본 개수 n0 (가장 적은 위치의 개수) → ctc = 1000/n0, 2Cycle: 1Cycle 연속 철근 + 2Cycle 조각 (2·n0 인 위치에만 놓음).
 * 이음·절단 위치는 기본값 (외측면 경간 1/3·2/3, 내측면 헌치 끝) 을 그대로 쓰고 조각마다 지름·배치만 정한다.
 */
function applyRebar(c, groups, warnings) {
    const g = sectionGeom(c, 0);
    if (g.kind !== 'BOX') { warnings.push('주철근 배근은 단층 BOX 만 가져옵니다 — 기본 배근을 썼습니다.'); return; }
    if (groups.some(gr => gr.some(r => r.used && /2층/.test(r.name)))) { warnings.push('원본은 2층 박스라 주철근 배근을 가져오지 않았습니다 (기본 배근).'); return; }
    const pts = {};   // 'member|face' → [{ s, sets, dc, prio }]
    const put = (member, face, s, f, prio) => {
        if (!f || !f.sets.length) return;
        const k = member + '|' + face;
        const arr = pts[k] || (pts[k] = []);
        const same = arr.find(x => Math.abs(x.s - s) < 1);
        if (same) { if (prio > same.prio) Object.assign(same, { sets: f.sets, dc: f.dc, prio }); return; }
        arr.push({ s, sets: f.sets, dc: f.dc, prio });
    };
    const slab = (gi, member, f1) => {
        const sp = spansOf(g, member), f2 = f1 === 'U' ? 'L' : 'U';
        (groups[gi] || []).forEach((r, k) => {
            if (!r.used) return;
            const i = Math.floor(k / 3), j = k % 3;
            if (i >= sp.length) return;
            const sv = j === 0 ? sp[i].s0 : j === 2 ? sp[i].s1 : (sp[i].s0 + sp[i].s1) / 2;
            put(member, f1, sv, r.f1, 2); put(member, f2, sv, r.f2, 1);
        });
    };
    slab(0, 'top', 'U'); slab(1, 'top', 'L'); slab(2, 'bottom', 'U'); slab(3, 'bottom', 'L');
    const wall = (gi, member, f1) => {
        const H = faceRefSpan(g, member), f2 = f1 === 'O' ? 'I' : 'O';
        const rs = groups[gi] || [];
        rs.forEach((r, k) => {
            if (!r.used) return;
            const sv = rs.length > 1 ? H * k / (rs.length - 1) : H / 2;
            put(member, f1, sv, r.f1, 2); put(member, f2, sv, r.f2, 1);
        });
    };
    wall(6, 'left', 'I'); wall(7, 'left', 'O'); wall(8, 'right', 'I'); wall(9, 'right', 'O');
    const mids = mainMembers(g).filter(m => /^mid:/.test(m.key));
    const gm = groups[13] || [];
    mids.forEach((m, w) => {
        const H = faceRefSpan(g, m.key);
        [gm[2 * w], gm[2 * w + 1]].forEach((r, j) => {
            if (!r || !r.used) return;
            put(m.key, 'L', j * H, r.f1, 2); put(m.key, 'R', j * H, r.f2, 2);
        });
    });
    const all = Object.values(pts).flat();
    if (!all.length) { warnings.push('주철근 배근을 읽지 못해 기본 배근을 썼습니다.'); return; }
    const tot = (x) => x.sets.reduce((a, [, n]) => a + n, 0);
    const n0 = Math.min(...all.map(tot));
    const odd = all.filter(x => Math.abs(tot(x) - n0) > 1e-6 && Math.abs(tot(x) - 2 * n0) > 1e-6);
    if (odd.length) warnings.push(`주철근 개수가 기본 ${n0}개·${2 * n0}개가 아닌 위치가 ${odd.length}곳 있어 가까운 값으로 두었습니다. 배근 입력에서 확인하세요.`);
    const dia = (v) => 'D' + Math.round(v);
    const settings = defaultSettings();
    settings.cycle = '2Cycle';
    settings.ctc = +(1000 / n0).toFixed(1);
    const main = { c1: { straight: { L1: {} } }, c2: { straight: { L1: {} } } };
    for (const [k, arr] of Object.entries(pts)) {
        const [member, face] = k.split('|');
        // 피복 (철근 중심까지): 인장면 기록의 dc
        const dc = (arr.find(x => x.prio === 2) || arr[0]).dc;
        if (dc > 0 && dc < 500) {
            const key = /^mid:/.test(member) ? 'midWall' : member, fk = /^mid:/.test(member) ? 'I' : face;
            if (!settings.cover[key]) settings.cover[key] = {};
            if (key !== 'midWall' || face === 'L') settings.cover[key][fk] = [dc, dc + 100, dc + 200];
        }
        const piece = (f) => {
            const cut = []; let acc = 0;
            for (let j = 0; j < f.n; j++) { acc += +f.D[j] || 0; cut.push(acc); }
            return (j) => [j === 0 ? -Infinity : cut[j - 1], j === f.n ? Infinity : cut[j]];
        };
        const near = (a, b) => {
            const inn = arr.filter(x => x.s >= a - 1 && x.s <= b + 1);
            if (inn.length) return inn;
            const mid = isFinite(a) && isFinite(b) ? (a + b) / 2 : isFinite(a) ? a : b;
            return [arr.slice().sort((x, y) => Math.abs(x.s - mid) - Math.abs(y.s - mid))[0]];
        };
        const f1 = defaultMainFace(g, member, face, 1), r1 = piece(f1);
        f1.R = f1.R.map((_, j) => dia(Math.max(...near(...r1(j)).map(x => x.sets[0][0]))));
        const f2 = defaultMainFace(g, member, face, 2), r2 = piece(f2);
        f2.place = f2.place.map((_, j) => near(...r2(j)).some(x => tot(x) > 1.5 * n0));
        f2.R = f2.R.map((_, j) => dia(Math.max(...near(...r2(j)).map(x => (x.sets[1] || x.sets[0])[0]))));
        main.c1.straight.L1[member] = { ...(main.c1.straight.L1[member] || {}), [face]: f1 };
        main.c2.straight.L1[member] = { ...(main.c2.straight.L1[member] || {}), [face]: f2 };
    }
    const nb = (c.joints || []).length - 1 || 1;
    c.rebar = { ...(c.rebar || {}), settings: {}, main: {} };
    for (let bi = 0; bi < nb; bi++) {
        c.rebar.settings[bi] = JSON.parse(JSON.stringify(settings));
        c.rebar.main[bi] = JSON.parse(JSON.stringify(main));
    }
    if (mids.length) warnings.push('중간벽 배근은 기록 두 칸(위·아래로 보고 면1 = 좌측면) 으로 읽었습니다 — 좌·우 다른 배근은 확인하지 못했습니다.');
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
        s.haunchAll = false;
        const corner = ([S, W]) => hn(S, W, S > 0 && W > 0);
        s.haunch = r.haunch.map(h => ({ UL: corner(h.UL), UR: corner(h.UR), LL: corner(h.LL), LR: corner(h.LR) }));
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
    if (r.rebar) applyRebar(c, r.rebar, r.warnings);
    else r.warnings.push('주철근 배근은 이 버전(.acu 3752 이전)에서 위치를 모릅니다 — 기본 배근을 썼습니다.');
    p.culverts = [c];
    p.design = JSON.parse(JSON.stringify(DEFAULT_DESIGN));
    const env = p.design.env;
    if (r.fck) env.fck = r.fck;
    if (r.fy) env.fy = r.fy;
    if (r.fckA) env.fckApproach = r.fckA;
    if (r.fyA) env.fyApproach = r.fyA;
    if (r.method === '한계상태설계법') env.method = '한계상태설계법';
    if (r.unitW) Object.assign(env, r.unitW);
    const cu = p.design.culvert;
    if (r.soil) {
        Object.assign(cu, { gFill: r.soil.g, gFillSub: r.soil.gSub, gBack: r.soil.g, gBackSub: r.soil.gSub, phiBack: r.soil.phi });
    }
    if (r.site) {
        if (SITE_CLASSES.some(x => x.code === r.site)) cu.site = r.site;
        else if (/^S[1-6]$/.test(r.site)) cu.siteKds = r.site;   // KDS 17 10 00 기반면 지반종류 (한계상태설계법)
    }
    if (r.nuSoil) env.nuS = r.nuSoil;
    if (r.bedrock) cu.bedrock = +(r.bedrock / 1000).toFixed(3);
    if (r.geo) {
        // 지반 정보: 층별 사용 여부·상단 EL·N (종단 변화는 무시하고 일정하게)
        const gr = defaultGround(c);
        for (const L of r.geo) {
            const t = gr.layers[L.name];
            gr.use[L.name] = L.use;
            t.el = +(L.el / 1000).toFixed(3);
            for (const sg of t.segs) { sg.el = t.el; if (L.N != null) sg.N = L.N; }
        }
        c.ground = gr;
    }
    if (env.method === '한계상태설계법') r.warnings.push('지진구역·내진등급은 아직 읽지 못합니다. 설계조건 > 내진조건에서 확인하세요 (수로암거 샘플: II 구역·II 등급, S = 0.07).');
    // ACulvert 해석 모델 (SAP2000 입력 대조): 우각부 강역 없음, 단부 휨은 절점에서, 지진하중 좌·우 양방향 (EQSWL/EQSWR)
    // 벽 중심선 바깥 하중 무시, 지진시 전 주면 선형 지반스프링 (연직·전단, 상부슬래브 포함)
    p.design.opt = { ...(p.design.opt || {}), rigid: false, eqDir: '양쪽에서 재하', edgeLoad: false, soil2dSeis: 'Spring', eqShearSpring: true, eqTopSpring: true };
    // 기반면 지반종류가 KDS 17 10 00 (S1~S6) 인 강도설계법 파일: 지진 계산도 KDS 방식 (S = Z·I, Cd, 동적 Ed) — 당진 수문#2 계산서
    if (env.method !== '한계상태설계법' && /^S[1-6]$/.test(r.site || '')) Object.assign(p.design.opt, { eqKds: true, eqKvDyn: true });
    c.secCheck = { ...(c.secCheck || {}), momentAt: '절점 (골조 교점)' };
    // ACulvert 는 연직토압 할증을 토피로 자동 계산한다
    p.design.live.vAuto = true;
    // 검토단면 토피·지하수위 (수동 입력으로 고정)
    if (r.checks && r.checks.length) {
        const ch = defaultChecks(p, c);
        ch.rows.forEach((row, i) => {
            const a = r.checks[Math.min(i, r.checks.length - 1)];
            Object.assign(row, { cover: a.cover, gwOn: a.gwOn, gwl: a.gwl, coverB: a.coverB, gwOnB: a.gwOn, gwlB: a.gwl });
            // 암거 내부 하중 (기초 지지력): ACulvert 는 내부 포장 t × γ아스팔트, 내부 수압 없음
            if (row.inner) {
                const t = row.inner.live && +row.inner.live.t > 0 ? +row.inner.live.t : 80;
                row.inner.dead = { on: true, q: +(t / 1000 * (env.gAsphalt || 22.5)).toFixed(3) };
                row.inner.water = { ...(row.inner.water || {}), on: false };
            }
        });
        ch.manualCalc = true; ch.manualBuoy = true;
        c.checks = ch;
    }
    // 종단고: .acu 의 지반 EL 은 절대 표고인데 선형 종단고는 읽지 못한다 (기본 0) → 그대로 두면 지표가 암거보다 백수십 m 위가 되어
    // 토공 상세·종단면도가 도곽을 넘는다. 지표 EL − 토피 = 암거 상단이 되도록 종단고(하부슬래브 상면)를 맞춘다. (하중·검토는 수동 토피라 영향 없음)
    try {
        const top = (r.geo || []).filter(L => L.use && isFinite(L.el)).sort((x, y) => y.el - x.el)[0];
        const cov = r.checks && r.checks.length ? +r.checks[0].cover : NaN;
        if (top && isFinite(cov) && Array.isArray(p.alignment.vip)) {
            const g = sectionGeom(c, 0);
            const el = +(top.el / 1000 - cov / 1000 - (g.Htot - g.refY) / 1000).toFixed(3);
            p.alignment.vip = p.alignment.vip.map(v => ({ ...v, el }));
            if (Array.isArray(p.alignment.groundLine)) p.alignment.groundLine = p.alignment.groundLine.map(v => ({ ...v, el: +(top.el / 1000).toFixed(3) }));
        }
    } catch { /* 종단고는 기본값 유지 */ }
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
