/* US20 — Accessibility and Mobile Access. What can be checked without a browser is checked here, on the files the
   browser gets (index.html, css/styles.css, js/*.js): the colour palette against WCAG 2.1 AA contrast, accessible names
   of form fields and icon buttons, landmarks, the skip link, focus handling of the booking flow, the markup a screen
   reader gets for the recommendation list, and the rules for small screens and touch targets.
   The layout itself (320 px and 360 px wide, no horizontal scrolling, 44 px targets, computed contrast of every text on
   every page in both themes) was measured in Chrome; docs/qa-scenarios.md describes how to repeat it.  Run:  npm test */
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8").replace(/\r\n/g, "\n");
const html = read("index.html"), css = read("css/styles.css"), app = read("js/app.js"), cal = read("js/calendar.js");

/* ---------- colours ---------- */
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const lum = h => { const [r, g, b] = hex(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const tokens = block => Object.fromEntries([...block.matchAll(/--([a-z-]+):(#[0-9A-Fa-f]{6})/g)].map(m => [m[1], m[2]]));
const light = tokens(css.match(/:root\{([\s\S]*?)\n\}/)[1]);
const dark = { ...light, ...tokens(css.match(/:root\[data-theme=dark\]\{([\s\S]*?)\}/)[1]) };

describe("US20 — QA scenarios", () => {
  test("Scenario 1: a booking request can be completed with the keyboard only, and the focus moves to the confirmation message", () => {
    const form = app.slice(app.indexOf('<form class="panel" id="bForm"'), app.indexOf('</form><div id="b-done">'));
    assert.ok(form.length > 500);
    // every control of the form is a native, focusable element in reading order, with a visible label
    const ids = [...form.matchAll(/<(?:input|select|textarea)[^>]*\bid="([\w-]+)"/g)].map(m => m[1]);
    assert.deepEqual(ids, ["b-block", "b-fac", "b-date", "b-from", "b-to", "b-att", "b-purpose"]);
    for (const id of ids) assert.ok(form.includes(`<label for="${id}">`), `label for ${id}`);
    assert.ok(/<button class="primary" type="submit" id="b-submit">/.test(form), "submitted with Enter or Space on a real submit button");
    assert.ok(!/tabindex="-?\d+"/.test(form), "no element is taken out of, or forced into, the Tab order");
    assert.ok(!/tabindex="[1-9]/.test(app + html + cal), "nowhere is the natural Tab order overridden");
    // the confirmation: a status message that receives the focus
    assert.match(app, /<div class="panel done" role="status" tabindex="-1" id="b-ok">/);
    assert.match(app, /\$\("b-ok"\)\.focus\(\)/);
    // an invalid time is reported in an alert and the focus goes to the field to correct
    assert.match(app, /showErr\(err, "End time must be after the start time\."\); \$\("b-to"\)\.focus\(\)/);
    assert.match(form, /<div class="err" id="b-err" hidden role="alert">/);
  });

  test("Scenario 2: a screen reader reads each recommended room with name, capacity, match score and key equipment, in the visual ranking order", () => {
    const list = app.slice(app.indexOf('<ol class="recs"'), app.indexOf("</ol>", app.indexOf('<ol class="recs"')));
    assert.match(list, /^<ol class="recs" aria-label="Recommended rooms, best match first">\$\{r\.results\.map\(\(f, i\) =>/, "an ordered list in the order of the results: DOM order is the ranking");
    const pos = s => { const i = list.indexOf(s); assert.ok(i >= 0, `the list item contains ${s}`); return i; };
    const order = [pos('<span class="sr-only">Rank </span>#${i + 1}'), pos("${esc(f.name)}"), pos("${f.capacity} seats"), pos('<span class="sr-only">Match score </span>${f.score}%'), pos("eqTags(f.equipment, true)"), pos("Book this room")];
    assert.deepEqual(order, [...order].sort((a, b) => a - b), "read in the order: rank, name, capacity, match score, equipment, action");
    assert.match(list, /<h3 class="rec-name">/, "each room is a heading, so it can be reached with heading navigation");
    assert.match(list, /<span class="meter" aria-hidden="true">/, "the decorative meter is hidden from screen readers");
    assert.match(list, /aria-label="Book this room: \$\{esc\(f\.name\)\}"/, "the button says which room it books");
    assert.match(app, /<ul class="tags" aria-label="Equipment">/, "the equipment is a list named Equipment");
    assert.match(app, /<p class="sr-only" role="status" id="r-status">/, "the result is announced");
    assert.match(app, /recommended, best match first\. The best match is/);
  });

  test("Scenario 3: on a phone the layout adapts from 320 px, controls stay usable and touch targets are at least 44 × 44 px", () => {
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
    assert.ok(!/user-scalable\s*=\s*no|maximum-scale/.test(html), "zooming is never blocked");
    const touch = css.slice(css.indexOf("/* Touch targets:"));
    assert.match(touch, /@media \(max-width:768px\), \(pointer:coarse\)\{/);
    assert.match(touch, /button:not\(\.ev\):not\(\.link\):not\(\.fcard\),[\s\S]*?min-height:44px!important/, "buttons, selects and inputs");
    assert.match(touch, /min-width:44px!important/, "icon-only buttons");
    assert.match(touch, /nav\.tabs a\{display:flex;align-items:center;min-height:44px\}/, "menu links");
    assert.match(touch, /\.chip span\{padding:12px 16px\}/, "equipment chips");
    // base sizes: form fields and buttons are 44 px high everywhere
    assert.match(css, /\nbutton\{[^}]*min-height:44px/);
    assert.match(css, /input\[type=number\],[^{]*select\{[^}]*min-height:44px/);
    // the grids collapse to one column and the menu becomes a panel on small screens
    assert.match(css, /@media \(max-width:560px\)\{ \.grid3,\.grid4,\.row2\{grid-template-columns:minmax\(0,1fr\)\}/);
    assert.match(app, /class="menu-btn" id="menuBtn" aria-label="Menu" aria-controls="mainNav" aria-expanded="false"/);
    assert.match(css, /details\.pop:not\(\.row-menu\) \.pop-body[^{]*\{position:fixed;left:16px;right:16px/, "pop-overs cannot reach past the screen edge");
    // nothing has a fixed width wider than the smallest screen outside a scrolling container
    assert.match(css, /\.scroll\{overflow-x:auto/, "wide tables scroll inside their own box, not the page");
  });

  test("Scenario 4: every text colour of the palette has a contrast ratio of at least 4.5:1 on the surfaces it is used on, in the light and the dark theme", () => {
    const pairs = [ // [text, background]
      ["ink", "canvas"], ["ink", "surface-soft"], ["ink", "surface-card"], ["ink", "surface-strong"],
      ["body-strong", "canvas"], ["body-strong", "surface-strong"], ["body-c", "canvas"], ["body-c", "surface-soft"], ["body-c", "surface-card"], ["body-c", "surface-strong"],
      ["muted", "canvas"], ["muted", "surface-soft"], ["muted", "surface-card"],
      ["on-primary", "primary"], ["on-primary", "primary-active"], ["canvas", "ink"],
      ["good", "good-soft"], ["warn", "warn-soft"], ["bad", "bad-soft"], ["body-strong", "warn-soft"], ["on-bad", "bad"],
      ["good", "canvas"], ["warn", "canvas"], ["bad", "canvas"], ["good", "surface-card"], ["warn", "surface-card"], ["bad", "surface-card"]
    ];
    for (const [name, t] of [["light", light], ["dark", dark]]) for (const [fg, bg] of pairs) {
      assert.ok(t[fg] && t[bg], `${fg} / ${bg} are defined`);
      const c = contrast(t[fg], t[bg]);
      assert.ok(c >= 4.5, `${name} theme: ${fg} ${t[fg]} on ${bg} ${t[bg]} is ${c.toFixed(2)}:1`);
    }
    // the saturated brand cards keep their brand colours and use near-black or white text on them
    for (const [bg, fg] of [["pink", "#0A0A0A"], ["lavender", "#0A0A0A"], ["peach", "#0A0A0A"], ["ochre", "#0A0A0A"], ["teal", "#FFFFFF"]])
      for (const t of [light, dark]) assert.ok(contrast(t[bg], fg) >= 4.5, `${bg} card: ${contrast(t[bg], fg).toFixed(2)}:1`);
    assert.equal(light.pink, "#FF4D8B", "the university brand colours are unchanged");
    // text inside calendar bookings uses the body colour, not the muted one, and is not faded
    assert.match(css, /\.ev \.t,\.ev \.r,\.ev\.chip \.t\{color:var\(--body-c\)\}/);
    assert.match(css, /\.ev\.other\{opacity:1\}/);
    // the focus ring is visible against the page in both themes (3:1 for user-interface components)
    for (const t of [light, dark]) assert.ok(contrast(t.focus, t.canvas) >= 3);
  });
});

describe("US20 — rules", () => {
  test("the search bar and every other form field has an accessible name", () => {
    assert.match(app, /<label for="s-q">Search<\/label><input type="search" id="s-q"/, "the search bar has a visible label");
    assert.match(app, /<form class="panel" id="sForm" novalidate role="search" aria-label="Facility search">/);
    const src = app + "\n" + html, missing = [];
    for (const m of src.matchAll(/<(input|select|textarea)\b([^>]*)>/g)) {
      const attrs = m[2], id = (attrs.match(/\bid="([^"]+)"/) || [])[1], before = src.slice(Math.max(0, m.index - 160), m.index);
      if (/type="hidden"/.test(attrs) || /aria-label(ledby)?="/.test(attrs)) continue;
      if (/aria-hidden="true"/.test(attrs) && /tabindex="-1"/.test(attrs)) continue; // the hidden file input behind the "Choose a file" button
      if (id && src.includes(`for="${id}"`)) continue;
      if (/<label[^>]*>[^<]*$/.test(before)) continue; // the field sits inside its label
      missing.push(m[0].slice(0, 90));
    }
    assert.deepEqual(missing, [], "fields without a label");
  });

  test("buttons that show only an icon or a symbol have an aria-label, and decorative graphics are hidden from screen readers", () => {
    const src = app + "\n" + html + "\n" + cal, unnamed = [];
    for (const m of src.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)) {
      if (/aria-label="/.test(m[1]) || m[0].includes("${")) continue; // named, or its text comes from data
      const text = m[2].replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").trim();
      if (!/[A-Za-z0-9]{2,}/.test(text)) unnamed.push(m[0].slice(0, 100));
    }
    assert.deepEqual(unnamed, [], "icon-only buttons without a name");
    for (const m of src.matchAll(/<svg\b([^>]*)>/g)) assert.ok(/aria-hidden="true"|aria-label="|role="img"/.test(m[1]), `svg without a text alternative: ${m[0]}`);
    assert.ok(!/<img\b(?![^>]*\balt=)/.test(src), "every image has an alt text");
    assert.match(app, /class="theme-btn" data-theme-toggle aria-label="\$\{themeLabel\(\)\}"/);
    assert.match(app, /id="bell" aria-haspopup="true" aria-expanded="false" aria-label="Notifications/);
    assert.match(app, /role="img" aria-label="\$\{n\} of 5 stars"/, "star ratings have a text alternative");
  });

  test("landmarks, page language, skip link, page titles and announcements are in place", () => {
    assert.match(html, /<html lang="en">/);
    assert.match(html, /<body>\s*<a class="skip" href="#page">Skip to main content<\/a>/, "the skip link is the first focusable element");
    assert.match(css, /\.skip\{position:absolute;[^}]*top:-100px/); assert.match(css, /\.skip:focus\{top:12px\}/);
    assert.match(html, /<div id="announce" class="sr-only" role="status" aria-live="polite"><\/div>/);
    assert.match(app, /<header class="bar">/); assert.match(app, /<nav class="tabs" id="mainNav" aria-label="Main">/);
    assert.match(app, /<main id="page" class="stack" tabindex="-1"><\/main>/);
    assert.match(app, /<main id="page" class="login-main" tabindex="-1">/, "the login page has a main landmark too");
    assert.match(app, /aria-current="page"/, "the current page is marked in the menu");
    assert.match(app, /document\.title = `\$\{pageName\(route\)\} · \$\{APP_NAME\}`/, "each page has its own title");
    assert.match(app, /p\.focus\(\{ preventScroll: true \}\); announce\(`\$\{pageName\(route\)\} page`\)/, "a page change moves the focus to the page and announces it");
    assert.match(app, /h\.id = "dlgTitle"; d\.setAttribute\("aria-labelledby", "dlgTitle"\)/, "dialogs are named after their heading");
    assert.equal((app.match(/<h1[ >]/g) || []).length > 10, true);
    assert.ok(!/<h1>Log in<\/h1>/.test(app), "the login page has one h1 (the page heading), not two");
  });

  test("the focus is always visible, errors are announced, and motion can be reduced", () => {
    assert.match(css, /input:focus-visible,select:focus-visible,button:focus-visible,a:focus-visible[^{]*\{outline:2px solid var\(--focus\);outline-offset:2px\}/);
    assert.match(css, /textarea:focus-visible,summary:focus-visible,\[role=tab\]:focus-visible[^{]*\{outline:2px solid var\(--focus\)/);
    // outline:none is only allowed where another focus indicator or a non-interactive focus target is styled
    const bare = [...css.matchAll(/([^{}]+)\{[^}]*outline:none[^}]*\}/g)].map(m => m[1].trim()).filter(s => !/:focus\b|#page|\.done|\.login-main|\.an-panel|:focus-visible/.test(s) && !css.includes(s + ":focus-visible{outline:2px solid var(--focus)"));
    assert.deepEqual(bare, [], "outline removed without a :focus context");
    assert.ok((app.match(/role="alert"/g) || []).length >= 15, "form errors are alerts");
    assert.match(app, /class="\$\{flash\.kind \|\| "ok"\} flash" role="status"/, "result messages are status messages");
    assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{ \*,\*::before,\*::after\{transition:none!important;animation:none!important/);
    assert.match(css, /\.sr-only\{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect\(0 0 0 0\)/);
  });
});
