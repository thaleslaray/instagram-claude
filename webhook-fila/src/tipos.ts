// Tipos mínimos do que o Worker usa do ambiente da Cloudflare. Ficam aqui, escritos à mão, para o typecheck e os testes
// não dependerem de @cloudflare/workers-types: o Durable Object de verdade é compatível com estas formas.

/** O resultado de `sql.exec` do Durable Object com SQLite. */
export interface CursorSql {
  toArray(): Array<Record<string, unknown>>;
  /** Linhas gravadas pelo comando; 0 quando o `INSERT OR IGNORE` ignorou por duplicata. */
  readonly rowsWritten: number;
}

export interface Sql {
  exec(consulta: string, ...valores: unknown[]): CursorSql;
}

export interface EstadoDoObjeto {
  storage: { sql: Sql };
}

/** O que o Worker chama no Durable Object: só `fetch`. */
export interface PecaDaFila {
  fetch(url: string, init?: RequestInit): Promise<Response>;
}

export interface NamespaceDaFila {
  idFromName(nome: string): unknown;
  get(id: unknown): PecaDaFila;
}

export interface Env {
  FILA: NamespaceDaFila;
  /** Token de verificação do webhook (o mesmo cadastrado no painel da Meta). */
  VERIFY_TOKEN?: string;
  /** Chave do app da Meta: assina cada POST (X-Hub-Signature-256). */
  APP_SECRET?: string;
  /** Token que o conector manda em `Authorization: Bearer` para puxar a fila. */
  RELAY_TOKEN?: string;
}

export type TipoDeEvento = "postback" | "quick_reply" | "mensagem" | "referral" | "outro";

export interface Referral {
  ref: string | null;
  source: string | null;
  type: string | null;
  ad_id: string | null;
}

/** Um evento já limpo, pronto para entrar na fila. */
export interface NovoEvento {
  tipo: TipoDeEvento;
  /** Chave de dedupe: o mid, ou (sem mid) uma chave montada com quem, quando e o quê. */
  chave: string;
  sender_id: string;
  recipient_id: string;
  timestamp: number;
  /** postback.title (em `outro`, o nome do campo recebido). */
  titulo: string | null;
  /** postback.payload ou quick_reply.payload. */
  payload: string | null;
  /** Texto da mensagem (só em `mensagem` e `quick_reply`). */
  texto: string | null;
  referral: Referral | null;
}

/** Um evento como o conector o puxa. */
export interface EventoDaFila extends Omit<NovoEvento, "chave"> {
  id: number;
}
