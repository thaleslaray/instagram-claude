// O motor de regras, do lado do Worker: depois de guardar os eventos e responder 200 à Meta, olha cada evento novo, pergunta ao
// Durable Object o que ele dispara (as travas e as reservas são atômicas lá dentro) e manda as mensagens pela Messaging API do
// Instagram (POST /me/messages com Bearer). Uma tentativa por disparo: se a Meta recusar, registra o código e não tenta de novo.
// Nada aqui vai para o log além de contagens e códigos: nunca texto, id de pessoa, regra ou token.

import { decifrar } from "./cripto.ts";
import { montarMensagem } from "./mensagem.ts";
import { LIMITE_GLOBAL_PADRAO } from "./regra.ts";
import type { EventoInserido } from "./repositorio.ts";
import type { Decisao } from "./regras-repositorio.ts";
import type { Env, PecaDaFila } from "./tipos.ts";

export const VERSAO_PADRAO_DA_GRAPH = "v27.0";
const TEMPO_DO_ENVIO_MS = 10_000;

export const versaoDaGraph = (env: Env): string => (env.GRAPH_VERSION && /^v\d+\.\d+$/.test(env.GRAPH_VERSION.trim()) ? env.GRAPH_VERSION.trim() : VERSAO_PADRAO_DA_GRAPH);

export function limiteGlobalDe(env: Env): number {
  const n = Number(env.LIMITE_GLOBAL_POR_HORA);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : LIMITE_GLOBAL_PADRAO;
}

export const agoraDe = (env: Env): number => env.RELOGIO?.() ?? Date.now();

export interface TokenResolvido {
  token: string;
  origem: "renovado" | "segredo";
}

/** O token que vale: o que o conector mandou por `PUT /token` (cifrado no Durable Object) vence o segredo `IG_TOKEN`. */
export async function resolverToken(env: Env, fila: PecaDaFila): Promise<TokenResolvido | null> {
  if (env.ADMIN_SECRET) {
    const r = await fila.fetch("https://fila/motor/token");
    const { token } = (await r.json()) as { token: { blob: string } | null };
    if (token) {
      const aberto = await decifrar(env.ADMIN_SECRET, token.blob);
      if (aberto) return { token: aberto, origem: "renovado" };
      console.log("regras: o token guardado não abre com o ADMIN_SECRET atual (usando o segredo IG_TOKEN, se houver)");
    }
  }
  return env.IG_TOKEN ? { token: env.IG_TOKEN, origem: "segredo" } : null;
}

type ResultadoDoEnvio = { ok: true } | { ok: false; codigo: string };

/** Uma tentativa de POST /me/messages. O código de erro é o `code` (e `error_subcode`) da Meta; rede e tempo viram `rede` e `tempo`. */
export async function enviarMensagem(env: Env, token: string, pessoa: string, message: Record<string, unknown>): Promise<ResultadoDoEnvio> {
  const pedir = env.FETCH_GRAPH ?? fetch;
  try {
    const r = await pedir(`https://graph.instagram.com/${versaoDaGraph(env)}/me/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ recipient: { id: pessoa }, message }),
      redirect: "error",
      signal: AbortSignal.timeout(TEMPO_DO_ENVIO_MS),
    });
    if (r.ok) return { ok: true };
    let codigo = `http_${r.status}`;
    try {
      const corpo = (await r.json()) as { error?: { code?: unknown; error_subcode?: unknown } };
      const c = corpo.error?.code;
      const s = corpo.error?.error_subcode;
      if (typeof c === "number" || typeof c === "string") codigo = typeof s === "number" || typeof s === "string" ? `${c}/${s}` : String(c);
    } catch {
      // resposta sem JSON: fica o código de HTTP
    }
    return { ok: false, codigo };
  } catch (e) {
    return { ok: false, codigo: e instanceof Error && e.name === "TimeoutError" ? "tempo" : "rede" };
  }
}

const TIPOS_QUE_PODEM_DISPARAR = new Set(["postback", "quick_reply", "mensagem"]);

/** O timestamp da Meta é em milissegundos; um valor pequeno demais é lido como segundos. */
const emMilissegundos = (t: number): number => (t > 0 && t < 1e11 ? t * 1000 : t);

/** Processa os eventos que acabaram de entrar na fila. Nunca lança: erro de um evento não para os outros. */
export async function processarEventos(env: Env, fila: PecaDaFila, itens: readonly EventoInserido[]): Promise<void> {
  const relevantes = itens.filter((i) => TIPOS_QUE_PODEM_DISPARAR.has(i.evento.tipo));
  if (relevantes.length === 0) return;
  const total = { enviadas: 0, erros: 0, marcadas: 0, seguradas: 0 };
  try {
    const token = await resolverToken(env, fila);
    for (const { id, evento } of relevantes) {
      try {
        const agora = agoraDe(env);
        const r = await fila.fetch("https://fila/motor/decidir", {
          method: "POST",
          headers: { "x-agora": String(agora) },
          body: JSON.stringify({ evento: { ...evento, id, timestamp: emMilissegundos(evento.timestamp) }, pode_enviar: token !== null, limite_global: limiteGlobalDe(env) }),
        });
        const decisao = (await r.json()) as Decisao;
        total.marcadas += decisao.marcados;
        total.seguradas += decisao.seguradas;
        for (const envio of decisao.envios) {
          const resultado = token ? await enviarMensagem(env, token.token, envio.pessoa, montarMensagem(envio.regra.acao)) : ({ ok: false, codigo: "sem_token" } as const);
          await fila.fetch("https://fila/motor/concluir", {
            method: "POST",
            headers: { "x-agora": String(agoraDe(env)) },
            body: JSON.stringify({ disparo_id: envio.disparo_id, ok: resultado.ok, codigo: resultado.ok ? null : resultado.codigo }),
          });
          if (resultado.ok) total.enviadas++;
          else total.erros++;
        }
      } catch (e) {
        total.erros++;
        console.log(`regras: falha ao processar um evento (${e instanceof Error ? e.name : "erro"})`);
      }
    }
  } catch (e) {
    console.log(`regras: falha ao preparar o envio (${e instanceof Error ? e.name : "erro"})`);
  }
  if (total.enviadas + total.erros + total.marcadas + total.seguradas > 0) {
    console.log(`regras: ${total.enviadas} enviada(s), ${total.erros} erro(s), ${total.marcadas} marcada(s), ${total.seguradas} segurada(s) por trava`);
  }
}
