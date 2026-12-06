// 0.6.0: a autorização em massa. O dono da conta diz sim UMA vez, no formulário do app (ig_autorizar_respostas), e o Claude
// passa a responder DMs de texto sem formulário, dentro de um limite e de um prazo que o dono escolheu ali.
//
// Só vive em memória deste processo (a cópia do Claude Code): reiniciar o servidor encerra a autorização, e uma cópia sem
// formulário nunca a tem. Uma resposta por pessoa (IGSID) por autorização. O limite e o prazo são conferidos antes de cada
// envio. O registro de ações (acoes.jsonl) leva só números, nunca o texto das instruções nem o das respostas.
//
// 0.7.0: há dois tipos, independentes entre si: `dm` (a da 0.6.0, sem mudança) e `comentario` (resposta pública a comentários de
// UMA publicação, com um texto modelo que o dono aprova e onde o servidor só troca `{usuario}` pelo @ de quem comentou).
// Só uma ativa por tipo; uma nova do mesmo tipo substitui a anterior do mesmo tipo. No tipo `comentario`, a "pessoa" da
// regra "uma por pessoa" é o comentário: uma resposta por comentário.

import { randomBytes } from "node:crypto";
import type { RegistroAcoes } from "./registro-acoes.ts";

export const LIMITE_PADRAO = 300;
export const LIMITE_MAXIMO = 500;
export const HORAS_PADRAO = 3;
export const HORAS_MAXIMAS = 12;
export const MAXIMO_DE_CARACTERES_DAS_INSTRUCOES = 2_000;

export type MotivoDoFim = "parada" | "vencida" | "esgotada" | "substituida";

export type TipoDeAutorizacao = "dm" | "comentario";
export const TIPOS_DE_AUTORIZACAO: readonly TipoDeAutorizacao[] = ["dm", "comentario"];

/** O marcador do texto modelo da autorização de comentário: vira o @ de quem comentou. */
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

export interface Respondido {
  usuario_id: string;
  /** `@fulano`, quando a conversa trouxe o @ (é dado de terceiro). */
  username: string | null;
  quando: number;
}

/** O que só a autorização de comentário tem: de qual publicação, o texto modelo e o que mostrar do post. */
export interface DadosDeComentario {
  midia_id: string;
  modelo: string;
  permalink: string | null;
  /** O começo da legenda do post, só para o dono se situar. */
  legenda: string | null;
}

interface Autorizacao {
  id: string;
  tipo: TipoDeAutorizacao;
  comentario: DadosDeComentario | undefined;
  instrucoes: string;
  limite: number;
  horas: number;
  criadaEm: number;
  ateMs: number;
  usadas: number;
  respondidos: Map<string, Respondido>;
  /** IGSIDs com envio em andamento: contam no limite e não se repetem, mas só viram "respondido" se o envio der certo. */
  emUso: Set<string>;
  fim: MotivoDoFim | undefined;
}

/** Como a autorização está, para as frases e para `ig_estado_da_autorizacao`. */
export interface Retrato {
  id: string;
  tipo: TipoDeAutorizacao;
  /** Só no tipo `comentario`. */
  comentario?: DadosDeComentario;
  ativa: boolean;
  /** Por que acabou (só quando não está ativa). */
  encerrada_por?: MotivoDoFim;
  /** Só no tipo `dm` (no `comentario`, o texto é o modelo, e aqui vem vazio). */
  instrucoes: string;
  limite: number;
  horas: number;
  usadas: number;
  restantes: number;
  criada_em: string;
  ate: string;
  respondidos: Array<{ usuario_id: string; username: string | null; quando: string }>;
}

export type Reserva = { ok: true } | { ok: false; motivo: string; /** A autorização não vale mais para nenhum item (acabou, venceu, parou). */ definitivo: boolean };

const FRASE_DO_FIM: Record<MotivoDoFim, string> = {
  parada: "a autorização foi encerrada pelo dono",
  vencida: "o prazo da autorização acabou",
  esgotada: "o limite da autorização foi atingido",
  substituida: "a autorização foi trocada por outra",
};

