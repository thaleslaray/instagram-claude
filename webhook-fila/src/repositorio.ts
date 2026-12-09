// A fila em SQLite (o Durable Object tem SQLite embutido). Só conhece SQL: quem chama é o Durable Object, e os testes
// usam o `node:sqlite` do Node com o mesmo SQL.

import type { DadosDoComentario, EventoDaFila, NovoEvento, Sql } from "./tipos.ts";

/** Um evento que entrou agora na fila (o reenvio da Meta, já guardado, não vem aqui): o que o motor de regras vai olhar. */
export interface EventoInserido {
  id: number;
  evento: NovoEvento;
}

export const SETE_DIAS_MS = 7 * 24 * 60 * 60 * 1000;
export const LIMITE_PADRAO = 50;
export const LIMITE_MAXIMO = 100;

export class Repositorio {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS eventos(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chave TEXT NOT NULL UNIQUE,
      tipo TEXT NOT NULL,
      sender_id TEXT,
      recipient_id TEXT,
      ts INTEGER,
      titulo TEXT,
      payload TEXT,
      texto TEXT,
      ref TEXT,
      ref_origem TEXT,
      ref_tipo TEXT,
      ad_id TEXT,
      recebido_em INTEGER NOT NULL
    )`);
    // 0.12.0: o que o motor de regras fez com o evento (respondido por uma regra; marcado para o Claude). Tabela à parte: a da fila
    // já existe no ar e não ganha coluna.
    // Comentários (campo `comments`): os dados deles vão num JSON numa coluna nova (a tabela já existe no ar; a segunda vez dá "coluna duplicada").
    try {
      sql.exec("ALTER TABLE eventos ADD COLUMN comentario TEXT");
    } catch {
      // já tem a coluna
    }
    sql.exec("CREATE TABLE IF NOT EXISTS evento_marcas(evento_id INTEGER PRIMARY KEY, regra_id TEXT, para_o_claude INTEGER NOT NULL DEFAULT 0)");
  }

  /** Guarda os eventos que ainda não estavam (dedupe pela chave), apaga o que passou de 7 dias e diz quantos eram novos. */
  inserir(eventos: readonly NovoEvento[], agora: number): number {
    return this.inserirComIds(eventos, agora).length;
  }

  /** Como `inserir`, mas devolve os eventos que entraram agora, com o id que ganharam. */
  inserirComIds(eventos: readonly NovoEvento[], agora: number): EventoInserido[] {
    const novos: EventoInserido[] = [];
    for (const e of eventos) {
      const r = this.#sql.exec(
        "INSERT OR IGNORE INTO eventos(chave, tipo, sender_id, recipient_id, ts, titulo, payload, texto, ref, ref_origem, ref_tipo, ad_id, recebido_em, comentario) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        e.chave, e.tipo, e.sender_id, e.recipient_id, e.timestamp, e.titulo, e.payload, e.texto,
        e.referral?.ref ?? null, e.referral?.source ?? null, e.referral?.type ?? null, e.referral?.ad_id ?? null, agora, e.comentario ? JSON.stringify(e.comentario) : null,
      );
      if (r.rowsWritten > 0) {
        const id = Number(this.#sql.exec("SELECT id FROM eventos WHERE chave = ?", e.chave).toArray()[0]?.id);
        novos.push({ id, evento: e });
      }
    }
    this.#sql.exec("DELETE FROM eventos WHERE recebido_em < ?", agora - SETE_DIAS_MS);
    this.#sql.exec("DELETE FROM evento_marcas WHERE evento_id NOT IN (SELECT id FROM eventos)");
    return novos;
  }

  /** Os eventos com id maior que `depois`, do mais antigo ao mais novo; `temMais` diz se sobrou algum. Com `conta`, só os dessa conta (o `recipient_id`). */
  ler(depois: number, limite: number, conta?: string): { eventos: EventoDaFila[]; temMais: boolean } {
    const colunas =
      "SELECT e.id, e.tipo, e.sender_id, e.recipient_id, e.ts, e.titulo, e.payload, e.texto, e.ref, e.ref_origem, e.ref_tipo, e.ad_id, e.comentario AS comentario, m.regra_id AS regra_id, m.para_o_claude AS para_o_claude FROM eventos e LEFT JOIN evento_marcas m ON m.evento_id = e.id";
    const linhas =
      conta === undefined
        ? this.#sql.exec(`${colunas} WHERE e.id > ? ORDER BY e.id LIMIT ?`, depois, limite + 1).toArray()
        : this.#sql.exec(`${colunas} WHERE e.id > ? AND e.recipient_id = ? ORDER BY e.id LIMIT ?`, depois, conta, limite + 1).toArray();
    const eventos = linhas.slice(0, limite).map((r): EventoDaFila => {
      const referral = r.ref ?? r.ref_origem ?? r.ref_tipo ?? r.ad_id;
      return {
        id: Number(r.id),
        tipo: r.tipo as EventoDaFila["tipo"],
        sender_id: String(r.sender_id ?? ""),
        recipient_id: String(r.recipient_id ?? ""),
        timestamp: Number(r.ts),
        titulo: (r.titulo as string | null) ?? null,
        payload: (r.payload as string | null) ?? null,
        texto: (r.texto as string | null) ?? null,
        referral:
          referral === null || referral === undefined
            ? null
            : {
                ref: (r.ref as string | null) ?? null,
                source: (r.ref_origem as string | null) ?? null,
                type: (r.ref_tipo as string | null) ?? null,
                ad_id: (r.ad_id as string | null) ?? null,
              },
        ...(typeof r.comentario === "string" ? { comentario: JSON.parse(r.comentario) as DadosDoComentario } : {}),
        // Só aparecem quando há (o formato de antes não muda): qual regra respondeu e se é para o Claude olhar.
        ...(typeof r.regra_id === "string" ? { respondido_por_regra: r.regra_id } : {}),
        ...(Number(r.para_o_claude) === 1 ? { para_o_claude: true as const } : {}),
      };
    });
    return { eventos, temMais: linhas.length > limite };
  }
}
