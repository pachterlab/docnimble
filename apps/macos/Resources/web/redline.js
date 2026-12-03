/* Docnimble's redline: what changed between two versions of a document, on the typeset page.
 *
 * compare(aRoot, bRoot) takes the two versions drawn by DNLatex.render (the older in aRoot, the newer in bRoot) and
 * marks bRoot: words in the newer that weren't in the older become <ins class="rl-ins">, and words that were taken
 * out come back, struck through, as <del class="rl-del">. Paragraphs and headings are compared word by word (maths,
 * citations and other atoms count as one word); a block that is new or gone (an equation, a figure, a paragraph with
 * nothing in common) is marked whole (.rl-ins-block, .rl-del-block).
 *
 * Runs in the app's version history (redline.html) and under Node for the tests.
 */
(function (root) {
'use strict';

const WORD = /\s+|[\p{L}\p{N}\p{M}]+(?:['’][\p{L}]+)*|[^\s\p{L}\p{N}\p{M}]/gu;
// a pair of blocks shares at least this much of its words to be compared word by word
const SIMILAR = 0.3;

/** The blocks of a drawn document the comparison lines up: the drawn blocks with no drawn blocks inside, and the
 *  items of lists. */
function units(rootEl) {
    const out = [];
    for (const el of rootEl.querySelectorAll('[data-b]')) {
        if (el.querySelector('[data-b]')) continue;
        if (el.tagName === 'UL' || el.tagName === 'OL') out.push(...el.querySelectorAll('li'));
        else out.push(el);
    }
    return out;
}

function isText(el) { return /^(P|LI|H[1-6])$/.test(el.tagName) || el.classList.contains('dn-maketitle'); }

function isAtom(el) {
    if (!el.dataset) return true;                    // MathML and SVG inside maths
    return el.dataset.tex !== undefined || el.contentEditable === 'false' || el.getAttribute('contenteditable') === 'false' ||
        el.tagName === 'IMG' || el.tagName === 'BR' || el.classList.contains('dn-atom');
}

function atomKey(el) {
    return (el.dataset && (el.dataset.tex || el.dataset.keys)) || el.getAttribute('src') || el.textContent;
}

/** An element's look, for telling "word" from "bold word". */
function sig(el) {
    return el.tagName + (el.className ? '.' + el.className : '') + (el.getAttribute('style') ? '{' + el.getAttribute('style') + '}' : '');
}

/** A block's words and atoms in order: {node, s, e} (a word of a text node) or {el} (an atom), each with a key. */
function tokens(unit) {
    const out = [];
    (function walk(n, fmt) {
        for (const c of Array.from(n.childNodes)) {
            if (c.nodeType === 3) {
                WORD.lastIndex = 0;
                let m;
                while ((m = WORD.exec(c.data))) {
                    if (/^\s/.test(m[0])) continue;
                    out.push({ node: c, s: m.index, e: m.index + m[0].length, key: 'w' + m[0] + '|' + fmt });
                }
            } else if (c.nodeType === 1) {
                // an item's own list is compared item by item
                if (c.classList.contains('dn-chrome') || c.tagName === 'UL' || c.tagName === 'OL') continue;
                if (isAtom(c)) out.push({ el: c, key: 'a' + atomKey(c) + '|' + fmt });
                else walk(c, fmt + '/' + sig(c));
            }
        }
    })(unit, '');
    return out;
}

function unitKey(el) {
    if (isText(el)) return el.tagName + '|' + tokens(el).map(t => t.key).join(' ');
    const imgs = Array.from(el.querySelectorAll('img')).map(i => i.getAttribute('src')).join(' ');
    return el.tagName + '.' + el.className + '|' + (el.dataset.tex || '') + '|' + el.textContent.replace(/\s+/g, ' ').trim() + '|' + imgs;
}

/** The longest common subsequence of two lists of keys, as edits: ['=', i, j], ['-', i, -1], ['+', -1, j]. */
function diff(a, b) {
    let p = 0;
    while (p < a.length && p < b.length && a[p] === b[p]) p++;
    let s = 0;
    while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    const n = a.length - p - s, m = b.length - p - s;
    const ops = [];
    for (let i = 0; i < p; i++) ops.push(['=', i, i]);
    if (n * m > 4e7) {
        // too big to line up: all of it replaced
        for (let i = 0; i < n; i++) ops.push(['-', p + i, -1]);
        for (let j = 0; j < m; j++) ops.push(['+', -1, p + j]);
    } else {
        const W = m + 1, t = new Uint32Array((n + 1) * W);
        for (let i = n - 1; i >= 0; i--) {
            for (let j = m - 1; j >= 0; j--) {
                t[i * W + j] = a[p + i] === b[p + j] ? t[(i + 1) * W + j + 1] + 1 : Math.max(t[(i + 1) * W + j], t[i * W + j + 1]);
            }
        }
        let i = 0, j = 0;
        while (i < n && j < m) {
            if (a[p + i] === b[p + j]) { ops.push(['=', p + i, p + j]); i++; j++; }
            else if (t[(i + 1) * W + j] >= t[i * W + j + 1]) { ops.push(['-', p + i, -1]); i++; }
            else { ops.push(['+', -1, p + j]); j++; }
        }
        while (i < n) ops.push(['-', p + i++, -1]);
        while (j < m) ops.push(['+', -1, p + j++]);
    }
    for (let k = 0; k < s; k++) ops.push(['=', a.length - s + k, b.length - s + k]);
    return ops;
}

/** The runs of edits between the unchanged stretches: {dels: [i], adds: [j], prev: j of the last '=' before or -1}. */
function hunks(ops) {
    const out = [];
    let cur = null, prev = -1;
    for (const [op, i, j] of ops) {
        if (op === '=') { cur = null; prev = j; continue; }
        if (!cur) { cur = { dels: [], adds: [], prev }; out.push(cur); }
        if (op === '-') cur.dels.push(i); else cur.adds.push(j);
    }
    return out;
}

function words(list) { return list.filter(t => t.node).length + list.filter(t => t.el).length; }

function similarity(ta, tb) {
    if (!ta.length && !tb.length) return 1;
    const a = new Set(ta.map(t => t.key)), b = new Set(tb.map(t => t.key));
    let both = 0;
    for (const k of a) if (b.has(k)) both++;
    return both / (a.size + b.size - both);
}

/** Wrap s..e of a text node in a new element; the text before s stays in the node. */
function wrapText(node, s, e, tag, cls) {
    const mid = node.splitText(s);
    mid.splitText(e - s);
    const w = node.ownerDocument.createElement(tag);
    w.className = cls;
    mid.parentNode.insertBefore(w, mid);
    w.appendChild(mid);
    return w;
}

/** A copy of a token's text (or atom) inside copies of the elements it sits in, up to the block. */
function dressed(t, unit, text) {
    const d = unit.ownerDocument;
    let inner = t.el ? t.el.cloneNode(true) : d.createTextNode(text);
    for (let p = (t.el || t.node).parentNode; p && p !== unit; p = p.parentNode) {
        const c = p.cloneNode(false);
        c.removeAttribute('data-b');
        c.appendChild(inner);
        inner = c;
    }
    return inner;
}

/** The struck-through copy of deleted tokens of the older block. */
function deletion(ts, unit, lead) {
    const d = unit.ownerDocument;
    const del = d.createElement('del');
    del.className = 'rl-del';
    if (lead) del.appendChild(d.createTextNode(' '));
    for (let k = 0; k < ts.length;) {
        const t = ts[k];
        if (k > 0 && spaceBefore(t, ts[k - 1])) del.appendChild(d.createTextNode(' '));
        if (t.el) { del.appendChild(dressed(t, unit)); k++; continue; }
        // the words of one text node together, with the spaces between them
        let e = k;
        while (e + 1 < ts.length && ts[e + 1].node === t.node) e++;
        del.appendChild(dressed(t, unit, t.node.data.slice(t.s, ts[e].e)));
        k = e + 1;
    }
    return del;
}

/** Whether there was a space between two tokens of the older block, in different nodes. */
function spaceBefore(t, before) {
    if (t.node && /\s$/.test(t.node.data.slice(0, t.s))) return true;
    if (before.node && /^\s/.test(before.node.data.slice(before.e))) return true;
    return false;
}

function spaceAfter(t) { return t.node ? /^\s/.test(t.node.data.slice(t.e)) : false; }

/** Compare two drawn versions of one block word by word, marking the newer (ub). Returns the changes' elements. */
function compareText(ua, ub, tally) {
    const ta = tokens(ua), tb = tokens(ub);
    const hs = hunks(diff(ta.map(t => t.key), tb.map(t => t.key)));
    const marks = [];
    // from the last change back, so the text nodes before each change keep their offsets
    for (let h = hs.length - 1; h >= 0; h--) {
        const { dels, adds, prev } = hs[h];
        const first = [];
        // the inserted words: one <ins> for each stretch of one text node
        for (let k = adds.length - 1; k >= 0;) {
            const t = tb[adds[k]];
            let w;
            if (t.el) { w = wrapEl(t.el, 'ins', 'rl-ins'); k--; }
            else {
                let s = k;
                while (s - 1 >= 0 && tb[adds[s - 1]].node === t.node && adds[s - 1] === adds[s] - 1) s--;
                w = wrapText(t.node, tb[adds[s]].s, t.e, 'ins', 'rl-ins');
                k = s - 1;
            }
            first.unshift(w);
        }
        tally.added += words(adds.map(j => tb[j]));
        if (dels.length) {
            const ts = dels.map(i => ta[i]);
            tally.deleted += words(ts);
            const lastDel = ts[ts.length - 1];
            if (first.length) {
                const del = deletion(ts, ua, false);
                first[0].parentNode.insertBefore(del, first[0]);
                if (spaceAfter(lastDel)) first[0].parentNode.insertBefore(ub.ownerDocument.createTextNode(' '), first[0]);
                first.unshift(del);
            } else if (prev >= 0) {
                const p = tb[prev];
                const lead = /\s$/.test(ts[0].node ? ts[0].node.data.slice(0, ts[0].s) : ' ');
                const del = deletion(ts, ua, lead);
                if (p.el) p.el.parentNode.insertBefore(del, p.el.nextSibling);
                else { const rest = p.node.splitText(p.e); rest.parentNode.insertBefore(del, rest); }
                first.unshift(del);
            } else {
                const del = deletion(ts, ua, false);
                const next = tb[0];
                if (!next) ub.appendChild(del);
                else if (next.el) next.el.parentNode.insertBefore(del, next.el);
                else { const rest = next.node.splitText(next.s); rest.parentNode.insertBefore(del, rest); }
                if (spaceAfter(lastDel)) del.parentNode.insertBefore(ub.ownerDocument.createTextNode(' '), del.nextSibling);
                first.unshift(del);
            }
        }
        if (first.length) marks.unshift(first[0]);
    }
    return marks;
}

function wrapEl(el, tag, cls) {
    const w = el.ownerDocument.createElement(tag);
    w.className = cls;
    el.parentNode.insertBefore(w, el);
    w.appendChild(el);
    return w;
}

/** A gone block of the older version, struck through, for the newer one's page. */
function goneBlock(ua) {
    const c = ua.cloneNode(true);
    c.removeAttribute('data-b');
    c.classList.add('rl-del-block');
    for (const e of c.querySelectorAll('[data-b]')) e.removeAttribute('data-b');
    // an item without the items of its own list (they are compared one by one)
    if (c.tagName === 'LI') for (const l of Array.from(c.children)) if (l.tagName === 'UL' || l.tagName === 'OL') l.remove();
    return c;
}

/** The outermost list an element is in. */
function topList(el) {
    let list = el.closest('ul,ol');
    while (list && list.parentNode && list.parentNode.closest && list.parentNode.closest('ul,ol')) list = list.parentNode.closest('ul,ol');
    return list;
}

/** Put a gone block after `anchor` (a block of the newer version, or the last gone block put there); `from` is the
 *  block of the older version it copies. */
function place(node, from, anchor, rootEl) {
    let put = node;
    const anchorLi = anchor && (anchor.tagName === 'LI' ? anchor : anchor.closest('li'));
    if (node.tagName === 'LI' && !anchorLi) {
        // an item with no item before it: in a list of its own kind
        put = from.parentNode.cloneNode(false);
        put.removeAttribute('data-b');
        put.appendChild(node);
    }
    if (!anchor) { rootEl.insertBefore(put, rootEl.firstChild); return node; }
    let at = anchor;
    if (node.tagName === 'LI' && anchorLi) at = anchorLi;
    else if (anchorLi) at = topList(anchorLi) || anchorLi;
    at.parentNode.insertBefore(put, at.nextSibling);
    return node;
}

/** Mark bRoot (the newer version) with what changed since aRoot (the older). Returns
 *  {changes: [element, in page order], added, deleted} (added and deleted: words). */
function compare(aRoot, bRoot) {
    const ua = units(aRoot), ub = units(bRoot);
    const tally = { added: 0, deleted: 0 };
    const changes = [];
    const ops = diff(ua.map(unitKey), ub.map(unitKey));
    // pair the changed blocks of each run: a block edited, rather than one taken out and another put in
    const hs = hunks(ops);
    const pairOf = new Map();
    for (const h of hs) {
        let from = 0;
        for (const i of h.dels) {
            if (!isText(ua[i])) continue;
            const tai = tokens(ua[i]);
            for (let k = from; k < h.adds.length; k++) {
                const j = h.adds[k];
                if (ub[j].tagName !== ua[i].tagName || !isText(ub[j])) continue;
                if (similarity(tai, tokens(ub[j])) >= SIMILAR) { pairOf.set(i, j); from = k + 1; break; }
            }
        }
    }
    const paired = new Set(pairOf.values());
    // walk the edits in order: a gone block goes after the last block of the newer version seen
    let anchor = null, anchorJ = -1;
    for (const [op, i, j] of ops) {
        if (op === '=') { anchor = ub[j]; anchorJ = j; continue; }
        if (op === '+') {
            if (!paired.has(j)) {
                ub[j].classList.add('rl-ins-block');
                tally.added += Math.max(1, words(tokens(ub[j])));
                changes.push(ub[j]);
            }
            anchor = ub[j]; anchorJ = j;
            continue;
        }
        if (pairOf.has(i)) {
            const j2 = pairOf.get(i);
            changes.push(...compareText(ua[i], ub[j2], tally));
            if (j2 > anchorJ) { anchor = ub[j2]; anchorJ = j2; }
            continue;
        }
        tally.deleted += Math.max(1, words(tokens(ua[i])));
        const gone = goneBlock(ua[i]);
        anchor = place(gone, ua[i], anchor, bRoot);
        changes.push(gone);
    }
    // paired blocks ahead of their deleted partner in the walk are still where they are; sort by place on the page
    changes.sort((x, y) => x === y ? 0 : (x.compareDocumentPosition(y) & 4 ? -1 : 1));
    return { changes, added: tally.added, deleted: tally.deleted };
}

/** A marked page (a copy of compare's bRoot) with its marks as suggestions by `author` (.dn-added, .dn-deleted), the
 *  way docx.js writes Word's tracked changes. Changes the page in place. */
function asSuggestions(rootEl, author) {
    const d = rootEl.ownerDocument;
    const span = cls => { const s = d.createElement('span'); s.className = cls; s.dataset.author = author; return s; };
    for (const e of rootEl.querySelectorAll('ins.rl-ins, del.rl-del')) {
        const s = span(e.tagName === 'INS' ? 'dn-added' : 'dn-deleted');
        s.append(...e.childNodes);
        e.replaceWith(s);
    }
    // a whole block added or taken out: its text, inside it (or inside each paragraph of a list or a quote)
    for (const e of rootEl.querySelectorAll('.rl-ins-block, .rl-del-block')) {
        const cls = e.classList.contains('rl-ins-block') ? 'dn-added' : 'dn-deleted';
        const texts = /^(P|LI|H[1-6])$/.test(e.tagName) ? [e] : Array.from(e.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6'));
        for (const t of texts) {
            if (t.querySelector('.dn-added, .dn-deleted')) continue;
            const s = span(cls);
            s.append(...Array.from(t.childNodes).filter(n => !(n.nodeType === 1 && /^(UL|OL)$/.test(n.tagName))));
            t.prepend(s);
        }
        e.classList.remove('rl-ins-block', 'rl-del-block');
    }
    for (const e of rootEl.querySelectorAll('.rl-focus')) e.classList.remove('rl-focus');
    return rootEl;
}

const api = { compare, diff, tokens, units, asSuggestions };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.DNRedline = api;
})(typeof window !== 'undefined' ? window : globalThis);
