import { describe, expect, it } from "vitest";
import { exportLiveDoc, fileName } from "~/.server/core/liveDocExport";

const md = `## Datos del cliente\n\n| Campo | Valor |\n|---|---|\n| **Nombre** | Juan Pérez |\n| Domicilio | Av. Reforma 222, CDMX |\n\n## Precios\n\n| Plan | MXN |\n|---|---|\n| Byte | 99 |\n`;

describe("exportar documento vivo", () => {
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
    expect(f.bytes.toString("utf8")).toBe("﻿Hola\r\n☑ listo\r\n• pendiente\r\n");
  });
  it("nombre de archivo sin acentos ni símbolos", () => {
    expect(fileName("Contrato de señor Pérez / 2027", "pdf")).toBe("Contrato-de-senor-Perez-2027.pdf");
  });
});

describe("inlineImages", () => {
  it("cambia por su texto alterno las imágenes de un origen no permitido (sin descargarlas)", async () => {
    const { inlineImages } = await import("~/.server/core/liveDocExport");
    const out = await inlineImages('<p>a</p><img src="https://169.254.169.254/x.png" alt="Logo">', () => false);
    expect(out).toBe("<p>a</p><em>[Logo]</em>");
  });

  it("incrusta una imagen privada del documento leyendo su liga firmada, no la del documento", async () => {
    const { inlineImages } = await import("~/.server/core/liveDocExport");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
    const seen: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: string) => {
      seen.push(String(u));
      return new Response(png, { headers: { "content-type": "image/png" } });
    }) as typeof fetch;
    try {
      const src = "https://fancyfiles.app/f/abc123/0123456789abcdef01234567";
      const out = await inlineImages(`<img src="${src}" alt="Firma">`, () => false, { [src]: "https://privado.example/firmada?x=1" });
      expect(seen).toEqual(["https://privado.example/firmada?x=1"]);
      expect(out).toContain('src="data:image/png;base64,');
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe("imageTypeOf", () => {
  it("reconoce el tipo por los bytes, no por lo que se declara", async () => {
    const { imageTypeOf } = await import("~/.server/core/liveDocOperations");
    expect(imageTypeOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("image/png");
    expect(imageTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(imageTypeOf(Buffer.from("GIF89a...", "latin1"))).toBe("image/gif");
    expect(imageTypeOf(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1"))).toBe("image/webp");
    expect(imageTypeOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBeNull();
  });
});
