// rcLsd.js - 철근콘크리트 단면검토 (한계상태설계법, KDS 24 14 21)
//
// 단위: mm, N, MPa (모멘트 N·mm). 암거 부재는 단위폭 b = 1000 mm 단면으로 검토한다.
// 재료(m)는 design.js lsdMaterial() 의 결과: { fck, fy, Es, fcm, fctm, fctk, n, ecu, alpha, beta }.
// 재료계수 φ = { c, s }: 극한한계상태 0.65 / 0.90, 극단상황한계상태 1.0 / 1.0.
// 식과 표기는 ACulvert 2025 한계상태 계산서(수로암거 STA577)와 같게 맞추었다.

/** 등가 응력블록 콘크리트 응력 α·φc·0.85·fck (블록 깊이 c, 합력 위치 β·c) */
const blockStress = (m, phi) => m.alpha * phi.c * 0.85 * m.fck;

/** 연성 확보 최대 중립축 깊이 c_max = (δ·εcu/0.0033 − 0.6)·d, δ = 1.0 */
export function cMaxLsd(m, d) {
    return (m.ecu / 0.0033 - 0.6) * d;
}

/**
 * 휨 (단철근 직사각형).
 * s = { b, h, d, As }, m = 재료, phi = { c, s }
 * 반환 Mr (N·mm), c, εs, εyd, As,min·As,max, 판정용 값
 */
export function flexureLsd(s, m, phi) {
    const { b, d, As } = s;
    const fc = blockStress(m, phi);
    const c = phi.s * As * m.fy / (fc * b);
    const es = c > 0 ? (d - c) / c * m.ecu : Infinity;
    const eyd = phi.s * m.fy / m.Es;
    const cMax = cMaxLsd(m, d);
    const Mr = As * phi.s * m.fy * (d - m.beta * c);
    const rho = As / (b * d);
    const rhoMin = Math.max(0.25 * Math.sqrt(m.fck) / m.fy, 1.4 / m.fy);
    const rhoMax = 0.04;
    return {
        c, cMax, es, eyd, Mr, phiMn: Mr, rho, rhoMin, rhoMax, fcBlock: fc,
        okC: c <= cMax + 1e-9, okEs: es >= eyd - 1e-12, lsd: true, phiMat: phi,
    };
}

/** 필요 철근량: β·φs²·fy²/(α·φc·0.85·fck·b)·As² − φs·fy·d·As + Mu = 0 의 작은 근 (Mu: N·mm) */
export function requiredAsLsd(s, m, phi, Mu) {
    const { b, d } = s;
    const A = m.beta * (phi.s * m.fy) ** 2 / (blockStress(m, phi) * b);
    const B = -phi.s * m.fy * d;
    const disc = B * B - 4 * A * Mu;
    if (disc < 0) return Infinity;
    return (-B - Math.sqrt(disc)) / (2 * A);
}

/**
 * 전단 (KDS 24 14 21 4.3).
 * s = { b, h, d, As }  (As: 인장철근, ρ = As/(b·d) ≤ 0.02)
 * Vu (N), Nu (N, 압축 +), opts = { Av (mm², 간격 s 당), s (mm), fvy }
 * 전단철근이 없으면 Vcd 로, 있으면 가변각 트러스(cotθ 1.0~2.5) Vsd·Vsd,max 로 판정.
 */
export function shearLsd(s, m, phi, Vu, Nu = 0, opts = {}) {
    const { b, h, d } = s;
    const k = Math.min(2, 1 + Math.sqrt(200 / d));
    const rho = Math.min(0.02, (s.As || 0) / (b * d));
    const fn = Math.min(Math.max(0, Nu) / (b * h), 0.2 * phi.c * m.fck);
    const Vcd1 = (0.85 * phi.c * k * Math.cbrt(rho * m.fck) + 0.15 * fn) * b * d;
    const VcdMin = (0.4 * phi.c * m.fctk + 0.15 * fn) * b * d;
    const Vcd = Math.max(Vcd1, VcdMin);
    const z = 0.9 * d;
    const nu = 0.6 * (1 - m.fck / 250);
    const fvy = opts.fvy || m.fy;
    let Vsd = 0, VsdMax = 0, cot = null, cotNeed = null;
    if (opts.Av && opts.s) {
        cotNeed = Vu / (phi.s * fvy * z) * opts.s / opts.Av;
        cot = Math.max(1, Math.min(2.5, cotNeed));
        Vsd = phi.s * fvy * opts.Av * z / opts.s * cot;
        VsdMax = nu * phi.c * m.fck * b * z / (cot + 1 / cot);
    }
    const needBar = Vu > Vcd;
    const Vr = needBar && opts.Av ? Math.min(Vsd, VsdMax) : Vcd;
    const rhoVMin = 0.08 * Math.sqrt(m.fck) / fvy;
    const sMax = Math.min(0.75 * d, 600);
    return {
        k, rho, fn, Vcd1, VcdMin, Vcd, z, nu, cot, cotNeed, Vsd, VsdMax, rhoVMin, sMax, needBar,
        Vr, phiVc: Vcd, phiVn: Vr, Vc: Vcd, Vs: Vsd, phi: 1, ok: Vu <= Vr + 1e-6, lsd: true,
    };
}

