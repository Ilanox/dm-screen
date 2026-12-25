/* Bringing pages in from other wikis. wiki.html loads this only when the DM presses Import.

   readFiles(files) and readLink(address, env) both answer { from, notes, pages, before }; before(chosen), if there, has to run
   before finish(). env: { pictures: yes or no, fetchPages(addresses): their HTML, through the job in github/fetch.yml }. A page here is
   { title, cat, keys, blocks | load(), secret, dm, empty }:
     blocks  the text in the same tree wiki.html keeps. Two things in it are not finished yet: a link to a page has
             attrs.ref (one of the target's keys) and a picture can have attrs.file (a function that gives the file)
     keys    what other pages may call this one: its title, its number on the old site, its path in the zip
     secret  blocks that only the DM was meant to see; they become a page of their own
     dm      the whole page was private on the other site
   finish() turns the chosen ones into real pages. What was read never becomes HTML in the wiki: it is taken apart in a
   document that runs nothing, and only the kinds of blocks written here are kept. */

const text = (s, marks) => ({ type: 'text', text: s, ...(marks?.length ? { marks } : {}) });
const para = (...c) => ({ type: 'paragraph', ...(c.length ? { content: c } : {}) });
const head = (s, level = 2) => ({ type: 'heading', attrs: { level }, content: [text(s)] });
const norm = s => String(s ?? '').trim().replace(/[\s_]+/g, ' ').toLowerCase();
const isWeb = u => /^https?:\/\//i.test(u || '');
const isPic = p => /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(p);
const oops = t => new Error(t);

/* ═════════ keeping the tree valid ═════════ */
const same = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);
function tidyInline(list) {
  const out = [];
  for (const n of list || []) {
    if (n.type === 'hardBreak') { if (out.length) out.push({ type: 'hardBreak' }); continue; }
    if (n.type !== 'text' || !n.text) continue;
    const last = out.at(-1), t = !last || last.type === 'hardBreak' || / $/.test(last.text) ? n.text.replace(/^[ \n\t]+/, '') : n.text;
    if (!t) continue;
    if (last?.type === 'text' && same(last.marks, n.marks)) last.text += t; else out.push(text(t, n.marks));
  }
  while (out.length) {   // nothing but space or empty lines at the end
    const l = out.at(-1);
    if (l.type === 'text') { l.text = l.text.replace(/[ \n\t]+$/, ''); if (l.text) break; }
    out.pop();
  }
  return out;
}
export function tidy(blocks) {
  const out = [];
  for (const n of blocks || []) {
    const kids = () => tidy(n.content);
    if (n.type === 'paragraph' || n.type === 'heading') { const c = tidyInline(n.content); if (c.length) out.push(n.type === 'heading' ? { type: 'heading', attrs: { level: n.attrs?.level === 3 ? 3 : 2 }, content: c } : para(...c)); }
    else if (n.type === 'horizontalRule') out.push({ type: n.type });
    else if (n.type === 'picture') out.push(n);
    else if (n.type === 'blockquote') { const c = kids(); if (c.length) out.push({ type: n.type, content: c }); }
    else if (n.type === 'bulletList' || n.type === 'orderedList') {
      const items = [];
      for (const li of n.content || []) { const c = tidy(li.content); if (!c.length) continue; if (c[0].type !== 'paragraph') c.unshift(para()); items.push({ type: 'listItem', content: c }); }
      if (items.length) out.push({ type: n.type, ...(n.type === 'orderedList' ? { attrs: { start: 1 } } : {}), content: items });
    } else if (n.type === 'table') {
      const rows = (n.content || []).filter(r => r.content?.length).map(r => ({ type: 'tableRow', content: r.content.map(c => { const k = tidy(c.content); return { type: c.type, attrs: { colspan: c.attrs?.colspan || 1, rowspan: c.attrs?.rowspan || 1 }, content: k.length ? k : [para()] }; }) }));
      const said = c => c.content.some(b => b.type !== 'paragraph' || b.content);
      if (!rows.some(r => r.content.some(c => c.attrs.rowspan > 1))) for (let i = rows.length; i--;) if (!rows[i].content.some(said)) rows.splice(i, 1);   // empty rows, often a header nobody filled in
      if (!rows.length) continue;
      if (rows.length === 1 && rows[0].content.length === 1) out.push(...rows[0].content[0].content.filter(b => b.content || b.type !== 'paragraph'));   // only there for the looks
      else out.push({ type: 'table', content: rows });
    }
  }
  return out;
}

/* ═════════ from HTML ═════════ */
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'IFRAME', 'NAV', 'LINK', 'META', 'HEAD', 'OBJECT', 'AUDIO', 'VIDEO', 'FOOTER']);
const JUNK = '.toc,#toc,.mw-editsection,.navbox,.noprint,.ambox,.mw-empty-elt,sup.reference,.mw-references-wrap,.references,.reflist,.quotesymbol,.mw-cite-backlink,.wikia-gallery,.catlinks,.printfooter,.mw-jump-link,.info-icon,.error';
const MARK = { B: 'bold', STRONG: 'bold', I: 'italic', EM: 'italic', CITE: 'italic', U: 'underline', INS: 'underline', S: 'strike', DEL: 'strike', STRIKE: 'strike' };
const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'ASIDE', 'ADDRESS', 'CENTER', 'BODY', 'DETAILS', 'DL', 'DD', 'FIELDSET', 'FORM', 'FIGCAPTION', 'TBODY', 'CAPTION']);
const inert = html => new DOMParser().parseFromString(html, 'text/html');   // runs nothing and loads nothing

