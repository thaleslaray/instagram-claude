// A autorização em massa. O dono da conta diz sim UMA vez, no formulário do app (ig_autorizar_respostas), e o Claude passa a
// responder DMs de texto e comentários sem formulário, dentro de um limite e de um prazo que o dono escolheu ali.
//
// 0.8.0: UMA autorização só, para DMs e comentários de todos os posts (ou de uma lista deles). Uma nova substitui a anterior.
// O limite conta DMs e comentários juntos. Uma resposta por pessoa (IGSID) na DM e uma por comentário.
//
// 0.8.0: a autorização vive num ARQUIVO do usuário (autorizacao.json, permissão 600), não só na memória: reiniciar o servidor não a
// apaga, e várias cópias do servidor (Desktop e Claude Code, várias sessões) dividem o mesmo arquivo. Cada reserva de envio e cada
// confirmação passam por uma transação: trava de arquivo (criada com `wx`), leitura, mudança e escrita atômica (arquivo temporário e
// rename). Assim duas cópias não passam do limite nem respondem duas vezes à mesma pessoa. Os textos (instruções e modelo) ficam
// SÓ nesse arquivo: o registro de ações (acoes.jsonl) leva números, nunca o texto.
//
// 0.9.0: um terceiro escopo, `privado` (resposta no privado a um comentário, uma DM por PESSOA), desligado por padrão, e os botões
// ou o cartão que o dono aprovou no formulário e que valem para todos os envios de DM e de privado. Arquivos antigos (sem esses
// campos) continuam valendo: `privado` falso, sem modelo, sem botões.
//
// 0.10.0: várias contas. A autorização é UMA, com limite e prazo únicos, mas a contagem é por conta (500 em cada, por exemplo): o
// arquivo passa à `versao: 2`, com `{respondidas, reservas}` por conta marcada. O arquivo da `versao: 1` é lido e convertido para a conta
// atual (a primeira), sem perder o que já foi respondido. `daConta(id)` devolve uma visão da autorização com os olhos de uma conta só:
// é o que as ferramentas de cada conta usam, com a mesma interface de antes.
//
// Vencida ou parada: o arquivo é apagado. Esgotada: o arquivo fica, só como aviso de que acabou, até o prazo.

import { randomBytes } from "node:crypto";
import { pastaDeDados } from "./config.ts";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { log } from "./log.ts";
import { conferirEnfeites, type Botao, type ElementoDeCartao, type RespostaRapida } from "./botoes-e-cartao.ts";
import type { RegistroAcoes } from "./registro-acoes.ts";

export const LIMITE_PADRAO = 500;
export const LIMITE_MAXIMO = 1000;
export const HORAS_PADRAO = 6;
export const HORAS_MAXIMAS = 24;
export const MAXIMO_DE_CARACTERES_DAS_INSTRUCOES = 2_000;
/** Quantos posts a autorização aceita numa lista (cada um é conferido com a Meta antes do formulário). */
export const MAXIMO_DE_POSTS = 20;

/** Onde mora a autorização do dono (a mesma pasta do privados.json). Os testes e o autoteste passam outra. */
export const CAMINHO_AUTORIZACAO_PADRAO = join(pastaDeDados(), "autorizacao.json");

export type MotivoDoFim = "parada" | "vencida" | "esgotada" | "substituida";

/** O que uma resposta é: a DM de uma pessoa, o comentário de um post ou a DM em resposta a um comentário. Cada um tem a sua lista de "já respondidos". */
export type TipoDeItem = "dm" | "comentario" | "privado";

/** Quais posts valem para os comentários: todos os da conta ou só os desta lista. */
export type Publicacoes = "todos" | string[];

/** O marcador do texto modelo da resposta de comentário: vira o @ de quem comentou. */
export const MARCADOR_DO_USUARIO = "{usuario}";
/** Um @ do Instagram tem até 30 caracteres, só letras, números, ponto e sublinhado. */
export const MAXIMO_DO_ARROBA = 30;
const ARROBA_VALIDO = /^[A-Za-z0-9._]{1,30}$/;

/** O @ (sem o `@`) serve para entrar no texto público? Quem comentou é dado de terceiro: só entra o que tem o formato de um @. */
export const arrobaValido = (username: string | null | undefined): username is string => typeof username === "string" && ARROBA_VALIDO.test(username);

/** `{usuario}` e `@{usuario}` viram `@fulano` (sem `@` duplicado). Só troca a primeira ocorrência: o modelo tem uma só. */
export const montarResposta = (modelo: string, username: string): string => modelo.replace(/@?\{usuario\}/, () => `@${username}`);

/** Quantas vezes o marcador aparece no modelo. */
export const quantasVezesTemOMarcador = (modelo: string): number => modelo.split(MARCADOR_DO_USUARIO).length - 1;

/** O que o dono liberou. É o que o formulário mostra e o que fica no arquivo. */
export interface Escopo {
  /** Responder DMs de texto. */
  dm: boolean;
  /** Responder comentários de primeiro nível. */
  comentarios: boolean;
  /** 0.9.0: responder no privado (DM) a quem comentou, uma por pessoa. Desligado por padrão. */
  privado: boolean;
  /** Os posts valem para os comentários e para o privado. */
  posts: Publicacoes;
  /** O que responder e em que tom (DM; e comentário quando não há modelo). Vazio quando nada usa. */
  instrucoes: string;
  /** Texto fixo da resposta de comentário, com {usuario} uma vez; null quando o Claude escreve cada resposta. */
  modelo: string | null;
  /** 0.9.0: texto fixo da resposta no privado, com {nome} (some se não houver nome); null quando o Claude escreve cada texto. */
  modelo_privado: string | null;
  /** 0.9.0: botões com link que acompanham toda DM e todo privado (o texto vai acima deles); null sem botões. Não vale com `cartao`. */
  botoes: Botao[] | null;
  /** 0.9.0: cartão que sai no lugar do texto em toda DM e todo privado; null sem cartão. Não vale com `botoes`. */
  cartao: ElementoDeCartao[] | null;
  /** 0.10.0: respostas rápidas (quick replies) que acompanham todo texto de DM e de privado; null sem elas. Não valem com `botoes` nem `cartao`. */
  respostas_rapidas: RespostaRapida[] | null;
  limite: number;
  horas: number;
}