export class Autorizacoes {
  readonly #registro: RegistroAcoes;
  readonly #agora: () => number;
  /** A última autorização de cada tipo (ativa ou já encerrada). Os tipos não se atrapalham. */
  readonly #atual = new Map<TipoDeAutorizacao, Autorizacao>();

  constructor(registro: RegistroAcoes, agora: () => number = Date.now) {
    this.#registro = registro;
    this.#agora = agora;
  }

  /**
   * Cria a autorização (a anterior do MESMO tipo, se houver e ainda ativa, acaba agora). `pedido` é o id do formulário que a liberou.
   * Sem `tipo`, é a de DM (a da 0.6.0). A de comentário leva `comentario` (a publicação e o modelo) e não leva instruções.
   */
  async criar(dados: { tipo?: TipoDeAutorizacao; instrucoes?: string; limite: number; horas: number; pedido?: string; comentario?: DadosDeComentario }): Promise<Retrato> {
    const tipo = dados.tipo ?? "dm";
    await this.#conferirPrazo(tipo);
    const anterior = this.#atual.get(tipo);
    const anteriorAtiva = anterior !== undefined && anterior.fim === undefined;
    if (anteriorAtiva) anterior.fim = "substituida";
    const agora = this.#agora();
    const nova: Autorizacao = {
      id: randomBytes(4).toString("hex"),
      tipo,
      comentario: tipo === "comentario" ? dados.comentario : undefined,
      instrucoes: dados.instrucoes ?? "",
      limite: dados.limite,
      horas: dados.horas,
      criadaEm: agora,
      ateMs: agora + dados.horas * 3_600_000,
      usadas: 0,
      respondidos: new Map(),
      emUso: new Set(),
      fim: undefined,
    };
    this.#atual.set(tipo, nova);
    if (anteriorAtiva) await this.#registro.gravar({ evento: "autorizacao_encerrada", tipo, autorizacao: anterior.id, motivo: "substituida", usadas: anterior.usadas, limite: anterior.limite });
    await this.#registro.gravar({
      evento: "autorizacao_criada",
      tipo,
      autorizacao: nova.id,
      ...(dados.pedido ? { pedido: dados.pedido } : {}),
      limite: nova.limite,
      horas: nova.horas,
      // Nunca o texto: só o tamanho (e, no comentário, de qual publicação).
      ...(tipo === "comentario" ? { midia: nova.comentario?.midia_id, caracteres_do_modelo: [...(nova.comentario?.modelo ?? "")].length } : { caracteres_das_instrucoes: [...nova.instrucoes].length }),
      ...(anteriorAtiva ? { substituiu: anterior.id } : {}),
    });
    return this.#retrato(nova);
  }

  /** A autorização ativa agora (venceu e esgotou são conferidos aqui), ou undefined. */
  async ativa(tipo: TipoDeAutorizacao = "dm"): Promise<Retrato | undefined> {
    await this.#conferirPrazo(tipo);
    const a = this.#atual.get(tipo);
    return a && a.fim === undefined ? this.#retrato(a) : undefined;
  }

  /** A última autorização do tipo, ativa ou já encerrada (para o estado e para a frase de "sem autorização ativa"). */
  async ultima(tipo: TipoDeAutorizacao = "dm"): Promise<Retrato | undefined> {
    await this.#conferirPrazo(tipo);
    const a = this.#atual.get(tipo);
    return a ? this.#retrato(a) : undefined;
  }

  /**
   * Confere limite, prazo e "uma por pessoa" e RESERVA a vaga desta pessoa (sem reservar, dois envios em paralelo passariam do
   * limite). Quem reservou chama `confirmarEnvio` se o envio deu certo, ou `liberar` se não deu.
   * No tipo `comentario`, `usuarioId` é o id do comentário.
   */
  async reservar(usuarioId: string, tipo: TipoDeAutorizacao = "dm"): Promise<Reserva> {
    await this.#conferirPrazo(tipo);
    return this.#reservarAgora(tipo, usuarioId);
  }

  /** Só confere, sem reservar (para pular um item antes de gastar chamadas na Meta). */
  async conferir(usuarioId: string, tipo: TipoDeAutorizacao = "dm"): Promise<Reserva> {
    await this.#conferirPrazo(tipo);
    return this.#reservarAgora(tipo, usuarioId, false);
  }

  #reservarAgora(tipo: TipoDeAutorizacao, usuarioId: string, reservar = true): Reserva {
    const a = this.#atual.get(tipo);
    if (!a) return { ok: false, motivo: "não há autorização ativa", definitivo: true };
    if (a.fim !== undefined) return { ok: false, motivo: FRASE_DO_FIM[a.fim], definitivo: true };
    if (a.respondidos.has(usuarioId) || a.emUso.has(usuarioId)) return { ok: false, motivo: "já respondida nesta autorização", definitivo: false };
    if (a.usadas + a.emUso.size >= a.limite) return { ok: false, motivo: `o limite de ${a.limite} respostas desta autorização foi atingido`, definitivo: a.usadas >= a.limite };
    if (reservar) a.emUso.add(usuarioId);
    return { ok: true };
  }

  /** O envio deu certo: conta na autorização e marca a pessoa como respondida. Ao bater o limite, a autorização acaba. */
  async confirmarEnvio(usuarioId: string, username: string | null, tipo: TipoDeAutorizacao = "dm"): Promise<Retrato | undefined> {
    const a = this.#atual.get(tipo);
    if (!a) return undefined;
    a.emUso.delete(usuarioId);
    a.respondidos.set(usuarioId, { usuario_id: usuarioId, username, quando: this.#agora() });
    a.usadas++;
    if (a.fim === undefined && a.usadas >= a.limite) {
      a.fim = "esgotada";
      await this.#registro.gravar({ evento: "autorizacao_encerrada", tipo, autorizacao: a.id, motivo: "esgotada", usadas: a.usadas, limite: a.limite });
    }
    return this.#retrato(a);
  }

  /** O envio não deu certo: a pessoa pode ser tentada de novo e a vaga volta. */
  liberar(usuarioId: string, tipo: TipoDeAutorizacao = "dm"): void {
    this.#atual.get(tipo)?.emUso.delete(usuarioId);
  }

  /** Encerra a autorização ativa do tipo na hora. Devolve como ficou, ou undefined se não havia nenhuma ativa. */
  async parar(tipo: TipoDeAutorizacao = "dm"): Promise<Retrato | undefined> {
    await this.#conferirPrazo(tipo);
    const a = this.#atual.get(tipo);
    if (!a || a.fim !== undefined) return undefined;
    a.fim = "parada";
    await this.#registro.gravar({ evento: "autorizacao_encerrada", tipo, autorizacao: a.id, motivo: "parada", usadas: a.usadas, limite: a.limite });
    return this.#retrato(a);
  }

  async #conferirPrazo(tipo: TipoDeAutorizacao): Promise<void> {
    const a = this.#atual.get(tipo);
    if (a && a.fim === undefined && this.#agora() >= a.ateMs) {
      a.fim = "vencida";
      await this.#registro.gravar({ evento: "autorizacao_encerrada", tipo, autorizacao: a.id, motivo: "vencida", usadas: a.usadas, limite: a.limite });
    }
  }

  #retrato(a: Autorizacao): Retrato {
    return {
      id: a.id,
      tipo: a.tipo,
      ...(a.comentario ? { comentario: a.comentario } : {}),
      ativa: a.fim === undefined,
      ...(a.fim !== undefined ? { encerrada_por: a.fim } : {}),
      instrucoes: a.instrucoes,
      limite: a.limite,
      horas: a.horas,
      usadas: a.usadas,
      restantes: Math.max(0, a.limite - a.usadas),
      criada_em: new Date(a.criadaEm).toISOString(),
      ate: new Date(a.ateMs).toISOString(),
      respondidos: [...a.respondidos.values()].map((r) => ({ usuario_id: r.usuario_id, username: r.username, quando: new Date(r.quando).toISOString() })),
    };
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
