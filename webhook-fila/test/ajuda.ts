// Montagem dos testes: o Worker de verdade, com o Durable Object `Fila` de verdade sobre um SQLite em memória (node:sqlite).
// Nada de rede e nada de Cloudflare.

import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { Fila } from "../src/fila.ts";
import type { CursorSql, Env, Sql } from "../src/tipos.ts";

export const SEGREDOS = { VERIFY_TOKEN: "verifica-teste-123", APP_SECRET: "segredo-app-teste-456", RELAY_TOKEN: "relay-teste-789" };

/** O `sql.exec` do Durable Object, em cima do node:sqlite. */
export function sqlEmMemoria(): Sql {
  const db = new DatabaseSync(":memory:");
  return {
    exec(consulta: string, ...valores: unknown[]): CursorSql {
      const stmt = db.prepare(consulta);
      const args = valores as Array<string | number | null>;
      if (/^\s*select/i.test(consulta)) {
        const linhas = stmt.all(...args) as Array<Record<string, unknown>>;
        return { toArray: () => linhas, rowsWritten: 0 };
      }
      const r = stmt.run(...args);
      return { toArray: () => [], rowsWritten: Number(r.changes) };
    },
  };
}

export function montarEnv(sobrescrever: Partial<Env> = {}, sql: Sql = sqlEmMemoria()): Env {
  // O Durable Object recebe o MESMO env do Worker (como na Cloudflare): é dentro dele que os pedidos à Graph saem.
  const env: Env = {
    FILA: { idFromName: (nome) => nome, get: (_id, opcoes) => { env.DICAS_DE_REGIAO?.push(opcoes?.locationHint); return { fetch: (url, init) => fila.fetch(new Request(url, init)) }; } },
    FETCH_TRACE: traceFalso(),
    ...SEGREDOS,
    ...sobrescrever,
  };
  const fila = new Fila({ storage: { sql } }, env);
  return env;
}

/** O `cdn-cgi/trace` falso: o data center onde o objeto "está" (o teste muda `colo`). */
export function traceFalso(colo = "GRU"): typeof fetch {
  return (async () => new Response(`fl=00f0\nh=www.cloudflare.com\nip=203.0.113.9\ncolo=${colo}\nhttp=http/2\n`)) as typeof fetch;
}

