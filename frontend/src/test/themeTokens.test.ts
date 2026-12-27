/**
 * @vitest-environment node
 *
 * Цвет и размеры в jsdom не считаются, поэтому тема проверяется по тексту: значения `index.css` — против
 * `tokens.css` макета, контраст пар — расчётом, правила оформления — поиском по `src/`.
 */
/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

type Theme = "light" | "dark";
type Vars = Record<Theme, Record<string, string>>;

const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "");
const css = stripComments(readFileSync("src/index.css", "utf8"));
const mockup = stripComments(
  readFileSync("../docs/superpowers/design/2026-12-26-metro-redesign/tokens.css", "utf8")
);

function normalize(value: string): string {
  const v = value.trim().toUpperCase();
  return v.replace(/^#([0-9A-F])([0-9A-F])([0-9A-F])$/, "#$1$1$2$2$3$3");
}

/** Переменные из блоков `:root` (светлая тема) и `[data-theme="dark"]`; поздний блок перекрывает ранний. */
function readVars(source: string): Vars {
  const vars: Vars = { light: {}, dark: {} };
  for (const [, head, body] of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = head.slice(head.lastIndexOf(";") + 1).split(",").map((s) => s.trim().replace(/"/g, ""));
    const themes: Theme[] = [];
    if (selectors.includes(":root")) themes.push("light");
    if (selectors.includes("[data-theme=dark]")) themes.push("dark");
    for (const [, name, value] of body.matchAll(/--([\w-]+)\s*:\s*([^;}]+)/g)) {
      for (const theme of themes) vars[theme][name] = normalize(value);
    }
  }
  return vars;
}

const app = readVars(css);
const mock = readVars(mockup);

/** Токен приложения → переменная макета. */
const FROM_MOCKUP: Record<string, string> = {
  "bg-page": "page", "bg-surface": "surf", "bg-surface-sunken": "sunk", "bg-surface-hover": "hover",
  "bg-section-header": "sunk2", "text-primary": "fg", "text-secondary": "fg2", "text-tertiary": "fg3",
  "text-muted": "c3", "border-subtle": "line", "border-default": "line2", "accent-primary": "our",
  "accent-primary-hover": "act", "accent-primary-soft": "sel", "accent-primary-text": "key-fg",
  "action-primary": "act", "action-primary-text": "act-fg", warning: "wn", "warning-strong": "wn",
  "warning-text": "wn", "warning-soft": "wnb", "neutral-soft": "sunk", "neutral-border": "line2",
  "neutral-text": "fg2", "neutral-dot": "c3", "delta-up": "up", "delta-up-bar": "up-bar", "delta-up-soft": "u2",
  "delta-down": "dn", "delta-down-bar": "dn-bar", "delta-down-soft": "d2", track: "sunk", "dot-other": "line2",
  "catalog-wait": "c6", "tab-idle": "line", "tab-hover": "hover",
  nav: "nav", "nav-fg": "nav-fg", "nav-fg-secondary": "nav-fg2", "nav-avatar": "ava", "nav-avatar-fg": "ava-fg",
  our: "our", "heat-up-1": "u1", "heat-up-2": "u2", "heat-up-3": "u3", "heat-down-1": "d1", "heat-down-2": "d2",
  "line-track": "rail", "kp-1": "p1", "kp-2": "p2", "kp-3": "p3", "kp-4": "p4", "kp-on": "pd", key: "key",
  "key-fg": "key-fg", "group-catalog": "c2", "group-contractor": "c4", "group-outside": "c5",
};

/** Значения, которых в `tokens.css` нет: пара «светлая, тёмная». */
const LITERAL: Record<string, [string, string]> = {
  "border-strong": ["#98A4BA", "#667188"],
  "accent-primary-border": ["#C3CDE2", "#4C566A"],
  "action-primary-hover": ["#3D5485", "#C5CFE2"],
  "warning-border": ["#E6D3AE", "#55492F"],
  "kp-5": ["#9C3F6E", "#D985AE"],
  "kp-6": ["#6F7420", "#C3C46E"],
  "kp-7": ["#5A6472", "#A7B4BC"],
};

/** Токены, которые облик не меняет: пара «светлая, тёмная». */
const UNCHANGED: Record<string, [string, string]> = {
  "danger": ["#C44545", "#E07878"],
  "danger-soft": ["#F9E7E7", "#3A2929"],
  "danger-border": ["#E8C8C8", "#4A3434"],
  "danger-text": ["#7A2424", "#E8A0A0"],
  "info": ["#4A7290", "#7AA0BE"],
  "info-soft": ["#E5EEF4", "#2A323D"],
  "info-border": ["#C5D7E2", "#3A4854"],
  "info-text": ["#2C4A60", "#A5C0D6"],
  "source-classifier": ["#5B21B6", "#A78BFA"],
  "source-classifier-soft": ["#EDE9FE", "#2E2A45"],
  "source-classifier-border": ["#DDD6FE", "#453D63"],
  "source-classifier-text": ["#4C1D95", "#C4B5FD"],
  "chart-1": ["#2a78d6", "#3987e5"],
  "chart-2": ["#eb6834", "#d95926"],
  "chart-3": ["#1baf7a", "#199e70"],
  "chart-4": ["#eda100", "#c98500"],
  "chart-5": ["#e87ba4", "#d55181"],
  "chart-6": ["#008300", "#008300"],
  "chart-7": ["#4a3aa7", "#9085e9"],
  "chart-8": ["#e34948", "#e66767"],
  "chart-rest": ["#898781", "#898781"],
  "mark-lowest": ["#2563A8", "#6DA7EC"],
  "mark-freshest": ["#0E7C7B", "#4FC3C1"],
  "mark-contractor": ["#7A4FB5", "#A585E6"],
  "mark-contractor-soft": ["#EEE6F8", "#33293F"],
  "mark-on": ["#FFFFFF", "#1A1D24"],
  "object-data": ["#77680F", "#C9B85A"],
  "object-data-soft": ["#F3F0DA", "#33321F"],
  "suspect-twin": ["#A8327A", "#DA6FA8"],
  "suspect-twin-soft": ["#F8E4EF", "#3A2734"],
  "part-1": ["#5F8568", "#8FAB91"],
  "part-2": ["#A9C2AE", "#4F6A55"],
  "part-3": ["#C9B98F", "#8A7D57"],
  "part-4": ["#B9B5AA", "#5E6168"],
  "part-5": ["#DCD8CC", "#464A52"],
  "part-6": ["#9C998F", "#6E6B65"],
  "work-type-1": ["#3A8A4F", "#4FA066"],
  "work-type-2": ["#7048C8", "#9A82EE"],
  "work-type-1-on-plate": ["#5DB476", "#5DB476"],
  "work-type-2-on-plate": ["#9A82EE", "#9A82EE"],
  "level1": ["#F1F4F0", "#20262A"],
  "level2": ["#E6EEE7", "#263029"],
  "rail": ["#BCD2C1", "#3A4D40"],
  "rail-strong": ["#3A8A4F", "#4FA066"],
  "plate": ["#2D3A30", "#252B28"],
  "work-band": ["#E3EFE6", "#2B3A30"],
  "work-deemph": ["#CFCBC0", "#4A4F58"],
  "outlier-ring": ["#E0457B", "#F06A95"],
  "outlier-ring-on-plate": ["#FF8FB5", "#FF8FB5"],
};

describe("тема: токены", () => {
  it("предпосылка: обе палитры прочитаны с диска", () => {
    expect(app.light["bg-page"]).toBeDefined();
    expect(app.dark["bg-page"]).toBeDefined();
    expect(mock.light.page).toBeDefined();
    expect(mock.dark.page).toBeDefined();
  });

  it.each(["light", "dark"] as const)("%s: значения равны макету и таблице участников", (theme) => {
    const index = theme === "light" ? 0 : 1;
    const expected = {
      ...Object.fromEntries(Object.entries(FROM_MOCKUP).map(([name, from]) => [name, mock[theme][from]])),
      ...Object.fromEntries(Object.entries(LITERAL).map(([name, pair]) => [name, pair[index]])),
    };
    const actual = Object.fromEntries(Object.keys(expected).map((name) => [name, app[theme][name]]));
    expect(actual).toEqual(expected);
  });

  it.each(["light", "dark"] as const)("%s: тень одна, фокус — акцент макета на четверть", (theme) => {
    const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ");
    const shadow = mock[theme].shadow.replace(/\s|0(?=\.)/g, "");
    for (const name of ["shadow-popover", "shadow-modal"]) {
      expect(app[theme][name].replace(/\s|0(?=\.)/g, "")).toBe(shadow);
    }
    expect(app[theme]["shadow-focus"]).toBe(`0 0 0 3PX RGBA(${rgb(mock[theme].focus)}, 0.25)`);
  });

  it("палитры вне облика не изменились", () => {
    for (const [name, [light, dark]] of Object.entries(UNCHANGED)) {
      expect([name, app.light[name], app.dark[name]]).toEqual([name, normalize(light), normalize(dark)]);
    }
  });

  it("у каждого нового токена есть имя Tailwind", () => {
    const theme = /@theme inline \{([^}]*)\}/.exec(css)![1];
    const added = [...Object.keys(FROM_MOCKUP).slice(Object.keys(FROM_MOCKUP).indexOf("nav")), "kp-5", "kp-6", "kp-7"];
    const missing = added.filter((name) => !new RegExp(`--color-${name}:\\s+var\\(--${name}\\);`).test(theme));
    expect(missing).toEqual([]);
  });
});

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const PAIRS: [string, string][] = [
  ["text-primary", "bg-surface"], ["text-secondary", "bg-surface"], ["text-tertiary", "bg-surface"],
  ["delta-up", "heat-up-1"], ["delta-up", "heat-up-2"],
  ["delta-down", "heat-down-1"], ["delta-down", "heat-down-2"],
  ["text-primary", "heat-up-3"], ["nav-fg", "nav"], ["nav-fg-secondary", "nav"],
  ...[1, 2, 3, 4, 5, 6, 7].map((n): [string, string] => ["kp-on", `kp-${n}`]),
];

describe("тема: контраст", () => {
  it.each(["light", "dark"] as const)("%s: каждая пара не ниже 4,5:1", (theme) => {
    const weak = PAIRS.map(([fg, bg]) => ({ fg, bg, ratio: contrast(app[theme][fg], app[theme][bg]) })).filter(
      (pair) => !(pair.ratio >= 4.5)
    );
    expect(weak).toEqual([]);
  });
});

const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
  .map((path) => path.replace(/\\/g, "/"))
  .filter((path) => /\.(tsx?|css)$/.test(path) && path !== "test/themeTokens.test.ts");
const read = (path: string) => readFileSync(`src/${path}`, "utf8");

describe("тема: шрифт и размеры", () => {
  it("в src/ нет серифа и начертаний, которые не подключены", () => {
    const banned = /font-serif|--font-serif|(?<![-\w])serif(?![-\w"',;])|font-\[650\]|font-bold|cormorant|fontsource[-\w]*\/inter|Inter Variable/i;
    expect(sources.length).toBeGreaterThan(100);
    expect(sources.filter((path) => banned.test(stripComments(read(path))))).toEqual([]);
  });

  it("подключены три начертания Fira Sans, пакетов Inter и Cormorant нет", () => {
    for (const weight of [400, 500, 600]) expect(css).toContain(`@fontsource/fira-sans/${weight}.css`);
    const manifest = readFileSync("package.json", "utf8");
    expect(manifest).toContain('"@fontsource/fira-sans"');
    expect(manifest).not.toMatch(/fontsource(-variable)?\/(inter|cormorant)/);
    expect(app.light["font-sans"]).toMatch(/^"FIRA SANS",/);
    expect(css).toContain("font-variant-numeric: tabular-nums lining-nums;");
  });

  it("все H1 одного вида", () => {
    const headings = sources
      .filter((path) => path.endsWith(".tsx") && !path.endsWith(".test.tsx"))
      .flatMap((path) => [...read(path).matchAll(/<h1\b[^<]*?className="([^"]*)"/g)].map((m) => [path, m[1]]));
    expect(headings.length).toBeGreaterThanOrEqual(7);
    for (const [path, classes] of headings) {
      expect([path, classes]).toEqual([path, expect.stringContaining("text-3xl font-semibold text-fg")]);
    }
  });

  const block = (pattern: RegExp) => pattern.exec(css)?.[1] ?? "";
  const size = (source: string, name: string) => new RegExp(`--text-${name}:\\s*(\\d+)px`).exec(source)?.[1];

  it("шкала — в @theme, а не в @theme inline; вне экранов КП размеры прежние", () => {
    expect(block(/@theme inline \{([^}]*)\}/)).not.toMatch(/--text-[\w-]+\s*:/);
    const theme = block(/@theme \{([^}]*)\}/);
    const names = ["2xs", "xs", "sm", "base", "md", "lg", "xl", "2xl", "3xl"];
    expect(names.map((name) => size(theme, name))).toEqual(["11", "12", "13", "14", "15", "18", "22", "26", "27"]);
  });

  it("на экранах КП от 1700 px — 13/14/15 px, строки 1,45", () => {
    const wide = block(/@media \(min-width: 1700px\) \{\s*\.kp-screen \{([^}]*)\}/);
    expect(["xs", "sm", "base"].map((name) => size(wide, name))).toEqual(["13", "14", "15"]);
    expect(block(/\n\.kp-screen \{([^}]*)\}/)).toContain("line-height: 1.45;");
    for (const page of ["OurPriceRoundPage", "OurPriceOfferPage", "KpFilePage"]) {
      expect(read(`pages/tenders/our-price/${page}.tsx`)).toContain('"kp-screen container-wide');
    }
  });

  it("на экранах КП в пикселях пишутся только крупные числа, которых нет в шкале", () => {
    const large = new Set(["17", "19", "20", "34", "38", "42", "46", "54"]);
    const found: string[] = [];
    for (const dir of ["pages/tenders/our-price", "components/ui-domain"]) {
      for (const name of readdirSync(`src/${dir}`)) {
        if (!/\.tsx?$/.test(name) || name.includes(".test.")) continue;
        for (const [, px] of read(`${dir}/${name}`).matchAll(/text-\[([\d.]+)px\]/g)) {
          if (!large.has(px)) found.push(`${name}: ${px}px`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