/** O que `criar` recebe: os campos da 0.9.0 podem faltar (valem como desligados). */
export type EscopoDeEntrada = Omit<Escopo, "privado" | "modelo_privado" | "botoes" | "cartao" | "respostas_rapidas"> & Partial<Pick<Escopo, "privado" | "modelo_privado" | "botoes" | "cartao" | "respostas_rapidas">>;

interface Resposta {
  t: TipoDeItem;
  /** O IGSID (DM) ou o id do comentário (comentário e privado). */
  id: string;
  /** `@fulano`, quando a conversa ou a listagem trouxe o @ (é dado de terceiro). */
  username: string | null;
  quando: number;
  /** Só no privado: quem comentou (a chave da pessoa), para uma DM por pessoa. */
  pessoa?: string;
}

interface Reserva {
  t: TipoDeItem;
  id: string;
  /** Só no privado: quem comentou. */
  pessoa?: string;
  /** Quando foi reservada (ms). Uma reserva velha demais é de um processo que caiu: deixa de contar. */
  ts: number;
}

/** O que cada conta marcada tem no arquivo: o que já respondeu e as vagas reservadas. */
interface DaConta {
  respondidas: Resposta[];
  reservas: Reserva[];
}

/** O que fica no arquivo (`versao: 2`; a 1 tinha `respondidas` e `reservas` soltas, de uma conta só). */
interface Gravado extends Escopo {
  versao: 2;
  id: string;
  criadaEm: number;
  ateMs: number;
  /** Só as contas marcadas, pelo IG ID. */
  contas: Record<string, DaConta>;
  /** Só "esgotada" fica no arquivo: parada e vencida apagam o arquivo. */
  fim?: "esgotada";
}

/** Como a autorização está, para as frases e para `ig_estado_da_autorizacao`. */
export interface Retrato extends Escopo {
  id: string;
  ativa: boolean;
  /** 0.10.0: os IDs das contas que a autorização libera. */
  contas: string[];
  /** 0.10.0: a contagem de cada conta (o limite vale para cada uma). `usadas` e `restantes` abaixo são a soma, ou os da conta, numa visão de uma conta. */
  por_conta: Array<{ conta: string; usadas: number; restantes: number }>;
  /** Por que acabou (só quando não está ativa). */
  encerrada_por?: MotivoDoFim;
  usadas: number;
  restantes: number;
  criada_em: string;
  ate: string;
  /** As DMs respondidas. */
  respondidos: Array<{ usuario_id: string; username: string | null; quando: string }>;
  /** Os comentários respondidos (o `usuario_id` aqui é o id do comentário). */
  comentarios_respondidos: Array<{ usuario_id: string; username: string | null; quando: string }>;
  /** 0.9.0: as respostas no privado (o `usuario_id` aqui é o id do comentário). */
  privados_respondidos: Array<{ usuario_id: string; username: string | null; quando: string }>;
}

export type Reservado = { ok: true; /** A autorização que deu a vaga (quem confirma ou libera cita este id). */ id: string } | { ok: false; motivo: string; /** A autorização não vale mais para nenhum item (acabou, venceu, parou, ou não existe). */ definitivo: boolean };

const FRASE_DO_FIM: Record<MotivoDoFim, string> = {
  parada: "a autorização foi encerrada pelo dono",
  vencida: "o prazo da autorização acabou",
  esgotada: "o limite da autorização foi atingido",
  substituida: "a autorização foi trocada por outra",
};

/** O motivo de um comentário pulado no privado porque a pessoa já recebeu a DM dela (por outro comentário). */
export const MOTIVO_MESMA_PESSOA = "mesma pessoa: já recebeu uma resposta no privado";

/** Uma reserva de envio que ninguém confirmou nem liberou em 5 minutos é de um processo que caiu: deixa de contar. */
export const RESERVA_VALIDA_MS = 5 * 60_000;
/** Uma trava de arquivo mais velha que isto é de um processo que caiu: pode ser tomada. */
const TRAVA_VELHA_MS = 10_000;
/** Quanto esperar pela trava antes de desistir (as transações duram milissegundos). */
const ESPERA_MAXIMA_DA_TRAVA_MS = 15_000;

const VAZIA: DaConta = { respondidas: [], reservas: [] };
const daContaDe = (g: Gravado, conta: string): DaConta => g.contas[conta] ?? VAZIA;
const usadasDaConta = (g: Gravado, conta: string): number => daContaDe(g, conta).respondidas.length;
/** A soma das contas (com uma conta só, é o número dela). */
const usadasDe = (g: Gravado): number => Object.values(g.contas).reduce((soma, c) => soma + c.respondidas.length, 0);
const esgotadaNaConta = (g: Gravado, conta: string): boolean => usadasDaConta(g, conta) >= g.limite;
const reservasValidas = (g: Gravado, conta: string, agora: number): Reserva[] => daContaDe(g, conta).reservas.filter((r) => agora - r.ts < RESERVA_VALIDA_MS);
const vencida = (g: Gravado, agora: number): boolean => agora >= g.ateMs;

