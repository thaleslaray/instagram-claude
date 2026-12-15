// 0.11.0: o webhook com fila (pasta `webhook-fila/` do repositório). Um Worker recebe o webhook da Meta, valida a assinatura e
// guarda os eventos (toque em ice breaker e item de menu, toque em quick reply, referral e mensagens); este servidor os PUXA
// com `GET <endereço>/pull?after=<cursor>&limite=<n>` e `Authorization: Bearer <token>`. Aqui moram:
// - a configuração (endereço https e token), com a mesma regra do token do Instagram: o campo da extensão manda; a cópia da
//   aba Code lê o que a extensão guardou (endereço em configuracao.json, token no Keychain ou no arquivo DPAPI do Windows);
// - o cliente que puxa, sem nunca deixar o token sair em erro, em log ou em redirecionamento;
// - o cursor (eventos-cursor.json), o que o dono já leu.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gravarNoKeychain } from "./cadastro.ts";
import { CofreKeychain, CONTA_TOKEN, type Cofre } from "./cofre.ts";
import { CofreWindows, gravarNoCofreDoWindows } from "./cofre-windows.ts";
import { ehBaseLocal, ehExtensao, lerCampo, pastaDeDados, type Config } from "./config.ts";
import { log as logar } from "./log.ts";
import { registrar, limpar } from "./segredos.ts";
import { gravarWebhookUrlSalva, lerWebhookUrlSalva } from "./sincronia.ts";
import type { Executor } from "./sistema.ts";

/** Conta do Keychain onde o token do webhook fica (o serviço é o mesmo do token do Instagram: `instagram-mcp`). */
export const CONTA_TOKEN_DO_WEBHOOK = "webhook-token";
export const ARQUIVO_TOKEN_DO_WEBHOOK_WINDOWS = "webhook-token.dpapi";
/** 0.12.0: onde o segredo de administração do webhook (o ADMIN_SECRET do Worker) fica, do mesmo jeito que o token. */
export const CONTA_ADMIN_DO_WEBHOOK = "webhook-admin-secret";
export const ARQUIVO_ADMIN_DO_WEBHOOK_WINDOWS = "webhook-admin-secret.dpapi";
export const CAMINHO_EVENTOS_PADRAO = join(pastaDeDados(), "eventos-cursor.json");

/** O arquivo cifrado do token do webhook no Windows (`%APPDATA%\instagram-mcp\webhook-token.dpapi`). */
export const caminhoDoTokenDoWebhookNoWindows = (): string => `${pastaDeDados("win32")}\\${ARQUIVO_TOKEN_DO_WEBHOOK_WINDOWS}`;
/** 0.12.0: o arquivo cifrado do segredo de administração no Windows (`%APPDATA%\\instagram-mcp\\webhook-admin-secret.dpapi`). */
export const caminhoDoAdminDoWebhookNoWindows = (): string => `${pastaDeDados("win32")}\\${ARQUIVO_ADMIN_DO_WEBHOOK_WINDOWS}`;

export const LIMITE_PADRAO_DE_EVENTOS = 50;
export const LIMITE_MAXIMO_DE_EVENTOS = 100;
const TEMPO_LIMITE_MS = 15_000;
const PADRAO_TOKEN_DO_WEBHOOK = /^[A-Za-z0-9._-]{16,200}$/;

// ---------------------------------------------------------------------------------------------
// Configuração

/** O que `resolverWebhook` acha: pronto, ainda sem nada, só metade, ou com valor que não serve. */
export type Webhook =
  | {
      estado: "ok";
      url: string;
      token: string;
      /** 0.12.0: o segredo de administração (o ADMIN_SECRET do Worker), quando configurado e válido. Só as escritas das regras o usam. */
      admin?: string;
      /** 0.12.0: o segredo de administração veio mal formado: não vale, e a frase diz por quê. */
      adminProblema?: string;
    }
  | { estado: "nao_configurado" }
  | { estado: "incompleto"; falta: "endereco" | "token" }
  | { estado: "invalido"; motivo: string };

/** O que o Contexto guarda: como achar a configuração (e, nos testes, um `fetch` falso). */
export interface WebhookDoContexto {
  resolver(): Promise<Webhook>;
  fetch?: typeof fetch;
}

