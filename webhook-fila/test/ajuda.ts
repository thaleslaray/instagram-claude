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
  const fila = new Fila({ storage: { sql } });
  return {
    FILA: { idFromName: (nome) => nome, get: () => ({ fetch: (url, init) => fila.fetch(new Request(url, init)) }) },
    ...SEGREDOS,
    ...sobrescrever,
  };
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
