import type { Cell, Column, Table } from "./report.js";

// Combinação determinística: empilha fontes de mesmo formato e só junta relações muitos-para-um,
// porque uma chave repetida multiplicaria linhas e inflaria os totais sem aviso.

export type SourceTable = { source: string; table: Table };
export type Combined = { table: Table; facts: string[]; warnings: string[] };

const normalize = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const keyOf = (cell: Cell | undefined) => (cell === null || cell === undefined ? "" : normalize(String(cell)));
const MIN_MATCH = 0.5;

function stack(group: SourceTable[]): SourceTable {
  const first = group[0]!;
  if (group.length === 1) return first;
  const names = first.table.columns.map((c) => normalize(c.name));
  const hasOrigin = names.includes("origem");
  const columns: Column[] = first.table.columns.map((column, index) => ({
    ...column,
    numeric: group.every(({ table }) => table.columns.find((c) => normalize(c.name) === names[index])!.numeric),
  }));
  if (!hasOrigin) columns.push({ name: "origem", numeric: false, temporal: false });
  const rows = group.flatMap(({ source, table }) => {
    const positions = names.map((name) => table.columns.findIndex((c) => normalize(c.name) === name));
    return table.rows.map((row) => {
      const cells = positions.map((position, index): Cell => {
        const value = row[position] ?? null;
        return value !== null && !columns[index]!.numeric ? String(value) : value;
      });
      return hasOrigin ? cells : [...cells, source];
    });
  });
  return { source: group.map((g) => g.source).join(" + "), table: { columns, rows } };
}

type JoinKey = { base: number; other: number; matched: number; total: number; sameName: boolean };

function findJoinKey(base: Table, other: Table): JoinKey | undefined {
  const candidates: JoinKey[] = [];
  base.columns.forEach((baseColumn, baseIndex) => other.columns.forEach((otherColumn, otherIndex) => {
    const sameName = normalize(baseColumn.name) === normalize(otherColumn.name);
    // Colunas numéricas só viram chave com o mesmo nome: valores de medida coincidem por acaso.
    if (!sameName && (baseColumn.numeric || otherColumn.numeric)) return;
    const keys = other.rows.map((row) => keyOf(row[otherIndex])).filter(Boolean);
    if (keys.length < 2 || new Set(keys).size !== keys.length) return;
    const lookup = new Set(keys);
    const values = base.rows.map((row) => keyOf(row[baseIndex])).filter(Boolean);
    const matched = values.filter((value) => lookup.has(value)).length;
    if (values.length && matched / values.length >= MIN_MATCH) candidates.push({ base: baseIndex, other: otherIndex, matched, total: values.length, sameName });
  }));
  return candidates.sort((a, b) => Number(b.sameName) - Number(a.sameName) || b.matched / b.total - a.matched / a.total)[0];
}

function join(base: Table, other: SourceTable, key: JoinKey): Table {
  const lookup = new Map(other.table.rows.map((row) => [keyOf(row[key.other]), row]));
  const taken = new Set(base.columns.map((c) => normalize(c.name)));
  const added = other.table.columns.flatMap((column, index) => {
    if (index === key.other) return [];
    const name = taken.has(normalize(column.name)) ? `${column.name}_${other.source}` : column.name;
    return [{ index, column: { ...column, name, joined: true } }];
  });
  return {
    columns: [...base.columns, ...added.map((a) => a.column)],
    rows: base.rows.map((row) => {
      const match = lookup.get(keyOf(row[key.base]));
      return [...row, ...added.map((a): Cell => (match ? match[a.index] ?? null : null))];
    }),
  };
}

export function combineTables(sources: SourceTable[]): Combined {
  const groups = new Map<string, SourceTable[]>();
  for (const source of sources) {
    const signature = source.table.columns.map((c) => normalize(c.name)).sort().join("|");
    groups.set(signature, [...(groups.get(signature) ?? []), source]);
  }
  const facts: string[] = []; const warnings: string[] = [];
  const stacked = [...groups.values()].map((group) => {
    if (group.length > 1) facts.push(`Dados empilhados de ${group.length} fontes com as mesmas colunas: ${group.map((g) => g.source).join(", ")}.`);
    return stack(group);
  }).sort((a, b) => b.table.rows.length - a.table.rows.length);

  const [first, ...others] = stacked;
  if (!first) throw new Error("Nenhuma tabela disponível para combinar.");
  let table = first.table;
  // Repete porque uma fonte pode só se relacionar com colunas trazidas por outra junção.
  let pending = others;
  for (let progress = true; progress && pending.length;) {
    progress = false;
    const remaining: SourceTable[] = [];
    for (const other of pending) {
      const key = findJoinKey(table, other.table);
      if (!key) { remaining.push(other); continue; }
      const column = other.table.columns[key.other]!.name;
      table = join(table, other, key);
      facts.push(`Junção com "${other.source}" pela coluna "${column}": ${key.matched} de ${key.total} linhas tiveram correspondência.${other.table.columns.some((c, i) => c.numeric && i !== key.other) ? " Valores numéricos dessa fonte foram mantidos como atributos e não entram em somas." : ""}`);
      progress = true;
    }
    pending = remaining;
  }
  for (const other of pending) warnings.push(`"${other.source}" ficou fora dos cálculos: não há coluna de valores únicos em comum com os demais dados.`);
  return { table, facts, warnings };
}
