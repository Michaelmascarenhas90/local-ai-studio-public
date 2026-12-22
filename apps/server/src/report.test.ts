import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { buildReportContent, computeKpis, numbersAreGrounded, parseCsv, parseNumber, resolveCharts, trendIsGrounded, type Chat } from "./report.js";
import { buildWorkbook, renderDashboardPng, renderDashboardSvg } from "./report-render.js";

const csv = `mes,regiao,receita,custo
jan,Sul,120000,81000
jan,Sudeste,310000,204000
fev,Sul,132000,84000
fev,Sudeste,298000,201000
mar,Sul,141000,88000
mar,Sudeste,335000,215000`;

const fakeChat = (narration: object): Chat => async (_system, _user, schema) => {
  if ("charts" in ((schema as { properties: object }).properties)) {
    return {
      title: "Receita <por> região",
      charts: [
        { type: "line", title: "Lucro mensal", category: "mes", metric: "receita", subtract: "custo", aggregation: "sum" },
        { type: "line", title: "Receita por região", category: "regiao", metric: "receita", subtract: "", aggregation: "sum" },
        { type: "bar", title: "Repetido", category: "regiao", metric: "receita", subtract: "", aggregation: "sum" },
        { type: "bar", title: "Coluna inventada", category: "regiao", metric: "receita - custo", subtract: "", aggregation: "sum" },
      ],
    };
  }
  return narration;
};

test("interpreta números em formato brasileiro e internacional", () => {
  assert.equal(parseNumber("1.234,56"), 1234.56);
  assert.equal(parseNumber("R$ 298.000"), 298000);
  assert.equal(parseNumber("1,234.5"), 1234.5);
  assert.equal(parseNumber("12,5%"), 12.5);
  assert.equal(parseNumber("Sul"), null);
});

test("lê CSV com ponto e vírgula, aspas e detecta tipos", () => {
  const table = parseCsv('mês;produto;valor\n"jan";"Café; moído";"1.500,50"\nfev;Chá;2.000,00');
  assert.deepEqual(table.columns.map((c) => [c.name, c.numeric, c.temporal]), [["mês", false, true], ["produto", false, false], ["valor", true, false]]);
  assert.deepEqual(table.rows[0], ["jan", "Café; moído", 1500.5]);
});

test("ignora linhas de total para não somar em dobro", () => {
  const table = parseCsv("canal,vendas\nLoja,100\nSite,50\nTotal,150\n$total_vendas,150\nTotal Express,10");
  assert.equal(table.ignoredTotalRows, 2);
  assert.deepEqual(computeKpis(table).map((k) => k.value), [160]);
});

test("recusa dados sem coluna numérica", () => {
  assert.throws(() => parseCsv("a,b\nx,y"), /numérica/);
});

test("descarta gráficos inválidos e repetidos, e só usa linha em eixo temporal", () => {
  const table = parseCsv(csv);
  const charts = resolveCharts([
    { type: "line", title: "A", category: "regiao", metric: "receita", subtract: "", aggregation: "sum" },
    { type: "bar", title: "B", category: "regiao", metric: "receita", subtract: "", aggregation: "sum" },
    { type: "bar", title: "C", category: "regiao", metric: "inexistente", subtract: "", aggregation: "sum" },
  ], table);
  assert.equal(charts.length, 1);
  assert.equal(charts[0]!.type, "bar");
  assert.deepEqual(charts[0]!.points, [{ label: "Sudeste", value: 943000 }, { label: "Sul", value: 393000 }]);
});

test("calcula totais e usa média em colunas de preço", () => {
  const kpis = computeKpis(parseCsv("item,preço,qtd\na,10,2\nb,20,3"));
  assert.deepEqual(kpis.map((k) => [k.label, k.value]), [["Média de preço", 15], ["Total de qtd", 5]]);
});

test("soma quantidade e trata código como categoria", () => {
  const table = parseCsv("cliente_id,data_venda,quantidade\n10,2026-01-05,2\n11,2026-01-06,3");
  assert.deepEqual(table.columns.map((c) => [c.numeric, c.temporal]), [[false, false], [false, true], [true, false]]);
  assert.deepEqual(computeKpis(table).map((k) => [k.label, k.value]), [["Total de quantidade", 5]]);
});

test("recusa subtração sem sentido de negócio", () => {
  const table = parseCsv("filial,despesa,funcionarios\nA,100,5\nB,200,6");
  const [chart] = resolveCharts([{ type: "bar", category: "filial", metric: "despesa", subtract: "funcionarios", aggregation: "sum" }], table);
  assert.equal(chart!.label, "despesa");
  assert.deepEqual(chart!.points.map((p) => p.value), [200, 100]);
});

