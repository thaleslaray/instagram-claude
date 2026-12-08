// As rotas de administração das regras. Toda rota exige o `Authorization: Bearer <RELAY_TOKEN>` E, quando o Worker tem o
// ADMIN_SECRET, o cabeçalho `X-Assinatura-Admin` = HMAC-SHA256(ADMIN_SECRET, MÉTODO + "\n" + CAMINHO + "\n" + CORPO + "\n" + TIMESTAMP),
// com `X-Timestamp` em milissegundos (janela de 5 minutos) e cada assinatura valendo uma vez só (anti-replay). CAMINHO é o caminho
// com a query, como foi pedido (`/disparos?after=3`); CORPO é o corpo bruto (vazio em GET e DELETE).
// Sem ADMIN_SECRET no Worker: as rotas que escrevem respondem 503; as de leitura só pedem o Bearer.
// O token do Instagram nunca sai em nenhuma rota.

import { cifrar, decifrar, hmacHex, iguaisConstante, mensagemDaAssinaturaAdmin } from "./cripto.ts";
import { limiteGlobalDe, versaoDaGraph } from "./motor.ts";
import type { Env, PecaDaFila } from "./tipos.ts";

const JANELA_DE_5_MIN_MS = 5 * 60 * 1000;
const MAXIMO_DO_CORPO = 64 * 1024;

/** O caminho (sem query) é uma rota de administração deste Worker? */
export function ehRotaDeAdmin(caminho: string): boolean {
  return caminho === "/estado" || caminho === "/regras" || /^\/regras\/[^/]+$/.test(caminho) || caminho === "/pausa" || caminho === "/disparos" || caminho === "/token";
}

const resposta = (corpo: unknown, status = 200): Response => Response.json(corpo, { status, headers: { "cache-control": "no-store" } });
const recusa = (frase: string, status: number): Response => resposta({ erro: frase }, status);

type Conferencia = { ok: true } | { ok: false; resposta: Response };

async function conferirAssinatura(req: Request, url: URL, corpo: string, env: Env, fila: PecaDaFila, agora: number): Promise<Conferencia> {
  const ruim = (frase: string): Conferencia => ({ ok: false, resposta: recusa(frase, 401) });
  const carimbo = req.headers.get("x-timestamp") ?? "";
  const recebida = (req.headers.get("x-assinatura-admin") ?? "").trim().toLowerCase().replace(/^sha256=/, "");
  if (!/^\d{10,16}$/.test(carimbo) || !/^[0-9a-f]{64}$/.test(recebida)) return ruim("A assinatura de administração está ausente ou mal formada (X-Timestamp e X-Assinatura-Admin).");
  const esperada = await hmacHex(env.ADMIN_SECRET!, mensagemDaAssinaturaAdmin(req.method, url.pathname + url.search, corpo, carimbo));
  if (!(await iguaisConstante(esperada, recebida))) return ruim("A assinatura de administração não confere (o ADMIN_SECRET do conector é o mesmo do Worker?).");
  if (Math.abs(agora - Number(carimbo)) > JANELA_DE_5_MIN_MS) return ruim("A assinatura venceu (X-Timestamp fora da janela de 5 minutos): confira o relógio do computador.");
  const r = await fila.fetch("https://fila/admin/assinatura", { method: "POST", headers: { "x-agora": String(agora) }, body: JSON.stringify({ assinatura: recebida }) });
  if (!((await r.json()) as { nova: boolean }).nova) return ruim("Essa assinatura já foi usada.");
  return { ok: true };
}

