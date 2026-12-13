// Relleno de imágenes de los documentos generados cuando los bancos de fotos no encuentran nada:
// MAI Image Flash cobrado al usuario (antes era DALL-E con la llave OpenAI de la plataforma y sin cobrar).
// Nunca lanza: sin créditos o con error regresa null y el documento queda con el placeholder.
import type { MaiImageOutput } from "../services/providers/mai";

export function maiImageFiller(userId: string) {
  return async (query: string): Promise<string | null> => {
    try {
      const { consumeService } = await import("../services/consume");
      const r = await consumeService<MaiImageOutput>(
        "image.mai.generate",
        { prompt: `${query}. Realistic editorial photo, no text, no watermark.`, tier: "flash", imageSize: "landscape_4_3", background: "opaque" },
        { userId },
      );
      return r.data.imageUrl ?? null;
    } catch (e) {
      console.warn(`[mai-fill] "${query}":`, (e as Error).message);
      return null;
    }
  };
}
