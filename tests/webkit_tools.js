// The font menu, the Insert menu, special characters and the selection's count, on the sample document. Run by
// tests/run_webkit.sh tools (the app then reports the header's counts, the messages and the redline exports).
const page = document.getElementById('page');
const wait = ms => new Promise(r => setTimeout(r, ms));
for (let i = 0; i < 100 && !page.childNodes.length; i++) await wait(100);
const fonts = document.getElementById('font-family');
const optionsOf = label => Array.from(fonts.querySelectorAll('optgroup')).filter(g => g.label.startsWith(label)).flatMap(g => Array.from(g.querySelectorAll("option")).map(o => o.value));
for (let i = 0; i < 50 && !optionsOf('From Microsoft Office').length; i++) await wait(100);
const out = { mac: optionsOf('On this Mac').length, office: optionsOf('From Microsoft Office').includes('Aptos'), gyre: optionsOf('TeX fonts') };

// the document's font, from the menu
const family = optionsOf('On this Mac').includes('Avenir Next') ? 'Avenir Next' : 'Helvetica';
fonts.value = family;
fonts.dispatchEvent(new Event('change'));
for (let i = 0; i < 30 && !page.style.fontFamily.includes(family); i++) await wait(100);
out.pageFont = page.style.fontFamily;
out.menuShows = fonts.value;

function caretAfter(needle) {
    const w = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
        const i = n.data.indexOf(needle);
        if (i < 0) continue;
        const r = document.createRange(); r.setStart(n, i + needle.length); r.collapse(true);
        window.getSelection().removeAllRanges(); window.getSelection().addRange(r);
        return r;
    }
    throw new Error('no ' + needle);
}

// Insert ▸ Theorem, typed over; a horizontal line from the toolbar's menu; special characters
page.focus();
caretAfter('given in');
DN.insert('theorem');
document.execCommand('insertText', false, 'Every sample mean is unbiased.');
const ins = document.getElementById('insert');
ins.value = 'hrule';
ins.dispatchEvent(new Event('change'));
caretAfter('when it doesn');
DN.insert('chars');
out.charsShown = !document.getElementById('chars').hidden;
const button = t => Array.from(document.querySelectorAll('#chars-grid button')).find(b => b.textContent === t);
button('±').click();
button('é').click();
document.getElementById('chars').hidden = true;

// a selection, counted in the header
const w = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
for (let n = w.nextNode(); n; n = w.nextNode()) {
    const i = n.data.indexOf('The sample mean is');
    if (i < 0) continue;
    const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 'The sample mean is'.length);
    window.getSelection().removeAllRanges(); window.getSelection().addRange(r);
    break;
}
await wait(500);
out.save = true;
return out;
