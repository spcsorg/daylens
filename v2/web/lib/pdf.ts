import path from "node:path";
import PDFDocument from "pdfkit";
import type { Table } from "./tables";

/** Each table starts a page of its own, with its title and header row repeated on every page it runs to. */
export async function toPdf(tables: Table[]): Promise<Buffer> {
  const font = path.resolve(process.cwd(), "node_modules/next/dist/compiled/@vercel/og/Geist-Regular.ttf");
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0, autoFirstPage: false, font });
  const chunks: Buffer[] = [];
  const output = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));
  });

  let table = tables[0]!;
  let widths: number[] = [];
  let page = 0;
  let y = 0;
  function row(cells: Table["rows"][number], header = false) {
    doc.fontSize(10);
    const text = cells.map(cell => String(cell ?? ""));
    const height = 12 + Math.max(...text.map((value, i) => doc.heightOfString(value, { width: widths[i]! - 12 })));
    if (!header && y + height > doc.page.height - 32) startPage();
    doc.rect(32, y, 778, height).fill(header ? "#e8f0fe" : "#f7f9fc");
    doc.fillColor(header ? "#1554ae" : "#122b47");
    let x = 32;
    text.forEach((value, i) => {
      doc.text(value, x + 6, y + 6, { width: widths[i]! - 12 });
      x += widths[i]!;
    });
    y += height + 1;
  }
  function startPage() {
    doc.addPage();
    doc.fontSize(16).fillColor("#122b47").text(table.name, 32, 24);
    doc.fontSize(10).fillColor("#1565d8").text(`Daylens  /  ${++page}`, 650, 31, { width: 160, align: "right" });
    y = 58;
    row(table.columns, true);
  }
  for (table of tables) {
    widths = table.name === "Reports" ? [85, 65, 160, 104, 60, 86, 101, 117]
      : table.columns.length === 6 ? [150, 190, 228, 70, 60, 80]
      : [140, 91, 60, 86, 74, 122, 114, 91];
    startPage();
    for (const cells of table.rows) row(cells);
  }
  doc.end();
  return output;
}
