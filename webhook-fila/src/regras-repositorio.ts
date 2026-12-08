// As regras, o estado do motor e o histórico de disparos, em SQLite (o mesmo Durable Object da fila). Só conhece SQL e a lógica de
// DECISÃO (quem dispara o quê, com as travas), que roda inteira dentro do Durable Object para ser atômica: dois eventos ao mesmo
// tempo nunca passam do limite nem repetem a resposta "uma vez por pessoa". O envio à Meta é do Worker (motor.ts).

import { JANELA_DE_24H_MS, LIMITE_GLOBAL_PADRAO, MAXIMO_DE_REGRAS, type DadosDaRegra, gatilhoCasa, type Regra } from "./regra.ts";
import type { NovoEvento, Sql } from "./tipos.ts";

const UMA_HORA_MS = 60 * 60 * 1000;
/** Uma reserva que ficou "pendente" por mais que isto (o Worker caiu no meio do envio) deixa de segurar "uma vez por pessoa". */
const PENDENTE_VELHA_MS = 15 * 60 * 1000;
const CINCO_MINUTOS_MS = 5 * 60 * 1000;
const TRINTA_DIAS_MS = 30 * 24 * 60 * 60 * 1000;

export type ResultadoDeDisparo = "pendente" | "ok" | "erro" | "marcado";

export interface Disparo {
  id: number;
  regra_id: string;
  regra_nome: string;
  pessoa: string;
  quando: string;
  resultado: ResultadoDeDisparo;
  codigo: string | null;
}

/** O que a decisão manda o Worker fazer: mandar a mensagem da regra à pessoa (a reserva já está gravada). */
export interface EnvioDecidido {
  disparo_id: number;
  regra: Regra;
  pessoa: string;
}

export interface Decisao {
  envios: EnvioDecidido[];
  marcados: number;
  /** Quantas respostas foram seguradas por uma trava (só para o log: sem quem nem o quê). */
  seguradas: number;
}

export interface TokenGuardado {
  blob: string;
  gravado_em: number;
}

const texto = (v: unknown): string | null => (typeof v === "string" ? v : null);

