/* The page pane: editing like a word processor (formatting, lists, tables, figures, maths, footnotes, citations,
 * cross-references), suggesting and comments (the changes package), find and replace, its own undo, and the bridge
 * to the app: window.DN, called from Swift; messages back through webkit.messageHandlers.dn. */
(function () {
'use strict';
const L = window.DNLatex;
const page = document.getElementById('page');
const toolbar = document.getElementById('toolbar');
const margin = document.getElementById('margin');
let state = null;
let dirty = false;
let mode = 'edit';                       // or 'suggest': edits become tracked changes
let savedRange = null;
let syncTimer = null, renumberTimer = null, outlineTimer = null;
let lastOpts = {};
let format = null;                       // the document's format (format.js): the PDF's look, or null
let zoom = 1;                            // the page's zoom (the app's buttons): 1 is the paper as wide as the pane
let paginateTimer = null;
const formatStyle = document.createElement('style');
formatStyle.id = 'dn-format';
document.head.appendChild(formatStyle);

function post(type, data) {
    const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.dn;
    if (h) h.postMessage(Object.assign({ type }, data || {}));
}

/** Something on the page changed: tell the app (it takes the LaTeX a moment later) and redraw what depends on it. */
function markDirty() {
    if (!dirty) { dirty = true; post('dirty'); }
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, 450);
    clearTimeout(renumberTimer);
    renumberTimer = setTimeout(() => { L.number(page); layoutMargin(); }, 250);
    schedulePaginate();
    scheduleOutline();
}

/** The page's files as LaTeX, to the app, which puts them in the source pane. */
function sync() {
    clearTimeout(syncTimer);
    if (!state || !dirty) return null;
    const files = L.serializeFiles(page, state);
    post('edited', { files });
    return files;
}

document.execCommand('defaultParagraphSeparator', false, 'p');
document.execCommand('styleWithCSS', false, false);

// --- the bridge -------------------------------------------------------------------------------------------------

window.DN = {
    /** Draw the document. opts: base (its folder's URL), path (the main file's path in the project), files (the
     *  project's other .tex files by path), bibs (.bib files by path), me ({id, name, color}: the author of
     *  suggestions and comments), keep (keep the scroll and the caret: drawn again after an edit elsewhere). */
    load(tex, opts) {
        opts = opts || {};
        const scroll = window.scrollY;
        const caret = opts.keep ? caretPosition() : null;
        lastOpts = opts;
        if (opts.zoom) setZoomFactor(opts.zoom);
        const doc = L.parse(tex, opts);
        applyFormat(doc);
        state = L.render(doc, page, { katex: window.katex, base: opts.base || '', me: opts.me || null });
        showFont();
        if (opts.outside !== undefined) setOutside(!!opts.outside);
        updateChanges();
        dirty = false;
        clearTimeout(syncTimer);
        undoStack.length = 0; redoStack.length = 0;
        if (opts.keep) { window.scrollTo(0, scroll); if (caret) restoreCaret(caret); }
        updateToolbar();
        layoutMargin();
        paginate();
        scheduleOutline(0);
        if (!find.hidden) runFind();
        return true;
    },
    /** Zoom the page (1: the paper as wide as the pane), keeping the same place in view. */
    setZoom(z) {
        const at = document.documentElement.scrollHeight ? (window.scrollY + window.innerHeight / 2) / document.documentElement.scrollHeight : 0;
        setZoomFactor(z);
        fitPaper();
        paginate();
        layoutMargin();
        window.scrollTo(window.scrollX, Math.max(0, at * document.documentElement.scrollHeight - window.innerHeight / 2));
        return true;
    },
    /** The main file as the page shows it. */
    serialize() { return state ? L.serialize(page, state) : ''; },
    /** Every file the page shows: {path: text}. */
    files() { return state ? L.serializeFiles(page, state) : {}; },
    /** The pending edits, now (before a save): {path: text}, or null when there are none. */
    flush() { const f = sync(); dirty = false; return f; },
    isDirty() { return dirty; },
    /** Show the block drawn from `offset` of `file`. */
    reveal(offset, file) {
        const el = L.blockAt(page, offset, file);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.top < 60 || r.bottom > window.innerHeight) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.remove('dn-flash'); void el.offsetWidth; el.classList.add('dn-flash');
        return true;
    },
    focus() { page.focus(); },
    /** Edit ▸ Select All (⌘A) with the page in front: the whole page, or all of a popover's field. */
    selectAll() {
        const f = document.activeElement;
        if (f && f.closest('input, textarea, .pop')) { if (f.select) f.select(); return; }
        selectPage();
    },
    exec(cmd, value) { run(cmd, value); },
    undo() { undo(); },
    redo() { redo(); },
    find() { openFind(); },
    setMode(m) { setMode(m); },
    /** A picture the app saved into the project (dropped or chosen): a figure for it after the caret's block. */
    insertFigure(path) { insertFigure(path); },
    /** Insert ▸ an item (the menu bar's Insert menu, and the toolbar's). */
    insert(kind) { insertKind(kind); },
    /** A selection in the source pane, shown on the page: the blocks drawn from `from`..`to` of `file` (all: the
     *  whole page); nothing (from < 0) clears a selection put there before. */
    selectSource(from, to, file, all) {
        const sel = window.getSelection();
        mirrored = true;
        clearTimeout(mirrorTimer);
        mirrorTimer = setTimeout(() => { mirrored = false; }, 400);
        if (from < 0) { if (mirrorShown) sel.removeAllRanges(); mirrorShown = false; return; }
        const r = document.createRange();
        if (all) { selectPage(); mirrorShown = true; return; }
        else {
            // the page's blocks of that file the selection overlaps (top level: in the page or an \input file)
            const want = file || state.doc.path;
            const blocks = Array.from(page.querySelectorAll('[data-from]')).filter(el => (el.dataset.file || state.doc.path) === want &&
                (el.parentNode === page || el.parentNode.classList.contains('dn-include')) && +el.dataset.to > from && +el.dataset.from < to);
            const a = blocks[0], b = blocks[blocks.length - 1];
            if (!a) { if (mirrorShown) sel.removeAllRanges(); mirrorShown = false; return; }
            // from the words the source selection starts at to those it ends at, found in the blocks' text
            const s = pagePointOf(a, from, false), e = pagePointOf(b, to, true);
            try { r.setStart(s.node, s.offset); r.setEnd(e.node, e.offset); } catch (err) { r.setStart(a, 0); r.setEnd(b, b.childNodes.length); }
            if (r.collapsed) { r.setStart(a, 0); r.setEnd(b, b.childNodes.length); }
        }
        sel.removeAllRanges(); sel.addRange(r);
        mirrorShown = true;
    },
    /** Whether outside edits (the agent's) show as suggestions: the toolbar's toggle. */
    setOutside(on) { setOutside(on); },
    /** The font menu: the fonts installed on the Mac, Office's (installed when chosen), and the TeX Gyre fonts
     *  ([name, the Mac font the page shows it with]). */
    setFonts(installed, office, gyre) { fonts = { installed, office, gyre }; fillFonts(); },
    scrollToOutline(i) {
        const h = page.querySelectorAll('h1,h2,h3,h4,h5')[i];
        if (h) { h.scrollIntoView({ block: 'start', behavior: 'smooth' }); h.classList.remove('dn-flash'); void h.offsetWidth; h.classList.add('dn-flash'); }
    },
};

/** The whole page selected, the title too (WebKit's own select all stays inside the editable text). */
function selectPage() {
    // from the first character to the last, as a drag would make it: WebKit draws a selection whose ends are in
    // text, not always one around the page's elements
    const texts = [];
    const w = document.createTreeWalker(page, NodeFilter.SHOW_TEXT, { acceptNode: n => /\S/.test(n.data) ? 1 : 3 });
    for (let n = w.nextNode(); n; n = w.nextNode()) texts.push(n);
    const r = document.createRange();
    if (texts.length) { r.setStart(texts[0], 0); r.setEnd(texts[texts.length - 1], texts[texts.length - 1].data.length); }
    else r.selectNodeContents(page);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
}

/** Where the caret is: the top-level block and the characters before it there. */
function caretPosition() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !page.contains(sel.anchorNode)) return null;
    let block = sel.anchorNode;
    while (block && block.parentNode !== page) block = block.parentNode;
    if (!block) return null;
    const r = document.createRange();
    r.setStart(block, 0);
    r.setEnd(sel.anchorNode, sel.anchorOffset);
    return { index: topBlocks().indexOf(block), chars: r.toString().length };
}

/** The page's top-level nodes, without the gaps between pages (they come and go as the page is laid out). */
function topBlocks() { return Array.from(page.childNodes).filter(n => !(n.classList && n.classList.contains('dn-pagegap'))); }

function restoreCaret(c) {
    const block = topBlocks()[c.index];
    if (!block) return;
    const w = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let left = c.chars;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (left <= n.data.length && editable(n)) {
            const r = document.createRange();
            r.setStart(n, left); r.collapse(true);
            const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
            return;
        }
        left -= n.data.length;
    }
}

/** Whether a node is in an editable part of the page. */
function editable(n) {
    const el = n.nodeType === 1 ? n : n.parentElement;
    const ce = el && el.closest('[contenteditable]');
    return !!ce && ce.getAttribute('contenteditable') !== 'false';
}

// --- undo ---------------------------------------------------------------------------------------------------------
// The page keeps its own history (snapshots of the page): WebKit's would miss the edits made here in script
// (maths, tables, suggestions), and lose track when the page is drawn again.

const undoStack = [], redoStack = [];
let lastKind = null, lastTime = 0;

function snapshot() { return { html: page.innerHTML, caret: caretPosition(), scroll: window.scrollY }; }

/** Remember the page before a change. Typing in a run counts as one change. */
function record(kind) {
    const now = Date.now();
    if (kind && kind === lastKind && now - lastTime < 1500 && /^(insertText|deleteContent)/.test(kind)) { lastTime = now; return; }
    undoStack.push(snapshot());
    if (undoStack.length > 120) undoStack.shift();
    redoStack.length = 0;
    lastKind = kind || null; lastTime = now;
}

function restore(s) {
    page.innerHTML = s.html;
    window.scrollTo(0, s.scroll);
    if (s.caret) restoreCaret(s.caret);
    lastKind = null;
    markDirty();
}

function undo() { if (!undoStack.length) return; redoStack.push(snapshot()); restore(undoStack.pop()); }
function redo() { if (!redoStack.length) return; undoStack.push(snapshot()); restore(redoStack.pop()); }

// --- editing --------------------------------------------------------------------------------------------------------

page.addEventListener('beforeinput', e => {
    if (e.inputType === 'historyUndo') { e.preventDefault(); undo(); return; }
    if (e.inputType === 'historyRedo') { e.preventDefault(); redo(); return; }
    record(e.inputType);
    if (mode === 'suggest') suggestInput(e);
});
page.addEventListener('input', markDirty);

