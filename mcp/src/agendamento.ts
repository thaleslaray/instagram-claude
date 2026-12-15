// 0.10.0, etapa C2: agendamento de posts. O conector confere tudo, mostra o formulário, sobe os arquivos do computador e entrega o pedido ao
// Worker (pasta `webhook-fila/`), que guarda o horário em UTC e publica na hora marcada com o computador desligado. Aqui moram:
// - as frases curtas de "como ligar o Worker" (as ferramentas de agendar só funcionam com ele);
// - o horário que o dono diz (`quando`), no fuso do computador;
// - o cliente das rotas `/agendamentos` do Worker (as mesmas do `chamarAdmin`: Bearer + assinatura) e as frases da lista.

import { ehExtensao, ehPlugin } from "./config.ts";
import type { Contexto } from "./contexto.ts";
import { formatarLongaComFuso, lerDataLocal } from "./fuso.ts";
import type { ItemDePublicacao, CorpoDePublicacao } from "./publicacao.ts";
import { chamarAdmin, contasEmTexto, lerEstadoDoWorker, type OpcoesDeAdmin, type WebhookPronto } from "./regras.ts";
import { FRASE_SEM_SENHA_DE_ADMIN, fraseDeConfiguracaoDoWebhook, PASSO_DA_SKILL, type Webhook } from "./webhook-fila.ts";

export { PASSO_DA_SKILL };

/** Até aqui não tem Worker: a frase curta, conforme o que falta. Nunca é uma explicação técnica. */
export function fraseSemWorker(web: Exclude<Webhook, { estado: "ok" }>): string {
  if (web.estado !== "nao_configurado") return fraseDeConfiguracaoDoWebhook(web);
  return `Para agendar, o Worker precisa estar ligado: é ele que publica com o computador desligado. ${PASSO_DA_SKILL}`;
}

/** Falta a senha de administração (agendar, mudar e cancelar escrevem no Worker). */
export const FRASE_SEM_SENHA_DO_WORKER = `${FRASE_SEM_SENHA_DE_ADMIN} Nada foi agendado.`;

export const FRASE_WORKER_SEM_AGENDAMENTO = `O Worker ligado é de antes do agendamento. Publique de novo o Worker da pasta webhook-fila/. ${PASSO_DA_SKILL} Nada foi agendado.`;

/** Para agendar com arquivo do computador (foto ou vídeo), o Uploadcare guarda o arquivo até a hora de publicar. */
export const FRASE_SEM_UPLOADCARE_PARA_AGENDAR = `Para agendar um arquivo do computador, é preciso a chave pública do Uploadcare ${ehPlugin() ? "nas opções do plugin instagram" : "nas configurações da extensão"} (${ehExtensao() ? "etapa 10 da instalação" : ehPlugin() ? "uploadcare_public_key" : "IG_UPLOADCARE_PUBLIC_KEY"}): é lá que o arquivo fica guardado até a hora de publicar. Com endereço https, não precisa. Nada foi agendado.`;

/** Passa o `fetch` e o relógio falsos dos testes (e o sinal) para o cliente do Worker. Em produção `ctx.agora` não existe: vale o relógio de verdade. */
export const opcoesDoWorker = (ctx: Contexto, signal?: AbortSignal): OpcoesDeAdmin => ({ ...(ctx.webhook?.fetch ? { fetch: ctx.webhook.fetch } : {}), ...(ctx.agora ? { agora: ctx.agora } : {}), ...(signal ? { signal } : {}) });

/** O Worker pronto, ou lança a frase curta de como ligar. `escrita` também exige a senha de administração. */
export async function workerParaAgendar(ctx: Contexto, escrita: boolean): Promise<WebhookPronto> {
  const web = ctx.webhook ? await ctx.webhook.resolver() : ({ estado: "nao_configurado" } as const);
  if (web.estado !== "ok") throw new Error(fraseSemWorker(web));
  if (escrita && web.admin === undefined) throw new Error(web.adminProblema ? `${web.adminProblema} Nada foi alterado.` : FRASE_SEM_SENHA_DO_WORKER);
  return web;
}

/** Confere, antes do formulário, que o Worker agenda e tem o token desta conta. Lança a frase curta. */
export async function conferirWorkerDaConta(ctx: Contexto, web: WebhookPronto, contaId: string, opcoes: OpcoesDeAdmin = {}): Promise<void> {
  const estado = await lerEstadoDoWorker(web, opcoes);
  if (estado.agendamento !== true) throw new Error(FRASE_WORKER_SEM_AGENDAMENTO);
  const noWorker = new Set((estado.contas ?? []).map((c) => c.id));
  // Um Worker sem nenhuma conta ainda é o de token único: serve a conta única (o token do segredo responde por ela).
  const unico = noWorker.size === 0 && ctx.contas.contas.length <= 1;
  if (!unico && !noWorker.has(contaId)) {
    throw new Error(`O Worker ainda não tem o token de ${contasEmTexto(ctx, [contaId])}: peça "enviar os tokens ao Worker" (ig_enviar_token_ao_webhook) e agende de novo. Nada foi agendado.`);
  }
  if (!estado.token.presente) throw new Error("O Worker não tem nenhum token do Instagram: peça \"enviar os tokens ao Worker\" (ig_enviar_token_ao_webhook) e agende de novo. Nada foi agendado.");
}

