import { Resvg } from "@resvg/resvg-js";
import ExcelJS from "exceljs";
import { formatNumber, type Chart, type Kpi, type ReportContent } from "./report.js";

const WIDTH = 1600; const MARGIN = 40; const GAP = 20;
const CARD_HEIGHT = 380; const KPI_HEIGHT = 120; const HEADER_HEIGHT = 112;
const color = { page: "#f1f0ec", surface: "#fcfcfb", ink: "#0b0b0b", secondary: "#52514e", muted: "#898781", grid: "#e6e5df", axis: "#c3c2b7", series: "#2a78d6", noticeFill: "#fdf1d3", noticeLine: "#eda100" };
const FONT = "Ubuntu";

const compact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const escapeXml = (text: string) => text.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);

function fit(text: string, width: number, size: number): string {
  const max = Math.floor(width / (size * 0.56));
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function text(x: number, y: number, value: string, size: number, fill: string, options: { anchor?: "start" | "middle" | "end"; weight?: number } = {}): string {
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" fill="${fill}" text-anchor="${options.anchor ?? "start"}" font-weight="${options.weight ?? 400}">${escapeXml(value)}</text>`;
}

function niceTicks(minimum: number, maximum: number): number[] {
  const span = maximum - minimum || 1;
  const rough = span / 4; const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? rough;
  const ticks: number[] = [];
  for (let tick = Math.floor(minimum / step) * step; tick < maximum + step; tick += step) ticks.push(tick);
  return ticks;
}

/** Barra horizontal: base reta no zero e ponta arredondada em 4px. */
function barPath(x0: number, x1: number, y: number, height: number): string {
  const r = Math.min(4, Math.abs(x1 - x0), height / 2);
  const dir = x1 >= x0 ? 1 : -1;
  return `M${x0} ${y}H${x1 - dir * r}Q${x1} ${y} ${x1} ${y + r}V${y + height - r}Q${x1} ${y + height} ${x1 - dir * r} ${y + height}H${x0}Z`;
}

function drawBars(chart: Chart, x: number, y: number, width: number, height: number): string {
  const values = chart.points.map((p) => p.value);
  const low = Math.min(0, ...values); const high = Math.max(0, ...values);
  const labelWidth = 170; const valueRoom = 110;
  const plotX = x + labelWidth; const plotWidth = width - labelWidth - valueRoom - (low < 0 ? valueRoom : 0);
  const originX = plotX + (low < 0 ? valueRoom : 0);
  const scale = (value: number) => originX + ((value - low) / (high - low || 1)) * plotWidth;
  const zero = scale(0);
  const band = height / chart.points.length;
  const thickness = Math.min(24, band * 0.62);
  let out = `<line x1="${zero}" x2="${zero}" y1="${y}" y2="${y + height}" stroke="${color.axis}"/>`;
  chart.points.forEach((point, index) => {
    const barY = y + index * band + (band - thickness) / 2;
    const end = scale(point.value);
    out += text(x + labelWidth - 12, barY + thickness / 2 + 5, fit(point.label, labelWidth - 16, 14), 14, color.secondary, { anchor: "end" });
    out += `<path d="${barPath(zero, end, barY, thickness)}" fill="${color.series}"/>`;
    out += text(end + (point.value >= 0 ? 8 : -8), barY + thickness / 2 + 5, formatNumber(point.value), 14, color.ink, { anchor: point.value >= 0 ? "start" : "end", weight: 500 });
  });
  return out;
}

function drawLine(chart: Chart, x: number, y: number, width: number, height: number): string {
  const values = chart.points.map((p) => p.value);
  const ticks = niceTicks(Math.min(0, ...values), Math.max(...values, 0));
  const low = ticks[0]!; const high = ticks[ticks.length - 1]!;
  const axisRoom = 70; const bottomRoom = 30; const endRoom = 90;
  const plotX = x + axisRoom; const plotWidth = width - axisRoom - endRoom; const plotHeight = height - bottomRoom;
  const px = (index: number) => plotX + (index / (chart.points.length - 1)) * plotWidth;
  const py = (value: number) => y + plotHeight - ((value - low) / (high - low || 1)) * plotHeight;
  let out = "";
  for (const tick of ticks) {
    out += `<line x1="${plotX}" x2="${plotX + plotWidth}" y1="${py(tick)}" y2="${py(tick)}" stroke="${tick === 0 ? color.axis : color.grid}"/>`;
    out += text(plotX - 10, py(tick) + 4, compact.format(tick), 13, color.muted, { anchor: "end" });
  }
  const stride = Math.max(1, Math.ceil(chart.points.length / 12));
  chart.points.forEach((point, index) => {
    if (index % stride === 0 || index === chart.points.length - 1) out += text(px(index), y + height - 6, fit(point.label, 90, 13), 13, color.muted, { anchor: "middle" });
  });
  const line = chart.points.map((p, i) => `${i ? "L" : "M"}${px(i)} ${py(p.value)}`).join("");
  out += `<path d="${line}L${px(chart.points.length - 1)} ${py(Math.max(low, 0))}L${px(0)} ${py(Math.max(low, 0))}Z" fill="${color.series}" fill-opacity="0.1"/>`;
  out += `<path d="${line}" fill="none" stroke="${color.series}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  const last = chart.points.length - 1;
  const peak = values.indexOf(Math.max(...values));
  for (const index of new Set([peak, last])) {
    const point = chart.points[index]!;
    out += `<circle cx="${px(index)}" cy="${py(point.value)}" r="6" fill="${color.series}" stroke="${color.surface}" stroke-width="2"/>`;
    const atEnd = index === last;
    out += text(px(index) + (atEnd ? 12 : 0), py(point.value) + (atEnd ? 5 : -14), formatNumber(point.value), 14, color.ink, { anchor: atEnd ? "start" : "middle", weight: 500 });
  }
  return out;
}

function card(x: number, y: number, width: number, height: number): string {
  return `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="10" fill="${color.surface}" stroke="${color.grid}"/>`;
}

function drawChart(chart: Chart, x: number, y: number, width: number): string {
  const pad = 24;
  return card(x, y, width, CARD_HEIGHT)
    + text(x + pad, y + 38, fit(chart.title, width - pad * 2, 20), 20, color.ink, { weight: 500 })
    + text(x + pad, y + 62, fit(chart.subtitle, width - pad * 2, 14), 14, color.secondary)
    + (chart.type === "line" ? drawLine : drawBars)(chart, x + pad, y + 84, width - pad * 2, CARD_HEIGHT - 84 - pad);
}

function drawKpis(kpis: Kpi[], y: number): string {
  const width = (WIDTH - MARGIN * 2 - GAP * (kpis.length - 1)) / kpis.length;
  return kpis.map((kpi, index) => {
    const x = MARGIN + index * (width + GAP);
    const value = formatNumber(kpi.value);
    return card(x, y, width, KPI_HEIGHT)
      + text(x + 24, y + 38, fit(kpi.label, width - 48, 16), 16, color.secondary)
      + text(x + 24, y + 92, value, Math.min(42, (width - 48) / (value.length * 0.6)), color.ink, { weight: 500 });
  }).join("");
}

export function reportNotice(content: ReportContent): string {
  return content.illustrative ? "DADOS ILUSTRATIVOS: gerados pelo modelo, não representam a empresa. Não use para decisões." : content.notice ?? "";
}

export function renderDashboardSvg(content: ReportContent): string {
  const rows = Math.ceil(content.charts.length / 2);
  const noticeText = reportNotice(content);
  const notice = noticeText ? 52 : 0;
  const kpiY = HEADER_HEIGHT + notice;
  const chartsY = kpiY + KPI_HEIGHT + GAP;
  const height = chartsY + rows * CARD_HEIGHT + (rows - 1) * GAP + 56;
  const half = (WIDTH - MARGIN * 2 - GAP) / 2;
  const titleWidth = WIDTH - MARGIN * 2;
  const titleSize = Math.max(24, Math.min(36, Math.floor(titleWidth / (content.title.length * 0.56))));
  let body = text(MARGIN, 66, fit(content.title, titleWidth, titleSize), titleSize, color.ink, { weight: 500 })
    + text(MARGIN, 96, `${formatNumber(content.table.rows.length)} linhas analisadas${content.sources > 1 ? ` de ${content.sources} fontes` : ""} · valores calculados diretamente dos dados`, 16, color.secondary);
  if (noticeText) {
    body += `<rect x="${MARGIN}" y="${HEADER_HEIGHT}" width="${WIDTH - MARGIN * 2}" height="38" rx="8" fill="${color.noticeFill}" stroke="${color.noticeLine}"/>`
      + text(MARGIN + 18, HEADER_HEIGHT + 25, noticeText, 16, color.ink, { weight: 500 });
  }
  body += drawKpis(content.kpis, kpiY);
  content.charts.forEach((chart, index) => {
    const row = Math.floor(index / 2);
    const fullWidth = index === content.charts.length - 1 && index % 2 === 0;
    body += drawChart(chart, MARGIN + (index % 2) * (half + GAP), chartsY + row * (CARD_HEIGHT + GAP), fullWidth ? WIDTH - MARGIN * 2 : half);
  });
  body += text(MARGIN, height - 22, "Local AI Studio · painel no estilo de BI gerado localmente", 13, color.muted);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}"><rect width="${WIDTH}" height="${height}" fill="${color.page}"/>${body}</svg>`;
}

export function renderDashboardPng(content: ReportContent): Buffer {
  const svg = renderDashboardSvg(content);
  return Buffer.from(new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: FONT } }).render().asPng());
}

