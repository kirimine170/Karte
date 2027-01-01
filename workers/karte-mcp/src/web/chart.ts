import { escape } from "./layout";

const types = { scatter: "散布図", line: "折れ線グラフ", bar: "棒グラフ", histogram: "ヒストグラム" };
const maxWidth = 2000;
type ChartType = keyof typeof types;

export type ChartSpec = {
  type: ChartType;
  path: string;
  x: string;
  y: string;
  series: string;
  title: string;
  xLabel: string;
  yLabel: string;
  xUnit: string;
  yUnit: string;
  note: string;
  width: number;
  height: number;
  bins: number;
  id: string;
  caption: string;
  source: string;
};

function integer(value: string, fallback: number, min: number, max: number) {
  if (!value) return fallback;
  const n = /^[+-]?\d+$/.test(value) ? Number(value) : NaN;
  return n >= min && n <= max ? n : undefined;
}

export function parseChart(line: string): ChartSpec | string | undefined {
  const match = /^@chart\(((?:[^"')]|"[^"]*"|'[^']*')*)\)(.*)$/.exec(line);
  if (!match) return "@chart の書き方を確認してください．";
  if (match[2].trim()) return;
  const args = match[1].trim();
  const attrs = new Map<string, string>();
  const attr = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"',]+))(?:\s*,\s*|\s+|$)/y;
  while (attr.lastIndex < args.length) {
    const value = attr.exec(args);
    if (!value) return "@chart の書き方を確認してください．";
    attrs.set(value[1], value[2] ?? value[3] ?? value[4]);
  }

  const get = (name: string) => attrs.get(name) ?? "";
  const type = get("type").trim().toLowerCase() || "scatter";
  if (!Object.hasOwn(types, type)) return "グラフの種類（type）を確認してください．";
  const path = get("path").trim();
  const x = get("x");
  const y = get("y");
  const series = get("series");
  if (!path) return "グラフに使う CSV のパス（path）を指定してください．";
  if (!x || (type !== "histogram" && !y)) return "グラフの軸に使う列（x，y）を指定してください．";
  if (type === "histogram" && series) return "ヒストグラムでは系列（series）を指定できません．";
  const id = get("id").trim();
  if (id && !/^[A-Za-z][A-Za-z0-9_-]*$/.test(id)) return "グラフの ID（id）を確認してください．";
  const width = integer(get("width"), 720, 320, maxWidth);
  const height = integer(get("height"), 420, 240, 1600);
  const bins = integer(get("bins"), 10, 1, 100);
  if (width === undefined || height === undefined || bins === undefined) {
    return "グラフの幅（320〜2000），高さ（240〜1600），区間数（1〜100）を確認してください．";
  }
  return {
    type: type as ChartType, path, x, y, series, id, width, height, bins,
    title: get("title"), xLabel: get("xLabel"), yLabel: get("yLabel"), xUnit: get("xUnit"), yUnit: get("yUnit"),
    note: get("note"), caption: get("caption"), source: get("source"),
  };
}

interface Point { x: number; y: number }
interface Series { points: Point[]; categories: Set<number> }

function number(cell: string) {
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(cell) ? Number(cell) : NaN;
}

function readData(spec: ChartSpec, [head, ...rows]: string[][]) {
  if (!rows.length) return "CSV にグラフに使えるデータ行がありません．";
  const columns = new Map(head.map((name, i) => [name.trim(), i]));
  const xCol = columns.get(spec.x);
  const yCol = spec.type === "histogram" ? undefined : columns.get(spec.y);
  const seriesCol = spec.series ? columns.get(spec.series) : undefined;
  if (xCol === undefined || (spec.type !== "histogram" && yCol === undefined) ||
    (spec.series && seriesCol === undefined)) return "指定された列が CSV にありません．";

  const groups = new Map<string, Series>();
  const categories = new Map<string, number>();
  for (const [i, row] of rows.entries()) {
    const name = seriesCol === undefined ? "" : row[seriesCol].trim();
    if (seriesCol !== undefined && !name) return `CSV の ${i + 2} 行目に系列名がありません．`;
    let group = groups.get(name);
    if (!group) {
      group = { points: [], categories: new Set() };
      groups.set(name, group);
    }
    const xCell = row[xCol].trim();
    const y = yCol === undefined ? 0 : number(row[yCol].trim());
    let x: number;
    if (spec.type === "bar") {
      if (!xCell) return `CSV の ${i + 2} 行目に項目名がありません．`;
      x = categories.get(xCell) ?? categories.size;
      categories.set(xCell, x);
      if (group.categories.has(x)) return `CSV の ${i + 2} 行目で項目と系列の組み合わせが重複しています．`;
      group.categories.add(x);
    } else {
      x = number(xCell);
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return `CSV の ${i + 2} 行目に数値として読めない値があります．`;
    group.points.push({ x, y });
  }
  return { groups, categories: [...categories.keys()] };
}

type Range = [min: number, max: number];

function range(values: number[], includeZero = false): Range {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max && (!includeZero || min === 0)) {
    const pad = min === 0 ? 1 : Math.max(Math.abs(min) * 0.1, Number.MIN_VALUE);
    return [min - pad, max + pad];
  }
  return includeZero ? [Math.min(0, min), Math.max(0, max)] : [min, max];
}

const coord = (n: number) => Number(n.toFixed(3));
const fraction = (n: number, [min, max]: Range) => (n - min) / (max - min);
const tickCount = 6;

function axisTicks([min, max]: Range) {
  const samples = Array.from({ length: tickCount }, (_, i) =>
    i === tickCount - 1 ? max : min + (i / (tickCount - 1)) * (max - min));
  // Only show the endpoints if floating-point rounding merges tick values before formatting.
  const values = new Set(samples).size === tickCount ? samples : [min, max];
  let labels = values.map(String);
  for (let precision = 6; precision < 17; precision++) {
    const rounded = values.map(value => Number(value.toPrecision(precision)));
    if (!rounded.every(Number.isFinite) || new Set(rounded).size !== values.length) continue;
    labels = rounded.map(String);
    if (precision === 6) return { labels, labelWidth: 0 };
    break;
  }
  // Estimate the width of the longer numeric labels at an 11 px font size.
  return { labels, labelWidth: Math.max(...labels.map(label => label.length)) * 7 };
}

function label(value: string, x: number, y: number, size: number, attrs = 'text-anchor="middle"') {
  return `<text x="${coord(x)}" y="${coord(y)}" font-size="${size}" ${attrs}>${escape(value)}</text>`;
}

function line(kind: string, x1: number, y1: number, x2: number, y2: number, attrs = "") {
  return `<line class="${kind}" x1="${coord(x1)}" y1="${coord(y1)}" x2="${coord(x2)}" y2="${coord(y2)}"${attrs}/>`;
}

const pointStyles = [
  { marker: '<circle r="3.5"/>', dash: "" },
  { marker: '<rect x="-3.5" y="-3.5" width="7" height="7"/>', dash: "8 4" },
  { marker: '<path d="M 0 -4 L 4 3.5 L -4 3.5 Z"/>', dash: "2 3" },
  { marker: '<path d="M 0 -4 L 4 0 L 0 4 L -4 0 Z"/>', dash: "10 3 2 3" },
  { marker: '<path d="M -4 -3.5 H 4 L 0 4 Z"/>', dash: "14 5" },
  { marker: '<path d="M -4 0 H 4 M 0 -4 V 4"/>', dash: "4 3" },
  { marker: '<path d="M -3 -3 L 3 3 M -3 3 L 3 -3"/>', dash: "6 3 2 3" },
  { marker: '<path d="M -4 0 L -2 -3.5 H 2 L 4 0 L 2 3.5 H -2 Z"/>', dash: "3 3 3 6" },
  { marker: '<path d="M -4 -4 H 4 L 1 0 L 4 4 H -4 L -1 0 Z"/>', dash: "2 3 2 3 9 3" },
];
const dash = (i: number) => pointStyles[i].dash ? ` stroke-dasharray="${pointStyles[i].dash}"` : "";
const marker = (x: number, y: number, i: number) =>
  `<g class="chart-marker" transform="translate(${coord(x)} ${coord(y)})">${pointStyles[i].marker}</g>`;

const plainBars = 4;
const hatchSize = 6;
const hatches = [
  "M -6 6 L 6 -6 M 0 6 L 6 0 M 0 12 L 12 0",
  "M -6 0 L 6 12 M 0 0 L 6 6 M 0 -6 L 12 6",
  "M 3 0 V 6",
  "M 0 3 H 6",
  "M 3 3 h 0.1",
];

const hatchId = (figure: number, series: number) => `chart:${figure}:${series}`;

function bar(x: number, y: number, zero: number, width: number, series: number, figure: number) {
  const fill = series < plainBars ? "" : ` fill="url(#${hatchId(figure, series)})"`;
  return `<rect class="chart-bar" data-series="${series}" x="${coord(x)}" y="${coord(Math.min(y, zero))}" width="${coord(width)}" height="${coord(Math.abs(y - zero))}"${fill}/>`;
}

function axisLabel(label: string, unit: string) {
  return unit ? `${label} (${unit})` : label;
}

export function renderChart(spec: ChartSpec, rows: string[][], figure: number) {
  const data = readData(spec, rows);
  if (typeof data === "string") return data;
  const { groups, categories } = data;
  const histogram = spec.type === "histogram";
  const categorical = spec.type === "bar";
  const seriesLimit = categorical ? plainBars + hatches.length : pointStyles.length;
  if (groups.size > seriesLimit) return `グラフに表示できる系列は ${seriesLimit} 種類までです．`;

  const values = [...groups.values()].flatMap(group => group.points);
  const counts = Array<number>(histogram ? spec.bins : 0).fill(0);
  const xRange: Range = categorical ? [0, categories.length] : range(values.map(p => p.x));
  if (!Number.isFinite(xRange[1] - xRange[0])) return "グラフに使う数値の範囲が広すぎます．";
  if (histogram) {
    for (const { x } of values) counts[Math.min(spec.bins - 1, Math.floor(fraction(x, xRange) * spec.bins))]++;
  }
  const yRange: Range = histogram ? [0, Math.max(...counts)] : range(values.map(p => p.y), categorical);
  if (!Number.isFinite(yRange[1] - yRange[0])) return "グラフに使う数値の範囲が広すぎます．";

  const xTicks = categorical ? undefined : axisTicks(xRange);
  const yTicks = axisTicks(yRange);
  const xLabelWidth = xTicks?.labelWidth ?? 0;
  const left = Math.max(72, yTicks.labelWidth + 32, xLabelWidth / 2 + 4);
  const top = 52;
  const rightMargin = spec.series ? 150 : 32;
  const tickSpace = xTicks ? (xTicks.labels.length - 1) * (xLabelWidth + 4) : 0;
  const w = Math.max(spec.width - rightMargin - 72, tickSpace);
  const right = left + w;
  const legendX = right + 20;
  const legendTop = top + 8;
  const legendStep = 22;
  const legendSize = 11;
  const names = spec.series ? [...groups.keys()] : [];
  // Leave room for wide characters and for whitespace at the edge of the figure.
  const labelWidth = Math.max(0, ...names.map(name => name.length * 14));
  if (labelWidth > maxWidth) return "凡例を表示できるよう，系列名を短くしてください．";
  const plotWidth = right + Math.max(rightMargin, xLabelWidth / 2 + 4);
  const width = names.length ? Math.max(plotWidth, legendX + 32 + labelWidth + 8) : plotWidth;
  const legendHeight = names.length ? legendTop + legendStep * names.length + (spec.note ? 16 : 0) : 0;
  const height = Math.max(spec.height, legendHeight);
  const bottom = height - (spec.note ? 82 : 66);
  const h = bottom - top;
  const scaleX = (value: number) => left + fraction(value, xRange) * w;
  const scaleY = (value: number) => bottom - fraction(value, yRange) * h;
  const categoryWidth = w / Math.max(categories.length, 1);
  const barWidth = categoryWidth * 0.72 / groups.size;
  if (categorical && groups.size > plainBars && barWidth < hatchSize) {
    return "棒の模様を見分けられるよう，グラフの幅を広げるか，項目や系列を減らしてください．";
  }

  const svg: string[] = [];
  if (categorical && groups.size > plainBars) {
    const patterns = hatches.slice(0, groups.size - plainBars).map((path, i) =>
      `<pattern id="${hatchId(figure, i + plainBars)}" width="${hatchSize}" height="${hatchSize}" patternUnits="userSpaceOnUse"><path class="chart-hatch" d="${path}"/></pattern>`);
    svg.push(`<defs>${patterns.join("")}</defs>`);
  }
  if (spec.title) svg.push(label(spec.title, width / 2, 26, 18, 'text-anchor="middle" font-weight="600"'));
  for (let i = 0; i < tickCount; i++) {
    if (i < yTicks.labels.length) {
      const y = bottom - (i / (yTicks.labels.length - 1)) * h;
      svg.push(line("chart-grid", left, y, right, y),
        label(yTicks.labels[i], left - 8, y + 4, 11, 'text-anchor="end"'));
    }
    if (xTicks && i < xTicks.labels.length) {
      const x = left + (i / (xTicks.labels.length - 1)) * w;
      svg.push(line("chart-grid", x, top, x, bottom),
        label(xTicks.labels[i], x, bottom + 18, 11));
    }
  }
  categories.forEach((name, i) => svg.push(label(name, scaleX(i + 0.5), bottom + 18, 11)));
  const center = coord(top + h / 2);
  svg.push(line("chart-axis", left, top, left, bottom), line("chart-axis", left, bottom, right, bottom),
    label(axisLabel(spec.xLabel || spec.x, spec.xUnit), left + w / 2, bottom + 44, 12),
    label(axisLabel(spec.yLabel || spec.y || "件数", spec.yUnit), 18, center, 12,
      `text-anchor="middle" transform="rotate(-90 18 ${center})"`));

  const binWidth = w / spec.bins;
  counts.forEach((count, i) => svg.push(bar(left + i * binWidth, scaleY(count), bottom, binWidth, 2, figure)));
  let i = 0;
  for (const group of groups.values()) {
    const { points } = group;
    if (categorical) {
      for (const { x, y } of points) svg.push(bar(scaleX(x) + categoryWidth * 0.14 + i * barWidth,
        scaleY(y), scaleY(0), barWidth, i, figure));
    } else if (!histogram) {
      if (spec.type === "line") {
        points.sort((a, b) => a.x - b.x);
        const coords = points.map(p => `${coord(scaleX(p.x))},${coord(scaleY(p.y))}`).join(" ");
        svg.push(`<polyline class="chart-curve" points="${coords}"${dash(i)}/>`);
      }
      for (const { x, y } of points) svg.push(marker(scaleX(x), scaleY(y), i));
    }
    i++;
  }

  names.forEach((name, i) => {
    const y = legendTop + legendStep * i;
    if (categorical) {
      const half = i < plainBars ? 4 : 6;
      svg.push(bar(legendX, y - half, y + half, 24, i, figure));
    } else {
      svg.push(line("chart-curve", legendX, y, legendX + 24, y, dash(i)), marker(legendX + 12, y, i));
    }
    svg.push(label(name, legendX + 32, y + 4, legendSize, 'text-anchor="start"'));
  });
  if (spec.note) svg.push(label(spec.note, width / 2, height - 10, 11));
  const name = escape(spec.title || types[spec.type]);
  const id = spec.id ? ` id="${escape(spec.id)}"` : "";
  const source = spec.source ? `<span class="chart-source">出典：${escape(spec.source)}</span>` : "";
  const caption = spec.caption ? ` ${escape(spec.caption)}` : "";
  return { html: `<figure class="karte-chart-figure"${id}>
<div class="karte-chart" data-chart-type="${spec.type}"><svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${name}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><title>${name}</title>${svg.join("")}</svg></div>
<figcaption><strong>図 ${figure}</strong>${caption}${source}</figcaption></figure>\n` };
}
