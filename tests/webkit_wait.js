// The page drawn, nothing edited: for the tests where the app does the work (an agent's edits, Word, arXiv).
// Run by tests/run_webkit.sh.
const page = document.getElementById('page');
for (let i = 0; i < 100 && !page.childNodes.length; i++) await new Promise(r => setTimeout(r, 100));
return { blocks: page.children.length };