/**
 * Valida o endereço: https, sem usuário, senha, parâmetros nem âncora. Tira a barra final e um `/webhook` ou `/pull` no fim
 * (quem cola o endereço de callback da Meta não erra). Devolve a base, sem barra no fim.
 */
export function normalizarEnderecoDoWebhook(texto: string): { ok: true; url: string } | { ok: false; motivo: string } {
  let url: URL;
  try {
    url = new URL(texto.trim());
  } catch {
    return { ok: false, motivo: "O endereço do webhook não é um endereço válido. Use o endereço https do Worker, como https://instagram-webhook-minimo.seu-nome.workers.dev." };
  }
  if (url.protocol !== "https:") return { ok: false, motivo: "O endereço do webhook precisa começar com https:// (o token não pode viajar sem criptografia)." };
  if (url.username !== "" || url.password !== "") return { ok: false, motivo: "O endereço do webhook não pode ter usuário nem senha." };
  if (url.search !== "" || url.hash !== "") return { ok: false, motivo: "O endereço do webhook não pode ter parâmetros (?...) nem âncora (#...)." };
  const caminho = url.pathname.replace(/\/+$/, "").replace(/\/(webhook|pull)$/, "");
  return { ok: true, url: `${url.origin}${caminho}` };
}

/** 0.12.0: o segredo de administração: mesma forma do token (de 16 a 200 caracteres), para caber no campo seguro e no cofre. */
export function conferirSegredoDeAdminDoWebhook(segredo: string): string | null {
  return PADRAO_TOKEN_DO_WEBHOOK.test(segredo)
    ? null
    : "O segredo de administração do webhook deve ter de 16 a 200 caracteres, só letras, números, ponto, hífen e sublinhado (sem espaço nem aspas). Use a mesma senha de administração que o Worker guarda (a skill instagram-app-meta ensina a criar).";
}

/** O token do webhook: só letras, números, ponto, hífen e sublinhado, de 16 a 200 (é o que o `openssl rand -hex 24` gera). */
export function conferirTokenDoWebhook(token: string): string | null {
  return PADRAO_TOKEN_DO_WEBHOOK.test(token)
    ? null
    : "O token do webhook deve ter de 16 a 200 caracteres, só letras, números, ponto, hífen e sublinhado (sem espaço nem aspas). Gere um com `openssl rand -hex 24`.";
}

export interface DependenciasDoWebhook {
  executar: Executor;
  /** O ambiente do processo (o stdio passa o do processo). */
  env: Record<string, string | undefined>;
  /** Padrão: o sistema em que o processo roda. */
  plataforma?: string;
  /** Padrão: configuracao.json na pasta de dados. */
  caminhoConfiguracao?: string;
  /** Troca o arquivo do token no Windows (só os testes). */
  caminhoTokenWindows?: string;
  /** Troca o arquivo do segredo de administração no Windows (só os testes). */
  caminhoAdminWindows?: string;
  /** Troca o serviço do Keychain (só os testes). */
  servico?: string;
  /** false: não lê o que a extensão guardou (a Graph falsa nunca lê os arquivos do dono). Padrão true. */
  lerGuardado?: boolean;
}

type Segredo = "token" | "admin";

function cofreDoSegredo(deps: DependenciasDoWebhook, plataforma: string, qual: Segredo): { cofre: Cofre; conta: string } | null {
  if (plataforma === "darwin") return { cofre: new CofreKeychain({ executar: deps.executar, ...(deps.servico ? { servico: deps.servico } : {}) }), conta: qual === "token" ? CONTA_TOKEN_DO_WEBHOOK : CONTA_ADMIN_DO_WEBHOOK };
  if (plataforma === "win32") {
    const caminho = qual === "token" ? (deps.caminhoTokenWindows ?? caminhoDoTokenDoWebhookNoWindows()) : (deps.caminhoAdminWindows ?? caminhoDoAdminDoWebhookNoWindows());
    return { cofre: new CofreWindows({ executar: deps.executar, caminho }), conta: CONTA_TOKEN };
  }
  return null;
}

const cofreDoToken = (deps: DependenciasDoWebhook, plataforma: string) => cofreDoSegredo(deps, plataforma, "token");

/**
 * Acha o endereço e o token, campo por campo, nesta ordem: o campo da extensão (`IG_WEBHOOK_URL`, `IG_WEBHOOK_TOKEN`), depois o
 * que a extensão guardou (endereço em configuracao.json, token no cofre do computador). Nunca lança: o problema volta no estado.
 */
