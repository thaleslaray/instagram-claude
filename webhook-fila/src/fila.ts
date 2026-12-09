// Durable Object `Fila`: guarda os eventos e entrega por `/pull`; desde a 0.12.0 guarda também as regras, o estado do motor
// (pausa, token cifrado, último problema), o histórico de disparos e as assinaturas já usadas das rotas de administração.
// Uma instância só (`principal`), escolhida pelo Worker. Quem conversa com ele é só o Worker (o Durable Object não tem endereço público).

import { LIMITE_MAXIMO, LIMITE_PADRAO, Repositorio } from "./repositorio.ts";
import { ErroDeRegra } from "./mensagem.ts";
import { aplicarEdicao, LIMITE_GLOBAL_PADRAO, validarNovaRegra } from "./regra.ts";
import { RepositorioDeRegras, type TokenParaGravar } from "./regras-repositorio.ts";
import type { EstadoDoObjeto, NovoEvento } from "./tipos.ts";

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

  constructor(estado: EstadoDoObjeto, _env?: unknown) {
    this.#repo = new Repositorio(estado.storage.sql);
    this.#regras = new RepositorioDeRegras(estado.storage.sql);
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
    if (url.pathname === "/motor/decidir" && req.method === "POST") {
      const { evento, pode_enviar, limite_global } = (await req.json()) as { evento: NovoEvento & { id: number }; pode_enviar: boolean; limite_global?: number };
      const limite = Number.isInteger(limite_global) && limite_global! > 0 ? limite_global! : LIMITE_GLOBAL_PADRAO;
      const decisao = this.#regras.decidir(evento, agora, pode_enviar === true, limite);
      this.#regras.limpar(agora);
      return json(decisao);
    }
    if (url.pathname === "/motor/concluir" && req.method === "POST") {
      const { disparo_id, ok, codigo } = (await req.json()) as { disparo_id: number; ok: boolean; codigo: string | null };
      this.#regras.concluirEnvio(disparo_id, ok === true, codigo ?? null, agora);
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
}