/** Passa o pedido ao Durable Object e devolve a resposta dele (JSON, sem cache). */
async function viaFila(fila: PecaDaFila, metodo: string, caminho: string, corpo: string | undefined, agora: number): Promise<Response> {
  const r = await fila.fetch(`https://fila/admin${caminho}`, { method: metodo, headers: { "x-agora": String(agora) }, ...(corpo !== undefined ? { body: corpo } : {}) });
  return new Response(r.body, { status: r.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

/** O estado do motor, sem nenhum segredo: se há token e de onde (segredo ou renovado), e quando foi gravado. */
async function estado(env: Env, fila: PecaDaFila, agora: number): Promise<Response> {
  const r = await fila.fetch(`https://fila/admin/estado?limite_global=${limiteGlobalDe(env)}`, { headers: { "x-agora": String(agora) } });
  const e = (await r.json()) as {
    pausado: boolean;
    regras_total: number;
    regras_ligadas: number;
    token: { blob: string; gravado_em: number } | null;
    ultimo_problema: { quando: string; motivo: string } | null;
    limite_global_por_hora: number;
    usados_na_ultima_hora: number;
  };
  let token: { presente: boolean; origem: "segredo" | "renovado" | null; gravado_em: string | null; renovado_ilegivel?: true } = { presente: false, origem: null, gravado_em: null };
  const renovado = e.token && env.ADMIN_SECRET ? await decifrar(env.ADMIN_SECRET, e.token.blob) : null;
  if (renovado !== null && e.token) token = { presente: true, origem: "renovado", gravado_em: new Date(e.token.gravado_em).toISOString() };
  else if (env.IG_TOKEN) token = { presente: true, origem: "segredo", gravado_em: null, ...(e.token ? { renovado_ilegivel: true as const } : {}) };
  else if (e.token) token = { presente: false, origem: null, gravado_em: null, renovado_ilegivel: true };
  return resposta({
    pausado: e.pausado,
    regras: { total: e.regras_total, ligadas: e.regras_ligadas },
    token,
    admin_secret_configurado: Boolean(env.ADMIN_SECRET),
    limite_global_por_hora: e.limite_global_por_hora,
    usados_na_ultima_hora: e.usados_na_ultima_hora,
    graph_version: versaoDaGraph(env),
    ultimo_problema: e.ultimo_problema,
  });
}

async function guardarToken(env: Env, fila: PecaDaFila, corpo: string, agora: number): Promise<Response> {
  let token: unknown;
  try {
    token = (JSON.parse(corpo) as { token?: unknown }).token;
  } catch {
    return recusa("O corpo não é um JSON válido.", 400);
  }
  if (typeof token !== "string" || token.length < 20 || token.length > 4096 || !/^[\x21-\x7e]+$/.test(token)) {
    return recusa("Mande {\"token\": \"...\"} com o token do Instagram (sem espaços, de 20 a 4.096 caracteres).", 400);
  }
  const blob = await cifrar(env.ADMIN_SECRET!, token);
  const r = await fila.fetch("https://fila/admin/token", { method: "PUT", headers: { "x-agora": String(agora) }, body: JSON.stringify({ blob }) });
  const { gravado_em } = (await r.json()) as { gravado_em: string };
  // Nunca devolve o token: só de onde ele vem agora e quando foi gravado.
  return resposta({ ok: true, origem: "renovado", gravado_em });
}

/** Confere o acesso e atende a rota de administração. `caminho` e `url` já foram reconhecidos por `ehRotaDeAdmin`. */
export async function tratarAdmin(req: Request, url: URL, env: Env, fila: PecaDaFila, agora: number): Promise<Response> {
  const escreve = req.method !== "GET";
  if (!env.RELAY_TOKEN) return new Response("RELAY_TOKEN nao configurado no Worker", { status: 503 });
  if (!(await iguaisConstante(req.headers.get("authorization") ?? "", `Bearer ${env.RELAY_TOKEN}`))) return recusa("nao autorizado", 401);
  if (escreve && !env.ADMIN_SECRET) return recusa("ADMIN_SECRET nao configurado no Worker: configure com `npx wrangler secret put ADMIN_SECRET` (e o mesmo valor na extensão) para mudar regras.", 503);

  if (Number(req.headers.get("content-length") ?? 0) > MAXIMO_DO_CORPO) return recusa("Corpo grande demais.", 413);
  const corpo = escreve ? await req.text() : "";
  if (corpo.length > MAXIMO_DO_CORPO) return recusa("Corpo grande demais.", 413);
  if (env.ADMIN_SECRET) {
    const c = await conferirAssinatura(req, url, corpo, env, fila, agora);
    if (!c.ok) return c.resposta;
  }

  const caminho = url.pathname;
  if (caminho === "/estado" && req.method === "GET") return estado(env, fila, agora);
  if (caminho === "/token") return req.method === "PUT" ? guardarToken(env, fila, corpo, agora) : recusa("Use PUT.", 405);
  if (caminho === "/regras") {
    if (req.method === "GET" || req.method === "POST") return viaFila(fila, req.method, caminho, req.method === "POST" ? corpo : undefined, agora);
    return recusa("Use GET ou POST.", 405);
  }
  if (caminho === "/pausa") return req.method === "POST" ? viaFila(fila, "POST", caminho, corpo, agora) : recusa("Use POST.", 405);
  if (caminho === "/disparos") return req.method === "GET" ? viaFila(fila, "GET", `${caminho}${url.search}`, undefined, agora) : recusa("Use GET.", 405);
  // /regras/:id
  if (req.method === "PUT") return viaFila(fila, "PUT", caminho, corpo, agora);
  if (req.method === "DELETE") return viaFila(fila, "DELETE", caminho, undefined, agora);
  return recusa("Use PUT ou DELETE.", 405);
}