/**
 * 휨압축 (P-M). 단면 h, 철근 layers [{ As, d }] (d: 압축연단에서 철근 중심까지).
 * 응력블록 α·φc·0.85fck (깊이 c, 합력 β·c), 철근 응력 ≤ φs·fy, 압축철근은 블록 응력을 뺀다.
 * 모멘트는 소성중심 기준. 편심 e = Mu/Pu (≥ max(h/30, 20)) 에서 Pn, Mn 을 반복시산으로 구한다.
 * Pu (N, 압축 +), Mu (N·mm). 반환의 phiPn·phiMn 은 재료계수를 넣은 설계강도 (ACulvert 의 Pn·Mn).
 */
export function pmCheckLsd(s, m, phi, Pu, Mu) {
    const { b, h } = s;
    const layers = s.layers;
    const fcb = blockStress(m, phi);
    const fyd = phi.s * m.fy;
    // 소성중심 (압축연단 기준)
    const Cc0 = fcb * b * h;
    let num = Cc0 * h / 2, den = Cc0;
    for (const l of layers) { num += l.As * fyd * l.d; den += l.As * fyd; }
    const xp = num / den;
    const dt = Math.max(...layers.map(l => l.d));
    const at = (c) => {
        const a = Math.min(c, h);
        const Cc = fcb * a * b;
        let P = Cc, M = Cc * (xp - m.beta * a);
        let Cs = 0, Ts = 0;
        for (const l of layers) {
            const es = m.ecu * (c - l.d) / c;
            let fs = Math.max(-fyd, Math.min(fyd, es * m.Es));
            if (fs > 0 && l.d < a) fs -= fcb;
            const F = fs * l.As;
            if (F >= 0) Cs += F; else Ts -= F;
            P += F;
            M += F * (xp - l.d);
        }
        return { c, P, M, Cc, Cs, Ts };
    };
    const P0 = fcb * b * h + layers.reduce((q, l) => q + l.As * fyd, 0);
    const PnMax = 0.8 * P0;
    const cb = m.ecu / (fyd / m.Es + m.ecu) * dt;
    const bal = at(cb);
    const eMin = Math.max(h / 30, 20);
    let e = Pu > 0 ? Math.max(Math.abs(Mu / Pu), eMin) : Infinity;
    let best;
    if (!isFinite(e)) {
        // 축인장 또는 순수 휨: P = Pu 인 c
        let lo = 1e-3, hi = h * 3;
        for (let k = 0; k < 100; k++) { const mid = (lo + hi) / 2; if (at(mid).P > Pu) hi = mid; else lo = mid; }
        best = at((lo + hi) / 2);
    } else {
        let lo = 1e-3, hi = h * 20;
        const f = (c) => { const r = at(c); return r.M - e * r.P; };
        for (let k = 0; k < 120; k++) { const mid = (lo + hi) / 2; if (f(mid) > 0) lo = mid; else hi = mid; }
        best = at((lo + hi) / 2);
    }
    let Pn = best.P, Mn = best.M;
    if (Pn > PnMax) { Mn *= PnMax / Pn; Pn = PnMax; }
    const sf = Pu > 0 ? Pn / Pu : (Math.abs(Mu) > 0 ? Mn / Math.abs(Mu) : Infinity);
    return {
        xp, cb, Pb: bal.P, Mb: bal.M, eb: bal.P > 0 ? bal.M / bal.P : Infinity, e, eMin,
        c: best.c, Cc: best.Cc, Cs: best.Cs, Ts: best.Ts, Pn, Mn, PnMax, P0,
        phiPn: Pn, phiMn: Mn, phi: 1, sf, ok: sf >= 1 && Pn >= Pu - 1e-6, tensionFail: e > (bal.P > 0 ? bal.M / bal.P : 0), lsd: true,
    };
}

// 간접 균열 검토 (KDS 24 14 21 4.2.3.3) — 한계균열폭별 철근 응력 ↔ 최대 직경 / 최대 간격
const CRACK_TABLE = {
    0.4: { dia: [[160, 40], [200, 32], [240, 20], [280, 16], [320, 12], [360, 10], [400, 8], [450, 6]], s: [[160, 300], [200, 300], [240, 250], [280, 200], [320, 150], [360, 100]] },
    0.3: { dia: [[160, 32], [200, 25], [240, 16], [280, 12], [320, 10], [360, 8], [400, 6], [450, 5]], s: [[160, 300], [200, 250], [240, 200], [280, 150], [320, 100], [360, 50]] },
    0.2: { dia: [[160, 25], [200, 16], [240, 12], [280, 8], [320, 6], [360, 5], [400, 4]], s: [[160, 200], [200, 150], [240, 100], [280, 50]] },
};