export async function resolverWebhook(deps: DependenciasDoWebhook): Promise<Webhook> {
  const plataforma = deps.plataforma ?? process.platform;
  const guardado = deps.lerGuardado !== false;
  const doCampo = lerCampo(deps.env, "IG_WEBHOOK_URL");
  const endereco = doCampo !== "" ? doCampo : guardado ? (lerWebhookUrlSalva(deps.caminhoConfiguracao) ?? "") : "";
  let token = lerCampo(deps.env, "IG_WEBHOOK_TOKEN");
  if (token === "" && guardado && endereco !== "") {
    const alvo = cofreDoToken(deps, plataforma);
    if (alvo) {
      try {
        token = (await alvo.cofre.ler(alvo.conta)) ?? "";
      } catch {
        // Não deu para ler o cofre: vale como token ausente (o cofre não devolve o motivo com valor secreto).
      }
    }
  }
  // 0.12.0: o segredo de administração é opcional (só as escritas das regras o pedem) e nunca derruba a leitura de eventos.
  // Igual ao token: cada um vem do seu campo da extensão e, com o campo vazio, do cofre do computador (mesmo com o endereço do campo).
  let admin = lerCampo(deps.env, "IG_WEBHOOK_ADMIN_SECRET");
  if (admin === "" && guardado && endereco !== "") {
    const alvo = cofreDoSegredo(deps, plataforma, "admin");
    if (alvo) {
      try {
        admin = (await alvo.cofre.ler(alvo.conta)) ?? "";
      } catch {
        // Não deu para ler o cofre: vale como segredo ausente.
      }
    }
  }
  if (endereco === "" && token === "") return { estado: "nao_configurado" };
  if (endereco === "") return { estado: "incompleto", falta: "endereco" };
  if (token === "") return { estado: "incompleto", falta: "token" };
  registrar(token);
  const url = normalizarEnderecoDoWebhook(endereco);
  if (!url.ok) return { estado: "invalido", motivo: url.motivo };
  const problema = conferirTokenDoWebhook(token);
  if (problema) return { estado: "invalido", motivo: problema };
  if (admin === "") return { estado: "ok", url: url.url, token };
  registrar(admin);
  const problemaAdmin = conferirSegredoDeAdminDoWebhook(admin);
  return problemaAdmin ? { estado: "ok", url: url.url, token, adminProblema: problemaAdmin } : { estado: "ok", url: url.url, token, admin };
}

/** O passo da skill que ensina a ligar o Worker. */
export const PASSO_DA_SKILL = 'A skill instagram-app-meta ensina a ligar o Worker em poucos passos (peça: "ligar o Worker").';

/** Falta a senha de administração do Worker: a mesma frase em todas as ferramentas que escrevem nele (cada uma acrescenta o seu "Nada foi ..."). */
export const FRASE_SEM_SENHA_DE_ADMIN = `Falta a senha de administração do Worker nas configurações da extensão (ou nas opções do plugin instagram). ${PASSO_DA_SKILL}`;

/** O Worker recusou o token (401). Sem nome de variável: cada chamador acrescenta o seu "Nada foi ...". */
export const FRASE_WORKER_RECUSOU_O_TOKEN = `O Worker recusou o token. Confira se o token do Worker nas configurações da extensão (ou nas opções do plugin instagram) é o mesmo que o Worker guarda. ${PASSO_DA_SKILL}`;
/** O Worker recusou a assinatura da senha de administração (401). Não repete o que o Worker disse: ele cita nome de variável. */
export const FRASE_WORKER_RECUSOU_A_SENHA = "O Worker recusou a senha de administração. Confira se a senha de administração do Worker nas configurações da extensão (ou nas opções do plugin instagram) é a mesma que o Worker guarda e se o relógio do computador está certo.";
/** O Worker ainda não tem o token (503). */
export const FRASE_WORKER_SEM_TOKEN = `O Worker ainda não tem o token. ${PASSO_DA_SKILL}`;
/** O Worker ainda não tem a senha de administração (503). */
export const FRASE_WORKER_SEM_SENHA = `O Worker ainda não tem a senha de administração. ${PASSO_DA_SKILL}`;

