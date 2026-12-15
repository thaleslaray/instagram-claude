// O motor de regras, do lado do Worker: depois de guardar os eventos e responder 200 à Meta, olha cada evento novo, pergunta ao
// Durable Object o que ele dispara (as travas e as reservas são atômicas lá dentro) e manda as mensagens pela Messaging API do
// Instagram (POST /<conta>/messages com Bearer, com o token da conta que recebeu o evento). Uma tentativa por disparo: se a Meta recusar, registra o código e não tenta de novo.
// Nada aqui vai para o log além de contagens e códigos: nunca texto, id de pessoa, regra ou token.

import { decifrar } from "./cripto.ts";
import { type Acao, ehAcaoDeComentario, montarMensagem, montarRespostaPublica } from "./mensagem.ts";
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
  /** `conta`: o token que alcança a conta (várias contas); `renovado` e `segredo`: o token único de antes (só em Worker sem contas). */
  origem: "conta" | "renovado" | "segredo";
}

/**
 * O token que responde por UMA conta (o ID dela). Com contas no Worker, só o token que a alcança vale: conta sem token fica sem token,
 * nunca com o de outra (nem com o segredo `IG_TOKEN`). Worker sem nenhuma conta (token único, de antes das várias contas): o token
 * enviado por `PUT /token` vence o segredo `IG_TOKEN`, como sempre. É este o caminho que o agendamento usa para publicar por conta.
 */
export async function resolverTokenDaConta(env: Env, fila: PecaDaFila, conta: string): Promise<TokenResolvido | null> {
  let temContas = false;
  if (env.ADMIN_SECRET) {
    const r = await fila.fetch(`https://fila/motor/token?conta=${encodeURIComponent(conta)}`);
    const { token, legado, tem_contas } = (await r.json()) as { token: { blob: string } | null; legado: { blob: string } | null; tem_contas: boolean };
    temContas = tem_contas;
    if (token) {
      const aberto = await decifrar(env.ADMIN_SECRET, token.blob);
      if (aberto) return { token: aberto, origem: "conta" };
      console.log("regras: o token de uma conta não abre com o ADMIN_SECRET atual");
      return null;
    }
    if (legado) {
      const aberto = await decifrar(env.ADMIN_SECRET, legado.blob);
      if (aberto) return { token: aberto, origem: "renovado" };
      console.log("regras: o token guardado não abre com o ADMIN_SECRET atual (usando o segredo IG_TOKEN, se houver)");
    }
  }
  return !temContas && env.IG_TOKEN ? { token: env.IG_TOKEN, origem: "segredo" } : null;
}

type ResultadoDoEnvio = { ok: true } | { ok: false; codigo: string };

/**
 * Para onde vai a mensagem. Token do login unificado (o da Meta, `EAA...`): `graph.facebook.com/<versão>/<id da conta>/messages`.
 * O token único de antes das várias contas pode ser do login do Instagram (`IGAA...`), que só fala com `graph.instagram.com/.../me`:
 * esse segue pelo caminho de sempre.
 */
export function urlDoEnvio(env: Env, token: string, conta: string): string {
  const v = versaoDaGraph(env);
  return token.startsWith("IGAA") ? `https://graph.instagram.com/${v}/me/messages` : `https://graph.facebook.com/${v}/${encodeURIComponent(conta)}/messages`;
}

/**
 * Uma tentativa de POST /<conta>/messages. `destino` é a pessoa (`{id}`, a DM de sempre) ou o comentário (`{comment_id}`, a resposta no
 * privado). O código de erro é o `code` (e `error_subcode`) da Meta; rede e tempo viram `rede` e `tempo`.
 */
export async function enviarMensagem(env: Env, token: string, conta: string, destino: string | { comment_id: string }, message: Record<string, unknown>): Promise<ResultadoDoEnvio> {
  return pedirEnvio(env, urlDoEnvio(env, token, conta), token, { recipient: typeof destino === "string" ? { id: destino } : destino, message });
}

