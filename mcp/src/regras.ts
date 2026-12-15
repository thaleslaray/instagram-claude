// 0.12.0: as regras de resposta automática do webhook com fila (pasta `webhook-fila/`). O Worker guarda as regras e responde 24 h,
// com o Mac desligado; aqui moram:
// - a conferência da regra ANTES de abrir o formulário (as mesmas regras do Worker, que confere tudo de novo: o dono não pode dizer
//   sim a uma regra que o Worker vai recusar);
// - as linhas que o dono lê no formulário (o gatilho, a mensagem exata, os botões com a URL inteira, as travas);
// - o cliente das rotas de administração do Worker (Bearer + assinatura HMAC com o segredo de administração);
// - o reenvio do token do Instagram ao Worker (`PUT /token`), para depois de uma renovação.
// O token do Instagram e o segredo de administração nunca saem em erro, em log nem em resposta.

import { createHmac } from "node:crypto";
import * as z from "zod/v4";
import {
  BotoesSchema,
  CartaoSchema,
  conferirEnfeites,
  linhasDosEnfeites,
  RespostasRapidasSchema,
  type Botao,
  type ElementoDeCartao,
  type RespostaRapida,
} from "./botoes-e-cartao.ts";
import { CONTA_TOKEN, lerTokensDoCofre, mensagemSemToken } from "./cofre.ts";
import { ehExtensao } from "./config.ts";
import { arrobaOuId, escolherConta, listaDeContas, rotuloDaConta, type ContaDoRegistro } from "./contas.ts";
import type { Contexto } from "./contexto.ts";
import { log as logar } from "./log.ts";
import { formatarLocal } from "./fuso.ts";
import { limpar, registrar } from "./segredos.ts";
import { avisoDeWorkerAtrasado } from "./versao-do-worker.ts";
import { ErroDoWebhook, FRASE_SEM_SENHA_DE_ADMIN, FRASE_WORKER_RECUSOU_A_SENHA, FRASE_WORKER_RECUSOU_O_TOKEN, FRASE_WORKER_SEM_SENHA, FRASE_WORKER_SEM_TOKEN, fraseDeConfiguracaoDoWebhook, type Webhook } from "./webhook-fila.ts";

export const MAXIMO_DO_NOME_DA_REGRA = 80;
export const MAXIMO_DE_PALAVRAS = 20;
export const MAXIMO_DA_PALAVRA = 60;
export const MAXIMO_DO_PAYLOAD_DO_GATILHO = 1_000;
export const MAXIMO_DE_SO_PARA = 50;
export const POR_HORA_PADRAO = 30;
export const POR_HORA_MAXIMO = 200;
export const LIMITE_GLOBAL_PADRAO = 100;
/** Texto simples (e com respostas rápidas): 1.000 bytes em UTF-8. Com botões: 640 caracteres (ver botoes-e-cartao.ts). */
export const MAXIMO_DO_TEXTO_EM_BYTES = 1_000;
const MAXIMO_DO_TEXTO_COM_BOTOES = 640;

export const MAXIMO_DE_POSTS_DO_GATILHO = 50;
export const MAXIMO_DE_RESPOSTAS_PUBLICAS = 5;
/** O comentário do Instagram aceita até 2.200 caracteres. */
export const MAXIMO_DA_RESPOSTA_PUBLICA = 2_200;

export type Gatilho =
  | { tipo: "postback"; payload: string }
  | { tipo: "quick_reply"; payload: string }
  | { tipo: "palavra_chave_dm"; palavras: string[]; modo: "contem" | "igual" }
  /** Comentário num post ou reel: `qualquer` (sem palavras) ou as `palavras`; `posts` é `"todos"` ou a lista de ids de mídia. */
  | { tipo: "palavra_comentario"; palavras: string[]; modo: "contem" | "igual"; qualquer: boolean; posts: "todos" | string[] };

/** A ação de uma regra de DM: a mensagem (ou só marcar). */
export interface AcaoDeDM {
  texto?: string;
  botoes?: Botao[];
  cartao?: ElementoDeCartao[];
  respostas_rapidas?: RespostaRapida[];
  so_marcar?: true;
}

/** A ação de uma regra de comentário: a mensagem no privado e/ou de 1 a 5 respostas públicas (uma é sorteada a cada vez). */
export interface AcaoDeComentario {
  privado?: AcaoDeDM;
  publico?: string[];
}

export type AcaoDaRegra = AcaoDeDM | AcaoDeComentario;

export const ehAcaoDeComentario = (a: AcaoDaRegra): a is AcaoDeComentario => "privado" in a || "publico" in a;
/** A regra só marca o evento (não responde nada)? Só regra de DM faz isso. */
export const soMarca = (a: AcaoDaRegra): boolean => !ehAcaoDeComentario(a) && a.so_marcar === true;

export interface TravasDaRegra {
  uma_vez_por_pessoa: boolean;
  por_hora: number;
  ate: string | null;
  so_para: string[] | null;
}

export interface DadosDaRegra {
  nome: string;
  ligada: boolean;
  gatilho: Gatilho;
  acao: AcaoDaRegra;
  travas: TravasDaRegra;
}

export interface RegraDoWorker extends DadosDaRegra {
  id: string;
  criada_em: string;
  disparos: number;
  /** Os IDs das contas para as quais a regra dispara. Ausente numa regra de antes das várias contas (vale para qualquer conta até o Worker receber os tokens). */
  contas?: string[];
}

// ---------------------------------------------------------------------------------------------
// Os esquemas das ferramentas (só a forma; as regras e as frases estão nas funções abaixo)

export const GatilhoSchema = z.looseObject({
  tipo: z.string().describe('"postback" (toque em ice breaker ou item de menu), "quick_reply" (toque em resposta rápida), "palavra_chave_dm" (palavras na DM) ou "palavra_comentario" (palavras num comentário de post ou reel)'),
  payload: z.string().optional().describe("Só em postback e quick_reply: o payload exato que o toque manda (o mesmo que você pôs no ice breaker, no menu ou na resposta rápida)"),
  palavras: z.array(z.string()).optional().describe(`Só em palavra_chave_dm e palavra_comentario: de 1 a ${MAXIMO_DE_PALAVRAS} palavras ou frases. Casa sem acento e sem maiúsculas, palavra inteira`),
  modo: z.string().optional().describe('Só em palavra_chave_dm e palavra_comentario: "contem" (padrão: a palavra aparece no texto) ou "igual" (o texto é só a palavra)'),
  qualquer: z.boolean().optional().describe("Só em palavra_comentario: true dispara com QUALQUER comentário (sem `palavras`)"),
  posts: z.union([z.literal("todos"), z.array(z.string())]).optional().describe(`Só em palavra_comentario: "todos" (padrão) ou a lista de ids dos posts e reels (até ${MAXIMO_DE_POSTS_DO_GATILHO}; ig_listar_midias mostra os ids)`),
});

const AcaoDoPrivadoSchema = z.looseObject({
  texto: z.string().optional().describe(`O texto exato da DM (até ${MAXIMO_DO_TEXTO_EM_BYTES} bytes; com botões, até ${MAXIMO_DO_TEXTO_COM_BOTOES} caracteres). Sem {nome} nem {usuario}. Não vale com cartao`),
  botoes: BotoesSchema.optional().describe("Opcional: de 1 a 3 botões com link, [{titulo, url}] (URL https)"),
  cartao: CartaoSchema.optional().describe("Opcional: um cartão (ou até 10) no lugar do texto"),
  respostas_rapidas: RespostasRapidasSchema.optional().describe("Opcional: de 1 a 13 respostas rápidas junto do texto"),
});