/**
 * A frase curta de como ligar o Worker, a mesma em regras, eventos e agendamento. Nunca cita variável de ambiente nem explica a
 * parte técnica: a skill ensina o passo a passo. Os nomes são sempre estes: "o endereço", "o token" e "a senha de administração".
 */
export function fraseDeConfiguracaoDoWebhook(estado: Exclude<Webhook, { estado: "ok" }>, _extensao?: boolean): string {
  if (estado.estado === "invalido") return `${estado.motivo} ${PASSO_DA_SKILL}`;
  if (estado.estado === "incompleto") return `Falta ${estado.falta === "endereco" ? "o endereço" : "o token"} do Worker nas configurações da extensão (ou nas opções do plugin instagram). ${PASSO_DA_SKILL}`;
  return `O Worker ainda não está ligado. ${PASSO_DA_SKILL}`;
}

/** Para o stdio: a configuração lida do ambiente do processo e do que a extensão guardou. */
export function criarWebhookDoAmbiente(deps: DependenciasDoWebhook): WebhookDoContexto {
  return { resolver: () => resolverWebhook(deps) };
}

// ---------------------------------------------------------------------------------------------
// Sincronia: a cópia da extensão guarda o endereço e o token onde a cópia da aba Code os acha

export interface ResultadoSincroniaDoWebhook {
  sincronizado: boolean;
  aviso?: string;
}

export const AVISO_SEM_SINCRONIA_DO_WEBHOOK =
  "Não consegui guardar o token do webhook no cofre do computador: a aba Code pode não achar o webhook com fila. Reinicie o Claude Desktop para tentar de novo.";

/**
 * Roda na partida da cópia da extensão. Com os campos preenchidos, grava o endereço em configuracao.json e o token no cofre do
 * computador (Keychain no Mac, DPAPI no Windows), só quando mudou. Campos vazios na extensão tiram o endereço guardado (o token
 * fica no cofre, mas sem endereço o webhook vale como desligado). Devolve null quando não se aplica. Nunca lança nem imprime o valor.
 */
export async function sincronizarWebhookComACodeTab(config: Config, deps: DependenciasDoWebhook & { log?: (linha: string) => void }): Promise<ResultadoSincroniaDoWebhook | null> {
  const plataforma = deps.plataforma ?? process.platform;
  const dizer = deps.log ?? logar;
  if (!ehExtensao(deps.env) || ehBaseLocal(config.graphBase)) return null;
  if (plataforma !== "darwin" && plataforma !== "win32") return null;
  const endereco = lerCampo(deps.env, "IG_WEBHOOK_URL");
  const token = lerCampo(deps.env, "IG_WEBHOOK_TOKEN");

  if (endereco === "") {
    try {
      gravarWebhookUrlSalva(null, deps.caminhoConfiguracao);
    } catch (erro) {
      dizer(`[instagram-mcp] ${limpar(`não consegui tirar o endereço do webhook guardado: ${erro instanceof Error ? erro.message : String(erro)}`)}`);
    }
    return null;
  }
  const url = normalizarEnderecoDoWebhook(endereco);
  if (!url.ok) return null;
  if (token === "") {
    // 0.12.0: só o endereço no campo, o token já no cofre (o mais comum depois de ligar o Worker): guarda o endereço mesmo assim,
    // senão o plugin e a aba Code não acham o Worker. Sem mexer no cofre.
    try {
      gravarWebhookUrlSalva(url.url, deps.caminhoConfiguracao);
    } catch (erro) {
      dizer(`[instagram-mcp] ${limpar(`não consegui guardar o endereço do webhook: ${erro instanceof Error ? erro.message : String(erro)}`)}`);
    }
    return null;
  }
  if (conferirTokenDoWebhook(token) !== null) return null;
  registrar(token);

  let resultado: ResultadoSincroniaDoWebhook = { sincronizado: true };
  try {
    const alvo = cofreDoToken(deps, plataforma);
    if (!alvo) return null;
    let atual: string | null = null;
    try {
      atual = await alvo.cofre.ler(alvo.conta);
    } catch {
      // Não deu para ler: tenta gravar; a gravação confere sozinha.
    }
    if (atual !== token) {
      if (plataforma === "darwin") await gravarNoKeychain(CONTA_TOKEN_DO_WEBHOOK, token, { executar: deps.executar, ...(deps.servico ? { servico: deps.servico } : {}) });
      else await gravarNoCofreDoWindows(token, { executar: deps.executar, caminho: deps.caminhoTokenWindows ?? caminhoDoTokenDoWebhookNoWindows() });
    }
  } catch (erro) {
    dizer(`[instagram-mcp] ${limpar(`não consegui guardar o token do webhook no cofre do computador: ${erro instanceof Error ? erro.message : String(erro)}`)}`);
    resultado = { sincronizado: false, aviso: AVISO_SEM_SINCRONIA_DO_WEBHOOK };
  }
  // 0.12.0: o segredo de administração vai para o cofre do mesmo jeito, só quando o campo está preenchido e válido.
  const admin = lerCampo(deps.env, "IG_WEBHOOK_ADMIN_SECRET");
  if (admin !== "" && conferirSegredoDeAdminDoWebhook(admin) === null) {
    registrar(admin);
    try {
      const alvo = cofreDoSegredo(deps, plataforma, "admin");
      if (alvo) {
        let atual: string | null = null;
        try {
          atual = await alvo.cofre.ler(alvo.conta);
        } catch {
          // Não deu para ler: tenta gravar; a gravação confere sozinha.
        }
        if (atual !== admin) {
          if (plataforma === "darwin") await gravarNoKeychain(CONTA_ADMIN_DO_WEBHOOK, admin, { executar: deps.executar, ...(deps.servico ? { servico: deps.servico } : {}) });
          else await gravarNoCofreDoWindows(admin, { executar: deps.executar, caminho: deps.caminhoAdminWindows ?? caminhoDoAdminDoWebhookNoWindows() });
        }
      }
    } catch (erro) {
      dizer(`[instagram-mcp] ${limpar(`não consegui guardar o segredo de administração do webhook no cofre do computador: ${erro instanceof Error ? erro.message : String(erro)}`)}`);
      resultado = { sincronizado: false, aviso: AVISO_SEM_SINCRONIA_DO_WEBHOOK };
    }
  }
  try {
    gravarWebhookUrlSalva(url.url, deps.caminhoConfiguracao);
  } catch (erro) {
    dizer(`[instagram-mcp] ${limpar(`não consegui guardar o endereço do webhook: ${erro instanceof Error ? erro.message : String(erro)}`)}`);
    resultado = { sincronizado: false, aviso: AVISO_SEM_SINCRONIA_DO_WEBHOOK };
  }
  return resultado;
}

