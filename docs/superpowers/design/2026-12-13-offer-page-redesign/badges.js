/* Метки редизайна: построители разметки к badges.css. Глобальный объект B. */
(function () {
  const sv = (d, cls) => '<svg class="b-i' + (cls ? " " + cls : "") + '" viewBox="0 0 12 12" aria-hidden="true">' + d + '</svg>';
  const I = {
    clock: sv('<circle cx="6" cy="6" r="4.6"/><path d="M6 3.4V6l1.8 1.1"/>'),
    sliders: sv('<path d="M2 3.5h8M2 8.5h8"/><circle cx="4.5" cy="3.5" r="1.3" fill="var(--t-soft)"/><circle cx="7.5" cy="8.5" r="1.3" fill="var(--t-soft)"/>'),
    bubble: sv('<path d="M2 3a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5.2L3 10V8a1 1 0 0 1-1-1z"/>'),
    none: sv('<circle cx="6" cy="6" r="4.4"/><path d="M3 9l6-6"/>'),
    units: sv('<path d="M1.6 4.2h8.8v3.6H1.6z"/><path d="M4 4.2v1.6M6 4.2v2.1M8 4.2v1.6"/>'),
    alert: sv('<path d="M6 1.8l4.6 8H1.4z"/><path d="M6 5v2"/><path d="M6 8.6v.1"/>'),
    go: sv('<path d="M4.5 2.5L8 6l-3.5 3.5"/>', "go"),
    rule: sv('<path d="M2 3h8M2 6h8M2 9h5"/>'),
    model: sv('<rect x="3" y="3" width="6" height="6" rx="1"/><path d="M5 1.5V3M7 1.5V3M5 9v1.5M7 9v1.5M1.5 5H3M1.5 7H3M9 5h1.5M9 7h1.5"/>'),
    person: sv('<circle cx="6" cy="4" r="2"/><path d="M2.4 10.2a3.6 3.6 0 0 1 7.2 0"/>'),
    search: sv('<circle cx="5.2" cy="5.2" r="3.2"/><path d="M7.6 7.6l2.6 2.6"/>'),
    pencil: sv('<path d="M7.8 2.2l2 2L4.4 9.6 2 10l.4-2.4z"/>'),
    diamond: sv('<path d="M6 1.5L10.5 6 6 10.5 1.5 6z" fill="currentColor"/>'),
    swap: sv('<path d="M2 4h7.5L7.5 2M10 8H2.5l2 2"/>'),
    trend: sv('<path d="M1.5 9l3-3 2 1.5 4-4.5"/><path d="M8 3h2.5v2.5"/>'),
    down: sv('<path d="M6 2v8M2.8 6.8L6 10l3.2-3.2"/>'),
    target: sv('<circle cx="6" cy="6" r="4.4"/><circle cx="6" cy="6" r="1.6" fill="currentColor"/>'),
    info: sv('<circle cx="6" cy="6" r="4.6"/><path d="M6 5.4v3"/><path d="M6 3.6v.1"/>'),
    family: sv('<path d="M6 1.6l4.4 2.2L6 6 1.6 3.8z"/><path d="M1.6 6.2L6 8.4l4.4-2.2"/><path d="M1.6 8.4L6 10.6l4.4-2.2"/>'),
  };
  const POS = {
    above:  ['<rect class="bar" x="1" y="3" width="13" height="4" rx="2"/><circle class="dot" cx="18" cy="5" r="3.2"/>', "выше всего, что платили"],
    inside: ['<rect class="bar" x="1" y="3" width="20" height="4" rx="2"/><circle class="dot" cx="11" cy="5" r="3.2"/>', "в нашей вилке"],
    below:  ['<circle class="dot" cx="4" cy="5" r="3.2"/><rect class="bar" x="8" y="3" width="13" height="4" rx="2"/>', "ниже всего, что платили"],
  };
  const MARK = { lowest: ["down", "самая низкая"], freshest: ["clock", "самая свежая"], contractor: ["diamond", "с этим подрядчиком"], target: ["target", "цель"], pinned: ["target", "выбранный аналог"] };
  const posKey = (text) => /выше/.test(text) ? "above" : /ниже/.test(text) ? "below" : "inside";
  window.B = {
    I,
    posKey,
    pos: (k) => '<span class="b-pos ' + k + '"><svg viewBox="0 0 22 10" aria-hidden="true">' + POS[k][0] + '</svg>' + POS[k][1] + '</span>',
    tag: (tone, icon, text, href) => href
      ? '<a class="b-tag t-' + tone + '" href="#" onclick="event.stopPropagation();return false">' + I[icon] + '<span>' + text + '</span>' + I.go + '</a>'
      : '<span class="b-tag t-' + tone + '">' + I[icon] + '<span>' + text + '</span></span>',
    mark: (k, label) => '<span class="b-mark ' + k + '">' + I[MARK[k][0]] + (label || MARK[k][1]) + '</span>',
    ref: (k, text) => '<span class="b-ref" style="--c:var(--mark-' + k + ')">' + text + '</span>',
    ctx: (text, k) => '<span class="b-ctx">' + (k ? '<span class="k">' + k + '</span>' : "") + '<span>' + text + '</span></span>',
    note: (tone, icon, title, body) => '<div class="b-note t-' + tone + '" role="note">' + I[icon] + '<div>' + (title ? '<p class="t">' + title + '</p>' : "") + (Array.isArray(body) ? body.map((x) => '<p>' + x + '</p>').join("") : '<p>' + body + '</p>') + '</div></div>',
    fam: (name) => '<span class="b-fam" title="Семья каталога">' + I.family + '<span>' + name + '</span></span>',
    src: (icon, text, extra) => '<span class="b-src' + (extra ? " " + extra : "") + '">' + I[icon] + '<span>' + text + '</span></span>',
  };
})();