// ---------------------------------------------------------------------------------------------
// O horário

export const MINIMO_DE_ANTECEDENCIA_MS = 5 * 60_000;
export const MAXIMO_DE_ANTECEDENCIA_MS = 365 * 24 * 3_600_000;

/**
 * Lê o `quando` que o Claude mandou em ISO: sem fuso vale o relógio do computador do dono; com fuso (`Z`, `-03:00`) vale o fuso dito.
 * Recusa o que não é data, o que está a menos de 5 minutos e o que passa de um ano. Devolve milissegundos.
 */
export function lerQuando(texto: string, agora: number = Date.now()): number {
  const s = lerDataLocal(texto);
  if (s === null || !/\d{2}:\d{2}/.test(texto)) {
    throw new Error(`Não entendi o horário "${texto.slice(0, 40)}". Mande a data e a hora assim: 2026-12-11T19:00 (vale o relógio do computador). Nada foi agendado.`);
  }
  const ms = s * 1000;
  if (ms < agora + MINIMO_DE_ANTECEDENCIA_MS) {
    throw new Error(ms <= agora ? `${formatarLongaComFuso(ms)} já passou. Escolha um horário no futuro. Nada foi agendado.` : `${formatarLongaComFuso(ms)} é daqui a menos de 5 minutos. Escolha um horário mais à frente (ou publique agora com ig_publicar_*). Nada foi agendado.`);
  }
  if (ms > agora + MAXIMO_DE_ANTECEDENCIA_MS) throw new Error(`${formatarLongaComFuso(ms)} está a mais de um ano daqui; o máximo é um ano. Nada foi agendado.`);
  return ms;
}

// ---------------------------------------------------------------------------------------------
// O pedido que vai ao Worker

/** O corpo de `ig_agendar`: tudo o que `ig_publicar_*` leva, mais o horário. */
export interface CorpoDeAgendamento extends CorpoDePublicacao {
  /** Milissegundos desde 1970 (UTC). */
  quando: number;
  /** O fuso do computador de quem agendou (ex.: "America/Sao_Paulo"). */
  fuso: string;
}

/** O pedido de publicação do Worker: os mesmos campos do corpo, com a mídia já num endereço https (`urls[i]` é o do item `i`). */
export function pedidoParaOWorker(c: CorpoDePublicacao, urls: readonly string[], urlDaCapa?: string): Record<string, unknown> {
  return {
    tipo: c.tipo,
    itens: c.itens.map((i, n) => ({ url: urls[n]!, tipo: i.tipo, ...(i.alt ? { alt: i.alt } : {}) })),
    ...(c.legenda ? { legenda: c.legenda } : {}),
    ...(urlDaCapa ? { capa_url: urlDaCapa } : c.capa_ms !== undefined ? { capa_ms: c.capa_ms } : {}),
    ...(c.tipo === "reels" ? { mostrar_no_feed: c.mostrar_no_feed !== false } : {}),
    ...(c.nome_do_audio ? { nome_do_audio: c.nome_do_audio } : {}),
    ...(c.marcacoes?.length ? { marcacoes: c.marcacoes } : {}),
    ...(c.local_id ? { local_id: c.local_id } : {}),
    ...(c.colaboradores?.length ? { colaboradores: c.colaboradores } : {}),
    ...(c.feito_com_ia ? { feito_com_ia: true } : {}),
    ...(c.complemento ? { complemento: c.complemento } : {}),
  };
}

/** O item é um arquivo do computador (precisa subir para o Uploadcare)? */
export const ehArquivoLocal = (i: ItemDePublicacao): boolean => i.origem === "local";

// ---------------------------------------------------------------------------------------------
// As rotas /agendamentos

export type EstadoDoAgendado = "agendado" | "processando" | "publicado" | "falhou";

export interface AgendadoDoWorker {
  id: string;
  conta: string;
  arroba: string | null;
  tipo: "post" | "carrossel" | "reels" | "story";
  itens: number;
  legenda: string | null;
  /** ISO UTC. */
  quando: string;
  fuso: string;
  estado: EstadoDoAgendado;
  tentativas: number;
  motivo?: string;
  midia_id?: string;
  permalink?: string;
  publicado_em?: string;
  criado_em: string;
}

export async function criarAgendamento(web: WebhookPronto, dados: { conta: string; arroba: string | null; quando: number; fuso: string; pedido: Record<string, unknown> }, opcoes: OpcoesDeAdmin = {}): Promise<AgendadoDoWorker> {
  const r = await chamarAdmin<{ agendamento: AgendadoDoWorker }>(web, { metodo: "POST", caminho: "/agendamentos", corpo: { conta: dados.conta, ...(dados.arroba ? { arroba: dados.arroba } : {}), quando: new Date(dados.quando).toISOString(), fuso: dados.fuso, pedido: dados.pedido } }, opcoes);
  return r.agendamento;
}