export class RepositorioDeRegras {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec("CREATE TABLE IF NOT EXISTS regras(id TEXT PRIMARY KEY, ordem INTEGER NOT NULL, json TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS config(chave TEXT PRIMARY KEY, valor TEXT NOT NULL)");
    sql.exec(`CREATE TABLE IF NOT EXISTS disparos(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      regra_id TEXT NOT NULL,
      regra_nome TEXT NOT NULL,
      pessoa TEXT NOT NULL,
      evento_id INTEGER NOT NULL,
      quando INTEGER NOT NULL,
      resultado TEXT NOT NULL,
      codigo TEXT
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS disparos_regra_pessoa ON disparos(regra_id, pessoa)");
    sql.exec("CREATE INDEX IF NOT EXISTS disparos_quando ON disparos(quando)");
    sql.exec("CREATE TABLE IF NOT EXISTS evento_marcas(evento_id INTEGER PRIMARY KEY, regra_id TEXT, para_o_claude INTEGER NOT NULL DEFAULT 0)");
    sql.exec("CREATE TABLE IF NOT EXISTS assinaturas_admin(assinatura TEXT PRIMARY KEY, ate INTEGER NOT NULL)");
  }

  // ---- regras ----

  #lerRegra(json: unknown): Regra {
    return JSON.parse(String(json)) as Regra;
  }

  #disparosPorRegra(): Map<string, number> {
    const mapa = new Map<string, number>();
    for (const r of this.#sql.exec("SELECT regra_id, COUNT(*) AS n FROM disparos WHERE resultado IN ('ok','marcado') GROUP BY regra_id").toArray()) mapa.set(String(r.regra_id), Number(r.n));
    return mapa;
  }

  /** Todas as regras, na ordem em que foram criadas, com a contagem de disparos que deram certo. */
  listar(): Array<Regra & { disparos: number }> {
    const contagem = this.#disparosPorRegra();
    return this.#sql
      .exec("SELECT json FROM regras ORDER BY ordem")
      .toArray()
      .map((l) => {
        const r = this.#lerRegra(l.json);
        return { ...r, disparos: contagem.get(r.id) ?? 0 };
      });
  }

  obter(id: string): (Regra & { disparos: number }) | null {
    const l = this.#sql.exec("SELECT json FROM regras WHERE id = ?", id).toArray()[0];
    if (!l) return null;
    const r = this.#lerRegra(l.json);
    const n = Number(this.#sql.exec("SELECT COUNT(*) AS n FROM disparos WHERE regra_id = ? AND resultado IN ('ok','marcado')", id).toArray()[0]?.n ?? 0);
    return { ...r, disparos: n };
  }

  total(): number {
    return Number(this.#sql.exec("SELECT COUNT(*) AS n FROM regras").toArray()[0]?.n ?? 0);
  }

  /** Cria a regra. Devolve null quando já há o máximo de regras. */
  criar(dados: DadosDaRegra, id: string, agora: number): (Regra & { disparos: number }) | null {
    if (this.total() >= MAXIMO_DE_REGRAS) return null;
    const regra: Regra = { id, criada_em: new Date(agora).toISOString(), ...dados };
    const ordem = Number(this.#sql.exec("SELECT COALESCE(MAX(ordem), 0) + 1 AS n FROM regras").toArray()[0]?.n ?? 1);
    this.#sql.exec("INSERT INTO regras(id, ordem, json) VALUES(?,?,?)", id, ordem, JSON.stringify(regra));
    return { ...regra, disparos: 0 };
  }

  salvar(regra: Regra): void {
    this.#sql.exec("UPDATE regras SET json = ? WHERE id = ?", JSON.stringify(regra), regra.id);
  }

  apagar(id: string): boolean {
    const r = this.#sql.exec("DELETE FROM regras WHERE id = ?", id);
    return r.rowsWritten > 0;
  }

  // ---- configuração do motor ----

  #config(chave: string): string | null {
    return texto(this.#sql.exec("SELECT valor FROM config WHERE chave = ?", chave).toArray()[0]?.valor);
  }

  #definir(chave: string, valor: string): void {
    this.#sql.exec("INSERT INTO config(chave, valor) VALUES(?,?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor", chave, valor);
  }

  pausado(): boolean {
    return this.#config("pausado") === "1";
  }

  definirPausado(pausado: boolean): void {
    this.#definir("pausado", pausado ? "1" : "0");
  }

  lerToken(): TokenGuardado | null {
    const blob = this.#config("token_cifrado");
    const quando = Number(this.#config("token_gravado_em"));
    return blob !== null && Number.isFinite(quando) ? { blob, gravado_em: quando } : null;
  }

  gravarToken(blob: string, agora: number): void {
    this.#definir("token_cifrado", blob);
    this.#definir("token_gravado_em", String(agora));
  }

  /** O último motivo de uma regra não ter respondido (sem token, erro da Meta). Só códigos: nada de quem nem do quê. */
  registrarProblema(motivo: string, agora: number): void {
    this.#definir("ultimo_problema", JSON.stringify({ quando: new Date(agora).toISOString(), motivo }));
  }

  lerProblema(): { quando: string; motivo: string } | null {
    const bruto = this.#config("ultimo_problema");
    if (bruto === null) return null;
    try {
      return JSON.parse(bruto) as { quando: string; motivo: string };
    } catch {
      return null;
    }
  }

  // ---- anti-replay das rotas de administração ----

  /** Guarda a assinatura por 5 minutos (+5 de folga). Devolve false se ela já tinha sido usada. */
  usarAssinatura(assinatura: string, agora: number): boolean {
    this.#sql.exec("DELETE FROM assinaturas_admin WHERE ate < ?", agora);
    const r = this.#sql.exec("INSERT OR IGNORE INTO assinaturas_admin(assinatura, ate) VALUES(?,?)", assinatura, agora + 2 * CINCO_MINUTOS_MS);
    return r.rowsWritten > 0;
  }

  // ---- decisão ----

  #contaDaHora(agora: number, regraId?: string): number {
    const conta = "(resultado IN ('pendente','ok') OR (resultado = 'erro' AND codigo IS NOT 'sem_token'))";
    const l = regraId
      ? this.#sql.exec(`SELECT COUNT(*) AS n FROM disparos WHERE regra_id = ? AND quando > ? AND (${conta} OR resultado = 'marcado')`, regraId, agora - UMA_HORA_MS)
      : this.#sql.exec(`SELECT COUNT(*) AS n FROM disparos WHERE quando > ? AND ${conta}`, agora - UMA_HORA_MS);
    return Number(l.toArray()[0]?.n ?? 0);
  }

  usadosNaHora(agora: number): number {
    return this.#contaDaHora(agora);
  }

  #jaRespondeu(regraId: string, pessoa: string, agora: number): boolean {
    const l = this.#sql
      .exec(
        "SELECT COUNT(*) AS n FROM disparos WHERE regra_id = ? AND pessoa = ? AND (resultado IN ('ok','marcado') OR (resultado = 'pendente' AND quando > ?))",
        regraId,
        pessoa,
        agora - PENDENTE_VELHA_MS,
      )
      .toArray();
    return Number(l[0]?.n ?? 0) > 0;
  }

  #reservar(regra: Regra, evento: number, pessoa: string, resultado: ResultadoDeDisparo, codigo: string | null, agora: number): number {
    this.#sql.exec("INSERT INTO disparos(regra_id, regra_nome, pessoa, evento_id, quando, resultado, codigo) VALUES(?,?,?,?,?,?,?)", regra.id, regra.nome, pessoa, evento, agora, resultado, codigo);
    return Number(this.#sql.exec("SELECT last_insert_rowid() AS id").toArray()[0]?.id);
  }

  /**
   * Decide o que o evento dispara. Regras (todas precisam passar): não é a própria conta nem vazio; o evento é de agora (no
   * máximo 24 h, a janela de resposta da Meta); não está pausado; a regra está ligada, casa o gatilho, não venceu (`ate`), a
   * pessoa está em `so_para` (se houver), ainda não foi respondida (se `uma_vez_por_pessoa`) e há limite por hora na regra e no
   * total. No máximo UMA mensagem sai por evento (a primeira regra, na ordem de criação, que passar); as regras `so_marcar`
   * valem todas. `podeEnviar` false (sem token): a regra que responderia fica registrada como erro `sem_token`, sem tentar.
   */
  decidir(evento: NovoEvento & { id: number }, agora: number, podeEnviar: boolean, limiteGlobal: number = LIMITE_GLOBAL_PADRAO): Decisao {
    const vazia: Decisao = { envios: [], marcados: 0, seguradas: 0 };
    const pessoa = evento.sender_id;
    if (pessoa === "" || pessoa === evento.recipient_id) return vazia;
    if (!Number.isFinite(evento.timestamp) || agora - evento.timestamp > JANELA_DE_24H_MS) return vazia;
    if (this.pausado()) return vazia;

    const decisao: Decisao = { envios: [], marcados: 0, seguradas: 0 };
    let jaMandou = false;
    for (const regra of this.listar()) {
      if (!regra.ligada || !gatilhoCasa(regra.gatilho, evento)) continue;
      const t = regra.travas;
      if (t.ate !== null && agora > Date.parse(t.ate)) continue;
      if (t.so_para !== null && !t.so_para.includes(pessoa)) continue;
      const marcar = regra.acao.so_marcar === true;
      if (!marcar && jaMandou) continue;
      const segurar = (): void => {
        decisao.seguradas++;
      };
      if (t.uma_vez_por_pessoa && this.#jaRespondeu(regra.id, pessoa, agora)) {
        segurar();
        continue;
      }
      if (this.#contaDaHora(agora, regra.id) >= t.por_hora) {
        segurar();
        continue;
      }
      if (!marcar && this.#contaDaHora(agora) >= limiteGlobal) {
        segurar();
        continue;
      }
      if (marcar) {
        this.#reservar(regra, evento.id, pessoa, "marcado", null, agora);
        this.#sql.exec("INSERT INTO evento_marcas(evento_id, regra_id, para_o_claude) VALUES(?,NULL,1) ON CONFLICT(evento_id) DO UPDATE SET para_o_claude = 1", evento.id);
        decisao.marcados++;
      } else if (!podeEnviar) {
        this.#reservar(regra, evento.id, pessoa, "erro", "sem_token", agora);
        this.registrarProblema("sem_token", agora);
        jaMandou = true;
      } else {
        decisao.envios.push({ disparo_id: this.#reservar(regra, evento.id, pessoa, "pendente", null, agora), regra, pessoa });
        jaMandou = true;
      }
    }
    return decisao;
  }

  /** O envio terminou: grava o resultado e, se deu certo, marca o evento como respondido pela regra. */
  concluirEnvio(disparoId: number, ok: boolean, codigo: string | null, agora: number): void {
    const l = this.#sql.exec("SELECT evento_id, regra_id FROM disparos WHERE id = ?", disparoId).toArray()[0];
    if (!l) return;
    this.#sql.exec("UPDATE disparos SET resultado = ?, codigo = ? WHERE id = ?", ok ? "ok" : "erro", ok ? null : codigo, disparoId);
    if (ok) {
      this.#sql.exec("INSERT INTO evento_marcas(evento_id, regra_id, para_o_claude) VALUES(?,?,0) ON CONFLICT(evento_id) DO UPDATE SET regra_id = excluded.regra_id", Number(l.evento_id), String(l.regra_id));
    } else {
      this.registrarProblema(`erro_da_meta:${codigo ?? "desconhecido"}`, agora);
    }
  }

  /** Histórico de disparos com id maior que `depois`, do mais antigo ao mais novo. Sem texto de DM. */
  disparos(depois: number, limite: number): { disparos: Disparo[]; temMais: boolean } {
    const linhas = this.#sql.exec("SELECT id, regra_id, regra_nome, pessoa, quando, resultado, codigo FROM disparos WHERE id > ? ORDER BY id LIMIT ?", depois, limite + 1).toArray();
    return {
      disparos: linhas.slice(0, limite).map((r) => ({
        id: Number(r.id),
        regra_id: String(r.regra_id),
        regra_nome: String(r.regra_nome),
        pessoa: String(r.pessoa),
        quando: new Date(Number(r.quando)).toISOString(),
        resultado: String(r.resultado) as ResultadoDeDisparo,
        codigo: texto(r.codigo),
      })),
      temMais: linhas.length > limite,
    };
  }

  /** Apaga o histórico com mais de 30 dias. */
  limpar(agora: number): void {
    this.#sql.exec("DELETE FROM disparos WHERE quando < ? AND resultado <> 'pendente'", agora - TRINTA_DIAS_MS);
  }
}
