import writeXlsxFile from "write-excel-file/node";
import { Hours, type Table } from "./tables";

/** The one way a table leaves Daylens (FR-24): Excel, CSV or PDF, built on the server from the rows the screen shows. */

export type Format = "xlsx" | "csv" | "pdf";

/** CSV text a spreadsheet would run as a formula starts with a quote instead. Excel cells are written as text, so they never run. */
const inert = (v: string) => (/^[=+\-@\t\r\n|\uFF1D\uFF0B\uFF0D\uFF20]/.test(v) ? `'${v}` : v);

export function toCsv(table: Table): string {
  const cell = (v: Table["rows"][number][number]) => {
    if (v === null) return "";
    if (typeof v === "number" || v instanceof Hours) return String(v);
    const s = inert(v);
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return "\uFEFF" + [table.columns, ...table.rows].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

export async function toXlsx(tables: Table[]): Promise<Buffer> {
  return writeXlsxFile(tables.map((table) => ({
    data: [table.columns.map((value) => ({ value, fontWeight: "bold" as const })), ...table.rows.map((row) => row.map((c) => (c instanceof Hours ? { value: c.value, format: "0.00" } : c)))],
    sheet: (table.sheet ?? table.name).replace(/[\\/?*[\]:]/g, " ").slice(0, 31),
    stickyRowsCount: 1,
    columns: table.columns.map((c, i) => ({ width: Math.min(40, Math.max(8, c.length + 2, ...table.rows.map((r) => String(r[i] ?? "").length + 2))) })),
  }))).toBuffer();
}

/** A download response: `file` is the name without its extension. A workbook gets a sheet per table and a PDF a section per table; a CSV holds the first. */
export async function download(tables: Table[], format: Format, file: string): Promise<Response> {
  const type = {
    csv: "text/csv; charset=utf-8",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pdf: "application/pdf",
  }[format];
  const body = format === "csv" ? toCsv(tables[0]!)
    : new Uint8Array(format === "pdf" ? await (await import("./pdf")).toPdf(tables) : await toXlsx(tables));
  return new Response(body, { headers: { "content-type": type, "content-disposition": `attachment; filename="${file}.${format}"`, "cache-control": "no-store" } });
}