const ehTexto = (v: unknown): v is string => typeof v === "string";
const ehNumero = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * O que foi lido do arquivo: confere o formato inteiro. Arquivo fora do formato é tratado como "sem autorização" (nunca libera nada).
 * A `versao: 1` (uma conta só) vira `versao: 2` na memória, na conta padrão; sem conta padrão (a partida ainda não achou nenhuma), devolve
 * null e o arquivo fica como está.
 */
function lerGravado(bruto: unknown, contaPadrao: string | null): Gravado | null {
  if (typeof bruto !== "object" || bruto === null) return null;
  const g = bruto as Record<string, unknown>;
  const posts = g.posts === "todos" || (Array.isArray(g.posts) && g.posts.every(ehTexto)) ? (g.posts as Publicacoes) : null;
  if ((g.versao !== 1 && g.versao !== 2) || !ehTexto(g.id) || typeof g.dm !== "boolean" || typeof g.comentarios !== "boolean" || posts === null) return null;
  if (!ehTexto(g.instrucoes) || !(g.modelo === null || ehTexto(g.modelo)) || !ehNumero(g.limite) || !ehNumero(g.horas) || !ehNumero(g.criadaEm) || !ehNumero(g.ateMs)) return null;
  const tipoValido = (t: unknown) => t === "dm" || t === "comentario" || t === "privado";
  const respostasValidas = (lista: unknown): lista is Resposta[] =>
    Array.isArray(lista) && lista.every((r: unknown) => typeof r === "object" && r !== null && tipoValido((r as Resposta).t) && ehTexto((r as Resposta).id) && ehNumero((r as Resposta).quando) && ((r as Resposta).pessoa === undefined || ehTexto((r as Resposta).pessoa)));
  const reservasValidasNoArquivo = (lista: unknown): lista is Reserva[] =>
    Array.isArray(lista) && lista.every((r: unknown) => typeof r === "object" && r !== null && tipoValido((r as Reserva).t) && ehTexto((r as Reserva).id) && ehNumero((r as Reserva).ts) && ((r as Reserva).pessoa === undefined || ehTexto((r as Reserva).pessoa)));
  let contas: Record<string, DaConta>;
  if (g.versao === 1) {
    if (!respostasValidas(g.respondidas) || !reservasValidasNoArquivo(g.reservas)) return null;
    if (contaPadrao === null) return null;
    contas = { [contaPadrao]: { respondidas: g.respondidas, reservas: g.reservas } };
  } else {
    if (typeof g.contas !== "object" || g.contas === null || Array.isArray(g.contas)) return null;
    contas = {};
    for (const [id, c] of Object.entries(g.contas as Record<string, unknown>)) {
      const o = typeof c === "object" && c !== null ? (c as Record<string, unknown>) : {};
      if (!/^\d+$/.test(id) || !respostasValidas(o.respondidas) || !reservasValidasNoArquivo(o.reservas)) return null;
      contas[id] = { respondidas: o.respondidas, reservas: o.reservas };
    }
    if (Object.keys(contas).length === 0) return null;
  }
  if (g.fim !== undefined && g.fim !== "esgotada") return null;
  // 0.9.0: campos novos. Ausentes (arquivo da 0.8) valem como desligados; presentes, precisam ter a forma certa.
  if (g.privado !== undefined && typeof g.privado !== "boolean") return null;
  if (g.modelo_privado !== undefined && !(g.modelo_privado === null || ehTexto(g.modelo_privado))) return null;
  const botoes = g.botoes ?? null;
  const cartao = g.cartao ?? null;
  const respostasRapidas = g.respostas_rapidas ?? null;
  try {
    // Quem grava (`criar`) já conferiu; aqui só garante que um arquivo mexido à mão não solta um botão fora das regras.
    if (botoes !== null && (conferirEnfeites({ botoes }).botoes === undefined)) return null;
    if (cartao !== null && (conferirEnfeites({ cartao }).cartao === undefined)) return null;
    if (botoes !== null && cartao !== null) return null;
    // 0.10.0: campo novo; ausente (arquivo da 0.9) vale como desligado. Sozinho: não vale junto de botões nem de cartão.
    if (respostasRapidas !== null) {
      if (botoes !== null || cartao !== null) return null;
      if (conferirEnfeites({ respostas_rapidas: respostasRapidas }).respostas_rapidas === undefined) return null;
    }
  } catch {
    return null;
  }
  const { respondidas: _r, reservas: _s, ...resto } = g;
  return { ...resto, versao: 2, contas, privado: g.privado ?? false, modelo_privado: g.modelo_privado ?? null, botoes, cartao, respostas_rapidas: respostasRapidas } as unknown as Gravado;
}

/** O que as visões de uma conta (`daConta`) dividem com a autorização inteira: a fila de transações e a última autorização vista. */
interface EstadoCompartilhado {
  /** Transações deste processo, uma depois da outra (a trava de arquivo cuida das outras cópias). */
  fila: Promise<void>;
  /** A última autorização que este processo viu, para dizer como acabou quando o arquivo some. */
  ultimo: Retrato | undefined;
}

export class Autorizacoes {
  readonly caminho: string;
  readonly #registro: RegistroAcoes;
  readonly #agora: () => number;
  /** A conta de quem chama sem dizer qual (a primeira, ou a única). Com uma conta só, é ela; antes de a partida achar alguma, null. */
  readonly #contaPadrao: () => string | null;
  readonly #estado: EstadoCompartilhado;
  /** Numa visão de uma conta (`daConta`): qual. Na autorização inteira, undefined. */
  readonly #fixa: string | undefined;

