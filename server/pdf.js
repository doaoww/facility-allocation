/* US19: a small PDF writer with no external library (text, lines, filled rectangles, the logo, several pages), so the
   exports work the same locally and on Vercel. It writes PDF 1.4 with the two standard fonts Helvetica and
   Helvetica-Bold in WinAnsi encoding; content streams are not compressed, so a file stays readable and testable.

   Coordinates are in points from the TOP-left corner of the page (y grows downwards; for text, y is the baseline).
   Text outside WinAnsi (Latin-1) is transliterated (Cyrillic, accented letters) or replaced by "?": see encode(). */
"use strict";

const A4 = [595.28, 841.89];
const LOGO_TAG = "/Logo BMC"; // every logo is drawn as marked content with this tag (the tests look for it)
const LOGO_COLOURS = ["#FF4D8B", "#E8B94A", "#B8A4ED", "#1A3A3A"]; // the four squares of the brand mark, as in css/styles.css

/* Character widths (1/1000 em) of the printable ASCII range 32–126, from the Adobe font metrics. */
const W_REG = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const W_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
/* The few characters above 127 the reports use; other Latin-1 letters are measured like an average letter. */
const W_HIGH = { 0x85: [1000, 1000], 0x91: [222, 278], 0x92: [222, 278], 0x93: [333, 500], 0x94: [333, 500], 0x95: [350, 350], 0x96: [556, 556], 0x97: [1000, 1000],
  0xA0: [278, 278], 0xB0: [400, 400], 0xB7: [278, 278], 0xD7: [584, 584] };
const widthOf = (code, bold) => code >= 32 && code <= 126 ? (bold ? W_BOLD : W_REG)[code - 32]
  : W_HIGH[code] ? W_HIGH[code][bold ? 1 : 0] : code >= 0xC0 && code <= 0xDE ? (bold ? 722 : 667) : (bold ? 611 : 556);

/* Unicode → WinAnsi. Punctuation the app uses keeps its glyph; Russian and Kazakh letters are transliterated. */
const PUNCT = { "–": "\x96", "—": "\x97", "‘": "\x91", "’": "\x92", "“": "\x93", "”": "\x94", "•": "\x95", "…": "\x85",
  "−": "-", "→": "->", "←": "<-", "≥": ">=", "≤": "<=", "★": "*", "✓": "v" };
const CYR = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t",
  у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
  ә: "a", ғ: "gh", қ: "q", ң: "ng", ө: "o", ұ: "u", ү: "u", һ: "h", і: "i" };