export const AcaoSchema = z.looseObject({
  texto: z.string().optional().describe(`O texto exato que vai na DM (até ${MAXIMO_DO_TEXTO_EM_BYTES} bytes; com botões, até ${MAXIMO_DO_TEXTO_COM_BOTOES} caracteres). Sem {nome}: o Worker não sabe o nome de quem escreveu. Não vale com cartao`),
  botoes: BotoesSchema.optional().describe("Opcional: de 1 a 3 botões com link, [{titulo, url}] (URL https)"),
  cartao: CartaoSchema.optional().describe("Opcional: um cartão (ou até 10, num carrossel) no lugar do texto"),
  respostas_rapidas: RespostasRapidasSchema.optional().describe("Opcional: de 1 a 13 respostas rápidas junto do texto, [{titulo, payload?}]"),
  so_marcar: z.boolean().optional().describe("true: a regra NÃO responde; só marca o evento para o Claude olhar (aparece com para_o_claude em ig_eventos_recebidos). Sem texto, botões, cartão nem respostas rápidas"),
  privado: AcaoDoPrivadoSchema.optional().describe("Só em gatilho de comentário: a DM que vai no privado a quem comentou (`texto` e, se quiser, `botoes`, `cartao` ou `respostas_rapidas`, como na DM)"),
  publico: z.array(z.string()).optional().describe(`Só em gatilho de comentário: de 1 a ${MAXIMO_DE_RESPOSTAS_PUBLICAS} textos de resposta pública (até ${MAXIMO_DA_RESPOSTA_PUBLICA} caracteres). O Worker sorteia um a cada vez; {usuario} vira o @ de quem comentou (uma vez por texto)`),
});

export const TravasSchema = z.looseObject({
  uma_vez_por_pessoa: z.boolean().optional().describe("Padrão false: responde toda vez. true: responde uma vez só a cada pessoa"),
  por_hora: z.number().optional().describe(`Quantas respostas por hora, no máximo, nesta regra (1 a ${POR_HORA_MAXIMO}, padrão ${POR_HORA_PADRAO})`),
  ate: z.string().nullable().optional().describe("Validade, com data, hora e fuso (2026-12-31T23:59:00-03:00); depois dela a regra não dispara. null tira a validade"),
  so_para: z.array(z.string()).nullable().optional().describe("Modo teste: só estes IGSIDs (de quem escreveu para a conta) recebem a resposta. null ou lista vazia tira"),
});

export const RegraIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "O id da regra tem só letras, números, hífen e sublinhado").describe("O id da regra (ig_listar_regras mostra)");

// ---------------------------------------------------------------------------------------------
// Conferência da regra (as mesmas regras do Worker)

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const letras = (t: string): number => [...t].length;
const bytes = (t: string): number => Buffer.byteLength(t, "utf8");
const crases = (ks: string[]): string => ks.map((k) => `\`${k}\``).join(", ");

