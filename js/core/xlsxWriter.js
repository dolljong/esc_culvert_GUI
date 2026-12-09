// xlsxWriter.js — 의존성 없는 최소 .xlsx (Office Open XML) 작성기
//
// buildXlsx({ title, sheets }) → Uint8Array (ZIP, 무압축 stored)
//   sheet = { name, cols: [폭(문자)], rows: [row], images: [{ png: Uint8Array, row, col, w, h (px) }],
//             links: [{ ref: 'B3', sheet: '대상 시트명', text }], landscape }
//   row   = [cell] | { height, cells: [cell] }
//   cell  = null | string | number | { v, f: 수식(A1 꼴, '=' 없이 — v 는 계산된 값), s: 스타일 이름, col: 1부터 열 번호(생략시 다음 열), across: 병합 열 수 }
// 스타일 이름: STYLE_NAMES 참조 (td, th, num, ok, ng, h1, h2, h3, eq, okText, ngText, note, cover, coverSub, link)

const enc = new TextEncoder();
const xe = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

// ── ZIP (stored) ─────────────────────────────────────────────────────
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

export function zipStore(files) {
    const parts = [], central = [];
    let off = 0;
    for (const f of files) {
        const name = enc.encode(f.name);
        const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
        const crc = crc32(data);
        const h = new DataView(new ArrayBuffer(30));
        h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
        h.setUint16(10, 0, true); h.setUint16(12, 0x21, true); h.setUint32(14, crc, true);
        h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
        parts.push(new Uint8Array(h.buffer), name, data);
        const c = new DataView(new ArrayBuffer(46));
        c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
        c.setUint16(12, 0, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
        c.setUint16(28, name.length, true); c.setUint32(42, off, true);
        central.push(new Uint8Array(c.buffer), name);
        off += 30 + name.length + data.length;
    }
    const csize = central.reduce((s, a) => s + a.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, csize, true); e.setUint32(16, off, true);
    const all = [...parts, ...central, new Uint8Array(e.buffer)];
    const out = new Uint8Array(all.reduce((s, a) => s + a.length, 0));
    let p = 0;
    for (const a of all) { out.set(a, p); p += a.length; }
    return out;
}

// ── 스타일 ───────────────────────────────────────────────────────────
// fonts: 0 기본, 1 h1, 2 h2, 3 h3, 4 eq(Times), 5 ok, 6 ng, 7 note, 8 표 9pt, 9 표 굵게, 10 표 ok, 11 표 ng, 12 표지, 13 표지 부제, 14 링크
const F = '<name val="맑은 고딕"/><charset val="129"/>';
const FONTS = [
    `<font><sz val="10"/>${F}</font>`, `<font><b/><sz val="14"/>${F}</font>`, `<font><b/><sz val="11"/><color rgb="FF1F3F7F"/>${F}</font>`,
    `<font><b/><sz val="10"/>${F}</font>`, '<font><sz val="10"/><name val="Times New Roman"/></font>',
    `<font><b/><sz val="10"/><color rgb="FF007700"/>${F}</font>`, `<font><b/><sz val="10"/><color rgb="FFCC0000"/>${F}</font>`,
    `<font><sz val="9"/><color rgb="FF555555"/>${F}</font>`, `<font><sz val="9"/>${F}</font>`, `<font><b/><sz val="9"/>${F}</font>`,
    `<font><b/><sz val="9"/><color rgb="FF007700"/>${F}</font>`, `<font><b/><sz val="9"/><color rgb="FFCC0000"/>${F}</font>`,
    `<font><b/><sz val="24"/>${F}</font>`, `<font><sz val="14"/>${F}</font>`, `<font><u/><sz val="10"/><color rgb="FF0563C1"/>${F}</font>`,
];
// [이름, font, fill(0 없음/2 머리), border(0/1), 가로정렬]
const XF = [
    ['Default', 0, 0, 0, ''], ['h1', 1, 0, 0, ''], ['h2', 2, 0, 0, ''], ['h3', 3, 0, 0, ''], ['eq', 4, 0, 0, ''],
    ['okText', 5, 0, 0, ''], ['ngText', 6, 0, 0, ''], ['note', 7, 0, 0, ''], ['th', 9, 2, 1, 'center'], ['td', 8, 0, 1, ''],
    ['num', 8, 0, 1, 'right'], ['ok', 10, 0, 1, 'center'], ['ng', 11, 0, 1, 'center'], ['cover', 12, 0, 0, 'center'],
    ['coverSub', 13, 0, 0, 'center'], ['link', 14, 0, 0, ''],
    // 수량산출서: 소수 3자리 수량, 계 행, 공종 이름
    ['qnum', 8, 0, 1, 'right', 164], ['qsum', 9, 2, 1, 'center'], ['qsumnum', 9, 2, 1, 'right', 164], ['grp', 9, 0, 1, ''], ['tdc', 8, 0, 1, 'center'],
];
export const STYLE_NAMES = XF.map(x => x[0]);
const XFI = Object.fromEntries(XF.map((x, i) => [x[0], i]));

function stylesXml() {
    const xfs = XF.map(([, f, fill, b, al, nf]) => `<xf numFmtId="${nf || 0}"${nf ? ' applyNumberFormat="1"' : ''} fontId="${f}" fillId="${fill}" borderId="${b}" xfId="0"${f ? ' applyFont="1"' : ''}${fill ? ' applyFill="1"' : ''}${b ? ' applyBorder="1"' : ''} applyAlignment="1"><alignment vertical="center"${al ? ` horizontal="${al}"` : ''}${al === 'center' && b && f !== 8 ? ' wrapText="1"' : ''}/></xf>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.000"/></numFmts><fonts count="${FONTS.length}">${FONTS.join('')}</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF7"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color auto="1"/></left><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${XF.length}">${xfs}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

const colName = (n) => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
export const cellRef = (r, c) => `${colName(c)}${r + 1}`;   // 0부터
const qName = (n) => `'${String(n).replace(/'/g, "''")}'`;

function sheetXml(sh, drawingRel) {
    const rowsXml = [], merges = [];
    sh.rows.forEach((row, ri) => {
        const cells = Array.isArray(row) ? row : (row && row.cells) || [];
        const ht = !Array.isArray(row) && row && row.height ? ` ht="${row.height}" customHeight="1"` : '';
        let ci = 0;
        const cx = [];
        for (const c0 of cells) {
            const c = c0 == null ? null : typeof c0 === 'object' ? c0 : { v: c0 };
            if (c && c.col) ci = c.col - 1;
            if (c && c.v != null && c.v !== '') {
                const s = XFI[c.s || (typeof c.v === 'number' ? 'num' : 'Default')] ?? 0;
                const r = cellRef(ri, ci);
                if (c.f) cx.push(`<c r="${r}" s="${s}"><f>${xe(c.f)}</f>${typeof c.v === 'number' && isFinite(c.v) ? `<v>${c.v}</v>` : ''}</c>`);
                else cx.push(typeof c.v === 'number' && isFinite(c.v) ? `<c r="${r}" s="${s}"><v>${c.v}</v></c>` : `<c r="${r}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xe(c.v)}</t></is></c>`);
                if (c.across > 0) merges.push(`${r}:${cellRef(ri, ci + c.across)}`);
            } else if (c && c.s) cx.push(`<c r="${cellRef(ri, ci)}" s="${XFI[c.s] ?? 0}"/>`);
            ci += 1 + (c && c.across > 0 ? c.across : 0);
        }
        if (cx.length || ht) rowsXml.push(`<row r="${ri + 1}"${ht}>${cx.join('')}</row>`);
    });
    const cols = (sh.cols || []).length ? `<cols>${sh.cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
    const links = (sh.links || []).length ? `<hyperlinks>${sh.links.map(l => `<hyperlink ref="${l.ref}" location="${xe(qName(l.sheet))}!A1" display="${xe(l.text || l.sheet)}"/>`).join('')}</hyperlinks>` : '';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${rowsXml.join('')}</sheetData>${merges.length ? `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}${links}<pageMargins left="0.6" right="0.4" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${sh.landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>${drawingRel ? `<drawing r:id="${drawingRel}"/>` : ''}</worksheet>`;
}

const EMU = 9525;   // px → EMU
function drawingXml(images, ids) {
    const pics = images.map((im, k) => `<xdr:oneCellAnchor><xdr:from><xdr:col>${im.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${im.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${Math.round(im.w * EMU)}" cy="${Math.round(im.h * EMU)}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${k + 2}" name="그림 ${k + 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${k + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(im.w * EMU)}" cy="${Math.round(im.h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`).join('');
    const rels = images.map((im, k) => `<Relationship Id="rId${k + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${ids[k]}.png"/>`).join('');
    return {
        xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${pics}</xdr:wsDr>`,
        rels: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
    };
}

/** 시트 이름 정리 (31자, 금지문자, 중복) */
export function uniqueSheetName(s, used) {
    let n = String(s).replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').slice(0, 31).trim() || 'Sheet';
    const base = n;
    let k = 2;
    while (used.has(n.toLowerCase())) n = (base.slice(0, 27) + ' (' + k++ + ')').slice(0, 31);
    used.add(n.toLowerCase());
    return n;
}

export function buildXlsx({ title = '', sheets }) {
    const files = [];
    const ct = ['<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>', '<Default Extension="xml" ContentType="application/xml"/>', '<Default Extension="png" ContentType="image/png"/>',
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'];
    const wbRels = [], sheetEls = [];
    let img = 0, drw = 0;
    sheets.forEach((sh, i) => {
        const n = i + 1;
        let dr = null;
        if ((sh.images || []).length) {
            drw++;
            const ids = sh.images.map(im => { img++; files.push({ name: `xl/media/image${img}.png`, data: im.png }); return img; });
            const d = drawingXml(sh.images, ids);
            files.push({ name: `xl/drawings/drawing${drw}.xml`, data: d.xml }, { name: `xl/drawings/_rels/drawing${drw}.xml.rels`, data: d.rels });
            files.push({ name: `xl/worksheets/_rels/sheet${n}.xml.rels`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${drw}.xml"/></Relationships>` });
            ct.push(`<Override PartName="/xl/drawings/drawing${drw}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
            dr = 'rId1';
        }
        files.push({ name: `xl/worksheets/sheet${n}.xml`, data: sheetXml(sh, dr) });
        ct.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
        wbRels.push(`<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n}.xml"/>`);
        sheetEls.push(`<sheet name="${xe(sh.name)}" sheetId="${n}" r:id="rId${n}"/>`);
    });
    wbRels.push(`<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`);
    files.unshift(
        { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${ct.join('')}</Types>` },
        { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
        { name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xe(title)}</dc:title></cp:coreProperties>` },
        { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetEls.join('')}</sheets></workbook>` },
        { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRels.join('')}</Relationships>` },
        { name: 'xl/styles.xml', data: stylesXml() },
    );
    return zipStore(files);
}