function encode(text) {
  let out = "";
  for (const ch of String(text == null ? "" : text).replace(/\s+/g, " ")) {
    const c = ch.codePointAt(0);
    if ((c >= 32 && c <= 126) || (c >= 0x80 && c <= 0xFF)) { out += ch; continue; } // 0x80–0x9F: text that is already encoded
    if (PUNCT[ch] != null) { out += PUNCT[ch]; continue; }
    const low = ch.toLowerCase();
    if (CYR[low] != null) { const t = CYR[low]; out += low === ch ? t : t.charAt(0).toUpperCase() + t.slice(1); continue; }
    /* accented Latin letters outside Latin-1 (ş, ğ, ı, ...): keep the base letter */
    const base = ch.normalize("NFKD").replace(/\p{M}/gu, "");
    out += base && /^[\x20-\x7E]+$/.test(base) ? base : ch === "ı" ? "i" : "?";
  }
  return out;
}
const rgb = hex => [1, 3, 5].map(i => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(" ");
const n2 = v => (Math.round(v * 100) / 100).toString();
const pdfDate = d => { const p = (n, l) => String(n).padStart(l || 2, "0");
  return `D:${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`; };

/* createPdf({ title, author, subject, landscape, created }) → a document with drawing calls; end() returns the file. */
function createPdf(o) {
  o = o || {};
  const [pw, ph] = o.landscape ? [A4[1], A4[0]] : A4;
  const pages = [];
  let ops = null;
  const y = v => n2(ph - v);
  const doc = {
    width: pw, height: ph,
    get pageCount() { return pages.length; },
    addPage() { ops = []; pages.push(ops); return doc; },
    /* go back to an earlier page (used for the footers, which need the total number of pages) */
    page(i) { ops = pages[i]; return doc; },
    /* width of a text in points */
    measure(text, size, bold) { let w = 0; for (const ch of encode(text)) w += widthOf(ch.charCodeAt(0), bold); return w * size / 1000; },
    /* the text cut to maxWidth, ending in "…" when something was left out */
    fit(text, size, bold, maxWidth) {
      const s = encode(text);
      if (doc.measure(s, size, bold) <= maxWidth) return s;
      let cut = s;
      while (cut.length && doc.measure(cut + "\x85", size, bold) > maxWidth) cut = cut.slice(0, -1);
      return cut.replace(/\s+$/, "") + "\x85";
    },
    /* the text broken into lines of at most maxWidth */
    wrap(text, size, bold, maxWidth) {
      const lines = []; let line = "";
      for (const word of encode(text).split(" ")) {
        const next = line ? line + " " + word : word;
        if (line && doc.measure(next, size, bold) > maxWidth) { lines.push(line); line = word; } else line = next;
      }
      if (line) lines.push(line);
      return lines;
    },
    /* opts: size, bold, colour (#RRGGBB), align ("left" | "right" | "center"), maxWidth (the text is cut to it) */
    text(x, top, text, opts) {
      const t = opts || {}, size = t.size || 10, bold = !!t.bold;
      const s = t.maxWidth ? doc.fit(text, size, bold, t.maxWidth) : encode(text);
      if (!s) return doc;
      const w = t.align === "right" || t.align === "center" ? doc.measure(s, size, bold) : 0;
      const left = t.align === "right" ? x - w : t.align === "center" ? x - w / 2 : x;
      ops.push(`BT /F${bold ? 2 : 1} ${n2(size)} Tf ${rgb(t.colour || "#0A0A0A")} rg ${n2(left)} ${y(top)} Td (${s.replace(/[\\()]/g, "\\$&")}) Tj ET`);
      return doc;
    },
    line(x1, y1, x2, y2, colour, width) {
      ops.push(`${rgb(colour || "#DCD5C2")} RG ${n2(width || 0.75)} w ${n2(x1)} ${y(y1)} m ${n2(x2)} ${y(y2)} l S`);
      return doc;
    },
    /* filled rectangle; radius rounds the corners */
    rect(x, top, w, h, colour, radius) {
      const r = Math.min(radius || 0, w / 2, h / 2), k = r * 0.5523, b = top + h, R = x + w;
      const path = r ? [`${n2(x + r)} ${y(top)} m`, `${n2(R - r)} ${y(top)} l`, `${n2(R - r + k)} ${y(top)} ${n2(R)} ${y(top + r - k)} ${n2(R)} ${y(top + r)} c`,
        `${n2(R)} ${y(b - r)} l`, `${n2(R)} ${y(b - r + k)} ${n2(R - r + k)} ${y(b)} ${n2(R - r)} ${y(b)} c`,
        `${n2(x + r)} ${y(b)} l`, `${n2(x + r - k)} ${y(b)} ${n2(x)} ${y(b - r + k)} ${n2(x)} ${y(b - r)} c`,
        `${n2(x)} ${y(top + r)} l`, `${n2(x)} ${y(top + r - k)} ${n2(x + r - k)} ${y(top)} ${n2(x + r)} ${y(top)} c`, "h"].join(" ")
        : `${n2(x)} ${y(b)} ${n2(w)} ${n2(h)} re`;
      ops.push(`${rgb(colour)} rg ${path} f`);
      return doc;
    },
    /* the brand mark: four rounded squares, as in the top bar of the app */
    logo(x, top, size) {
      const gap = size * 0.1, s = (size - gap) / 2;
      ops.push(LOGO_TAG);
      LOGO_COLOURS.forEach((c, i) => doc.rect(x + (i % 2) * (s + gap), top + Math.floor(i / 2) * (s + gap), s, s, c, s * 0.2));
      ops.push("EMC");
      return doc;
    },
    end() {
      const created = o.created || new Date(), objs = [];
      const add = body => { objs.push(body); return objs.length; }; // returns the object number
      const str = v => `(${encode(v).replace(/[\\()]/g, "\\$&")})`;
      add("<< /Type /Catalog /Pages 2 0 R /Lang (en) /ViewerPreferences << /DisplayDocTitle true >> >>");
      add(""); // the page tree, filled in below
      add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
      add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
      add(`<< /Title ${str(o.title || "")} /Author ${str(o.author || "")} /Subject ${str(o.subject || "")} /Creator ${str(o.author || "")} /Producer (Campus Facility Allocation) /CreationDate (${pdfDate(created)}) >>`);
      const kids = pages.map(p => {
        const content = p.join("\n");
        const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
        return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n2(pw)} ${n2(ph)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${stream} 0 R >>`);
      });
      objs[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map(k => `${k} 0 R`).join(" ")}] >>`;
      let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
      const offsets = objs.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
      const xref = out.length;
      out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map(v => String(v).padStart(10, "0") + " 00000 n \n").join("")}`;
      out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      return Buffer.from(out, "latin1"); // every character is one byte, so the offsets above are byte offsets
    }
  };
  return doc.addPage();
}

module.exports = { createPdf, encode, LOGO_TAG };
