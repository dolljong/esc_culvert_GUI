// view3d.js - 의존성 없는 캔버스 3D 보기 (정사영, 면 깊이 정렬 + 음영)
//
// 조작: 왼쪽 끌기 = 회전, 오른쪽/가운데 끌기 또는 Shift+왼쪽 = 이동, 휠 = 확대/축소(커서 기준), 더블클릭 = 전체보기
// model: { parts: [{ key, name, color:[r,g,b], faces:[{ pts:[[x,y,z]...], holes? }] }] }

const DEG = Math.PI / 180;

export const VIEW_PRESETS = {
    iso: { az: -35, el: 28, label: '등각' },
    top: { az: 0, el: 89.9, label: '평면' },
    front: { az: 0, el: 0, label: '정면' },
    side: { az: 90, el: 0, label: '측면' },
};

export class View3D {
    constructor(host, opts = {}) {
        this.host = host;
        this.canvas = document.createElement('canvas');
        this.canvas.className = 'view3d-canvas';
        host.appendChild(this.canvas);
        this.g = this.canvas.getContext('2d');
        this.model = null;
        this.hidden = new Set();
        this.az = VIEW_PRESETS.iso.az; this.el = VIEW_PRESETS.iso.el;
        this.target = [0, 0, 0];
        this.scale = 0.01;              // px / mm
        this.edges = true;
        this.bg = opts.bg || '#1b1e22';
        this._bind();
        this._ro = new ResizeObserver(() => this.render());
        this._ro.observe(host);
    }

    destroy() {
        this._ro.disconnect();
        window.removeEventListener('mousemove', this._mm);
        window.removeEventListener('mouseup', this._mu);
        this.canvas.remove();
    }

    setModel(model, { keepView = true } = {}) {
        const first = !this.model;
        this.model = model;
        this._bounds = null;
        if (first || !keepView) this.fit(); else this.render();
    }

    setPartVisible(key, on) { if (on) this.hidden.delete(key); else this.hidden.add(key); this.render(); }

    preset(name) {
        const v = VIEW_PRESETS[name];
        if (!v) return;
        this.az = v.az; this.el = v.el;
        this.fit();
    }

    // ── 투영 ──
    _axes() {
        const a = this.az * DEG, e = this.el * DEG;
        const ce = Math.cos(e), se = Math.sin(e), ca = Math.cos(a), sa = Math.sin(a);
        const E = [sa * ce, -ca * ce, se];           // 대상 → 눈
        const R = [ca, sa, 0];
        const U = [-se * sa, se * ca, ce];
        return { E, R, U };
    }

    _visibleParts() { return ((this.model && this.model.parts) || []).filter(p => !this.hidden.has(p.key)); }