/* ctx.link(href, element) gives a mark or null; ctx.picture(src, element) gives a picture's attrs or null */
export function fromHtml(html, ctx = {}) {
  const root = typeof html === 'string' ? inert(html).body : html;
  for (const e of root.querySelectorAll(JUNK)) e.remove();
  if (ctx.web) {
    for (const a of root.querySelectorAll('a[href]')) if (/\.(ogg|oga|mp3|wav)([?#/]|$)/i.test(a.getAttribute('href'))) a.remove();
    bareHeadings(root, ctx.web.pictures);
  }
  return tidy(blocksOf(root, ctx));
}
function bareHeadings(root, pictures) {   // "Gallery", "References": headings whose contents stayed behind
  const all = [...root.querySelectorAll('h1,h2,h3,h4,h5,h6')], left = [];
  for (const h of all.reverse()) {
    const next = left.findLast(x => x.tagName <= h.tagName), r = root.ownerDocument.createRange();
    r.setStartAfter(h);
    next ? r.setEndBefore(next) : r.setEndAfter(root.lastChild);
    const c = r.cloneContents();
    for (const e of c.querySelectorAll('script,style,noscript')) e.remove();
    if (!c.textContent.trim() && !(pictures && c.querySelector('img'))) h.remove(); else left.push(h);
  }
}
function blocksOf(root, ctx) {
  const out = [];
  let cur = [];
  const flush = () => { if (cur.length) out.push(para(...cur)); cur = []; };
  const add = (marks, m) => m && !marks.some(x => x.type === m.type) ? [...marks, m] : marks;
  const picture = (img, caption) => {
    const a = ctx.picture?.(img.getAttribute('data-src') || img.getAttribute('src') || '', img);
    if (a) { flush(); out.push({ type: 'picture', attrs: { side: 'wide', ...a, caption: (caption || '').trim().replace(/\s+/g, ' ').slice(0, 300) || null } }); }
  };
  const inlineOnly = e => { const r = blocksOf(e, { ...ctx, picture: null }).flatMap((b, i) => [...(i ? [text(' ')] : []), ...(b.content || []).filter(n => n.type === 'text' || n.type === 'hardBreak')]); return r.map(n => n.type === 'hardBreak' ? text(' ') : n); };
  const walk = (n, marks) => {
    if (n.nodeType === 3) { const t = n.data.replace(/[\s\u00a0]+/g, ' '); if (t) cur.push(text(t, marks)); return; }
    if (n.nodeType !== 1) return;
    const tag = n.tagName.toUpperCase(), kids = m => { for (const c of [...n.childNodes]) walk(c, m); };
    if (SKIP.has(tag)) return;
    if (tag === 'BR') cur.push({ type: 'hardBreak' });
    else if (tag === 'HR') { flush(); out.push({ type: 'horizontalRule' }); }
    else if (/^H[1-6]$/.test(tag)) { flush(); const c = inlineOnly(n); if (c.length) out.push({ type: 'heading', attrs: { level: +tag[1] < 3 ? 2 : 3 }, content: c }); }
    else if (tag === 'IMG') picture(n, '');
    else if (tag === 'FIGURE' && n.querySelectorAll('img').length === 1) picture(n.querySelector('img'), n.querySelector('figcaption')?.textContent);
    else if (tag === 'UL' || tag === 'OL') {
      flush();
      const items = [];
      for (const c of n.children) c.tagName === 'LI' ? items.push({ type: 'listItem', content: tidy(blocksOf(c, ctx)) }) : items.length && items.at(-1).content.push(...tidy(blocksOf({ childNodes: [c] }, ctx)));
      out.push({ type: tag === 'UL' ? 'bulletList' : 'orderedList', content: items });
    } else if (tag === 'BLOCKQUOTE') { flush(); out.push({ type: 'blockquote', content: blocksOf(n, ctx) }); }
    else if (tag === 'TABLE') {
      flush();
      const rows = [...n.querySelectorAll('tr')].filter(r => r.closest('table') === n);
      const span = (c, a) => Math.min(50, Math.max(1, parseInt(c.getAttribute(a)) || 1));
      out.push({ type: 'table', content: rows.map(r => ({ type: 'tableRow', content: [...r.children].filter(c => /^T[HD]$/.test(c.tagName)).map(c => ({ type: c.tagName === 'TH' ? 'tableHeader' : 'tableCell', attrs: { colspan: span(c, 'colspan'), rowspan: span(c, 'rowspan') }, content: blocksOf(c, ctx) })) })) });
    } else if (tag === 'PRE') { flush(); n.textContent.replace(/\n$/, '').split('\n').forEach((l, i) => { if (i) cur.push({ type: 'hardBreak' }); if (l) cur.push(text(l)); }); flush(); }
    else if (tag === 'DT' || tag === 'SUMMARY') { flush(); kids(add(marks, { type: 'bold' })); flush(); }
    else if (n.classList.contains('portable-infobox')) { flush(); out.push(...infobox(n, ctx)); }
    else if (tag === 'WIKI-LINK') { const m = { type: 'page', attrs: { ref: n.getAttribute('ref') } }; kids(add(marks.filter(x => x.type !== 'link'), m)); }
    else if (tag === 'A') kids(add(marks, ctx.link?.(n.getAttribute('href') || '', n) || null));
    else if (MARK[tag] && !/font-weight:\s*(normal|400)/.test(n.getAttribute('style') || '')) kids(add(marks, { type: MARK[tag] }));
    else if (BLOCK.has(tag)) { flush(); kids(marks); flush(); }
    else kids(marks);
  };
  for (const c of [...root.childNodes]) walk(c, []);
  flush();
  return out;
}
function infobox(box, ctx) {   // the box with facts at the side of a Fandom page: a picture and a table
  const out = [], img = box.querySelector('.pi-image img'), rows = [];
  const a = img && ctx.picture?.(img.getAttribute('data-src') || img.getAttribute('src') || '', img);
  if (a) out.push({ type: 'picture', attrs: { ...a, side: 'right', caption: box.querySelector('.pi-image figcaption')?.textContent.trim() || null } });
  for (const d of box.querySelectorAll('.pi-data')) {
    const l = d.querySelector('.pi-data-label')?.textContent.trim(), v = d.querySelector('.pi-data-value');
    if (l && v) rows.push({ type: 'tableRow', content: [{ type: 'tableHeader', content: [para(text(l))] }, { type: 'tableCell', content: blocksOf(v, { ...ctx, picture: null }) }] });
  }
  if (rows.length) out.push({ type: 'table', content: rows });
  return out;
}
const facts = rows => rows.length ? [{ type: 'table', content: rows.map(([k, v]) => ({ type: 'tableRow', content: [{ type: 'tableHeader', content: [para(text(String(k)))] }, { type: 'tableCell', content: [para(text(String(v)))] }] })) }] : [];

/* ═════════ from the ways other sites write text ═════════ */
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const wl = (ref, label) => `<wiki-link ref="${esc(String(ref))}">${label}</wiki-link>`;
const lines = s => s.replace(/\r\n?/g, '\n');

function mdToHtml(md) {
  const inl = s => s
    .replace(/`([^`]+)`/g, (_, c) => esc(c))
    .replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (_, f) => isPic(f.trim()) ? `<img src="${esc(f.trim())}">` : wl(f.replace(/#.*/, ''), esc(f)))
    .replace(/!\[([^\]]*)\]\(<?([^)>\s]+)>?(?:\s+"[^"]*")?\)/g, (_, alt, u) => `<figure><img src="${esc(u)}"><figcaption>${esc(alt)}</figcaption></figure>`)
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, p, l) => wl(p.replace(/#.*/, '') || p, esc(l || p.replace(/^.*\//, ''))))
    .replace(/\[([^\]]+)\]\(<?((?:[^()\s>]|\([^)]*\))+)>?(?:\s+"[^"]*")?\)/g, (_, l, u) => `<a href="${esc(u)}">${l}</a>`)
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '<b>$2</b>').replace(/(^|[^\w*])\*(?=\S)(.+?)(?<=\S)\*(?!\w)/g, '$1<i>$2</i>').replace(/(^|\W)_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, '$1<i>$2</i>').replace(/~~(.+?)~~/g, '<s>$1</s>').replace(/==(.+?)==/g, '$1');
  const L = lines(md).split('\n'), out = [], ITEM = /^(\s*)([-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
  for (let i = 0; i < L.length;) {
    let m; const l = L[i];
    if (!l.trim() || /^\s*(\^[\w-]+|%%.*%%)\s*$/.test(l)) i++;
    else if (/^\s*(```|~~~)/.test(l)) { const c = []; for (i++; i < L.length && !/^\s*(```|~~~)/.test(L[i]); i++) c.push(L[i]); i++; out.push(`<pre>\n${esc(c.join('\n'))}</pre>`); }
    else if ((m = l.match(/^(#{1,6})\s+(.*?)\s*#*$/))) { out.push(`<h${m[1].length}>${inl(m[2])}</h${m[1].length}>`); i++; }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push('<hr>'); i++; }
    else if (/^\s*>/.test(l)) { const q = []; for (; i < L.length && /^\s*>/.test(L[i]); i++) q.push(L[i].replace(/^\s*> ?/, '').replace(/^\[!\w+\][+-]?\s*/, '')); out.push(`<blockquote>${mdToHtml(q.join('\n'))}</blockquote>`); }
    else if (ITEM.test(l)) {
      const open = [];
      let h = '';
      for (; i < L.length; i++) {
        if (!(m = L[i].match(ITEM))) { if (L[i].trim() && /^\s{2,}/.test(L[i])) { h += ' ' + inl(L[i].trim()); continue; } if (!L[i].trim() && ITEM.test(L[i + 1] || '')) continue; break; }
        const d = m[1].replace(/\t/g, '    ').length, t = /\d/.test(m[2]) ? 'ol' : 'ul';
        while (open.length > 1 && d < open.at(-1)[0]) h += `</li></${open.pop()[1]}>`;
        if (!open.length || d > open.at(-1)[0] + 1) { open.push([d, t]); h += `<${t}><li>`; } else h += '</li><li>';
        h += inl(m[3]);
      }
      while (open.length) h += `</li></${open.pop()[1]}>`;
      out.push(h);
    } else if (l.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(L[i + 1] || '')) {
      const row = (s, t) => `<tr>${s.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => `<${t}>${inl(c.trim().replace(/\\\|/g, '|'))}</${t}>`).join('')}</tr>`;
      let h = row(l, 'th');
      for (i += 2; i < L.length && L[i].includes('|'); i++) h += row(L[i], 'td');
      out.push(`<table>${h}</table>`);
    } else {
      const p = [];
      for (; i < L.length && L[i].trim() && (!p.length || !/^\s*(#{1,6}\s|>|```)/.test(L[i]) && !ITEM.test(L[i])); i++) p.push(inl(L[i].trim()));
      out.push(`<p>${p.join('<br>')}</p>`);
    }
  }
  return out.join('\n');
}
/* World Anvil */
function bbToHtml(s, pics) {
  const HTML = /<(p|br|div|h\d|ul|span|b|i|strong|em)\b/i.test(s);
  let t = HTML ? lines(s) : esc(lines(s));
  t = t.replace(/@\[([^\]]+)\]\(([\w-]+):([\w-]+)\)/g, (_, l, _k, id) => wl('wa:' + id, l)).replace(/@\[([^\]]+)\]/g, (_, l) => wl(l, l))
    .replace(/\[img:(\d+|[\w-]{36})[^\]]*\]/gi, (_, id) => pics.has(id) ? `<img src="${esc(pics.get(id))}">` : '')
    .replace(/\[img(?:=|\])(https?:[^\]\[]+)\]?(?:\[\/img\])?/gi, '<img src="$1">')
    .replace(/\[url(?:=|:)([^\]]+)\]([\s\S]*?)\[\/url\]/gi, '<a href="$1">$2</a>').replace(/\[url\]([\s\S]*?)\[\/url\]/gi, '<a href="$1">$1</a>')
    .replace(/\[(\/?)(b|i|u|s|p|h[1-6]|ul|ol|li|table|tr|td|th|hr|br)(?:\|[^\]]*)?\]/gi, '<$1$2>')
    .replace(/\[(\/?)(quote|aloud)(?:\|[^\]]*)?\]/gi, '<$1blockquote>').replace(/\[(\/?)list(?:=[^\]]*)?\]/gi, '<$1ul>').replace(/\[\*\]/g, '<li>')
    .replace(/\[\/?(sup|sub|code|small|spoiler|section|container|row|col\d?|center|right|left|justify|dc|roll|size|color|font|articletoc|toc|noparse|tooltip|abbr|aside)(?:[:=|][^\]]*)?\]/gi, '')
    .replace(/\[[a-z]+:[^\]]*\]/gi, '');
  if (!HTML) t = t.replace(/\n*(<\/?(?:p|h\d|ul|ol|li|table|tr|td|th|hr|blockquote)>)\n*/gi, '$1').replace(/\n{2,}/g, '<p>').replace(/\n/g, '<br>');
  return t;
}
/* the wikitext of a MediaWiki backup */
function wikitextToHtml(s) {
  let t = lines(s).replace(/<!--[\s\S]*?-->/g, '').replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>/gi, '');
  for (let i = 0; i < 8 && /\{\{/.test(t); i++) t = t.replace(/\{\{[^{}]*\}\}/g, m => { const p = m.slice(2, -2).split('|'); return p.length === 2 && !p[1].includes('=') ? p[1] : ''; });   // templates mean nothing here
  t = t.replace(/^\{\|[\s\S]*?^\|\}/gm, '').replace(/\[\[(?:File|Image|Category|Datei|Kategorie):(?:[^\[\]]|\[\[[^\]]*\]\])*\]\]/gi, '').replace(/__[A-Z]+__/g, '')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_, p, l) => wl(p.replace(/#.*/, ''), l || p)).replace(/\[(https?:\S+)\s+([^\]]+)\]/g, '<a href="$1">$2</a>')
    .replace(/'''''(.+?)'''''/g, '<b><i>$1</i></b>').replace(/'''(.+?)'''/g, '<b>$1</b>').replace(/''(.+?)''/g, '<i>$1</i>')
    .replace(/^(={1,6})\s*(.+?)\s*\1\s*$/gm, (_, e, h) => `\n<h${e.length}>${h}</h${e.length}>\n`);
  const out = [];
  let list = null;
  for (const l of t.split('\n')) {
    const m = l.match(/^([*#]+)\s*(.*)$/), k = m && (m[1].at(-1) === '#' ? 'ol' : 'ul');
    if (list && list !== k) { out.push(`</${list}>`); list = null; }
    if (m) { if (!list) out.push(`<${list = k}>`); out.push(`<li>${m[2]}</li>`); }
    else out.push(l.trim() ? (/^<h\d/.test(l) ? l : l.replace(/^[:;]+\s*/, '') + ' ') : '<p>');
  }
  if (list) out.push(`</${list}>`);
  return out.join('\n');
}
/* Obsidian Portal writes Textile; anything that looks like HTML already is left alone */
function textileToHtml(s) {
  if (/<(p|div|h\d|ul|br)\b/i.test(s)) return s;
  const out = [];
  const inl = t => t.replace(/!(https?:[^!\s]+)!/g, '<img src="$1">').replace(/"([^"]+)":(https?:[^\s<]+)/g, '<a href="$2">$1</a>').replace(/\[\[:?([^\]|]+)(?:\s*\|\s*([^\]]+))?\]\]/g, (_, p, l) => wl(p.trim(), l || p.trim()))
    .replace(/(^|\W)\*(?=\S)([^*\n]+?)\*(?!\w)/g, '$1<b>$2</b>').replace(/(^|\W)_(?=\S)([^_\n]+?)_(?!\w)/g, '$1<i>$2</i>');
  for (const b of lines(s).split(/\n{2,}/)) {
    let m;
    if ((m = b.match(/^h([1-6])\.\s+(.*)$/s))) out.push(`<h${m[1]}>${inl(m[2])}</h${m[1]}>`);
    else if ((m = b.match(/^bq\.\s+(.*)$/s))) out.push(`<blockquote>${inl(m[1])}</blockquote>`);
    else if (/^[*#]\s/.test(b)) { const t = b[0] === '#' ? 'ol' : 'ul'; out.push(`<${t}>${b.split('\n').map(l => `<li>${inl(l.replace(/^[*#]+\s*/, ''))}</li>`).join('')}</${t}>`); }
    else out.push(`<p>${inl(b.replace(/^p\.\s+/, '')).replace(/\n/g, '<br>')}</p>`);
  }
  return out.join('');
}

/* ═════════ files ═════════ */
async function squeeze(bytes, kind, limit = 400e6) {
  const r = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(kind)).getReader(), parts = [];
  let n = 0;
  for (;;) { const { done, value } = await r.read(); if (done) break; if ((n += value.length) > limit) { r.cancel(); throw oops('A file in there is too big to open.'); } parts.push(value); }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}
async function unzip(bytes, base = '') {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), u8 = new TextDecoder('utf-8');
  let e = bytes.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw oops('That zip is damaged or only half downloaded.');
  let at = v.getUint32(e + 16, true);
  const n = v.getUint16(e + 10, true), out = [];
  if (at === 0xffffffff || n === 0xffff) throw oops('That zip is too big to open here. Unpack it first and choose the folder.');
  for (let i = 0; i < n && v.getUint32(at, true) === 0x02014b50; i++) {
    const flags = v.getUint16(at + 8, true), how = v.getUint16(at + 10, true), size = v.getUint32(at + 20, true), full = v.getUint32(at + 24, true), nl = v.getUint16(at + 28, true), xl = v.getUint16(at + 30, true), cl = v.getUint16(at + 32, true), start = v.getUint32(at + 42, true);
    const path = u8.decode(bytes.subarray(at + 46, at + 46 + nl)).replace(/\\/g, '/');
    at += 46 + nl + xl + cl;
    if (path.endsWith('/') || /(^|\/)(__MACOSX|\.git|\.obsidian|\.trash|node_modules)\//.test('/' + path) || /(^|\/)\._/.test(path)) continue;
    out.push({ path: base + path, size: full, bytes: async () => {
      if (flags & 1) throw oops('That zip has a password. Make one without it.');
      const s = start + 30 + v.getUint16(start + 26, true) + v.getUint16(start + 28, true), raw = bytes.subarray(s, s + size);
      if (how === 0) return raw;
      if (how === 8) return squeeze(raw, 'deflate-raw');
      throw oops('That zip is packed in a way this page can’t open. Unpack it first and choose the folder.');
    } });
  }
  return out;
}
async function unfold(files) {   // [{ path, bytes() }], with what is inside zips in the open
  const out = [];
  for (const f of files) {
    const path = f.path || f.webkitRelativePath || f.name, bytes = f.bytes && !(f instanceof Blob) ? f.bytes : async () => new Uint8Array(await f.arrayBuffer());
    if (/\.zip$/i.test(path)) out.push(...await unfold(await unzip(await bytes(), files.length > 1 ? path.replace(/\.zip$/i, '/') : '')));
    else out.push({ path, size: f.size, bytes });
  }
  return out;
}
const utf = b => new TextDecoder(b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : 'utf-8').decode(b);
const TYPES = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', gif: 'gif', avif: 'avif', bmp: 'bmp' };
const picFile = f => async () => new Blob([await f.bytes()], { type: 'image/' + (TYPES[f.path.split('.').pop().toLowerCase()] || 'png') });
const link = href => isWeb(href) || /^mailto:/i.test(href) ? { type: 'link', attrs: { href } } : null;

/* the names other sites use for the same shelves */
const SHELF = { Backgrounds: 'background backgrounds', Feats: 'feat feats', Lineages: 'lineage lineages', People: 'character characters person people npc npcs pc pcs individual individuals', Places: 'location locations place places settlement settlements geography building buildings landmark region regions', Items: 'item items object objects vehicle weapon weapons artifact artifacts', Quests: 'quest quests plot plots', Spells: 'spell spells', Monsters: 'monster monsters creature creatures bestiary', Sessions: 'session sessions journal journals report reports adventurelog adventurelogs adventurelogpost post posts sessionreport' };
export function shelf(s) {
  const w = String(s || '').replace(/[-_\s]+/g, ' ').replace(/\s[0-9a-f]{32}$/, '').trim();
  if (!w || /^(note|notes|article|articles|wiki|wikipage|wikipages|page|pages|wiki page|wiki pages|main|world|html|json|generic|export|content|entries)$/i.test(w)) return '';
  const k = w.toLowerCase().replace(/ /g, '');
  for (const c in SHELF) if (SHELF[c].split(' ').includes(k)) return c;
  return (w === w.toLowerCase() ? w[0].toUpperCase() + w.slice(1) : w).replace(/\s*\/\s*/g, ' & ').slice(0, 60);   // a slash would put it inside another
}

/* ═════════ each site ═════════ */
function kanka(files, jsons) {
  const byPath = new Map(files.map(f => [f.path.replace(/^.*?(gallery\/|w\/)/, '$1'), f])), gallery = id => files.find(f => isPic(f.path) && f.path.includes(`gallery/${id}.`));
  const pages = [];
  for (const [f, j] of jsons) {
    const e = j.entity;
    if (!e || typeof e !== 'object' || !(e.name || j.name)) continue;
    const mod = f.path.split('/').at(-2) || '';
    if (/^(attribute_?templates|dice_?rolls|conversations|bookmarks)$/i.test(mod)) continue;
    const ctx = { link, picture: (src, img) => { const g = gallery(img.getAttribute('data-gallery-id') || '-'); return g ? { file: picFile(g) } : isWeb(src) ? { src } : null; } };
    const html = s => fromHtml(String(s || '').replace(/\[([a-z][\w-]*):(\d+)(?:\|([^\]]*))?\]/gi, (m, _t, id, l) => wl('kanka:' + id, esc((l || '').split('|').find(x => x && !/^(page|config|field|anchor|params|alias|nolink|text|inventory|abilities|relations):?/i.test(x)) || '\u0001' + id))), ctx);
    const priv = x => x.is_private === true || x.is_private === 1 || [2, 3, 4].includes(x.visibility_id) || /admin|self/i.test(x.visibility || '');
    const face = e.image_uuid && gallery(e.image_uuid) || e.image_path && byPath.get(e.image_path) || files.find(x => e.image_path && x.path.endsWith(e.image_path));
    const blocks = face ? [{ type: 'picture', attrs: { side: 'right', file: picFile(face) } }] : [], secret = [];
    if (j.title) blocks.push(para(text(j.title, [{ type: 'italic' }])));
    blocks.push(...html(e.entry || j.entry));
    const attrs = (e.entityAttributes || []).filter(a => a.name && a.value && !a.is_hidden && !/^_|^layout_/.test(a.name));
    blocks.push(...facts(attrs.filter(a => !priv(a)).map(a => [a.name, a.value])));
    secret.push(...facts(attrs.filter(priv).map(a => [a.name, a.value])));
    for (const p of [...(e.posts || [])].sort((a, b) => (a.position || 0) - (b.position || 0))) (priv(p) ? secret : blocks).push(...(p.name ? [head(p.name)] : []), ...html(p.entry));
    pages.push({ title: e.name || j.name, cat: shelf(mod.replace(/_\d+$/, '')), keys: ['kanka:' + e.id], blocks, secret, dm: priv(e) || priv(j) });
  }
  const names = new Map(pages.map(p => [p.keys[0].slice(6), p.title]));   // a link without words of its own shows the name
  for (const p of pages) for (const part of [p.blocks, p.secret]) each(part, n => { if (n.type === 'text') n.text = n.text.replace(/\u0001(\d+)/g, (_, id) => names.get(id) || '…'); });
  return { from: 'Kanka', pages };
}
function each(blocks, fn) { for (const n of blocks || []) { fn(n); each(n.content, fn); } }

function legendkeeper(j) {
  const all = j.resources, by = new Map(all.map(r => [r.id, r])), notes = [];
  let maps = 0;
  const marks = l => (l || []).map(m => { const t = { strong: 'bold', em: 'italic', underline: 'underline', strike: 'strike', strikethrough: 'strike' }[m.type]; if (t) return { type: t }; if (m.type !== 'link') return null; const href = m.attrs?.href || '', id = href.match(/legendkeeper\.com\/.*\/([a-z0-9]{8,})\/?$/i)?.[1]; return id && by.has(id) ? { type: 'page', attrs: { ref: 'lk:' + id } } : link(href); }).filter(Boolean);
  const inl = l => (l || []).flatMap(n => {
    const a = n.attrs || {};
    if (n.type === 'text') return n.text ? [text(n.text, marks(n.marks))] : [];
    if (n.type === 'hardBreak') return [{ type: 'hardBreak' }];
    if (n.type === 'mention') { const t = by.get(a.id), s = String(a.alias || a.text || t?.name || '').replace(/^@/, ''); return s ? [text(s, t ? [{ type: 'page', attrs: { ref: 'lk:' + a.id } }] : [])] : []; }
    if (n.type === 'emoji') return a.text ? [text(a.text)] : [];
    if (n.type === 'date') return a.timestamp ? [text(new Date(+a.timestamp).toISOString().slice(0, 10))] : [];
    if (n.type === 'status') return a.text ? [text(a.text)] : [];
    if (n.type === 'inlineCard') return isWeb(a.url) ? [text(a.url, [link(a.url)])] : [];
    return n.type === 'inlineExtension' ? [] : inl(n.content);
  });
  const conv = (l, secret) => (l || []).flatMap(n => {
    const a = n.attrs || {}, kids = () => conv(n.content, secret);
    switch (n.type) {
      case 'paragraph': return [para(...inl(n.content))];
      case 'heading': return [{ type: 'heading', attrs: { level: a.level > 2 ? 3 : 2 }, content: inl(n.content) }];
      case 'bulletList': case 'orderedList': return [{ type: n.type, content: (n.content || []).map(i => ({ type: 'listItem', content: conv(i.content, secret) })) }];
      case 'taskList': case 'decisionList': return [{ type: 'bulletList', content: (n.content || []).map(i => ({ type: 'listItem', content: [para(...inl(i.content))] })) }];
      case 'blockquote': case 'panel': return [{ type: 'blockquote', content: kids() }];
      case 'rule': return [{ type: 'horizontalRule' }];
      case 'codeBlock': return [para(...inl(n.content))];
      case 'media': return isWeb(a.url) ? [{ type: 'picture', attrs: { side: 'wide', src: a.url, caption: a.alt || null } }] : [];
      case 'table': return [{ type: 'table', content: (n.content || []).map(r => ({ type: 'tableRow', content: (r.content || []).map(c => ({ type: c.type === 'tableHeader' ? 'tableHeader' : 'tableCell', attrs: { colspan: c.attrs?.colspan, rowspan: c.attrs?.rowspan }, content: conv(c.content, secret) })) })) }];
      case 'bodiedExtension': if (/secret/i.test(a.extensionKey || '')) { secret.push(...(a.parameters?.extensionTitle ? [head(a.parameters.extensionTitle, 3)] : []), ...kids()); return []; } return kids();
      case 'expand': case 'nestedExpand': return [...(a.title ? [head(a.title, 3)] : []), ...kids()];
      case 'extension': { const u = a.parameters?.embedUrl || a.parameters?.url; return isWeb(u) ? [para(text(u, [link(u)]))] : []; }
      default: return n.content ? (n.content.some(c => c.type === 'text') ? [para(...inl(n.content))] : kids()) : [];
    }
  });
  const deep = (o, fn, d = 0) => { if (o && typeof o === 'object' && d < 8) { const hit = fn(o); if (hit) return hit; for (const k in o) { const r = deep(o[k], fn, d + 1); if (r) return r; } } return null; };
  const hidden = r => { for (let i = 0; r && i < 50; r = by.get(r.parentId), i++) if (r.isHidden) return true; return false; };
  const pages = [];
  for (const r of all) {
    const secret = [], blocks = [], pageDocs = (r.documents || []).filter(d => { if (d.type === 'map' || d.type === 'board') maps++; return !d.type || d.type === 'page'; }).sort((a, b) => !!b.isFirst - !!a.isFirst || ((a.pos || '') < (b.pos || '') ? -1 : 1));
    if (r.banner?.enabled !== false && isWeb(r.banner?.url)) blocks.push({ type: 'picture', attrs: { side: 'wide', src: r.banner.url } });
    const rows = [];
    for (const p of r.properties || []) {
      if (p.type === 'IMAGE') { const u = deep(p, o => isWeb(o.url) && o.url); if (u) blocks.unshift({ type: 'picture', attrs: { side: 'right', src: u } }); }
      else if (p.type === 'TEXT_FIELD') { const d = deep(p, o => Array.isArray(o.content) && o), t = d ? inlText(conv(d.content, secret)) : ''; if (t && (p.title || p.name)) (p.isHidden ? secret.push(...facts([[p.title || p.name, t]])) : rows.push([p.title || p.name, t])); }
    }
    pageDocs.forEach((d, i) => { const c = conv(d.content?.content || (Array.isArray(d.content) ? d.content : []), secret); (d.isHidden ? secret : blocks).push(...(i && c.length ? [head(d.name || 'More')] : []), ...c); });
    blocks.push(...facts(rows));
    if (!by.has(r.parentId) && /Welcome to LegendKeeper/i.test(inlText(blocks))) continue;   // their own tutorial
    let top = r;
    for (let i = 0; i < 50 && by.has(top.parentId) && by.has(by.get(top.parentId).parentId); i++) top = by.get(top.parentId);
    pages.push({ title: r.name, cat: top !== r ? shelf(top.name) : shelf((r.tags || [])[0]), keys: ['lk:' + r.id, ...(r.aliases || [])], blocks, secret, dm: hidden(r) });
  }
  if (maps) notes.push(`${maps} ${maps === 1 ? 'map or board' : 'maps and boards'} can’t come along: a wiki page can’t hold ${maps === 1 ? 'it' : 'them'}.`);
  return { from: 'LegendKeeper', pages, notes };
}
const inlText = blocks => { let t = ''; each(blocks, n => { if (n.type === 'text') t += n.text; else if (t && !t.endsWith(' ')) t += ' '; }); return t.trim(); };

function worldAnvil(jsons) {
  const pics = new Map();
  for (const [, j] of jsons) if (isWeb(j.url) && j.id != null && !j.content) pics.set(String(j.id), j.url);
  const ctx = { link, picture: src => isWeb(src) ? { src } : null }, conv = s => fromHtml(bbToHtml(String(s), pics), ctx), pages = [];
  const nice = k => { const s = k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').trim().toLowerCase(); return s[0].toUpperCase() + s.slice(1); };
  for (const [, j] of jsons) {
    if (!j.title || typeof j.title !== 'string' || !('content' in j || j.sections)) continue;
    const blocks = [], secret = [], used = new Set();
    if (isWeb(j.cover?.url)) blocks.push({ type: 'picture', attrs: { side: 'wide', src: j.cover.url } });
    if (j.content) blocks.push(...conv(j.content));
    const part = (k, s) => { if (typeof s !== 'string' || s.trim().length < 3 || used.has(s) || /^(css|displaycss|titlecss|authornotes?css|customcss)$/i.test(k)) return; used.add(s); const b = conv(s); if (b.length) (/seeded|secret|authornotes|gmnotes|dmnotes/i.test(k.replace(/_/g, '')) ? secret : blocks).push(head(nice(k)), ...b); };
    for (const [k, s] of Object.entries(j.sections || {})) part(k, s?.content ?? s);
    for (const [k, r] of Object.entries(j.relations || {})) {
      const items = [r?.items].flat().filter(x => x?.title);
      if (items.length) blocks.push(head(nice(k), 3), { type: 'bulletList', content: items.map(x => ({ type: 'listItem', content: [para(text(x.title, x.relationshipType === 'article' || x.id ? [{ type: 'page', attrs: { ref: x.id ? 'wa:' + x.id : x.title } }] : []))] })) });
    }
    pages.push({ title: j.title, cat: shelf(j.category?.title || j.template || j.templateType || j.entityClass), keys: ['wa:' + (j.id ?? j.uuid), j.title], blocks, secret, dm: j.state === 'private' || j.isDraft === true });
  }
  return { from: 'World Anvil', pages, notes: jsons.some(([, j]) => j.cover?.url || j.url) ? [] : [] };
}

function mediawikiXml(xml) {
  const pages = [];
  for (const p of xml.getElementsByTagName('page')) {
    const get = t => p.getElementsByTagName(t)[0]?.textContent || '', title = get('title'), body = [...p.getElementsByTagName('text')].at(-1)?.textContent || '';
    if ((get('ns') || '0') !== '0' || p.getElementsByTagName('redirect').length || /^#redirect/i.test(body.trim())) continue;
    pages.push({ title, cat: shelf(body.match(/\[\[(?:Category|Kategorie):([^\]|]+)/i)?.[1]), keys: [], blocks: fromHtml(wikitextToHtml(body), { link }) });
  }
  return { from: xml.getElementsByTagName('sitename')[0]?.textContent || 'a wiki backup', pages, notes: ['Tables, boxes and pictures aren’t in this kind of backup. If the wiki is online, giving its address instead brings more.'] };
}

/* Obsidian Portal's backup, and any other file made of things with a name and a text */
const NAME = ['title', 'name', 'heading', 'label'], BODY = ['body', 'bodyhtml', 'content', 'contenthtml', 'text', 'entry', 'html', 'markdown', 'description', 'descriptionhtml', 'bio', 'biohtml', 'postbody', 'article', 'notes'], SECRET = ['gamemasterinfo', 'gamemasterinfohtml', 'gminfo', 'gmnotes', 'gmonly', 'gmonlyinfo', 'dmnotes', 'secret', 'secrets'];
const plain = k => String(k).toLowerCase().replace(/[^a-z]/g, '');
function loose(record, kind, pages, dm) {   // record: [[key, text]]
  const get = keys => { for (const k of keys) { const v = record.find(([n, t]) => plain(n) === k && typeof t === 'string' && t.trim()); if (v) return v[1]; } return ''; };
  const title = get(NAME);
  const seen = new Set(), take = keys => keys.flatMap(k => { const v = get([k + 'html', k]) || get([k]), b = k.replace(/html$/, ''); if (!v || seen.has(b)) return []; seen.add(b); return fromHtml(/^\s*#{1,6}\s|\*\*|^\s*- /m.test(v) && !/<(p|div|br)\b/i.test(v) ? mdToHtml(v) : textileToHtml(v), { link, picture: s => isWeb(s) ? { src: s } : null }); });
  if (!title || title.length > 200) return false;
  const blocks = take(BODY), secret = take(SECRET);
  if (!blocks.length && !secret.length) return false;
  const tag = get(['tagline', 'subtitle', 'summary']);
  if (tag) blocks.unshift(para(text(tag, [{ type: 'italic' }])));
  const slug = get(['slug', 'id', 'permalink']);
  pages.push({ title, cat: shelf(get(['category', 'type', 'template', 'folder']) || kind), keys: slug ? [slug] : [], blocks, secret, dm: !!dm || /^(true|1|yes)$/i.test(get(['isgamemasteronly', 'isprivate', 'private', 'gmonlypage', 'hidden'])) });
  return true;
}
function looseXml(xml, pages) {
  const walk = (e, depth) => {
    if (depth > 12) return;
    const kids = [...e.children], rec = [...kids.filter(c => !c.children.length || [...BODY, ...SECRET].includes(plain(c.localName))).map(c => [c.localName, c.children.length ? c.innerHTML : c.textContent]), ...[...e.attributes].map(a => [a.name, a.value])];
    if (kids.length && depth > 0 && loose(rec, e.localName, pages)) { for (const c of kids) if (c.children.length && ![...BODY, ...SECRET].includes(plain(c.localName))) walk(c, depth + 1); return; }
    for (const c of kids) walk(c, depth + 1);
  };
  walk(xml.documentElement, 0);
}
function looseJson(j, kind, pages, depth = 0) {
  if (!j || typeof j !== 'object' || depth > 8) return;
  if (Array.isArray(j)) { for (const x of j) looseJson(x, kind, pages, depth + 1); return; }
  loose(Object.entries(j).map(([k, v]) => [k, typeof v === 'boolean' || typeof v === 'number' ? String(v) : v]), kind, pages);
  for (const [k, v] of Object.entries(j)) if (v && typeof v === 'object') looseJson(v, Array.isArray(v) ? k : kind, pages, depth + 1);
}

/* a folder of Markdown or web pages: Obsidian, Notion, Kanka's readable export, LegendKeeper's HTML… */
const cleanName = s => { try { s = decodeURIComponent(s); } catch {} return s.replace(/\.(md|markdown|html?|txt)$/i, '').replace(/\s+[0-9a-f]{32}$/i, '').trim(); };
async function folder(files) {
  const docs = files.filter(f => /\.(md|markdown|html?|txt)$/i.test(f.path)), pics = files.filter(f => isPic(f.path)), pages = [];
  let root = docs.length ? docs[0].path.split('/').slice(0, -1) : [];
  for (const d of docs) { const p = d.path.split('/'); let i = 0; while (i < root.length && root[i] === p[i]) i++; root = root.slice(0, i); }
  const picByName = new Map(pics.map(f => [f.path.split('/').pop().toLowerCase(), f])), picByPath = new Map(pics.map(f => [f.path, f]));
  const join = (from, rel) => { const o = from.split('/').slice(0, -1); for (const s of rel.split('/')) s === '..' ? o.pop() : s !== '.' && s && o.push(s); return o.join('/'); };
  const un = s => { try { return decodeURIComponent(s); } catch { return s; } };
  for (const f of docs) {
    const rel = f.path.split('/').slice(root.length), file = rel.at(-1);
    if (docs.length > 2 && /^(index|readme|license|toc)\.\w+$/i.test(file) && rel.length === 1) continue;
    const raw = utf(await f.bytes()), html = /\.html?$/i.test(file);
    const ctx = {
      link: href => { if (/^(https?|mailto):/i.test(href)) return link(href); const p = un(href.replace(/[#?].*$/, '')); return p && !/^[a-z]+:/i.test(p) ? { type: 'page', attrs: { ref: 'file:' + join(f.path, p) } } : /^#./.test(href) ? { type: 'page', attrs: { ref: 'file:' + f.path + un(href) } } : null; },
      picture: src => { if (isWeb(src)) return { src }; const p = un(src.replace(/[#?].*$/, '')), hit = picByPath.get(join(f.path, p)) || picByName.get(p.split('/').pop().toLowerCase()); return hit ? { file: picFile(hit) } : null; }
    };
    const keys = ['file:' + f.path, 'file:' + f.path.replace(/\.\w+$/, ''), cleanName(file), cleanName(rel.join('/'))];
    let cat = shelf(rel.length > 1 ? cleanName(rel[0]) : '');
    if (html) {
      const d = inert(raw), arts = [...d.querySelectorAll('article')].filter(a => !a.parentElement.closest('article') && a.querySelector('h1,h2'));
      if (arts.length > 1) { for (const a of arts) { const h = a.querySelector('h1,h2'), title = h.textContent.trim(); h.remove(); pages.push({ title, cat, keys: ['file:' + f.path + '#' + (a.id || h.id)], blocks: fromHtml(a, ctx) }); } continue; }
      const box = d.querySelector('main,article,[role=main],#content,.content,.page-body') || d.body, h = d.querySelector('h1'), title = h?.textContent.trim() || d.title.trim() || cleanName(file);
      h?.remove();
      pages.push({ title, cat, keys, blocks: fromHtml(box, ctx) });
      continue;
    }
    let body = raw.replace(/^\ufeff/, ''), front = '';
    const m = body.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    if (m) { front = m[1]; body = body.slice(m[0].length); }
    const fm = k => front.match(new RegExp(`^${k}:[ \\t]*["']?([^"'\\n\\r]+)`, 'mi'))?.[1].trim();
    if (fm('category') || fm('type')) cat ||= shelf(fm('category') || fm('type'));
    const blocks = /\.txt$/i.test(file) ? body.split(/\r?\n\s*\r?\n/).map(p => para(...p.split(/\r?\n/).flatMap((l, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...(l ? [text(l)] : [])]))) : fromHtml(mdToHtml(body), ctx);
    let title = fm('title') || cleanName(file);
    const h1 = body.trimStart().match(/^#\s+(.+)/)?.[1];
    if (h1 && blocks[0]?.type === 'heading') { const t = inlText([blocks[0]]); if (!fm('title') && t.length < 121) title = t; if (norm(t) === norm(title)) blocks.shift(); }
    pages.push({ title, cat, keys: [...keys, ...(fm('aliases') || '').replace(/[[\]]/g, '').split(',').filter(Boolean)], blocks, dm: /^(true|yes)$/i.test(fm('private') || fm('is_private') || '') });
  }
  return { from: docs.length === 1 ? 'the file' : 'the files', pages };
}

export async function readFiles(list) {
  const files = await unfold(list), jsons = [], xmls = [], notes = [];
  if (files.some(f => /\.(docx?|pdf|odt|rtf)$/i.test(f.path)) && !files.some(f => /\.(json|lk|xml|md|markdown|html?|txt)$/i.test(f.path))) throw oops('Word and PDF files can’t be read here. Open the document, copy everything, and paste it into a new page.');
  for (const f of files) {
    if (/\.(json|lk)$/i.test(f.path)) { let b = await f.bytes(); if (b[0] === 0x1f && b[1] === 0x8b) b = await squeeze(b, 'gzip'); try { jsons.push([f, JSON.parse(utf(b).replace(/^\ufeff/, ''))]); } catch { notes.push(`${f.path.split('/').pop()} couldn’t be read.`); } }
    else if (/\.xml$/i.test(f.path)) { const x = new DOMParser().parseFromString(utf(await f.bytes()).replace(/<!DOCTYPE[^>\[]*(\[[^\]]*\])?[^>]*>/i, ''), 'application/xml'); x.querySelector('parsererror') ? notes.push(`${f.path.split('/').pop()} is damaged.`) : xmls.push(x); }
  }
  let r;
  const lk = jsons.find(([, j]) => Array.isArray(j?.resources) && j.resources.some(x => x && 'documents' in x));
  const objs = jsons.filter(([, j]) => j && typeof j === 'object' && !Array.isArray(j));
  if (lk) r = legendkeeper(lk[1]);
  else if (objs.some(([, j]) => j.entity && typeof j.entity === 'object' && ('entry' in j.entity || 'type_id' in j.entity))) r = kanka(files, objs);
  else if (objs.some(([, j]) => typeof j.title === 'string' && ('content' in j || j.sections) && (j.template || j.templateType || j.entityClass || j.sections || j.world))) r = worldAnvil(objs);
  else if (xmls.some(x => x.documentElement.localName === 'mediawiki')) r = mediawikiXml(xmls.find(x => x.documentElement.localName === 'mediawiki'));
  else {
    const pages = [];
    for (const x of xmls) looseXml(x, pages);
    const portal = pages.length > 0;
    if (!pages.length) for (const [f, j] of jsons) looseJson(j, f.path.split('/').length > 1 ? f.path.split('/').at(-2) : '', pages);
    r = pages.length ? { from: portal && /obsidian ?portal/i.test(xmls.map(x => new XMLSerializer().serializeToString(x).slice(0, 4000)).join('')) ? 'Obsidian Portal' : 'the file', pages } : await folder(files);
  }
  r.notes = [...(r.notes || []), ...notes];
  if (!r.pages.length) throw oops('No pages were found in there. If it came from a wiki site, look below for which file to download.');
  return ready(r);
}
function ready(r) {
  for (const p of r.pages) {
    p.title = String(p.title || 'Untitled').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Untitled';
    if (p.blocks) { p.blocks = tidy(p.blocks); p.secret = tidy(p.secret); p.empty = !p.blocks.length && !p.secret.length; }
  }
  return r;
}

/* ═════════ an address of a site that browsers may not read: its HTML comes through env.fetchPages ═════════ */
/* where the text and its title are, for the sites worth knowing; the last one is for all the others */
/* the rules wikis on Wikidot name their pages "monk:way-of-mercy", "spell:fireball", "weapons" */
const GEAR = /^(weapons?|firearms|armor|adventuring-gear|wondrous-items?|magic-items?|trinkets|poisons?|tools|explosives|siege-equipment|currency|potions?|herbs)$/;
function wikidotCat(u) {
  const [a, b] = decodeURI8(u.pathname).toLowerCase().replace(/^\/|\/$/g, '').split(':');
  if (/^(artificer|barbarian|bard|blood-hunter|cleric|druid|fighter|monk|mystic|paladin|ranger|rogue|sorcerer|warlock|wizard)$/.test(a)) return 'Classes/' + shelf(a);
  if (a === 'multisubclass') return 'Classes/Several classes';
  return GEAR.test(a) ? 'Items' : b || /^(spells|lineage|feats|backgrounds|monsters)$/.test(a) ? shelf(a) : '';
}
const catFrom = u => /(^|\.)wikidot\.com$/.test(u.hostname) ? wikidotCat(u) : shelf(u.pathname.match(/^\/([^:/]+):/)?.[1]);
const LAYOUT = [
  { is: d => d.querySelector('#page-content') && d.querySelector('.page-title,#page-title,#main-content,.main-content'), body: '#page-content', title: '#page-title,.page-title', drop: '.yui-nav,.page-rate-widget-box,.creditRate,.collapsible-block-folded,.collapsible-block-unfolded-link,.content-separator,.page-tags,.hover>span', cat: (d, u) => catFrom(u) },   // Wikidot
  { is: d => d.querySelector('.entity-content'), body: '.entity-content', title: '.entity-name', drop: '.word-count', cat: d => shelf(String(d.body.className).match(/kanka-entity-([a-z_]+)/)?.[1]) },   // Kanka
  { is: d => d.querySelector('#mw-content-text'), body: '#mw-content-text', title: '#firstHeading', drop: '' },
  { is: () => true, body: 'article,main,[role=main],#content,.content', title: 'main h1,article h1,h1', drop: 'form,[role=navigation],[aria-hidden=true]' }
];
const hostKey = u => u.pathname.match(/\/entities\/(\d+)/) && /(^|\.)kanka\.io$/.test(u.hostname) ? 'kanka.io/' + u.pathname.match(/\/entities\/(\d+)/)[1] : u.hostname.replace(/^www\./, '') + decodeURI8(u.pathname).replace(/\/+$/, '') + u.search;
function decodeURI8(s) { try { return decodeURIComponent(s); } catch { return s; } }
const NOT_PAGES = /^\/(system|nav|admin|forum|user|search|include|template|component|theme)(:|\/|$)|\/(login|log-in|register|signup|sign-up|edit|history|logout)(\/|$)|\.(png|jpe?g|gif|webp|svg|pdf|zip|css|js|xml|mp3|mp4)$/i;

function readPage(p, pictures) {   // one fetched page: { url, at, html }
  const here = new URL(p.at || p.url), d = inert(p.html), lay = LAYOUT.find(l => l.is(d));
  const parts = [...d.querySelectorAll(lay.body)].filter((e, _, all) => !all.some(o => o !== e && o.contains(e))), roots = parts.length ? parts : [d.body];
  const h = d.querySelector(lay.title), whole = d.title.trim().replace(/\s+/g, ' ');
  const title = (h?.textContent || d.querySelector('meta[property="og:title"]')?.content || whole).trim().replace(/\s+/g, ' ').slice(0, 120);
  const site = whole.match(/\s[-|–—]\s([^|–—]{2,60})$/)?.[1].replace(/^.*\s-\s/, '') || here.hostname.replace(/^www\./, '');
  const at = href => { try { const t = new URL(href, here); return /^https?:$/.test(t.protocol) ? t : null; } catch { return null; } };
  const mine = t => t.hostname.replace(/^www\./, '') === here.hostname.replace(/^www\./, '');
  const links = new Map();
  const collect = root => { for (const a of root.querySelectorAll('a[href]')) {
    const t = at(a.getAttribute('href')), name = a.textContent.trim().replace(/\s+/g, ' ');
    if (!t || !mine(t) || /^(#|javascript:)/i.test(a.getAttribute('href')) || a.classList.contains('newpage') || NOT_PAGES.test(t.pathname) || /[?&](action|edit)=/.test(t.search)) continue;
    if (/kanka\.io$/.test(t.hostname) && !/\/entities\/\d+\/?$/.test(t.pathname)) continue;
    t.hash = '';
    const k = hostKey(t);
    if (k !== hostKey(here) && t.pathname !== '/' && !links.has(k)) links.set(k, { url: t.href, name });
  } };
  for (const r of roots) collect(r);
  if (here.pathname === '/' || !links.size) for (const e of d.querySelectorAll('#side-bar,#top-bar,.side-bar,.top-bar')) collect(e);   // Wikidot's menus: the way into the whole wiki
  h?.remove();
  const ctx = {
    web: { pictures },
    link: href => { const t = /^#/.test(href) ? null : at(href); return !t ? null : mine(t) ? (hostKey(t) === hostKey(here) ? null : { type: 'page', attrs: { ref: 'url:' + hostKey(t) } }) : link(t.href); },
    picture: (src, img) => { const t = pictures && !(+img.getAttribute('width') < 60 && img.getAttribute('width')) ? at(src) : null; return t && /^https?:/.test(t.href) && src ? { src: t.href } : null; }
  };
  const blocks = [];
  for (const r of roots) {
    for (const set of r.querySelectorAll('.yui-navset')) {   // tabs: each gets its name as a heading
      const names = [...set.querySelectorAll(':scope > .yui-nav > li')].map(l => l.textContent.trim()), tabs = set.querySelectorAll(':scope > .yui-content > div');
      tabs.forEach((t, i) => { if (names[i]) { const x = d.createElement('h2'); x.textContent = names[i]; t.prepend(x); } });
    }
    if (lay.drop) for (const e of r.querySelectorAll(lay.drop)) e.remove();
    blocks.push(...fromHtml(r, ctx));
  }
  const rights = d.querySelector('a[rel~=license]')?.textContent.trim().replace(/\s+/g, ' ') || '', full = tidy(blocks);
  if (full.length) full.push({ type: 'horizontalRule' }, para(text('From ', [{ type: 'italic' }]), text(title || 'a page', [{ type: 'italic' }, link(here.href)]), text(` on ${site}${rights ? `, shared under the ${rights}` : ''}. Changed for this wiki.`, [{ type: 'italic' }])));
  return { title, cat: lay.cat?.(d, here) || '', blocks: full, links: [...links.values()], site, rights, here };
}
async function readSite(u, { pictures, fetchPages }) {
  const [p] = await fetchPages([u.href]);
  if (p.error) throw oops([401, 403, 429, 503].includes(p.status) ? `That site refuses to be read by other programs (it answered ${p.status}). If you can download your wiki there, give the file instead; otherwise copy and paste works.` : p.status === 404 ? 'That page isn’t there. Check the address.' : /timed out/i.test(p.error) ? 'That site didn’t answer in time. Try again in a minute.' : `The page couldn’t be read: ${p.error}.`);
  if (/\/(login|sign_?in)(\/|$|\?)/i.test(new URL(p.at || p.url).pathname)) throw oops('That page is private: the site asks for a login. Download your wiki there and give the file here. How is written below.');
  const first = readPage(p, pictures);
  if (!first.links.length && inlText(first.blocks.slice(0, -2)).length < 40) throw oops('The page came back empty: that site only draws it on the screen. If you can download your wiki there, give the file instead; otherwise copy and paste works.');
  const links = first.links.slice(0, 1000), got = new Map(), notes = [];
  if (links.length) notes.push(`The page you gave is ticked. The other ${links.length === 1 ? 'one is a page' : `${links.length} are pages`} it links to: tick what you want as well, up to 200 at a time.`);
  if (first.links.length > links.length) notes.push('It links to even more pages. Give the address of a smaller page for the others.');
  notes.push(`Every page gets a line that says where it came from${first.rights ? `, because the site shares its text under the ${first.rights}` : ''}. Text from the official D&D books is fine as a draft for yourself, but don’t publish it.`);
  if (!pictures) notes.push('The pictures stay behind.');
  const pages = [{ title: first.title, cat: first.cat, keys: ['url:' + hostKey(first.here), 'url:' + hostKey(u)], blocks: first.blocks, on: true }];
  for (const l of links) {
    const t = new URL(l.url), k = hostKey(t), slug = decodeURI8(t.pathname.split('/').filter(Boolean).pop() || '').replace(/^[^:]*:/, '').replace(/[-_]+/g, ' ');
    pages.push({ title: l.name.length > 1 && !/^(here|link|this|more|read more|\d+)$/i.test(l.name) ? l.name : slug, cat: catFrom(t), keys: ['url:' + k], on: false, url: l.url,
      load: async () => { const r = got.get(l.url); if (!r || r.error) throw oops(r?.error || 'not fetched'); const { title, cat, blocks } = readPage(r, pictures); return { title: title || l.name, cat, blocks }; } });
  }
  const before = async chosen => {   // the job brings many at once, so everything is asked for together
    const want = chosen.filter(x => x.url && !x.blocks).map(x => x.url).filter(x => !got.has(x));
    if (want.length > 200) throw oops(`That’s ${want.length} pages. Tick at most 200 at a time.`);
    for (let i = 0; i < want.length; i += 50) for (const r of await fetchPages(want.slice(i, i + 50), i, want.length)) if (!r.error) got.set(r.url, r);
  };
  return { ...ready({ from: first.site, pages, notes }), before };
}

/* ═════════ an address: Fandom and every other wiki that runs MediaWiki ═════════ */
const EXPORT_ONLY = [[/worldanvil\.com/i, 'World Anvil'], [/legendkeeper\.com/i, 'LegendKeeper'], [/obsidianportal\.com/i, 'Obsidian Portal'], [/notion\.(so|site|com)/i, 'Notion'], [/dndbeyond\.com/i, 'D&D Beyond']];
/* The campaign plays by the 2014 rules, and the 2024 ones look the same but have other numbers. */
export async function readLink(address, env) {
  const r = await readAddress(address, env);
  if (/2024|5\.5e|onednd|one-dnd/i.test(`${address} ${r.from} ${r.pages[0]?.title}`)) r.notes = ['Careful: this is from the 2024 rules, and you play by the 2014 ones, so the numbers can differ. For 2014, use dnd5e.wikidot.com.', ...(r.notes || [])];
  return r;
}
async function readAddress(address, env = {}) {
  const { pictures } = env;
  let u;
  try { u = new URL(/^https?:/i.test(address) ? address : 'https://' + address); } catch { throw oops('That isn’t a web address.'); }
  const other = EXPORT_ONLY.find(([re]) => re.test(u.hostname));
  if (other) throw oops(/Beyond/.test(other[1]) ? `Nearly everything on ${other[1]} is copyrighted, so there is no import for it. You can copy what you need for yourself and paste it into a draft.` : `${other[1]} doesn’t let other sites read its pages, but you can download your world there and give the file here. How is written below.`);
  if (/(^|\.)(wikidot\.com|kanka\.io)$/i.test(u.hostname)) return readSite(u, env);
  const pre = u.pathname.match(/^\/[a-z]{2,3}(-[a-z]+)?(?=\/wiki(\/|$)|\/?$)/)?.[0].replace(/\/$/, '') || '';
  let api = '', site = null;
  const ask = async (q, base = api) => {
    const r = await fetch(`${base}?${new URLSearchParams({ format: 'json', formatversion: 2, origin: '*', ...q })}`);
    if (!r.ok) throw oops(`The wiki didn’t answer properly (${r.status}).`);
    return r.json();
  };
  for (const p of [...new Set([pre + '/api.php', '/w/api.php', '/api.php', '/mediawiki/api.php', '/wiki/api.php'])]) try { site = (await ask({ action: 'query', meta: 'siteinfo', siprop: 'general|rightsinfo' }, u.origin + p)).query; if (site?.general) { api = u.origin + p; break; } } catch {}
  if (!api) return readSite(u, env);
  const g = site.general, artPath = (g.articlepath || '/wiki/$1').replace('$1', '');
  const nameOf = url => { const t = url.searchParams.get('title') || (url.pathname.startsWith(artPath) ? url.pathname.slice(artPath.length) : ''); try { return decodeURIComponent(t).replace(/_/g, ' '); } catch { return ''; } };
  const want = nameOf(u);
  let titles = [], cat = '', what = '', left = false;
  const many = async (q, key) => { for (let more = {}; titles.length < 500;) { const r = await ask({ action: 'query', ...q, ...more }); titles.push(...(r.query?.[key] || []).map(x => x.title)); if (!r.continue) return; more = r.continue; } left = true; titles.length = 500; };
  if (!want || norm(want) === norm(g.mainpage)) { await many({ list: 'allpages', aplimit: 500, apfilterredir: 'nonredirects', apnamespace: 0 }, 'allpages'); what = 'all'; }
  else {
    const p = (await ask({ action: 'query', titles: want, redirects: 1 })).query?.pages?.[0];
    if (!p || p.missing || p.invalid) throw oops(`“${want}” isn’t on ${g.sitename}.`);
    if (p.ns === 14) { await many({ list: 'categorymembers', cmtitle: p.title, cmlimit: 500, cmtype: 'page', cmnamespace: 0 }, 'categorymembers'); cat = p.title.replace(/^[^:]+:/, ''); if (!titles.length) throw oops(`The category “${cat}” has no pages of its own. Try one of the categories inside it.`); }
    else titles = [p.title];
  }
  const rights = site.rightsinfo?.text || '', notes = [];
  if (left) notes.push('The wiki has more pages than this. The first 500 are here; give the address of a category for the others.');
  if (rights) notes.push(`${g.sitename} shares its text under ${rights}. Every page gets a line that says where it came from: leave it in when you publish.`);
  if (!pictures) notes.push('The pictures stay behind.');
  const guess = cs => { const s = cs.join(' ').toLowerCase(); return /inhabitants|individuals|characters|\bmales\b|\bfemales\b|npcs/.test(s) ? 'People' : /deit|\bgods\b/.test(s) ? 'Gods' : /locations|settlements|buildings|\binns\b|taverns|cities|villages|regions|castles/.test(s) ? 'Places' : /items|weapons|armou?r|artifacts/.test(s) ? 'Items' : /organi[sz]ations|factions|guilds|parties|orders/.test(s) ? 'Groups' : /monsters|creatures|races|beasts/.test(s) ? 'Monsters' : /spells/.test(s) ? 'Spells' : /events|history|calendar|\byears\b/.test(s) ? 'History' : ''; };
  const pages = titles.map(title => ({ title, cat, keys: ['mw:' + norm(title)], load: async () => {
    const r = (await ask({ action: 'parse', page: title, prop: 'text|categories', redirects: 1, disableeditsection: 1, disabletoc: 1 })).parse;
    if (!r) throw oops(`“${title}” couldn’t be read.`);
    const here = u.origin + artPath + encodeURIComponent(title.replace(/ /g, '_'));
    const ctx = {
      web: { pictures },
      link: (href, a) => {
        if (a.classList.contains('new') || a.classList.contains('image') || a.querySelector('img')) return null;
        let t; try { t = new URL(href, here); } catch { return null; }
        if (t.origin !== u.origin) return link(t.href);
        const n = nameOf(t);
        return n && t.pathname + t.search !== new URL(here).pathname && !/^[^:]+:\S/.test(n) ? { type: 'page', attrs: { ref: 'mw:' + norm(n), title: n } } : null;
      },
      picture: (src, img) => { if (!pictures || +img.getAttribute('width') < 60) return null; let t; try { t = new URL(src, here); } catch { return null; } return isWeb(t.href) ? { src: t.href } : null; }
    };
    const blocks = fromHtml(r.text, ctx);
    blocks.push({ type: 'horizontalRule' }, para(text('From ', [{ type: 'italic' }]), text(title, [{ type: 'italic' }, link(here)]), text(` on ${g.sitename}${rights ? `, shared under ${rights}` : ''}. Changed for this wiki.`, [{ type: 'italic' }])));
    return { blocks: tidy(blocks), cat: cat || guess((r.categories || []).map(c => String(c.category || c['*'] || '').replace(/_/g, ' '))) };
  } }));
  return { from: g.sitename, pages: ready({ pages }).pages, notes, web: true, whole: what === 'all' };
}

/* ═════════ the chosen ones, as real pages ═════════ */
/* everything: all that was read, so a link to a page that wasn't chosen can still find the one the wiki already has.
   env: { newId, findPage(title), savePicture(blob), getPicture(address), say(text) } */
export async function finish(chosen, everything, env) {
  const known = new Map();
  for (const p of everything) for (const k of p.keys) if (k && !known.has(norm(k))) known.set(norm(k), p.title);
  const out = [], failed = [], keys = new Map(), pics = new Map();
  let done = 0, linked = 0;
  const queue = chosen.filter(p => p.load && !p.blocks);
  await Promise.all([1, 2, 3].map(async () => {   // three at a time is polite and quick enough
    for (let p; (p = queue.shift());) { try { Object.assign(p, await p.load()); } catch (e) { p.failed = true; failed.push(p.title); } env.say(`Reading page ${++done} of ${chosen.length}…`); }
  }));
  const good = chosen.filter(p => !p.failed);
  if (!good.length) throw oops(chosen.length === 1 ? 'The page couldn’t be read. Try again in a moment.' : 'None of the pages could be read. Try again in a moment.');
  for (const p of good) p.id = env.newId();
  for (const p of good) for (const k of [...p.keys, p.title]) if (k && !keys.has(norm(k))) keys.set(norm(k), p);
  const all = [];
  for (const p of good) { all.push(...[p.blocks, p.secret || []]); }
  const nodes = [];
  for (const b of all) each(b, n => { if (n.type === 'picture') nodes.push(n); });
  for (const n of nodes) {
    const a = n.attrs, id = a.file || a.src;
    if (!pics.has(id)) {
      env.say(`Bringing picture ${pics.size + 1} of ${new Set(nodes.map(x => x.attrs.file || x.attrs.src)).size}…`);
      let name = null;
      try { const blob = a.file ? await a.file() : await env.getPicture(a.src); if (blob) name = await env.savePicture(blob); } catch (e) { if (e.stop) throw e; }
      if (!name && a.src) linked++;
      pics.set(id, name);
    }
    const name = pics.get(id);
    n.attrs = { side: a.side || 'wide', caption: a.caption || null, ...(name ? { name } : a.src ? { src: a.src } : { gone: true }) };
  }
  const settle = blocks => blocks.filter(n => !(n.type === 'picture' && n.attrs.gone)).map(n => {
    const o = { ...n };
    if (n.marks) {
      o.marks = n.marks.flatMap(m => {
        if (m.type !== 'page') return [m];
        const ref = m.attrs.ref || '', t = keys.get(norm(ref)) || keys.get(norm(ref.split('/').pop())), here = t ? null : env.findPage(m.attrs.title || known.get(norm(ref)) || known.get(norm(ref.split('/').pop())) || ref);
        return t ? [{ type: 'page', attrs: { id: t.id, title: t.title } }] : here ? [{ type: 'page', attrs: { id: here.id, title: here.title } }] : [];
      });
      if (!o.marks.length) delete o.marks;
    }
    if (n.content) o.content = settle(n.content);
    return o;
  });
  const doc = blocks => { const c = tidy(settle(blocks)); return { type: 'doc', content: c.length ? c : [para()] }; };
  for (const p of good) {
    out.push({ id: p.id, title: p.title, cat: p.cat || '', doc: doc(p.blocks), ...(p.dm ? { dm: true } : {}) });
    if (p.secret?.length) out.push({ id: env.newId(), title: `${p.title.slice(0, 105)} (DM only)`, cat: p.cat || '', doc: doc(p.secret), dm: true });
  }
  return { pages: out, failed, linked };
}
