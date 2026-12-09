// Os posts agendados, em SQLite (o mesmo Durable Object da fila). Só guarda e decide o que é atômico (quem pega qual agendado, quando
// ele passa para "publicando"); a conversa com a Graph é do publicador (publicador.ts). O horário vai em UTC (milissegundos) junto do
// fuso de quem agendou, só para as frases.

import type { PedidoDePublicacao, TipoDePublicacao } from "./agendamento.ts";
import type { Sql } from "./tipos.ts";

export type EstadoDoAgendamento = "agendado" | "processando" | "publicado" | "falhou";
/** Em que passo está o agendado que já começou: containers criados e esperando, ou na hora de publicar (sem volta). */
export type FaseDoAgendamento = "filhos" | "container" | "publicando";

const CINCO_MINUTOS_MS = 5 * 60 * 1000;
const TRINTA_DIAS_MS = 30 * 24 * 60 * 60 * 1000;
export const MAXIMO_DE_AGENDADOS_ATIVOS = 300;

export interface Agendamento {
  id: string;
  conta_id: string;
  arroba: string | null;
  tipo: TipoDePublicacao;
  pedido: PedidoDePublicacao;
  /** Milissegundos desde 1970 (UTC). */
  quando: number;
  fuso: string;
  estado: EstadoDoAgendamento;
  fase: FaseDoAgendamento | null;
  /** Os containers já criados: `filhos` (carrossel) e `container` (o que se publica). */
  containers: { filhos?: string[]; container?: string };
  tentativas: number;
  /** Quando o publicador deve olhar este agendado de novo. */
  proxima_em: number;
  inicio_da_tentativa: number | null;
  trava_ate: number | null;
  motivo: string | null;
  midia_id: string | null;
  permalink: string | null;
  criado_em: number;
  atualizado_em: number;
  publicado_em: number | null;
}

export interface NovoAgendamento {
  conta_id: string;
  arroba: string | null;
  pedido: PedidoDePublicacao;
  quando: number;
  fuso: string;
}

/** O que `GET /agendamentos` mostra de cada um (nunca os endereços das mídias nem o corpo inteiro da legenda). */
export interface VisaoDoAgendamento {
  id: string;
  conta: string;
  arroba: string | null;
  tipo: TipoDePublicacao;
  itens: number;
  legenda: string | null;
  quando: string;
  fuso: string;
  estado: EstadoDoAgendamento;
  tentativas: number;
  motivo?: string;
  midia_id?: string;
  permalink?: string;
  publicado_em?: string;
  criado_em: string;
}

const MAXIMO_DA_LEGENDA_NA_LISTA = 200;

export function visaoDe(a: Agendamento): VisaoDoAgendamento {
  const legenda = a.pedido.legenda ?? null;
  return {
    id: a.id,
    conta: a.conta_id,
    arroba: a.arroba,
    tipo: a.tipo,
    itens: a.pedido.itens.length,
    legenda: legenda === null ? null : [...legenda].length > MAXIMO_DA_LEGENDA_NA_LISTA ? `${[...legenda].slice(0, MAXIMO_DA_LEGENDA_NA_LISTA).join("")}…` : legenda,
    quando: new Date(a.quando).toISOString(),
    fuso: a.fuso,
    estado: a.estado,
    tentativas: a.tentativas,
    ...(a.motivo ? { motivo: a.motivo } : {}),
    ...(a.midia_id ? { midia_id: a.midia_id } : {}),
    ...(a.permalink ? { permalink: a.permalink } : {}),
    ...(a.publicado_em !== null ? { publicado_em: new Date(a.publicado_em).toISOString() } : {}),
    criado_em: new Date(a.criado_em).toISOString(),
  };
}

const numeroOuNulo = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const textoOuNulo = (v: unknown): string | null => (typeof v === "string" ? v : null);

function deLinha(l: Record<string, unknown>): Agendamento {
  return {
    id: String(l.id),
    conta_id: String(l.conta_id),
    arroba: textoOuNulo(l.arroba),
    tipo: String(l.tipo) as TipoDePublicacao,
    pedido: JSON.parse(String(l.pedido)) as PedidoDePublicacao,
    quando: Number(l.quando),
    fuso: String(l.fuso),
    estado: String(l.estado) as EstadoDoAgendamento,
    fase: textoOuNulo(l.fase) as FaseDoAgendamento | null,
    containers: JSON.parse(String(l.containers ?? "{}")) as Agendamento["containers"],
    tentativas: Number(l.tentativas),
    proxima_em: Number(l.proxima_em),
    inicio_da_tentativa: numeroOuNulo(l.inicio_da_tentativa),
    trava_ate: numeroOuNulo(l.trava_ate),
    motivo: textoOuNulo(l.motivo),
    midia_id: textoOuNulo(l.midia_id),
    permalink: textoOuNulo(l.permalink),
    criado_em: Number(l.criado_em),
    atualizado_em: Number(l.atualizado_em),
    publicado_em: numeroOuNulo(l.publicado_em),
  };
}