function selectionInPage() {
    const sel = window.getSelection();
    return sel.rangeCount > 0 && page.contains(sel.getRangeAt(0).commonAncestorContainer);
}

function restoreSelection() {
    if (!savedRange) return;
    const sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(savedRange);
}

toolbar.addEventListener('mousedown', e => {
    if (selectionInPage()) savedRange = window.getSelection().getRangeAt(0).cloneRange();
    // keep the selection in the page while a button is pressed
    if (e.target.closest('button')) e.preventDefault();
});

toolbar.addEventListener('click', e => {
    const b = e.target.closest('button[data-cmd]');
    if (b) run(b.dataset.cmd);
});

document.getElementById('insert').addEventListener('change', e => {
    const v = e.target.value; e.target.value = '';
    if (v) insertKind(v);
});
document.getElementById('font-family').addEventListener('change', e => post('font', { family: e.target.value }));

for (const [id, cmd] of [['block-style', 'formatBlock'], ['font-size', 'fontSize']]) {
    document.getElementById(id).addEventListener('change', e => { restoreSelection(); run(cmd, e.target.value); page.focus(); });
}
document.getElementById('mode').addEventListener('click', () => { setMode(mode === 'suggest' ? 'edit' : 'suggest'); page.focus(); });
document.getElementById('table-ops').addEventListener('change', e => {
    const v = e.target.value; e.target.value = '';
    restoreSelection(); tableOp(v);
});
const colorInput = document.getElementById('color');
colorInput.addEventListener('input', e => {
    restoreSelection();
    toolbar.style.setProperty('--pick', e.target.value);
    run('foreColor', e.target.value);
});

function inList() {
    const el = currentElement();
    return el && el.closest('#page li');
}

function run(cmd, value) {
    page.focus();
    restoreSelection();
    savedRange = null;
    switch (cmd) {
    case 'mono': record(); toggleCode(); break;
    case 'link': openLinkEditor(); return;
    case 'math': insertInlineMath(); return;
    case 'equation': insertEquation(); return;
    case 'footnote': insertFootnote(); return;
    case 'cite': openPicker('cite'); return;
    case 'ref': openPicker('ref'); return;
    case 'table': openTableMaker(); return;
    case 'figure': post('chooseFigure'); return;
    case 'comment': addComment(); return;
    case 'ask': openAsk(); return;
    case 'acceptAll': resolveAll(true); updateChanges(); return;
    case 'rejectAll': resolveAll(false); updateChanges(); return;
    case 'outside': setOutside(!outsideOn); post('outside', { on: outsideOn }); return;
    case 'indent': case 'outdent': if (inList()) { record(); document.execCommand(cmd); } break;
    case 'formatBlock': record(); document.execCommand('formatBlock', false, '<' + value + '>'); break;
    case 'removeFormat':
        record();
        document.execCommand('removeFormat');
        document.execCommand('unlink');
        break;
    default: record(); document.execCommand(cmd, false, value === undefined ? null : value);
    }
    markDirty();
    updateToolbar();
}

/** \texttt: the selection in <code>, or out of it when it is already. */
function toggleCode() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const code = currentElement().closest('#page code');
    if (code) {
        const r = document.createRange();
        r.selectNodeContents(code);
        sel.removeAllRanges(); sel.addRange(r);
        document.execCommand('insertHTML', false, escapeHtml(code.textContent));
        return;
    }
    const text = sel.toString();
    if (text) document.execCommand('insertHTML', false, '<code>' + escapeHtml(text) + '</code>');
}

function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// keyboard shortcuts of a word processor
document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !find.hidden && find.contains(document.activeElement)) { closeFind(); return; }
    if (!e.metaKey || e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (k === 'f' && !e.shiftKey && !e.altKey) { e.preventDefault(); openFind(); return; }
    if (k === 'g' && !find.hidden) { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); return; }
    // ⌘A: the whole page, the title too (outside a field of a popover or the toolbar)
    if (k === 'a' && !e.shiftKey && !e.altKey && !document.activeElement.closest('input, textarea, select, .pop')) {
        e.preventDefault();
        selectPage();
        return;
    }
    if (!page.contains(document.activeElement) && document.activeElement !== page) return;
    if (k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    let cmd = null;
    if (e.altKey) { if (k === 'm' || e.code === 'KeyM') cmd = 'comment'; else if (e.code === 'KeyF') cmd = 'footnote'; }
    // with Shift, 7 and 8 come as & and *: by the key
    else if (e.shiftKey) cmd = { x: 'strikeThrough', m: 'equation', a: 'ask' }[k] || { Digit7: 'insertOrderedList', Digit8: 'insertUnorderedList' }[e.code] || null;
    else cmd = { b: 'bold', i: 'italic', u: 'underline', '.': 'superscript', ',': 'subscript', k: 'link', m: 'math' }[k] || null;
    if (!cmd) return;
    e.preventDefault();
    run(cmd);
});

// the toolbar shows what the selection is
document.addEventListener('selectionchange', updateToolbar);

function updateToolbar() {
    if (!selectionInPage()) return;
    for (const b of toolbar.querySelectorAll('button[data-cmd]')) {
        const c = b.dataset.cmd;
        let on = false;
        try {
            if (['bold', 'italic', 'underline', 'strikeThrough', 'superscript', 'subscript', 'insertUnorderedList',
                'insertOrderedList', 'justifyCenter', 'justifyRight'].includes(c)) on = document.queryCommandState(c);
        } catch (e) { on = false; }
        if (c === 'mono') on = !!currentElement().closest('#page code');
        b.classList.toggle('on', on);
    }
    const block = currentBlock();
    const style = document.getElementById('block-style');
    if (block) {
        const tag = block.tagName.toLowerCase();
        style.value = { h1: 'h2', h6: 'h5' }[tag] || (['h2', 'h3', 'h4', 'h5', 'blockquote'].includes(tag) ? tag : 'p');
    }
    let size = '3';
    try { size = document.queryCommandValue('fontSize') || '3'; } catch (e) { /* */ }
    const sized = currentElement().closest('#page .dn-size');
    if (sized) size = { tiny: '1', scriptsize: '1', footnotesize: '1', small: '2', large: '4', Large: '5', LARGE: '6', huge: '7', Huge: '7' }[sized.dataset.size] || size;
    document.getElementById('font-size').value = /^[1-7]$/.test(size) ? size : '3';
    const inLi = !!inList();
    for (const c of ['indent', 'outdent']) toolbar.querySelector('[data-cmd=' + c + ']').disabled = !inLi;
    document.getElementById('table-ops').hidden = !currentCell();
}

function currentElement() {
    const sel = window.getSelection();
    const n = sel.rangeCount ? sel.anchorNode : null;
    return (n && (n.nodeType === 1 ? n : n.parentElement)) || page;
}

function currentBlock() {
    let n = currentElement();
    while (n && n !== page && !/^(P|H[1-6]|BLOCKQUOTE|LI|DIV)$/.test(n.tagName)) n = n.parentElement;
    return n === page ? null : n;
}

/** The block holding the caret, in the page or in an \input file drawn on it: new blocks go after it. */
function hostBlock() {
    let n = currentElement();
    while (n && n !== page && !(n.parentNode === page || (n.parentNode && n.parentNode.classList && n.parentNode.classList.contains('dn-include')))) n = n.parentNode;
    return n && n !== page ? n : null;
}

function insertBlocks(nodes) {
    const after = hostBlock();
    let at = after;
    for (const n of nodes) {
        if (at) at.after(n); else page.appendChild(n);
        at = n;
    }
    // somewhere to go on typing after it
    if (at && !at.nextSibling) { const p = document.createElement('p'); p.appendChild(document.createElement('br')); at.after(p); }
    L.number(page);
    markDirty();
}

/** Put nodes at the caret (replacing the selection). */
function insertInline(nodes) {
    const sel = window.getSelection();
    if (!sel.rangeCount || !selectionInPage()) return;
    const r = sel.getRangeAt(0);
    r.deleteContents();
    const frag = document.createDocumentFragment();
    nodes.forEach(n => frag.appendChild(n));
    const last = nodes[nodes.length - 1];
    r.insertNode(frag);
    if (last) { r.setStartAfter(last); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); }
    L.number(page);
    markDirty();
}

// pasted text keeps simple formatting only; a pasted picture becomes a figure
page.addEventListener('paste', e => {
    const files = Array.from(e.clipboardData.files || []).filter(f => /^image\/|pdf$/.test(f.type));
    e.preventDefault();
    record();
    if (files.length) { files.forEach(sendImage); return; }
    const html = e.clipboardData.getData('text/html');
    const text = e.clipboardData.getData('text/plain');
    let out = html ? cleanHtml(html) : escapeHtml(text).replace(/\n\n+/g, '</p><p>').replace(/\n/g, ' ');
    if (mode === 'suggest') {
        const sel = window.getSelection();
        if (sel.rangeCount && !sel.isCollapsed) markDeleted(sel.getRangeAt(0), 'forward');
        out = '<ins class="dn-added" data-id="' + escapeHtml(me().id) + '">' + (html ? out.replace(/<\/?p>/g, ' ') : out) + '</ins>';
    }
    document.execCommand('insertHTML', false, out);
    markDirty();
});

const KEEP = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'SUP', 'SUB', 'CODE', 'A', 'BR', 'P', 'UL', 'OL', 'LI',
    'H1', 'H2', 'H3', 'H4', 'BLOCKQUOTE']);

function cleanHtml(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const out = document.createElement('div');
    const copy = (from, to) => {
        for (const n of from.childNodes) {
            if (n.nodeType === 3) { to.appendChild(document.createTextNode(n.data)); continue; }
            if (n.nodeType !== 1 || /^(SCRIPT|STYLE|META|TITLE)$/.test(n.tagName)) continue;
            if (n.dataset && n.dataset.tex !== undefined && n.dataset.kind) { to.appendChild(n.cloneNode(true)); continue; }
            if (KEEP.has(n.tagName)) {
                const el = document.createElement(n.tagName === 'H1' ? 'H2' : n.tagName);
                if (n.tagName === 'A' && n.getAttribute('href')) el.setAttribute('href', n.getAttribute('href'));
                copy(n, el);
                to.appendChild(el);
            } else if (/^(DIV|SECTION|ARTICLE|TR)$/.test(n.tagName)) {
                const p = document.createElement('p'); copy(n, p); to.appendChild(p);
            } else {
                const st = n.style || {};
                let target = to;
                const wrap = tag => { const el = document.createElement(tag); target.appendChild(el); target = el; };
                if (st.fontWeight === 'bold' || +st.fontWeight >= 600) wrap('b');
                if (st.fontStyle === 'italic') wrap('i');
                copy(n, target);
            }
        }
    };
    copy(doc.body, out);
    return out.innerHTML;
}

