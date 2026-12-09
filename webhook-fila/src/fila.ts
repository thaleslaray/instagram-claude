// Durable Object `Fila`: guarda os eventos e entrega por `/pull`; desde a 0.12.0 guarda também as regras, o estado do motor
// (pausa, token cifrado, último problema), o histórico de disparos e as assinaturas já usadas das rotas de administração.
// Uma instância só (`principal`), escolhida pelo Worker. Quem conversa com ele é só o Worker (o Durable Object não tem endereço público).

import { LIMITE_MAXIMO, LIMITE_PADRAO, Repositorio } from "./repositorio.ts";
import { ErroDeRegra } from "./mensagem.ts";
import { aplicarEdicao, LIMITE_GLOBAL_PADRAO, validarNovaRegra } from "./regra.ts";
import { RepositorioDeRegras, type ResultadoDoCanal, type TokenParaGravar } from "./regras-repositorio.ts";
import { ErroDeAgendamento, validarPedido } from "./agendamento.ts";
import { type EstadoDoAgendamento, MAXIMO_DE_AGENDADOS_ATIVOS, type Mudancas, RepositorioDeAgendamentos, visaoDe } from "./agendamentos-repositorio.ts";
import { rodarAgendamentos } from "./publicador.ts";
import { processarEventos } from "./motor.ts";
import type { EventoInserido } from "./repositorio.ts";
import type { Env, EstadoDoObjeto, NovoEvento, PecaDaFila } from "./tipos.ts";

const json = (corpo: unknown, status = 200): Response => Response.json(corpo, { status });
const erro = (frase: string, status = 400): Response => json({ erro: frase }, status);

