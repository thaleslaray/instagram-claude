// 0.6.0: a autorização em massa. O dono da conta diz sim UMA vez, no formulário do app (ig_autorizar_respostas), e o Claude
// passa a responder DMs de texto sem formulário, dentro de um limite e de um prazo que o dono escolheu ali.
//
// Só vive em memória deste processo (a cópia do Claude Code): reiniciar o servidor encerra a autorização, e uma cópia sem
// formulário nunca a tem. Só uma ativa por vez; uma nova substitui a anterior. Uma resposta por pessoa (IGSID) por autorização.
// O limite e o prazo são conferidos antes de cada envio. O registro de ações (acoes.jsonl) leva só números, nunca o texto
// das instruções nem o das respostas.

import { randomBytes } from "node:crypto";
import type { RegistroAcoes } from "./registro-acoes.ts";

export const LIMITE_PADRAO = 300;
export const LIMITE_MAXIMO = 500;
export const HORAS_PADRAO = 3;
export const HORAS_MAXIMAS = 12;
export const MAXIMO_DE_CARACTERES_DAS_INSTRUCOES = 2_000;

export type MotivoDoFim = "parada" | "vencida" | "esgotada" | "substituida";

export interface Respondido {
  usuario_id: string;
  /** `@fulano`, quando a conversa trouxe o @ (é dado de terceiro). */
  username: string | null;
  quando: number;
}

interface Autorizacao {
  id: string;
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
  ativa: boolean;
  /** Por que acabou (só quando não está ativa). */
  encerrada_por?: MotivoDoFim;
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
  #atual: Autorizacao | undefined;

  constructor(registro: RegistroAcoes, agora: () => number = Date.now) {
    this.#registro = registro;
    this.#agora = agora;
  }

  /** Cria a autorização (a anterior, se houver e ainda ativa, acaba agora). `pedido` é o id do formulário que a liberou. */
  async criar(dados: { instrucoes: string; limite: number; horas: number; pedido?: string }): Promise<Retrato> {
    await this.#conferirPrazo();
    const anterior = this.#atual;
    const anteriorAtiva = anterior !== undefined && anterior.fim === undefined;
    if (anteriorAtiva) anterior.fim = "substituida";
    const agora = this.#agora();
    const nova: Autorizacao = {
      id: randomBytes(4).toString("hex"),
      instrucoes: dados.instrucoes,
      limite: dados.limite,
      horas: dados.horas,
      criadaEm: agora,
      ateMs: agora + dados.horas * 3_600_000,
      usadas: 0,
      respondidos: new Map(),
      emUso: new Set(),
      fim: undefined,
    };
    this.#atual = nova;
    if (anteriorAtiva) await this.#registro.gravar({ evento: "autorizacao_encerrada", autorizacao: anterior.id, motivo: "substituida", usadas: anterior.usadas, limite: anterior.limite });
    await this.#registro.gravar({
      evento: "autorizacao_criada",
      autorizacao: nova.id,
      ...(dados.pedido ? { pedido: dados.pedido } : {}),
      limite: nova.limite,
      horas: nova.horas,
      caracteres_das_instrucoes: [...nova.instrucoes].length,
      ...(anteriorAtiva ? { substituiu: anterior.id } : {}),
    });
    return this.#retrato(nova);
  }

  /** A autorização ativa agora (venceu e esgotou são conferidos aqui), ou undefined. */
  async ativa(): Promise<Retrato | undefined> {
    await this.#conferirPrazo();
    const a = this.#atual;
    return a && a.fim === undefined ? this.#retrato(a) : undefined;
  }

  /** A última autorização, ativa ou já encerrada (para o estado e para a frase de "sem autorização ativa"). */
  async ultima(): Promise<Retrato | undefined> {
    await this.#conferirPrazo();
    return this.#atual ? this.#retrato(this.#atual) : undefined;
  }

  /**
   * Confere limite, prazo e "uma por pessoa" e RESERVA a vaga desta pessoa (sem reservar, dois envios em paralelo passariam do
   * limite). Quem reservou chama `confirmarEnvio` se o envio deu certo, ou `liberar` se não deu.
   */
  async reservar(usuarioId: string): Promise<Reserva> {
    await this.#conferirPrazo();
    return this.#reservarAgora(usuarioId);
  }

  /** Só confere, sem reservar (para pular um item antes de gastar chamadas na Meta). */
  async conferir(usuarioId: string): Promise<Reserva> {
    await this.#conferirPrazo();
    return this.#reservarAgora(usuarioId, false);
  }

  #reservarAgora(usuarioId: string, reservar = true): Reserva {
    const a = this.#atual;
    if (!a) return { ok: false, motivo: "não há autorização ativa", definitivo: true };
    if (a.fim !== undefined) return { ok: false, motivo: FRASE_DO_FIM[a.fim], definitivo: true };
    if (a.respondidos.has(usuarioId) || a.emUso.has(usuarioId)) return { ok: false, motivo: "já respondida nesta autorização", definitivo: false };
    if (a.usadas + a.emUso.size >= a.limite) return { ok: false, motivo: `o limite de ${a.limite} respostas desta autorização foi atingido`, definitivo: a.usadas >= a.limite };
    if (reservar) a.emUso.add(usuarioId);
    return { ok: true };
  }

  /** O envio deu certo: conta na autorização e marca a pessoa como respondida. Ao bater o limite, a autorização acaba. */
  async confirmarEnvio(usuarioId: string, username: string | null): Promise<Retrato | undefined> {
    const a = this.#atual;
    if (!a) return undefined;
    a.emUso.delete(usuarioId);
    a.respondidos.set(usuarioId, { usuario_id: usuarioId, username, quando: this.#agora() });
    a.usadas++;
    if (a.fim === undefined && a.usadas >= a.limite) {
      a.fim = "esgotada";
      await this.#registro.gravar({ evento: "autorizacao_encerrada", autorizacao: a.id, motivo: "esgotada", usadas: a.usadas, limite: a.limite });
    }
    return this.#retrato(a);
  }

  /** O envio não deu certo: a pessoa pode ser tentada de novo e a vaga volta. */
  liberar(usuarioId: string): void {
    this.#atual?.emUso.delete(usuarioId);
  }

  /** Encerra a autorização ativa na hora. Devolve como ficou, ou undefined se não havia nenhuma ativa. */
  async parar(): Promise<Retrato | undefined> {
    await this.#conferirPrazo();
    const a = this.#atual;
    if (!a || a.fim !== undefined) return undefined;
    a.fim = "parada";
    await this.#registro.gravar({ evento: "autorizacao_encerrada", autorizacao: a.id, motivo: "parada", usadas: a.usadas, limite: a.limite });
    return this.#retrato(a);
  }

  async #conferirPrazo(): Promise<void> {
    const a = this.#atual;
    if (a && a.fim === undefined && this.#agora() >= a.ateMs) {
      a.fim = "vencida";
      await this.#registro.gravar({ evento: "autorizacao_encerrada", autorizacao: a.id, motivo: "vencida", usadas: a.usadas, limite: a.limite });
    }
  }

  #retrato(a: Autorizacao): Retrato {
    return {
      id: a.id,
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