/** O que o publicador pode mudar num agendado. */
export type Mudancas = Partial<Pick<Agendamento, "estado" | "fase" | "containers" | "tentativas" | "proxima_em" | "inicio_da_tentativa" | "trava_ate" | "motivo" | "midia_id" | "permalink" | "publicado_em">>;

export class RepositorioDeAgendamentos {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS agendamentos(
      id TEXT PRIMARY KEY,
      conta_id TEXT NOT NULL,
      arroba TEXT,
      tipo TEXT NOT NULL,
      pedido TEXT NOT NULL,
      quando INTEGER NOT NULL,
      fuso TEXT NOT NULL,
      estado TEXT NOT NULL,
      fase TEXT,
      containers TEXT NOT NULL DEFAULT '{}',
      tentativas INTEGER NOT NULL DEFAULT 0,
      proxima_em INTEGER NOT NULL,
      inicio_da_tentativa INTEGER,
      trava_ate INTEGER,
      motivo TEXT,
      midia_id TEXT,
      permalink TEXT,
      criado_em INTEGER NOT NULL,
      atualizado_em INTEGER NOT NULL,
      publicado_em INTEGER
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS agendamentos_pendentes ON agendamentos(estado, proxima_em)");
    sql.exec("CREATE INDEX IF NOT EXISTS agendamentos_conta ON agendamentos(conta_id, quando)");
  }

