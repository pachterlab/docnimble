/* Docnimble's merge: someone else's edits to the document (an agent in the terminal, a co-author in Word), shown on
 * the page as suggestions to accept or reject.
 *
 * suggest(page, base, theirs, author) takes three drawings of the document (DNLatex.render): the page as it is now
 * (mine), the version their edits started from (base) and their version (theirs). It finds what they changed
 * (base to theirs), finds the same places on the page, and marks them there: their new words as <ins class="dn-added">
 * and the words they took out as <del class="dn-deleted">, by `author`, which the page saves as the changes
 * package's \added and \deleted. Edits made on the page since the base stay as they are. Paragraphs, headings,
 * list items, table cells and captions are merged word by word; maths, figures and other blocks they changed are
 * replaced whole (`direct`), or left alone when `opts.whole` is false.
 *
 * Runs in the app's page and under Node for the tests.
 */
(function (root) {
'use strict';

const R = root.DNRedline || (typeof require === 'function' ? require('./redline.js') : null);
const WORD = /\s+|[\p{L}\p{N}\p{M}]+(?:['’][\p{L}]+)*|[^\s\p{L}\p{N}\p{M}]/gu;
const FMT = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', S: 's', STRIKE: 's', SUP: 'sup', SUB: 'sub', CODE: 'code' };
const SIMILAR = 0.3;

function norm(s) {
    return s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/ /g, ' ');
}

/** Maths as a key: its LaTeX without delimiters or spaces. */
function mathKey(tex) {
    return (tex || '').replace(/^\$\$?|\$\$?$/g, '').replace(/^\\[([]|\\[)\]]$/g, '').replace(/\s+/g, '');
}

function isAtom(el) {
    if (!el.dataset) return true;
    return el.dataset.tex !== undefined || el.contentEditable === 'false' || el.getAttribute('contenteditable') === 'false' ||
        el.tagName === 'IMG' || el.classList.contains('dn-atom');
}

function atomKind(el) {
    if (!el.dataset) return 'x';
    if (el.classList.contains('dn-inline-math') || el.dataset.kind === 'math') return 'math';
    return el.dataset.kind || 'x';
}

function atomKey(el) {
    const k = atomKind(el);
    if (k === 'math') return 'm' + mathKey(el.dataset.tex);
    if (k === 'cmt') return 'c' + norm(el.dataset.comment || '');
    if (k === 'footnote') {
        const body = el.querySelector('.dn-footnote-text');
        return 'f' + norm(body ? body.textContent : el.textContent).replace(/\s+/g, ' ').trim();
    }
    if (k === 'label') return 'l' + (el.dataset.key || '');
    if (k === 'graphics') { const i = el.querySelector('img'); return 'g' + (i ? i.dataset.path || i.getAttribute('src') : ''); }
    return 'a' + norm(el.textContent).replace(/\s+/g, ' ').trim();
}

/** The formatting a word has, as a key: bold, italic, ... (the same for \textit and \emph, as Word has one italic). */
function fmtOf(el) {
    const f = FMT[el.tagName];
    if (f) return f;
    if (el.classList && el.classList.contains('dn-sc')) return 'sc';
    return '';
}

/** A block's words and atoms in order, as the page reads with its suggestions accepted: {node, s, e, key, text} or
 *  {el, key, kind}. opts.carve: texts that are atoms on the other side (a reference's "2"), taken as atoms here;
 *  opts.labels: count \labels (they don't survive a trip through Word). */
function tokens(unit, opts) {
    opts = opts || {};
    const out = [];
    const carve = opts.carve || [];
    (function walk(n, fmt) {
        for (const c of Array.from(n.childNodes)) {
            if (c.nodeType === 3) {
                const data = norm(c.data);
                // the stretches of the text that are atoms elsewhere, then the words of the rest
                const cuts = [];
                for (const t of carve) {
                    let at = 0;
                    for (;;) {
                        const i = data.indexOf(t, at);
                        if (i < 0) break;
                        const bounded = (i === 0 || !/[\p{L}\p{N}]/u.test(data[i - 1])) && (i + t.length >= data.length || !/[\p{L}\p{N}]/u.test(data[i + t.length]));
                        if (bounded && !cuts.some(x => i < x[1] && i + t.length > x[0])) cuts.push([i, i + t.length]);
                        at = i + t.length;
                    }
                }
                cuts.sort((a, b) => a[0] - b[0]);
                let pos = 0;
                const words = (from, to) => {
                    WORD.lastIndex = from;
                    let m;
                    while ((m = WORD.exec(data)) && m.index < to) {
                        if (/^\s/.test(m[0])) continue;
                        const e = Math.min(m.index + m[0].length, to);
                        out.push({ node: c, s: m.index, e, text: data.slice(m.index, e), key: 'w' + data.slice(m.index, e) + '|' + fmt });
                    }
                };
                for (const [s, e] of cuts) {
                    words(pos, s);
                    out.push({ node: c, s, e, text: data.slice(s, e), carved: true, key: 'a' + data.slice(s, e) + '|' + fmt });
                    pos = e;
                }
                words(pos, data.length);
            } else if (c.nodeType === 1) {
                if (c.classList && c.classList.contains('dn-chrome')) continue;
                if (c.tagName === 'UL' || c.tagName === 'OL') continue;
                if (c.tagName === 'DEL' && c.classList.contains('dn-deleted')) continue;
                if (c.classList && c.classList.contains('dn-replaced')) {
                    const ins = c.querySelector(':scope > ins');
                    if (ins) walk(ins, fmt);
                    continue;
                }
                if (isAtom(c)) {
                    const kind = atomKind(c);
                    if (kind === 'comment' || (kind === 'label' && !opts.labels)) continue;
                    out.push({ el: c, kind, key: atomKey(c) + '|' + fmt });
                    continue;
                }
                const f = fmtOf(c);
                walk(c, f ? fmt + '/' + f : fmt);
            }
        }
    })(unit, '');
    return out;
}

function textKey(unit, opts) {
    const g = /^H/.test(unit.tagName) ? 'H' : unit.tagName;
    if (isText(unit)) {
        return g + '|' + tokens(unit, opts).map(t => t.el ? atomKey(t.el) : t.text).join(' ')
            // a heading's number, when Word wrote it into the text
            .replace(/^H\|(\d+|[A-Z])( \. \d+)* /, 'H|');
    }
    if (unit.dataset && unit.dataset.kind === 'math') return 'M|' + mathKey(unit.dataset.tex);
    if (unit.tagName === 'FIGURE' || unit.classList.contains('dn-float')) {
        const cap = unit.querySelector('.dn-caption-body');
        return 'F|' + (cap ? norm(cap.textContent).replace(/\s+/g, ' ').trim() : '');
    }
    return unit.tagName + '|' + norm(unit.textContent).replace(/\s+/g, ' ').trim();
}

function isText(el) { return /^(P|LI|H[1-6]|TD|TH)$/.test(el.tagName) || el.classList.contains('dn-caption-body'); }

function similarity(a, b) {
    const x = new Set(a.split(' ')), y = new Set(b.split(' '));
    let both = 0;
    for (const k of x) if (y.has(k)) both++;
    return both / Math.max(1, x.size + y.size - both);
}

/** The runs of edits: {dels: [i], adds: [j], prevA, prevB} (the indices of the last unchanged pair before). */
function hunks(ops) {
    const out = [];
    let cur = null, prevA = -1, prevB = -1;
    for (const [op, i, j] of ops) {
        if (op === '=') { cur = null; prevA = i; prevB = j; continue; }
        if (!cur) { cur = { dels: [], adds: [], prevA, prevB }; out.push(cur); }
        if (op === '-') cur.dels.push(i); else cur.adds.push(j);
    }
    return out;
}

function mark(d, tag, author) {
    const el = d.createElement(tag);
    el.className = tag === 'ins' ? 'dn-added' : 'dn-deleted';
    if (author.id) el.dataset.id = author.id;
    if (author.name) el.dataset.author = author.name;
    return el;
}

function wrapText(node, s, e, el) {
    const mid = node.splitText(s);
    mid.splitText(e - s);
    mid.parentNode.insertBefore(el, mid);
    el.appendChild(mid);
    return el;
}

/** Drawn elements copied from another drawing: they are new blocks here, with no source of their own. */
function strip(el) {
    for (const e of [el].concat(Array.from(el.querySelectorAll ? el.querySelectorAll('[data-b]') : []))) {
        if (!e.dataset) continue;
        delete e.dataset.b; delete e.dataset.from; delete e.dataset.to; delete e.dataset.file;
    }
    return el;
}

/** A copy of their token inside copies of the formatting around it (up to their block). */
function dressed(t, unit, text, d) {
    let inner = t.el ? strip(t.el.cloneNode(true)) : d.createTextNode(text);
    for (let p = (t.el || t.node).parentNode; p && p !== unit; p = p.parentNode) {
        if (p.classList && (p.classList.contains('dn-added') || p.classList.contains('dn-highlight'))) continue;
        const c = strip(p.cloneNode(false));
        c.appendChild(inner);
        inner = c;
    }
    return inner;
}

/** The text of a block before a token, and after it. */
function textBefore(t, unit) {
    const r = unit.ownerDocument.createRange();
    r.setStart(unit, 0);
    if (t.el) r.setEndBefore(t.el); else r.setEnd(t.node, t.s);
    return r.toString();
}
function textAfter(t, unit) {
    const r = unit.ownerDocument.createRange();
    if (t.el) r.setStartAfter(t.el); else r.setStart(t.node, t.e);
    r.setEnd(unit, unit.childNodes.length);
    return r.toString();
}

function spaceBetween(t, before, unit) {
    if (t.node && before.node === t.node) return /\s/.test(t.node.data.slice(before.e, t.s));
    return /\s$/.test(textBefore(t, unit)) && textBefore(t, unit).length > textBefore(before, unit).length;
}

/** Mark their edits of one block (tu) on mine (mu), word by word. Returns how many places changed. */
function suggestText(mu, tu, author, opts) {
    const d = mu.ownerDocument;
    const tm = tokens(mu, opts);
    // the texts of my atoms (references, citations) as atoms in theirs too, when they are only text there
    const carve = Array.from(new Set(tm.filter(t => t.el && t.kind !== 'math' && t.kind !== 'cmt' && t.kind !== 'footnote')
        .map(t => norm(t.el.textContent).trim()).filter(x => x)))
        .sort((a, b) => b.length - a.length);
    const tt = tokens(tu, Object.assign({}, opts, { carve }));
    const atomsByText = new Map(tm.filter(t => t.el).map(t => [norm(t.el.textContent).trim(), t.el]));
    const comments = new Set(Array.from(mu.querySelectorAll('[data-comment]')).map(e => norm(e.dataset.comment)));
    const hs = hunks(R.diff(tm.map(t => t.key), tt.map(t => t.key)));
    let changed = 0;
    for (let h = hs.length - 1; h >= 0; h--) {
        const { dels, prevA } = hs[h];
        let adds = hs[h].adds;
        // comments: theirs that are new go in as they are; mine are never taken out
        const newComments = adds.filter(j => tt[j].kind === 'cmt' && !comments.has(norm(tt[j].el.dataset.comment || '')));
        adds = adds.filter(j => tt[j].kind !== 'cmt');
        const gone = dels.filter(i => tm[i].kind !== 'cmt');
        if (!adds.length && !gone.length && !newComments.length) continue;
        changed++;
        // what they took out: struck through where it is (or dropped, when it was a suggestion of theirs already)
        let last = null, firstDel = null;
        for (let k = gone.length - 1; k >= 0;) {
            const t = tm[gone[k]];
            const own = (t.el || t.node).parentNode.closest && (t.el || t.node).parentNode.closest('ins.dn-added');
            const theirsAlready = own && author.id && own.dataset.id === author.id;
            if (t.el) {
                if (theirsAlready) { t.el.remove(); }
                else { const w = mark(d, 'del', author); t.el.parentNode.insertBefore(w, t.el); w.appendChild(t.el); last = last || w; firstDel = w; }
                k--;
                continue;
            }
            let s = k;
            while (s - 1 >= 0 && tm[gone[s - 1]].node === t.node && gone[s - 1] === gone[s] - 1) s--;
            const from = tm[gone[s]].s, to = t.e;
            if (theirsAlready) { t.node.deleteData(from, to - from); }
            else { const w = wrapText(t.node, from, to, mark(d, 'del', author)); last = last || w; firstDel = w; }
            k = s - 1;
        }
        // what they put in: their words, with their formatting, after what they took out
        if (adds.length || newComments.length) {
            const frag = d.createDocumentFragment();
            let ins = null;
            if (adds.length) {
                ins = mark(d, 'ins', author);
                const ts = adds.map(j => tt[j]);
                const lead = !gone.length && /\s$/.test(textBefore(ts[0], tu));
                if (lead && prevA >= 0) ins.appendChild(d.createTextNode(' '));
                for (let k = 0; k < ts.length;) {
                    const t = ts[k];
                    if (k > 0 && spaceBetween(t, ts[k - 1], tu)) ins.appendChild(d.createTextNode(' '));
                    if (t.carved) {
                        const a = atomsByText.get(t.text);
                        ins.appendChild(a ? strip(a.cloneNode(true)) : d.createTextNode(t.text));
                        k++;
                        continue;
                    }
                    if (t.el) { ins.appendChild(dressed(t, tu, '', d)); k++; continue; }
                    let e = k;
                    while (e + 1 < ts.length && ts[e + 1].node === t.node && !ts[e + 1].carved && adds[e + 1] === adds[e] + 1) e++;
                    ins.appendChild(dressed(t, tu, t.node.data.slice(t.s, ts[e].e), d));
                    k = e + 1;
                }
                if (prevA < 0 && !gone.length) {
                    const tail = ts[ts.length - 1];
                    if (/^\s/.test(textAfter(tail, tu))) ins.appendChild(d.createTextNode(' '));
                }
                frag.appendChild(ins);
            }
            for (const j of newComments) frag.appendChild(strip(tt[j].el.cloneNode(true)));
            if (last) last.parentNode.insertBefore(frag, last.nextSibling);
            else if (prevA >= 0) {
                const p = tm[prevA];
                if (p.el) p.el.parentNode.insertBefore(frag, p.el.nextSibling);
                else { const rest = p.node.splitText(p.e); rest.parentNode.insertBefore(frag, rest); }
            } else {
                const next = tm.find((t, i) => !dels.includes(i));
                if (!next) mu.appendChild(frag);
                else if (next.el) next.el.parentNode.insertBefore(frag, next.el);
                else { const rest = next.node.splitText(next.s); rest.parentNode.insertBefore(frag, rest); }
            }
        }
        void firstDel;
    }
    return changed;
}

/** My block's text, struck through whole. */
function strikeAll(mu, author) {
    const d = mu.ownerDocument;
    const del = mark(d, 'del', author);
    for (const c of Array.from(mu.childNodes)) {
        if (c.nodeType === 1 && (c.tagName === 'UL' || c.tagName === 'OL' || (c.classList && c.classList.contains('dn-chrome')))) continue;
        del.appendChild(c);
    }
    mu.insertBefore(del, mu.firstChild);
}

/** The block an element sits in, among the page's blocks (the page, an \input file, an environment). */
function blockOf(el, page) {
    let b = el;
    while (b.parentNode && b.parentNode !== page && !(b.parentNode.classList && (b.parentNode.classList.contains('dn-include') || b.parentNode.classList.contains('dn-env')))) b = b.parentNode;
    return b;
}

/** Their new block, after `anchor` (my block before it), as a suggestion when it is text. */
function insertBlock(tu, anchor, page, author) {
    const d = page.ownerDocument;
    const text = isText(tu);
    const el = strip(tu.cloneNode(true));
    if (text) {
        const ins = mark(d, 'ins', author);
        for (const c of Array.from(el.childNodes)) {
            if (c.nodeType === 1 && (c.tagName === 'UL' || c.tagName === 'OL')) continue;
            ins.appendChild(c);
        }
        el.insertBefore(ins, el.firstChild);
    }
    if (el.tagName === 'LI') {
        for (const l of Array.from(el.children)) if (l.tagName === 'UL' || l.tagName === 'OL') l.remove();
        const li = anchor && (anchor.tagName === 'LI' ? anchor : anchor.closest('li'));
        if (li) { li.parentNode.insertBefore(el, li.nextSibling); return el; }
        const list = strip(tu.parentNode.cloneNode(false));
        list.appendChild(el);
        place(list, anchor, page);
        return el;
    }
    place(el, anchor, page);
    return el;
}

function place(el, anchor, page) {
    if (!anchor) {
        // first in the document: after the title
        const first = Array.from(page.children).find(c => !c.classList.contains('dn-maketitle') && !c.classList.contains('dn-chrome'));
        page.insertBefore(el, first || null);
        return;
    }
    const b = blockOf(anchor, page);
    b.parentNode.insertBefore(el, b.nextSibling);
}

/** Their tables' cells into mine, cell by cell, when the two have the same shape. */
function suggestTable(mu, tu, author, opts) {
    const cm = Array.from(mu.querySelectorAll('td, th')), ct = Array.from(tu.querySelectorAll('td, th'));
    const rows = el => Array.from(el.querySelectorAll('tr')).map(r => r.children.length).join(',');
    if (!cm.length || cm.length !== ct.length || rows(mu) !== rows(tu)) return -1;
    let n = 0;
    cm.forEach((c, i) => { if (textKey(c) !== textKey(ct[i])) n += suggestText(c, ct[i], author, opts); });
    return n;
}

/** Mark their edits (base to theirs) on the page (mine). author: {id, name}. opts: {whole: replace changed maths and
 *  figures whole (default true), labels}. Returns {suggested, direct: [what was replaced], skipped: [what wasn't]}. */
function suggest(page, base, theirs, author, opts) {
    opts = Object.assign({ whole: true }, opts || {});
    const units = R.units;
    // table cells and captions are compared inside their blocks
    const ub = units(base), ut = units(theirs), um = units(page);
    const kb = ub.map(u => textKey(u, opts)), kt = ut.map(u => textKey(u, opts)), km = um.map(u => textKey(u, opts));
    const result = { suggested: 0, direct: [], skipped: [] };
    // where the base's blocks are on the page: the same, or (edited here since) the most like them nearby
    const onPage = new Map();
    const bm = R.diff(kb, km);
    for (const [op, i, j] of bm) if (op === '=') onPage.set(i, j);
    for (const h of hunks(bm)) {
        let from = 0;
        for (const i of h.dels) {
            for (let k = from; k < h.adds.length; k++) {
                const j = h.adds[k];
                if (kb[i][0] === km[j][0] && similarity(kb[i], km[j]) >= SIMILAR) { onPage.set(i, j); from = k + 1; break; }
            }
        }
    }
    const ops = R.diff(kb, kt);
    const pairOf = new Map();
    for (const h of hunks(ops)) {
        let from = 0;
        for (const i of h.dels) {
            for (let k = from; k < h.adds.length; k++) {
                const j = h.adds[k];
                if (kb[i].split('|')[0] !== kt[j].split('|')[0]) continue;
                if (!isText(ub[i]) || similarity(kb[i], kt[j]) >= SIMILAR) { pairOf.set(i, j); from = k + 1; break; }
            }
        }
    }
    const paired = new Set(pairOf.values());
    const describe = el => (el.dataset && el.dataset.kind === 'math' ? 'an equation' : el.tagName === 'FIGURE' || el.classList.contains('dn-float') ? 'a figure or table' : 'a block')
        + ' (' + norm(el.textContent).replace(/\s+/g, ' ').trim().slice(0, 40) + ')';
    let anchor = null;
    for (const [op, i, j] of ops) {
        if (op === '=') { const m = onPage.get(i); if (m !== undefined) anchor = um[m]; continue; }
        if (op === '+') {
            if (paired.has(j)) continue;
            if (!isText(ut[j]) && !opts.whole) { result.skipped.push('new ' + describe(ut[j])); continue; }
            anchor = insertBlock(ut[j], anchor, page, author);
            if (isText(ut[j])) result.suggested++; else result.direct.push('added ' + describe(ut[j]));
            continue;
        }
        const m = onPage.get(i);
        if (m === undefined) { result.skipped.push(describe(ub[i])); continue; }
        const mine = um[m];
        if (pairOf.has(i)) {
            const tu = ut[pairOf.get(i)];
            if (isText(mine)) result.suggested += suggestText(mine, tu, author, opts) ? 1 : 0;
            else {
                // a figure's caption and a table's cells word by word, when the rest (pictures, the table's shape) is
                // as it was; otherwise the block whole
                const imgs = el => Array.from(el.querySelectorAll('img')).map(x => x.dataset.path || x.getAttribute('src')).join('|');
                const cells = mine.querySelector('td, th') || tu.querySelector('td, th') ? suggestTable(mine, tu, author, opts) : 0;
                const cm = mine.querySelector('.dn-caption-body'), ct = tu.querySelector('.dn-caption-body');
                const inPlace = cells >= 0 && (!!cm === !!ct) && (imgs(mine) === imgs(tu) || !opts.whole) && (cm || mine.querySelector('td, th'));
                if (inPlace) {
                    let n = cells;
                    if (cm && textKey(cm) !== textKey(ct)) n += suggestText(cm, ct, author, opts);
                    if (n) result.suggested++;
                } else if (opts.whole) {
                    const el = strip(tu.cloneNode(true));
                    mine.parentNode.replaceChild(el, mine);
                    um[m] = el;
                    result.direct.push('changed ' + describe(el));
                } else result.skipped.push(describe(mine));
            }
            anchor = um[m];
            continue;
        }
        // a block they took out
        if (isText(mine)) { strikeAll(mine, author); result.suggested++; }
        else if (opts.whole) { result.direct.push('removed ' + describe(mine)); const next = mine; anchor = mine.previousElementSibling || anchor; next.remove(); continue; }
        else result.skipped.push('removed ' + describe(mine));
        anchor = mine;
    }
    return result;
}

const api = { suggest, suggestText, tokens, textKey };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.DNMerge = api;
})(typeof window !== 'undefined' ? window : globalThis);
