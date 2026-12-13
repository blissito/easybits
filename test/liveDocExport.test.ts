import { describe, expect, it } from "vitest";
import { docTables, exportLiveDoc, fileName } from "~/.server/core/liveDocExport";

const md = `## Datos del cliente\n\n| Campo | Valor |\n|---|---|\n| **Nombre** | Juan Pérez |\n| Domicilio | Av. Reforma 222, CDMX |\n\n## Precios\n\n| Plan | MXN |\n|---|---|\n| Byte | 99 |\n`;

describe("exportar documento vivo", () => {
  it("saca cada tabla con su título y sin markdown en las celdas", () => {
    const t = docTables(md);
    expect(t.map((x) => x.name)).toEqual(["Datos del cliente", "Precios"]);
    expect(t[0].rows[1]).toEqual(["Nombre", "Juan Pérez"]);
  });
  it("CSV con BOM, comillas donde hace falta y tablas separadas", async () => {
    const f = await exportLiveDoc({ title: "Contrato", markdown: md }, "csv");
    const text = f.bytes.toString("utf8");
    expect(text.startsWith("﻿Campo,Valor")).toBe(true);
    expect(text).toContain('Domicilio,"Av. Reforma 222, CDMX"');
    expect(text).toContain("\r\n\r\nPlan,MXN");
  });
  it("Excel con una hoja por tabla", async () => {
    const XLSX = await import("xlsx");
    const f = await exportLiveDoc({ title: "Contrato", markdown: md }, "xlsx");
    expect(XLSX.read(f.bytes).SheetNames).toEqual(["Datos del cliente", "Precios"]);
  });
  it("sin tablas, CSV de una columna con el texto", async () => {
    const f = await exportLiveDoc({ title: "N", markdown: "# Hola\n\n- [x] listo\n- pendiente" }, "csv");
    expect(f.bytes.toString("utf8")).toBe("﻿Hola\r\n☑ listo\r\n• pendiente");
  });
  it("nombre de archivo sin acentos ni símbolos", () => {
    expect(fileName("Contrato de señor Pérez / 2027", "pdf")).toBe("Contrato-de-senor-Perez-2027.pdf");
  });
});
