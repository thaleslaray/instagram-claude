// 0.10.0, etapa C1: o Worker com várias contas, visto pelo conector. Dois tokens, três contas, o Worker de verdade da pasta
// webhook-fila/ sobre SQLite em memória e a Graph falsa de cada lado. Nunca rede, nunca token real. (O agendamento, C2, entra neste
// arquivo no próximo passo.)

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { descobrirContas } from "../src/contas.ts";
import { coletarTokensParaOWorker, enviarTokenAoWebhook, FRASE_WORKER_ANTIGO } from "../src/regras.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { lerCursorDaConta } from "../src/webhook-fila.ts";
import type { Webhook } from "../src/webhook-fila.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, formularioDe, textoDe, voltar, type Cliente, type Resultado } from "./formulario-ajuda.ts";
import { rotasDeDescoberta, type ContaDoToken } from "./graph-falsa.ts";
import worker from "../../webhook-fila/src/index.ts";
import { admin as adminBruto, itemDeAgora, montarEnvDeRegras, postar as postarNoWorker, webhook as corpoDoWebhook } from "../../webhook-fila/test/ajuda.ts";

const URL_DO_WORKER = "https://instagram-webhook-minimo.exemplo.workers.dev";
const RELAY = "relay-token-de-teste-0123456789abcdef";
const ADMIN = "admin-segredo-de-teste-0123456789abcdef";
const T1 = "EAAtokenUmDeTesteMARCADO0123456789abcdef";
const T2 = "EAAtokenDoisDeTesteMARCADO0123456789abcde";
const TODOS = [T1, T2];

const LOJA: ContaDoToken = { id: "17841400000000111", username: "lojadaana" };
const FILIAL: ContaDoToken = { id: "17841400000000222", username: "filial_sul" };
const ESTUDIO: ContaDoToken = { id: "17841400000000333", username: "estudio_mia" };
const FORA: ContaDoToken = { id: "17841400000000999", username: "fora_do_worker" };
const FA = "17841400000001111"; // quem escreve
const FB = "17841400000002222";

const DOIS_TOKENS = {
  [T1]: { usuario: "Portfólio da Ana", contas: [LOJA, FILIAL] },
  [T2]: { usuario: "Estúdio Mia", contas: [ESTUDIO] },
};

const semToken = (valor: unknown): void => {
  const texto = typeof valor === "string" ? valor : JSON.stringify(valor);
  for (const t of [...TODOS, RELAY, ADMIN]) assert.ok(!texto.includes(t), "um segredo apareceu na saída");
};

/** Uma chamada de administração ao Worker, com o RELAY_TOKEN e o ADMIN_SECRET destes testes. */
const adminDoWorker = (env: Parameters<typeof adminBruto>[0], metodo: string, caminho: string, corpo?: unknown) => adminBruto(env, metodo, caminho, corpo, { bearer: RELAY, segredo: ADMIN });

const regraDePreco = (extra: Record<string, unknown> = {}) => ({
  nome: "Preço",
  gatilho: { tipo: "postback", payload: "PRECO" },
  acao: { texto: "O curso custa R$ 297." },
  travas: { uma_vez_por_pessoa: false },
  ...extra,
});