test("agrupa datas diárias por mês e ordena cronologicamente", () => {
  const rows = Array.from({ length: 60 }, (_, day) => `${new Date(Date.UTC(2026, 0, 60 - day)).toISOString().slice(0, 10)},1`);
  const [chart] = resolveCharts([{ type: "line", category: "data", metric: "valor", subtract: "", aggregation: "sum" }], parseCsv(`data,valor\n${rows.join("\n")}`));
  assert.equal(chart!.grouped, true);
  assert.deepEqual(chart!.points, [{ label: "2026-01", value: 31 }, { label: "2026-02", value: 28 }, { label: "2026-03", value: 1 }]);
});

test("aceita só números presentes nos fatos", () => {
  assert.ok(numbersAreGrounded("O Sudeste faturou 943.000 (70,6% do total) no 1º trimestre de 2026.", [943000, 70.58]));
  assert.ok(!numbersAreGrounded("O Sudeste faturou 298.500.", [943000]));
});

test("recusa tendência atribuída a uma categoria ou sem eixo temporal", () => {
  const table = parseCsv(csv);
  const temporal = resolveCharts([{ type: "line", title: "L", category: "mes", metric: "receita", subtract: "", aggregation: "sum" }], table);
  const ranked = resolveCharts([{ type: "bar", title: "B", category: "regiao", metric: "receita", subtract: "", aggregation: "sum" }], table);
  assert.ok(trendIsGrounded("A receita total aumentou no trimestre.", temporal, table));
  assert.ok(!trendIsGrounded("O Sudeste teve o maior crescimento.", temporal, table));
  assert.ok(!trendIsGrounded("A receita total aumentou.", ranked, table));
  assert.ok(trendIsGrounded("O Sudeste lidera a receita.", ranked, table));
});

test("usa números do backend e remove comentário com número inventado", async () => {
  const content = await buildReportContent({
    prompt: "Compare regiões", data: csv,
    chat: fakeChat({ summary: "Receita total de 1.336.000.", insights: ["O Sudeste liderou com 943.000.", "O Sul faturou 999.999."] }),
  });
  assert.equal(content.illustrative, false);
  assert.deepEqual(content.kpis.map((k) => k.value), [1336000, 873000]);
  assert.deepEqual(content.insights, ["O Sudeste liderou com 943.000."]);
  assert.equal(content.droppedInsights, 1);
  assert.deepEqual(content.charts.map((c) => [c.type, c.label]), [["line", "receita − custo"], ["bar", "receita"]]);
  assert.deepEqual(content.charts[0]!.points.map((p) => p.value), [145000, 145000, 173000]);
  assert.ok(content.facts.some((f) => f.includes("aumentou de jan (145.000) para mar (173.000)")));
});

test("troca resumo sem base pelos fatos calculados", async () => {
  const content = await buildReportContent({ prompt: "x y", data: csv, chat: fakeChat({ summary: "Lucro de 5.000.000.", insights: [] }) });
  assert.match(content.summary, /Total de receita: 1\.336\.000/);
});

test("marca dados gerados pelo modelo como ilustrativos", async () => {
  const chat: Chat = async (_s, _u, schema) => {
    const properties = (schema as { properties: object }).properties;
    if ("columns" in properties) return { columns: ["regiao", "valor"], rows: [["Sul", 10], ["Norte", 20]] };
    if ("charts" in properties) return { title: "T", charts: [{ type: "bar", title: "V", category: "regiao", metric: "valor", subtract: "", aggregation: "sum" }] };
    return { summary: "Resumo.", insights: [] };
  };
  const content = await buildReportContent({ prompt: "Vendas", data: "", chat });
  assert.equal(content.illustrative, true);
  assert.match(renderDashboardSvg(content), /DADOS ILUSTRATIVOS/);
});

test("gera PNG válido e XLSX com fórmulas e valores", async () => {
  const content = await buildReportContent({ prompt: "Compare", data: csv, chat: fakeChat({ summary: "Resumo.", insights: ["Sem números."] }) });
  assert.ok(renderDashboardSvg(content).includes("Receita &lt;por&gt; região"));
  const png = renderDashboardPng(content);
  assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await buildWorkbook(content, png) as unknown as ExcelJS.Buffer);
  assert.deepEqual(workbook.worksheets.map((s) => s.name), ["Resumo", "Painel", "Análises", "Dados"]);
  const data = workbook.getWorksheet("Dados")!;
  assert.deepEqual(data.getCell("E2").value, { formula: "C2-D2", result: 39000 });
  const analysis = workbook.getWorksheet("Análises")!;
  const formulas = analysis.getSheetValues().flatMap((row) => Array.isArray(row) ? row : []).filter((v) => typeof v === "object" && v !== null && "formula" in v);
  assert.ok(formulas.some((v) => (v as { formula: string; result: number }).formula.startsWith("SUMIF(Dados!$B$2:$B$7") && (v as { result: number }).result === 943000));
  assert.equal(workbook.getWorksheet("Painel")!.getImages().length, 1);
});