// pictures dropped on the page: the app saves them in the project, then they come back as figures
page.addEventListener('dragover', e => { if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault(); });
page.addEventListener('drop', e => {
    const files = Array.from(e.dataTransfer.files || []).filter(f => /^image\/|pdf$/.test(f.type) || /\.(pdf|png|jpe?g|eps|svg)$/i.test(f.name));
    if (!files.length) return;
    e.preventDefault();
    const r = document.caretRangeFromPoint && document.caretRangeFromPoint(e.clientX, e.clientY);
    if (r) { const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); }
    files.forEach(sendImage);
});

function sendImage(f) {
    const reader = new FileReader();
    reader.onload = () => post('image', { name: f.name || 'pasted.png', data: String(reader.result).split(',')[1] || '' });
    reader.readAsDataURL(f);
}

function insertFigure(path) {
    page.focus();
    record();
    const name = path.split('/').pop().replace(/\.[^.]+$/, '');
    const key = uniqueLabel('fig:' + slug(name));
    const tex = '\\begin{figure}[h]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{' + path + '}\n  \\caption{Caption.}\n  \\label{' + key + '}\n\\end{figure}';
    insertBlocks(L.renderFragment(tex, page));
}

// --- suggestions: accept or reject them all; the agent's edits as suggestions or not -------------------------------

let outsideOn = true;

function setOutside(on) {
    outsideOn = on;
    document.getElementById('outside').classList.toggle('on', on);
}

/** Accept all and Reject all, usable when the page has suggestions. */
function updateChanges() {
    const any = !!page.querySelector('.dn-added, .dn-deleted, .dn-replaced');
    for (const id of ['accept-all', 'reject-all']) document.getElementById(id).disabled = !any;
}

// --- Insert: the menu's items, put at the caret -----------------------------------------------------------------------

const INSERT_BLOCKS = {
    quote: '\\begin{quote}\nQuotation.\n\\end{quote}',
    code: '\\begin{verbatim}\ncode\n\\end{verbatim}',
    theorem: '\\begin{theorem}\nStatement.\n\\end{theorem}',
    lemma: '\\begin{lemma}\nStatement.\n\\end{lemma}',
    definition: '\\begin{definition}\nDefinition.\n\\end{definition}',
    proof: '\\begin{proof}\nProof.\n\\end{proof}',
    hrule: '\\hrule',
    pagebreak: '\\newpage',
    toc: '\\tableofcontents',
};

function insertKind(kind) {
    page.focus();
    restoreSelection();
    if (kind === 'chars') { openChars(); return; }
    if (kind === 'date') {
        record();
        document.execCommand('insertText', false, new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }));
        markDirty();
        return;
    }
    const tex = INSERT_BLOCKS[kind];
    if (!tex) { run(kind); return; }          // figure, table, equation, footnote, cite, ...: the toolbar's commands
    record();
    const nodes = L.renderFragment(tex, page);
    insertBlocks(nodes);
    // the caret in its paragraph, emptied to type in (typing over the placeholder selected, WebKit would replace the
    // paragraph with the theorem's italics as \textit); the code block's text selected
    const p = nodes[0] && nodes[0].querySelector('p');
    const r = document.createRange();
    if (p) { p.replaceChildren(document.createElement('br')); r.setStart(p, 0); r.collapse(true); }
    else if (nodes[0] && nodes[0].tagName === 'PRE') r.selectNodeContents(nodes[0]);
    else return;
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
}

// --- special characters: typed as they are when LaTeX takes them in text, else as maths -------------------------------

const CHARS = [
    // [characters, names] as text
    ['—–…“”‘’«»§¶†‡•©®™°€£¥¢‰¿¡', 'em dash en dash ellipsis quote quote quote quote guillemet guillemet section paragraph dagger double-dagger bullet copyright registered trademark degree euro pound yen cent per-mille question exclamation'],
    ['éèêëáàâäãåíìîïóòôöõøúùûüñçßæœšžčłÉÈÁÀÖÜÑÇÅØÆ', 'accents e acute grave circumflex umlaut tilde ring o slash n tilde c cedilla eszett ae oe s caron z caron c caron l stroke'],
];
const MATH_CHARS = [
    ['αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ', 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi pi rho sigma tau upsilon phi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Phi Psi Omega',
        ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'rho', 'sigma', 'tau', 'upsilon', 'phi', 'chi', 'psi', 'omega',
            'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Phi', 'Psi', 'Omega']],
    ['±×÷≤≥≠≈≡∼≅∝∞∑∏∫√∂∇∈∉⊂⊆∪∩∅∀∃¬∧∨⊗⊕∘·ℓℏ', 'plus-minus times divide less-equal greater-equal not-equal approximately identical similar congruent proportional infinity sum product integral root partial nabla in not-in subset subset-equal union intersection empty for-all exists not and or tensor direct-sum compose dot ell hbar',
        ['pm', 'times', 'div', 'leq', 'geq', 'neq', 'approx', 'equiv', 'sim', 'cong', 'propto', 'infty', 'sum', 'prod', 'int', 'surd', 'partial', 'nabla', 'in', 'notin', 'subset', 'subseteq', 'cup', 'cap', 'emptyset',
            'forall', 'exists', 'neg', 'wedge', 'vee', 'otimes', 'oplus', 'circ', 'cdot', 'ell', 'hbar']],
    ['→←↔⇒⇐⇔↑↓↦ℝℕℤℚℂ⟨⟩', 'arrow right left both implies implied iff up down maps-to reals naturals integers rationals complex angle angle',
        ['to', 'leftarrow', 'leftrightarrow', 'Rightarrow', 'Leftarrow', 'Leftrightarrow', 'uparrow', 'downarrow', 'mapsto', 'mathbb{R}', 'mathbb{N}', 'mathbb{Z}', 'mathbb{Q}', 'mathbb{C}', 'langle', 'rangle']],
];
const chars = document.getElementById('chars');
const charsInput = document.getElementById('chars-input');
const charsGrid = document.getElementById('chars-grid');
let charsRange = null;

function charList() {
    const out = [];
    for (const [cs, names] of CHARS) {
        const ns = names.split(' ');
        Array.from(cs).forEach((c, i) => out.push({ c, name: ns[i] || ns[0] || '', tex: null }));
    }
    for (const [cs, names, tex] of MATH_CHARS) {
        const ns = names.split(' ');
        Array.from(cs).forEach((c, i) => out.push({ c, name: (ns[i] || '') + ' ' + tex[i], tex: tex[i] }));
    }
    return out;
}

function fillChars() {
    const q = charsInput.value.trim().toLowerCase();
    charsGrid.replaceChildren(...charList().filter(x => !q || x.name.toLowerCase().includes(q) || x.c === q).map(x => {
        const b = document.createElement('button');
        b.textContent = x.c;
        b.title = x.tex ? '$\\' + x.tex + '$ (maths)' : x.name;
        b.addEventListener('click', () => insertChar(x));
        return b;
    }));
}

function openChars() {
    const sel = window.getSelection();
    charsRange = sel.rangeCount && selectionInPage() ? sel.getRangeAt(0).cloneRange() : null;
    chars.hidden = false;
    charsInput.value = '';
    fillChars();
    place(chars, charsRange ? charsRange.getBoundingClientRect() : page.getBoundingClientRect());
    charsInput.focus();
}

function insertChar(x) {
    page.focus();
    if (charsRange) { const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(charsRange); }
    record();
    if (x.tex) insertInline(L.inlineFragment('$\\' + x.tex + '$', page));
    else { document.execCommand('insertText', false, x.c); markDirty(); }
    const sel = window.getSelection();
    if (sel.rangeCount) charsRange = sel.getRangeAt(0).cloneRange();
}

charsInput.addEventListener('input', fillChars);
chars.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); chars.hidden = true; page.focus(); } });

// --- the document's format: the page set the way the PDF will be ------------------------------------------------
//
// format.js reads the class and the preamble (with the project's own .cls and .sty files) for the paper, its margins,
// the columns, the fonts and how headings, the title, the abstract and captions are set. The page is drawn at the
// paper's size, scaled to fit the pane (--pt: the pixels a TeX point takes). Pages are shown by gaps between the
// blocks (.dn-pagegap, page chrome that serializes to nothing): in two columns, the blocks between two gaps share a
// sheet, balanced over its columns as LaTeX fills them. A paragraph isn't split across sheets, so the page breaks are
// near LaTeX's, not the same.

function applyFormat(doc) {
    const F = window.DNFormat;
    format = null;
    try { format = F ? F.formatOf(doc.pre || '', lastOpts.classes || {}) : null; } catch (e) { console.error(e); }
    const shown = Object.fromEntries((fonts.gyre || []).map(g => [g[0], g[1]]));
    formatStyle.textContent = format ? F.formatCss(format, shown) : '';
    page.classList.toggle('dn-format', !!format);
    // the names captions are numbered with (L.number reads them)
    if (format) {
        page.dataset.figureName = format.caption.figure;
        page.dataset.tableName = format.caption.table;
        page.dataset.captionSep = format.caption.sep;
    } else {
        delete page.dataset.figureName; delete page.dataset.tableName; delete page.dataset.captionSep;
    }
    fitPaper();
}

function setZoomFactor(z) {
    zoom = Math.min(4, Math.max(0.25, +z || 1));
    // a page without a format (slides) zooms its text
    page.style.setProperty('--zoom', String(zoom));
}

/** Scale the paper to the pane's width (at most a little over its real size), times the zoom. True when the scale
 *  changed. */
function fitPaper() {
    const before = page.style.getPropertyValue('--pt');
    if (!format) { page.style.removeProperty('--pt'); return before !== ''; }
    const side = document.body.classList.contains('has-margin') ? 258 : 0;
    const room = Math.max(240, document.documentElement.clientWidth - 40 - side);
    const pt = Math.min(1.75, room / format.paper[0]) * zoom;
    const now = pt.toFixed(4) + 'px';
    page.style.setProperty('--pt', now);
    return now !== before;
}

// a picture that loads changes the height of its figure
page.addEventListener('load', e => { if (format && e.target.tagName === 'IMG') schedulePaginate(200); }, true);

function schedulePaginate(delay) {
    clearTimeout(paginateTimer);
    paginateTimer = setTimeout(paginate, delay === undefined ? 700 : delay);
}

/** The blocks pages can break between: those of `root` (the page), and of the files it brings in. */
function pageBlocks(root) {
    const out = [];
    const walk = parent => {
        for (const n of parent.children) {
            if (n.classList.contains('dn-chrome')) continue;
            if (n.classList.contains('dn-include')) { walk(n); continue; }
            out.push(n);
        }
    };
    walk(root);
    return out;
}

