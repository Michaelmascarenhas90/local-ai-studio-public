import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { prepareAttachments, decodeText, tablesFromLayout, tablesFromWorkbook, type Upload } from "./attachments.js";
import { combineTables } from "./combine.js";
import { computeKpis, parseCsv, type Chat } from "./report.js";

const b64 = (text: string) => Buffer.from(text).toString("base64");
const csvFile = (name: string, text: string): Upload => ({ name, contentBase64: b64(text) });
const noModel: Chat = async () => { throw new Error("o modelo não deveria ser chamado"); };

const vendas = "cliente_id,mes,valor\n1,jan,100\n1,fev,200\n2,jan,50\n3,fev,75";
const clientes = "cliente_id,segmento\n1,Varejo\n2,Atacado\n3,Varejo";

test("junta tabelas muitos-para-um sem alterar totais", () => {
  const { table, facts } = combineTables([
    { source: "vendas", table: parseCsv(vendas) },
    { source: "clientes", table: parseCsv(clientes, false) },
  ]);
  assert.deepEqual(table.columns.map((c) => c.name), ["cliente_id", "mes", "valor", "segmento"]);
  assert.deepEqual(table.rows[2], ["2", "jan", 50, "Atacado"]);
  assert.equal(computeKpis(table).find((k) => k.column === "valor")!.value, 425);
  assert.match(facts[0]!, /"cliente_id": 4 de 4 linhas/);
});

test("relaciona colunas de nomes diferentes pelos valores", () => {
  const { table, facts } = combineTables([
    { source: "vendas", table: parseCsv("uf_cliente,valor\nSP,10\nRJ,20\nSP,30") },
    { source: "estados", table: parseCsv("sigla,regiao\nSP,Sudeste\nRJ,Sudeste\nBA,Nordeste", false) },
  ]);
  assert.deepEqual(table.rows[0], ["SP", 10, "Sudeste"]);
  assert.match(facts[0]!, /"sigla": 3 de 3/);
});

test("não junta por chave repetida nos dois lados, evitando multiplicar linhas", () => {
  const { table, warnings } = combineTables([
    { source: "a", table: parseCsv("regiao,valor\nSul,1\nSul,2\nNorte,3") },
    { source: "b", table: parseCsv("regiao,meta\nSul,10\nSul,20") },
  ]);
  assert.equal(table.rows.length, 3);
  assert.equal(table.columns.length, 2);
  assert.match(warnings[0]!, /"b" ficou fora/);
});

test("não soma atributo numérico trazido por junção", () => {
  const { table, facts } = combineTables([
    { source: "vendas", table: parseCsv("segmento,valor\nVarejo,10\nVarejo,20\nGoverno,5") },
    { source: "metas", table: parseCsv("segmento,meta\nVarejo,100\nGoverno,50") },
  ]);
  assert.deepEqual(computeKpis(table).map((k) => [k.column, k.value]), [["valor", 35]]);
  assert.match(facts[0]!, /não entram em somas/);
});

test("empilha arquivos de mesmo formato e identifica a origem", () => {
  const { table, facts } = combineTables([
    { source: "jan.csv", table: parseCsv("regiao,valor\nSul,1\nNorte,2") },
    { source: "fev.csv", table: parseCsv("Região,Valor\nSul,3\nNorte,4") },
  ]);
  assert.equal(table.rows.length, 4);
  assert.deepEqual(table.rows[3], ["Norte", 4, "fev.csv"]);
  assert.match(facts[0]!, /empilhados de 2 fontes/);
});

test("mantém decimais vindos de células numéricas do XLSX", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Vendas");
  sheet.addRow(["Relatório mensal"]);
  sheet.addRow(["produto", "preço", "total"]);
  sheet.addRow(["Café", 1.234, { formula: "B3*2", result: 2.468 }]);
  sheet.addRow(["Chá", 2.5, { formula: "B4*2", result: 5 }]);
  workbook.addWorksheet("Vazia");
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const { tables } = await tablesFromWorkbook(buffer, "vendas.xlsx");
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0]!.table.rows[0], ["Café", 1.234, 2.468]);
});

test("detecta tabela em texto com layout de colunas", () => {
  const tables = tablesFromLayout("Título do documento\n\nRegião     Receita\nSul        1.500,00\nNorte      2.000,00\n\nFim", "doc.pdf");
  assert.deepEqual(tables[0]!.table.rows, [["Sul", 1500], ["Norte", 2000]]);
});

test("lê CSV em Latin-1", () => {
  assert.equal(decodeText(Buffer.from("região", "latin1")), "região");
});

test("combina CSV sem acionar nenhum modelo e usa texto como contexto", async () => {
  const prepared = await prepareAttachments([csvFile("vendas.csv", vendas), csvFile("clientes.csv", clientes), csvFile("nota.txt", "A meta anual é de 900 unidades.")], "", { chat: noModel });
  assert.equal(prepared.sources, 3);
  assert.equal(prepared.notice, undefined);
  assert.match(prepared.context, /meta anual/);
  assert.ok(prepared.allowed.includes(900));
  assert.equal(prepared.table.columns.at(-1)!.name, "segmento");
});

test("marca dados lidos de imagem para conferência", async () => {
  const vision = async () => ({ description: "Tabela de vendas.", tables: [{ name: "t", columns: ["regiao", "valor"], rows: [["Sul", 10], ["Norte", 20]] }] });
  const prepared = await prepareAttachments([{ name: "foto.PNG", contentBase64: "aaaa" }], "", { chat: noModel, vision });
  assert.match(prepared.notice!, /CONFERIR/);
  assert.equal(prepared.table.rows.length, 2);
});

test("explica quando falta modelo de visão ou o formato é inválido", async () => {
  await assert.rejects(prepareAttachments([{ name: "foto.jpg", contentBase64: "aaaa" }], "", { chat: noModel }), /"foto\.jpg".*modelo com visão/);
  await assert.rejects(prepareAttachments([csvFile("a.exe", "x")], "", { chat: noModel }), /formato não suportado/);
});

test("recusa anexos sem tabela em vez de inventar dados", async () => {
  await assert.rejects(prepareAttachments([csvFile("nota.txt", "Apenas um parágrafo.")], "", { chat: noModel }), /Não encontrei/);
});