function novoId(): string {
  return [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function lerJson(req: Request): Promise<{ ok: true; valor: unknown } | { ok: false }> {
  try {
    return { ok: true, valor: JSON.parse(await req.text()) };
  } catch {
    return { ok: false };
  }
}

export class Fila {
  readonly #repo: Repositorio;
  readonly #regras: RepositorioDeRegras;
  readonly #agendamentos: RepositorioDeAgendamentos;
  /** O ambiente do Worker, com o `fetch` da Graph embrulhado para marcar o último pedido à Meta que saiu DESTE objeto. */
  readonly #env: Env | undefined;
  readonly #ele: PecaDaFila;
  #regiao: string | null = null;
  #ultimoPedidoAMeta: number | null = null;

  constructor(estado: EstadoDoObjeto, env?: Env) {
    this.#repo = new Repositorio(estado.storage.sql);
    this.#regras = new RepositorioDeRegras(estado.storage.sql);
    this.#agendamentos = new RepositorioDeAgendamentos(estado.storage.sql);
    // Todo pedido à Meta (publicar agendados, responder DMs) roda AQUI, dentro do objeto: sai sempre do mesmo lugar.
    this.#env = env && { ...env, FETCH_GRAPH: (entrada, init) => { this.#ultimoPedidoAMeta = Date.now(); return (env.FETCH_GRAPH ?? fetch)(entrada, init); } };
    this.#ele = { fetch: (url, init) => this.fetch(new Request(url, init)) };
  }

  /** O data center onde o objeto está (`colo=` do trace da Cloudflare), guardado em memória. Nunca lança: sem resposta, devolve null. */
  async #descobrirRegiao(): Promise<string | null> {
    if (this.#regiao !== null) return this.#regiao;
    try {
      const r = await (this.#env?.FETCH_TRACE ?? fetch)("https://www.cloudflare.com/cdn-cgi/trace", { redirect: "manual", signal: AbortSignal.timeout(3_000) });
      const colo = /^colo=([A-Za-z0-9]{2,10})\s*$/m.exec(await r.text())?.[1];
      if (colo) this.#regiao = colo.toUpperCase();
    } catch {
      // sem trace: o diagnóstico fica sem a região, o resto segue
    }
    return this.#regiao;
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const agora = Number(req.headers.get("x-agora")) || Date.now();

    if (url.pathname === "/inserir" && req.method === "POST") {
      const eventos = (await req.json()) as NovoEvento[];
      const inseridos = this.#repo.inserirComIds(eventos, agora);
      return Response.json({ novos: inseridos.length, inseridos });
    }

    if (url.pathname === "/pull" && req.method === "GET") {
      const depois = Math.max(0, Math.trunc(Number(url.searchParams.get("after") ?? 0)) || 0);
      const pedido = Math.trunc(Number(url.searchParams.get("limite") ?? LIMITE_PADRAO));
      const limite = Math.min(LIMITE_MAXIMO, Math.max(1, Number.isFinite(pedido) && pedido > 0 ? pedido : LIMITE_PADRAO));
      const conta = url.searchParams.get("conta") ?? undefined;
      if (conta !== undefined && !/^\d{5,30}$/.test(conta)) return erro("`conta` é o ID numérico da conta do Instagram.");
      const { eventos, temMais } = this.#repo.ler(depois, limite, conta);
      return Response.json({ eventos, cursor: eventos.length > 0 ? eventos[eventos.length - 1]!.id : depois, tem_mais: temMais });
    }

    if (url.pathname.startsWith("/motor/")) return this.#motor(req, url, agora);
    if (url.pathname.startsWith("/admin/")) return this.#admin(req, url, agora);
    return new Response("nao encontrado", { status: 404 });
  }

  // ---- o motor (chamado pelo Worker em segundo plano) ----

  async #motor(req: Request, url: URL, agora: number): Promise<Response> {
    // O Cron (`scheduled`) e o webhook só acordam o objeto: o trabalho que fala com a Meta roda aqui dentro.
    if (url.pathname === "/motor/agendamentos/rodar" && req.method === "POST") {
      if (!this.#env) return json({ erro: "objeto sem ambiente" }, 500);
      return json(await rodarAgendamentos(this.#env, this.#ele));
    }
    if (url.pathname === "/motor/processar-eventos" && req.method === "POST") {
      if (!this.#env) return json({ erro: "objeto sem ambiente" }, 500);
      await processarEventos(this.#env, this.#ele, (await req.json()) as EventoInserido[]);
      return json({ ok: true });
    }
    // Os posts agendados (o publicador, publicador.ts, pega, atualiza e confere a cota por aqui).
    if (url.pathname === "/motor/agendamentos/pegar" && req.method === "POST") {
      const { maximo } = (await req.json()) as { maximo?: number };
      this.#agendamentos.limpar(agora);
      return json({ agendamentos: this.#agendamentos.pegarVencidos(agora, Number.isInteger(maximo) && maximo! > 0 ? maximo! : 10) });
    }
    if (url.pathname === "/motor/agendamentos/atualizar" && req.method === "POST") {
      const { id, mudancas } = (await req.json()) as { id: string; mudancas: Mudancas };
      return json({ agendamento: this.#agendamentos.atualizar(String(id), mudancas, agora) });
    }
    if (url.pathname === "/motor/agendamentos/publicando" && req.method === "POST") {
      const { id } = (await req.json()) as { id: string };
      return json({ ok: this.#agendamentos.marcarPublicando(String(id), agora) });
    }
    if (url.pathname === "/motor/agendamentos/publicados24h" && req.method === "GET") {
      return json({ n: this.#agendamentos.publicadosNas24h(url.searchParams.get("conta") ?? "", agora) });
    }
    if (url.pathname === "/motor/decidir" && req.method === "POST") {
      const { evento, pode_enviar, limite_global } = (await req.json()) as { evento: NovoEvento & { id: number }; pode_enviar: boolean; limite_global?: number };
      const limite = Number.isInteger(limite_global) && limite_global! > 0 ? limite_global! : LIMITE_GLOBAL_PADRAO;
      const decisao = this.#regras.decidir(evento, agora, pode_enviar === true, limite);
      this.#regras.limpar(agora);
      return json(decisao);
    }
    if (url.pathname === "/motor/concluir" && req.method === "POST") {
      const corpo = (await req.json()) as { disparo_id: number; ok?: boolean; codigo?: string | null; privado?: ResultadoDoCanal | null; publico?: ResultadoDoCanal | null };
      if ("privado" in corpo || "publico" in corpo) this.#regras.concluirComentario(corpo.disparo_id, corpo.privado ?? null, corpo.publico ?? null, agora);
      else this.#regras.concluirEnvio(corpo.disparo_id, corpo.ok === true, corpo.codigo ?? null, agora);
      return json({ ok: true });
    }
    if (url.pathname === "/motor/token" && req.method === "GET") {
      // Por conta: o token que alcança a conta (cifrado; só o Worker o abre). O token único de antes só vale enquanto o Worker não
      // conhece nenhuma conta (`tem_contas` false): com contas, conta sem token fica sem token, nunca com o de outra.
      const conta = url.searchParams.get("conta");
      const temContas = this.#regras.contas().length > 0;
      if (conta === null) return json({ token: this.#regras.lerToken() });
      return json({ token: this.#regras.tokenDaConta(conta), legado: temContas ? null : this.#regras.lerToken(), tem_contas: temContas });
    }
    return new Response("nao encontrado", { status: 404 });
  }

  // ---- administração (o Worker já conferiu o Bearer e a assinatura) ----

  async #admin(req: Request, url: URL, agora: number): Promise<Response> {
    const caminho = url.pathname.slice("/admin".length);
    const metodo = req.method;

    if (caminho === "/assinatura" && metodo === "POST") {
      const { assinatura } = (await req.json()) as { assinatura: string };
      return json({ nova: this.#regras.usarAssinatura(String(assinatura), agora) });
    }

    if (caminho === "/estado" && metodo === "GET") {
      const regras = this.#regras.listar();
      const limite = Number(url.searchParams.get("limite_global")) || LIMITE_GLOBAL_PADRAO;
      const tokens = this.#regras.tokensCifrados();
      return json({
        pausado: this.#regras.pausado(),
        pausadas: this.#regras.pausadas(),
        regras_total: regras.length,
        regras_ligadas: regras.filter((r) => r.ligada).length,
        token: this.#regras.lerToken(),
        tokens_cifrados: tokens.map((t) => t.blob),
        tokens_gravados_em: tokens[0]?.gravado_em ?? null,
        contas: this.#regras.contas().map((c) => ({
          id: c.id,
          arroba: c.arroba,
          token: c.token,
          regras: regras.filter((r) => r.contas?.includes(c.id)).length,
          usados_na_ultima_hora: this.#regras.usadosNaHora(agora, c.id),
          pausada: this.#regras.pausadaDaConta(c.id),
        })),
        ultimo_problema: this.#regras.lerProblema(),
        regiao_do_objeto: await this.#descobrirRegiao(),
        regiao_do_ultimo_pedido_a_meta: this.#ultimoPedidoAMeta === null ? null : await this.#descobrirRegiao(),
        ultimo_pedido_a_meta_em: this.#ultimoPedidoAMeta === null ? null : new Date(this.#ultimoPedidoAMeta).toISOString(),
        limite_global_por_hora: limite,
        usados_na_ultima_hora: this.#regras.usadosNaHora(agora),
      });
    }

    if (caminho === "/regras" && metodo === "GET") return json({ pausado: this.#regras.pausado(), pausadas: this.#regras.pausadas(), regras: this.#regras.listar() });

    if (caminho === "/regras" && metodo === "POST") {
      const corpo = await lerJson(req);
      if (!corpo.ok) return erro("O corpo não é um JSON válido.");
      try {
        const dados = validarNovaRegra(corpo.valor, agora, this.#regras.contasParaRegras());
        const cheio = this.#regras.fraseDoLimite(dados.contas);
        if (cheio) return erro(cheio, 409);
        return json({ regra: this.#regras.criar(dados, novoId(), agora) }, 201);
      } catch (e) {
        if (e instanceof ErroDeRegra) return erro(e.message);
        throw e;
      }
    }

    const dela = /^\/regras\/([A-Za-z0-9_-]{1,64})$/.exec(caminho);
    if (dela && metodo === "PUT") {
      const atual = this.#regras.obter(dela[1]!);
      if (!atual) return erro("Não existe regra com esse id.", 404);
      const corpo = await lerJson(req);
      if (!corpo.ok) return erro("O corpo não é um JSON válido.");
      try {
        const { disparos: _d, ...semContagem } = atual;
        const nova = aplicarEdicao(semContagem, corpo.valor, agora, this.#regras.contasParaRegras());
        const cheio = this.#regras.fraseDoLimite(nova.contas, nova.id);
        if (cheio) return erro(cheio, 409);
        this.#regras.salvar(nova);
        return json({ regra: { ...nova, disparos: atual.disparos } });
      } catch (e) {
        if (e instanceof ErroDeRegra) return erro(e.message);
        throw e;
      }
    }
    if (dela && metodo === "DELETE") {
      return this.#regras.apagar(dela[1]!) ? json({ apagada: true }) : erro("Não existe regra com esse id.", 404);
    }

    if (caminho === "/pausa" && metodo === "POST") {
      const corpo = await lerJson(req);
      const v = corpo.ok && typeof corpo.valor === "object" && corpo.valor !== null ? (corpo.valor as Record<string, unknown>) : null;
      if (!v || typeof v.pausado !== "boolean" || Object.keys(v).some((k) => k !== "pausado" && k !== "conta")) return erro("Mande {\"pausado\": true} ou {\"pausado\": false} (e, para uma conta só, \"conta\": \"<id>\").");
      if (v.conta === undefined) {
        this.#regras.definirPausa(v.pausado);
        return json({ pausado: v.pausado });
      }
      if (typeof v.conta !== "string" || !this.#regras.contas().some((c) => c.id === v.conta)) {
        return erro(this.#regras.contas().length === 0 ? "O Worker ainda não conhece nenhuma conta: envie os tokens (ig_enviar_token_ao_webhook) para pausar uma conta só." : "Essa conta não está no Worker. Nada foi alterado.");
      }
      this.#regras.definirPausa(v.pausado, v.conta);
      return json({ pausado: this.#regras.pausado(), pausadas: this.#regras.pausadas(), conta: v.conta, conta_pausada: this.#regras.pausadaDaConta(v.conta) });
    }

    if (caminho === "/disparos" && metodo === "GET") {
      const depois = Math.max(0, Math.trunc(Number(url.searchParams.get("after") ?? 0)) || 0);
      const pedido = Math.trunc(Number(url.searchParams.get("limite") ?? LIMITE_PADRAO));
      const limite = Math.min(LIMITE_MAXIMO, Math.max(1, Number.isFinite(pedido) && pedido > 0 ? pedido : LIMITE_PADRAO));
      const conta = url.searchParams.get("conta") ?? undefined;
      if (conta !== undefined && !/^\d{5,30}$/.test(conta)) return erro("`conta` é o ID numérico da conta do Instagram.");
      const { disparos, temMais } = this.#regras.disparos(depois, limite, conta);
      return json({ disparos, cursor: disparos.length > 0 ? disparos[disparos.length - 1]!.id : depois, tem_mais: temMais });
    }

    if (caminho === "/agendamentos" || caminho.startsWith("/agendamentos/")) return this.#agendamentosAdmin(req, url, caminho, metodo, agora);

    if (caminho === "/token" && metodo === "PUT") {
      // O token único de antes: só enquanto o Worker não conhece contas. Depois, o conector precisa mandar todos (PUT /tokens).
      if (this.#regras.contas().length > 0) {
        return erro("Este Worker já guarda os tokens de várias contas: envie todos de uma vez com o conector 0.10.0 ou mais novo (ig_enviar_token_ao_webhook). Nada foi alterado.", 409);
      }
      const { blob } = (await req.json()) as { blob: string };
      this.#regras.gravarToken(String(blob), agora);
      return json({ gravado_em: new Date(agora).toISOString() });
    }

    if (caminho === "/tokens" && metodo === "PUT") {
      const { tokens, primeira } = (await req.json()) as { tokens: TokenParaGravar[]; primeira: string | null };
      const migradas = this.#regras.gravarTokens(tokens, primeira ?? null, agora);
      return json({ gravado_em: new Date(agora).toISOString(), contas: this.#regras.contas().length, regras_migradas: migradas });
    }

    return new Response("nao encontrado", { status: 404 });
  }

  // ---- os posts agendados (administração) ----

  async #agendamentosAdmin(req: Request, url: URL, caminho: string, metodo: string, agora: number): Promise<Response> {
    const UM_ANO_MS = 366 * 24 * 60 * 60 * 1000;
    const fusoValido = (f: unknown): f is string => {
      if (typeof f !== "string" || f.length === 0 || f.length > 64) return false;
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: f });
        return true;
      } catch {
        return false;
      }
    };
    const lerQuando = (v: unknown): number | null => {
      const ms = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : Number.NaN;
      return Number.isFinite(ms) ? Math.trunc(ms) : null;
    };
    const conferirQuando = (ms: number): string | null => (ms <= agora ? "Esse horário já passou. Escolha um horário no futuro." : ms > agora + UM_ANO_MS ? "O horário está a mais de um ano daqui; o máximo é um ano." : null);

    if (caminho === "/agendamentos" && metodo === "GET") {
      const estado = url.searchParams.get("estado") ?? "todos";
      if (!["todos", "ativos", "agendado", "publicado", "falhou"].includes(estado)) return erro("`estado` é todos, ativos, agendado, publicado ou falhou.");
      const conta = url.searchParams.get("conta") ?? undefined;
      if (conta !== undefined && !/^\d{5,30}$/.test(conta)) return erro("`conta` é o ID numérico da conta do Instagram.");
      const pedido = Math.trunc(Number(url.searchParams.get("limite") ?? 100));
      const limite = Math.min(300, Math.max(1, Number.isFinite(pedido) && pedido > 0 ? pedido : 100));
      const lista = this.#agendamentos.listar({ ...(conta ? { conta } : {}), ...(estado !== "todos" ? { estado: estado as EstadoDoAgendamento | "ativos" } : {}), limite });
      return json({ agendamentos: lista.map(visaoDe), total: lista.length });
    }

    if (caminho === "/agendamentos" && metodo === "POST") {
      const corpo = await lerJson(req);
      if (!corpo.ok || typeof corpo.valor !== "object" || corpo.valor === null || Array.isArray(corpo.valor)) return erro("O corpo não é um JSON válido.");
      const v = corpo.valor as Record<string, unknown>;
      const formato = 'Mande {"conta": "<id>", "quando": "<data ISO>", "fuso": "America/Sao_Paulo", "pedido": {...}}.';
      if (Object.keys(v).some((k) => !["conta", "arroba", "quando", "fuso", "pedido"].includes(k))) return erro(formato);
      if (typeof v.conta !== "string" || !/^\d{5,30}$/.test(v.conta)) return erro("`conta` é o ID numérico da conta do Instagram.");
      const contas = this.#regras.contas();
      if (contas.length > 0 && !contas.some((c) => c.id === v.conta)) return erro("Essa conta não está no Worker: envie os tokens com ig_enviar_token_ao_webhook. Nada foi agendado.", 409);
      if (v.arroba !== undefined && v.arroba !== null && (typeof v.arroba !== "string" || v.arroba.length > 100)) return erro("O @ da conta não serve.");
      const quando = lerQuando(v.quando);
      if (quando === null) return erro("`quando` precisa ser uma data com hora e fuso (2026-12-11T19:00:00-03:00).");
      const passou = conferirQuando(quando);
      if (passou) return erro(passou);
      if (!fusoValido(v.fuso)) return erro("`fuso` precisa ser um fuso válido, como America/Sao_Paulo.");
      let pedido;
      try {
        pedido = validarPedido(v.pedido);
      } catch (e) {
        if (e instanceof ErroDeAgendamento) return erro(e.message);
        throw e;
      }
      if (this.#agendamentos.ativos() >= MAXIMO_DE_AGENDADOS_ATIVOS) return erro(`Já existem ${MAXIMO_DE_AGENDADOS_ATIVOS} posts agendados: cancele ou espere alguns saírem.`, 409);
      const arroba = typeof v.arroba === "string" && v.arroba !== "" ? v.arroba : (contas.find((c) => c.id === v.conta)?.arroba ?? null);
      const novo = this.#agendamentos.criar({ conta_id: v.conta, arroba, pedido, quando, fuso: v.fuso }, novoId(), agora);
      return json({ agendamento: visaoDe(novo) }, 201);
    }

    const dele = /^\/agendamentos\/([A-Za-z0-9_-]{1,64})$/.exec(caminho);
    if (!dele) return new Response("nao encontrado", { status: 404 });
    const atual = this.#agendamentos.obter(dele[1]!);
    if (!atual) return erro("Não existe agendamento com esse id.", 404);

    if (metodo === "GET") return json({ agendamento: visaoDe(atual) });

    if (metodo === "DELETE") {
      if (atual.estado === "publicado") return erro("Esse post já foi publicado; o Instagram não deixa apagar por aqui. Apague pelo app do Instagram.", 409);
      if (atual.fase === "publicando") return erro("Esse post está sendo publicado agora; não dá mais para cancelar.", 409);
      this.#agendamentos.apagar(atual.id);
      return json({ cancelado: true, id: atual.id });
    }

    if (metodo === "PUT") {
      const corpo = await lerJson(req);
      if (!corpo.ok || typeof corpo.valor !== "object" || corpo.valor === null || Array.isArray(corpo.valor)) return erro("O corpo não é um JSON válido.");
      const v = corpo.valor as Record<string, unknown>;
      if (Object.keys(v).length === 0 || Object.keys(v).some((k) => !["quando", "fuso", "legenda"].includes(k))) return erro("Mande `quando`, `fuso` e/ou `legenda`.");
      if (atual.estado === "publicado") return erro("Esse post já foi publicado; não dá para reagendar.", 409);
      if (atual.estado === "processando" || atual.fase === "publicando") return erro("Esse post está sendo publicado agora; espere terminar.", 409);
      let quando: number | undefined;
      if (v.quando !== undefined) {
        const ms = lerQuando(v.quando);
        if (ms === null) return erro("`quando` precisa ser uma data com hora e fuso (2026-12-11T19:00:00-03:00).");
        const passou = conferirQuando(ms);
        if (passou) return erro(passou);
        quando = ms;
      } else if (atual.estado === "falhou") {
        return erro("Esse post falhou: para tentar de novo, diga o novo horário.", 400);
      }
      if (v.fuso !== undefined && !fusoValido(v.fuso)) return erro("`fuso` precisa ser um fuso válido, como America/Sao_Paulo.");
      let pedido;
      if (v.legenda !== undefined) {
        if (typeof v.legenda !== "string") return erro("A legenda precisa ser um texto.");
        const { legenda: _antiga, ...resto } = atual.pedido;
        try {
          pedido = validarPedido(v.legenda.trim() === "" ? resto : { ...resto, legenda: v.legenda });
        } catch (e) {
          if (e instanceof ErroDeAgendamento) return erro(e.message);
          throw e;
        }
      }
      const novo = this.#agendamentos.reagendar(atual.id, { ...(quando !== undefined ? { quando } : {}), ...(typeof v.fuso === "string" ? { fuso: v.fuso } : {}), ...(pedido ? { pedido } : {}) }, agora);
      return novo ? json({ agendamento: visaoDe(novo) }) : erro("Esse post não pode mais ser mudado.", 409);
    }
    return erro("Use GET, PUT ou DELETE.", 405);
  }
}
