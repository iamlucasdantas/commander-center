import { get } from "@vercel/blob";

// Leitura SEGURA dos documentos de estado na Blob (incidente de 2026-12-04).
// Antes, qualquer falha de leitura (429 por rajada de chamadas, 5xx,
// corpo cortado, JSON inválido) virava "estado vazio", e a escrita
// seguinte gravava esse vazio por cima de tudo: às 15:04Z uma rajada de
// chamadas da ponte apagou tarefas, pedidos, sugestões, log e marcações
// do panel-state.json. Agora:
//   - null  -> o documento NÃO existe (primeira vez): estado vazio é certo;
//   - erro  -> tenta de novo (3 vezes, com espera curta) e, se ainda
//              falhar, LANÇA. Quem lê para mostrar usa o último estado em
//              memória; quem lê para gravar não grava.

const WAITS_MS = [0, 250, 900];

export async function readJsonBlob(path: string): Promise<unknown | null> {
  let lastErr: unknown = null;
  for (const wait of WAITS_MS) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await get(path, { access: "private", useCache: false });
      if (res === null) return null;
      if (res.statusCode !== 200 || !res.stream) throw new Error(`blob ${path}: status ${res.statusCode}`);
      const text = await new Response(res.stream).text();
      return JSON.parse(text);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`blob ${path}: read failed`);
}