/** Put the gaps between pages: measure each block in a column (one across the page, such as the title or a
 *  figure*, at the text's width), fill each sheet's columns to the text's height, and start a new sheet before the
 *  block that would overflow it. The blocks are measured in a copy of the page out of sight, in one column: the page
 *  itself stays in its columns (WebKit misplaces blocks across the columns when they are taken away and back). */
function paginate() {
    clearTimeout(paginateTimer);
    page.querySelectorAll('.dn-pagegap').forEach(g => g.remove());
    if (!format) return;
    const pt = parseFloat(page.style.getPropertyValue('--pt')) || 1;
    const cols = format.columns;
    const height = format.textheight * pt;
    const blocks = pageBlocks(page);
    if (!blocks.length) return;
    const spans = blocks.map(b => cols > 1 && getComputedStyle(b).columnSpan === 'all');

    const probe = page.cloneNode(true);
    probe.removeAttribute('contenteditable');
    probe.classList.add('dn-measure');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = page.style.cssText + ';position:absolute;left:-100000px;top:0;visibility:hidden;pointer-events:none';
    const copies = pageBlocks(probe);
    // pictures as big as they are drawn on the page (a copy may not have loaded its picture yet)
    const liveImgs = page.querySelectorAll('img'), copyImgs = probe.querySelectorAll('img');
    copyImgs.forEach((img, i) => {
        const r = liveImgs[i] && liveImgs[i].getBoundingClientRect();
        if (r && r.height) { img.style.width = r.width + 'px'; img.style.height = r.height + 'px'; img.style.maxWidth = 'none'; }
    });
    copies.forEach((c, i) => { if (spans[i]) c.classList.add('dn-spanning'); });
    document.body.appendChild(probe);
    const tops = copies.map(c => c.getBoundingClientRect().top);
    const last = copies[copies.length - 1];
    const end = last.getBoundingClientRect().bottom + (parseFloat(getComputedStyle(last).marginBottom) || 0);
    const inline = copies.map(c => getComputedStyle(c).display === 'inline');
    probe.remove();

    const breaks = [];
    let used = 0;
    for (let i = 0; i < blocks.length; i++) {
        const h = (i + 1 < blocks.length ? tops[i + 1] : end) - tops[i];
        if (h <= 0) continue;
        const cost = spans[i] ? h * cols : h;
        // a run-in heading stays with the paragraph after it
        if (used > 0 && used + cost > cols * height && !(i > 0 && inline[i - 1])) { breaks.push(i); used = 0; }
        used += cost;
        if (blocks[i].classList.contains('dn-pagebreak') || /^\\(newpage|clearpage|cleardoublepage)\b/.test(blocks[i].dataset.tex || '')) {
            if (i + 1 < blocks.length) breaks.push(i + 1);
            used = 0;
        }
    }
    const gaps = [];
    for (const i of Array.from(new Set(breaks)).sort((a, b) => a - b)) {
        const gap = document.createElement('div');
        gap.className = 'dn-chrome dn-pagegap';
        gap.contentEditable = 'false';
        gap.dataset.page = String(gaps.length + 1);
        blocks[i].parentNode.insertBefore(gap, blocks[i]);
        gaps.push(gap);
    }
    if (!gaps.length) return;
    // WebKit can leave a block across the columns where it was before the page changed (drawn at the end): taking
    // its span away and back has it placed again
    const across = blocks.filter((b, i) => spans[i]).concat(gaps);
    const misplaced = () => {
        let prev = -Infinity;
        for (const el of across.slice().sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)) {
            const t = el.getBoundingClientRect().top;
            if (t < prev) return true;
            prev = t;
        }
        return false;
    };
    for (let tries = 0; cols > 1 && tries < 3 && misplaced(); tries++) {
        across.forEach(el => { el.style.columnSpan = 'none'; });
        void page.offsetHeight;
        across.forEach(el => { el.style.columnSpan = ''; if (!el.getAttribute('style')) el.removeAttribute('style'); });
        void page.offsetHeight;
    }
    // each sheet as tall as the paper: the gap after a short one is pushed down to the foot of its page
    const rects = gaps.map(g => g.getBoundingClientRect());
    const top = page.getBoundingClientRect().top + format.top * pt;
    for (let k = 0; k < gaps.length; k++) {
        const start = k === 0 ? top : rects[k - 1].bottom;
        const fill = height - (rects[k].top - start);
        if (fill > 1) gaps[k].style.marginTop = fill.toFixed(1) + 'px';
    }
}

// --- the document's font: \setmainfont (fontspec), shown on the page -------------------------------------------------

let fonts = { installed: [], office: [], gyre: [] };

function fillFonts() {
    const sel = document.getElementById('font-family');
    const group = (label, names, note) => {
        if (!names.length) return null;
        const g = document.createElement('optgroup');
        g.label = label;
        for (const n of names) { const o = document.createElement('option'); o.value = n; o.textContent = n + (note || ''); g.appendChild(o); }
        return g;
    };
    const first = document.createElement('option');
    first.value = ''; first.textContent = 'Latin Modern';
    sel.replaceChildren(first, ...[group('TeX fonts', fonts.gyre.map(g => g[0])), group('On this Mac', fonts.installed),
        group('From Microsoft Office (installs it)', fonts.office)].filter(Boolean));
    showFont();
}

/** The font the preamble sets (\setmainfont{…}), or '' for LaTeX's own. */
function docFont() {
    const m = state && /^[ \t]*\\setmainfont\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/m.exec(state.doc.pre || '');
    return m ? m[1].trim() : '';
}

function showFont() {
    const f = docFont();
    const sel = document.getElementById('font-family');
    if (f && !Array.from(sel.options).some(o => o.value === f)) {
        const o = document.createElement('option'); o.value = f; o.textContent = f; sel.appendChild(o);
    }
    sel.value = f;
    const shown = (fonts.gyre.find(g => g[0] === f) || [])[1] || f;
    page.style.fontFamily = f ? '"' + shown.replace(/"/g, '') + '", KaTeX_Main, "Latin Modern Roman", Georgia, serif' : '';
}

// --- clicks: links, maths, footnotes, pictures, and showing the source --------------------------------------------

page.addEventListener('click', e => {
    const a = e.target.closest('#page a');
    if (a) {
        e.preventDefault();
        if (e.metaKey) post('open', { url: a.getAttribute('href') });
    }
    const math = e.target.closest('#page .dn-math, #page .dn-inline-math');
    if (math) { openSourceEditor(math, 'math', false); return; }
    const fn = e.target.closest('#page .dn-footnote');
    if (fn) { openSourceEditor(fn, 'footnote', false); return; }
    const img = e.target.closest('#page .dn-float img.dn-graphic');
    if (img) { selectPicture(img); } else hidePictureHandle();
    const el = e.target.closest('#page [data-from]');
    if (el) post('reveal', { from: +el.dataset.from, to: +el.dataset.to, file: el.dataset.file || '', at: clickedOffset(el) });
});

/** The offset in the file of the caret a click put in a block (its row is shown in the source), or -1. */
function clickedOffset(el) {
    const sel = window.getSelection();
    if (!sel.rangeCount || !el.contains(sel.anchorNode)) return -1;
    return sourceOffsetOf(el, sel.anchorNode, sel.anchorOffset);
}

/** The source a block was drawn from: the text of its file as drawn, or null. */
function blockSource(el) {
    if (!state) return null;
    const doc = el.dataset.file && state.docs && state.docs[el.dataset.file] ? state.docs[el.dataset.file] : state.doc;
    if (!doc || (el.dataset.file || doc.path) !== doc.path) return null;
    const src = (doc.tex || '').slice(+el.dataset.from, +el.dataset.to);
    return src || null;
}

/** The offset in its file of a point (node, offset) in a block, or -1. */
function sourceOffsetOf(el, node, offset) {
    const src = blockSource(el);
    if (src === null) return -1;
    const r = document.createRange();
    r.selectNodeContents(el);
    const all = r.toString();
    r.setEnd(node, offset);
    const before = r.toString();
    return +el.dataset.from + L.sourceOffsetAt(src, before, all.slice(before.length), all.length ? before.length / all.length : 0);
}

/** The point in a block's text `k` characters in: {node, offset}. */
function pointAt(el, k) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let last = null;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (k <= n.data.length) return { node: n, offset: k };
        k -= n.data.length;
        last = n;
    }
    return last ? { node: last, offset: last.data.length } : { node: el, offset: el.childNodes.length };
}

/** The point on the page of offset `at` of the source of block `el` (at its start or end when outside it). */
function pagePointOf(el, at, end) {
    const from = +el.dataset.from, to = +el.dataset.to, src = blockSource(el);
    if (src === null || at <= from && !end || at >= to && end) return end ? { node: el, offset: el.childNodes.length } : { node: el, offset: 0 };
    if (at <= from) return { node: el, offset: 0 };
    if (at >= to) return { node: el, offset: el.childNodes.length };
    const r = document.createRange();
    r.selectNodeContents(el);
    return pointAt(el, L.pageOffsetAt(r.toString(), src, at - from, end));
}

// --- maths and footnotes: their LaTeX in a popover ------------------------------------------------------------------

const se = document.getElementById('source-editor');
const seInput = document.getElementById('se-input');
const sePreview = document.getElementById('se-preview');
let seTarget = null, seParts = null, seNew = false, seKind = 'math';

/** The delimiters around a piece of maths (or a footnote) and what is between them: [open, inner, close]. */
function sourceParts(src, kind) {
    if (kind === 'footnote') { const m = /^(\\footnote\s*(?:\[[^\]]*\])?\{)([\s\S]*)(\})$/.exec(src); return m ? [m[1], m[2], m[3]] : ['\\footnote{', '', '}']; }
    let m = /^(\$\$|\$|\\\(|\\\[)([\s\S]*?)(\$\$|\$|\\\)|\\\])$/.exec(src);
    if (m) return [m[1], m[2], m[3]];
    m = /^(\\begin\{[^}]*\})([\s\S]*?)(\\end\{[^}]*\})$/.exec(src);
    if (m) return [m[1], m[2], m[3]];
    return ['', src, ''];
}

function isDisplay(el) { return el.classList.contains('dn-math') || el.classList.contains('dn-display'); }

function openSourceEditor(el, kind, isNew) {
    seTarget = el; seNew = isNew; seKind = kind;
    seParts = sourceParts(el.dataset.tex, kind);
    document.getElementById('se-title').textContent = kind === 'footnote' ? 'Footnote' : isDisplay(el) ? 'Equation' : 'Inline maths';
    seInput.value = seParts[1].trim();
    se.hidden = false;
    place(se, el.getBoundingClientRect());
    preview();
    seInput.focus();
    seInput.select();
}

function place(pop, r) {
    const left = Math.max(8, Math.min(r.left + window.scrollX, window.innerWidth - pop.offsetWidth - 8));
    pop.style.left = left + 'px';
    pop.style.top = (r.bottom + window.scrollY + 6) + 'px';
}

