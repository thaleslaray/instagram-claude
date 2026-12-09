// Worker do webhook do Instagram com fila.
// - GET  / e /webhook  : verificação da Meta (hub.challenge);
// - POST / e /webhook  : confere a assinatura X-Hub-Signature-256 (HMAC-SHA256 do corpo bruto com o APP_SECRET), tira os
//                        eventos úteis (eventos.ts) e guarda na fila (Durable Object com SQLite, dedupe, 7 dias);
// - GET  /pull         : o conector puxa os eventos novos (?after=<id>&limite=<n>), com `Authorization: Bearer <RELAY_TOKEN>`.
// - 0.12.0: depois do 200, `ctx.waitUntil` roda as regras de resposta automática (motor.ts) e as rotas de administração delas
//   (admin.ts: /estado, /regras, /pausa, /disparos, /token), todas com Bearer + assinatura HMAC.
// - 0.10.0 (agendamento): o Cron Trigger (a cada minuto, ver wrangler.jsonc) chama `scheduled`, que roda o publicador (publicador.ts) dos
//   posts agendados (só acorda o Durable Object: os pedidos à Graph saem de dentro dele); as rotas `/agendamentos` (admin.ts) criam, listam, reagendam e cancelam.
// O texto das DMs nunca vai para o log.

import { ehRotaDeAdmin, tratarAdmin } from "./admin.ts";
import { assinaturaValida, iguaisConstante } from "./cripto.ts";
import { extrairEventos } from "./eventos.ts";
import { agoraDe } from "./motor.ts";
import type { EventoInserido } from "./repositorio.ts";
import type { ContextoDeExecucao, Env, NovoEvento } from "./tipos.ts";

export { Fila } from "./fila.ts";
export { assinaturaValida, iguaisConstante };
export type { Env } from "./tipos.ts";

/** Sem `REGIAO`, o objeto nasce na América do Sul: a maioria das contas é do Brasil. */
export const REGIAO_PADRAO = "sam";

/**
 * O Durable Object, um por região: `principal-<regiao>`. `REGIAO` (em `vars`, padrão "sam") vira `locationHint`. A dica é obrigatória
 * na prática: o Cron acorda o objeto a cada minuto, de um data center qualquer, e sem dica o objeto nasceria perto do Cron (em
 * 09/12/2026 nasceu em Washington, IAD), e um objeto não muda de lugar depois de criado. A região faz parte do nome para que trocar
 * `REGIAO` crie um objeto novo no lugar certo (o antigo fica para trás: mande os tokens de novo).
 */
export const objetoFila = (env: Env): ReturnType<Env["FILA"]["get"]> => {
  const dica = env.REGIAO?.trim() || REGIAO_PADRAO;
  return env.FILA.get(env.FILA.idFromName(`principal-${dica}`), { locationHint: dica });
};

const ehRaizOuWebhook = (caminho: string): boolean => caminho === "/" || caminho === "/webhook";

export default {
  async fetch(req: Request, env: Env, ctx?: ContextoDeExecucao): Promise<Response> {
    const url = new URL(req.url);
    const fila = (): ReturnType<Env["FILA"]["get"]> => objetoFila(env);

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
        const r = await fila().fetch("https://fila/inserir", { method: "POST", headers: { "x-agora": String(agoraDe(env)) }, body: JSON.stringify(eventos) });
        const { novos, inseridos } = (await r.json()) as { novos: number; inseridos: EventoInserido[] };
        // Só contagem e tipos: nunca texto, título, payload nem quem escreveu.
        const porTipo: Record<string, number> = {};
        for (const e of eventos) porTipo[e.tipo] = (porTipo[e.tipo] ?? 0) + 1;
        console.log(`webhook: ${eventos.length} evento(s), ${novos} novo(s) ${JSON.stringify(porTipo)}`);
        // As regras de resposta automática rodam DEPOIS do 200: a Meta exige resposta rápida (só os eventos novos; o reenvio não dispara de novo).
        if (inseridos.length > 0) {
          // Quem responde à Meta é o objeto (mesmo lugar de sempre), não este handler, que roda perto dos servidores da Meta.
          const trabalho = fila().fetch("https://fila/motor/processar-eventos", { method: "POST", headers: { "x-agora": String(agoraDe(env)) }, body: JSON.stringify(inseridos) }).then(() => undefined, () => undefined);
          if (ctx?.waitUntil) ctx.waitUntil(trabalho);
          else await trabalho;
        }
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

    if (ehRotaDeAdmin(url.pathname)) return tratarAdmin(req, url, env, fila(), agoraDe(env));

    return new Response("nao encontrado", { status: 404 });
  },

  /**
   * O Cron Trigger (a cada minuto) só ACORDA o Durable Object: quem fala com a Graph é o objeto (publicador.ts roda lá dentro), para
   * que todo pedido à Meta saia do mesmo lugar e não de um data center qualquer escolhido para o Cron. `waitUntil` garante que a rodada termina.
   */
  async scheduled(_controle: unknown, env: Env, ctx?: ContextoDeExecucao): Promise<void> {
    const rodada = objetoFila(env)
      .fetch("https://fila/motor/agendamentos/rodar", { method: "POST", headers: { "x-agora": String(agoraDe(env)) } })
      .then(() => undefined, (e: unknown) => console.log(`agendamento: não consegui acordar o objeto (${e instanceof Error ? e.name : "erro"})`));
    if (ctx?.waitUntil) ctx.waitUntil(rodada);
    else await rodada;
  },
};
