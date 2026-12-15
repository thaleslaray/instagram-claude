// As regras, o estado do motor e o histórico de disparos, em SQLite (o mesmo Durable Object da fila). Só conhece SQL e a lógica de
// DECISÃO (quem dispara o quê, com as travas), que roda inteira dentro do Durable Object para ser atômica: dois eventos ao mesmo
// tempo nunca passam do limite nem repetem a resposta "uma vez por pessoa". O envio à Meta é do Worker (motor.ts).

import { ehAcaoDeComentario } from "./mensagem.ts";
import { type ContasDoWorker, JANELA_DE_24H_MS, JANELA_DO_ANUNCIO_MS, JANELA_DO_COMENTARIO_MS, LIMITE_GLOBAL_PADRAO, MAXIMO_DE_REGRAS, PRIVADAS_POR_HORA_DA_META, type DadosDaRegra, gatilhoCasa, type Regra } from "./regra.ts";
import type { NovoEvento, Sql } from "./tipos.ts";

const UMA_HORA_MS = 60 * 60 * 1000;
/** Uma reserva que ficou "pendente" por mais que isto (o Worker caiu no meio do envio) deixa de segurar "uma vez por pessoa". */
const PENDENTE_VELHA_MS = 15 * 60 * 1000;
const CINCO_MINUTOS_MS = 5 * 60 * 1000;
const TRINTA_DIAS_MS = 30 * 24 * 60 * 60 * 1000;

export type ResultadoDeDisparo = "pendente" | "ok" | "erro" | "marcado" | "pulado";

/** Por que uma regra que casou não respondeu (vai em `codigo` quando o resultado é `pulado`). */
export type MotivoDoPulo = "assistente_da_meta" | "ja_respondido" | "limite_da_regra" | "limite_da_conta" | "limite_privadas" | "comentario_de_resposta" | "comentario_velho" | "comentario_ja_respondido";

/** Como saiu cada resposta de um comentário (null: a regra não tem essa resposta). */
export type SaidaDoCanal = "pendente" | "ok" | "erro" | null;

export interface Disparo {
  id: number;
  /** A conta (ID do Instagram) que recebeu o evento; null nos disparos de antes das várias contas. */
  conta: string | null;
  regra_id: string;
  regra_nome: string;
  pessoa: string;
  quando: string;
  resultado: ResultadoDeDisparo;
  codigo: string | null;
  /** Só nas regras de comentário: o @ de quem comentou, o comentário e como saiu cada resposta. */
  usuario?: string;
  comentario_id?: string;
  privado?: Exclude<SaidaDoCanal, null>;
  publico?: Exclude<SaidaDoCanal, null>;
}

/** O que a decisão manda o Worker fazer: mandar a mensagem da regra à pessoa (a reserva já está gravada). */
export interface EnvioDecidido {
  disparo_id: number;
  regra: Regra;
  pessoa: string;
  /** Só nas regras de comentário: o comentário a responder e o @ de quem comentou. */
  comentario?: { id: string; usuario: string | null };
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

/** Uma conta que o conector mandou junto de um token. */
export interface ContaDoWorker {
  id: string;
  arroba: string | null;
  /** Posição do token na lista que o conector mandou (de 1). */
  token: number;
}

/** O que o conector manda em `PUT /tokens`, já com cada token cifrado pelo Worker. */
export interface TokenParaGravar {
  blob: string;
  contas: Array<{ id: string; arroba: string | null }>;
}

/** O resultado de uma resposta de comentário (privada ou pública). */
export interface ResultadoDoCanal {
  ok: boolean;
  codigo: string | null;
}

interface ExtraDoDisparo {
  usuario?: string | null;
  comentario_id?: string;
  privado?: SaidaDoCanal;
  publico?: SaidaDoCanal;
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
    // Várias contas: um token cifrado por linha (AES-GCM, uma chave só derivada do ADMIN_SECRET) e, por conta, qual token a alcança.
    sql.exec("CREATE TABLE IF NOT EXISTS tokens(posicao INTEGER PRIMARY KEY, blob TEXT NOT NULL, gravado_em INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS contas_do_token(conta_id TEXT PRIMARY KEY, arroba TEXT, token INTEGER NOT NULL, ordem INTEGER NOT NULL)");
    // A tabela de disparos já existe no ar: a coluna da conta entra por ALTER (a segunda vez dá "coluna duplicada", que é o esperado).
    // Comentário vira DM: o @ de quem comentou, o id do comentário e como saiu cada resposta (privado e público). Mesma regra: ALTER.
    for (const coluna of ["conta_id", "usuario", "comentario_id", "privado", "publico"]) {
      try {
        sql.exec(`ALTER TABLE disparos ADD COLUMN ${coluna} TEXT`);
      } catch {
        // já tem a coluna
      }
    }
    sql.exec("CREATE INDEX IF NOT EXISTS disparos_comentario ON disparos(comentario_id)");
    // Quem veio de anúncio Click-to-Direct (por conta e pessoa), com a hora da primeira mensagem depois do clique: a janela de resposta
    // dessa pessoa pode chegar a 7 dias. Só ids e hora: nada de texto.
    sql.exec("CREATE TABLE IF NOT EXISTS origem_anuncio(conta_id TEXT NOT NULL, pessoa TEXT NOT NULL, quando INTEGER NOT NULL, PRIMARY KEY(conta_id, pessoa))");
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