export async function assinar(corpo: string, segredo: string = SEGREDOS.APP_SECRET): Promise<string> {
  const enc = new TextEncoder();
  const chave = await crypto.subtle.importKey("raw", enc.encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = await crypto.subtle.sign("HMAC", chave, enc.encode(corpo));
  return `sha256=${[...new Uint8Array(s)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

const BASE = "https://webhook.exemplo.workers.dev";

export async function postar(env: Env, corpo: unknown, opcoes: { caminho?: string; assinatura?: string | null; bruto?: string } = {}): Promise<Response> {
  const texto = opcoes.bruto ?? JSON.stringify(corpo);
  const cabecalhos: Record<string, string> = { "content-type": "application/json" };
  const assinatura = opcoes.assinatura === undefined ? await assinar(texto) : opcoes.assinatura;
  if (assinatura) cabecalhos["x-hub-signature-256"] = assinatura;
  return worker.fetch(new Request(`${BASE}${opcoes.caminho ?? "/webhook"}`, { method: "POST", headers: cabecalhos, body: texto }), env);
}

export async function puxar(env: Env, consulta = "", token: string | null = SEGREDOS.RELAY_TOKEN): Promise<Response> {
  const cabecalhos: Record<string, string> = token === null ? {} : { authorization: `Bearer ${token}` };
  return worker.fetch(new Request(`${BASE}/pull${consulta}`, { headers: cabecalhos }), env);
}

export async function verificar(env: Env, caminho: string, token: string, desafio = "123456"): Promise<Response> {
  const q = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": token, "hub.challenge": desafio });
  return worker.fetch(new Request(`${BASE}${caminho}?${q}`), env);
}

export const MEU_ID = "17841400000000999";
export const PESSOA = "17841400000000111";

/** Um item de `messaging` embrulhado num webhook. */
export function webhook(...itens: Array<Record<string, unknown>>) {
  return { object: "instagram", entry: [{ id: MEU_ID, time: 1_700_000_000_000, messaging: itens }] };
}

export const postback = (mid: string, title = "Quero saber o preço", payload = "PRECO", extra: Record<string, unknown> = {}) => ({
  sender: { id: PESSOA },
  recipient: { id: MEU_ID },
  timestamp: 1_700_000_000_123,
  postback: { mid, title, payload },
  ...extra,
});

export const mensagem = (mid: string, text: string, extra: Record<string, unknown> = {}) => ({
  sender: { id: PESSOA },
  recipient: { id: MEU_ID },
  timestamp: 1_700_000_000_456,
  message: { mid, text, ...extra },
});

// ---------------------------------------------------------------------------------------------
// 0.12.0: regras de resposta automática e rotas de administração

/** O "agora" fixo dos testes das regras (milissegundos). O motor lê `env.RELOGIO`. */
export const AGORA = 1_800_000_000_000;
export const ADMIN = "admin-secret-de-teste-0123456789abcdef";
export const TOKEN_DO_SEGREDO = "IGAAsegredo-do-wrangler-0123456789abcdef";
export const TOKEN_RENOVADO = "IGAArenovado-pelo-conector-0123456789abcdef";

export interface ChamadaDaGraph {
  url: string;
  metodo: string;
  autorizacao: string | null;
  corpo: Record<string, any>;
}

/** Uma Graph falsa: guarda cada chamada e responde `ok` (ou o que `responder` mandar). `portao` segura a resposta até ser liberado. */
export function graphFalsa(opcoes: { responder?: (c: ChamadaDaGraph) => Response | Promise<Response>; portao?: Promise<void> } = {}) {
  const chamadas: ChamadaDaGraph[] = [];
  const fetchFalso = (async (entrada: string | URL | Request, init?: RequestInit) => {
    // Como a Cloudflare: o fetch dos Workers só aceita redirect "follow" ou "manual"; "error" quebra o pedido antes de sair.
    if (init?.redirect !== undefined && init.redirect !== "follow" && init.redirect !== "manual") throw new TypeError(`Invalid redirect value, must be one of "follow" or "manual" (recebeu "${init.redirect}")`);
    const c: ChamadaDaGraph = {
      url: String(entrada),
      metodo: init?.method ?? "GET",
      autorizacao: new Headers(init?.headers).get("authorization"),
      corpo: JSON.parse(String(init?.body ?? "{}")),
    };
    chamadas.push(c);
    if (opcoes.portao) await opcoes.portao;
    return opcoes.responder ? opcoes.responder(c) : Response.json({ recipient_id: c.corpo.recipient?.id, message_id: "mid.resposta" });
  }) as typeof fetch;
  return { fetchFalso, chamadas };
}

/** O `ctx` do Worker: guarda o que foi entregue ao `waitUntil` para o teste esperar. */
export function ctxFalso() {
  const trabalhos: Promise<unknown>[] = [];
  return { ctx: { waitUntil: (p: Promise<unknown>) => void trabalhos.push(p) }, esperar: () => Promise.all(trabalhos) };
}

export interface Relogio {
  agora: number;
}

/** Um Worker de regras: segredos de administração, token do segredo, Graph falsa e relógio que o teste controla. */
export function montarEnvDeRegras(sobrescrever: Partial<Env> = {}, opcoes: { graph?: ReturnType<typeof graphFalsa>; sql?: Sql; relogio?: Relogio } = {}) {
  const sql = opcoes.sql ?? sqlEmMemoria();
  const graph = opcoes.graph ?? graphFalsa();
  const relogio = opcoes.relogio ?? { agora: AGORA };
  const env = montarEnv({ ADMIN_SECRET: ADMIN, IG_TOKEN: TOKEN_DO_SEGREDO, FETCH_GRAPH: graph.fetchFalso, RELOGIO: () => relogio.agora, ...sobrescrever }, sql);
  return { env, sql, graph, relogio };
}

export interface OpcoesDeAdmin {
  segredo?: string | null;
  bearer?: string | null;
  carimbo?: number;
  /** Sobrescreve a assinatura inteira (testes de assinatura ruim). */
  assinatura?: string;
  /** Assina outro caminho/corpo/método que o pedido de verdade (testes de adulteração). */
  assinarCaminho?: string;
  assinarCorpo?: string;
  assinarMetodo?: string;
  relogio?: Relogio;
}

let sequencia = 0;

/** Monta e manda um pedido de administração assinado, como o conector faz (cada pedido leva um carimbo diferente, como o do conector). */
export async function admin(env: Env, metodo: string, caminho: string, corpo?: unknown, opcoes: OpcoesDeAdmin = {}): Promise<Response> {
  const bruto = corpo === undefined ? "" : typeof corpo === "string" ? corpo : JSON.stringify(corpo);
  const carimbo = opcoes.carimbo ?? (opcoes.relogio?.agora ?? env.RELOGIO?.() ?? AGORA) + (sequencia++ % 5000);
  const cabecalhos: Record<string, string> = { "content-type": "application/json" };
  if (opcoes.bearer !== null) cabecalhos.authorization = `Bearer ${opcoes.bearer ?? SEGREDOS.RELAY_TOKEN}`;
  if (opcoes.segredo !== null) {
    cabecalhos["x-timestamp"] = String(carimbo);
    cabecalhos["x-assinatura-admin"] =
      opcoes.assinatura ?? (await hmacDeTeste(opcoes.segredo ?? ADMIN, `${opcoes.assinarMetodo ?? metodo}\n${opcoes.assinarCaminho ?? caminho}\n${opcoes.assinarCorpo ?? bruto}\n${carimbo}`));
  }
  return worker.fetch(new Request(`${BASE}${caminho}`, { method: metodo, headers: cabecalhos, ...(bruto !== "" && metodo !== "GET" ? { body: bruto } : {}) }), env);
}

export async function hmacDeTeste(segredo: string, mensagem: string): Promise<string> {
  const enc = new TextEncoder();
  const chave = await crypto.subtle.importKey("raw", enc.encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", chave, enc.encode(mensagem)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Um webhook com um item de `messaging` de agora (a menos que `timestamp` diga outra hora). */
export function itemDeAgora(tipo: "postback" | "quick_reply" | "texto", conteudo: string, mid: string, extra: { timestamp?: number; sender?: string; recipient?: string } = {}) {
  const base = { sender: { id: extra.sender ?? PESSOA }, recipient: { id: extra.recipient ?? MEU_ID }, timestamp: extra.timestamp ?? AGORA - 5_000 };
  if (tipo === "postback") return { ...base, postback: { mid, title: "Toque", payload: conteudo } };
  if (tipo === "quick_reply") return { ...base, message: { mid, text: "Sim", quick_reply: { payload: conteudo } } };
  return { ...base, message: { mid, text: conteudo } };
}

// ---------------------------------------------------------------------------------------------
// 0.10.0 (C2): agendamento de posts

/** A Graph falsa do agendamento: cria containers, responde o status de cada um e publica. `ctl` muda o que ela responde. */
export function graphDoAgendamento() {
  const ctl = {
    containers: 0,
    publicacoes: 0,
    /** O status de cada container (padrão: FINISHED). */
    status: new Map<string, { status_code: string; status?: unknown }>(),
    statusPadrao: { status_code: "FINISHED" } as { status_code: string; status?: unknown },
    cota: 0,
    cotaTotal: 100,
    permalink: "https://www.instagram.com/p/ABC123/",
    /** Sobrescreve a resposta de uma rota (retorna undefined para seguir o padrão). */
    forcar: (_c: ChamadaDaGraph, _rota: string): Response | Promise<Response> | undefined => undefined,
  };
  const g = graphFalsa({
    responder: (c) => {
      const u = new URL(c.url);
      const [, , alvo, resto] = u.pathname.split("/");
      const rota = resto ?? `#${alvo}`;
      const forcada = ctl.forcar(c, rota);
      if (forcada) return forcada;
      if (c.metodo === "POST" && rota === "media") return Response.json({ id: `cont-${++ctl.containers}` });
      if (c.metodo === "POST" && rota === "media_publish") return Response.json({ id: `midia-${++ctl.publicacoes}` });
      if (c.metodo === "GET" && rota === "content_publishing_limit") return Response.json({ data: [{ quota_usage: ctl.cota, config: { quota_total: ctl.cotaTotal, quota_duration: 86400 } }] });
      if (c.metodo === "GET" && u.searchParams.get("fields") === "permalink") return Response.json({ permalink: ctl.permalink });
      if (c.metodo === "GET" && u.searchParams.get("fields") === "status_code,status") return Response.json(ctl.status.get(alvo!) ?? ctl.statusPadrao);
      return Response.json({ error: { message: "rota desconhecida do teste", code: 100 } }, { status: 400 });
    },
  });
  /** As chamadas que mexem: criar container e publicar. */
  const escritas = () => g.chamadas.filter((c) => c.metodo === "POST").map((c) => `${new URL(c.url).pathname.split("/").slice(2).join("/")}`);
  return { g, ctl, escritas };
}


