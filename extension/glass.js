// SayIt glass: the "liquid glass" material for the listening box and its pop-ups.
// Clear glass that takes its colour from what is behind it, reads as a thick slab at the rim
// (the rim lens), adapts to what is behind it, and keeps its text readable.
//
// It is built as tokens: one set of CSS variables per state. A surface opts in with the class
// "sg" and changes only background, backdrop-filter, box-shadow and color. Everything drawn on it
// uses the ink tokens. Shared by the Chrome extension (content.js) and the desktop app (panel.js);
// the desktop app copies this file in before running or building (scripts/sync-shared.js).
var SayItGlass = (() => {
  // ---------- the states ----------
  // thin/dense: tint alpha at density 0 and 1. glow: strength of the edge and the inner light.
  const STATES = {
    // light glass, dark ink (the default in light mode)
    light: {
      tint: "rgb(255 255 255)", thin: 0.06, dense: 0.22, sat: 1.8, bright: 1.06, glow: 1,
      ink: "rgb(0 0 0 / 0.86)", ink2: "rgb(60 60 67 / 0.70)", blend: "multiply",
      well: [0.30, 0.55, "255 255 255"], layer: "rgb(255 255 255 / 0.30)", hover: "rgb(255 255 255 / 0.42)",
      sel: "rgb(255 255 255 / 0.76)", stroke: "rgb(255 255 255 / 0.70)", outline: "rgb(0 0 0 / 0.06)", shadow: "rgb(0 0 0 / 0.08)"
    },
    // light mode, over a dark area: light ink
    lightOnDark: {
      tint: "rgb(16 18 22)", thin: 0.10, dense: 0.30, sat: 1.7, bright: 0.85, glow: 0.3,
      ink: "rgb(255 255 255 / 0.94)", ink2: "rgb(235 235 245 / 0.64)", blend: "plus-lighter",
      well: [0.14, 0.30, "0 0 0"], layer: "rgb(255 255 255 / 0.10)", hover: "rgb(255 255 255 / 0.16)",
      sel: "rgb(255 255 255 / 0.24)", stroke: "rgb(255 255 255 / 0.16)", outline: "rgb(0 0 0 / 0.35)", shadow: "rgb(0 0 0 / 0.14)"
    },
    // dark mode: always light ink; dims like a multiply with black instead of going muddy
    dark: {
      tint: "rgb(20 20 24)", thin: 0.16, dense: 0.38, sat: 1.6, bright: 0.8, glow: 0.33,
      ink: "rgb(255 255 255 / 0.94)", ink2: "rgb(235 235 245 / 0.64)", blend: "plus-lighter",
      well: [0.16, 0.32, "0 0 0"], layer: "rgb(255 255 255 / 0.08)", hover: "rgb(255 255 255 / 0.14)",
      sel: "rgb(255 255 255 / 0.22)", stroke: "rgb(255 255 255 / 0.12)", outline: "rgb(0 0 0 / 0.45)", shadow: "rgb(0 0 0 / 0.35)"
    }
  };
  // Solid colours for reduced transparency / no backdrop: the tint at full opacity. Light glass is
  // a pale grey, as clear glass over a neutral scene looks, so its lighter white layers still show.
  const SOLID = { light: "rgb(236 236 241)", lightOnDark: "rgb(16 18 22)", dark: "rgb(20 20 24)" };

  // ---------- registered properties, so a surface glides between states ----------
  const P = "--sayg-";
  const PROPS = [
    ["a", "<number>", "0.14"], ["hov", "<number>", "0"], ["sat", "<number>", "1.8"], ["bright", "<number>", "1"],
    ["glow", "<number>", "1"], ["tint", "<color>", "rgb(255 255 255)"], ["solid", "<color>", "rgb(255 255 255)"],
    ["ink", "<color>", "rgb(0 0 0 / 0.86)"], ["ink2", "<color>", "rgb(60 60 67 / 0.7)"],
    ["well", "<color>", "rgb(255 255 255 / 0.3)"], ["layer", "<color>", "rgb(255 255 255 / 0.3)"],
    ["layer-hover", "<color>", "rgb(255 255 255 / 0.42)"], ["layer-sel", "<color>", "rgb(255 255 255 / 0.76)"],
    ["stroke", "<color>", "rgb(255 255 255 / 0.7)"], ["outline", "<color>", "rgb(0 0 0 / 0.06)"], ["shadow", "<color>", "rgb(0 0 0 / 0.08)"]
  ];
  function register() {
    // @property is ignored inside shadow DOM, so register from script (global, hence the prefix).
    if (typeof CSS === "undefined" || !CSS.registerProperty) return;
    for (const [n, syntax, initialValue] of PROPS) {
      try { CSS.registerProperty({ name: P + n, syntax, inherits: true, initialValue }); } catch {} // already registered
    }
  }

  // ---------- the CSS: four declarations per surface, plus the inner light layer ----------
  const v = (n) => "var(" + P + n + ")";
  const CSS_TEXT = `
    .sg {
      background: color-mix(in srgb, color-mix(in srgb, ${v("tint")}, white calc(${v("hov")} * 14%)) calc(${v("a")} * 100%), transparent);
      -webkit-backdrop-filter: blur(2px) saturate(${v("sat")}) brightness(${v("bright")}) var(${P}lens,);
      backdrop-filter: blur(2px) saturate(${v("sat")}) brightness(${v("bright")}) var(${P}lens,);
      box-shadow:
        inset 1.5px 1.5px 1px -1px rgb(255 255 255 / calc(0.95 * ${v("glow")})),
        inset -1.5px -1.5px 1px -1px rgb(255 255 255 / calc(0.55 * ${v("glow")})),
        inset 0 0 0 0.5px rgb(255 255 255 / calc(0.30 * ${v("glow")})),
        0 0 0 0.5px ${v("outline")},
        0 6px 24px ${v("shadow")};
      color: ${v("ink")};
      isolation: isolate;
      transition: ${P}a .45s, ${P}hov .2s, ${P}sat .45s, ${P}bright .45s, ${P}glow .45s, ${P}tint .45s, ${P}ink .45s,
        ${P}ink2 .45s, ${P}well .45s, ${P}layer .45s, ${P}stroke .45s, ${P}outline .45s, ${P}shadow .45s;
    }
    .sg:hover { ${P}hov: 1; }
    /* inner light: a highlight from the top left, and soft glows just inside the rim */
    .sg::before { content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; z-index: -1;
      background: radial-gradient(130% 130% at 0% 0%, rgb(255 255 255 / calc(0.30 * ${v("glow")})), rgb(255 255 255 / 0) 55%);
      box-shadow:
        inset 0 1.5px 5px rgb(255 255 255 / calc(0.45 * ${v("glow")})),
        inset 1.5px 0 5px rgb(255 255 255 / calc(0.28 * ${v("glow")})),
        inset 0 -2px 6px rgb(0 0 0 / calc(0.05 * ${v("glow")})); }
    /* everything drawn on the glass: one ink, in fixed steps */
    .sg .sg-ink { color: ${v("ink")}; mix-blend-mode: var(${P}blend, normal); }
    .sg .sg-ink2 { color: ${v("ink2")}; mix-blend-mode: var(${P}blend, normal); }
    /* no backdrop to see (desktop window without native glass): solid, same tint */
    .sg.sg-solid { background: ${v("solid")}; -webkit-backdrop-filter: none; backdrop-filter: none; }
    /* native glass behind the page (macOS vibrancy): the tint only */
    .sg.sg-native { -webkit-backdrop-filter: none; backdrop-filter: none; }
    @media (prefers-reduced-transparency: reduce) {
      .sg { background: ${v("solid")}; -webkit-backdrop-filter: none; backdrop-filter: none; }
      .sg::before { display: none; }
    }
    @media (forced-colors: active) {
      .sg { background: Canvas; color: CanvasText; -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: none; border: 1px solid CanvasText; }
      .sg::before { display: none; }
      .sg .sg-ink, .sg .sg-ink2 { color: CanvasText; mix-blend-mode: normal; }
    }
  `;

  // ---------- tokens for one decision ----------
  // scale: the person's tint setting (0..1.5, 1 = as designed). Below 1 the brightness and
  // saturation thin with it, so at 0 only the blur, the rim and the shadow are left.
  function tokens(d, scale) {
    const s = STATES[d.state] || STATES.light;
    scale = Math.max(0, Math.min(1.5, scale == null ? 1 : Number(scale)));
    const f = Math.min(scale, 1);
    const a = Math.min(0.92, (s.thin + (s.dense - s.thin) * d.density) * scale);
    const wa = Math.min(0.9, s.well[0] + (s.well[1] - s.well[0]) * Math.min(1, d.density));
    const t = {
      a: a.toFixed(3), sat: (1 + (s.sat * d.keep - 1) * f).toFixed(3), bright: (1 + (s.bright - 1) * f).toFixed(3),
      glow: String(s.glow), tint: s.tint, solid: SOLID[d.state] || SOLID.light, ink: s.ink, ink2: s.ink2, blend: s.blend,
      well: "rgb(" + s.well[2] + " / " + wa.toFixed(3) + ")", layer: s.layer, "layer-hover": s.hover, "layer-sel": s.sel,
      stroke: s.stroke, outline: s.outline, shadow: s.shadow
    };
    const out = {};
    for (const k in t) out[P + k] = t[k];
    return out;
  }
  function apply(el, d, scale) {
    const t = tokens(d, scale);
    for (const k in t) el.style.setProperty(k, t[k]);
    el.dataset.sgState = d.state;
  }

  // ---------- adapt to what is behind ----------
  const lum = (p) => (0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]) / 255;
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const relLum = (p) => 0.2126 * lin(p[0]) + 0.7152 * lin(p[1]) + 0.0722 * lin(p[2]);
  const contrast = (a, b) => { const x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const RGB = { light: [255, 255, 255], lightOnDark: [16, 18, 22], dark: [20, 20, 24] };

  // When the background can't be read (live video, another window, the desktop): ink from the
  // theme, dense tint.
  function fallback(theme) { return { state: theme === "dark" ? "dark" : "light", ink: theme === "dark" ? "light" : "dark", density: 1, keep: 0.8 }; }

  // points: [[r,g,b], ...] sampled from what is behind (a 5 x 3 grid). prevInk: the last ink, so a
  // surface never flickers at the line.
  function decide(points, theme, prevInk) {
    if (!points || points.length < 4) return fallback(theme);
    const sorted = points.slice().sort((a, b) => lum(a) - lum(b));
    const kept = sorted.length >= 9 ? sorted.slice(2, -2) : sorted;
    const avg = [0, 1, 2].map((i) => kept.reduce((s, p) => s + p[i], 0) / kept.length);
    const L = lum(avg);
    const texture = lum(kept[kept.length - 1]) - lum(kept[0]);
    const chroma = (Math.max(...avg) - Math.min(...avg)) / 255;
    let ink;
    if (theme === "dark") ink = "light";
    else if (prevInk === "light") ink = L < 0.55 ? "light" : "dark";
    else if (prevInk === "dark") ink = L < 0.45 ? "light" : "dark";
    else ink = L < 0.5 ? "light" : "dark";
    const state = theme === "dark" ? "dark" : ink === "light" ? "lightOnDark" : "light";
    const inkL = ink === "light" ? 1 : 0;
    let density = Math.max(0, Math.min(1, 0.55 * (1 - Math.abs(L - inkL)) + 0.7 * texture + 0.3 * chroma));
    const keep = Math.max(0.45, 1 - 0.75 * chroma);
    // Readable at the default tint: raise density (not the ink's opacity) until the text on the
    // glass reaches 4.5:1 against the busiest and the darkest/brightest of the kept points.
    const s = STATES[state], tint = RGB[state];
    const inkRGB = inkL ? [255, 255, 255] : [0, 0, 0], inkA = inkL ? 0.94 : 0.86;
    const worst = (dens) => {
      const a = Math.min(0.92, s.thin + (s.dense - s.thin) * dens);
      let w = 99;
      for (const p of [kept[0], kept[kept.length - 1], avg]) {
        const g = p.map((c, i) => Math.min(255, c * s.bright) * (1 - a) + tint[i] * a);
        const txt = g.map((c, i) => inkRGB[i] * inkA + c * (1 - inkA));
        w = Math.min(w, contrast(txt, g));
      }
      return w;
    };
    while (worst(density) < 4.5 && s.thin + (s.dense - s.thin) * density < 0.85) density += 0.1;
    return { state, ink, density, keep, L, texture, chroma };
  }

  // Where to sample: a 5 x 3 grid under the surface (rect in CSS px).
  function grid(rect) {
    const pts = [];
    for (let j = 0; j < 3; j++) for (let i = 0; i < 5; i++) pts.push([rect.x + rect.w * (i + 0.5) / 5, rect.y + rect.h * (j + 0.5) / 3]);
    return pts;
  }

  // ---------- the rim lens ----------
  // Only Chromium draws url() in backdrop-filter. Firefox parses it and draws nothing.
  const lensOK = () => typeof CSS !== "undefined" && CSS.supports && CSS.supports("backdrop-filter", "url(#a)") && !/Firefox\//.test(navigator.userAgent);
  const maps = new Map();
  // Displacement map: red = sideways bend, green = vertical bend, 128 = none. Only the rim bends.
  // A point d from the edge looks inward by 1.1 x rim x (1 - d / rim)^2.6. Circular corners, like
  // the CSS border-radius the surfaces use.
  function buildMap(w, h, r, rim) {
    const key = [w, h, r, rim].join("x");
    if (maps.has(key)) return maps.get(key);
    const max = 1.1 * rim;
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d"), img = g.createImageData(w, h), D = img.data;
    const hw = w / 2, hh = h / 2;
    r = Math.min(r, hw, hh);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const px = x + 0.5 - hw, py = y + 0.5 - hh;
        const qx = Math.abs(px) - (hw - r), qy = Math.abs(py) - (hh - r);
        let d, nx = 0, ny = 0;
        if (qx > 0 && qy > 0) { // corner: distance from the corner's circle
          const len = Math.hypot(qx, qy);
          d = r - len; nx = qx / len * Math.sign(px); ny = qy / len * Math.sign(py);
        } else if (qx > qy) { d = r - qx; nx = Math.sign(px); }
        else { d = r - qy; ny = Math.sign(py); }
        let dx = 0, dy = 0;
        if (d >= 0 && d < rim) {
          const m = 1.1 * rim * Math.pow(1 - d / rim, 2.6);
          dx = -nx * m; dy = -ny * m; // look inward
        }
        const o = (y * w + x) * 4;
        D[o] = Math.round(127.5 + dx / max * 127.5); D[o + 1] = Math.round(127.5 + dy / max * 127.5); D[o + 2] = 128; D[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    const url = c.toDataURL("image/png");
    // Wait for the map to decode before a surface points at the filter, or it draws without its blur.
    const ready = new Promise((res) => { const im = new Image(); im.onload = res; im.onerror = res; im.src = url; if (im.decode) im.decode().then(res, res); });
    const m = { url, max, ready };
    maps.set(key, m);
    if (maps.size > 24) maps.delete(maps.keys().next().value);
    return m;
  }

  let lensSeq = 0;
  const SVGNS = "http://www.w3.org/2000/svg";
  // Give a surface the rim lens. parent: where its <svg> goes (the same shadow root / document).
  // split: how far the three colour passes separate (0.15 = red 15% further, blue 15% less).
  function lens(el, parent, opts = {}) {
    if (!lensOK()) return { update() {}, remove() {} };
    const id = "sayg-lens-" + (++lensSeq) + "-" + Math.random().toString(36).slice(2, 7);
    const svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("width", "0"); svg.setAttribute("height", "0"); svg.setAttribute("aria-hidden", "true");
    svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
    parent.appendChild(svg);
    let last = "", gone = false;
    const split = opts.split == null ? 0.15 : opts.split;
    async function update() {
      if (gone) return;
      const b = el.getBoundingClientRect();
      const w = Math.round(b.width), h = Math.round(b.height);
      const cs = getComputedStyle(el);
      // Skip small surfaces, and surfaces on their own compositing layer, where Chrome can draw
      // the map instead of the bent backdrop.
      if (w < 32 || h < 32 || (cs.willChange && cs.willChange !== "auto")) { el.style.removeProperty(P + "lens"); last = ""; return; }
      const r = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, w / 2, h / 2);
      const rim = Math.max(4, Math.min(opts.rim || 44, Math.min(w, h) / 3.5));
      const key = [w, h, Math.round(r), Math.round(rim)].join("x");
      if (key === last) return;
      last = key;
      const m = buildMap(w, h, Math.round(r), Math.round(rim));
      const sc = 2 * m.max;
      const pass = (s, ch) => {
        const mat = { R: "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0", G: "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0", B: "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" }[ch];
        return `<feDisplacementMap in="SourceGraphic" in2="map" scale="${(sc * s).toFixed(2)}" xChannelSelector="R" yChannelSelector="G" result="d${ch}"/>` +
          `<feColorMatrix in="d${ch}" type="matrix" values="${mat}" result="c${ch}"/>`;
      };
      svg.innerHTML = `<filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB">` +
        `<feImage href="${m.url}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>` +
        (split > 0
          ? pass(1 + split, "R") + pass(1, "G") + pass(1 - split, "B") +
            `<feBlend in="cR" in2="cG" mode="screen" result="rg"/><feBlend in="rg" in2="cB" mode="screen"/>`
          : `<feDisplacementMap in="SourceGraphic" in2="map" scale="${sc.toFixed(2)}" xChannelSelector="R" yChannelSelector="G"/>`) +
        `</filter>`;
      await m.ready;
      if (!gone && last === key) el.style.setProperty(P + "lens", "url(#" + id + ")");
    }
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => update()) : null;
    if (ro) ro.observe(el);
    update();
    return {
      update,
      remove() { gone = true; if (ro) ro.disconnect(); svg.remove(); el.style.removeProperty(P + "lens"); }
    };
  }

  return { STATES, CSS: CSS_TEXT, register, tokens, apply, decide, fallback, grid, lens, lensOK, buildMap, lum };
})();
if (typeof module !== "undefined") module.exports = SayItGlass;