  /**
   * O limite de 50 regras é POR CONTA: uma regra de várias contas conta em cada uma. Devolve a frase da primeira conta cheia (ou do
   * Worker de token único, 50 no total), ou null se cabe. `ignorarId` é a regra que está sendo editada (não conta contra si mesma).
   */
  fraseDoLimite(contas: readonly string[] | undefined, ignorarId?: string): string | null {
    const regras = this.listar().filter((r) => r.id !== ignorarId);
    if (contas === undefined) {
      return regras.length >= MAXIMO_DE_REGRAS ? `Já existem ${MAXIMO_DE_REGRAS} regras: apague alguma antes de criar outra.` : null;
    }
    const arrobas = new Map(this.contas().map((c) => [c.id, c.arroba] as const));
    for (const id of contas) {
      if (regras.filter((r) => r.contas?.includes(id)).length >= MAXIMO_DE_REGRAS) {
        const a = arrobas.get(id);
        return `A conta ${a ? `@${a}` : id} já tem ${MAXIMO_DE_REGRAS} regras: apague alguma dela antes de criar outra.`;
      }
    }
    return null;
  }

  /** Cria a regra (o limite já foi conferido por `fraseDoLimite`). */
  criar(dados: DadosDaRegra, id: string, agora: number): Regra & { disparos: number } {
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

  /** A pausa geral (todas as contas). */
  pausado(): boolean {
    return this.#config("pausado") === "1";
  }

  /** As contas pausadas uma a uma (só vale quando a pausa geral está desligada). */
  pausadas(): string[] {
    try {
      const lista: unknown = JSON.parse(this.#config("pausadas") ?? "[]");
      return Array.isArray(lista) ? lista.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  /** Esta conta está sem responder (pausa geral ou pausa dela)? */
  pausadaDaConta(conta: string): boolean {
    return this.pausado() || this.pausadas().includes(conta);
  }

  /**
   * Sem `conta`: pausa ou religa TODAS (religar também zera as pausas por conta). Com `conta`: só ela. Religar uma conta com a pausa
   * geral ligada desliga a geral e deixa as outras contas pausadas uma a uma.
   */
  definirPausa(pausado: boolean, conta?: string): void {
    if (conta === undefined) {
      this.#definir("pausado", pausado ? "1" : "0");
      if (!pausado) this.#definir("pausadas", "[]");
      return;
    }
    let lista = this.pausadas();
    if (pausado) {
      if (!lista.includes(conta)) lista.push(conta);
    } else {
      if (this.pausado()) {
        lista = this.contas().map((c) => c.id);
        this.#definir("pausado", "0");
      }
      lista = lista.filter((id) => id !== conta);
    }
    this.#definir("pausadas", JSON.stringify(lista));
  }

  // ---- tokens e contas (várias contas) ----

  /** As contas que o conector mandou, na ordem (a configurada primeiro). */
  contas(): ContaDoWorker[] {
    return this.#sql
      .exec("SELECT conta_id, arroba, token FROM contas_do_token ORDER BY ordem")
      .toArray()
      .map((l) => ({ id: String(l.conta_id), arroba: texto(l.arroba), token: Number(l.token) }));
  }

  /** A conta configurada primeiro (para onde vão as regras sem dono). */
  primeiraConta(): string | null {
    return this.contas()[0]?.id ?? null;
  }

  /** O que a validação de regra precisa saber das contas. */
  contasParaRegras(): ContasDoWorker {
    const contas = this.contas();
    return { conhecidas: contas.map((c) => c.id), primeira: contas[0]?.id ?? null, arrobas: new Map(contas.map((c) => [c.id, c.arroba] as const)) };
  }

  /** O token (cifrado) que alcança a conta, ou null. Por ID: o envio de agora e o agendamento de depois usam este mesmo caminho. */
  tokenDaConta(conta: string): TokenGuardado | null {
    const l = this.#sql.exec("SELECT t.blob, t.gravado_em FROM contas_do_token c JOIN tokens t ON t.posicao = c.token WHERE c.conta_id = ?", conta).toArray()[0];
    return l ? { blob: String(l.blob), gravado_em: Number(l.gravado_em) } : null;
  }

  /** Todos os tokens cifrados (só o Worker os abre), na ordem. */
  tokensCifrados(): TokenGuardado[] {
    return this.#sql.exec("SELECT blob, gravado_em FROM tokens ORDER BY posicao").toArray().map((l) => ({ blob: String(l.blob), gravado_em: Number(l.gravado_em) }));
  }

  /**
   * Troca TODOS os tokens e contas pelos que vieram (lista vazia apaga). `primeira` é a conta configurada primeiro (padrão: a primeira da
   * lista). Migração: as regras sem dono passam à primeira conta, na mesma gravação. Devolve quantas regras migraram.
   */
  gravarTokens(tokens: readonly TokenParaGravar[], primeira: string | null, agora: number): number {
    this.#sql.exec("DELETE FROM contas_do_token");
    this.#sql.exec("DELETE FROM tokens");
    const todas: Array<{ id: string; arroba: string | null; token: number }> = [];
    tokens.forEach((t, i) => {
      this.#sql.exec("INSERT INTO tokens(posicao, blob, gravado_em) VALUES(?,?,?)", i + 1, t.blob, agora);
      for (const c of t.contas) todas.push({ id: c.id, arroba: c.arroba, token: i + 1 });
    });
    const ordenadas = primeira !== null && todas.some((c) => c.id === primeira) ? [...todas.filter((c) => c.id === primeira), ...todas.filter((c) => c.id !== primeira)] : todas;
    ordenadas.forEach((c, ordem) => this.#sql.exec("INSERT INTO contas_do_token(conta_id, arroba, token, ordem) VALUES(?,?,?,?)", c.id, c.arroba, c.token, ordem));
    const dona = ordenadas[0]?.id;
    if (dona === undefined) return 0;
    let migradas = 0;
    for (const r of this.listar()) {
      if (r.contas !== undefined) continue;
      const { disparos: _d, ...regra } = r;
      this.salvar({ ...regra, contas: [dona] });
      migradas++;
    }
    return migradas;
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

  /** Quantos envios entram no teto da hora: da regra, da conta (cada conta tem o teto dela) ou de tudo. */
  #contaDaHora(agora: number, regraId?: string, contaId?: string): number {
    const conta = "(resultado IN ('pendente','ok') OR (resultado = 'erro' AND codigo IS NOT 'sem_token'))";
    const filtros: string[] = ["quando > ?"];
    const valores: unknown[] = [agora - UMA_HORA_MS];
    if (regraId) {
      filtros.push("regra_id = ?");
      valores.push(regraId);
    }
    if (contaId !== undefined) {
      filtros.push("conta_id = ?");
      valores.push(contaId);
    }
    const marcado = regraId ? ` OR resultado = 'marcado'` : "";
    const l = this.#sql.exec(`SELECT COUNT(*) AS n FROM disparos WHERE ${filtros.join(" AND ")} AND (${conta}${marcado})`, ...valores);
    return Number(l.toArray()[0]?.n ?? 0);
  }

  /** Envios na última hora: de todas as contas, ou só de uma. */
  usadosNaHora(agora: number, conta?: string): number {
    return this.#contaDaHora(agora, undefined, conta);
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

  /** O comentário já recebeu resposta (ou tem uma saindo agora)? A Meta só aceita UMA resposta no privado por comentário. */
  #comentarioRespondido(comentarioId: string, agora: number): boolean {
    const l = this.#sql
      .exec("SELECT COUNT(*) AS n FROM disparos WHERE comentario_id = ? AND (privado = 'ok' OR publico = 'ok' OR (resultado = 'pendente' AND quando > ?))", comentarioId, agora - PENDENTE_VELHA_MS)
      .toArray();
    return Number(l[0]?.n ?? 0) > 0;
  }

  /** Respostas no privado desta conta na última hora (a Meta aceita 750). Conta o que saiu ou está saindo, não o que foi pulado. */
  #privadasNaHora(conta: string, agora: number): number {
    const l = this.#sql.exec("SELECT COUNT(*) AS n FROM disparos WHERE conta_id = ? AND quando > ? AND privado IS NOT NULL", conta, agora - UMA_HORA_MS).toArray();
    return Number(l[0]?.n ?? 0);
  }

  /** Guarda que a pessoa veio de um anúncio (e a hora da mensagem que abriu a conversa). Um anúncio mais novo vale mais que um antigo. */
  #guardarOrigemDeAnuncio(conta: string, pessoa: string, quando: number): void {
    this.#sql.exec("INSERT INTO origem_anuncio(conta_id, pessoa, quando) VALUES(?,?,?) ON CONFLICT(conta_id, pessoa) DO UPDATE SET quando = MAX(quando, excluded.quando)", conta, pessoa, quando);
  }

  /** Quando a pessoa abriu a conversa por um anúncio Click-to-Direct (milissegundos), ou null. */
  origemDeAnuncio(conta: string, pessoa: string): number | null {
    const l = this.#sql.exec("SELECT quando FROM origem_anuncio WHERE conta_id = ? AND pessoa = ?", conta, pessoa).toArray()[0];
    return l ? Number(l.quando) : null;
  }

  /** A janela de resposta daquele evento está aberta? 24 h; até 7 dias se a pessoa veio de anúncio e a janela do anúncio ainda vale. */
  #dentroDaJanela(conta: string, pessoa: string, timestamp: number, agora: number): boolean {
    if (agora - timestamp <= JANELA_DE_24H_MS) return true;
    const doAnuncio = this.origemDeAnuncio(conta, pessoa);
    return doAnuncio !== null && timestamp >= doAnuncio && agora - doAnuncio < JANELA_DO_ANUNCIO_MS;
  }

  #reservar(regra: Pick<Regra, "id" | "nome">, evento: number, pessoa: string, resultado: ResultadoDeDisparo, codigo: string | null, agora: number, conta: string, extra: ExtraDoDisparo = {}): number {
    this.#sql.exec(
      "INSERT INTO disparos(regra_id, regra_nome, pessoa, evento_id, quando, resultado, codigo, conta_id, usuario, comentario_id, privado, publico) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      regra.id, regra.nome, pessoa, evento, agora, resultado, codigo, conta, extra.usuario ?? null, extra.comentario_id ?? null, extra.privado ?? null, extra.publico ?? null,
    );
    return Number(this.#sql.exec("SELECT last_insert_rowid() AS id").toArray()[0]?.id);
  }

  /**
   * Decide o que o evento dispara. Regras (todas precisam passar): não é a própria conta nem vazio; o evento é de agora (no
   * máximo 24 h, a janela de resposta da Meta, ou 7 dias para quem veio de anúncio Click-to-Direct; comentário: 7 dias); não está pausado; a regra está ligada, casa o gatilho, não venceu (`ate`), a
   * pessoa está em `so_para` (se houver), ainda não foi respondida (se `uma_vez_por_pessoa`) e há limite por hora na regra e no
   * total. No máximo UMA mensagem sai por evento (a primeira regra, na ordem de criação, que passar); as regras `so_marcar`
   * valem todas. `podeEnviar` false (sem token): a regra que responderia fica registrada como erro `sem_token`, sem tentar.
   * Regra que casou e foi segurada por uma trava fica registrada como `pulado`, com o motivo.
   * Comentário: não responde a comentário de resposta, nem a mais de 7 dias, nem a comentário já respondido, nem passa de 750
   * respostas no privado por hora na conta (as travas da Meta, sempre).
   */
  decidir(evento: NovoEvento & { id: number }, agora: number, podeEnviar: boolean, limiteGlobal: number = LIMITE_GLOBAL_PADRAO): Decisao {
    const vazia: Decisao = { envios: [], marcados: 0, seguradas: 0 };
    const pessoa = evento.sender_id;
    const comentario = evento.tipo === "comentario" ? evento.comentario : undefined;
    if (pessoa === "" || pessoa === evento.recipient_id) return vazia;
    if (!Number.isFinite(evento.timestamp)) return vazia;
    const conta = evento.recipient_id;
    // Quem abriu a conversa por um anúncio Click-to-Direct (referral com `source` ADS) fica guardado, por conta e pessoa, com a hora.
    if (evento.referral?.source?.toUpperCase() === "ADS" && evento.tipo !== "comentario") this.#guardarOrigemDeAnuncio(conta, pessoa, evento.timestamp);
    if (evento.tipo !== "comentario" && !this.#dentroDaJanela(conta, pessoa, evento.timestamp, agora)) return vazia;
    if (this.pausadaDaConta(conta)) return vazia;
    // O assistente de IA da Meta passou a conversa: não é mensagem da pessoa, nenhuma regra dispara. Fica um pulo só, como registro.
    if (evento.tipo === "aviso_do_assistente") {
      this.#reservar({ id: "assistente_da_meta", nome: "Aviso do assistente da Meta" }, evento.id, pessoa, "pulado", "assistente_da_meta", agora, conta);
      return { envios: [], marcados: 0, seguradas: 1 };
    }

    const decisao: Decisao = { envios: [], marcados: 0, seguradas: 0 };
    const extraDoComentario: ExtraDoDisparo = comentario ? { comentario_id: comentario.id, usuario: comentario.usuario } : {};
    let jaMandou = false;
    for (const regra of this.listar()) {
      if (!regra.ligada || !gatilhoCasa(regra.gatilho, evento)) continue;
      // Regra de uma ou mais contas só dispara para evento delas; a sem dono (Worker de token único) vale para qualquer conta.
      if (regra.contas !== undefined && !regra.contas.includes(conta)) continue;
      const t = regra.travas;
      if (t.ate !== null && agora > Date.parse(t.ate)) continue;
      if (t.so_para !== null && !t.so_para.includes(pessoa)) continue;
      const marcar = !ehAcaoDeComentario(regra.acao) && regra.acao.so_marcar === true;
      if (!marcar && jaMandou) continue;
      const pular = (motivo: MotivoDoPulo): void => {
        this.#reservar(regra, evento.id, pessoa, "pulado", motivo, agora, conta, extraDoComentario);
        decisao.seguradas++;
      };
      if (comentario !== undefined) {
        if (comentario.parent_id !== null) {
          pular("comentario_de_resposta");
          continue;
        }
        if (agora - evento.timestamp > JANELA_DO_COMENTARIO_MS) {
          pular("comentario_velho");
          continue;
        }
        if (this.#comentarioRespondido(comentario.id, agora)) {
          pular("comentario_ja_respondido");
          continue;
        }
      }
      if (t.uma_vez_por_pessoa && this.#jaRespondeu(regra.id, pessoa, agora)) {
        pular("ja_respondido");
        continue;
      }
      if (this.#contaDaHora(agora, regra.id) >= t.por_hora) {
        pular("limite_da_regra");
        continue;
      }
      const acaoDeComentario = ehAcaoDeComentario(regra.acao) ? regra.acao : null;
      if (acaoDeComentario?.privado !== undefined && this.#privadasNaHora(conta, agora) >= PRIVADAS_POR_HORA_DA_META) {
        pular("limite_privadas");
        continue;
      }
      if (!marcar && this.#contaDaHora(agora, undefined, conta) >= limiteGlobal) {
        pular("limite_da_conta");
        continue;
      }
      if (marcar) {
        this.#reservar(regra, evento.id, pessoa, "marcado", null, agora, conta);
        this.#sql.exec("INSERT INTO evento_marcas(evento_id, regra_id, para_o_claude) VALUES(?,NULL,1) ON CONFLICT(evento_id) DO UPDATE SET para_o_claude = 1", evento.id);
        decisao.marcados++;
      } else if (!podeEnviar) {
        this.#reservar(regra, evento.id, pessoa, "erro", "sem_token", agora, conta, extraDoComentario);
        this.registrarProblema("sem_token", agora);
        jaMandou = true;
      } else {
        const extra: ExtraDoDisparo = acaoDeComentario ? { ...extraDoComentario, privado: acaoDeComentario.privado ? "pendente" : null, publico: acaoDeComentario.publico ? "pendente" : null } : extraDoComentario;
        decisao.envios.push({
          disparo_id: this.#reservar(regra, evento.id, pessoa, "pendente", null, agora, conta, extra),
          regra,
          pessoa,
          ...(comentario ? { comentario: { id: comentario.id, usuario: comentario.usuario } } : {}),
        });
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

  /**
   * O envio de uma regra de comentário terminou: `privado` e `publico` dizem como saiu cada resposta (null: a regra não tem). O
   * disparo só é `ok` se tudo o que a regra manda saiu; o evento conta como respondido se ao menos uma resposta saiu.
   */
  concluirComentario(disparoId: number, privado: ResultadoDoCanal | null, publico: ResultadoDoCanal | null, agora: number): void {
    const l = this.#sql.exec("SELECT evento_id, regra_id FROM disparos WHERE id = ?", disparoId).toArray()[0];
    if (!l) return;
    const canais = [privado, publico].filter((c): c is ResultadoDoCanal => c !== null);
    const tudoCerto = canais.every((c) => c.ok);
    const falhas = [privado && !privado.ok ? `privado:${privado.codigo ?? "desconhecido"}` : null, publico && !publico.ok ? `publico:${publico.codigo ?? "desconhecido"}` : null].filter((x): x is string => x !== null);
    this.#sql.exec(
      "UPDATE disparos SET resultado = ?, codigo = ?, privado = ?, publico = ? WHERE id = ?",
      tudoCerto ? "ok" : "erro", falhas.length > 0 ? falhas.join(",") : null, privado === null ? null : privado.ok ? "ok" : "erro", publico === null ? null : publico.ok ? "ok" : "erro", disparoId,
    );
    if (canais.some((c) => c.ok)) {
      this.#sql.exec("INSERT INTO evento_marcas(evento_id, regra_id, para_o_claude) VALUES(?,?,0) ON CONFLICT(evento_id) DO UPDATE SET regra_id = excluded.regra_id", Number(l.evento_id), String(l.regra_id));
    }
    if (falhas.length > 0) this.registrarProblema(`erro_da_meta:${falhas.join(",")}`, agora);
  }

  /** Histórico de disparos com id maior que `depois`, do mais antigo ao mais novo. Sem texto de DM. */
  disparos(depois: number, limite: number, conta?: string): { disparos: Disparo[]; temMais: boolean } {
    const colunas = "SELECT id, regra_id, regra_nome, pessoa, quando, resultado, codigo, conta_id, usuario, comentario_id, privado, publico FROM disparos";
    const linhas =
      conta === undefined
        ? this.#sql.exec(`${colunas} WHERE id > ? ORDER BY id LIMIT ?`, depois, limite + 1).toArray()
        : this.#sql.exec(`${colunas} WHERE id > ? AND conta_id = ? ORDER BY id LIMIT ?`, depois, conta, limite + 1).toArray();
    return {
      disparos: linhas.slice(0, limite).map((r) => ({
        id: Number(r.id),
        conta: texto(r.conta_id),
        regra_id: String(r.regra_id),
        regra_nome: String(r.regra_nome),
        pessoa: String(r.pessoa),
        quando: new Date(Number(r.quando)).toISOString(),
        resultado: String(r.resultado) as ResultadoDeDisparo,
        codigo: texto(r.codigo),
        // Só aparecem quando há (o formato de antes não muda).
        ...(texto(r.usuario) !== null ? { usuario: texto(r.usuario)! } : {}),
        ...(texto(r.comentario_id) !== null ? { comentario_id: texto(r.comentario_id)! } : {}),
        ...(texto(r.privado) !== null ? { privado: texto(r.privado) as "pendente" | "ok" | "erro" } : {}),
        ...(texto(r.publico) !== null ? { publico: texto(r.publico) as "pendente" | "ok" | "erro" } : {}),
      })),
      temMais: linhas.length > limite,
    };
  }

  /** Apaga o histórico com mais de 30 dias. */
  limpar(agora: number): void {
    this.#sql.exec("DELETE FROM disparos WHERE quando < ? AND resultado <> 'pendente'", agora - TRINTA_DIAS_MS);
    this.#sql.exec("DELETE FROM origem_anuncio WHERE quando < ?", agora - JANELA_DO_ANUNCIO_MS);
  }
}
