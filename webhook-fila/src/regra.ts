// Uma regra de resposta automática: validação forte (o Worker não confia no cliente) e o casamento do gatilho com o evento.
//
// Regra = {id, nome, ligada, gatilho, acao, travas, criada_em, disparos}. Gatilhos desta versão (DM): `postback` (payload exato; ice
// breaker e item de menu chegam como postback), `quick_reply` (payload exato) e `palavra_chave_dm` (lista de palavras; casa sem acento
// e sem maiúsculas, palavra inteira; modo `contem` ou `igual`) e, para comentário, `palavra_comentario` (as mesmas palavras, ou
// `qualquer`, em todos os posts ou só nos listados; a ação é `privado` e/ou `publico`).

import { type Acao, type AcaoDeComentario, ehAcaoDeComentario, ErroDeRegra, normalizarAcao, normalizarAcaoDeComentario } from "./mensagem.ts";
import type { NovoEvento } from "./tipos.ts";

export const MAXIMO_DE_REGRAS = 50;
export const MAXIMO_DO_NOME = 80;
export const MAXIMO_DO_PAYLOAD_DO_GATILHO = 1_000;
export const MAXIMO_DE_PALAVRAS = 20;
export const MAXIMO_DA_PALAVRA = 60;
export const MAXIMO_DE_SO_PARA = 50;
export const POR_HORA_PADRAO = 30;
export const POR_HORA_MAXIMO = 200;
export const LIMITE_GLOBAL_PADRAO = 100;
export const JANELA_DE_24H_MS = 24 * 60 * 60 * 1000;
/** Quem veio de um anúncio Click-to-Direct: a janela pode chegar a 7 dias, contados da primeira mensagem depois do clique no anúncio. */
export const JANELA_DO_ANUNCIO_MS = 7 * 24 * 60 * 60 * 1000;

export const MAXIMO_DE_POSTS_DO_GATILHO = 50;
/** A Meta só deixa responder no privado até 7 dias depois do comentário. */
export const JANELA_DO_COMENTARIO_MS = 7 * 24 * 60 * 60 * 1000;
/** A Meta aceita 750 respostas no privado por hora, por conta. */
export const PRIVADAS_POR_HORA_DA_META = 750;

export type Gatilho =
  | { tipo: "postback"; payload: string }
  | { tipo: "quick_reply"; payload: string }
  | { tipo: "palavra_chave_dm"; palavras: string[]; modo: "contem" | "igual" }
  /** Comentário num post ou reel: `qualquer` (sem palavras) ou as `palavras`; `posts` é `"todos"` ou a lista de ids de mídia. */
  | { tipo: "palavra_comentario"; palavras: string[]; modo: "contem" | "igual"; qualquer: boolean; posts: "todos" | string[] };

export type AcaoDaRegra = Acao | AcaoDeComentario;

export interface Travas {
  uma_vez_por_pessoa: boolean;
  por_hora: number;
  /** Validade (ISO UTC); depois dela a regra não dispara mais. */
  ate: string | null;
  /** Modo teste: só estas pessoas (IGSID) recebem. */
  so_para: string[] | null;
}

export interface DadosDaRegra {
  nome: string;
  ligada: boolean;
  gatilho: Gatilho;
  acao: AcaoDaRegra;
  travas: Travas;
  /**
   * Várias contas: os IDs das contas do Instagram para as quais a regra dispara (só eventos de `recipient_id` nesta lista). Regra de
   * antes das várias contas não tem o campo: vale para qualquer conta até a primeira vez que o Worker recebe os tokens (aí passa à
   * primeira conta, ver `RepositorioDeRegras.gravarTokens`).
   */
  contas?: string[];
}

/** O que o Worker sabe das contas na hora de validar uma regra. */
export interface ContasDoWorker {
  /** IDs das contas dos tokens que o conector mandou (vazio: o Worker ainda é o de token único). */
  conhecidas: readonly string[];
  /** A conta configurada primeiro (para onde vão as regras sem dono). */
  primeira: string | null;
  /** @ por ID, só para as frases. */
  arrobas?: ReadonlyMap<string, string | null>;
}

