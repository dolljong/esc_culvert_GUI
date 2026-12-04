// view3dPanel.js - 그림창의 [3D] 단추: 현재 암거의 입력 형상을 3차원으로 겹쳐 보여 준다
// 어느 입력 화면에서든 켤 수 있고, 입력을 바꾸면 바로 다시 만든다.

import store from '../core/store.js';
import { curCulvertIndex } from '../core/model.js';
import { h } from './dom.js';
import { View3D, VIEW_PRESETS } from '../cad/view3d.js';
import { buildModel3d } from '../calc/model3d.js';

let panel = null;     // { el, view, bar, legend, unsub, sig }

export function is3dOn() { return !!panel; }

export function toggle3d(on = !panel) {
    if (on && !panel) open();
    else if (!on && panel) close();
    const b = document.querySelector('.view-tools [data-cmd="view3d"]');
    if (b) b.classList.toggle('on', !!panel);
    return !!panel;
}

function open() {
    const pane = document.getElementById('viewpane');
    const el = h('div', { class: 'view3d-host' });
    pane.appendChild(el);
    const view = new View3D(el);
    const bar = h('div', { class: 'view3d-bar' });
    const legend = h('div', { class: 'view3d-legend' });
    el.append(bar, legend);
    panel = { el, view, bar, legend, sig: '' };
    for (const [k, v] of Object.entries(VIEW_PRESETS)) {
        bar.appendChild(h('button', { title: `${v.label} 보기`, onclick: () => view.preset(k) }, v.label));
    }
    bar.appendChild(h('button', { title: '전체보기 (더블클릭)', onclick: () => view.fit() }, '⊡'));
    bar.appendChild(h('button', { title: '모서리선 켜기/끄기', onclick: () => { view.edges = !view.edges; view.render(); } }, '선'));
    bar.appendChild(h('button', { title: 'PNG 저장', onclick: () => view.toPng('3d.png') }, 'IMG'));
    panel.unsub = store.on('change', () => refresh());
    refresh(true);
}

function close() {
    if (panel.unsub) panel.unsub();
    panel.view.destroy();
    panel.el.remove();
    panel = null;
}

function refresh(first = false) {
    if (!panel) return;
    const p = store.project;
    const ci = curCulvertIndex();
    const c = p && p.culverts && p.culverts[ci];
    // 형상에 관계된 입력만 비교해 같으면 다시 만들지 않는다
    const sig = c ? JSON.stringify([ci, p.alignment, c.section, c.blockSections, c.joints, c.offset, c.type, c.approach, c.wings, c.zones]) : '';
    if (!first && sig === panel.sig) return;
    panel.sig = sig;
    let model = { parts: [], warnings: [] };
    if (c) {
        try { model = buildModel3d(p, c); } catch (e) { console.error(e); model = { parts: [], warnings: ['3D 형상을 만들지 못했습니다: ' + e.message] }; }
    } else model.warnings.push('암거가 없습니다.');
    panel.view.setModel(model, { keepView: !first });
    if (first) panel.view.fit();
    buildLegend(model, c);
}

function buildLegend(model, c) {
    const L = panel.legend;
    L.innerHTML = '';
    L.appendChild(h('div', { class: 'v3-title' }, `3D 형상${c && c.name ? ' - ' + c.name : ''}`));
    for (const part of model.parts) {
        const id = 'v3p-' + part.key;
        const cb = h('input', { type: 'checkbox', id, checked: !panel.view.hidden.has(part.key), onchange: (e) => panel.view.setPartVisible(part.key, e.target.checked) });
        L.appendChild(h('label', { for: id }, [cb, h('span', { class: 'v3-sw', style: { background: `rgb(${part.color.join(',')})` } }), part.name]));
    }
    for (const w of model.warnings || []) L.appendChild(h('div', { class: 'v3-warn' }, '· ' + w));
    L.appendChild(h('div', { class: 'v3-help' }, '끌기: 회전 · 오른쪽 끌기/Shift: 이동 · 휠: 확대'));
}