  constructor(registro: RegistroAcoes, caminho: string = CAMINHO_AUTORIZACAO_PADRAO, agora: () => number = Date.now, contaPadrao: () => string | null = () => null, compartilhado?: EstadoCompartilhado, fixa?: string) {
    this.#registro = registro;
    this.caminho = caminho;
    this.#agora = agora;
    this.#contaPadrao = contaPadrao;
    this.#estado = compartilhado ?? { fila: Promise.resolve(), ultimo: undefined };
    this.#fixa = fixa;
  }

  /**
   * 0.10.0: a autorização vista por uma conta só. Mesma interface: `ativa()` só vale se a conta está marcada e ainda tem vaga, e
   * `reservar`, `confirmarEnvio`, `liberar` e `conferir` contam só nela. É o que cada ferramenta recebe em `ctx.autorizacoes`.
   */
  daConta(conta: string): Autorizacoes {
    return new Autorizacoes(this.#registro, this.caminho, this.#agora, this.#contaPadrao, this.#estado, conta);
  }

  /** A conta de uma operação: a pedida, a desta visão ou a padrão. */
  #conta(explicita?: string): string {
    const c = explicita ?? this.#fixa ?? this.#contaPadrao();
    if (c === null) throw new Error("Não sei de qual conta é esta autorização: a partida ainda não achou nenhuma conta.");
    return c;
  }