const nomeDaConta = (c: ContasDoWorker, id: string): string => {
  const a = c.arrobas?.get(id);
  return a ? `@${a}` : id;
};

export interface Regra extends DadosDaRegra {
  id: string;
  criada_em: string;
}

const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const letras = (t: string): number => [...t].length;
const crases = (ks: string[]): string => ks.map((k) => `\`${k}\``).join(", ");

/** Minúsculas, sem acento, tudo que não é letra nem número vira espaço, espaços juntos. */
export function normalizarTexto(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// ---- validação ----

function normalizarGatilho(bruto: unknown): Gatilho {
  if (!ehObjeto(bruto)) throw new ErroDeRegra("Gatilho: mande um objeto com `tipo` (`postback`, `quick_reply`, `palavra_chave_dm` ou `palavra_comentario`).");
  const tipo = bruto.tipo;
  if (tipo === "postback" || tipo === "quick_reply") {
    const extra = Object.keys(bruto).filter((k) => k !== "tipo" && k !== "payload");
    if (extra.length > 0) throw new ErroDeRegra(`Gatilho ${tipo}: só tem \`tipo\` e \`payload\` (veio ${crases(extra)}).`);
    if (typeof bruto.payload !== "string" || bruto.payload === "") throw new ErroDeRegra(`Gatilho ${tipo}: falta o \`payload\` exato que o toque manda.`);
    if (letras(bruto.payload) > MAXIMO_DO_PAYLOAD_DO_GATILHO) throw new ErroDeRegra(`Gatilho ${tipo}: o \`payload\` tem ${letras(bruto.payload)} caracteres; o máximo é ${MAXIMO_DO_PAYLOAD_DO_GATILHO}.`);
    return { tipo, payload: bruto.payload };
  }
  if (tipo === "palavra_chave_dm") {
    const extra = Object.keys(bruto).filter((k) => !["tipo", "palavras", "modo"].includes(k));
    if (extra.length > 0) throw new ErroDeRegra(`Gatilho palavra_chave_dm: só tem \`tipo\`, \`palavras\` e \`modo\` (veio ${crases(extra)}).`);
    return { tipo, palavras: normalizarPalavras(bruto.palavras, tipo), modo: normalizarModo(bruto.modo, tipo) };
  }
  if (tipo === "palavra_comentario") {
    const extra = Object.keys(bruto).filter((k) => !["tipo", "palavras", "modo", "qualquer", "posts"].includes(k));
    if (extra.length > 0) throw new ErroDeRegra(`Gatilho palavra_comentario: só tem \`tipo\`, \`palavras\`, \`modo\`, \`qualquer\` e \`posts\` (veio ${crases(extra)}).`);
    if (bruto.qualquer !== undefined && bruto.qualquer !== null && typeof bruto.qualquer !== "boolean") throw new ErroDeRegra("Gatilho palavra_comentario: `qualquer` é verdadeiro ou falso.");
    const qualquer = bruto.qualquer === true;
    const posts = normalizarPosts(bruto.posts);
    if (qualquer) {
      if (bruto.palavras !== undefined && bruto.palavras !== null) throw new ErroDeRegra("Gatilho palavra_comentario: com `qualquer: true` não há palavras (qualquer comentário dispara). Tire as `palavras` ou tire o `qualquer`.");
      if (bruto.modo !== undefined && bruto.modo !== null) throw new ErroDeRegra("Gatilho palavra_comentario: `modo` só vale com `palavras`.");
      return { tipo, palavras: [], modo: "contem", qualquer: true, posts };
    }
    if (bruto.palavras === undefined || bruto.palavras === null) throw new ErroDeRegra("Gatilho palavra_comentario: mande as `palavras` (de 1 a 20) ou `qualquer: true`.");
    return { tipo, palavras: normalizarPalavras(bruto.palavras, tipo), modo: normalizarModo(bruto.modo, tipo), qualquer: false, posts };
  }
  throw new ErroDeRegra("Gatilho: `tipo` precisa ser `postback`, `quick_reply`, `palavra_chave_dm` ou `palavra_comentario`.");
}

function normalizarPalavras(bruto: unknown, tipo: string): string[] {
  if (!Array.isArray(bruto) || bruto.length === 0) throw new ErroDeRegra(`Gatilho ${tipo}: mande uma lista de 1 a ${MAXIMO_DE_PALAVRAS} palavras.`);
  if (bruto.length > MAXIMO_DE_PALAVRAS) throw new ErroDeRegra(`Gatilho ${tipo}: ${bruto.length} palavras; o máximo é ${MAXIMO_DE_PALAVRAS}.`);
  const vistas = new Set<string>();
  const palavras: string[] = [];
  for (const [i, p] of bruto.entries()) {
    if (typeof p !== "string" || normalizarTexto(p) === "") throw new ErroDeRegra(`Gatilho ${tipo}: a palavra ${i + 1} está vazia (precisa ter letra ou número).`);
    const limpa = p.trim();
    if (letras(limpa) > MAXIMO_DA_PALAVRA) throw new ErroDeRegra(`Gatilho ${tipo}: a palavra ${i + 1} tem ${letras(limpa)} caracteres; o máximo é ${MAXIMO_DA_PALAVRA}.`);
    const chave = normalizarTexto(limpa);
    if (vistas.has(chave)) throw new ErroDeRegra(`Gatilho ${tipo}: "${limpa}" aparece duas vezes (sem acento e sem maiúsculas é a mesma palavra).`);
    vistas.add(chave);
    palavras.push(limpa);
  }
  return palavras;
}

function normalizarModo(bruto: unknown, tipo: string): "contem" | "igual" {
  const modo = bruto ?? "contem";
  if (modo !== "contem" && modo !== "igual") throw new ErroDeRegra(`Gatilho ${tipo}: \`modo\` é \`contem\` (a palavra aparece no texto) ou \`igual\` (o texto é só a palavra).`);
  return modo;
}

/** `posts`: `"todos"` (padrão) ou a lista de ids dos posts e reels. */
function normalizarPosts(bruto: unknown): "todos" | string[] {
  if (bruto === undefined || bruto === null || bruto === "todos") return "todos";
  if (!Array.isArray(bruto) || bruto.length === 0) throw new ErroDeRegra("Gatilho palavra_comentario: `posts` é `\"todos\"` ou uma lista com os ids dos posts.");
  if (bruto.length > MAXIMO_DE_POSTS_DO_GATILHO) throw new ErroDeRegra(`Gatilho palavra_comentario: ${bruto.length} posts; o máximo é ${MAXIMO_DE_POSTS_DO_GATILHO}.`);
  const lista: string[] = [];
  for (const id of bruto) {
    if (typeof id !== "string" || !/^\d{5,30}$/.test(id)) throw new ErroDeRegra("Gatilho palavra_comentario: cada post de `posts` é o id numérico da mídia (só dígitos).");
    if (!lista.includes(id)) lista.push(id);
  }
  return lista;
}

const ISO_COM_FUSO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function normalizarAte(bruto: unknown, agora: number | null): string | null {
  if (bruto === null || bruto === undefined) return null;
  if (typeof bruto !== "string" || !ISO_COM_FUSO.test(bruto) || Number.isNaN(Date.parse(bruto))) {
    throw new ErroDeRegra("Travas: `ate` é a data e hora de validade com fuso, como 2026-12-31T23:59:00-03:00.");
  }
  const ms = Date.parse(bruto);
  if (agora !== null && ms <= agora) throw new ErroDeRegra("Travas: `ate` já passou: a regra nasceria vencida.");
  return new Date(ms).toISOString();
}

function normalizarSoPara(bruto: unknown): string[] | null {
  if (bruto === null || bruto === undefined) return null;
  if (!Array.isArray(bruto)) throw new ErroDeRegra("Travas: `so_para` é uma lista de IGSIDs (só dígitos).");
  if (bruto.length === 0) return null;
  if (bruto.length > MAXIMO_DE_SO_PARA) throw new ErroDeRegra(`Travas: \`so_para\` tem ${bruto.length} pessoas; o máximo é ${MAXIMO_DE_SO_PARA}.`);
  const lista: string[] = [];
  for (const id of bruto) {
    if (typeof id !== "string" || !/^\d{5,30}$/.test(id)) throw new ErroDeRegra("Travas: cada pessoa de `so_para` é um IGSID só com dígitos, de 5 a 30.");
    if (!lista.includes(id)) lista.push(id);
  }
  return lista;
}

/** As travas completas (com os padrões) a partir do que veio; `base` são as travas de antes (edição): o que não veio fica como estava. */
export function normalizarTravas(bruto: unknown, agora: number | null, base?: Travas): Travas {
  if (bruto !== undefined && bruto !== null && !ehObjeto(bruto)) throw new ErroDeRegra("Travas: mande um objeto com `uma_vez_por_pessoa`, `por_hora`, `ate` e `so_para`.");
  const t = (bruto ?? {}) as Record<string, unknown>;
  const extra = Object.keys(t).filter((k) => !["uma_vez_por_pessoa", "por_hora", "ate", "so_para"].includes(k));
  if (extra.length > 0) throw new ErroDeRegra(`Travas: campo desconhecido (${crases(extra)}). As travas são \`uma_vez_por_pessoa\`, \`por_hora\`, \`ate\` e \`so_para\`.`);
  const padrao: Travas = base ?? { uma_vez_por_pessoa: false, por_hora: POR_HORA_PADRAO, ate: null, so_para: null };
  let uma = padrao.uma_vez_por_pessoa;
  if (t.uma_vez_por_pessoa !== undefined && t.uma_vez_por_pessoa !== null) {
    if (typeof t.uma_vez_por_pessoa !== "boolean") throw new ErroDeRegra("Travas: `uma_vez_por_pessoa` é verdadeiro ou falso.");
    uma = t.uma_vez_por_pessoa;
  }
  let porHora = padrao.por_hora;
  if (t.por_hora !== undefined && t.por_hora !== null) {
    if (typeof t.por_hora !== "number" || !Number.isInteger(t.por_hora) || t.por_hora < 1 || t.por_hora > POR_HORA_MAXIMO) throw new ErroDeRegra(`Travas: \`por_hora\` é um número inteiro de 1 a ${POR_HORA_MAXIMO}.`);
    porHora = t.por_hora;
  }
  return {
    uma_vez_por_pessoa: uma,
    por_hora: porHora,
    ate: "ate" in t ? normalizarAte(t.ate, agora) : padrao.ate,
    so_para: "so_para" in t ? normalizarSoPara(t.so_para) : padrao.so_para,
  };
}

/** A ação certa para o gatilho: comentário tem `privado`/`publico`; os outros, a mensagem de DM (ou `so_marcar`). */
function normalizarAcaoDoGatilho(gatilho: Gatilho, bruta: unknown): AcaoDaRegra {
  if (gatilho.tipo === "palavra_comentario") {
    if (typeof bruta === "object" && bruta !== null && !Array.isArray(bruta) && Object.keys(bruta).length > 0 && !("privado" in bruta) && !("publico" in bruta)) {
      throw new ErroDeRegra("Gatilho palavra_comentario: a ação tem `privado` (a mensagem no privado) e/ou `publico` (as respostas públicas), não `texto`.");
    }
    return normalizarAcaoDeComentario(bruta);
  }
  if (typeof bruta === "object" && bruta !== null && ("privado" in bruta || "publico" in bruta)) {
    throw new ErroDeRegra("`privado` e `publico` são da regra de comentário (gatilho palavra_comentario). Na regra de DM a ação é o `texto`.");
  }
  return normalizarAcao(bruta);
}

/** Depois da edição, gatilho e ação precisam combinar (a ação de comentário só com o gatilho de comentário). */
function conferirPar(gatilho: Gatilho, acao: AcaoDaRegra): void {
  const deComentario = gatilho.tipo === "palavra_comentario";
  if (deComentario !== ehAcaoDeComentario(acao)) {
    throw new ErroDeRegra(deComentario ? "O gatilho agora é de comentário: mande também a `acao` com `privado` e/ou `publico`." : "O gatilho agora é de DM: mande também a `acao` com o `texto` da mensagem.");
  }
}

function normalizarNome(bruto: unknown): string {
  if (typeof bruto !== "string" || bruto.trim() === "") throw new ErroDeRegra("Falta o `nome` da regra.");
  const nome = bruto.trim();
  if (letras(nome) > MAXIMO_DO_NOME) throw new ErroDeRegra(`O nome tem ${letras(nome)} caracteres; o máximo é ${MAXIMO_DO_NOME}.`);
  return nome;
}

function normalizarLigada(bruto: unknown, padrao: boolean): boolean {
  if (bruto === undefined || bruto === null) return padrao;
  if (typeof bruto !== "boolean") throw new ErroDeRegra("`ligada` é verdadeiro ou falso.");
  return bruto;
}

export const MAXIMO_DE_CONTAS_POR_REGRA = 50;
const FRASE_SEM_CONTAS_NO_WORKER = "O Worker ainda não conhece nenhuma conta: envie os tokens ao Worker (ig_enviar_token_ao_webhook) antes de criar regras por conta.";

/** `contas` de uma regra: lista de IDs, todas conhecidas do Worker, sem repetir. Lança `ErroDeRegra`. */
function normalizarContas(bruto: unknown, contexto: ContasDoWorker): string[] {
  if (!Array.isArray(bruto)) throw new ErroDeRegra("`contas` é uma lista de IDs de conta do Instagram (só dígitos).");
  if (bruto.length === 0) throw new ErroDeRegra("`contas`: mande ao menos uma conta.");
  if (bruto.length > MAXIMO_DE_CONTAS_POR_REGRA) throw new ErroDeRegra(`\`contas\` tem ${bruto.length} contas; o máximo é ${MAXIMO_DE_CONTAS_POR_REGRA}.`);
  if (contexto.conhecidas.length === 0) throw new ErroDeRegra(FRASE_SEM_CONTAS_NO_WORKER);
  const lista: string[] = [];
  for (const id of bruto) {
    if (typeof id !== "string" || !/^\d{5,30}$/.test(id)) throw new ErroDeRegra("`contas`: cada conta é o ID numérico do Instagram (só dígitos).");
    if (!contexto.conhecidas.includes(id)) throw new ErroDeRegra(`A conta ${nomeDaConta(contexto, id)} não está no Worker: envie os tokens ao Worker (ig_enviar_token_ao_webhook) para ela entrar. Nada foi alterado.`);
    if (!lista.includes(id)) lista.push(id);
  }
  return lista;
}

/** Sem `contas` na regra nova: a primeira conta (Worker com contas) ou nada (Worker de token único, a regra vale para qualquer conta). */
const contasPadrao = (c: ContasDoWorker): string[] | undefined => (c.primeira !== null && c.conhecidas.length > 0 ? [c.primeira] : undefined);

/** Os campos de uma regra nova. Lança `ErroDeRegra` com a frase em português. */
export function validarNovaRegra(entrada: unknown, agora: number, contas: ContasDoWorker = { conhecidas: [], primeira: null }): DadosDaRegra {
  if (!ehObjeto(entrada)) throw new ErroDeRegra("Mande um objeto JSON com `nome`, `gatilho`, `acao` e, se quiser, `ligada` e `travas`.");
  const extra = Object.keys(entrada).filter((k) => !["nome", "ligada", "gatilho", "acao", "travas", "contas"].includes(k));
  if (extra.length > 0) throw new ErroDeRegra(`Campo desconhecido (${crases(extra)}). A regra tem \`nome\`, \`ligada\`, \`gatilho\`, \`acao\`, \`travas\` e \`contas\`.`);
  if (entrada.gatilho === undefined) throw new ErroDeRegra("Falta o `gatilho`.");
  if (entrada.acao === undefined) throw new ErroDeRegra("Falta a `acao`.");
  const dadas = entrada.contas === undefined || entrada.contas === null ? contasPadrao(contas) : normalizarContas(entrada.contas, contas);
  const gatilho = normalizarGatilho(entrada.gatilho);
  return {
    nome: normalizarNome(entrada.nome),
    ligada: normalizarLigada(entrada.ligada, true),
    gatilho,
    acao: normalizarAcaoDoGatilho(gatilho, entrada.acao),
    travas: normalizarTravas(entrada.travas, agora),
    ...(dadas ? { contas: dadas } : {}),
  };
}

/** A regra com a edição aplicada: `gatilho` e `acao` trocam inteiros; `travas` troca só o que veio. Lança `ErroDeRegra`. */
export function aplicarEdicao(atual: Regra, entrada: unknown, agora: number, contas: ContasDoWorker = { conhecidas: [], primeira: null }): Regra {
  if (!ehObjeto(entrada)) throw new ErroDeRegra("Mande um objeto JSON com o que mudar: `nome`, `ligada`, `gatilho`, `acao`, `travas` e/ou `contas`.");
  const extra = Object.keys(entrada).filter((k) => !["nome", "ligada", "gatilho", "acao", "travas", "contas"].includes(k));
  if (extra.length > 0) throw new ErroDeRegra(`Campo desconhecido (${crases(extra)}). Dá para mudar \`nome\`, \`ligada\`, \`gatilho\`, \`acao\`, \`travas\` e \`contas\`.`);
  if (Object.keys(entrada).length === 0) throw new ErroDeRegra("Nada para mudar: mande ao menos um campo.");
  const novasContas = "contas" in entrada ? normalizarContas(entrada.contas, contas) : atual.contas;
  const gatilho = "gatilho" in entrada ? normalizarGatilho(entrada.gatilho) : atual.gatilho;
  const acao = "acao" in entrada ? normalizarAcaoDoGatilho(gatilho, entrada.acao) : atual.acao;
  conferirPar(gatilho, acao);
  return {
    id: atual.id,
    criada_em: atual.criada_em,
    ...(novasContas ? { contas: novasContas } : {}),
    nome: "nome" in entrada ? normalizarNome(entrada.nome) : atual.nome,
    ligada: "ligada" in entrada ? normalizarLigada(entrada.ligada, atual.ligada) : atual.ligada,
    gatilho,
    acao,
    travas: "travas" in entrada ? normalizarTravas(entrada.travas, agora, atual.travas) : atual.travas,
  };
}

// ---- casamento ----

/** O gatilho casa com este evento? Só olha o tipo e o conteúdo; as travas são de outra etapa. */
export function gatilhoCasa(gatilho: Gatilho, evento: Pick<NovoEvento, "tipo" | "payload" | "texto" | "comentario">): boolean {
  if (gatilho.tipo === "postback") return evento.tipo === "postback" && evento.payload === gatilho.payload;
  if (gatilho.tipo === "quick_reply") return evento.tipo === "quick_reply" && evento.payload === gatilho.payload;
  if (gatilho.tipo === "palavra_comentario") {
    if (evento.tipo !== "comentario" || evento.comentario === undefined) return false;
    if (gatilho.posts !== "todos" && !(evento.comentario.midia_id !== null && gatilho.posts.includes(evento.comentario.midia_id))) return false;
    if (gatilho.qualquer) return true;
    return palavrasCasam(gatilho.palavras, gatilho.modo, evento.texto);
  }
  // Palavra-chave: só a mensagem que a pessoa escreveu (o toque numa resposta rápida é do gatilho `quick_reply`).
  if (evento.tipo !== "mensagem") return false;
  return palavrasCasam(gatilho.palavras, gatilho.modo, evento.texto);
}

function palavrasCasam(palavras: readonly string[], modo: "contem" | "igual", bruto: string | null): boolean {
  if (bruto === null) return false;
  const texto = normalizarTexto(bruto);
  if (texto === "") return false;
  if (modo === "igual") return palavras.some((p) => normalizarTexto(p) === texto);
  const cercado = ` ${texto} `;
  return palavras.some((p) => cercado.includes(` ${normalizarTexto(p)} `));
}