/** Minúsculas, sem acento, o que não é letra nem número vira espaço (igual ao do Worker). */
export function normalizarTexto(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function conferirGatilho(bruto: unknown): Gatilho {
  if (!ehObjeto(bruto)) throw new Error("Gatilho: mande um objeto com `tipo` (`postback`, `quick_reply`, `palavra_chave_dm` ou `palavra_comentario`).");
  const tipo = bruto.tipo;
  if (tipo === "postback" || tipo === "quick_reply") {
    const extra = Object.keys(bruto).filter((k) => k !== "tipo" && k !== "payload");
    if (extra.length > 0) throw new Error(`Gatilho ${tipo}: só tem \`tipo\` e \`payload\` (veio ${crases(extra)}).`);
    if (typeof bruto.payload !== "string" || bruto.payload === "") throw new Error(`Gatilho ${tipo}: falta o \`payload\` exato que o toque manda.`);
    if (letras(bruto.payload) > MAXIMO_DO_PAYLOAD_DO_GATILHO) throw new Error(`Gatilho ${tipo}: o \`payload\` tem ${letras(bruto.payload)} caracteres; o máximo é ${MAXIMO_DO_PAYLOAD_DO_GATILHO}.`);
    return { tipo, payload: bruto.payload };
  }
  if (tipo === "palavra_chave_dm") {
    const extra = Object.keys(bruto).filter((k) => !["tipo", "palavras", "modo"].includes(k));
    if (extra.length > 0) throw new Error(`Gatilho palavra_chave_dm: só tem \`tipo\`, \`palavras\` e \`modo\` (veio ${crases(extra)}).`);
    return { tipo, palavras: conferirPalavras(bruto.palavras, tipo), modo: conferirModo(bruto.modo, tipo) };
  }
  if (tipo === "palavra_comentario") {
    const extra = Object.keys(bruto).filter((k) => !["tipo", "palavras", "modo", "qualquer", "posts"].includes(k));
    if (extra.length > 0) throw new Error(`Gatilho palavra_comentario: só tem \`tipo\`, \`palavras\`, \`modo\`, \`qualquer\` e \`posts\` (veio ${crases(extra)}).`);
    if (bruto.qualquer !== undefined && bruto.qualquer !== null && typeof bruto.qualquer !== "boolean") throw new Error("Gatilho palavra_comentario: `qualquer` é verdadeiro ou falso.");
    const posts = conferirPosts(bruto.posts);
    if (bruto.qualquer === true) {
      if (bruto.palavras !== undefined && bruto.palavras !== null) throw new Error("Gatilho palavra_comentario: com `qualquer: true` não há palavras (qualquer comentário dispara). Tire as `palavras` ou tire o `qualquer`.");
      if (bruto.modo !== undefined && bruto.modo !== null) throw new Error("Gatilho palavra_comentario: `modo` só vale com `palavras`.");
      return { tipo, palavras: [], modo: "contem", qualquer: true, posts };
    }
    if (bruto.palavras === undefined || bruto.palavras === null) throw new Error("Gatilho palavra_comentario: mande as `palavras` (de 1 a 20) ou `qualquer: true`.");
    return { tipo, palavras: conferirPalavras(bruto.palavras, tipo), modo: conferirModo(bruto.modo, tipo), qualquer: false, posts };
  }
  throw new Error("Gatilho: `tipo` precisa ser `postback`, `quick_reply`, `palavra_chave_dm` ou `palavra_comentario`.");
}

function conferirPalavras(bruto: unknown, tipo: string): string[] {
  if (!Array.isArray(bruto) || bruto.length === 0) throw new Error(`Gatilho ${tipo}: mande uma lista de 1 a ${MAXIMO_DE_PALAVRAS} palavras.`);
  if (bruto.length > MAXIMO_DE_PALAVRAS) throw new Error(`Gatilho ${tipo}: ${bruto.length} palavras; o máximo é ${MAXIMO_DE_PALAVRAS}.`);
  const vistas = new Set<string>();
  const palavras: string[] = [];
  for (const [i, p] of bruto.entries()) {
    if (typeof p !== "string" || normalizarTexto(p) === "") throw new Error(`Gatilho ${tipo}: a palavra ${i + 1} está vazia (precisa ter letra ou número).`);
    const limpa = p.trim();
    if (letras(limpa) > MAXIMO_DA_PALAVRA) throw new Error(`Gatilho ${tipo}: a palavra ${i + 1} tem ${letras(limpa)} caracteres; o máximo é ${MAXIMO_DA_PALAVRA}.`);
    const chave = normalizarTexto(limpa);
    if (vistas.has(chave)) throw new Error(`Gatilho ${tipo}: "${limpa}" aparece duas vezes (sem acento e sem maiúsculas é a mesma palavra).`);
    vistas.add(chave);
    palavras.push(limpa);
  }
  return palavras;
}

function conferirModo(bruto: unknown, tipo: string): "contem" | "igual" {
  const modo = bruto ?? "contem";
  if (modo !== "contem" && modo !== "igual") throw new Error(`Gatilho ${tipo}: \`modo\` é \`contem\` (a palavra aparece no texto) ou \`igual\` (o texto é só a palavra).`);
  return modo;
}

/** `posts`: `"todos"` (padrão) ou a lista de ids dos posts e reels. */
function conferirPosts(bruto: unknown): "todos" | string[] {
  if (bruto === undefined || bruto === null || bruto === "todos") return "todos";
  if (!Array.isArray(bruto) || bruto.length === 0) throw new Error('Gatilho palavra_comentario: `posts` é "todos" ou uma lista com os ids dos posts (ig_listar_midias mostra).');
  if (bruto.length > MAXIMO_DE_POSTS_DO_GATILHO) throw new Error(`Gatilho palavra_comentario: ${bruto.length} posts; o máximo é ${MAXIMO_DE_POSTS_DO_GATILHO}.`);
  const lista: string[] = [];
  for (const id of bruto) {
    if (typeof id !== "string" || !/^\d{5,30}$/.test(id)) throw new Error("Gatilho palavra_comentario: cada post de `posts` é o id numérico da mídia (só dígitos).");
    if (!lista.includes(id)) lista.push(id);
  }
  return lista;
}

function conferirAcaoDeDM(bruta: unknown): AcaoDeDM {
  if (!ehObjeto(bruta)) throw new Error("Ação: mande um objeto com `texto` (e, se quiser, `botoes`, `cartao` ou `respostas_rapidas`) ou `so_marcar: true`.");
  const extra = Object.keys(bruta).filter((k) => !["texto", "botoes", "cartao", "respostas_rapidas", "so_marcar"].includes(k));
  if (extra.length > 0) throw new Error(`Ação: campo desconhecido (${crases(extra)}). A ação tem \`texto\`, \`botoes\`, \`cartao\`, \`respostas_rapidas\` ou \`so_marcar\`.`);
  const marcar = bruta.so_marcar;
  if (marcar !== undefined && marcar !== null && typeof marcar !== "boolean") throw new Error("Ação: `so_marcar` é verdadeiro ou falso.");
  const enfeites = conferirEnfeites({ botoes: bruta.botoes, cartao: bruta.cartao, respostas_rapidas: bruta.respostas_rapidas });
  const temTexto = bruta.texto !== undefined && bruta.texto !== null;
  if (marcar === true) {
    if (temTexto || enfeites.botoes || enfeites.cartao || enfeites.respostas_rapidas) throw new Error("Ação: com `so_marcar` a regra não responde: tire o texto, os botões, o cartão e as respostas rápidas.");
    return { so_marcar: true };
  }
  if (enfeites.cartao) {
    if (temTexto) throw new Error("Ação: o cartão não tem texto de mensagem: tire o `texto` (ou troque o cartão por botões).");
    return { cartao: enfeites.cartao };
  }
  if (typeof bruta.texto !== "string" || bruta.texto.trim() === "") throw new Error("Ação: falta o `texto` da mensagem.");
  const texto = bruta.texto;
  if (/\{(nome|usuario)\}/i.test(texto)) throw new Error("Ação: {nome} e {usuario} não funcionam nas regras do webhook (o Worker não sabe o nome de quem escreveu). Tire o marcador do texto.");
  if (enfeites.botoes) {
    if (letras(texto) > MAXIMO_DO_TEXTO_COM_BOTOES) throw new Error(`Ação: o texto com botões tem ${letras(texto)} caracteres; o limite do Instagram é ${MAXIMO_DO_TEXTO_COM_BOTOES}.`);
  } else if (bytes(texto) > MAXIMO_DO_TEXTO_EM_BYTES) {
    throw new Error(`Ação: o texto tem ${bytes(texto)} bytes; o limite do Instagram é ${MAXIMO_DO_TEXTO_EM_BYTES}.`);
  }
  return { texto, ...(enfeites.botoes ? { botoes: enfeites.botoes } : {}), ...(enfeites.respostas_rapidas ? { respostas_rapidas: enfeites.respostas_rapidas } : {}) };
}

/** A ação de uma regra de comentário: `privado` (como a DM, sem marcar) e/ou `publico` (de 1 a 5 respostas). */
function conferirAcaoDeComentario(bruta: unknown): AcaoDeComentario {
  const exemplo = "mande `publico` (de 1 a 5 textos de resposta pública) e/ou `privado` (a mensagem no privado, com `texto` e, se quiser, `botoes`, `cartao` ou `respostas_rapidas`).";
  if (!ehObjeto(bruta)) throw new Error(`Ação: ${exemplo}`);
  const extra = Object.keys(bruta).filter((k) => !["privado", "publico"].includes(k));
  if (extra.length > 0) {
    if (extra.every((k) => ["texto", "botoes", "cartao", "respostas_rapidas", "so_marcar"].includes(k))) throw new Error("Gatilho palavra_comentario: a ação tem `privado` (a mensagem no privado) e/ou `publico` (as respostas públicas), não `texto`.");
    throw new Error(`Ação do comentário: campo desconhecido (${crases(extra)}). A ação tem \`privado\` e/ou \`publico\`.`);
  }
  const temPrivado = bruta.privado !== undefined && bruta.privado !== null;
  const temPublico = bruta.publico !== undefined && bruta.publico !== null;
  if (!temPrivado && !temPublico) throw new Error(`Ação: ${exemplo}`);
  const saida: AcaoDeComentario = {};
  if (temPrivado) {
    if (ehObjeto(bruta.privado) && bruta.privado.so_marcar !== undefined) throw new Error("Ação, `privado`: `so_marcar` não existe para comentário. Mande o `texto` da mensagem.");
    try {
      saida.privado = conferirAcaoDeDM(bruta.privado);
    } catch (erro) {
      throw new Error((erro instanceof Error ? erro.message : String(erro)).replace(/^Ação:/, "Ação, `privado`:"));
    }
  }
  if (temPublico) {
    const lista = bruta.publico;
    if (!Array.isArray(lista) || lista.length === 0) throw new Error(`Ação, \`publico\`: mande uma lista de 1 a ${MAXIMO_DE_RESPOSTAS_PUBLICAS} textos de resposta pública.`);
    if (lista.length > MAXIMO_DE_RESPOSTAS_PUBLICAS) throw new Error(`Ação, \`publico\`: ${lista.length} textos; o máximo é ${MAXIMO_DE_RESPOSTAS_PUBLICAS}.`);
    saida.publico = lista.map((t, i) => {
      const onde = `Ação, resposta pública ${i + 1}`;
      if (typeof t !== "string" || t.trim() === "") throw new Error(`${onde}: o texto está vazio.`);
      if (letras(t) > MAXIMO_DA_RESPOSTA_PUBLICA) throw new Error(`${onde}: o texto tem ${letras(t)} caracteres; o comentário aceita no máximo ${MAXIMO_DA_RESPOSTA_PUBLICA}.`);
      if (/\{nome\}/i.test(t)) throw new Error(`${onde}: {nome} não funciona aqui. Use {usuario}, que vira o @ de quem comentou.`);
      if ((t.match(/\{usuario\}/gi) ?? []).length > 1) throw new Error(`${onde}: {usuario} só pode aparecer uma vez.`);
      return t;
    });
  }
  return saida;
}

/** A ação certa para o gatilho: comentário tem `privado`/`publico`; os outros, a mensagem de DM (ou `so_marcar`). */
function conferirAcao(gatilho: Gatilho, bruta: unknown): AcaoDaRegra {
  if (gatilho.tipo === "palavra_comentario") return conferirAcaoDeComentario(bruta);
  if (ehObjeto(bruta) && ("privado" in bruta || "publico" in bruta)) throw new Error("`privado` e `publico` são da regra de comentário (gatilho palavra_comentario). Na regra de DM a ação é o `texto`.");
  return conferirAcaoDeDM(bruta);
}

/** Depois da edição, gatilho e ação precisam combinar (a ação de comentário só com o gatilho de comentário). */
function conferirPar(gatilho: Gatilho, acao: AcaoDaRegra): void {
  const deComentario = gatilho.tipo === "palavra_comentario";
  if (deComentario !== ehAcaoDeComentario(acao)) throw new Error(deComentario ? "O gatilho agora é de comentário: mande também a `acao` com `privado` e/ou `publico`." : "O gatilho agora é de DM: mande também a `acao` com o `texto` da mensagem.");
}

const ISO_COM_FUSO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function conferirTravas(bruto: unknown, agora: number, base?: TravasDaRegra): TravasDaRegra {
  if (bruto !== undefined && bruto !== null && !ehObjeto(bruto)) throw new Error("Travas: mande um objeto com `uma_vez_por_pessoa`, `por_hora`, `ate` e `so_para`.");
  const t = (bruto ?? {}) as Record<string, unknown>;
  const extra = Object.keys(t).filter((k) => !["uma_vez_por_pessoa", "por_hora", "ate", "so_para"].includes(k));
  if (extra.length > 0) throw new Error(`Travas: campo desconhecido (${crases(extra)}). As travas são \`uma_vez_por_pessoa\`, \`por_hora\`, \`ate\` e \`so_para\`.`);
  const padrao: TravasDaRegra = base ?? { uma_vez_por_pessoa: false, por_hora: POR_HORA_PADRAO, ate: null, so_para: null };
  let uma = padrao.uma_vez_por_pessoa;
  if (t.uma_vez_por_pessoa !== undefined && t.uma_vez_por_pessoa !== null) {
    if (typeof t.uma_vez_por_pessoa !== "boolean") throw new Error("Travas: `uma_vez_por_pessoa` é verdadeiro ou falso.");
    uma = t.uma_vez_por_pessoa;
  }
  let porHora = padrao.por_hora;
  if (t.por_hora !== undefined && t.por_hora !== null) {
    if (typeof t.por_hora !== "number" || !Number.isInteger(t.por_hora) || t.por_hora < 1 || t.por_hora > POR_HORA_MAXIMO) throw new Error(`Travas: \`por_hora\` é um número inteiro de 1 a ${POR_HORA_MAXIMO}.`);
    porHora = t.por_hora;
  }
  let ate = padrao.ate;
  if ("ate" in t) {
    if (t.ate === null || t.ate === undefined) ate = null;
    else {
      if (typeof t.ate !== "string" || !ISO_COM_FUSO.test(t.ate) || Number.isNaN(Date.parse(t.ate))) throw new Error("Travas: `ate` é a data e hora de validade com fuso, como 2026-12-31T23:59:00-03:00.");
      if (Date.parse(t.ate) <= agora) throw new Error("Travas: `ate` já passou: a regra nasceria vencida.");
      ate = new Date(Date.parse(t.ate)).toISOString();
    }
  }
  let soPara = padrao.so_para;
  if ("so_para" in t) {
    if (t.so_para === null || t.so_para === undefined) soPara = null;
    else {
      if (!Array.isArray(t.so_para)) throw new Error("Travas: `so_para` é uma lista de IGSIDs (só dígitos).");
      if (t.so_para.length > MAXIMO_DE_SO_PARA) throw new Error(`Travas: \`so_para\` tem ${t.so_para.length} pessoas; o máximo é ${MAXIMO_DE_SO_PARA}.`);
      const lista: string[] = [];
      for (const id of t.so_para) {
        if (typeof id !== "string" || !/^\d{5,30}$/.test(id)) throw new Error("Travas: cada pessoa de `so_para` é um IGSID só com dígitos, de 5 a 30.");
        if (!lista.includes(id)) lista.push(id);
      }
      soPara = lista.length > 0 ? lista : null;
    }
  }
  return { uma_vez_por_pessoa: uma, por_hora: porHora, ate, so_para: soPara };
}

function conferirNome(bruto: unknown): string {
  if (typeof bruto !== "string" || bruto.trim() === "") throw new Error("Falta o `nome` da regra.");
  const nome = bruto.trim();
  if (letras(nome) > MAXIMO_DO_NOME_DA_REGRA) throw new Error(`O nome tem ${letras(nome)} caracteres; o máximo é ${MAXIMO_DO_NOME_DA_REGRA}.`);
  return nome;
}

/** A regra nova, limpa e com os padrões. Lança a frase em português. */
export function conferirRegra(entrada: { nome: unknown; ligada?: unknown; gatilho: unknown; acao: unknown; travas?: unknown }, agora: number = Date.now()): DadosDaRegra {
  if (entrada.ligada !== undefined && entrada.ligada !== null && typeof entrada.ligada !== "boolean") throw new Error("`ligada` é verdadeiro ou falso.");
  const gatilho = conferirGatilho(entrada.gatilho);
  return {
    nome: conferirNome(entrada.nome),
    ligada: entrada.ligada === false ? false : true,
    gatilho,
    acao: conferirAcao(gatilho, entrada.acao),
    travas: conferirTravas(entrada.travas, agora),
  };
}

/** O que muda numa edição: só os campos que vieram, já limpos. Nas travas vão só as chaves que o dono mandou (o Worker junta às de antes). */
export interface MudancasDaRegra extends Partial<Omit<DadosDaRegra, "travas">> {
  travas?: Partial<TravasDaRegra>;
  /** Troca as contas da regra (IDs). Só vai ao Worker quando o dono mudou as contas. */
  contas?: string[];
}

/** Confere a edição e devolve o que enviar e como a regra fica. Lança a frase em português. */
export function conferirEdicao(atual: DadosDaRegra, entrada: { nome?: unknown; ligada?: unknown; gatilho?: unknown; acao?: unknown; travas?: unknown }, agora: number = Date.now()): { mudancas: MudancasDaRegra; depois: DadosDaRegra } {
  const mudancas: MudancasDaRegra = {};
  if (entrada.nome !== undefined) mudancas.nome = conferirNome(entrada.nome);
  if (entrada.ligada !== undefined) {
    if (typeof entrada.ligada !== "boolean") throw new Error("`ligada` é verdadeiro ou falso.");
    mudancas.ligada = entrada.ligada;
  }
  if (entrada.gatilho !== undefined) mudancas.gatilho = conferirGatilho(entrada.gatilho);
  if (entrada.acao !== undefined) mudancas.acao = conferirAcao(mudancas.gatilho ?? atual.gatilho, entrada.acao);
  let travas = atual.travas;
  if (entrada.travas !== undefined) {
    travas = conferirTravas(entrada.travas, agora, atual.travas);
    // Só as chaves que vieram: um `ate` antigo e já vencido não pode barrar a mudança de outra trava.
    const dadas = ehObjeto(entrada.travas) ? Object.keys(entrada.travas) : [];
    mudancas.travas = Object.fromEntries(Object.entries(travas).filter(([k]) => dadas.includes(k))) as Partial<TravasDaRegra>;
  }
  if (Object.keys(mudancas).length === 0) throw new Error("Nada para mudar: mande ao menos um campo (`nome`, `ligada`, `gatilho`, `acao` ou `travas`).");
  const { travas: _t, ...resto } = mudancas;
  const depois: DadosDaRegra = { nome: atual.nome, ligada: atual.ligada, gatilho: atual.gatilho, acao: atual.acao, ...resto, travas };
  conferirPar(depois.gatilho, depois.acao);
  return { mudancas, depois };
}

// ---------------------------------------------------------------------------------------------
// O que o dono lê (formulário e listas)

const entreAspas = (t: string): string => `"${t}"`;

/** O gatilho em uma frase. */
export function fraseDoGatilho(g: Gatilho): string {
  if (g.tipo === "postback") return `alguém toca num ice breaker ou item de menu com o payload ${entreAspas(g.payload)}`;
  if (g.tipo === "quick_reply") return `alguém toca numa resposta rápida com o payload ${entreAspas(g.payload)}`;
  const lista = g.palavras.map(entreAspas).join(", ");
  if (g.tipo === "palavra_comentario") {
    const onde = g.posts === "todos" ? "em todos os posts e reels" : `em ${g.posts.length === 1 ? "1 post" : `${g.posts.length} posts`} escolhido${g.posts.length === 1 ? "" : "s"}`;
    if (g.qualquer) return `alguém comenta qualquer coisa ${onde}`;
    return g.modo === "igual" ? `alguém comenta só ${lista} ${onde} (sem acento e sem maiúsculas)` : `alguém comenta ${g.palavras.length === 1 ? "a palavra" : "uma destas palavras"} ${lista} ${onde} (palavra inteira, sem acento e sem maiúsculas)`;
  }
  return g.modo === "igual" ? `alguém manda uma DM que é só ${lista} (sem acento e sem maiúsculas)` : `alguém manda uma DM com ${g.palavras.length === 1 ? "a palavra" : "uma destas palavras"} ${lista} (palavra inteira, sem acento e sem maiúsculas)`;
}

const REGUA = "─────";

function linhasDaMensagem(a: AcaoDeDM, abertura: { texto: string; cartao: string }): string[] {
  const enfeites = linhasDosEnfeites({ ...(a.botoes ? { botoes: a.botoes } : {}), ...(a.cartao ? { cartao: a.cartao } : {}), ...(a.respostas_rapidas ? { respostas_rapidas: a.respostas_rapidas } : {}) });
  if (a.cartao) return [abertura.cartao, ...enfeites.slice(1)];
  return [abertura.texto, REGUA, a.texto ?? "", REGUA, ...enfeites];
}

/** A ação: a mensagem exata e os botões com a URL inteira, ou a marca. Regra de comentário: a resposta pública (todas as variações) e a DM no privado. */
export function linhasDaAcao(a: AcaoDaRegra): string[] {
  if (ehAcaoDeComentario(a)) {
    return [
      ...(a.publico ? ["Responde em público (a cada vez, uma destas, sorteada; {usuario} vira o @ de quem comentou):", ...a.publico.map((t) => `- ${entreAspas(t)}`)] : []),
      ...(a.privado ? [...(a.publico ? [""] : []), ...linhasDaMensagem(a.privado, { texto: "Manda no privado, exatamente:", cartao: "Manda no privado um cartão:" })] : []),
    ];
  }
  if (a.so_marcar) return ["Não responde: só marca a conversa para o Claude olhar."];
  return linhasDaMensagem(a, { texto: "Responde com esta mensagem, exatamente:", cartao: "Responde com um cartão:" });
}

export function linhasDasTravas(t: TravasDaRegra): string[] {
  return [
    ...(t.uma_vez_por_pessoa ? ["Uma resposta por pessoa."] : []),
    `No máximo ${t.por_hora} por hora nesta regra (e ${LIMITE_GLOBAL_PADRAO} por hora no total, por padrão).`,
    ...(t.ate ? [`Vale até ${formatarLocal(t.ate)}.`] : []),
    ...(t.so_para ? [`Modo teste: só ${t.so_para.length === 1 ? "1 pessoa recebe" : `${t.so_para.length} pessoas recebem`}.`] : []),
  ];
}

/** As travas da Meta para o privado, em uma linha. */
export const LINHA_DAS_TRAVAS_DA_META = "Regras da Meta: no privado, uma resposta por comentário, até 7 dias depois dele e até 750 por hora na conta.";

/** Os ids dos posts de um gatilho de comentário, para o dono conferir. */
const linhaDosPosts = (g: Gatilho): string[] => (g.tipo === "palavra_comentario" && g.posts !== "todos" ? [`Posts: ${g.posts.join(", ")}.`] : []);

/** O corpo do formulário de uma regra: quando, o que responde, as travas. Regra que só marca não responde: sem as travas de resposta (uma por pessoa, por hora). */
export function blocosDaRegra(r: DadosDaRegra): string[][] {
  const quando = [`Quando ${fraseDoGatilho(r.gatilho)}:`, ...linhaDosPosts(r.gatilho)];
  if (ehAcaoDeComentario(r.acao)) {
    return [quando, linhasDaAcao(r.acao), ["Travas:", ...[...(r.acao.privado ? [LINHA_DAS_TRAVAS_DA_META] : []), ...linhasDasTravas(r.travas)].map((l) => `- ${l}`)]];
  }
  if (!r.acao.so_marcar) return [quando, linhasDaAcao(r.acao), ["Travas:", ...linhasDasTravas(r.travas).map((l) => `- ${l}`)]];
  const limites = [...(r.travas.ate ? [`Vale até ${formatarLocal(r.travas.ate)}.`] : []), ...(r.travas.so_para ? [`Modo teste: só ${r.travas.so_para.length === 1 ? "1 pessoa conta" : `${r.travas.so_para.length} pessoas contam`}.`] : [])];
  return [quando, linhasDaAcao(r.acao), ...(limites.length > 0 ? [["Limites:", ...limites.map((l) => `- ${l}`)]] : [])];
}

/** O que a regra faz quando dispara, em uma palavra para frases: "responde" ou "marca o evento". */
export const verboDaRegra = (a: AcaoDaRegra): string => (soMarca(a) ? "marca o evento" : "responde");

/** A regra em uma frase só, para as listas: quando dispara e o que faz. */
export function resumoDaRegra(r: { gatilho: Gatilho; acao: AcaoDaRegra }): string {
  const faz = ehAcaoDeComentario(r.acao)
    ? [r.acao.publico ? `responde em público (${r.acao.publico.length === 1 ? "1 texto" : `${r.acao.publico.length} variações`})` : null, r.acao.privado ? `manda no privado ${r.acao.privado.cartao ? "um cartão" : entreAspas(corte(r.acao.privado.texto ?? "", 60))}${r.acao.privado.botoes ? ` com ${r.acao.privado.botoes.length === 1 ? "1 botão" : `${r.acao.privado.botoes.length} botões`}` : ""}` : null].filter((x) => x !== null).join(" e ")
    : soMarca(r.acao)
      ? "só marca o evento para o Claude olhar"
      : `responde ${r.acao.cartao ? "com um cartão" : entreAspas(corte(r.acao.texto ?? "", 60))}`;
  return `Quando ${fraseDoGatilho(r.gatilho)}: ${faz}.`;
}

const corte = (t: string, max: number): string => (letras(t) > max ? `${[...t].slice(0, max - 1).join("")}…` : t);

// ---------------------------------------------------------------------------------------------
// O histórico de disparos, em português

/** Por que uma regra que casou não respondeu (o `codigo` de um disparo `pulado`). */
const MOTIVOS_DO_PULO: Readonly<Record<string, string>> = {
  assistente_da_meta: "atendimento do assistente da Meta",
  ja_respondido: "já respondido",
  limite_da_regra: "limite por hora da regra",
  limite_da_conta: "limite por hora da conta",
  limite_privadas: "limite de 750/h",
  comentario_de_resposta: "comentário de resposta",
  comentario_velho: "comentário com mais de 7 dias",
  comentario_ja_respondido: "comentário já respondido",
};

export const motivoDoPulo = (codigo: string | null): string => (codigo !== null && MOTIVOS_DO_PULO[codigo] ? MOTIVOS_DO_PULO[codigo]! : (codigo ?? "sem motivo"));

/** O código de um erro (da Meta, de rede ou do Worker) em uma frase. */
export function fraseDoCodigo(codigo: string): string {
  if (codigo === "sem_token") return "o Worker está sem o token desta conta";
  if (codigo === "rede") return "falha de rede";
  if (codigo === "tempo") return "a Meta demorou demais";
  if (codigo === "190") return "o token da conta venceu";
  // 100/2534037: a conversa é do assistente de IA da Meta (Meta Business Agent) e o envio veio sem etiqueta.
  if (codigo === "100/2534037" || codigo === "2534037") return "a conta usa o assistente de IA da Meta, que bloqueia respostas de outros apps nesta conversa";
  if (codigo.startsWith("http_")) return `a Meta respondeu ${codigo.slice(5)}`;
  return `a Meta recusou (código ${codigo})`;
}

/** O último problema do Worker (`sem_token`, `erro_da_meta:100/2534037`, `erro_da_meta:privado:190,publico:rede`) em uma frase. */
export function fraseDoProblema(motivo: string): string {
  if (motivo === "sem_token") return fraseDoCodigo(motivo);
  if (!motivo.startsWith("erro_da_meta:")) return motivo;
  return motivo
    .slice("erro_da_meta:".length)
    .split(",")
    .filter((x) => x !== "")
    .map((x) => {
      const m = /^(privado|publico):(.*)$/.exec(x);
      return m ? `erro ${m[1] === "privado" ? "no privado" : "em público"}: ${fraseDoCodigo(m[2]!)}` : `erro: ${fraseDoCodigo(x)}`;
    })
    .join("; ");
}

export interface DisparoDoWorker {
  id: number;
  regra_id: string;
  regra_nome: string;
  conta?: string | null;
  pessoa: string;
  quando: string;
  resultado: "pendente" | "ok" | "erro" | "marcado" | "pulado";
  codigo: string | null;
  usuario?: string;
  comentario_id?: string;
  privado?: "pendente" | "ok" | "erro";
  publico?: "pendente" | "ok" | "erro";
}

/** O disparo em uma frase: "respondeu @maria no privado e em público", "pulou: já respondido", "erro: ...". */
export function fraseDoDisparo(d: DisparoDoWorker): string {
  const quem = d.usuario ? `@${d.usuario}` : null;
  if (d.resultado === "pulado") return `pulado: ${motivoDoPulo(d.codigo)}`;
  if (d.resultado === "marcado") return "marcou para o Claude olhar";
  if (d.resultado === "pendente") return "enviando";
  if (d.privado !== undefined || d.publico !== undefined) {
    const canais = [d.privado !== undefined ? ["no privado", d.privado] : null, d.publico !== undefined ? ["em público", d.publico] : null].filter((x): x is [string, "pendente" | "ok" | "erro"] => x !== null);
    const certos = canais.filter(([, r]) => r === "ok").map(([nome]) => nome);
    const errados = (d.codigo ?? "")
      .split(",")
      .filter((x) => x !== "")
      .map((x) => {
        const [canal, ...resto] = x.split(":");
        return `erro ${canal === "privado" ? "no privado" : "em público"}: ${fraseDoCodigo(resto.join(":"))}`;
      });
    return [certos.length > 0 ? `respondeu${quem ? ` ${quem}` : ""} ${certos.join(" e ")}` : null, ...errados].filter((x) => x !== null).join("; ");
  }
  if (d.resultado === "ok") return "respondeu";
  return `erro: ${d.codigo ? fraseDoCodigo(d.codigo) : "sem código"}`;
}

// ---------------------------------------------------------------------------------------------
// O cliente das rotas de administração do Worker

export type WebhookPronto = Extract<Webhook, { estado: "ok" }>;

const TEMPO_LIMITE_MS = 15_000;

export const FRASE_SEM_ADMIN = `${FRASE_SEM_SENHA_DE_ADMIN} Nada foi alterado.`;

/** O webhook configurado, ou lança a frase de como ligar. `escrita` também exige o segredo de administração. */
export async function webhookParaRegras(ctx: Contexto, escrita: boolean): Promise<WebhookPronto> {
  const web = ctx.webhook ? await ctx.webhook.resolver() : ({ estado: "nao_configurado" } as const);
  if (web.estado !== "ok") throw new Error(`${fraseDeConfiguracaoDoWebhook(web, ehExtensao())} Nada foi alterado.`);
  if (escrita && web.admin === undefined) throw new Error(web.adminProblema ? `${web.adminProblema} Nada foi alterado.` : FRASE_SEM_ADMIN);
  return web;
}

let ultimoCarimbo = 0;

/** HMAC-SHA256(segredo, MÉTODO \n CAMINHO \n CORPO \n CARIMBO), em hexadecimal: a assinatura que o Worker confere. */
export function assinarAdmin(segredo: string, metodo: string, caminho: string, corpo: string, carimbo: string): string {
  return createHmac("sha256", segredo).update(`${metodo.toUpperCase()}\n${caminho}\n${corpo}\n${carimbo}`).digest("hex");
}

export interface ChamadaDeAdmin {
  metodo: "GET" | "POST" | "PUT" | "DELETE";
  /** Caminho com a query, como vai ao Worker (`/disparos?after=3`). */
  caminho: string;
  corpo?: unknown;
}

export interface OpcoesDeAdmin {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  /** Relógio (só os testes). */
  agora?: () => number;
}

export const FRASE_WORKER_ANTIGO =
  "Esse Worker é de antes das várias contas: ele guarda um token só. Publique de novo o Worker da pasta webhook-fila/ (o README dela tem o passo a passo) e tente outra vez.";

/** O Worker responde 404 nas rotas de agendamento: o publicado é de antes delas. */
export const FRASE_WORKER_SEM_ROTAS_DE_AGENDAMENTO = "O Worker publicado é de antes da versão com agendamento. Publique de novo o da pasta webhook-fila/ (o README dela tem o passo a passo).";

function fraseDoErro(status: number, erroDoWorker: string | null, caminho = ""): string {
  if (status === 401) return erroDoWorker !== null && /assinatura/i.test(erroDoWorker) ? FRASE_WORKER_RECUSOU_A_SENHA : FRASE_WORKER_RECUSOU_O_TOKEN;
  if (status === 503) return erroDoWorker !== null && /ADMIN_SECRET/.test(erroDoWorker) ? FRASE_WORKER_SEM_SENHA : FRASE_WORKER_SEM_TOKEN;
  if (erroDoWorker !== null) return erroDoWorker;
  if (status === 404 && caminho.startsWith("/tokens")) return `${FRASE_WORKER_ANTIGO} Nada foi alterado.`;
  if (status === 404 && caminho.startsWith("/agendamentos")) return FRASE_WORKER_SEM_ROTAS_DE_AGENDAMENTO;
  if (status === 404) return "Esse Worker não tem as rotas das regras: o publicado talvez seja de antes da versão com regras. Publique de novo o da pasta webhook-fila/ (o README dela tem o passo a passo).";
  return `O webhook com fila respondeu ${status}.`;
}

/**
 * Chama uma rota de administração do Worker: Bearer com o token do webhook e, quando há o segredo de administração, a assinatura
 * HMAC (`X-Timestamp` crescente, `X-Assinatura-Admin`). Escrita sem o segredo nem chega a sair. Redirecionamento é recusado. Lança
 * `ErroDoWebhook` com a frase em português; o token e o segredo nunca aparecem nela.
 */
export async function chamarAdmin<T>(web: WebhookPronto, chamada: ChamadaDeAdmin, opcoes: OpcoesDeAdmin = {}): Promise<T> {
  registrar(web.token);
  if (web.admin !== undefined) registrar(web.admin);
  if (chamada.metodo !== "GET" && web.admin === undefined) throw new ErroDoWebhook(FRASE_SEM_ADMIN);
  const pedir = opcoes.fetch ?? fetch;
  const corpo = chamada.corpo === undefined ? "" : JSON.stringify(chamada.corpo);
  const cabecalhos: Record<string, string> = { authorization: `Bearer ${web.token}`, accept: "application/json" };
  if (corpo !== "") cabecalhos["content-type"] = "application/json";
  if (web.admin !== undefined) {
    // Cada pedido leva um carimbo maior que o anterior: o Worker recusa a mesma assinatura duas vezes.
    // (Se o relógio do computador voltou muito atrás, recomeça dele: o Worker recusa carimbo do futuro.)
    const hoje = (opcoes.agora ?? Date.now)();
    ultimoCarimbo = hoje > ultimoCarimbo || ultimoCarimbo - hoje > 60_000 ? hoje : ultimoCarimbo + 1;
    const carimbo = String(ultimoCarimbo);
    cabecalhos["x-timestamp"] = carimbo;
    cabecalhos["x-assinatura-admin"] = assinarAdmin(web.admin, chamada.metodo, chamada.caminho, corpo, carimbo);
  }
  const sinal = opcoes.signal ? AbortSignal.any([opcoes.signal, AbortSignal.timeout(TEMPO_LIMITE_MS)]) : AbortSignal.timeout(TEMPO_LIMITE_MS);
  let r: Response;
  try {
    r = await pedir(`${web.url}${chamada.caminho}`, { method: chamada.metodo, headers: cabecalhos, ...(corpo !== "" ? { body: corpo } : {}), redirect: "error", signal: sinal });
  } catch (erro) {
    if (opcoes.signal?.aborted) throw erro;
    const motivo = erro instanceof Error && erro.name === "TimeoutError" ? "demorou mais de 15 segundos" : limpar(erro instanceof Error ? erro.message : String(erro));
    throw new ErroDoWebhook(`Não consegui falar com o webhook com fila (${motivo}). Confira o endereço e a internet. Nada foi alterado.`);
  }
  let dados: unknown;
  try {
    dados = await r.json();
  } catch {
    dados = null;
  }
  if (!r.ok) {
    const doWorker = ehObjeto(dados) && typeof dados.erro === "string" ? limpar(dados.erro) : null;
    throw new ErroDoWebhook(limpar(fraseDoErro(r.status, doWorker, chamada.caminho)), r.status);
  }
  if (!ehObjeto(dados)) throw new ErroDoWebhook("O webhook com fila devolveu algo que não é JSON: confira se o endereço é o do Worker da pasta webhook-fila/.");
  return dados as T;
}

// ---------------------------------------------------------------------------------------------
// As contas e os tokens no Worker

/** O que o Worker diz de si em `GET /estado` (só o que o conector usa). */
export interface EstadoDoWorker {
  /** A versão do Worker (X.Y.Z); os Workers de antes da 0.11.1 não têm o campo. */
  versao?: string;
  /** true só nos Workers que entendem várias contas; os de antes não têm o campo. */
  multicontas?: boolean;
  /** true só nos Workers que agendam posts (rotas `/agendamentos` e o Cron); os de antes não têm o campo. */
  agendamento?: boolean;
  pausado: boolean;
  pausadas?: string[];
  token: { presente: boolean; origem: string | null; gravado_em: string | null; renovado_ilegivel?: boolean };
  contas?: Array<{ id: string; arroba: string | null; token: number; regras: number; usados_na_ultima_hora: number; pausada: boolean }>;
  limite_global_por_hora: number;
  usados_na_ultima_hora: number;
  ultimo_problema: { quando: string; motivo: string } | null;
}

export const lerEstadoDoWorker = (web: WebhookPronto, opcoes: OpcoesDeAdmin = {}): Promise<EstadoDoWorker> => chamarAdmin<EstadoDoWorker>(web, { metodo: "GET", caminho: "/estado" }, opcoes);

/** O aviso de Worker atrasado, lido em `GET /estado`. Nunca lança: se o Worker não responde, a ferramenta que chamou já tem o próprio erro. */
export async function avisoDaVersaoDoWorker(web: WebhookPronto, opcoes: OpcoesDeAdmin = {}): Promise<string | null> {
  try {
    return avisoDeWorkerAtrasado((await lerEstadoDoWorker(web, opcoes)).versao);
  } catch {
    return null;
  }
}

const nomeDaContaPorId = (ctx: Contexto, id: string): string => {
  const c = ctx.contas.contas.find((x) => x.id === id);
  return c ? arrobaOuId(c) : id;
};
export const contasEmTexto = (ctx: Contexto, ids: readonly string[]): string => {
  const nomes = ids.map((id) => nomeDaContaPorId(ctx, id));
  return nomes.length > 1 ? `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}` : (nomes[0] ?? "nenhuma conta");
};

const juntar = (nomes: readonly string[], vazio: string): string => (nomes.length > 1 ? `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}` : (nomes[0] ?? vazio));

/** Como `contasEmTexto`, mas "@conta (Cliente)" quando o cliente tem nome. Chame depois de `ctx.contas.esperar()`: sem a descoberta, mostra o ID. */
export const rotulosEmTexto = (ctx: Contexto, ids: readonly string[]): string =>
  juntar(
    ids.map((id) => {
      const c = ctx.contas.contas.find((x) => x.id === id);
      return c ? rotuloDaConta(ctx.contas, c) : id;
    }),
    "nenhuma conta",
  );

/** A lista de contas já resolvidas em uma frase, cada uma como "@conta (Cliente)". */
export const rotulosDeContas = (ctx: Contexto, contas: readonly ContaDoRegistro[]): string => juntar(contas.map((c) => rotuloDaConta(ctx.contas, c)), "nenhuma");

/**
 * As contas de uma regra, a partir do que o dono disse (`contas`: @, ID ou nome de cliente; um cliente com várias contas vale por todas
 * elas). Sem `contas`: a conta única; com várias contas conectadas, recusa e lista os @. Lança a frase em português.
 */
export async function resolverContasDaRegra(ctx: Contexto, pedidas?: readonly string[]): Promise<ContaDoRegistro[]> {
  await ctx.contas.esperar();
  const todas = ctx.contas.contas;
  if (pedidas === undefined || pedidas.length === 0) {
    if (todas.length === 1) return [todas[0]!];
    if (todas.length === 0) throw new Error("Nenhuma conta do Instagram está disponível agora. Confira o token na página de contas (diga \"quero adicionar uma conta do Instagram\") ou no campo da extensão. Nada foi alterado.");
    throw new Error(`Há ${todas.length} contas conectadas: ${listaDeContas(todas)}. Diga para quais contas é a regra no parâmetro \`contas\` (o @, o ID ou o nome do cliente). Nada foi alterado.`);
  }
  const achadas: ContaDoRegistro[] = [];
  for (const pedido of pedidas) {
    const e = await escolherConta(ctx.contas, pedido);
    if ("conta" in e) {
      if (!achadas.some((x) => x.id === e.conta.id)) achadas.push(e.conta);
      continue;
    }
    if (e.perguntar.length === 0) throw new Error(e.erro);
    for (const c of e.perguntar) if (!achadas.some((x) => x.id === c.id)) achadas.push(c);
  }
  return achadas;
}

/**
 * O que mandar em `contas` ao criar ou mudar uma regra. Worker com contas: os IDs (as contas precisam estar nele). Worker sem nenhuma
 * conta (ou de antes das várias contas) e uma conta só conectada: nada (a regra fica sem dono, vale para a conta única, e passa a ter
 * dono quando os tokens forem enviados). Com várias contas, exige o Worker novo e os tokens enviados. Lança a frase em português.
 */
export async function contasParaOWorker(ctx: Contexto, web: WebhookPronto, contas: readonly ContaDoRegistro[], opcoes: OpcoesDeAdmin = {}): Promise<string[] | undefined> {
  const estado = await lerEstadoDoWorker(web, opcoes);
  const unica = ctx.contas.contas.length === 1;
  if (estado.multicontas !== true) {
    if (unica) return undefined;
    throw new Error(`${FRASE_WORKER_ANTIGO} Nada foi alterado.`);
  }
  const noWorker = new Set((estado.contas ?? []).map((c) => c.id));
  if (noWorker.size === 0) {
    if (unica) return undefined;
    throw new Error("O Worker ainda não tem os tokens das contas: envie-os primeiro com ig_enviar_token_ao_webhook. Nada foi alterado.");
  }
  const fora = contas.filter((c) => !noWorker.has(c.id));
  if (fora.length > 0) throw new Error(`${listaDeContas(fora)} ainda ${fora.length === 1 ? "não está" : "não estão"} no Worker: envie os tokens com ig_enviar_token_ao_webhook (ele manda todos de uma vez) e tente de novo. Nada foi alterado.`);
  return contas.map((c) => c.id);
}

export interface TokenParaOWorker {
  token: string;
  contas: Array<{ id: string; arroba: string | null }>;
}

/**
 * Os tokens que o Worker deve ter: cada token que funcionou, com as contas que ele alcança (as que a descoberta do conector atribuiu a
 * ele; conta em dois tokens fica com o primeiro). Token que falhou ou não alcança conta nenhuma fica de fora. `primeira` é a conta
 * configurada primeiro. Nunca mostra nem devolve o valor fora do corpo do pedido.
 */
export async function coletarTokensParaOWorker(ctx: Contexto): Promise<{ tokens: TokenParaOWorker[]; primeira: string | null }> {
  await ctx.contas.esperar();
  const registro = ctx.contas;
  let doCofre: string[] | null = null;
  const tokens: TokenParaOWorker[] = [];
  for (const t of registro.tokens) {
    const contas = registro.contas.filter((c) => c.indiceDoToken === t.posicao - 1);
    if (!t.ok || contas.length === 0) continue;
    let valor: string | null = null;
    if (t.cofre) valor = await t.cofre.ler(CONTA_TOKEN);
    else {
      // Registro de uma conta só (sem descoberta): o token é o do cofre geral do Contexto.
      doCofre ??= await lerTokensDoCofre(ctx.cofre);
      valor = doCofre[t.posicao - 1] ?? null;
    }
    if (valor === null || valor === "") continue;
    registrar(valor);
    tokens.push({ token: valor, contas: contas.map((c) => ({ id: c.id, arroba: c.conta.arroba })) });
  }
  return { tokens, primeira: registro.primeira()?.id ?? null };
}

/**
 * Manda ao Worker TODOS os tokens de uma vez (`PUT /tokens`, substitui os que ele tinha): o Worker os guarda cifrados, um por token, com
 * as contas de cada um, e passa a responder cada evento com o token da conta que o recebeu. `permitirVazio` deixa mandar a lista vazia
 * (a página tirou o último token: o Worker esquece todos). Lança a frase em português; token e segredo nunca aparecem nela.
 */
export async function enviarTokenAoWebhook(ctx: Contexto, opcoes: OpcoesDeAdmin & { permitirVazio?: boolean } = {}): Promise<{ gravado_em: string; tokens: number; contas: number; regras_migradas: number }> {
  const web = await webhookParaRegras(ctx, true);
  const { tokens, primeira } = await coletarTokensParaOWorker(ctx);
  if (tokens.length === 0 && opcoes.permitirVazio !== true) {
    const falhas = ctx.contas.falhas();
    throw new Error(falhas.length > 0 ? `Nenhum token funcionou agora, então não há o que enviar ao webhook. ${falhas.join("; ")}. Nada foi alterado.` : (ctx.contas.erroDeLeitura ?? mensagemSemToken()));
  }
  const { permitirVazio: _p, ...paraChamar } = opcoes;
  const r = await chamarAdmin<{ gravado_em?: unknown; tokens?: unknown; contas?: unknown; regras_migradas?: unknown }>(web, { metodo: "PUT", caminho: "/tokens", corpo: { tokens, ...(primeira ? { primeira } : {}) } }, paraChamar);
  const n = (v: unknown, padrao: number): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : padrao);
  return {
    gravado_em: typeof r.gravado_em === "string" ? r.gravado_em : new Date().toISOString(),
    tokens: n(r.tokens, tokens.length),
    contas: n(r.contas, tokens.reduce((s, t) => s + t.contas.length, 0)),
    regras_migradas: n(r.regras_migradas, 0),
  };
}