function preview() {
    if (!seTarget) return;
    if (seKind === 'footnote') {
        sePreview.replaceChildren(...L.inlineFragment(seInput.value, page));
        sePreview.classList.add('dn-text-preview');
        return;
    }
    sePreview.classList.remove('dn-text-preview');
    const { tex } = L.mathOf(seParts[0] + wrapInner(seInput.value) + seParts[2]);
    try { window.katex.render(tex, sePreview, { displayMode: isDisplay(seTarget), throwOnError: false, macros: Object.assign({}, state.doc.macros) }); }
    catch (e) { sePreview.textContent = e.message; }
}

/** The edited text with the original's spacing around it (an environment keeps its lines). */
function wrapInner(text) {
    const inner = seParts[1];
    return /^\s*/.exec(inner)[0] + text + /\s*$/.exec(inner)[0];
}

function closeSourceEditor(apply) {
    if (!seTarget) return;
    const el = seTarget;
    seTarget = null;
    se.hidden = true;
    if (apply) {
        const text = seInput.value.trim();
        record();
        if (!text && seKind === 'math') el.remove();
        else if (seKind === 'footnote') {
            const nodes = L.inlineFragment(seParts[0] + wrapInner(text) + seParts[2], page);
            el.replaceWith(...nodes);
        } else {
            el.dataset.tex = seParts[0] + wrapInner(text) + seParts[2];
            L.drawMath(el, state);
        }
        markDirty();
    } else if (seNew) el.remove();
    L.number(page);
    page.focus();
}

seInput.addEventListener('input', preview);
seInput.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); closeSourceEditor(false); }
    else if (e.key === 'Enter' && (e.metaKey || (seKind === 'math' && !isDisplay(seTarget) && !e.shiftKey))) {
        e.preventDefault(); closeSourceEditor(true);
    }
});
document.getElementById('se-apply').addEventListener('click', () => closeSourceEditor(true));
document.getElementById('se-cancel').addEventListener('click', () => closeSourceEditor(false));
document.getElementById('se-remove').addEventListener('click', () => {
    if (!seTarget) return;
    const el = seTarget; seTarget = null; se.hidden = true;
    record(); el.remove(); markDirty();
});

function insertInlineMath() {
    const sel = window.getSelection();
    const text = sel.rangeCount ? sel.toString() : '';
    record();
    const nodes = L.inlineFragment('$' + (text || 'x') + '$', page);
    insertInline(nodes);
    openSourceEditor(nodes[0], 'math', !text);
}

function insertEquation() {
    record();
    const nodes = L.renderFragment('\\begin{equation}\n  \n\\end{equation}', page);
    insertBlocks(nodes);
    openSourceEditor(nodes[0], 'math', true);
}

function insertFootnote() {
    record();
    const nodes = L.inlineFragment('\\footnote{}', page);
    insertInline(nodes);
    openSourceEditor(nodes[0], 'footnote', true);
}

// --- links -----------------------------------------------------------------------------------------------------------

const le = document.getElementById('link-editor');
const leInput = document.getElementById('le-input');
let leRange = null;

function openLinkEditor() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    leRange = sel.getRangeAt(0).cloneRange();
    const a = currentElement().closest('#page a');
    leInput.value = a ? a.getAttribute('href') : '';
    le.hidden = false;
    place(le, leRange.getBoundingClientRect());
    leInput.focus();
    leInput.select();
}

function closeLinkEditor(action) {
    le.hidden = true;
    page.focus();
    if (leRange) { const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(leRange); }
    const url = leInput.value.trim();
    if (action === 'apply' && url) {
        record();
        if (leRange && leRange.collapsed) document.execCommand('insertHTML', false, '<a href="' + escapeHtml(url) + '">' + escapeHtml(url) + '</a>');
        else document.execCommand('createLink', false, url);
        markDirty();
    } else if (action === 'remove') {
        record();
        document.execCommand('unlink');
        markDirty();
    }
    leRange = null;
}

leInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); closeLinkEditor('apply'); }
    else if (e.key === 'Escape') { e.preventDefault(); closeLinkEditor(null); }
});
document.getElementById('le-apply').addEventListener('click', () => closeLinkEditor('apply'));
document.getElementById('le-remove').addEventListener('click', () => closeLinkEditor('remove'));

// --- citations and cross-references: a searchable list -----------------------------------------------------------

const pk = document.getElementById('picker');
const pkInput = document.getElementById('pk-input');
const pkList = document.getElementById('pk-list');
let pkKind = null, pkRange = null, pkItems = [], pkIndex = 0;

function openPicker(kind) {
    const sel = window.getSelection();
    if (!sel.rangeCount || !selectionInPage()) return;
    pkKind = kind;
    pkRange = sel.getRangeAt(0).cloneRange();
    document.getElementById('pk-title').textContent = kind === 'cite' ? 'Cite' : 'Cross-reference';
    pkInput.placeholder = kind === 'cite' ? 'Search the bibliography' : 'Search sections, figures, tables, equations';
    pkInput.value = '';
    pk.hidden = false;
    place(pk, pkRange.getBoundingClientRect());
    fillPicker();
    pkInput.focus();
}

function pickerItems() {
    if (pkKind === 'cite') {
        const bib = (state && state.doc.bib) || {};
        return Object.keys(bib).map(k => ({ key: k, title: L.plain(bib[k].fields.title || k),
            sub: L.authorShort(bib[k].fields) + (bib[k].fields.year ? ', ' + L.plain(bib[k].fields.year) : '') + ' \u00b7 ' + k }));
    }
    const out = [];
    for (const h of page.querySelectorAll('h1,h2,h3,h4')) {
        if (!h.dataset.num) continue;
        out.push({ el: h, kind: 'sec', title: h.dataset.num + '  ' + h.textContent, sub: 'Section' + (h.dataset.label ? ' \u00b7 ' + h.dataset.label : '') });
    }
    for (const f of page.querySelectorAll('.dn-float')) {
        const cap = f.querySelector('.dn-caption-body');
        const table = f.dataset.counter === 'table';
        out.push({ el: f, kind: table ? 'tab' : 'fig', title: (table ? 'Table ' : 'Figure ') + (f.dataset.num || '') + (cap ? '  ' + cap.textContent : ''),
            sub: f.dataset.label || '' });
    }
    for (const m of page.querySelectorAll('.dn-math')) {
        if (!m.dataset.numbered) continue;
        const n = m.querySelector('.dn-eqnum');
        out.push({ el: m, kind: 'eq', title: 'Equation ' + (n ? n.textContent : ''), sub: m.dataset.label || '' });
    }
    return out;
}

function fillPicker() {
    const q = pkInput.value.trim().toLowerCase();
    pkItems = pickerItems().filter(it => !q || (it.title + ' ' + it.sub + ' ' + (it.key || '')).toLowerCase().includes(q)).slice(0, 60);
    pkIndex = 0;
    pkList.replaceChildren(...pkItems.map((it, i) => {
        const li = document.createElement('li');
        const t = document.createElement('div'); t.className = 'pk-t'; t.textContent = it.title;
        const s = document.createElement('div'); s.className = 'pk-s'; s.textContent = it.sub;
        li.append(t, s);
        li.addEventListener('mousedown', e => { e.preventDefault(); pkIndex = i; choosePicked(); });
        return li;
    }));
    if (!pkItems.length) {
        const li = document.createElement('li'); li.className = 'pk-empty';
        li.textContent = pkKind === 'cite' ? (Object.keys((state && state.doc.bib) || {}).length ? 'No match.' : 'No .bib file: add one to the project, and \\bibliography{} to the document.') : 'Nothing numbered to refer to yet.';
        pkList.appendChild(li);
    }
    highlightPicked();
}

function highlightPicked() { Array.from(pkList.children).forEach((li, i) => li.classList.toggle('on', i === pkIndex)); }

function closePicker() { pk.hidden = true; pkKind = null; page.focus(); }

function choosePicked() {
    const it = pkItems[pkIndex];
    const kind = pkKind;
    closePicker();
    if (!it) return;
    const sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(pkRange);
    record();
    // a citation right after a word is tied to it (word~\cite{...}); a reference after a word gets a space
    const before = charBefore();
    if (kind === 'cite') {
        const nat = state.doc.cites && state.doc.cites.style === 'authoryear';
        insertInline(L.inlineFragment((/[\p{L}\p{N}.,;:)\]]/u.test(before) && !nat ? '~' : '') + (nat ? '\\citep{' : '\\cite{') + it.key + '}', page));
        return;
    }
    const key = labelOf(it);
    const lead = (/\S/.test(before) && !/[(\[~]/.test(before) ? ' ' : '') + { sec: 'Section~', fig: 'Figure~', tab: 'Table~', eq: '' }[it.kind];
    insertInline(L.inlineFragment(lead + (it.kind === 'eq' ? '\\eqref{' : '\\ref{') + key + '}', page));
}

/** The character before the caret ('' at the start of a block). */
function charBefore() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return '';
    const r = sel.getRangeAt(0);
    if (r.startContainer.nodeType === 3 && r.startOffset > 0) return r.startContainer.data[r.startOffset - 1];
    const prev = r.startContainer.nodeType === 3 ? r.startContainer.previousSibling : r.startContainer.childNodes[r.startOffset - 1];
    return prev ? (prev.textContent || 'x').slice(-1) : '';
}

/** The label of a heading, figure, table or equation, made (from its title) when it has none. */
function labelOf(it) {
    const el = it.el;
    if (el.dataset.label) return el.dataset.label;
    const text = it.kind === 'sec' ? el.textContent : it.kind === 'eq' ? 'eq' : ((el.querySelector('.dn-caption-body') || {}).textContent || it.kind);
    const key = uniqueLabel(it.kind + ':' + slug(text));
    if (it.kind === 'sec') el.dataset.after = (el.dataset.after || '') + '\n\\label{' + key + '}';
    else {
        // just before \end{...}: the figure's edited parts sit earlier in its source and keep their places
        const src = el.dataset.tex, at = src.lastIndexOf('\\end{');
        const line = src.lastIndexOf('\n', at - 1) + 1;
        const indent = /^[ \t]*/.exec(src.slice(line))[0] || '  ';
        const lineStart = /^[ \t]*$/.test(src.slice(line, at)) ? line : at;
        el.dataset.tex = src.slice(0, lineStart) + (lineStart === at ? '\\label{' + key + '}' : indent + '\\label{' + key + '}\n') + src.slice(lineStart);
        if (it.kind === 'eq') L.drawMath(el, state);
    }
    el.dataset.label = key;
    return key;
}

function slug(s) { return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'x'; }

function uniqueLabel(base) {
    const used = new Set(Array.from(page.querySelectorAll('[data-label],[data-key]')).map(e => e.dataset.label || e.dataset.key));
    let k = base, n = 2;
    while (used.has(k)) k = base + '-' + n++;
    return k;
}