  /**
   * Cria a autorização (a anterior, se houver e ainda ativa, acaba agora). `pedido` é o id do formulário que a liberou; `contas` são os
   * IDs das contas liberadas (padrão: a conta padrão). O texto das instruções e o do modelo vão só para o arquivo; o registro leva os tamanhos.
   */
  async criar(dados: EscopoDeEntrada & { pedido?: string; contas?: readonly string[] }): Promise<Retrato> {
    const marcadas = dados.contas !== undefined && dados.contas.length > 0 ? [...new Set(dados.contas)] : [this.#conta()];
    return this.#transacao((g, agora) => {
      const anteriorAtiva = g !== undefined && g.fim === undefined && !vencida(g, agora);
      const nova: Gravado = {
        versao: 2,
        id: randomBytes(4).toString("hex"),
        dm: dados.dm,
        comentarios: dados.comentarios,
        privado: dados.privado ?? false,
        posts: dados.posts === "todos" ? "todos" : [...dados.posts],
        instrucoes: dados.instrucoes,
        modelo: dados.modelo,
        modelo_privado: dados.modelo_privado ?? null,
        botoes: dados.botoes ? dados.botoes.map((b) => ({ ...b })) : null,
        cartao: dados.cartao ? structuredClone(dados.cartao) : null,
        respostas_rapidas: dados.respostas_rapidas ? dados.respostas_rapidas.map((r) => ({ ...r })) : null,
        limite: dados.limite,
        horas: dados.horas,
        criadaEm: agora,
        ateMs: agora + dados.horas * 3_600_000,
        contas: Object.fromEntries(marcadas.map((id) => [id, { respondidas: [], reservas: [] }])),
      };
      const retrato = this.#retrato(nova, agora);
      this.#estado.ultimo = retrato;
      return {
        gravar: nova,
        resultado: this.#visao(retrato, nova, agora),
        eventos: [
          ...(anteriorAtiva ? [{ evento: "autorizacao_encerrada", autorizacao: g.id, motivo: "substituida", usadas: usadasDe(g), limite: g.limite }] : []),
          {
            evento: "autorizacao_criada",
            autorizacao: nova.id,
            ...(dados.pedido ? { pedido: dados.pedido } : {}),
            dm: nova.dm,
            comentarios: nova.comentarios,
            posts: nova.posts === "todos" ? "todos" : nova.posts,
            limite: nova.limite,
            horas: nova.horas,
            // Nunca o texto: só o tamanho.
            caracteres_das_instrucoes: [...nova.instrucoes].length,
            ...(nova.modelo !== null ? { caracteres_do_modelo: [...nova.modelo].length } : {}),
            // 0.9.0: só números, nunca o texto nem os endereços.
            ...(nova.privado ? { privado: true } : {}),
            ...(nova.modelo_privado !== null ? { caracteres_do_modelo_privado: [...nova.modelo_privado].length } : {}),
            ...(nova.botoes !== null ? { botoes: nova.botoes.length } : {}),
            ...(nova.cartao !== null ? { cartao: nova.cartao.length } : {}),
            ...(nova.respostas_rapidas !== null ? { respostas_rapidas: nova.respostas_rapidas.length } : {}),
            // 0.10.0: quantas contas (os IDs vão ao registro; os @ são dado do dono).
            ...(marcadas.length > 1 ? { contas: marcadas } : {}),
            ...(anteriorAtiva ? { substituiu: g.id } : {}),
          },
        ],
      };
    });
  }

  /**
   * Lê o arquivo ao subir: retoma a autorização se ainda está no prazo; vencida, apaga. Devolve a autorização ativa, se houver.
   * (Todas as outras operações também leem o arquivo na hora de usar: este é só o passo explícito da partida.)
   */
  async retomar(): Promise<Retrato | undefined> {
    return this.ativa();
  }

  /** A autorização ativa agora (venceu e esgotou são conferidos aqui), ou undefined. Numa visão de uma conta: só se ela está marcada e tem vaga. */
  async ativa(): Promise<Retrato | undefined> {
    const r = await this.#atual();
    return r?.ativa ? r : undefined;
  }

  /** A última autorização, ativa ou já encerrada (para o estado e para a frase de "sem autorização ativa"). */
  async ultima(): Promise<Retrato | undefined> {
    return this.#atual();
  }

  /**
   * Confere limite, prazo, escopo e "uma por pessoa" e RESERVA a vaga desta pessoa (sem reservar, dois envios em paralelo
   * passariam do limite, e duas cópias do servidor também). Quem reservou chama `confirmarEnvio` se o envio deu certo, ou
   * `liberar` se não deu. No tipo `comentario`, `usuarioId` é o id do comentário. O limite conta por conta.
   */
  async reservar(usuarioId: string, tipo: TipoDeItem = "dm", pessoa?: string, contaDoPedido?: string): Promise<Reservado> {
    const conta = this.#conta(contaDoPedido);
    return this.#transacao<Reservado>((g, agora) => {
      // Venceu desde a última vez que alguém olhou: apaga o arquivo e recusa.
      if (g && g.fim === undefined && vencida(g, agora)) {
        this.#estado.ultimo = { ...this.#retrato(g, agora), ativa: false, encerrada_por: "vencida" };
        return { gravar: null, resultado: { ok: false, motivo: FRASE_DO_FIM.vencida, definitivo: true }, eventos: this.#eventoDeVencida(g, agora) };
      }
      const motivo = this.#negar(g, agora, tipo, usuarioId, pessoa, conta);
      if (motivo) return { resultado: motivo };
      const dela = daContaDe(g!, conta);
      const novo: Gravado = { ...g!, contas: { ...g!.contas, [conta]: { ...dela, reservas: [...reservasValidas(g!, conta, agora), { t: tipo, id: usuarioId, ts: agora, ...(pessoa !== undefined ? { pessoa } : {}) }] } } };
      return { gravar: novo, resultado: { ok: true, id: g!.id } };
    });
  }

  /** Só confere, sem reservar (para pular um item antes de gastar chamadas na Meta). Não trava o arquivo. */
  async conferir(usuarioId: string, tipo: TipoDeItem = "dm", pessoa?: string, contaDoPedido?: string): Promise<Reservado> {
    const conta = this.#conta(contaDoPedido);
    const agora = this.#agora();
    const g = await this.#lerArquivo();
    // Venceu: a limpeza (apagar o arquivo, registrar) é de `#atual`.
    if (g && vencida(g, agora)) await this.#atual();
    return this.#negar(g, agora, tipo, usuarioId, pessoa, conta) ?? { ok: true, id: g!.id };
  }

  /** O envio deu certo: conta na autorização e marca a pessoa como respondida. Ao bater o limite em todas as contas, a autorização acaba. */
  async confirmarEnvio(usuarioId: string, username: string | null, tipo: TipoDeItem = "dm", autorizacao?: string, pessoa?: string, contaDoPedido?: string): Promise<Retrato | undefined> {
    const conta = this.#conta(contaDoPedido);
    return this.#transacao((g, agora) => {
      if (!g || (autorizacao !== undefined && g.id !== autorizacao) || g.contas[conta] === undefined) return { resultado: undefined };
      const dela = g.contas[conta]!;
      const reservas = dela.reservas.filter((r) => !(r.t === tipo && r.id === usuarioId));
      const respondidas = dela.respondidas.some((r) => r.t === tipo && r.id === usuarioId) ? dela.respondidas : [...dela.respondidas, { t: tipo, id: usuarioId, username, quando: agora, ...(pessoa !== undefined ? { pessoa } : {}) }];
      const novo: Gravado = { ...g, contas: { ...g.contas, [conta]: { respondidas, reservas } } };
      const eventos: Array<Record<string, unknown>> = [];
      if (novo.fim === undefined && Object.keys(novo.contas).every((id) => esgotadaNaConta(novo, id))) {
        novo.fim = "esgotada";
        novo.contas = Object.fromEntries(Object.entries(novo.contas).map(([id, c]) => [id, { ...c, reservas: [] }]));
        eventos.push({ evento: "autorizacao_encerrada", autorizacao: novo.id, motivo: "esgotada", usadas: usadasDe(novo), limite: novo.limite });
      }
      return { gravar: novo, resultado: this.#visao(this.#retrato(novo, agora), novo, agora), eventos };
    });
  }

  /** O envio não deu certo: a pessoa pode ser tentada de novo e a vaga volta. */
  async liberar(usuarioId: string, tipo: TipoDeItem = "dm", autorizacao?: string, contaDoPedido?: string): Promise<void> {
    const conta = this.#conta(contaDoPedido);
    await this.#transacao((g) => {
      if (!g || (autorizacao !== undefined && g.id !== autorizacao) || g.contas[conta] === undefined) return { resultado: undefined };
      const dela = g.contas[conta]!;
      return { gravar: { ...g, contas: { ...g.contas, [conta]: { ...dela, reservas: dela.reservas.filter((r) => !(r.t === tipo && r.id === usuarioId)) } } }, resultado: undefined };
    });
  }

  /** Encerra a autorização ativa na hora e apaga o arquivo (a de todas as contas). Devolve como ficou, ou undefined se não havia nenhuma ativa. */
  async parar(): Promise<Retrato | undefined> {
    return this.#transacao((g, agora) => {
      if (!g) return { resultado: undefined };
      // Esgotada ou vencida: já tinha acabado. Só limpa o arquivo.
      if (g.fim !== undefined || vencida(g, agora)) return { gravar: null, resultado: undefined, eventos: this.#eventoDeVencida(g, agora) };
      const resultado: Retrato = { ...this.#retrato(g, agora), ativa: false, encerrada_por: "parada" };
      this.#estado.ultimo = resultado;
      return { gravar: null, resultado, eventos: [{ evento: "autorizacao_encerrada", autorizacao: g.id, motivo: "parada", usadas: usadasDe(g), limite: g.limite }] };
    });
  }

  // ---- por dentro ----

  /** Por que este item não pode ser respondido agora; undefined se pode. */
  #negar(g: Gravado | undefined, agora: number, tipo: TipoDeItem, usuarioId: string, pessoa: string | undefined, conta: string): Extract<Reservado, { ok: false }> | undefined {
    if (!g) return { ok: false, motivo: "não há autorização ativa", definitivo: true };
    if (g.fim !== undefined) return { ok: false, motivo: FRASE_DO_FIM[g.fim], definitivo: true };
    if (vencida(g, agora)) return { ok: false, motivo: FRASE_DO_FIM.vencida, definitivo: true };
    if (g.contas[conta] === undefined) return { ok: false, motivo: "esta conta não está nesta autorização", definitivo: true };
    if (tipo === "dm" && !g.dm) return { ok: false, motivo: "esta autorização não libera responder DMs", definitivo: false };
    if (tipo === "comentario" && !g.comentarios) return { ok: false, motivo: "esta autorização não libera responder comentários", definitivo: false };
    if (tipo === "privado" && !g.privado) return { ok: false, motivo: "esta autorização não libera responder no privado", definitivo: false };
    const dela = daContaDe(g, conta);
    const emReserva = reservasValidas(g, conta, agora);
    if (dela.respondidas.some((r) => r.t === tipo && r.id === usuarioId) || emReserva.some((r) => r.t === tipo && r.id === usuarioId)) {
      return { ok: false, motivo: "já respondida nesta autorização", definitivo: false };
    }
    // Uma DM por PESSOA no privado: quem comentou várias vezes recebe só a primeira.
    if (tipo === "privado" && pessoa !== undefined && (dela.respondidas.some((r) => r.t === "privado" && r.pessoa === pessoa) || emReserva.some((r) => r.t === "privado" && r.pessoa === pessoa))) {
      return { ok: false, motivo: MOTIVO_MESMA_PESSOA, definitivo: false };
    }
    if (usadasDaConta(g, conta) + emReserva.length >= g.limite) return { ok: false, motivo: `o limite de ${g.limite} respostas desta autorização foi atingido`, definitivo: usadasDaConta(g, conta) >= g.limite };
    return undefined;
  }

  /** A autorização inteira, com a soma das contas. */
  #retrato(g: Gravado, agora: number): Retrato {
    const todas = Object.values(g.contas);
    const lista = (t: TipoDeItem) =>
      todas
        .flatMap((c) => c.respondidas)
        .filter((r) => r.t === t)
        .sort((a, b) => a.quando - b.quando)
        .map((r) => ({ usuario_id: r.id, username: r.username, quando: new Date(r.quando).toISOString() }));
    const ativa = g.fim === undefined && !vencida(g, agora);
    const porConta = Object.keys(g.contas).map((conta) => ({ conta, usadas: usadasDaConta(g, conta), restantes: Math.max(0, g.limite - usadasDaConta(g, conta)) }));
    return {
      id: g.id,
      ativa,
      ...(g.fim !== undefined ? { encerrada_por: g.fim } : vencida(g, agora) ? { encerrada_por: "vencida" as const } : {}),
      contas: Object.keys(g.contas),
      por_conta: porConta,
      dm: g.dm,
      comentarios: g.comentarios,
      privado: g.privado,
      posts: g.posts === "todos" ? "todos" : [...g.posts],
      instrucoes: g.instrucoes,
      modelo: g.modelo,
      modelo_privado: g.modelo_privado,
      botoes: g.botoes === null ? null : g.botoes.map((b) => ({ ...b })),
      cartao: g.cartao === null ? null : structuredClone(g.cartao),
      respostas_rapidas: g.respostas_rapidas === null ? null : g.respostas_rapidas.map((r) => ({ ...r })),
      limite: g.limite,
      horas: g.horas,
      usadas: usadasDe(g),
      restantes: porConta.reduce((soma, c) => soma + c.restantes, 0),
      criada_em: new Date(g.criadaEm).toISOString(),
      ate: new Date(g.ateMs).toISOString(),
      respondidos: lista("dm"),
      comentarios_respondidos: lista("comentario"),
      privados_respondidos: lista("privado"),
    };
  }

  /**
   * Como esta visão enxerga um retrato: a autorização inteira (sem conta fixa) ou só a conta dela. Na visão da conta, usadas, restantes e as
   * listas são as dela; `ativa` pede que ela esteja marcada e ainda tenha vaga; sem estar marcada, não é "ativa" nem "encerrada".
   */
  #visao(r: Retrato, g: Gravado, agora: number): Retrato {
    if (this.#fixa === undefined) return r;
    const conta = this.#fixa;
    const dela = g.contas[conta];
    if (dela === undefined) return { ...r, ativa: false, usadas: 0, restantes: 0, respondidos: [], comentarios_respondidos: [], privados_respondidos: [], por_conta: [] };
    const lista = (t: TipoDeItem) => dela.respondidas.filter((x) => x.t === t).map((x) => ({ usuario_id: x.id, username: x.username, quando: new Date(x.quando).toISOString() }));
    const usadas = dela.respondidas.length;
    const acabouNela = g.fim === undefined && !vencida(g, agora) && usadas >= g.limite;
    return {
      ...r,
      ativa: r.ativa && !acabouNela,
      ...(acabouNela ? { encerrada_por: "esgotada" as const } : {}),
      usadas,
      restantes: Math.max(0, g.limite - usadas),
      por_conta: r.por_conta.filter((c) => c.conta === conta),
      respondidos: lista("dm"),
      comentarios_respondidos: lista("comentario"),
      privados_respondidos: lista("privado"),
    };
  }

  #eventoDeVencida(g: Gravado, agora: number): Array<Record<string, unknown>> {
    return g.fim === undefined && vencida(g, agora) ? [{ evento: "autorizacao_encerrada", autorizacao: g.id, motivo: "vencida", usadas: usadasDe(g), limite: g.limite }] : [];
  }

  /** Lê o arquivo, sem travar (a escrita é atômica: o que se lê é sempre um arquivo inteiro). */
  async #lerArquivo(): Promise<Gravado | undefined> {
    let texto: string;
    try {
      texto = await readFile(this.caminho, "utf8");
    } catch (erro) {
      if ((erro as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw new Error(`Não consegui ler ${this.caminho}: ${erro instanceof Error ? erro.message : String(erro)}`);
    }
    let bruto: unknown;
    try {
      bruto = JSON.parse(texto);
    } catch {
      log(`[instagram-mcp] ${this.caminho} está ilegível: tratei como "sem autorização". Apague-o ou peça uma nova.`);
      return undefined;
    }
    const g = lerGravado(bruto, this.#contaPadrao());
    if (!g) log(`[instagram-mcp] ${this.caminho} está fora do formato (ou é de antes de a conta ser conhecida): tratei como "sem autorização". Apague-o ou peça uma nova.`);
    return g ?? undefined;
  }

  /** A autorização como está agora (ativa ou não). Se venceu, apaga o arquivo. Se o arquivo sumiu, diz como a última acabou. */
  async #atual(): Promise<Retrato | undefined> {
    const agora = this.#agora();
    const g = await this.#lerArquivo();
    if (g && !(vencida(g, agora))) {
      const r = this.#retrato(g, agora);
      this.#estado.ultimo = r;
      return this.#visao(r, g, agora);
    }
    if (g) {
      // Venceu (ativa ou esgotada): limpa o arquivo, se ainda é a mesma autorização.
      return this.#transacao((atual, t) => {
        if (!atual || atual.id !== g.id) return { resultado: this.#estado.ultimo };
        const r: Retrato = { ...this.#retrato(atual, t), ativa: false, encerrada_por: atual.fim ?? "vencida" };
        this.#estado.ultimo = r;
        return { gravar: null, resultado: r, eventos: this.#eventoDeVencida(atual, t) };
      });
    }
    // Sem arquivo: parada (por esta ou por outra cópia), vencida e apagada, ou nunca houve.
    const ultimo = this.#estado.ultimo;
    if (ultimo?.ativa) this.#estado.ultimo = { ...ultimo, ativa: false, encerrada_por: agora >= Date.parse(ultimo.ate) ? "vencida" : "parada" };
    return this.#estado.ultimo;
  }

  /** Uma transação: trava, lê, muda, escreve de forma atômica e solta. Os eventos vão ao registro depois de soltar a trava. */
  async #transacao<T>(corpo: (g: Gravado | undefined, agora: number) => { gravar?: Gravado | null; resultado: T; eventos?: Array<Record<string, unknown>> }): Promise<T> {
    const anterior = this.#estado.fila;
    let soltar!: () => void;
    this.#estado.fila = new Promise<void>((pronto) => (soltar = pronto));
    await anterior;
    let eventos: Array<Record<string, unknown>> = [];
    try {
      return await this.#comTrava(async (aindaMinha) => {
        const g = await this.#lerArquivo();
        const r = corpo(g, this.#agora());
        eventos = r.eventos ?? [];
        if (r.gravar !== undefined) {
          if (!(await aindaMinha())) throw new Error("Perdi a trava do arquivo da autorização no meio de uma mudança (outra cópia a tomou). Tente de novo. Nada foi mudado.");
          if (r.gravar === null) await rm(this.caminho, { force: true });
          else await this.#escrever(r.gravar);
        }
        return r.resultado;
      });
    } finally {
      soltar();
      for (const e of eventos) await this.#registro.gravar(e);
    }
  }

  /** Escrita atômica: arquivo temporário (permissão 600) e rename por cima do arquivo. */
  async #escrever(g: Gravado): Promise<void> {
    const temporario = `${this.caminho}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      await writeFile(temporario, `${JSON.stringify(g)}\n`, { mode: 0o600 });
      await rename(temporario, this.caminho);
    } catch (erro) {
      await rm(temporario, { force: true });
      throw erro;
    }
  }

  /**
   * A trava de arquivo: `autorizacao.json.lock`, criado com `wx` (só um processo consegue). Uma trava mais velha que 10 s é de um
   * processo que caiu e é tomada. `aindaMinha` diz se a trava ainda é esta (confere antes de escrever).
   */
  async #comTrava<T>(corpo: (aindaMinha: () => Promise<boolean>) => Promise<T>): Promise<T> {
    await mkdir(dirname(this.caminho), { recursive: true, mode: 0o700 });
    const trava = `${this.caminho}.lock`;
    const dono = randomBytes(8).toString("hex");
    const inicio = Date.now();
    for (;;) {
      try {
        const arquivo = await open(trava, "wx", 0o600);
        try {
          await arquivo.writeFile(dono);
        } finally {
          await arquivo.close();
        }
        break;
      } catch (erro) {
        if ((erro as NodeJS.ErrnoException).code !== "EEXIST") throw erro;
        try {
          const s = await stat(trava);
          if (Date.now() - s.mtimeMs > TRAVA_VELHA_MS) {
            await rm(trava, { force: true });
            continue;
          }
        } catch {
          continue; // sumiu entre o erro e o stat: tenta de novo
        }
        if (Date.now() - inicio > ESPERA_MAXIMA_DA_TRAVA_MS) throw new Error(`Não consegui a trava do arquivo da autorização (${trava}) em ${ESPERA_MAXIMA_DA_TRAVA_MS / 1000} s. Se nenhuma outra cópia está usando, apague esse arquivo.`);
        await new Promise((r) => setTimeout(r, 3 + Math.random() * 12));
      }
    }
    const aindaMinha = async (): Promise<boolean> => {
      try {
        return (await readFile(trava, "utf8")) === dono;
      } catch {
        return false;
      }
    };
    try {
      return await corpo(aindaMinha);
    } finally {
      if (await aindaMinha()) await rm(trava, { force: true });
    }
  }
}

/** O motivo do fim em português, para as frases. */
export const fraseDoFim = (motivo: MotivoDoFim): string => FRASE_DO_FIM[motivo];


/** Quanto tempo vale o que uma listagem viu (a última mensagem da pessoa e a conversa dela). */
export const VALIDADE_DO_VISTO_MS = 60 * 60_000;

export interface ConversaVista {
  conversa_id: string;
  username: string | null;
  /** Quando a pessoa escreveu a última mensagem (ms). */
  ultima_da_pessoa_ms: number;
  /** Quando a listagem viu isto (ms, no relógio do servidor). */
  visto_em: number;
}

/**
 * 0.6.0: o que `ig_listar_conversas` com `sem_resposta` viu de cada pessoa (IGSID): a conversa e a hora da última mensagem dela.
 * Só em memória. O envio autorizado usa isto no lugar da busca nas 100 conversas mais recentes, se o dado tiver até 60 minutos (a janela calculada de um dado antigo só pode ser menor que a real, nunca maior).
 * A janela de 24 h continua sendo conferida com este dado: só muda de onde ele vem.
 */
export class ConversasVistas {
  readonly #mapa = new Map<string, ConversaVista>();
  readonly #agora: () => number;

  constructor(agora: () => number = Date.now) {
    this.#agora = agora;
  }

  registrar(usuarioId: string, dados: { conversa_id: string; username: string | null; ultima_da_pessoa_ms: number }): void {
    this.#mapa.set(usuarioId, { ...dados, visto_em: this.#agora() });
  }

  /** O que foi visto desta pessoa; `fresca` diz se ainda vale (até 60 minutos). */
  obter(usuarioId: string): { vista: ConversaVista; fresca: boolean } | undefined {
    const vista = this.#mapa.get(usuarioId);
    return vista ? { vista, fresca: this.#agora() - vista.visto_em <= VALIDADE_DO_VISTO_MS } : undefined;
  }
}

/** Quanto tempo vale o que uma listagem de comentários viu (a mesma validade das conversas). */
export const VALIDADE_DO_COMENTARIO_VISTO_MS = VALIDADE_DO_VISTO_MS;

export interface ComentarioVisto {
  /** A publicação da listagem (o comentário é de primeiro nível dela). */
  midia_id: string;
  /** O @ de quem comentou, sem o `@` (dado de terceiro). */
  username: string | null;
  oculto: boolean;
  /**
   * A conta já respondeu este comentário? Vem das respostas que a listagem trouxe. `null` quando não dá para saber (o @ da conta
   * não era conhecido, ou a lista de respostas veio cortada e a conta não estava nela): aí o envio lê o comentário de novo.
   */
  ja_respondeu: boolean | null;
  /** 0.9.0: quando o comentário foi feito (ms), para o prazo de 7 dias do privado; null se a Meta não disse. */
  timestamp_ms?: number | null;
  /** Quando a listagem viu isto (ms, no relógio do servidor). */
  visto_em: number;
}

/**
 * 0.7.0: o que `ig_listar_comentarios` viu de cada comentário (id, autor, publicação, se está oculto, se a conta já respondeu).
 * Só em memória. O envio autorizado usa isto, se o dado tiver até 60 minutos, e assim cada resposta custa uma chamada só à Meta
 * (o envio). Sem o dado, o envio lê o comentário uma vez (duas chamadas por comentário).
 */
export class ComentariosVistos {
  readonly #mapa = new Map<string, ComentarioVisto>();
  readonly #agora: () => number;

  constructor(agora: () => number = Date.now) {
    this.#agora = agora;
  }

  registrar(comentarioId: string, dados: Omit<ComentarioVisto, "visto_em">): void {
    this.#mapa.set(comentarioId, { ...dados, visto_em: this.#agora() });
  }

  /** O que foi visto deste comentário; `fresco` diz se ainda vale (até 60 minutos). */
  obter(comentarioId: string): { visto: ComentarioVisto; fresco: boolean } | undefined {
    const visto = this.#mapa.get(comentarioId);
    return visto ? { visto, fresco: this.#agora() - visto.visto_em <= VALIDADE_DO_COMENTARIO_VISTO_MS } : undefined;
  }

  /** A conta acabou de responder este comentário (por aqui): a próxima autorização não o responde de novo. */
  marcarRespondido(comentarioId: string): void {
    const v = this.#mapa.get(comentarioId);
    if (v) v.ja_respondeu = true;
  }
}