/**
 * A página de contas adicionou ou removeu um token: se o webhook com fila está ligado (endereço, token e segredo de administração), manda
 * a lista nova ao Worker. Devolve a frase que a página mostra ao dono, ou null quando não há webhook (nada a dizer). Nunca lança.
 */
export async function reenviarTokensDaPagina(ctx: Contexto, opcoes: OpcoesDeAdmin = {}): Promise<string | null> {
  try {
    const web = ctx.webhook ? await ctx.webhook.resolver() : ({ estado: "nao_configurado" } as const);
    if (web.estado !== "ok") return null;
    if (web.admin === undefined) return "O Worker ficou como estava: falta o segredo de administração do webhook para atualizar os tokens dele.";
    await enviarTokenAoWebhook(ctx, { ...(ctx.webhook?.fetch ? { fetch: ctx.webhook.fetch } : {}), ...opcoes, permitirVazio: true });
    return "O Worker já recebeu a lista nova de tokens.";
  } catch (erro) {
    return limpar(`Não consegui atualizar o Worker (${erro instanceof Error ? erro.message.replace(/\s*Nada foi (alterado|marcado como lido)\.$/, "") : String(erro)}). Use ig_enviar_token_ao_webhook para tentar de novo.`);
  }
}

/**
 * Para quem RENOVA o token do Instagram: depois de renovar com sucesso, chame isto para o Worker ficar com o token novo. Sem webhook
 * configurado não faz nada; falha NUNCA quebra a renovação (vira só um aviso no stderr, sem valor secreto). Devolve se o Worker recebeu.
 * (Em 0.12.0 este servidor ainda não renova o token sozinho: o gancho fica pronto para quando renovar.)
 */
export async function reenviarTokenAposRenovar(ctx: Contexto, avisar: (linha: string) => void = logar, opcoes: OpcoesDeAdmin = {}): Promise<boolean> {
  try {
    const web = ctx.webhook ? await ctx.webhook.resolver() : ({ estado: "nao_configurado" } as const);
    if (web.estado !== "ok") return false;
    if (web.admin === undefined) {
      avisar("[instagram-mcp] token renovado, mas não enviei ao webhook: falta o segredo de administração do webhook (IG_WEBHOOK_ADMIN_SECRET).");
      return false;
    }
    await enviarTokenAoWebhook(ctx, { ...(ctx.webhook?.fetch ? { fetch: ctx.webhook.fetch } : {}), ...opcoes });
    return true;
  } catch (erro) {
    avisar(`[instagram-mcp] ${limpar(`token renovado, mas não consegui enviar ao webhook: ${erro instanceof Error ? erro.message : String(erro)}`)}`);
    return false;
  }
}