pkInput.addEventListener('input', fillPicker);
pkInput.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); pkIndex = Math.min(pkItems.length - 1, pkIndex + 1); highlightPicked(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); pkIndex = Math.max(0, pkIndex - 1); highlightPicked(); }
    else if (e.key === 'Enter') { e.preventDefault(); choosePicked(); }
    else if (e.key === 'Escape') { e.preventDefault(); closePicker(); }
});

// --- tables ------------------------------------------------------------------------------------------------------------

const tm = document.getElementById('table-maker');
let tmRange = null;

function openTableMaker() {
    const sel = window.getSelection();
    tmRange = sel.rangeCount && selectionInPage() ? sel.getRangeAt(0).cloneRange() : null;
    tm.hidden = false;
    place(tm, tmRange ? tmRange.getBoundingClientRect() : toolbar.getBoundingClientRect());
    document.getElementById('tm-rows').focus();
}

function makeTable() {
    tm.hidden = true;
    const rows = Math.max(1, Math.min(60, +document.getElementById('tm-rows').value || 3));
    const cols = Math.max(1, Math.min(20, +document.getElementById('tm-cols').value || 3));
    const caption = document.getElementById('tm-caption').checked;
    if (tmRange) { const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(tmRange); }
    page.focus();
    record();
    const line = Array(cols).fill('').join(' & ');
    const body = ['    \\hline'].concat(Array.from({ length: rows }, (_, i) => '    ' + line + ' \\\\' + (i === 0 ? '\n    \\hline' : ''))).concat(['    \\hline']).join('\n');
    const tabular = '\\begin{tabular}{' + 'l'.repeat(cols) + '}\n' + body + '\n  \\end{tabular}';
    const tex = caption ? '\\begin{table}[h]\n  \\centering\n  \\caption{Caption.}\n  ' + tabular + '\n\\end{table}'
        : '\\begin{center}\n  ' + tabular + '\n\\end{center}';
    const nodes = L.renderFragment(tex, page);
    insertBlocks(nodes);
    const cell = nodes[0].querySelector('td');
    if (cell) { const r = document.createRange(); r.selectNodeContents(cell); r.collapse(true); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); }
}
document.getElementById('tm-make').addEventListener('click', makeTable);
document.getElementById('tm-cancel').addEventListener('click', () => { tm.hidden = true; page.focus(); });
tm.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); makeTable(); } else if (e.key === 'Escape') { tm.hidden = true; page.focus(); } });

function currentCell() {
    const td = currentElement().closest('#page table.dn-tabedit td');
    return td || null;
}

/** Add or delete a row or column of the table the caret is in. */
function tableOp(op) {
    const td = currentCell();
    if (!td || !op) return;
    const tr = td.parentElement, table = td.closest('table');
    const col = Array.from(tr.children).indexOf(td);
    const rows = Array.from(table.querySelectorAll('tr'));
    record();
    const blankCell = align => { const c = document.createElement('td'); c.contentEditable = 'true'; c.style.textAlign = align || 'left'; return c; };
    if (op === 'row-above' || op === 'row-below') {
        const fresh = document.createElement('tr');
        fresh.dataset.before = ''; fresh.dataset.end = '\\\\';
        Array.from(tr.children).forEach(c => fresh.appendChild(blankCell(c.style.textAlign)));
        if (op === 'row-above') tr.before(fresh);
        else {
            // the last row may be written without \\: the new one takes that over
            if (tr.dataset.end === '') { tr.dataset.end = '\\\\'; fresh.dataset.end = ''; }
            tr.after(fresh);
        }
    } else if (op === 'col-left' || op === 'col-right') {
        for (const r of rows) {
            const ref = r.children[col];
            const c = blankCell('left');
            if (!ref) r.appendChild(c); else if (op === 'col-left') ref.before(c); else ref.after(c);
        }
        table.dataset.spec = specWith(table.dataset.spec, col, op === 'col-left' ? 'before' : 'after');
    } else if (op === 'row-delete') {
        if (rows.length <= 1) return deleteTable(table);
        if (tr.dataset.end === '' && tr.previousElementSibling) tr.previousElementSibling.dataset.end = '';
        tr.remove();
    } else if (op === 'col-delete') {
        if (tr.children.length <= 1) return deleteTable(table);
        for (const r of rows) if (r.children[col]) r.children[col].remove();
        table.dataset.spec = specWith(table.dataset.spec, col, 'delete');
    } else if (op === 'table-delete') return deleteTable(table);
    markDirty();
}

function deleteTable(table) {
    const host = table.closest('.dn-float') || table.closest('[data-kind=tabedit]') || table;
    const env = host.parentElement && host.parentElement.classList.contains('dn-env') && host.parentElement.children.length === 1 ? host.parentElement : host;
    env.remove();
    markDirty();
}

/** A tabular spec with a column added before or after column `col`, or deleted. */
function specWith(spec, col, how) {
    const tokens = L.specTokens(spec || '');
    const cols = tokens.map((t, i) => t.column ? i : -1).filter(i => i >= 0);
    const at = cols[Math.min(col, cols.length - 1)];
    if (how === 'delete') { if (at !== undefined) tokens.splice(at, 1); }
    else if (at === undefined) tokens.push({ text: 'l', column: true });
    else tokens.splice(how === 'before' ? at : at + 1, 0, { text: 'l', column: true });
    return tokens.map(t => t.text).join('');
}

// --- pictures: a handle to size them -------------------------------------------------------------------------------

const handle = document.getElementById('picture-handle');
let picture = null;

function selectPicture(img) {
    picture = img;
    const r = img.getBoundingClientRect();
    handle.hidden = false;
    handle.style.left = (r.right + window.scrollX - 7) + 'px';
    handle.style.top = (r.bottom + window.scrollY - 7) + 'px';
}

function hidePictureHandle() { handle.hidden = true; picture = null; }

handle.addEventListener('mousedown', e => {
    if (!picture) return;
    e.preventDefault();
    const img = picture, fig = img.closest('.dn-float');
    const startX = e.clientX, startW = img.getBoundingClientRect().width, full = fig.getBoundingClientRect().width;
    record();
    const move = ev => {
        const w = Math.max(full * 0.1, Math.min(full, startW + ev.clientX - startX));
        img.style.width = (w / full * 100) + '%';
        selectPicture(img);
    };
    const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        const frac = img.getBoundingClientRect().width / full;
        img.dataset.opts = L.withWidth(img.dataset.opts, frac);
        L.sizeGraphic(img, img.dataset.opts);
        selectPicture(img);
        markDirty();
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
});
window.addEventListener('scroll', () => { if (picture) selectPicture(picture); layoutMargin(); }, { passive: true });
window.addEventListener('resize', () => {
    if (fitPaper()) schedulePaginate(100);
    if (picture) selectPicture(picture);
    layoutMargin();
});

// --- suggesting: edits as tracked changes (\added, \deleted) -------------------------------------------------------

function me() { return (state && state.me) || { id: 'me', name: 'Me' }; }

function setMode(m) {
    mode = m === 'suggest' ? 'suggest' : 'edit';
    document.getElementById('mode').classList.toggle('on', mode === 'suggest');
    document.body.classList.toggle('suggesting', mode === 'suggest');
    post('mode', { mode });
}

function mine(el, cls) {
    const c = el && el.closest('#page .' + cls);
    return c && c.dataset.id === me().id ? c : null;
}

function suggestInput(e) {
    const t = e.inputType;
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    if (t === 'insertText' || t === 'insertReplacementText') {
        e.preventDefault();
        let r = sel.getRangeAt(0);
        if (!r.collapsed) { markDeleted(r, 'forward'); r = sel.getRangeAt(0); }
        const text = e.data !== null && e.data !== undefined ? e.data : (e.dataTransfer && e.dataTransfer.getData('text/plain')) || '';
        if (!text) return;
        const at = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
        const own = mine(at, 'dn-added');
        const node = document.createTextNode(text);
        if (own) r.insertNode(node);
        else {
            const ins = document.createElement('ins');
            ins.className = 'dn-added'; ins.dataset.id = me().id; ins.dataset.author = me().name;
            ins.appendChild(node);
            r.insertNode(ins);
        }
        r.setStart(node, node.length); r.collapse(true);
        sel.removeAllRanges(); sel.addRange(r);
        node.parentElement.normalize();
        markDirty();
        return;
    }
    if (t.startsWith('delete')) {
        e.preventDefault();
        const dir = /Backward/.test(t) ? 'backward' : 'forward';
        if (sel.isCollapsed) sel.modify('extend', dir, /Word/.test(t) ? 'word' : /Line|Soft|Hard/.test(t) ? 'lineboundary' : 'character');
        if (sel.isCollapsed) return;
        markDeleted(sel.getRangeAt(0), dir);
        markDirty();
    }
}

/** A stretch of the page marked deleted (my own suggested text in it is just removed); the caret goes to the
 *  stretch's start (deleting backwards) or end. */
function markDeleted(range, dir) {
    const nodes = textNodesIn(range);
    let first = null, last = null;
    for (const { node, from, to } of nodes) {
        if (!editable(node)) continue;
        let n = node;
        if (to < n.length) n.splitText(to);
        if (from > 0) n = n.splitText(from);
        if (mine(n.parentElement, 'dn-added')) { const keep = n.previousSibling || n.nextSibling || n.parentElement; n.remove(); last = keep; first = first || keep; continue; }
        if (n.parentElement.closest('#page del.dn-deleted, #page .dn-replaced del')) { first = first || n; last = n; continue; }
        const del = document.createElement('del');
        del.className = 'dn-deleted'; del.dataset.id = me().id; del.dataset.author = me().name;
        n.replaceWith(del);
        del.appendChild(n);
        mergeWithNeighbours(del);
        first = first || del; last = del;
    }
    const sel = window.getSelection();
    const r = document.createRange();
    const target = dir === 'backward' ? first : last;
    if (target && target.isConnected) {
        if (dir === 'backward') r.setStartBefore(target.closest ? (target.closest('del.dn-deleted') || target) : target);
        else r.setStartAfter(target.closest ? (target.closest('del.dn-deleted') || target) : target);
        r.collapse(true);
        sel.removeAllRanges(); sel.addRange(r);
    }
}

function mergeWithNeighbours(el) {
    for (const side of ['previousSibling', 'nextSibling']) {
        const o = el[side];
        if (o && o.nodeType === 1 && o.tagName === el.tagName && o.className === el.className && o.dataset.id === el.dataset.id) {
            if (side === 'previousSibling') { while (el.firstChild) o.appendChild(el.firstChild); el.remove(); el = o; }
            else { while (o.firstChild) el.appendChild(o.firstChild); o.remove(); }
        }
    }
    el.normalize();
    return el;
}

