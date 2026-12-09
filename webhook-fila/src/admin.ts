// As rotas de administração das regras. Toda rota exige o `Authorization: Bearer <RELAY_TOKEN>` E, quando o Worker tem o
// ADMIN_SECRET, o cabeçalho `X-Assinatura-Admin` = HMAC-SHA256(ADMIN_SECRET, MÉTODO + "\n" + CAMINHO + "\n" + CORPO + "\n" + TIMESTAMP),
// com `X-Timestamp` em milissegundos (janela de 5 minutos) e cada assinatura valendo uma vez só (anti-replay). CAMINHO é o caminho
// com a query, como foi pedido (`/disparos?after=3`); CORPO é o corpo bruto (vazio em GET e DELETE).
// Sem ADMIN_SECRET no Worker: as rotas que escrevem respondem 503; as de leitura só pedem o Bearer.
// Nenhum token do Instagram sai em nenhuma rota.

import { cifrar, decifrar, hmacHex, iguaisConstante, mensagemDaAssinaturaAdmin } from "./cripto.ts";
import { limiteGlobalDe, versaoDaGraph } from "./motor.ts";
import { VERSAO_DO_WORKER } from "./versao.ts";
import type { Env, PecaDaFila } from "./tipos.ts";

const JANELA_DE_5_MIN_MS = 5 * 60 * 1000;
const MAXIMO_DO_CORPO = 64 * 1024;