  criar(dados: NovoAgendamento, id: string, agora: number): Agendamento {
    this.#sql.exec(
      "INSERT INTO agendamentos(id, conta_id, arroba, tipo, pedido, quando, fuso, estado, proxima_em, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, ?, 'agendado', ?, ?, ?)",
      id,
      dados.conta_id,
      dados.arroba,
      dados.pedido.tipo,
      JSON.stringify(dados.pedido),
      dados.quando,
      dados.fuso,
      dados.quando,
      agora,
      agora,
    );
    return this.obter(id)!;
  }

  obter(id: string): Agendamento | null {
    const l = this.#sql.exec("SELECT * FROM agendamentos WHERE id = ?", id).toArray()[0];
    return l ? deLinha(l) : null;
  }

  /** Quem ainda vai sair vem primeiro, do mais próximo ao mais distante; depois o que já passou, do mais recente ao mais antigo. `estado` aceita "ativos" (agendado e processando). */
  listar(filtro: { conta?: string; estado?: EstadoDoAgendamento | "ativos"; limite: number }): Agendamento[] {
    const onde: string[] = [];
    const valores: unknown[] = [];
    if (filtro.conta) {
      onde.push("conta_id = ?");
      valores.push(filtro.conta);
    }
    if (filtro.estado === "ativos") onde.push("estado IN ('agendado','processando')");
    else if (filtro.estado) {
      onde.push("estado = ?");
      valores.push(filtro.estado);
    }
    const quais = onde.length > 0 ? `WHERE ${onde.join(" AND ")}` : "";
    return this.#sql
      .exec(`SELECT * FROM agendamentos ${quais} ORDER BY CASE WHEN estado IN ('agendado','processando') THEN 0 ELSE 1 END, CASE WHEN estado IN ('agendado','processando') THEN quando END ASC, quando DESC LIMIT ?`, ...valores, filtro.limite)
      .toArray()
      .map(deLinha);
  }

  ativos(conta?: string): number {
    const l = conta
      ? this.#sql.exec("SELECT COUNT(*) AS n FROM agendamentos WHERE estado IN ('agendado','processando') AND conta_id = ?", conta)
      : this.#sql.exec("SELECT COUNT(*) AS n FROM agendamentos WHERE estado IN ('agendado','processando')");
    return Number(l.toArray()[0]?.n ?? 0);
  }

  apagar(id: string): boolean {
    return this.#sql.exec("DELETE FROM agendamentos WHERE id = ?", id).rowsWritten > 0;
  }

  /**
   * Muda o horário e/ou o pedido (a legenda). Vale para quem ainda não saiu: `agendado` e `falhou` (que volta a `agendado`, com as
   * tentativas zeradas). Devolve null quando não pode (quem está sendo publicado ou já saiu).
   */
  reagendar(id: string, mudancas: { quando?: number; fuso?: string; pedido?: PedidoDePublicacao }, agora: number): Agendamento | null {
    const a = this.obter(id);
    if (!a || (a.estado !== "agendado" && a.estado !== "falhou")) return null;
    const quando = mudancas.quando ?? a.quando;
    this.#sql.exec(
      "UPDATE agendamentos SET quando = ?, fuso = ?, pedido = ?, estado = 'agendado', fase = NULL, containers = '{}', tentativas = 0, proxima_em = ?, inicio_da_tentativa = NULL, trava_ate = NULL, motivo = NULL, atualizado_em = ? WHERE id = ?",
      quando,
      mudancas.fuso ?? a.fuso,
      JSON.stringify(mudancas.pedido ?? a.pedido),
      quando,
      agora,
      id,
    );
    return this.obter(id);
  }

  /**
   * Pega, de uma vez e sem repetir, os agendados que já podem andar (a hora chegou ou a próxima consulta venceu) e que ninguém está
   * processando. Quem pega fica com a trava por 5 minutos: se o Worker cair no meio, a trava vence e o agendado volta à fila.
   */
  pegarVencidos(agora: number, maximo: number): Agendamento[] {
    const ids = this.#sql
      .exec("SELECT id FROM agendamentos WHERE estado IN ('agendado','processando') AND proxima_em <= ? AND (trava_ate IS NULL OR trava_ate < ?) ORDER BY proxima_em ASC LIMIT ?", agora, agora, maximo)
      .toArray()
      .map((l) => String(l.id));
    const pegos: Agendamento[] = [];
    for (const id of ids) {
      this.#sql.exec("UPDATE agendamentos SET trava_ate = ?, atualizado_em = ? WHERE id = ?", agora + CINCO_MINUTOS_MS, agora, id);
      pegos.push(this.obter(id)!);
    }
    return pegos;
  }

  atualizar(id: string, m: Mudancas, agora: number): Agendamento | null {
    const campos: string[] = [];
    const valores: unknown[] = [];
    const pôr = (coluna: string, valor: unknown): void => {
      campos.push(`${coluna} = ?`);
      valores.push(valor);
    };
    if (m.estado !== undefined) pôr("estado", m.estado);
    if (m.fase !== undefined) pôr("fase", m.fase);
    if (m.containers !== undefined) pôr("containers", JSON.stringify(m.containers));
    if (m.tentativas !== undefined) pôr("tentativas", m.tentativas);
    if (m.proxima_em !== undefined) pôr("proxima_em", m.proxima_em);
    if (m.inicio_da_tentativa !== undefined) pôr("inicio_da_tentativa", m.inicio_da_tentativa);
    if (m.trava_ate !== undefined) pôr("trava_ate", m.trava_ate);
    if (m.motivo !== undefined) pôr("motivo", m.motivo);
    if (m.midia_id !== undefined) pôr("midia_id", m.midia_id);
    if (m.permalink !== undefined) pôr("permalink", m.permalink);
    if (m.publicado_em !== undefined) pôr("publicado_em", m.publicado_em);
    pôr("atualizado_em", agora);
    const r = this.#sql.exec(`UPDATE agendamentos SET ${campos.join(", ")} WHERE id = ?`, ...valores, id);
    return r.rowsWritten > 0 ? this.obter(id) : null;
  }

  /**
   * O último passo antes da Meta publicar de verdade. Só passa se o agendado ainda existe (ninguém cancelou nem reagendou no meio):
   * a partir daqui não há volta, e uma falha de rede não pode virar tentativa nova (o post pode ter saído).
   */
  marcarPublicando(id: string, agora: number): boolean {
    const r = this.#sql.exec("UPDATE agendamentos SET fase = 'publicando', atualizado_em = ? WHERE id = ? AND estado IN ('agendado','processando') AND fase IS NOT 'publicando'", agora, id);
    return r.rowsWritten > 0;
  }

  /** Quantos saíram nas últimas 24 h por esta conta (a conta que o Worker mesmo fez; a Meta tem a dela). */
  publicadosNas24h(conta: string, agora: number): number {
    return Number(this.#sql.exec("SELECT COUNT(*) AS n FROM agendamentos WHERE conta_id = ? AND estado = 'publicado' AND publicado_em > ?", conta, agora - 24 * 60 * 60 * 1000).toArray()[0]?.n ?? 0);
  }

  /** Esquece o que já saiu ou falhou há mais de 30 dias. */
  limpar(agora: number): void {
    this.#sql.exec("DELETE FROM agendamentos WHERE estado IN ('publicado','falhou') AND atualizado_em < ?", agora - TRINTA_DIAS_MS);
  }
}