const headerFill: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6E5DF" } };

function styleHeader(row: ExcelJS.Row): void { row.font = { bold: true }; row.eachCell((cell) => { cell.fill = headerFill; }); }

export async function buildWorkbook(content: ReportContent, dashboardPng: Buffer): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Local AI Studio";
  const summary = workbook.addWorksheet("Resumo");
  const panel = workbook.addWorksheet("Painel");
  const analysis = workbook.addWorksheet("Análises");
  const data = workbook.addWorksheet("Dados");

  // Dados: valores originais e colunas derivadas com fórmula real.
  const { table } = content;
  const lastRow = table.rows.length + 1;
  const derived = [...new Map(content.charts.filter((c) => c.subtract).map((c) => [c.label, c])).values()];
  styleHeader(data.addRow([...table.columns.map((c) => c.name), ...derived.map((c) => c.label)]));
  const letterOf = new Map(table.columns.map((column, index) => [column.name, data.getColumn(index + 1).letter]));
  derived.forEach((chart, index) => letterOf.set(chart.label, data.getColumn(table.columns.length + index + 1).letter));
  table.rows.forEach((row, rowIndex) => {
    const number = rowIndex + 2;
    const cells: ExcelJS.CellValue[] = row.map((value) => value);
    for (const chart of derived) {
      const left = row[table.columns.findIndex((c) => c.name === chart.metric)];
      const right = row[table.columns.findIndex((c) => c.name === chart.subtract)];
      cells.push({ formula: `${letterOf.get(chart.metric)}${number}-${letterOf.get(chart.subtract)}${number}`, result: typeof left === "number" && typeof right === "number" ? left - right : 0 });
    }
    data.addRow(cells);
  });
  data.views = [{ state: "frozen", ySplit: 1 }];
  data.autoFilter = { from: { row: 1, column: 1 }, to: { row: lastRow, column: table.columns.length + derived.length } };
  data.columns.forEach((column) => { column.width = 18; });
  table.columns.forEach((column, index) => { if (column.numeric) data.getColumn(index + 1).numFmt = "#,##0.##"; });
  derived.forEach((_, index) => { data.getColumn(table.columns.length + index + 1).numFmt = "#,##0.##"; });
  const range = (name: string) => { const letter = letterOf.get(name)!; return `Dados!$${letter}$2:$${letter}$${lastRow}`; };

  // Resumo.
  summary.getColumn(1).width = 44; summary.getColumn(2).width = 22;
  summary.addRow([content.title]).font = { bold: true, size: 16 };
  summary.addRow([`Pedido: ${content.prompt}`]);
  if (reportNotice(content)) summary.addRow([reportNotice(content)]).font = { bold: true, color: { argb: "FF9C5700" } };
  summary.addRow([]);
  styleHeader(summary.addRow(["Indicador", "Valor"]));
  for (const kpi of content.kpis) {
    const row = summary.addRow([kpi.label, { formula: `${kpi.aggregation === "sum" ? "SUM" : "AVERAGE"}(${range(kpi.column)})`, result: kpi.value }]);
    row.getCell(2).numFmt = "#,##0.##";
  }
  summary.addRow([]);
  summary.addRow(["Comentário gerado por IA (revisar antes de usar)"]).font = { bold: true };
  const wrapped = (value: string) => { const row = summary.addRow([value]); summary.mergeCells(row.number, 1, row.number, 6); row.getCell(1).alignment = { wrapText: true, vertical: "top" }; row.height = Math.max(18, Math.ceil(value.length / 120) * 16); };
  wrapped(content.summary);
  content.insights.forEach((insight) => wrapped(`• ${insight}`));
  if (content.droppedInsights) wrapped(`${content.droppedInsights} comentário(s) da IA removido(s) por afirmações sem base nos dados.`);
  summary.addRow([]);
  summary.addRow(["Fatos calculados diretamente dos dados"]).font = { bold: true };
  content.facts.forEach((fact) => wrapped(fact));

  // Análises: tabelas por gráfico, com fórmulas ligadas à aba Dados.
  analysis.getColumn(1).width = 32; analysis.getColumn(2).width = 22;
  for (const chart of content.charts) {
    analysis.addRow([chart.title]).font = { bold: true, size: 13 };
    styleHeader(analysis.addRow([chart.category, chart.subtitle]));
    for (const point of chart.points) {
      const number = analysis.rowCount + 1;
      const fn = chart.aggregation === "sum" ? "SUMIF" : "AVERAGEIF";
      const value: ExcelJS.CellValue = chart.grouped || (point.label === "Outros" && !table.rows.some((r) => r.includes("Outros")))
        ? point.value
        : { formula: `${fn}(${range(chart.category)},A${number},${range(chart.label)})`, result: point.value };
      analysis.addRow([point.label, value]).getCell(2).numFmt = "#,##0.##";
    }
    analysis.addRow([]);
  }

  // Painel: imagem pronta para colar em apresentações.
  const image = workbook.addImage({ buffer: dashboardPng as unknown as ExcelJS.Buffer, extension: "png" });
  const svgHeight = Number(renderDashboardSvg(content).match(/height="(\d+)"/)![1]);
  panel.addImage(image, { tl: { col: 0, row: 0 }, ext: { width: 1200, height: Math.round(1200 * svgHeight / WIDTH) } });

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
