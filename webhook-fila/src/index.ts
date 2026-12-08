// Worker do webhook do Instagram com fila.
// - GET  / e /webhook  : verificação da Meta (hub.challenge);
// - POST / e /webhook  : confere a assinatura X-Hub-Signature-256 (HMAC-SHA256 do corpo bruto com o APP_SECRET), tira os
//                        eventos úteis (eventos.ts) e guarda na fila (Durable Object com SQLite, dedupe, 7 dias);
// - GET  /pull         : o conector puxa os eventos novos (?after=<id>&limite=<n>), com `Authorization: Bearer <RELAY_TOKEN>`.
// O texto das DMs nunca vai para o log.

import { extrairEventos } from "./eventos.ts";
import type { Env, NovoEvento } from "./tipos.ts";

export { Fila } from "./fila.ts";
export type { Env } from "./tipos.ts";

const enc = new TextEncoder();

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Comparação em tempo constante: tira o SHA-256 dos dois lados (tamanho fixo) e faz XOR. */
export async function iguaisConstante(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

export async function assinaturaValida(segredo: string | undefined, corpo: string, cabecalho: string | null): Promise<boolean> {
  if (!segredo || !cabecalho || !cabecalho.startsWith("sha256=")) return false;
  const chave = await crypto.subtle.importKey("raw", enc.encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const esperado = `sha256=${hex(await crypto.subtle.sign("HMAC", chave, enc.encode(corpo)))}`;
  return iguaisConstante(esperado, cabecalho.toLowerCase());
}

const ehRaizOuWebhook = (caminho: string): boolean => caminho === "/" || caminho === "/webhook";

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const fila = (): ReturnType<Env["FILA"]["get"]> => env.FILA.get(env.FILA.idFromName("principal"));

    if (url.pathname === "/health" && req.method === "GET") return new Response("ok");

    if (ehRaizOuWebhook(url.pathname) && req.method === "GET") {
      const ok =
        url.searchParams.get("hub.mode") === "subscribe" &&
        !!env.VERIFY_TOKEN &&
        (await iguaisConstante(url.searchParams.get("hub.verify_token") ?? "", env.VERIFY_TOKEN));
      if (!ok) return new Response("forbidden", { status: 403, headers: { "content-type": "text/plain" } });
      return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
    }

    if (ehRaizOuWebhook(url.pathname) && req.method === "POST") {
      const corpo = await req.text(); // corpo BRUTO, antes de qualquer parse
      if (!(await assinaturaValida(env.APP_SECRET, corpo, req.headers.get("x-hub-signature-256")))) {
        console.log("webhook: assinatura invalida (401)"); // sem corpo: nada de quem escreveu nem do texto
        return new Response("assinatura invalida", { status: 401 });
      }
      let eventos: NovoEvento[];
      try {
        eventos = extrairEventos(JSON.parse(corpo));
      } catch {
        console.log("webhook: corpo malformado com assinatura valida (ignorado)");
        return new Response("EVENT_RECEIVED", { status: 200 });
      }
      if (eventos.length > 0) {
        const r = await fila().fetch("https://fila/inserir", { method: "POST", body: JSON.stringify(eventos) });
        const { novos } = (await r.json()) as { novos: number };
        // Só contagem e tipos: nunca texto, título, payload nem quem escreveu.
        const porTipo: Record<string, number> = {};
        for (const e of eventos) porTipo[e.tipo] = (porTipo[e.tipo] ?? 0) + 1;
        console.log(`webhook: ${eventos.length} evento(s), ${novos} novo(s) ${JSON.stringify(porTipo)}`);
      }
      return new Response("EVENT_RECEIVED", { status: 200 });
    }

    if (url.pathname === "/pull" && req.method === "GET") {
      if (!env.RELAY_TOKEN) return new Response("RELAY_TOKEN nao configurado no Worker", { status: 503 });
      if (!(await iguaisConstante(req.headers.get("authorization") ?? "", `Bearer ${env.RELAY_TOKEN}`))) {
        return new Response("nao autorizado", { status: 401 });
      }
      const r = await fila().fetch(`https://fila/pull${url.search}`);
      return new Response(r.body, { status: r.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    }

    return new Response("nao encontrado", { status: 404 });
  },
};