/** A resposta pública a um comentário: POST /<id do comentário>/replies com `message`. */
export async function responderComentario(env: Env, token: string, comentarioId: string, texto: string): Promise<ResultadoDoEnvio> {
  const base = token.startsWith("IGAA") ? "https://graph.instagram.com" : "https://graph.facebook.com";
  return pedirEnvio(env, `${base}/${versaoDaGraph(env)}/${encodeURIComponent(comentarioId)}/replies`, token, { message: texto });
}

async function pedirEnvio(env: Env, url: string, token: string, corpo: Record<string, unknown>): Promise<ResultadoDoEnvio> {
  const pedir = env.FETCH_GRAPH ?? fetch;
  try {
    const r = await pedir(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(corpo),
      redirect: "manual",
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

// Vão ao motor de decisão: os que podem disparar regra e, sem disparar nada, `referral` (guarda quem veio de anúncio) e o aviso do
// assistente da Meta (fica registrado como pulo).
const TIPOS_QUE_PODEM_DISPARAR = new Set(["postback", "quick_reply", "mensagem", "comentario", "referral", "aviso_do_assistente"]);

/** O timestamp da Meta é em milissegundos; um valor pequeno demais é lido como segundos. */
const emMilissegundos = (t: number): number => (t > 0 && t < 1e11 ? t * 1000 : t);

/** Processa os eventos que acabaram de entrar na fila. Nunca lança: erro de um evento não para os outros. */
export async function processarEventos(env: Env, fila: PecaDaFila, itens: readonly EventoInserido[]): Promise<void> {
  const relevantes = itens.filter((i) => TIPOS_QUE_PODEM_DISPARAR.has(i.evento.tipo));
  if (relevantes.length === 0) return;
  const total = { enviadas: 0, erros: 0, marcadas: 0, seguradas: 0 };
  try {
    // Cada conta responde com o token dela; o token de uma conta é procurado uma vez por lote.
    const tokens = new Map<string, TokenResolvido | null>();
    for (const { id, evento } of relevantes) {
      try {
        if (!tokens.has(evento.recipient_id)) tokens.set(evento.recipient_id, await resolverTokenDaConta(env, fila, evento.recipient_id));
        const token = tokens.get(evento.recipient_id) ?? null;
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
          if (envio.comentario !== undefined && ehAcaoDeComentario(envio.regra.acao)) {
            const { privado, publico } = envio.regra.acao;
            const comentarioId = envio.comentario.id;
            const falha = { ok: false, codigo: "sem_token" } as const;
            // Cada resposta é uma tentativa só, e uma não impede a outra.
            const noPrivado = privado === undefined ? null : token ? await enviarMensagem(env, token.token, evento.recipient_id, { comment_id: comentarioId }, montarMensagem(privado)) : falha;
            const sorteada = publico === undefined ? null : publico[Math.min(publico.length - 1, Math.floor((env.ALEATORIO?.() ?? Math.random()) * publico.length))]!;
            const noPublico = sorteada === null ? null : token ? await responderComentario(env, token.token, comentarioId, montarRespostaPublica(sorteada, envio.comentario.usuario)) : falha;
            const canal = (r: ResultadoDoEnvio | null) => (r === null ? null : { ok: r.ok, codigo: r.ok ? null : r.codigo });
            await fila.fetch("https://fila/motor/concluir", {
              method: "POST",
              headers: { "x-agora": String(agoraDe(env)) },
              body: JSON.stringify({ disparo_id: envio.disparo_id, privado: canal(noPrivado), publico: canal(noPublico) }),
            });
            for (const r of [noPrivado, noPublico]) if (r !== null) r.ok ? total.enviadas++ : total.erros++;
            continue;
          }
          const resultado = token ? await enviarMensagem(env, token.token, evento.recipient_id, envio.pessoa, montarMensagem(envio.regra.acao as Acao)) : ({ ok: false, codigo: "sem_token" } as const);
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