    /** 모든 꼭짓점 범위 → 중심, 크기 */
    _boundsOf() {
        let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const p of this._visibleParts()) for (const f of p.faces) for (const q of f.pts) for (let k = 0; k < 3; k++) { if (q[k] < lo[k]) lo[k] = q[k]; if (q[k] > hi[k]) hi[k] = q[k]; }
        if (!isFinite(lo[0])) return null;
        return { lo, hi, c: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] };
    }

    fit() {
        const b = this._boundsOf();
        const { w, h } = this._size();
        if (!b || !w || !h) { this.render(); return; }
        this.target = b.c;
        const { R, U } = this._axes();
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const X of [b.lo[0], b.hi[0]]) for (const Y of [b.lo[1], b.hi[1]]) for (const Z of [b.lo[2], b.hi[2]]) {
            const d = [X - b.c[0], Y - b.c[1], Z - b.c[2]];
            const sx = d[0] * R[0] + d[1] * R[1] + d[2] * R[2], sy = d[0] * U[0] + d[1] * U[1] + d[2] * U[2];
            x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
        }
        this.scale = 0.9 * Math.min(w / Math.max(1, x1 - x0), h / Math.max(1, y1 - y0));
        this.render();
    }

    zoom(f, cx, cy) {
        const { w, h } = this._size();
        if (cx == null) { cx = w / 2; cy = h / 2; }
        // 커서 아래 점이 그대로 있도록 대상점 이동
        const { R, U } = this._axes();
        const dx = (cx - w / 2) / this.scale, dy = -(cy - h / 2) / this.scale;
        const ns = this.scale * f;
        const ndx = (cx - w / 2) / ns, ndy = -(cy - h / 2) / ns;
        for (let k = 0; k < 3; k++) this.target[k] += (dx - ndx) * R[k] + (dy - ndy) * U[k];
        this.scale = ns;
        this.render();
    }

    _size() {
        const r = this.host.getBoundingClientRect();
        return { w: Math.max(0, Math.floor(r.width)), h: Math.max(0, Math.floor(r.height)) };
    }

    render() {
        const { w, h } = this._size();
        const dpr = window.devicePixelRatio || 1;
        if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
            this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
            this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
        }
        const g = this.g;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = this.bg; g.fillRect(0, 0, w, h);
        if (!this.model) return;
        const { E, R, U } = this._axes();
        const T = this.target, s = this.scale, cx = w / 2, cy = h / 2;
        const proj = (q) => {
            const d0 = q[0] - T[0], d1 = q[1] - T[1], d2 = q[2] - T[2];
            return [cx + (d0 * R[0] + d1 * R[1] + d2 * R[2]) * s, cy - (d0 * U[0] + d1 * U[1] + d2 * U[2]) * s, d0 * E[0] + d1 * E[1] + d2 * E[2]];
        };
        // 빛: 눈 쪽 왼쪽 위에서
        const L = norm([E[0] * 0.6 - R[0] * 0.4 + U[0] * 0.7, E[1] * 0.6 - R[1] * 0.4 + U[1] * 0.7, E[2] * 0.6 - R[2] * 0.4 + U[2] * 0.7]);
        const list = [];
        for (const p of this._visibleParts()) {
            for (const f of p.faces) {
                // 뒷면 제거 (닫힌 입체: 바깥 법선이 눈 반대쪽이면 안 보인다)
                if (f.n && f.n[0] * E[0] + f.n[1] * E[1] + f.n[2] * E[2] < -1e-9) continue;
                const P = f.pts.map(proj);
                let z = 0;
                for (const q of P) z += q[2];
                z /= P.length;
                const n = f.n || newell(f.pts);
                const lit = 0.38 + 0.62 * Math.abs(n[0] * L[0] + n[1] * L[1] + n[2] * L[2]);
                list.push({ P, H: f.holes ? f.holes.map(hl => hl.map(proj)) : null, z, col: p.color, lit, edges: f.edges, holeEdges: f.holeEdges });
            }
        }
        list.sort((a, b) => a.z - b.z);
        g.lineJoin = 'round';
        g.lineWidth = 0.6;
        for (const f of list) {
            g.beginPath();
            pathOf(g, f.P);
            if (f.H) for (const hl of f.H) pathOf(g, hl);
            const c = f.col, k = f.lit;
            g.fillStyle = `rgb(${Math.round(c[0] * k)},${Math.round(c[1] * k)},${Math.round(c[2] * k)})`;
            g.fill('evenodd');
            // 이웃 면 사이 안티앨리어싱 틈 메우기
            if (!f.H || !f.H.length) { g.strokeStyle = g.fillStyle; g.lineWidth = 0.8; g.stroke(); }
            g.lineWidth = 0.6;
            if (this.edges) {
                g.strokeStyle = 'rgba(20,24,28,0.6)';
                if (f.edges || f.holeEdges) {
                    g.beginPath();
                    const seg = (P, E) => {
                        for (let i = 0; i < P.length; i++) {
                            if (E && !E[i]) continue;
                            const a = P[i], b = P[(i + 1) % P.length];
                            g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]);
                        }
                    };
                    seg(f.P, f.edges);
                    if (f.H) f.H.forEach((hl, k) => seg(hl, f.holeEdges && f.holeEdges[k]));
                    g.stroke();
                } else g.stroke();
            }
        }
        this._drawAxes(g, w, h, R, U);
    }

    /** 왼쪽 아래 좌표축 표시 (X 동, Y 북, Z 위) */
    _drawAxes(g, w, h, R, U) {
        const o = [34, h - 30], L = 22;
        const ax = [['X', [1, 0, 0], '#e66'], ['Y', [0, 1, 0], '#6d6'], ['Z', [0, 0, 1], '#69f']];
        g.font = '11px sans-serif';
        for (const [t, v, col] of ax) {
            const x = o[0] + (v[0] * R[0] + v[1] * R[1] + v[2] * R[2]) * L, y = o[1] - (v[0] * U[0] + v[1] * U[1] + v[2] * U[2]) * L;
            g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(o[0], o[1]); g.lineTo(x, y); g.stroke();
            g.fillStyle = col; g.fillText(t, x + 2, y - 2);
        }
    }

    _bind() {
        const cv = this.canvas;
        let drag = null;
        cv.addEventListener('contextmenu', (e) => e.preventDefault());
        cv.addEventListener('mousedown', (e) => {
            drag = { x: e.clientX, y: e.clientY, pan: e.button !== 0 || e.shiftKey };
            e.preventDefault();
        });
        window.addEventListener('mousemove', this._mm = (e) => {
            if (!drag) return;
            const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
            drag.x = e.clientX; drag.y = e.clientY;
            if (drag.pan) {
                const { R, U } = this._axes();
                for (let k = 0; k < 3; k++) this.target[k] += (-dx * R[k] + dy * U[k]) / this.scale;
            } else {
                this.az -= dx * 0.4;
                this.el = Math.max(-89.9, Math.min(89.9, this.el + dy * 0.4));
            }
            this.render();
        });
        window.addEventListener('mouseup', this._mu = () => { drag = null; });
        cv.addEventListener('wheel', (e) => {
            e.preventDefault();
            const r = cv.getBoundingClientRect();
            this.zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top);
        }, { passive: false });
        cv.addEventListener('dblclick', () => this.fit());
    }

    /** 현재 화면 PNG */
    toPng(name = 'view3d.png') {
        this.canvas.toBlob(b => {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(b);
            a.download = name;
            a.click();
        });
    }
}

function pathOf(g, P) {
    g.moveTo(P[0][0], P[0][1]);
    for (let i = 1; i < P.length; i++) g.lineTo(P[i][0], P[i][1]);
    g.closePath();
}

function norm(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }

/** 다각형 법선 (Newell) */
function newell(pts) {
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        x += (a[1] - b[1]) * (a[2] + b[2]);
        y += (a[2] - b[2]) * (a[0] + b[0]);
        z += (a[0] - b[0]) * (a[1] + b[1]);
    }
    return norm([x, y, z]);
}