/** The text nodes a range covers, with the part of each it covers. */
function textNodesIn(range) {
    const out = [];
    const rootNode = range.commonAncestorContainer.nodeType === 3 ? range.commonAncestorContainer.parentNode : range.commonAncestorContainer;
    const w = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (!range.intersectsNode(n)) continue;
        const from = n === range.startContainer ? range.startOffset : 0;
        const to = n === range.endContainer ? range.endOffset : n.length;
        if (to > from) out.push({ node: n, from, to });
    }
    return out;
}

function unwrap(el) { const parent = el.parentNode; while (el.firstChild) parent.insertBefore(el.firstChild, el); el.remove(); parent.normalize(); }

/** Accept or reject one tracked change. */
function resolveChange(el, accept) {
    record();
    if (el.classList.contains('dn-added')) { if (accept) unwrap(el); else el.remove(); }
    else if (el.classList.contains('dn-deleted')) { if (accept) el.remove(); else unwrap(el); }
    else if (el.classList.contains('dn-replaced')) {
        const keep = el.querySelector(accept ? ':scope > ins' : ':scope > del');
        if (keep) { el.before(...Array.from(keep.childNodes)); }
        el.remove();
    }
    markDirty();
}

function resolveAll(accept) {
    const all = Array.from(page.querySelectorAll('.dn-added:not(.dn-replaced ins), .dn-deleted:not(.dn-replaced del), .dn-replaced'));
    if (!all.length) return;
    record();
    for (const el of all) {
        if (el.classList.contains('dn-added')) { if (accept) unwrap(el); else el.remove(); }
        else if (el.classList.contains('dn-deleted')) { if (accept) el.remove(); else unwrap(el); }
        else { const keep = el.querySelector(accept ? ':scope > ins' : ':scope > del'); if (keep) el.before(...Array.from(keep.childNodes)); el.remove(); }
    }
    markDirty();
}

// --- comments: \highlight[comment={...}]{text} and \comment{...}, shown in the margin -----------------------------

function addComment() {
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed || !selectionInPage()) return;
    let r = sel.getRangeAt(0);
    // a comment's text stays in one paragraph
    const block = (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement).closest('p, li, h1, h2, h3, h4, h5, td, figcaption, [data-field]');
    if (block && !block.contains(r.endContainer)) { r = r.cloneRange(); r.setEnd(block, block.childNodes.length); }
    record();
    const mark = document.createElement('mark');
    mark.className = 'dn-highlight'; mark.dataset.id = me().id; mark.dataset.author = me().name; mark.dataset.comment = '';
    mark.appendChild(r.extractContents());
    r.insertNode(mark);
    sel.removeAllRanges();
    markDirty();
    layoutMargin();
    const card = margin.querySelector('.card[data-n="' + Array.from(page.querySelectorAll('mark.dn-highlight, .dn-cmt, .dn-added, .dn-deleted, .dn-replaced')).indexOf(mark) + '"]');
    if (card) editCard(card, mark);
}

/** The margin: a card beside each comment and suggestion, at its height on the page. */
function layoutMargin() {
    // not while a comment is being typed: drawing the cards again would take its text box away
    if (margin.querySelector('textarea')) return;
    const marks = Array.from(page.querySelectorAll('mark.dn-highlight, .dn-cmt, .dn-added, .dn-deleted, .dn-replaced'))
        .filter(el => !el.closest('.dn-replaced') || el.classList.contains('dn-replaced'));
    if (document.body.classList.contains('has-margin') !== marks.length > 0) {
        document.body.classList.toggle('has-margin', marks.length > 0);
        if (fitPaper()) schedulePaginate(0);
    }
    margin.replaceChildren();
    if (!marks.length) return;
    const top0 = margin.getBoundingClientRect().top;
    let floor = 0;
    const all = Array.from(page.querySelectorAll('mark.dn-highlight, .dn-cmt, .dn-added, .dn-deleted, .dn-replaced'));
    for (const el of marks) {
        const card = document.createElement('div');
        card.className = 'card';
        card.dataset.n = String(all.indexOf(el));
        const who = document.createElement('div');
        who.className = 'who';
        who.textContent = el.dataset.author || el.dataset.id || 'Comment';
        if (el.style.getPropertyValue('--author')) card.style.setProperty('--author', el.style.getPropertyValue('--author'));
        const body = document.createElement('div');
        body.className = 'body';
        const buttons = document.createElement('div');
        buttons.className = 'buttons';
        const button = (text, tip, f) => { const b = document.createElement('button'); b.textContent = text; b.title = tip; b.addEventListener('click', ev => { ev.stopPropagation(); f(); }); buttons.appendChild(b); };
        if (el.classList.contains('dn-highlight') || el.classList.contains('dn-cmt')) {
            card.classList.add('comment');
            body.textContent = L.plain(el.dataset.comment || '') || (el.classList.contains('dn-cmt') ? '' : 'Comment…');
            button('Edit', 'Edit the comment', () => editCard(card, el));
            button('Resolve', 'Remove the comment (the text stays)', () => { record(); if (el.classList.contains('dn-cmt')) el.remove(); else unwrap(el); markDirty(); });
            card.addEventListener('dblclick', () => editCard(card, el));
        } else {
            card.classList.add('suggestion');
            const quote = s => '\u201c' + (s.length > 60 ? s.slice(0, 57) + '\u2026' : s) + '\u201d';
            if (el.classList.contains('dn-added')) body.textContent = 'Added ' + quote(el.textContent);
            else if (el.classList.contains('dn-deleted')) body.textContent = 'Deleted ' + quote(el.textContent);
            else body.textContent = 'Replaced ' + quote((el.querySelector('del') || {}).textContent || '') + ' with ' + quote((el.querySelector('ins') || {}).textContent || '');
            button('\u2713', 'Accept', () => resolveChange(el, true));
            button('\u2715', 'Reject', () => resolveChange(el, false));
        }
        card.append(who, body, buttons);
        card.addEventListener('mouseenter', () => el.classList.add('dn-hot'));
        card.addEventListener('mouseleave', () => el.classList.remove('dn-hot'));
        card.addEventListener('click', () => { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); });
        margin.appendChild(card);
        const want = el.getBoundingClientRect().top - top0;
        const top = Math.max(want, floor);
        card.style.top = top + 'px';
        floor = top + card.offsetHeight + 8;
    }
}

function editCard(card, el) {
    const body = card.querySelector('.body');
    const ta = document.createElement('textarea');
    ta.value = L.plain(el.dataset.comment || '');
    body.replaceChildren(ta);
    ta.focus({ preventScroll: true });
    let finished = false;
    const done = save => {
        if (finished) return;
        finished = true;
        if (save) {
            record();
            const text = ta.value.trim();
            const tex = L.escapeText(text, { prev: ' ' });
            if (el.classList.contains('dn-cmt')) {
                const id = el.dataset.id;
                el.dataset.tex = '\\comment' + (id ? '[id=' + id + ']' : '') + '{' + tex + '}';
            }
            el.dataset.comment = tex;
            markDirty();
        }
        ta.remove();
        layoutMargin();
    };
    ta.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); done(true); }
        else if (e.key === 'Escape') { e.preventDefault(); done(false); }
    });
    ta.addEventListener('blur', () => done(true));
}

// --- find and replace -------------------------------------------------------------------------------------------------

const find = document.getElementById('find');
const findInput = document.getElementById('find-input');
const replaceInput = document.getElementById('replace-input');
const findCount = document.getElementById('find-count');
let matches = [], current = -1;

function openFind() {
    find.hidden = false;
    const sel = window.getSelection();
    if (sel.rangeCount && selectionInPage() && !sel.isCollapsed && sel.toString().length < 80) findInput.value = sel.toString();
    findInput.focus();
    findInput.select();
    runFind();
}

function closeFind() {
    find.hidden = true;
    matches = []; current = -1;
    if (window.CSS && CSS.highlights) CSS.highlights.delete('dn-find');
    page.focus();
}

function runFind() {
    matches = [];
    const q = findInput.value;
    const caseful = document.getElementById('find-case').checked;
    if (q) {
        const needle = caseful ? q : q.toLowerCase();
        const w = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
        for (let n = w.nextNode(); n; n = w.nextNode()) {
            if (!editable(n) || n.parentElement.closest('.katex, .dn-chrome')) continue;
            const hay = caseful ? n.data : n.data.toLowerCase();
            for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) {
                const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + q.length);
                matches.push(r);
            }
        }
    }
    if (window.CSS && CSS.highlights && window.Highlight) CSS.highlights.set('dn-find', new Highlight(...matches));
    current = matches.length ? Math.max(0, Math.min(current, matches.length - 1)) : -1;
    showCurrent(false);
}

function showCurrent(select) {
    findCount.textContent = matches.length ? (current + 1) + ' of ' + matches.length : (findInput.value ? 'No matches' : '');
    if (current < 0) return;
    const r = matches[current];
    const rect = r.getBoundingClientRect();
    if (rect.top < 80 || rect.bottom > window.innerHeight - 20) window.scrollBy({ top: rect.top - window.innerHeight / 2, behavior: 'smooth' });
    if (select) { const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); }
    if (window.CSS && CSS.highlights && window.Highlight) CSS.highlights.set('dn-find-current', new Highlight(r));
}

function stepFind(d) {
    if (!matches.length) return;
    current = (current + d + matches.length) % matches.length;
    showCurrent(true);
}

function replaceOne() {
    if (current < 0) return;
    const r = matches[current];
    record();
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    if (mode === 'suggest') { markDeleted(r, 'forward'); }
    else r.deleteContents();
    const t = document.createTextNode(replaceInput.value);
    const at = window.getSelection().getRangeAt(0);
    if (mode === 'suggest') {
        const ins = document.createElement('ins'); ins.className = 'dn-added'; ins.dataset.id = me().id; ins.dataset.author = me().name;
        ins.appendChild(t); at.insertNode(ins);
    } else at.insertNode(t);
    markDirty();
    runFind();
}

function replaceAll() {
    if (!matches.length) return;
    record();
    for (const r of matches.slice().reverse()) {
        r.deleteContents();
        r.insertNode(document.createTextNode(replaceInput.value));
    }
    page.normalize();
    markDirty();
    runFind();
}

findInput.addEventListener('input', () => { current = 0; runFind(); });
findInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); } });
replaceInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); replaceOne(); } });
document.getElementById('find-case').addEventListener('change', runFind);
document.getElementById('find-prev').addEventListener('click', () => stepFind(-1));
document.getElementById('find-next').addEventListener('click', () => stepFind(1));
document.getElementById('find-replace').addEventListener('click', replaceOne);
document.getElementById('find-all').addEventListener('click', replaceAll);
document.getElementById('find-close').addEventListener('click', closeFind);

// --- the outline and the word count, for the app's sidebar and status --------------------------------------------------