// ---------------------------------------------------------------------------------------------
// Comentário vira DM: o campo `comments` do webhook

export interface OpcoesDeComentario {
  /** O id do comentário (padrão `c1`). */
  id?: string;
  texto?: string;
  midia?: string;
  /** Presente: o comentário é resposta a outro. */
  parent?: string;
  /** Quem comentou (IGSID) e o @ (padrão PESSOA e `maria`). */
  de?: string;
  usuario?: string;
  conta?: string;
  /** Quando o comentário foi feito (milissegundos; padrão 5 s antes de AGORA). O webhook leva em segundos. */
  quando?: number;
}

/** Um webhook do campo `comments`, como a Meta manda (`changes[]`, hora em segundos). */
export function webhookDeComentario(o: OpcoesDeComentario = {}) {
  const conta = o.conta ?? MEU_ID;
  return {
    object: "instagram",
    entry: [
      {
        id: conta,
        time: Math.floor((o.quando ?? AGORA - 5_000) / 1000),
        changes: [
          {
            field: "comments",
            value: {
              from: { id: o.de ?? PESSOA, username: o.usuario ?? "maria" },
              id: o.id ?? "c1",
              text: o.texto ?? "EU QUERO",
              media: { id: o.midia ?? "17900000000000001", media_product_type: "REELS" },
              ...(o.parent ? { parent_id: o.parent } : {}),
            },
          },
        ],
      },
    ],
  };
}
