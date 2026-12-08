// A fila em SQLite (o Durable Object tem SQLite embutido). Só conhece SQL: quem chama é o Durable Object, e os testes
// usam o `node:sqlite` do Node com o mesmo SQL.

import type { EventoDaFila, NovoEvento, Sql } from "./tipos.ts";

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
  }

  /** Guarda os eventos que ainda não estavam (dedupe pela chave), apaga o que passou de 7 dias e diz quantos eram novos. */
  inserir(eventos: readonly NovoEvento[], agora: number): number {
    let novos = 0;
    for (const e of eventos) {
      const r = this.#sql.exec(
        "INSERT OR IGNORE INTO eventos(chave, tipo, sender_id, recipient_id, ts, titulo, payload, texto, ref, ref_origem, ref_tipo, ad_id, recebido_em) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        e.chave, e.tipo, e.sender_id, e.recipient_id, e.timestamp, e.titulo, e.payload, e.texto,
        e.referral?.ref ?? null, e.referral?.source ?? null, e.referral?.type ?? null, e.referral?.ad_id ?? null, agora,
      );
      if (r.rowsWritten > 0) novos++;
    }
    this.#sql.exec("DELETE FROM eventos WHERE recebido_em < ?", agora - SETE_DIAS_MS);
    return novos;
  }

  /** Os eventos com id maior que `depois`, do mais antigo ao mais novo; `temMais` diz se sobrou algum. */
  ler(depois: number, limite: number): { eventos: EventoDaFila[]; temMais: boolean } {
    const linhas = this.#sql
      .exec("SELECT id, tipo, sender_id, recipient_id, ts, titulo, payload, texto, ref, ref_origem, ref_tipo, ad_id FROM eventos WHERE id > ? ORDER BY id LIMIT ?", depois, limite + 1)
      .toArray();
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
      };
    });
    return { eventos, temMais: linhas.length > limite };
  }
}