/** O caminho (sem query) é uma rota de administração deste Worker? */
export function ehRotaDeAdmin(caminho: string): boolean {
  return caminho === "/estado" || caminho === "/regras" || /^\/regras\/[^/]+$/.test(caminho) || caminho === "/pausa" || caminho === "/disparos" || caminho === "/token" || caminho === "/tokens" || caminho === "/agendamentos" || /^\/agendamentos\/[^/]+$/.test(caminho);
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

/** O estado do motor, sem nenhum segredo: se há token e de onde (segredo, renovado ou das contas), as contas do Worker e quando foi gravado. */
async function estado(env: Env, fila: PecaDaFila, agora: number): Promise<Response> {
  const r = await fila.fetch(`https://fila/admin/estado?limite_global=${limiteGlobalDe(env)}`, { headers: { "x-agora": String(agora) } });
  const e = (await r.json()) as {
    pausado: boolean;
    pausadas: string[];
    regras_total: number;
    regras_ligadas: number;
    token: { blob: string; gravado_em: number } | null;
    tokens_cifrados: string[];
    tokens_gravados_em: number | null;
    contas: Array<{ id: string; arroba: string | null; token: number; regras: number; usados_na_ultima_hora: number; pausada: boolean }>;
    ultimo_problema: { quando: string; motivo: string } | null;
    regiao_do_objeto?: string | null;
    regiao_do_ultimo_pedido_a_meta?: string | null;
    ultimo_pedido_a_meta_em?: string | null;
    limite_global_por_hora: number;
    usados_na_ultima_hora: number;
  };
  let token: { presente: boolean; origem: "segredo" | "renovado" | "contas" | null; gravado_em: string | null; renovado_ilegivel?: true } = { presente: false, origem: null, gravado_em: null };
  let tokensIlegiveis = 0;
  if (e.contas.length > 0) {
    // Com contas, valem só os tokens por conta: o token único de antes e o segredo IG_TOKEN não entram (nunca respondem por outra conta).
    if (env.ADMIN_SECRET) for (const blob of e.tokens_cifrados) if ((await decifrar(env.ADMIN_SECRET, blob)) === null) tokensIlegiveis++;
    const legiveis = e.tokens_cifrados.length - tokensIlegiveis;
    token = { presente: legiveis > 0, origem: "contas", gravado_em: e.tokens_gravados_em === null ? null : new Date(e.tokens_gravados_em).toISOString(), ...(tokensIlegiveis > 0 ? { renovado_ilegivel: true as const } : {}) };
  } else {
    const renovado = e.token && env.ADMIN_SECRET ? await decifrar(env.ADMIN_SECRET, e.token.blob) : null;
    if (renovado !== null && e.token) token = { presente: true, origem: "renovado", gravado_em: new Date(e.token.gravado_em).toISOString() };
    else if (env.IG_TOKEN) token = { presente: true, origem: "segredo", gravado_em: null, ...(e.token ? { renovado_ilegivel: true as const } : {}) };
    else if (e.token) token = { presente: false, origem: null, gravado_em: null, renovado_ilegivel: true };
  }
  return resposta({
    // A versão deste Worker, igual à do conector que o publicou: o conector avisa se o Worker estiver atrasado (Worker de antes da 0.11.1 não tem o campo).
    versao: VERSAO_DO_WORKER,
    // Os conectores de antes das várias contas não leem este campo: com ele, o conector novo sabe que este Worker entende `contas`.
    multicontas: true,
    // O conector que vai agendar confere este campo: um Worker de antes do agendamento não o tem (e não tem as rotas /agendamentos).
    agendamento: true,
    pausado: e.pausado,
    pausadas: e.pausadas,
    regras: { total: e.regras_total, ligadas: e.regras_ligadas },
    token,
    tokens: { total: e.tokens_cifrados.length, ilegiveis: tokensIlegiveis },
    contas: e.contas.map((c) => ({ id: c.id, arroba: c.arroba, token: c.token, regras: c.regras, usados_na_ultima_hora: c.usados_na_ultima_hora, pausada: c.pausada })),
    admin_secret_configurado: Boolean(env.ADMIN_SECRET),
    limite_global_por_hora: e.limite_global_por_hora,
    usados_na_ultima_hora: e.usados_na_ultima_hora,
    graph_version: versaoDaGraph(env),
    // Onde o Durable Object está (código do data center). Todo pedido à Meta sai daí; null se o diagnóstico não respondeu.
    regiao_do_objeto: e.regiao_do_objeto ?? null,
    regiao_do_ultimo_pedido_a_meta: e.regiao_do_ultimo_pedido_a_meta ?? null,
    ultimo_pedido_a_meta_em: e.ultimo_pedido_a_meta_em ?? null,
    regiao_pedida: env.REGIAO?.trim() || "sam",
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
  if (!r.ok) return new Response(r.body, { status: r.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const { gravado_em } = (await r.json()) as { gravado_em: string };
  // Nunca devolve o token: só de onde ele vem agora e quando foi gravado.
  return resposta({ ok: true, origem: "renovado", gravado_em });
}

const MAXIMO_DE_TOKENS = 100;
const MAXIMO_DE_CONTAS = 1000;
const tokenValido = (t: unknown): t is string => typeof t === "string" && t.length >= 20 && t.length <= 4096 && /^[\x21-\x7e]+$/.test(t);

/**
 * `PUT /tokens`: troca TODOS os tokens do Worker de uma vez. Corpo: `{tokens: [{token, contas: [{id, arroba}]}], primeira?: "<id>"}`, onde
 * `contas` são as contas que aquele token alcança (o conector as descobriu) e `primeira` é a conta configurada primeiro (para onde vão as
 * regras sem dono). Cada token é cifrado separado (AES-GCM) antes de ir ao Durable Object. Lista vazia apaga todos. Nunca devolve token.
 */
async function guardarTokens(env: Env, fila: PecaDaFila, corpo: string, agora: number): Promise<Response> {
  let bruto: unknown;
  try {
    bruto = JSON.parse(corpo);
  } catch {
    return recusa("O corpo não é um JSON válido.", 400);
  }
  const formato = "Mande {\"tokens\": [{\"token\": \"...\", \"contas\": [{\"id\": \"...\", \"arroba\": \"...\"}]}]} com os tokens do Instagram e as contas de cada um.";
  if (typeof bruto !== "object" || bruto === null || Array.isArray(bruto)) return recusa(formato, 400);
  const { tokens, primeira, ...resto } = bruto as { tokens?: unknown; primeira?: unknown };
  if (Object.keys(resto).length > 0 || !Array.isArray(tokens)) return recusa(formato, 400);
  if (tokens.length > MAXIMO_DE_TOKENS) return recusa(`São ${tokens.length} tokens; o máximo é ${MAXIMO_DE_TOKENS}.`, 400);
  if (primeira !== undefined && primeira !== null && (typeof primeira !== "string" || !/^\d{5,30}$/.test(primeira))) return recusa("`primeira` é o ID numérico de uma das contas.", 400);

  const vistas = new Set<string>();
  const paraGravar: Array<{ blob: string; contas: Array<{ id: string; arroba: string | null }> }> = [];
  for (const [i, t] of tokens.entries()) {
    if (typeof t !== "object" || t === null || Array.isArray(t)) return recusa(formato, 400);
    const { token, contas, ...sobra } = t as { token?: unknown; contas?: unknown };
    if (Object.keys(sobra).length > 0 || !Array.isArray(contas)) return recusa(formato, 400);
    if (!tokenValido(token)) return recusa(`O token ${i + 1} não serve (sem espaços, de 20 a 4.096 caracteres).`, 400);
    const deste: Array<{ id: string; arroba: string | null }> = [];
    for (const c of contas) {
      const o = typeof c === "object" && c !== null && !Array.isArray(c) ? (c as { id?: unknown; arroba?: unknown }) : {};
      if (typeof o.id !== "string" || !/^\d{5,30}$/.test(o.id)) return recusa(`O token ${i + 1} traz uma conta sem ID numérico.`, 400);
      if (o.arroba !== undefined && o.arroba !== null && (typeof o.arroba !== "string" || o.arroba.length > 100)) return recusa(`O @ da conta ${o.id} não serve.`, 400);
      if (vistas.has(o.id)) return recusa(`A conta ${o.id} aparece em mais de um token: deixe cada conta num token só.`, 400);
      vistas.add(o.id);
      deste.push({ id: o.id, arroba: typeof o.arroba === "string" && o.arroba !== "" ? o.arroba : null });
    }
    if (deste.length === 0) return recusa(`O token ${i + 1} não alcança nenhuma conta: tire-o da lista.`, 400);
    paraGravar.push({ blob: await cifrar(env.ADMIN_SECRET!, token), contas: deste });
  }
  if (vistas.size > MAXIMO_DE_CONTAS) return recusa(`São ${vistas.size} contas; o máximo é ${MAXIMO_DE_CONTAS}.`, 400);
  if (typeof primeira === "string" && !vistas.has(primeira)) return recusa("`primeira` não está entre as contas dos tokens.", 400);
  const r = await fila.fetch("https://fila/admin/tokens", { method: "PUT", headers: { "x-agora": String(agora) }, body: JSON.stringify({ tokens: paraGravar, primeira: primeira ?? null }) });
  const { gravado_em, contas, regras_migradas } = (await r.json()) as { gravado_em: string; contas: number; regras_migradas: number };
  // Nunca devolve token: só quantos e quando.
  return resposta({ ok: true, tokens: paraGravar.length, contas, regras_migradas, gravado_em });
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
  if (caminho === "/tokens") return req.method === "PUT" ? guardarTokens(env, fila, corpo, agora) : recusa("Use PUT.", 405);
  if (caminho === "/regras") {
    if (req.method === "GET" || req.method === "POST") return viaFila(fila, req.method, caminho, req.method === "POST" ? corpo : undefined, agora);
    return recusa("Use GET ou POST.", 405);
  }
  if (caminho === "/pausa") return req.method === "POST" ? viaFila(fila, "POST", caminho, corpo, agora) : recusa("Use POST.", 405);
  if (caminho === "/agendamentos" || caminho.startsWith("/agendamentos/")) {
    if (!["GET", "POST", "PUT", "DELETE"].includes(req.method)) return recusa("Use GET, POST, PUT ou DELETE.", 405);
    return viaFila(fila, req.method, `${caminho}${url.search}`, escreve && req.method !== "DELETE" ? corpo : undefined, agora);
  }
  if (caminho === "/disparos") return req.method === "GET" ? viaFila(fila, "GET", `${caminho}${url.search}`, undefined, agora) : recusa("Use GET.", 405);
  // /regras/:id
  if (req.method === "PUT") return viaFila(fila, "PUT", caminho, corpo, agora);
  if (req.method === "DELETE") return viaFila(fila, "DELETE", caminho, undefined, agora);
  return recusa("Use PUT ou DELETE.", 405);
}