function scheduleOutline(delay) {
    clearTimeout(outlineTimer);
    outlineTimer = setTimeout(sendOutline, delay === undefined ? 700 : delay);
}

function sendOutline() {
    const items = Array.from(page.querySelectorAll('h1,h2,h3,h4,h5')).map((h, i) => ({
        index: i, level: +h.tagName[1], num: h.dataset.num || '', text: h.textContent.trim() }));
    const c = countText(page, null);
    post('outline', { items, words: c.words, chars: c.chars });
    updateChanges();
}

const NOT_COUNTED = '.katex, .dn-raw, .dn-comment, .dn-chrome, .dn-verbatim, .dn-references, .dn-deleted, .dn-old, .dn-label, .dn-eqnum, .dn-caption-num, .dn-margin';

/** Words and characters (with the spaces between words) of the text under `root`, or of the part of it in `range`:
 *  not maths, comments, LaTeX shown as written, or deleted suggestions. */
function countText(root, range) {
    let words = 0, chars = 0, gap = false;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (range && !range.intersectsNode(n)) continue;
        if (n.parentElement.closest(NOT_COUNTED)) continue;
        let t = n.data;
        if (range) {
            if (n === range.endContainer) t = t.slice(0, range.endOffset);
            if (n === range.startContainer) t = t.slice(range.startOffset);
        }
        const m = t.match(/[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu);
        if (m) words += m.length;
        // spaces collapsed as on the page; one between text nodes that a space separates
        const s = t.replace(/\s+/g, ' ');
        const body = s.trim();
        if (!body) { if (s) gap = true; continue; }
        if (chars && (gap || /^\s/.test(s))) chars++;
        chars += Array.from(body).length;
        gap = /\s$/.test(s);
    }
    return { words, chars };
}

/** Where a selection on the page is in the source, for the source pane to select too: the blocks it touches
 *  ({file, from, to}), or all of the main file ({all}) when it is the whole page. */
function sourceSpan(r) {
    const whole = document.createRange();
    whole.selectNodeContents(page);
    const t = r.toString().trim();
    if (t && t === whole.toString().trim()) return { all: true };
    const tops = Array.from(page.querySelectorAll('[data-from]')).filter(el =>
        (el.parentNode === page || el.parentNode.classList.contains('dn-include')) && r.intersectsNode(el));
    if (!tops.length) return {};
    const file = tops[0].dataset.file || state.doc.path;
    const same = tops.filter(el => (el.dataset.file || state.doc.path) === file);
    const a = same[0], b = same[same.length - 1];
    let from = +a.dataset.from, to = +b.dataset.to;
    // the words selected, found in their blocks' source; the blocks whole when they aren't
    if (a.contains(r.startContainer)) { const k = sourceOffsetOf(a, r.startContainer, r.startOffset); if (k >= from) from = k; }
    if (b.contains(r.endContainer)) { const k = sourceOffsetOf(b, r.endContainer, r.endOffset); if (k >= 0 && k <= to && k > from) to = k; }
    return { file, from, to };
}

// the selection's words and characters, for the header (nothing selected: the document's)
let selectionTimer = null;
// a selection put on the page from the source pane (selectSource): not counted as the page's
let mirrored = false, mirrorShown = false, mirrorTimer = null;
document.addEventListener('selectionchange', () => {
    clearTimeout(selectionTimer);
    if (mirrored) return;
    mirrorShown = false;
    selectionTimer = setTimeout(() => {
        if (!(page.contains(document.activeElement) || document.activeElement === page)) return;
        const sel = window.getSelection();
        const r = sel.rangeCount && selectionInPage() && !sel.isCollapsed ? sel.getRangeAt(0) : null;
        const c = r ? countText(page, r) : { words: 0, chars: 0 };
        post('selection', Object.assign(c, r ? sourceSpan(r) : {}));
    }, 150);
});

// --- the agent: a passage to work on, and its edits as suggestions ----------------------------------------------------

const ask = document.getElementById('ask');
const askInput = document.getElementById('ask-input');
let askRange = null;

function openAsk() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !page.contains(sel.anchorNode)) return;
    askRange = sel.getRangeAt(0).cloneRange();
    // nothing selected: the paragraph the caret is in
    if (askRange.collapsed) {
        const b = currentBlock();
        if (b) askRange.selectNodeContents(b);
    }
    ask.hidden = false;
    place(ask, askRange.getBoundingClientRect());
    askInput.value = '';
    askInput.focus();
}

function sendAsk(prompt, noEdit) {
    ask.hidden = true;
    const r = askRange;
    askRange = null;
    if (!r || !prompt.trim()) { page.focus(); return; }
    const blockOf = n => { const e = n.nodeType === 1 ? n : n.parentElement; return e && e.closest('[data-from]'); };
    const a = blockOf(r.startContainer), b = blockOf(r.endContainer);
    const file = a ? (a.dataset.file || state.doc.path) : state.doc.path;
    const end = b && (b.dataset.file || state.doc.path) === file ? b : a;
    post('ask', { prompt: prompt.trim(), noEdit: !!noEdit, text: r.toString().replace(/\s+/g, ' ').trim(), file,
        from: a ? +a.dataset.from : -1, to: end ? +end.dataset.to : -1 });
    page.focus();
}

askInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAsk(askInput.value, false); }
    else if (e.key === 'Escape') { e.preventDefault(); ask.hidden = true; page.focus(); }
});
for (const b of ask.querySelectorAll('[data-ask]')) b.addEventListener('click', () => sendAsk(b.dataset.ask, b.hasAttribute('data-noedit')));
document.getElementById('ask-send').addEventListener('click', () => sendAsk(askInput.value, false));
document.getElementById('ask-cancel').addEventListener('click', () => { ask.hidden = true; page.focus(); });

// drawings of other versions, out of sight, to compare with the page
const scratch = document.createElement('div');
scratch.style.display = 'none';
document.body.appendChild(scratch);

function drawHidden(v) {
    const el = document.createElement('div');
    scratch.appendChild(el);
    L.render(L.parse(v.tex, { path: v.path || state.doc.path, files: v.files || {}, bibs: v.bibs || lastOpts.bibs || {} }), el,
        { katex: window.katex, base: lastOpts.base || '', me: null });
    return el;
}

/** Their edits (from `base` to `theirs`), marked on the page as suggestions by `author`, then sent to the app. */
function suggestEdits(b, t, author, opts) {
    record();
    state.authorNames = Object.assign(state.authorNames || {}, { [author.id]: { name: author.name, color: author.color } }, (opts && opts.authors) || {});
    const r = window.DNMerge.suggest(page, b, t, author, opts);
    // the preamble (packages, the title): theirs, when mine is still the one they started from
    const bs = b._dnState, ts = t._dnState;
    if (bs && ts && bs.doc.pre !== ts.doc.pre) {
        if (state.doc.pre === bs.doc.pre) { state.doc.pre = ts.doc.pre; r.direct.push('the preamble'); }
        else r.skipped.push('the preamble');
    }
    const mineIncludes = new Set(Array.from(page.querySelectorAll('.dn-include')).map(e => e.dataset.path));
    const theirIncludes = Array.from(t.querySelectorAll('.dn-include')).map(e => e.dataset.path);
    r.newIncludes = theirIncludes.filter(p => !mineIncludes.has(p));
    scratch.innerHTML = '';
    L.number(page);
    layoutMargin();
    markDirty();
    r.files = sync();
    return r;
}

Object.assign(window.DN, {
    /** Edits made elsewhere (an agent in the terminal): base and theirs are {tex, path, files, bibs}, the project as it
     *  was and as they left it. author: {id, name, color}. Returns {suggested, direct, skipped, files, newIncludes}. */
    suggestFrom(base, theirs, author) {
        const b = drawHidden(base), t = drawHidden(theirs);
        return suggestEdits(b, t, author, { whole: true, labels: true });
    },
    /** A .docx (its XML parts) as LaTeX, for a new document: {body, author, authors}. */
    wordToLatex(parts) { return window.DNDocx.read(parts, { DOMParser: window.DOMParser }); },
    /** The page as the parts of a .docx (docx.js). */
    exportWord(opts) { return window.DNDocx.write(page, Object.assign({ katex: window.katex }, opts || {})); },
    /** A co-author's .docx (its XML parts), as suggestions: against `sent` (the parts of the .docx that went out),
     *  else against the page as it is. Returns what suggestEdits does, and {author, id} of the .docx. */
    importWord(theirs, sent) {
        const cites = {};
        for (const c of page.querySelectorAll('.dn-cite')) {
            const keys = (c.dataset.keys || '').split(',').map(x => x.trim());
            const nums = c.textContent.replace(/[[\]]/g, '').split(',').map(x => x.trim());
            keys.forEach((k, i) => { if (/^\d+$/.test(nums[i] || '')) cites[nums[i]] = k; });
        }
        const headings = {};
        for (const h of page.querySelectorAll('h1,h2,h3,h4,h5,h6')) if (h.dataset.cmd && !headings[h.tagName[1]]) headings[h.tagName[1]] = h.dataset.cmd;
        const ctx = { cites, headings, DOMParser: window.DOMParser };
        const pre = state.doc.pre;
        const asTex = r => ({ tex: pre + '\n' + r.body + '\\end{document}\n', path: state.doc.path });
        const th = window.DNDocx.read(theirs, ctx);
        const t = drawHidden(asTex(th));
        const b = sent ? drawHidden(asTex(window.DNDocx.read(sent, ctx))) : page.cloneNode(true);
        const name = th.author || 'Word';
        let id = window.DNDocx.initials(name);
        if (state.me && state.me.id === id) id += '2';
        const authors = {};
        for (const [k, v] of Object.entries(th.authors)) authors[k] = { name: v };
        const r = suggestEdits(b, t, { id, name }, { whole: false, authors });
        r.author = name; r.id = th.id;
        return r;
    },
});

// --- popovers close on a click elsewhere -------------------------------------------------------------------------------

document.addEventListener('mousedown', e => {
    if (!se.hidden && !se.contains(e.target) && seTarget && !seTarget.contains(e.target)) closeSourceEditor(true);
    if (!le.hidden && !le.contains(e.target)) closeLinkEditor(null);
    if (!pk.hidden && !pk.contains(e.target)) closePicker();
    if (!tm.hidden && !tm.contains(e.target) && !e.target.closest('[data-cmd=table]')) tm.hidden = true;
    if (!ask.hidden && !ask.contains(e.target) && !e.target.closest('[data-cmd=ask]')) { ask.hidden = true; askRange = null; }
    if (!chars.hidden && !chars.contains(e.target)) chars.hidden = true;
    if (!handle.hidden && e.target !== handle && !(e.target.closest && e.target.closest('img.dn-graphic'))) hidePictureHandle();
});

post('ready');
})();