describe("0.10.0 C1: o Worker com várias contas, pelo conector", () => {
  let m: Montagem;
  let w: ReturnType<typeof montarEnvDeRegras>;
  let pasta: string;
  let chamadasAoWorker: Array<{ metodo: string; caminho: string }>;
  const fechamentos: Array<() => Promise<void>> = [];
  const ambienteAntes = process.env.IG_INSTALACAO;

  beforeEach(async () => {
    delete process.env.IG_INSTALACAO;
    esquecerSegredos();
    m = await montar();
    pasta = mkdtempSync(join(tmpdir(), "ig-mcp-c1-"));
    ligarWorker();
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    if (ambienteAntes === undefined) delete process.env.IG_INSTALACAO;
    else process.env.IG_INSTALACAO = ambienteAntes;
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  /** As contas do conector: a descoberta responde pelos tokens (a Graph falsa do conector). */
  async function ligarContas(tokens: Record<string, { usuario?: string; contas: ContaDoToken[] }> = DOIS_TOKENS): Promise<void> {
    rotasDeDescoberta(m.graphFalsa, tokens);
    void m.ctx.contas.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(tokens), preferida: null, pasta: null }));
    await m.ctx.contas.esperar();
  }

  /** O Worker de verdade, ligado ao conector; `estado` e `sobrescrever` simulam problemas de configuração. */
  function ligarWorker(estado: Partial<Extract<Webhook, { estado: "ok" }>> = {}, sobrescrever: Parameters<typeof montarEnvDeRegras>[0] = {}): void {
    w = montarEnvDeRegras({ RELAY_TOKEN: RELAY, ADMIN_SECRET: ADMIN, IG_TOKEN: undefined, RELOGIO: () => Date.now(), ...sobrescrever });
    chamadasAoWorker = [];
    const fetchDoWorker = (async (entrada: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(entrada));
      chamadasAoWorker.push({ metodo: init?.method ?? "GET", caminho: u.pathname + u.search });
      return worker.fetch(new Request(String(entrada), init), w.env);
    }) as typeof fetch;
    m.ctx.webhook = { resolver: async () => ({ estado: "ok", url: URL_DO_WORKER, token: RELAY, admin: ADMIN, ...estado }) as Webhook, fetch: fetchDoWorker };
  }

  async function cliente(): Promise<Cliente> {
    const { cliente: c, fechar } = await conectarComFormulario(m.ctx);
    fechamentos.push(fechar);
    return c;
  }
  const dados = (r: Resultado) => r.structuredContent as Record<string, any>;
  const escritasAoWorker = () => chamadasAoWorker.filter((c) => c.metodo !== "GET");
  async function abrir(c: Cliente, nome: string, args: Record<string, unknown> = {}): Promise<Resultado> {
    const aberto = await chamar(c, nome, args);
    assert.equal(aberto.resultType, "input_required", textoDe(aberto));
    return aberto;
  }
  async function dizerSim(c: Cliente, nome: string, args: Record<string, unknown> = {}): Promise<Resultado> {
    const aberto = await abrir(c, nome, args);
    return voltar(c, nome, args, aberto, aceitar({ confirmo: true }));
  }
  /** Manda os tokens ao Worker pelo formulário e confere que deu certo. */
  async function mandarTokens(c: Cliente): Promise<Resultado> {
    const r = await dizerSim(c, "ig_enviar_token_ao_webhook");
    assert.equal(r.isError, undefined, textoDe(r));
    return r;
  }
  async function criarRegra(c: Cliente, extra: Record<string, unknown> = {}): Promise<string> {
    const r = await dizerSim(c, "ig_criar_regra", regraDePreco(extra));
    assert.equal(r.isError, undefined, textoDe(r));
    return dados(r).resultado.regra_id as string;
  }
  /** Um evento que chega ao Worker para a conta `conta`, escrito por `quem`. */
  const evento = (conta: ContaDoToken, mid: string, quem = FA, payload = "PRECO") => itemDeAgora("postback", payload, mid, { timestamp: Date.now() - 2_000, sender: quem, recipient: conta.id });
  const mandarEventos = (...itens: Array<Record<string, unknown>>) => postarNoWorker(w.env, corpoDoWebhook(...itens));

  describe("ig_enviar_token_ao_webhook: todos os tokens de uma vez", () => {
    it("o formulário diz as contas e que substitui; nenhum token aparece; com o sim o Worker passa a ter as 3 contas e os 2 tokens", async () => {
      await ligarContas();
      const c = await cliente();
      const aberto = await abrir(c, "ig_enviar_token_ao_webhook");
      const f = formularioDe(aberto);
      assert.match(f.message, /Enviar ao webhook com fila os 2 tokens das 3 contas: @lojadaana, @filial_sul e @estudio_mia\./);
      assert.match(f.message, /responde cada conta com o token dela/);
      assert.match(f.message, /Substitui os tokens que ele já tinha/);
      assert.match(f.message, /verificação em duas etapas \(2FA\)/);
      semToken(f.message);
      assert.deepEqual(escritasAoWorker(), [], "nada é escrito antes do sim");
      const r = await voltar(c, "ig_enviar_token_ao_webhook", {}, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual([dados(r).resultado.tokens, dados(r).resultado.contas, dados(r).resultado.origem], [2, 3, "contas"]);
      semToken(r);
      const estado = (await (await adminDoWorker(w.env, "GET", "/estado")).json()) as Record<string, any>;
      assert.deepEqual(estado.contas.map((x: Record<string, unknown>) => [x.id, x.arroba, x.token]), [[LOJA.id, "lojadaana", 1], [FILIAL.id, "filial_sul", 1], [ESTUDIO.id, "estudio_mia", 2]]);
      semToken(estado);
      const lista = dados(await chamar(c, "ig_listar_regras"));
      assert.deepEqual([lista.worker.token_do_instagram.presente, lista.worker.token_do_instagram.origem], [true, "contas"]);
      assert.deepEqual(lista.worker.contas.map((x: Record<string, any>) => x.conta), ["@lojadaana", "@filial_sul", "@estudio_mia"]);
      semToken(lista);
    });

    it("com uma conta só, o formulário é o de sempre", async () => {
      await ligarContas({ [T1]: { contas: [LOJA] } });
      const c = await cliente();
      const f = formularioDe(await abrir(c, "ig_enviar_token_ao_webhook"));
      assert.match(f.message, /Enviar o token do Instagram de @lojadaana ao webhook com fila\./);
    });

    it("coletarTokensParaOWorker: só o que funcionou, com as contas de cada token, e a conta configurada como primeira", async () => {
      await ligarContas({ ...DOIS_TOKENS, ["EAAtokenQueFalhouDeTesteMARCADO012345678"]: { contas: [] } });
      const { tokens, primeira } = await coletarTokensParaOWorker(m.ctx);
      assert.deepEqual(tokens.map((t) => [t.token, t.contas.map((x) => x.id)]), [[T1, [LOJA.id, FILIAL.id]], [T2, [ESTUDIO.id]]]);
      assert.equal(primeira, LOJA.id);
    });

    it("manda a conta preferida como `primeira` (as regras sem dono vão para ela)", async () => {
      rotasDeDescoberta(m.graphFalsa, DOIS_TOKENS);
      void m.ctx.contas.descobrir(() => descobrirContas({ config: m.config, tokens: TODOS, preferida: ESTUDIO.id, pasta: null }));
      await m.ctx.contas.esperar();
      await enviarTokenAoWebhook(m.ctx, { fetch: m.ctx.webhook!.fetch! });
      const e = (await (await adminDoWorker(w.env, "GET", "/estado")).json()) as Record<string, any>;
      assert.deepEqual(e.contas.map((x: Record<string, unknown>) => x.id), [ESTUDIO.id, LOJA.id, FILIAL.id]);
    });

    it("sem nenhuma conta: recusa com a frase de sempre, sem formulário; token que falhou: diz qual", async () => {
      const sem = await montar({ token: null });
      try {
        sem.ctx.webhook = m.ctx.webhook!;
        const { cliente: c, fechar } = await conectarComFormulario(sem.ctx);
        try {
          const r = await chamar(c, "ig_enviar_token_ao_webhook", {});
          assert.equal(r.isError, true);
          assert.match(textoDe(r), /Token não cadastrado/);
        } finally {
          await fechar();
        }
      } finally {
        await sem.fechar();
      }
    });

    it("a página que tirou o último token manda a lista vazia: o Worker esquece todos; pela ferramenta, lista vazia não vale", async () => {
      await ligarContas();
      await mandarTokens(await cliente());
      await ligarContas({});
      await assert.rejects(enviarTokenAoWebhook(m.ctx, { fetch: m.ctx.webhook!.fetch! }), /Token não cadastrado/);
      const r = await enviarTokenAoWebhook(m.ctx, { fetch: m.ctx.webhook!.fetch!, permitirVazio: true });
      assert.deepEqual([r.tokens, r.contas], [0, 0]);
      const e = (await (await adminDoWorker(w.env, "GET", "/estado")).json()) as Record<string, any>;
      assert.deepEqual([e.contas, e.token.presente], [[], false]);
    });

    it("mandar de novo substitui: a conta que saiu do conector sai do Worker", async () => {
      await ligarContas();
      const c = await cliente();
      await mandarTokens(c);
      await ligarContas({ [T1]: DOIS_TOKENS[T1] });
      const r = await mandarTokens(c);
      assert.deepEqual([dados(r).resultado.tokens, dados(r).resultado.contas], [1, 2]);
      assert.deepEqual(((await (await adminDoWorker(w.env, "GET", "/estado")).json()) as Record<string, any>).contas.map((x: Record<string, unknown>) => x.id), [LOJA.id, FILIAL.id]);
    });
  });

  describe("um evento de cada conta é respondido com o token certo", () => {
    it("a regra das três contas responde LOJA e FILIAL com o token 1 e ESTUDIO com o token 2, cada uma pela rota da própria conta", async () => {
      await ligarContas();
      const c = await cliente();
      await mandarTokens(c);
      const id = await criarRegra(c, { contas: ["@lojadaana", "filial_sul", ESTUDIO.id] });
      await mandarEventos(evento(LOJA, "e1"), evento(FILIAL, "e2"), evento(ESTUDIO, "e3"));
      assert.deepEqual(
        w.graph.chamadas.map((x) => [x.url, x.autorizacao]),
        [
          [`https://graph.facebook.com/v27.0/${LOJA.id}/messages`, `Bearer ${T1}`],
          [`https://graph.facebook.com/v27.0/${FILIAL.id}/messages`, `Bearer ${T1}`],
          [`https://graph.facebook.com/v27.0/${ESTUDIO.id}/messages`, `Bearer ${T2}`],
        ],
      );
      const lista = dados(await chamar(c, "ig_listar_regras"));
      assert.deepEqual(lista.regras[0].contas, ["@lojadaana", "@filial_sul", "@estudio_mia"]);
      assert.equal(lista.regras[0].id, id);
      // O histórico diz de qual conta é cada disparo e filtra por conta.
      const hist = dados(await chamar(c, "ig_disparos_das_regras"));
      assert.deepEqual(hist.disparos.map((d: Record<string, any>) => [d.conta, d.resultado]), [["@lojadaana", "ok"], ["@filial_sul", "ok"], ["@estudio_mia", "ok"]]);
      const so = dados(await chamar(c, "ig_disparos_das_regras", { conta: "@estudio_mia" }));
      assert.deepEqual(so.disparos.map((d: Record<string, any>) => d.conta), ["@estudio_mia"]);
      semToken(JSON.stringify([lista, hist, so]));
    });

    it("a regra de uma conta não dispara na outra", async () => {
      await ligarContas();
      const c = await cliente();
      await mandarTokens(c);
      await criarRegra(c, { contas: ["@filial_sul"] });
      await mandarEventos(evento(LOJA, "e1"), evento(ESTUDIO, "e2"));
      assert.equal(w.graph.chamadas.length, 0);
      await mandarEventos(evento(FILIAL, "e3"));
      assert.deepEqual(w.graph.chamadas.map((x) => x.url), [`https://graph.facebook.com/v27.0/${FILIAL.id}/messages`]);
    });

    it("o nome do cliente vale por todas as contas dele", async () => {
      await ligarContas();
      m.ctx.contas.clientes = { [m.ctx.contas.tokens[0]!.ref]: "Loja da Ana" };
      const c = await cliente();
      await mandarTokens(c);
      const r = await dizerSim(c, "ig_criar_regra", regraDePreco({ contas: ["Loja da Ana"] }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(dados(r).resultado.contas, "@lojadaana e @filial_sul");
      await mandarEventos(evento(LOJA, "e1"), evento(FILIAL, "e2"), evento(ESTUDIO, "e3"));
      assert.equal(w.graph.chamadas.length, 2);
    });
  });

  describe("ig_criar_regra e ig_editar_regra com várias contas", () => {
    it("com várias contas, `contas` é obrigatório: a frase lista os @ e nenhum formulário abre", async () => {
      await ligarContas();
      const c = await cliente();
      await mandarTokens(c);
      const r = await chamar(c, "ig_criar_regra", regraDePreco());
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Há 3 contas conectadas: @lojadaana, @filial_sul e @estudio_mia\. Diga para quais contas é a regra no parâmetro `contas`/);
      assert.deepEqual(escritasAoWorker().filter((x) => x.caminho === "/regras"), []);
    });

    it("conta desconhecida recusa; conta que o Worker ainda não tem manda enviar os tokens; Worker sem tokens também", async () => {
      await ligarContas();
      const c = await cliente();
      assert.match(textoDe(await chamar(c, "ig_criar_regra", regraDePreco({ contas: ["@ninguem"] }))), /Não achei a conta "@ninguem"/);
      const semTokens = await chamar(c, "ig_criar_regra", regraDePreco({ contas: ["@lojadaana"] }));
      assert.equal(semTokens.isError, true);
      assert.match(textoDe(semTokens), /O Worker ainda não tem os tokens das contas: envie-os primeiro com ig_enviar_token_ao_webhook/);
      await mandarTokens(c);
      await ligarContas({ ...DOIS_TOKENS, ["EAAtokenTresDeTesteMARCADO0123456789abcd"]: { contas: [FORA] } });
      const fora = await chamar(c, "ig_criar_regra", regraDePreco({ contas: ["@fora_do_worker"] }));
      assert.equal(fora.isError, true);
      assert.match(textoDe(fora), /@fora_do_worker ainda não está no Worker: envie os tokens com ig_enviar_token_ao_webhook/);
    });

    it("o formulário diz as contas; editar `contas` mostra as novas e muda no Worker", async () => {
      await ligarContas();
      const c = await cliente();
      await mandarTokens(c);
      const aberto = await abrir(c, "ig_criar_regra", regraDePreco({ contas: ["@lojadaana", "@filial_sul"] }));
      const f = formularioDe(aberto);
      assert.match(f.message, /Criar a regra "Preço" para @lojadaana e @filial_sul\./);
      const criada = await voltar(c, "ig_criar_regra", regraDePreco({ contas: ["@lojadaana", "@filial_sul"] }), aberto, aceitar({ confirmo: true }));
      const id = dados(criada).resultado.regra_id as string;
      const edicao = { regra_id: id, contas: ["@estudio_mia"] };
      const aberta = await abrir(c, "ig_editar_regra", edicao);
      assert.match(formularioDe(aberta).message, /Contas: @estudio_mia/);
      await voltar(c, "ig_editar_regra", edicao, aberta, aceitar({ confirmo: true }));
      assert.deepEqual(dados(await chamar(c, "ig_listar_regras")).regras[0].contas, ["@estudio_mia"]);
      // O filtro por conta mostra só as regras dela.
      assert.equal(dados(await chamar(c, "ig_listar_regras", { conta: "@lojadaana" })).total, 0);
      assert.equal(dados(await chamar(c, "ig_listar_regras", { conta: "@estudio_mia" })).total, 1);
      assert.match(textoDe(await chamar(c, "ig_listar_regras", { conta: "@ninguem" })), /Não achei a conta "@ninguem"/);
    });

    it("50 regras por conta: a 51ª da conta cheia vem recusada pelo Worker com o @ da conta; as outras contas seguem", async () => {
      await ligarContas();
      const c = await cliente();
      await mandarTokens(c);
      for (let i = 0; i < 50; i++) {
        const r = await adminDoWorker(w.env, "POST", "/regras", { nome: `R${i}`, gatilho: { tipo: "postback", payload: "X" }, acao: { texto: "x" }, contas: [LOJA.id] });
        assert.equal(r.status, 201);
      }
      const cheia = await dizerSim(c, "ig_criar_regra", regraDePreco({ contas: ["@lojadaana"] }));
      assert.equal(cheia.isError, true);
      assert.match(textoDe(cheia), /A conta @lojadaana já tem 50 regras/);
      const outra = await dizerSim(c, "ig_criar_regra", regraDePreco({ contas: ["@filial_sul"] }));
      assert.equal(outra.isError, undefined, textoDe(outra));
    });
  });

  describe("migração: as regras de antes passam para a primeira conta", () => {
    it("a regra sem dono do Worker de token único ganha a conta quando os tokens chegam", async () => {
      await ligarContas();
      const antiga = await adminDoWorker(w.env, "POST", "/regras", regraDePreco({ nome: "Antiga" }));
      assert.equal(antiga.status, 201);
      assert.equal(((await antiga.json()) as Record<string, any>).regra.contas, undefined);
      const c = await cliente();
      const f = formularioDe(await abrir(c, "ig_enviar_token_ao_webhook"));
      assert.match(f.message, /As regras de antes das várias contas, se houver, passam a valer só para a primeira conta\./);
      const r = await mandarTokens(c);
      assert.equal(dados(r).resultado.regras_migradas, 1);
      assert.deepEqual(dados(await chamar(c, "ig_listar_regras")).regras.map((x: Record<string, any>) => [x.nome, x.contas]), [["Antiga", ["@lojadaana"]]]);
      await mandarEventos(evento(FILIAL, "e1"), evento(LOJA, "e2"));
      assert.deepEqual(w.graph.chamadas.map((x) => x.url), [`https://graph.facebook.com/v27.0/${LOJA.id}/messages`]);
    });
  });

  describe("ig_pausar_regras: sem conta pausa todas, com conta só ela", () => {
    async function preparar(): Promise<Cliente> {
      await ligarContas();
      const c = await cliente();
      await mandarTokens(c);
      await criarRegra(c, { contas: ["@lojadaana", "@filial_sul", "@estudio_mia"] });
      return c;
    }
    const quem = () => w.graph.chamadas.map((x) => x.url.split("/")[4]);

    it("com conta: só ela para; as outras seguem; religar pede o formulário", async () => {
      const c = await preparar();
      const r = await chamar(c, "ig_pausar_regras", { pausar: true, conta: "@filial_sul" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(dados(r).contas_pausadas, ["@filial_sul"]);
      assert.match(dados(r).aviso, /respostas automáticas de @filial_sul estão PAUSADAS/);
      await mandarEventos(evento(LOJA, "e1"), evento(FILIAL, "e2"), evento(ESTUDIO, "e3"));
      assert.deepEqual(quem(), [LOJA.id, ESTUDIO.id]);
      const lista = dados(await chamar(c, "ig_listar_regras"));
      assert.deepEqual(lista.contas_pausadas, ["@filial_sul"]);
      assert.equal(lista.pausado, false);
      assert.match(lista.aviso, /As regras de @filial_sul estão PAUSADAS/);
      const religar = { pausar: false, conta: "@filial_sul" };
      const f = formularioDe(await abrir(c, "ig_pausar_regras", religar));
      assert.match(f.message, /Religar as respostas automáticas de @filial_sul\./);
      await dizerSim(c, "ig_pausar_regras", religar);
      w.graph.chamadas.length = 0;
      await mandarEventos(evento(FILIAL, "e4", FB));
      assert.deepEqual(quem(), [FILIAL.id]);
    });

    it("sem conta: pausa todas na hora e religar todas pede o formulário", async () => {
      const c = await preparar();
      await chamar(c, "ig_pausar_regras", { pausar: true, conta: "@filial_sul" });
      const r = await chamar(c, "ig_pausar_regras", { pausar: true });
      assert.equal(dados(r).pausado, true);
      assert.match(dados(r).aviso, /As respostas automáticas estão PAUSADAS/);
      await mandarEventos(evento(LOJA, "e1"), evento(FILIAL, "e2"), evento(ESTUDIO, "e3"));
      assert.equal(w.graph.chamadas.length, 0);
      const f = formularioDe(await abrir(c, "ig_pausar_regras", { pausar: false }));
      assert.match(f.message, /Religar as respostas automáticas de todas as contas \(@lojadaana, @filial_sul e @estudio_mia\)\./);
      await dizerSim(c, "ig_pausar_regras", { pausar: false });
      await mandarEventos(evento(LOJA, "e5", FB), evento(FILIAL, "e6", FB), evento(ESTUDIO, "e7", FB));
      assert.deepEqual(quem(), [LOJA.id, FILIAL.id, ESTUDIO.id], "religar todas também zera a pausa de uma conta só");
    });

    it("pausar o cliente pausa as contas dele; conta fora do Worker recusa com frase clara", async () => {
      const c = await preparar();
      m.ctx.contas.clientes = { [m.ctx.contas.tokens[0]!.ref]: "Loja da Ana" };
      const r = await chamar(c, "ig_pausar_regras", { pausar: true, conta: "Loja da Ana" });
      assert.deepEqual(dados(r).contas_pausadas, ["@lojadaana", "@filial_sul"]);
      await mandarEventos(evento(LOJA, "e1"), evento(FILIAL, "e2"), evento(ESTUDIO, "e3"));
      assert.deepEqual(quem(), [ESTUDIO.id]);
      await ligarContas({ ...DOIS_TOKENS, ["EAAtokenTresDeTesteMARCADO0123456789abcd"]: { contas: [FORA] } });
      const fora = await chamar(c, "ig_pausar_regras", { pausar: true, conta: "@fora_do_worker" });
      assert.equal(fora.isError, true);
      assert.match(textoDe(fora), /@fora_do_worker ainda não está no Worker/);
    });
  });

  describe("ig_eventos_recebidos com várias contas", () => {
    beforeEach(async () => {
      await ligarContas();
      m.graphFalsa.rota("GET", `/${FA}`, { corpo: { id: FA, username: "fulano" } });
      m.graphFalsa.rota("GET", `/${FB}`, { corpo: { id: FB, username: "ciclano" } });
      await mandarEventos(evento(LOJA, "e1"), evento(FILIAL, "e2", FB), evento(ESTUDIO, "e3"), evento(LOJA, "e4", FB));
    });

    it("sem `conta`: todas, cada evento com a conta; o cliente vem quando o dono deu nome", async () => {
      m.ctx.contas.clientes = { [m.ctx.contas.tokens[1]!.ref]: "Estúdio da Mia" };
      const c = await cliente();
      const r = dados(await chamar(c, "ig_eventos_recebidos"));
      assert.deepEqual(r.eventos.map((e: Record<string, any>) => [e.conta, e.cliente ?? null, e.quem.username]), [
        ["@lojadaana", null, "fulano"],
        ["@filial_sul", null, "ciclano"],
        ["@estudio_mia", "Estúdio da Mia", "fulano"],
        ["@lojadaana", null, "ciclano"],
      ]);
      assert.equal(r.total, 4);
      assert.equal(r.marcado_como_lido, true);
      assert.deepEqual(Object.keys(r.cursores).sort(), ["@estudio_mia", "@filial_sul", "@lojadaana"]);
      assert.equal(dados(await chamar(c, "ig_eventos_recebidos")).total, 0, "tudo marcado como lido");
    });

    it("com `conta`: só os dela, e o cursor é por conta (ler uma não marca as outras)", async () => {
      const c = await cliente();
      const loja = dados(await chamar(c, "ig_eventos_recebidos", { conta: "@lojadaana" }));
      assert.deepEqual(loja.eventos.map((e: Record<string, any>) => e.conta), ["@lojadaana", "@lojadaana"]);
      const resto = dados(await chamar(c, "ig_eventos_recebidos"));
      assert.deepEqual(resto.eventos.map((e: Record<string, any>) => e.conta), ["@filial_sul", "@estudio_mia"], "a loja já foi lida; as outras não");
      // O arquivo guarda um cursor por conta, no mesmo endereço.
      assert.ok(lerCursorDaConta(m.caminhoEventos, URL_DO_WORKER, LOJA.id) > 0);
      assert.ok(lerCursorDaConta(m.caminhoEventos, URL_DO_WORKER, FILIAL.id) > 0);
      const arquivo = JSON.parse(readFileSync(m.caminhoEventos, "utf8")) as { url: string; contas: Record<string, number> };
      assert.deepEqual(Object.keys(arquivo.contas).sort(), [ESTUDIO.id, FILIAL.id, LOJA.id].sort());
    });

    it("limite e continuação: junta as contas do mais antigo ao mais novo e a próxima chamada traz o resto sem repetir nem perder", async () => {
      const c = await cliente();
      const um = dados(await chamar(c, "ig_eventos_recebidos", { limite: 3 }));
      assert.equal(um.total, 3);
      assert.equal(um.tem_mais, true);
      const dois = dados(await chamar(c, "ig_eventos_recebidos", { limite: 3 }));
      assert.equal(dois.total, 1);
      assert.deepEqual([...um.eventos, ...dois.eventos].map((e: Record<string, any>) => e.id), [1, 2, 3, 4]);
      assert.equal(dados(await chamar(c, "ig_eventos_recebidos")).total, 0);
    });

    it("`desde_o_inicio` de uma conta lê tudo dela sem mexer no cursor das outras; `marcar_como_lidos: false` só espia", async () => {
      const c = await cliente();
      assert.equal(dados(await chamar(c, "ig_eventos_recebidos", { conta: "@lojadaana", marcar_como_lidos: false })).total, 2);
      assert.equal(dados(await chamar(c, "ig_eventos_recebidos", { conta: "@lojadaana" })).total, 2, "espiar não marcou");
      assert.equal(dados(await chamar(c, "ig_eventos_recebidos", { conta: "@lojadaana" })).total, 0);
      assert.equal(dados(await chamar(c, "ig_eventos_recebidos", { conta: "@lojadaana", desde_o_inicio: true })).total, 2);
      assert.equal(dados(await chamar(c, "ig_eventos_recebidos", { conta: "@filial_sul" })).total, 1);
    });

    it("conta desconhecida recusa; Worker de antes (que ignora `conta`) não mistura as contas", async () => {
      const c = await cliente();
      assert.match(textoDe(await chamar(c, "ig_eventos_recebidos", { conta: "@ninguem" })), /Não achei a conta "@ninguem"/);
      // Um Worker de antes devolve a fila inteira, sem filtrar: o conector confere o recipient_id de cada evento.
      const tudo = (await (await postarNoWorker(w.env, corpoDoWebhook()).then(() => w.env.FILA.get("x").fetch("https://fila/pull?after=0&limite=50"))).json()) as Record<string, unknown>;
      m.ctx.webhook = { resolver: async () => ({ estado: "ok", url: URL_DO_WORKER, token: RELAY }) as Webhook, fetch: (async () => Response.json(tudo)) as typeof fetch };
      const so = dados(await chamar(c, "ig_eventos_recebidos", { conta: "@estudio_mia" }));
      assert.deepEqual(so.eventos.map((e: Record<string, any>) => e.conta), ["@estudio_mia"]);
    });
  });

  describe("convivência com o Worker de antes", () => {
    /** Um Worker de antes das várias contas: o `/estado` não traz `multicontas` e `/tokens` não existe. */
    function ligarWorkerAntigo(): void {
      const chamadas: string[] = [];
      m.ctx.webhook = {
        resolver: async () => ({ estado: "ok", url: URL_DO_WORKER, token: RELAY, admin: ADMIN }) as Webhook,
        fetch: (async (entrada: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(entrada));
          chamadas.push(`${init?.method ?? "GET"} ${u.pathname}`);
          if (u.pathname === "/estado") return Response.json({ pausado: false, regras: { total: 0, ligadas: 0 }, token: { presente: true, origem: "segredo", gravado_em: null }, limite_global_por_hora: 100, usados_na_ultima_hora: 0, ultimo_problema: null });
          if (u.pathname === "/regras" && (init?.method ?? "GET") === "GET") return Response.json({ pausado: false, regras: [] });
          if (u.pathname === "/regras") return Response.json({ regra: { id: "ab12cd34", nome: "Preço", ligada: true, ...JSON.parse(String(init?.body)) } }, { status: 201 });
          return new Response("nao encontrado", { status: 404 });
        }) as typeof fetch,
      };
    }

    it("Worker de antes + conector novo: mandar tokens falha com frase clara; várias contas e regra por conta também; com uma conta só, a regra segue como sempre", async () => {
      await ligarContas();
      ligarWorkerAntigo();
      const c = await cliente();
      const enviar = await chamar(c, "ig_enviar_token_ao_webhook");
      assert.equal(enviar.isError, true);
      assert.ok(textoDe(enviar).startsWith(FRASE_WORKER_ANTIGO), textoDe(enviar));
      await assert.rejects(enviarTokenAoWebhook(m.ctx, { fetch: m.ctx.webhook!.fetch! }), /Esse Worker é de antes das várias contas/);
      const criar = await chamar(c, "ig_criar_regra", regraDePreco({ contas: ["@lojadaana"] }));
      assert.equal(criar.isError, true);
      assert.match(textoDe(criar), /Esse Worker é de antes das várias contas.*Nada foi alterado\./);
      assert.match(textoDe(await chamar(c, "ig_pausar_regras", { pausar: true, conta: "@lojadaana" })), /Esse Worker é de antes das várias contas/);
      assert.match(textoDe(await chamar(c, "ig_disparos_das_regras", { conta: "@lojadaana" })), /Esse Worker é de antes das várias contas/);
      const lista = dados(await chamar(c, "ig_listar_regras"));
      assert.match(lista.aviso, /Esse Worker é de antes das várias contas/);

      // Uma conta só: o conector novo cria a regra sem `contas`, como o de antes.
      await ligarContas({ [T1]: { contas: [LOJA] } });
      const uma = await dizerSim(c, "ig_criar_regra", regraDePreco());
      assert.equal(uma.isError, undefined, textoDe(uma));
    });

    it("conector de antes + Worker novo: o token único é recusado depois que o Worker conhece contas, com frase clara", async () => {
      await ligarContas();
      await mandarTokens(await cliente());
      const velho = await adminDoWorker(w.env, "PUT", "/token", { token: "IGAAtokenDoConectorDeAntes0123456789abcdef" });
      assert.equal(velho.status, 409);
      assert.match(((await velho.json()) as Record<string, string>).erro!, /guarda os tokens de várias contas.*conector 0\.10\.0/);
    });
  });

  describe("uma conta só continua como sempre", () => {
    it("a regra sem `contas`, antes de o Worker ter tokens, vale para a conta única; depois de enviar os tokens ela é da conta", async () => {
      await ligarContas({ [T1]: { contas: [LOJA] } });
      const c = await cliente();
      const id = await criarRegra(c);
      assert.equal(dados(await chamar(c, "ig_listar_regras")).regras[0].contas, undefined);
      await mandarTokens(c);
      assert.deepEqual(dados(await chamar(c, "ig_listar_regras")).regras.map((x: Record<string, any>) => [x.id, x.contas]), [[id, ["@lojadaana"]]]);
      await mandarEventos(evento(LOJA, "e1"));
      assert.deepEqual(w.graph.chamadas.map((x) => [x.url, x.autorizacao]), [[`https://graph.facebook.com/v27.0/${LOJA.id}/messages`, `Bearer ${T1}`]]);
    });
  });

  it("nenhum token, RELAY_TOKEN ou segredo de administração aparece em nenhuma resposta, nem no registro de ações", async () => {
    await ligarContas();
    const c = await cliente();
    const saidas: string[] = [];
    saidas.push(JSON.stringify(await dizerSim(c, "ig_enviar_token_ao_webhook")));
    const id = await criarRegra(c, { contas: ["@lojadaana", "@estudio_mia"] });
    await mandarEventos(evento(LOJA, "e1"));
    for (const [n, args] of [["ig_listar_regras", {}], ["ig_disparos_das_regras", {}], ["ig_eventos_recebidos", {}], ["ig_pausar_regras", { pausar: true, conta: "@lojadaana" }]] as const) saidas.push(JSON.stringify(await chamar(c, n, args)));
    saidas.push(JSON.stringify(await abrir(c, "ig_editar_regra", { regra_id: id, contas: ["@filial_sul"] })));
    saidas.push(readFileSync(m.caminhoRegistro, "utf8"));
    for (const s of saidas) semToken(s);
  });
});