export async function listarAgendamentos(web: WebhookPronto, filtro: { estado?: "ativos" | "agendado" | "publicado" | "falhou" } = {}, opcoes: OpcoesDeAdmin = {}): Promise<AgendadoDoWorker[]> {
  const consulta = new URLSearchParams({ limite: "300", ...(filtro.estado ? { estado: filtro.estado } : {}) });
  const r = await chamarAdmin<{ agendamentos: AgendadoDoWorker[] }>(web, { metodo: "GET", caminho: `/agendamentos?${consulta}` }, opcoes);
  return Array.isArray(r.agendamentos) ? r.agendamentos : [];
}

export async function lerAgendamento(web: WebhookPronto, id: string, opcoes: OpcoesDeAdmin = {}): Promise<AgendadoDoWorker> {
  const r = await chamarAdmin<{ agendamento: AgendadoDoWorker }>(web, { metodo: "GET", caminho: `/agendamentos/${id}` }, opcoes);
  return r.agendamento;
}

export async function reagendarNoWorker(web: WebhookPronto, id: string, mudancas: { quando?: number; legenda?: string; fuso?: string }, opcoes: OpcoesDeAdmin = {}): Promise<AgendadoDoWorker> {
  const corpo = { ...(mudancas.quando !== undefined ? { quando: new Date(mudancas.quando).toISOString() } : {}), ...(mudancas.fuso ? { fuso: mudancas.fuso } : {}), ...(mudancas.legenda !== undefined ? { legenda: mudancas.legenda } : {}) };
  const r = await chamarAdmin<{ agendamento: AgendadoDoWorker }>(web, { metodo: "PUT", caminho: `/agendamentos/${id}`, corpo }, opcoes);
  return r.agendamento;
}

export async function cancelarNoWorker(web: WebhookPronto, id: string, opcoes: OpcoesDeAdmin = {}): Promise<void> {
  await chamarAdmin(web, { metodo: "DELETE", caminho: `/agendamentos/${id}` }, opcoes);
}

// ---------------------------------------------------------------------------------------------
// As frases

const MAXIMO_DA_LEGENDA_NA_FRASE = 60;

/** "foto no feed", "carrossel de 5 itens", "Reels" ou "story". */
export function tipoEmTexto(a: Pick<AgendadoDoWorker, "tipo" | "itens">): string {
  if (a.tipo === "carrossel") return `carrossel de ${a.itens} itens`;
  return a.tipo === "post" ? "foto no feed" : a.tipo === "reels" ? "Reels" : "story";
}

/** Com artigo, para frases: "a foto no feed", "o carrossel de 5 itens", "o Reels", "o story". */
export function comArtigo(a: Pick<AgendadoDoWorker, "tipo" | "itens">): string {
  return `${a.tipo === "post" ? "a" : "o"} ${tipoEmTexto(a)}`;
}

/** "agendada" para a foto no feed, "agendado" para o carrossel, o Reels e o story: concorda com o tipo (`comArtigo`). */
export const agendadoComo = (a: Pick<AgendadoDoWorker, "tipo">): string => (a.tipo === "post" ? "agendada" : "agendado");

const curta = (t: string, max: number): string => {
  const limpo = t.replace(/\s+/g, " ").trim();
  return [...limpo].length > max ? `${[...limpo].slice(0, max).join("")}…` : limpo;
};

/** O estado em palavras do dono: "agendado", "publicado", "falhou: motivo". */
export function estadoEmTexto(a: AgendadoDoWorker): string {
  if (a.estado === "publicado") return "publicado";
  if (a.estado === "falhou") return `falhou: ${a.motivo ?? "sem motivo"}`;
  // Já falhou e vai tentar de novo (o Worker tenta 3 vezes): diz quantas vezes e por quê, para o dono não achar que está parado sem motivo.
  const falhas = a.tentativas > 0 ? `falhou na tentativa ${a.tentativas} de 3${a.motivo ? `: ${a.motivo}` : ""}; vai tentar de novo` : "";
  if (a.estado === "processando") return falhas ? `publicando agora (${falhas})` : "publicando agora";
  return falhas ? `agendado (${falhas})` : "agendado";
}

/** Uma linha por agendado: "qui 11/12 às 19:00 (São Paulo) · @loja · carrossel de 5 itens · "Legenda…" · agendado". */
export function fraseDoAgendado(ctx: Contexto, a: AgendadoDoWorker): string {
  const partes = [formatarLongaComFuso(a.quando), contasEmTexto(ctx, [a.conta]), tipoEmTexto(a)];
  if (a.legenda) partes.push(`"${curta(a.legenda, MAXIMO_DA_LEGENDA_NA_FRASE)}"`);
  partes.push(estadoEmTexto(a));
  if (a.estado === "publicado" && a.permalink) partes.push(a.permalink);
  return partes.join(" · ");
}
