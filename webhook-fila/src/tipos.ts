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
  /** `locationHint`: dica de região, só vale na criação do objeto (https://developers.cloudflare.com/durable-objects/reference/data-location/). */
  get(id: unknown, opcoes?: { locationHint?: string }): PecaDaFila;
}

export interface Env {
  FILA: NamespaceDaFila;
  /** Token de verificação do webhook (o mesmo cadastrado no painel da Meta). */
  VERIFY_TOKEN?: string;
  /** Chave do app da Meta: assina cada POST (X-Hub-Signature-256). */
  APP_SECRET?: string;
  /** Token que o conector manda em `Authorization: Bearer` para puxar a fila e administrar as regras. */
  RELAY_TOKEN?: string;
  /** 0.12.0: segredo que assina as rotas de administração (HMAC) e deriva a chave que cifra o token do Instagram guardado. */
  ADMIN_SECRET?: string;
  /** 0.12.0: token do Instagram (segredo fixo do wrangler). O token enviado por `PUT /token`, se houver, vence este. */
  IG_TOKEN?: string;
  /** 0.12.0: versão da Graph do Instagram nas respostas das regras (padrão v27.0). */
  GRAPH_VERSION?: string;
  /** 0.12.0: teto global de respostas por hora (padrão 100; de 1 a 1.000). */
  LIMITE_GLOBAL_POR_HORA?: string;
  /** Dica de região do Durable Object (não é segredo; vai em `vars`): "sam", "weur", "enam"... Só vale na criação do objeto. Sem ela, o objeto nasce perto da primeira requisição. */
  REGIAO?: string;
  /** SÓ TESTES: guarda cada `locationHint` pedido ao `get()` do objeto. Em produção nunca existe. */
  DICAS_DE_REGIAO?: Array<string | undefined>;
  /** SÓ TESTES: o `fetch` do diagnóstico de região (`cdn-cgi/trace`). Em produção nunca existe. */
  FETCH_TRACE?: typeof fetch;
  /** SÓ TESTES: o `fetch` que fala com a Graph (nos testes é falso). Em produção nunca existe. */
  FETCH_GRAPH?: typeof fetch;
  /** SÓ TESTES: o relógio (milissegundos). Em produção nunca existe. */
  RELOGIO?: () => number;
  /** SÓ TESTES: o sorteio (um número de 0 a 1) das variações de resposta pública. Em produção nunca existe (sorteio de verdade). */
  ALEATORIO?: () => number;
  /** SÓ TESTES: a espera entre duas consultas ao container (milissegundos). Em produção nunca existe (espera de verdade). */
  ESPERAR?: (ms: number) => Promise<void>;
}

/** O `ctx` do Worker: só o que o código usa. */
export interface ContextoDeExecucao {
  waitUntil(trabalho: Promise<unknown>): void;
}

/**
 * `aviso_do_assistente`: a Meta avisa que o assistente de IA dela (Meta Business Agent) passou a conversa (`message.admin_text` e/ou
 * `message.handoff_reason`, sem `mid` e sem texto). Não é mensagem da pessoa: nunca dispara regra.
 */
export type TipoDeEvento = "postback" | "quick_reply" | "mensagem" | "referral" | "comentario" | "aviso_do_assistente" | "outro";

export interface Referral {
  ref: string | null;
  source: string | null;
  type: string | null;
  ad_id: string | null;
}

/** O que só o comentário tem (campo `comments` do webhook). */
export interface DadosDoComentario {
  /** O id do comentário (é com ele que se responde no privado e em público). */
  id: string;
  /** O post ou reel comentado. */
  midia_id: string | null;
  /** `FEED`, `REELS`, `STORY`... quando a Meta diz. */
  midia_tipo: string | null;
  /** Só tem quando o comentário é resposta a outro comentário. */
  parent_id: string | null;
  /** O @ de quem comentou. */
  usuario: string | null;
}

/** Um evento já limpo, pronto para entrar na fila. */
export interface NovoEvento {
  tipo: TipoDeEvento;
  /** Chave de dedupe: o mid, ou (sem mid) uma chave montada com quem, quando e o quê. */
  chave: string;
  sender_id: string;
  recipient_id: string;
  timestamp: number;
  /** postback.title (em `outro`, o nome do campo recebido; em `aviso_do_assistente`, o `handoff_reason`). */
  titulo: string | null;
  /** postback.payload ou quick_reply.payload. */
  payload: string | null;
  /** Texto da mensagem (só em `mensagem` e `quick_reply`; em `aviso_do_assistente`, o `admin_text`). */
  texto: string | null;
  referral: Referral | null;
  /** Só nos eventos `comentario`. */
  comentario?: DadosDoComentario;
}

/** Um evento como o conector o puxa. */
export interface EventoDaFila extends Omit<NovoEvento, "chave"> {
  id: number;
  /** 0.12.0: o id da regra que respondeu a este evento (só quando respondeu). */
  respondido_por_regra?: string;
  /** 0.12.0: uma regra `so_marcar` marcou este evento para o Claude olhar (só quando marcou). */
  para_o_claude?: true;
}