// ---------------------------------------------------------------------------------------------
// Cursor: o último evento que o dono já leu, num arquivo da pasta de dados (como privados.json)

interface ArquivoDoCursor {
  /** O cursor de antes das várias contas (uma conta só): o de `ig_eventos_recebidos` quando há uma conta. */
  cursor: number;
  /** O cursor de cada conta (ID), quando há várias. */
  contas: Record<string, number>;
}

const inteiroPositivo = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

/** O arquivo do cursor lido para este endereço; vazio se não há arquivo, está estragado ou é de outro endereço. */
function lerArquivoDoCursor(caminho: string, url: string): ArquivoDoCursor {
  const vazio: ArquivoDoCursor = { cursor: 0, contas: {} };
  try {
    const dados: unknown = JSON.parse(readFileSync(caminho, "utf8"));
    if (typeof dados !== "object" || dados === null) return vazio;
    const { url: guardada, cursor, contas } = dados as { url?: unknown; cursor?: unknown; contas?: unknown };
    if (guardada !== url) return vazio;
    const porConta: Record<string, number> = {};
    if (typeof contas === "object" && contas !== null && !Array.isArray(contas)) {
      for (const [id, n] of Object.entries(contas)) if (/^\d+$/.test(id) && inteiroPositivo(n)) porConta[id] = n;
    }
    return { cursor: inteiroPositivo(cursor) ? cursor : 0, contas: porConta };
  } catch {
    return vazio;
  }
}