/** 표에서 철근 직경 db 가 허용되는 가장 큰 응력 (표 값 중 db 이상인 직경의 응력) */
function fsByTable(rows, v) {
    let best = 0;
    for (const [fs, lim] of rows) if (lim >= v - 1e-9) best = Math.max(best, fs);
    return best;
}

export function indirectCrack(wk, db, spacing) {
    const t = CRACK_TABLE[wk] || CRACK_TABLE[0.3];
    const fsDia = fsByTable(t.dia, db);
    const fsS = fsByTable(t.s, spacing);
    return { fsDia, fsS, fsMax: Math.max(fsDia, fsS) };
}

/** 단철근 균열단면 중립축 x, 응력 (M: N·mm) */
export function crackedStress(s, n, M) {
    const { b, d, As } = s;
    const nA = n * As / b;
    const x = -nA + nA * Math.sqrt(1 + 2 * b * d / (n * As));
    const k = x / d;
    const fc = 2 * Math.abs(M) / ((1 - k / 3) * b * x * d);
    const fs = Math.abs(M) / (As * (1 - k / 3) * d);
    return { x, k, fc, fs };
}

/** 비균열 환산단면 (단철근) 응력 */
export function uncrackedStress(s, n, M) {
    const { b, h, d, As } = s;
    const c = (b * h * h / 2 + (n - 1) * As * d) / (b * h + (n - 1) * As);
    const I = b * h ** 3 / 12 + b * h * (c - h / 2) ** 2 + (n - 1) * As * (d - c) ** 2;
    return { c, I, fc: Math.abs(M) * c / I, fs: n * Math.abs(M) * (d - c) / I };
}

/**
 * 사용성 (KDS 24 14 21 4.2.3).
 * s = { b, h, d, As, db (철근 지름 mm), spacing (mm) }
 * M1: 사용한계상태Ⅰ 모멘트 (균열 판정·응력 한계), M5: 사용한계상태Ⅴ 모멘트 (균열 검토), N·mm. Nu: 사용 축력 (N, 압축 +)
 * opts.wk: 한계균열폭 (설계등급 E → 0.3 mm)
 */
export function serviceLsd(s, m, M1, M5 = M1, Nu = 0, opts = {}) {
    const { b, h, d, As } = s;
    const n = m.n;
    const wk = opts.wk || 0.3;
    const ft = Math.abs(M1) / (b * h * h / 6);
    const cracked = ft >= m.fctk - 1e-9;
    const fcLim1 = 0.6 * m.fck, fcLim5 = 0.45 * m.fck, fsLim = 0.8 * m.fy;
    let st1, st5, xCr;
    const cr1 = crackedStress(s, n, M1);
    xCr = cr1.x;
    if (cracked) { st1 = cr1; st5 = crackedStress(s, n, M5); } else { st1 = uncrackedStress(s, n, M1); st5 = uncrackedStress(s, n, M5); }
    const okFc = st1.fc <= fcLim1 + 1e-9 && st5.fc <= fcLim5 + 1e-9;
    const okFs = st1.fs <= fsLim + 1e-9;
    let minAs = null, ind = null;
    if (cracked) {
        const Act = Math.min(2.5 * (h - d), (h - xCr) / 3, h / 2) * b;
        const kk = h <= 300 ? 1 : h >= 800 ? 0.65 : 0.65 + 0.35 * (800 - h) / 500;
        const fn = Math.max(0, Nu) / (b * h);
        const hp = Math.min(h, 1000), k1 = 1.5;
        const kc = Math.min(1, Math.max(0, 0.4 * (1 - fn / (k1 * (h / hp) * m.fctm))));
        const AsMin = kc * kk * Act * m.fctm / m.fy;
        minAs = { Act, k: kk, kc, fn, AsMin, ok: As >= AsMin - 1e-6 };
        ind = { ...indirectCrack(wk, s.db, s.spacing), fs: st5.fs, db: s.db, spacing: s.spacing };
        ind.ok = ind.fsMax >= ind.fs - 1e-9;
    }
    const ok = okFc && okFs && (!minAs || minAs.ok) && (!ind || ind.ok);
    return {
        method: '한계상태', n, ft, fctk: m.fctk, cracked, st1, st5, xCr, fcLim1, fcLim5, fsLim, okFc, okFs, minAs, ind, wk, ok,
        fs: st5.fs, x: cracked ? st1.x : st1.c, s: s.spacing, lsd: true,
    };
}