function gravarArquivoDoCursor(caminho: string, url: string, dados: ArquivoDoCursor, agora: Date): void {
  mkdirSync(dirname(caminho), { recursive: true, mode: 0o700 });
  const temporario = `${caminho}.${process.pid}.tmp`;
  const contas = Object.keys(dados.contas).length > 0 ? { contas: dados.contas } : {};
  writeFileSync(temporario, `${JSON.stringify({ url, cursor: dados.cursor, ...contas, atualizado_em: agora.toISOString() }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporario, caminho);
}

/** O cursor guardado para este endereço; 0 se não há arquivo, está estragado ou é de outro endereço. */
export function lerCursor(caminho: string, url: string): number {
  return lerArquivoDoCursor(caminho, url).cursor;
}

/** Grava o cursor (pasta 700, arquivo 600, troca atômica). Nunca anda para trás: guarda o maior entre o gravado e o novo. */
export function gravarCursor(caminho: string, url: string, cursor: number, agora: Date = new Date()): number {
  const atual = lerArquivoDoCursor(caminho, url);
  const final = Math.max(atual.cursor, cursor);
  gravarArquivoDoCursor(caminho, url, { ...atual, cursor: final }, agora);
  return final;
}

/**
 * Várias contas: o cursor de UMA conta. Sem cursor próprio ainda, a conta `herdaDoAntigo` (a primeira) começa do cursor de antes das
 * várias contas (o que o dono já leu quando só havia uma); as outras começam do zero.
 */
export function lerCursorDaConta(caminho: string, url: string, conta: string, herdaDoAntigo = false): number {
  const a = lerArquivoDoCursor(caminho, url);
  return a.contas[conta] ?? (herdaDoAntigo ? a.cursor : 0);
}

/** Grava o cursor de uma conta (nunca anda para trás) sem mexer nos das outras nem no cursor de antes. */
export function gravarCursorDaConta(caminho: string, url: string, conta: string, cursor: number, herdaDoAntigo = false, agora: Date = new Date()): number {
  const a = lerArquivoDoCursor(caminho, url);
  const final = Math.max(a.contas[conta] ?? (herdaDoAntigo ? a.cursor : 0), cursor);
  gravarArquivoDoCursor(caminho, url, { ...a, contas: { ...a.contas, [conta]: final } }, agora);
  return final;
}

// ---------------------------------------------------------------------------------------------
// Cliente: puxa os eventos do Worker

export type TipoDeEventoRecebido = "postback" | "quick_reply" | "mensagem" | "referral" | "comentario" | "aviso_do_assistente" | "outro";
const TIPOS = new Set<string>(["postback", "quick_reply", "mensagem", "referral", "comentario", "aviso_do_assistente", "outro"]);

export interface EventoRecebido {
  id: number;
  tipo: TipoDeEventoRecebido;
  sender_id: string;
  recipient_id: string;
  timestamp: number;
  titulo: string | null;
  payload: string | null;
  texto: string | null;
  referral: { ref: string | null; source: string | null; type: string | null; ad_id: string | null } | null;
  /** 0.12.0: o id da regra do webhook que respondeu a este evento (só quando respondeu). */
  respondido_por_regra: string | null;
  /** 0.12.0: uma regra `so_marcar` marcou este evento para o Claude olhar. */
  para_o_claude: boolean;
  /** Só nos eventos `comentario` (campo `comments` do webhook): o comentário, o post, de quem, e se é resposta a outro comentário. */
  comentario: { id: string; midia_id: string | null; midia_tipo: string | null; parent_id: string | null; usuario: string | null } | null;
}

export interface RespostaDoPull {
  eventos: EventoRecebido[];
  cursor: number;
  temMais: boolean;
}

export class ErroDoWebhook extends Error {
  override name = "ErroDoWebhook";
  /** O status HTTP do Worker, quando o erro veio de uma resposta dele. */
  readonly status: number | undefined;
  constructor(mensagem: string, status?: number) {
    super(mensagem);
    this.status = status;
  }
}

const textoOuNulo = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function lerEvento(bruto: unknown): EventoRecebido | null {
  if (typeof bruto !== "object" || bruto === null) return null;
  const e = bruto as Record<string, unknown>;
  if (typeof e.id !== "number" || !Number.isInteger(e.id) || e.id < 1 || typeof e.tipo !== "string") return null;
  const r = typeof e.referral === "object" && e.referral !== null ? (e.referral as Record<string, unknown>) : null;
  const c = typeof e.comentario === "object" && e.comentario !== null ? (e.comentario as Record<string, unknown>) : null;
  const idDoComentario = c ? textoOuNulo(c.id) : null;
  return {
    id: e.id,
    tipo: (TIPOS.has(e.tipo) ? e.tipo : "outro") as TipoDeEventoRecebido,
    sender_id: typeof e.sender_id === "string" ? e.sender_id : "",
    recipient_id: typeof e.recipient_id === "string" ? e.recipient_id : "",
    timestamp: typeof e.timestamp === "number" && Number.isFinite(e.timestamp) ? e.timestamp : 0,
    titulo: textoOuNulo(e.titulo),
    payload: textoOuNulo(e.payload),
    texto: textoOuNulo(e.texto),
    referral: r ? { ref: textoOuNulo(r.ref), source: textoOuNulo(r.source), type: textoOuNulo(r.type), ad_id: textoOuNulo(r.ad_id) } : null,
    respondido_por_regra: textoOuNulo(e.respondido_por_regra),
    para_o_claude: e.para_o_claude === true,
    comentario: c && idDoComentario ? { id: idDoComentario, midia_id: textoOuNulo(c.midia_id), midia_tipo: textoOuNulo(c.midia_tipo), parent_id: textoOuNulo(c.parent_id), usuario: textoOuNulo(c.usuario) } : null,
  };
}

/** `GET <url>/pull?after=&limite=`. O token vai só no cabeçalho; redirecionamento é recusado (não levar o token a outro lugar). */
export async function puxarEventos(web: { url: string; token: string }, depois: number, limite: number, opcoes: { fetch?: typeof fetch; signal?: AbortSignal; conta?: string } = {}): Promise<RespostaDoPull> {
  registrar(web.token); // qualquer erro daqui para a frente sai sem ele
  const pedir = opcoes.fetch ?? fetch;
  // Com `conta`, o Worker devolve só os eventos dela (um Worker de antes das várias contas ignora o parâmetro: quem chama confere o recipient_id).
  const alvo = `${web.url}/pull?${new URLSearchParams({ after: String(depois), limite: String(limite), ...(opcoes.conta ? { conta: opcoes.conta } : {}) })}`;
  const sinal = opcoes.signal ? AbortSignal.any([opcoes.signal, AbortSignal.timeout(TEMPO_LIMITE_MS)]) : AbortSignal.timeout(TEMPO_LIMITE_MS);
  let r: Response;
  try {
    r = await pedir(alvo, { headers: { authorization: `Bearer ${web.token}`, accept: "application/json" }, redirect: "error", signal: sinal });
  } catch (erro) {
    if (opcoes.signal?.aborted) throw erro;
    const motivo = erro instanceof Error && erro.name === "TimeoutError" ? "demorou mais de 15 segundos" : limpar(erro instanceof Error ? erro.message : String(erro));
    throw new ErroDoWebhook(`Não consegui falar com o webhook com fila (${motivo}). Confira o endereço e a internet. Nada foi marcado como lido.`);
  }
  if (r.status === 401) throw new ErroDoWebhook(`${FRASE_WORKER_RECUSOU_O_TOKEN} Nada foi marcado como lido.`);
  if (r.status === 503) throw new ErroDoWebhook(`${FRASE_WORKER_SEM_TOKEN} Nada foi marcado como lido.`);
  if (r.status === 404) throw new ErroDoWebhook("Esse endereço não tem /pull: o Worker publicado talvez ainda seja o webhook mínimo, sem fila. Publique o da pasta webhook-fila/ (o README dela tem o passo a passo). Nada foi marcado como lido.");
  if (!r.ok) throw new ErroDoWebhook(`O webhook com fila respondeu ${r.status}. Nada foi marcado como lido.`);
  let corpo: unknown;
  try {
    corpo = await r.json();
  } catch {
    throw new ErroDoWebhook("O webhook com fila devolveu algo que não é JSON: confira se o endereço é o do Worker da pasta webhook-fila/. Nada foi marcado como lido.");
  }
  const dados = (typeof corpo === "object" && corpo !== null ? corpo : {}) as Record<string, unknown>;
  if (!Array.isArray(dados.eventos)) throw new ErroDoWebhook("A resposta do webhook com fila não tem a lista `eventos`: confira se o endereço é o do Worker da pasta webhook-fila/. Nada foi marcado como lido.");
  const eventos = dados.eventos.map(lerEvento).filter((e): e is EventoRecebido => e !== null);
  const maior = eventos.reduce((m, e) => Math.max(m, e.id), depois);
  return { eventos, cursor: typeof dados.cursor === "number" && Number.isInteger(dados.cursor) && dados.cursor >= maior ? dados.cursor : maior, temMais: dados.tem_mais === true };
}
