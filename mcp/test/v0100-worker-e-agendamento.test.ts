// 0.10.0, etapa C1: o Worker com várias contas, visto pelo conector. Dois tokens, três contas, o Worker de verdade da pasta
// webhook-fila/ sobre SQLite em memória e a Graph falsa de cada lado. Nunca rede, nunca token real. O agendamento (C2) vem na segunda
// parte do arquivo ("0.10.0 C2"), com relógio falso nos dois lados (o conector e o Worker).

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { descobrirContas } from "../src/contas.ts";
import { coletarTokensParaOWorker, enviarTokenAoWebhook, FRASE_WORKER_ANTIGO } from "../src/regras.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { lerCursorDaConta } from "../src/webhook-fila.ts";
import type { Hospedagem } from "../src/hospedagem.ts";
import type { Webhook } from "../src/webhook-fila.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, fechar as fecharFormulario, formularioDe, recusar, textoDe, valoresPreenchidos, voltar, type Cliente, type Resultado } from "./formulario-ajuda.ts";
import { rotasDeDescoberta, type ContaDoToken } from "./graph-falsa.ts";
import { jpeg } from "./jpeg.ts";
import { png } from "./png.ts";
import { hospedagemDeTeste, UploadcareFalso } from "./uploadcare-falso.ts";
import worker from "../../webhook-fila/src/index.ts";
import { admin as adminBruto, graphDoAgendamento, itemDeAgora, montarEnvDeRegras, postar as postarNoWorker, webhook as corpoDoWebhook } from "../../webhook-fila/test/ajuda.ts";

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


// ===========================================================================================================
// Etapa C2: agendamento de posts, de ponta a ponta. O conector (ferramentas e formulários) fala com o Worker de verdade
// (Durable Object sobre SQLite em memória), o Uploadcare e a Graph são falsos, o relógio é um só e fica na mão do teste.
// ===========================================================================================================

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(32)]);
const MIN = 60_000;
const H = 60 * MIN;
/** Quarta-feira, 09/12/2026, 15:00 em São Paulo. */
const AGORA_DO_TESTE = Date.parse("2026-12-09T15:00:00-03:00");
const SEXTA_19H = "2026-12-11T19:00"; // sex 11/12 às 19:00 em São Paulo (22:00 UTC)
const SEXTA_19H_MS = Date.parse("2026-12-11T19:00:00-03:00");
const FRASE_DE_SEXTA = "sex 11/12 às 19:00 (São Paulo)";

/** O Uploadcare falso fala http em 127.0.0.1; o Worker só aceita https (como o CDN de verdade): o endereço devolvido ganha a forma do CDN real. */
const CDN_DE_TESTE = "https://1s4oyld5dc.ucarecd.net";
function hospedagemComCdnHttps(falso: UploadcareFalso): Hospedagem {
  const base = hospedagemDeTeste(falso);
  return { enviar: async (caminho, opcoes) => ({ url: (await base.enviar(caminho, opcoes)).url.replace(falso.base, CDN_DE_TESTE) }) };
}

describe("0.10.0 C2: agendamento de posts", () => {
  let m: Montagem;
  let w: ReturnType<typeof montarEnvDeRegras>;
  let graphDoWorker: ReturnType<typeof graphDoAgendamento>;
  let relogio: { agora: number };
  let uc: UploadcareFalso;
  let pasta: string;
  let chamadasAoWorker: Array<{ metodo: string; caminho: string }>;
  const fechamentos: Array<() => Promise<void>> = [];
  const ambienteAntes = { instalacao: process.env.IG_INSTALACAO, tz: process.env.TZ };

  beforeEach(async () => {
    delete process.env.IG_INSTALACAO;
    process.env.TZ = "America/Sao_Paulo";
    esquecerSegredos();
    relogio = { agora: AGORA_DO_TESTE };
    m = await montar();
    m.ctx.agora = () => relogio.agora;
    pasta = mkdtempSync(join(tmpdir(), "ig-mcp-c2-"));
    uc = new UploadcareFalso();
    await uc.iniciar();
    m.ctx.hospedagem = hospedagemComCdnHttps(uc);
    ligarWorker();
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await uc.parar();
    if (ambienteAntes.instalacao === undefined) delete process.env.IG_INSTALACAO;
    else process.env.IG_INSTALACAO = ambienteAntes.instalacao;
    if (ambienteAntes.tz === undefined) delete process.env.TZ;
    else process.env.TZ = ambienteAntes.tz;
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  /** O Worker de verdade, com a Graph dele falsa e o mesmo relógio do conector. */
  function ligarWorker(estado: Partial<Extract<Webhook, { estado: "ok" }>> = {}, sobrescrever: Parameters<typeof montarEnvDeRegras>[0] = {}): void {
    graphDoWorker = graphDoAgendamento();
    w = montarEnvDeRegras({ RELAY_TOKEN: RELAY, ADMIN_SECRET: ADMIN, IG_TOKEN: undefined, ESPERAR: async () => {}, ...sobrescrever }, { graph: graphDoWorker.g, relogio });
    chamadasAoWorker = [];
    const fetchDoWorker = (async (entrada: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(entrada));
      chamadasAoWorker.push({ metodo: init?.method ?? "GET", caminho: u.pathname + u.search });
      return worker.fetch(new Request(String(entrada), init), w.env);
    }) as typeof fetch;
    m.ctx.webhook = { resolver: async () => ({ estado: "ok", url: URL_DO_WORKER, token: RELAY, admin: ADMIN, ...estado }) as Webhook, fetch: fetchDoWorker };
  }

  async function ligarContas(tokens: Record<string, { usuario?: string; contas: ContaDoToken[] }> = DOIS_TOKENS): Promise<void> {
    rotasDeDescoberta(m.graphFalsa, tokens);
    void m.ctx.contas.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(tokens), preferida: null, pasta: null }));
    await m.ctx.contas.esperar();
  }
  /** Contas ligadas e os tokens já no Worker (o que ig_enviar_token_ao_webhook faz). */
  async function prontoParaAgendar(tokens: Record<string, { usuario?: string; contas: ContaDoToken[] }> = DOIS_TOKENS): Promise<Cliente> {
    await ligarContas(tokens);
    // O dono deu nome aos clientes na página de contas: o primeiro token é a "Loja da Ana", o segundo, o "Studio Mia".
    m.ctx.contas.clientes = Object.fromEntries(m.ctx.contas.tokens.map((t, i) => [t.ref, ["Loja da Ana", "Studio Mia"][i]!]));
    await enviarTokenAoWebhook(m.ctx, { fetch: m.ctx.webhook!.fetch!, agora: m.ctx.agora! });
    return cliente();
  }
  async function cliente(opcoes: Parameters<typeof conectarComFormulario>[1] = {}): Promise<Cliente> {
    const { cliente: c, fechar } = await conectarComFormulario(m.ctx, opcoes);
    fechamentos.push(fechar);
    return c;
  }
  const dados = (r: Resultado) => r.structuredContent as Record<string, any>;
  async function abrir(c: Cliente, nome: string, args: Record<string, unknown> = {}): Promise<Resultado> {
    const aberto = await chamar(c, nome, args);
    assert.equal(aberto.resultType, "input_required", textoDe(aberto));
    return aberto;
  }
  async function dizerSim(c: Cliente, nome: string, args: Record<string, unknown> = {}, resposta: Record<string, unknown> = { confirmo: true }): Promise<Resultado> {
    const aberto = await abrir(c, nome, args);
    return voltar(c, nome, args, aberto, aceitar(resposta));
  }
  const jpegEm = (nome: string, l = 1080, a = 1350): string => {
    const caminho = join(pasta, nome);
    writeFileSync(caminho, jpeg(l, a));
    return caminho;
  };
  const mp4Em = (nome: string): string => {
    const caminho = join(pasta, nome);
    writeFileSync(caminho, MP4);
    return caminho;
  };
  const noWorker = async (caminho = "/agendamentos"): Promise<Array<Record<string, any>>> => ((await (await adminDoWorker(w.env, "GET", caminho)).json()) as { agendamentos: Array<Record<string, any>> }).agendamentos;
  const rodarOCron = (): Promise<void> => worker.scheduled(null, w.env);
  const irPara = (ms: number): void => {
    relogio.agora = ms;
  };
  const semSegredos = (valor: unknown): void => {
    const texto = typeof valor === "string" ? valor : JSON.stringify(valor);
    semToken(texto);
    assert.ok(!texto.includes(uc.base), "o endereço do Uploadcare apareceu");
    assert.ok(!texto.includes("ucarecd.net"), "o endereço do Uploadcare apareceu");
    assert.ok(!texto.includes(CDN_DE_TESTE), "o endereço do Uploadcare apareceu");
  };
  async function lerPagina(url: string): Promise<string> {
    const r = await fetch(url);
    assert.equal(r.status, 200);
    return r.text();
  }

  describe("sem o Worker, ou com o Worker incompleto: uma frase curta de como ligar", () => {
    const POST = () => ({ tipo: "post", quando: SEXTA_19H, imagem: "https://exemplo.com/foto.jpg", legenda: "Oi" });

    it("sem Worker: as quatro ferramentas dizem em uma frase, sem formulário e sem nada no Worker", async () => {
      await ligarContas({ [T1]: { contas: [LOJA] } });
      m.ctx.webhook = undefined;
      const c = await cliente();
      const frase = /Para agendar, o Worker precisa estar ligado: é ele que publica com o computador desligado\. A skill instagram-app-meta ensina a ligar o Worker em poucos passos \(peça: "ligar o Worker"\)\./;
      for (const [nome, args] of [["ig_agendar", POST()], ["ig_reagendar", { id: "abc", legenda: "x" }], ["ig_cancelar_agendado", { id: "abc" }]] as const) {
        const r = await chamar(c, nome, args);
        assert.equal(r.isError, true, nome);
        assert.match(textoDe(r), frase, nome);
        assert.ok(textoDe(r).length < 300, "a frase é curta");
      }
      const lista = await chamar(c, "ig_listar_agendados");
      assert.equal(lista.isError, undefined);
      assert.equal(dados(lista).configurado, false);
      assert.match(dados(lista).aviso, frase);
      assert.deepEqual(chamadasAoWorker, []);
    });

    it("falta o endereço, falta a senha do Worker e falta a senha de administração: cada uma com a sua frase", async () => {
      await ligarContas({ [T1]: { contas: [LOJA] } });
      const c = await cliente();
      m.ctx.webhook = { resolver: async () => ({ estado: "incompleto", falta: "endereco" }) as Webhook, fetch: m.ctx.webhook!.fetch! };
      assert.match(textoDe(await chamar(c, "ig_agendar", POST())), /Falta o endereço do Worker nas configurações da extensão \(ou nas opções do plugin instagram\)\. A skill instagram-app-meta/);
      m.ctx.webhook = { resolver: async () => ({ estado: "incompleto", falta: "token" }) as Webhook, fetch: m.ctx.webhook!.fetch! };
      assert.match(textoDe(await chamar(c, "ig_agendar", POST())), /Falta o token do Worker nas configurações da extensão/);
      ligarWorker({ admin: undefined });
      assert.match(textoDe(await chamar(c, "ig_agendar", POST())), /Falta a senha de administração do Worker nas configurações da extensão \(ou nas opções do plugin instagram\)\. A skill instagram-app-meta.*Nada foi agendado\./);
      assert.match(textoDe(await chamar(c, "ig_cancelar_agendado", { id: "abc" })), /Falta a senha de administração do Worker/);
      // ler a lista não pede a senha de administração quando o Worker também não a tem
      ligarWorker({ admin: undefined }, { ADMIN_SECRET: undefined });
      assert.equal(dados(await chamar(c, "ig_listar_agendados")).configurado, true);
    });

    it("Worker de antes do agendamento: diz para publicar de novo o Worker, e nada é agendado", async () => {
      await ligarContas({ [T1]: { contas: [LOJA] } });
      const c = await cliente();
      const antigo = (async (entrada: string | URL | Request, init?: RequestInit) => {
        const resposta = await worker.fetch(new Request(String(entrada), init), w.env);
        if (new URL(String(entrada)).pathname !== "/estado") return resposta;
        const { agendamento: _a, ...resto } = (await resposta.json()) as Record<string, unknown>;
        return Response.json(resto);
      }) as typeof fetch;
      m.ctx.webhook = { resolver: m.ctx.webhook!.resolver, fetch: antigo };
      const r = await chamar(c, "ig_agendar", POST());
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /O Worker ligado é de antes do agendamento\. Publique de novo o Worker da pasta webhook-fila\/\. A skill instagram-app-meta .* Nada foi agendado\./);
    });

    it("com várias contas, a conta que o Worker ainda não tem manda enviar os tokens", async () => {
      await ligarContas();
      await enviarTokenAoWebhook(m.ctx, { fetch: m.ctx.webhook!.fetch!, agora: m.ctx.agora! });
      await ligarContas({ ...DOIS_TOKENS, ["EAAtokenTresDeTesteMARCADO0123456789abcdef"]: { contas: [{ id: "17841400000000777", username: "recem_chegada" }] } });
      const c = await cliente();
      const r = await chamar(c, "ig_agendar", { ...POST(), conta: "@recem_chegada" });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /O Worker ainda não tem o token de @recem_chegada: peça "enviar os tokens ao Worker" \(ig_enviar_token_ao_webhook\) e agende de novo\. Nada foi agendado\./);
    });
  });

  describe("ig_agendar: o formulário e o que acontece depois do sim", () => {
    it("post com foto do computador: ig_previa mostra a prévia com o horário; o formulário diz conta, o quê, quando e que o Worker publica sozinho; só depois do sim a foto sobe e o Worker guarda", async () => {
      const c = await prontoParaAgendar();
      const foto = jpegEm("foto.jpg");
      const dadosDoAgendamento = { tipo: "post", quando: SEXTA_19H, imagem: foto, legenda: "Novidade na loja!" };
      // a prévia visual vem de ig_previa (o conector nunca abre navegador), com o horário
      const prev = await chamar(c, "ig_previa", { tipo: "agendamento", conta: "@lojadaana", dados: dadosDoAgendamento });
      assert.equal(prev.isError, undefined, textoDe(prev));
      const pv = prev.structuredContent as { url: string; previa_id: string; frase: string };
      assert.equal(pv.frase, `Prévia pronta: ${pv.url}. Abra no navegador do Claude, ao lado, e depois chame a escrita com os mesmos dados.`);
      assert.equal(uc.envios.length, 0, "a prévia do agendamento não sobe arquivo nem fala com o Worker");
      assert.deepEqual(chamadasAoWorker.filter((x) => x.caminho.startsWith("/agendamentos")), []);
      const html = await lerPagina(pv.url);
      assert.ok(html.includes("@lojadaana") && html.includes("Loja da Ana") && html.includes("Novidade na loja!"));
      assert.ok(html.includes(`sai ${FRASE_DE_SEXTA}`), "a prévia diz quando sai");
      assert.ok(html.includes('src="imagem/0"'));
      // a escrita, com os mesmos dados e o previa_id
      const args = { ...dadosDoAgendamento, conta: "@lojadaana", previa_id: pv.previa_id };
      const aberto = await abrir(c, "ig_agendar", args);
      const f = formularioDe(aberto);
      const linhas = f.message.split("\n");
      assert.equal(linhas[0], `No @lojadaana (Loja da Ana): Agendar foto no feed: foto.jpg para ${FRASE_DE_SEXTA}.`);
      assert.ok(f.message.includes("O Worker publica sozinho nessa hora, mesmo com o computador desligado. Dá para mudar o horário ou cancelar antes."));
      assert.ok(!f.message.includes("Depois de publicado"), "não é a frase de publicar agora");
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["texto"]);
      assert.equal(f.requestedSchema.properties.texto!.title, "Legenda");
      assert.equal(valoresPreenchidos(f).texto, "Novidade na loja!");
      semSegredos(f.message);
      // nada saiu antes do sim: nem arquivo, nem Worker
      assert.equal(uc.envios.length, 0);
      assert.deepEqual(chamadasAoWorker.filter((x) => x.caminho.startsWith("/agendamentos")), []);
      // o sim
      const r = await voltar(c, "ig_agendar", args, aberto, aceitar({ texto: "Novidade na loja!" }));
      assert.equal(r.isError, undefined, textoDe(r));
      await assert.rejects(fetch(pv.url), "o formulário voltou: a prévia fechou");
      const res = dados(r).resultado;
      assert.deepEqual([res.agendado, res.estado, res.tipo, res.quando], [true, "agendado", "post", "2026-12-11T22:00:00.000Z"]);
      assert.equal(res.quando_local, "11/12 19:00");
      assert.match(res.frase, new RegExp(`Agendado: foto no feed de @lojadaana para ${FRASE_DE_SEXTA.replace(/[()]/g, "\\$&")}\\. O Worker publica sozinho nessa hora\\.`));
      assert.equal(dados(r).fuso, "America/Sao_Paulo");
      assert.equal(dados(r).conta, "@lojadaana");
      // a foto subiu para ficar (STORE=1) e o Worker tem o pedido com o endereço dela
      assert.equal(uc.envios.length, 1);
      assert.equal(uc.envios[0]!.campos.UPLOADCARE_STORE, "1", "o arquivo fica guardado: o Worker publica depois das 24 h do Uploadcare");
      const [a] = await noWorker();
      assert.deepEqual([a!.conta, a!.arroba, a!.tipo, a!.estado, a!.quando, a!.fuso, a!.legenda], [LOJA.id, "lojadaana", "post", "agendado", "2026-12-11T22:00:00.000Z", "America/Sao_Paulo", "Novidade na loja!"]);
      const pedido = JSON.parse(String(w.sql.exec("SELECT pedido FROM agendamentos").toArray()[0]!.pedido));
      assert.match(pedido.itens[0].url, new RegExp(`^${CDN_DE_TESTE}/[A-Za-z0-9-]+/foto\\.jpg$`));
      semSegredos(r);
    });

    it("a legenda é editável no formulário: o que o dono deixa vai ao Worker", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const args = { tipo: "post", quando: SEXTA_19H, imagem: jpegEm("foto.jpg"), legenda: "Antes" };
      const r = await dizerSim(c, "ig_agendar", args, { texto: "Depois, editada pelo dono" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal((await noWorker())[0]!.legenda, "Depois, editada pelo dono");
      assert.equal(dados(r).editado_pelo_dono, true);
    });

    it("carrossel: o formulário é o que o dono lê (itens, legenda, marcações, aviso do link) e os arquivos sobem na ordem", async () => {
      const c = await prontoParaAgendar();
      const args = {
        tipo: "carrossel",
        conta: "@estudio_mia",
        quando: SEXTA_19H,
        itens: [{ arquivo: jpegEm("capa.jpg") }, { arquivo: jpegEm("dica-1.jpg") }, { arquivo: mp4Em("bastidores.mp4") }, { arquivo: "https://exemplo.com/dica-3.jpg" }],
        legenda: "Quatro dicas para o lançamento",
        colaboradores: ["@parceira"],
        enquete: { opcoes: ["Gostei", "Quero mais"] },
      };
      const aberto = await abrir(c, "ig_agendar", args);
      const f = formularioDe(aberto);
      assert.equal(
        f.message,
        [
          `No @estudio_mia (Studio Mia): Agendar carrossel com 4 itens: capa.jpg, dica-1.jpg, bastidores.mp4 e mais 1 para ${FRASE_DE_SEXTA}.`,
          "",
          "O Worker publica sozinho nessa hora, mesmo com o computador desligado. Dá para mudar o horário ou cancelar antes.",
          "Colaboradores: @parceira",
          "Enquete (a legenda é a pergunta): Gostei / Quero mais",
          "",
          "Item 3 (bastidores.mp4): não consegui ler a duração (ffprobe ausente), então só conferi o tamanho. Vídeo de carrossel precisa ter de 3 s a 60 s.",
          "A imagem do item 4 vem de um link e não foi conferida.",
        ].join("\n"),
      );
      semSegredos(f.message);
      const r = await voltar(c, "ig_agendar", args, aberto, aceitar({ texto: "Quatro dicas para o lançamento" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(uc.envios.map((e) => [e.nomeDoArquivo, e.campos.UPLOADCARE_STORE]), [["foto.jpg", "1"], ["foto.jpg", "1"], ["video.mp4", "1"]]);
      const pedido = JSON.parse(String(w.sql.exec("SELECT pedido FROM agendamentos").toArray()[0]!.pedido));
      assert.deepEqual(pedido.itens.map((i: Record<string, string>) => i.tipo), ["IMAGE", "IMAGE", "VIDEO", "IMAGE"]);
      assert.equal(pedido.itens[3].url, "https://exemplo.com/dica-3.jpg");
      assert.deepEqual([pedido.colaboradores, pedido.complemento], [["parceira"], { tipo: "enquete", opcoes: ["Gostei", "Quero mais"], duracao_estendida: false }]);
      assert.equal(dados(r).conta, "@estudio_mia");
    });

    it("Reels e story: vídeo do computador sobe como vídeo (STORE=1), a capa como foto; story não tem legenda", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const reels = { tipo: "reels", quando: SEXTA_19H, video: mp4Em("reels.mp4"), capa: jpegEm("capa.jpg", 1080, 1920), legenda: "Novo reels", mostrar_no_feed: false };
      const f = formularioDe(await abrir(c, "ig_agendar", reels));
      assert.match(f.message, new RegExp(`^Agendar Reels: reels\\.mp4 para ${FRASE_DE_SEXTA.replace(/[()]/g, "\\$&")}\\.`));
      assert.equal((await dizerSim(c, "ig_agendar", reels, { texto: "Novo reels" })).isError, undefined);
      const story = { tipo: "story", quando: "2026-12-12T09:30", midia: jpegEm("story.jpg", 1080, 1920) };
      const fs = formularioDe(await abrir(c, "ig_agendar", story));
      assert.match(fs.message, /^Agendar story: story\.jpg para sáb 12\/12 às 09:30 \(São Paulo\)\./);
      assert.deepEqual(Object.keys(fs.requestedSchema.properties), ["confirmo"], "story não tem legenda: só a caixa de confirmar");
      assert.equal((await dizerSim(c, "ig_agendar", story)).isError, undefined);
      assert.deepEqual(uc.envios.map((e) => e.nomeDoArquivo), ["video.mp4", "foto.jpg", "foto.jpg"]);
      const lista = await noWorker();
      assert.deepEqual(lista.map((a) => [a.tipo, a.legenda]), [["reels", "Novo reels"], ["story", null]]);
      const pedido = JSON.parse(String(w.sql.exec("SELECT pedido FROM agendamentos WHERE tipo = 'reels'").toArray()[0]!.pedido));
      assert.equal(pedido.mostrar_no_feed, false);
      assert.match(pedido.capa_url, /\/foto\.jpg$/);
    });

    it("recusar ou fechar o formulário: nada sobe e nada é agendado", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const args = { tipo: "post", quando: SEXTA_19H, imagem: jpegEm("foto.jpg"), legenda: "x" };
      for (const resposta of [recusar(), fecharFormulario()]) {
        const aberto = await abrir(c, "ig_agendar", args);
        const r = await voltar(c, "ig_agendar", args, aberto, resposta);
        assert.match(textoDe(r), /Nada foi enviado/);
      }
      assert.equal(uc.envios.length, 0);
      assert.deepEqual(await noWorker(), []);
    });

    it("o arquivo que mudou depois da prévia não é agendado, e nada sobe", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const foto = jpegEm("foto.jpg");
      const args = { tipo: "post", quando: SEXTA_19H, imagem: foto, legenda: "x" };
      const aberto = await abrir(c, "ig_agendar", args);
      writeFileSync(foto, jpeg(1080, 1350, 64));
      const r = await voltar(c, "ig_agendar", args, aberto, aceitar({ texto: "x" }));
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /O arquivo foto\.jpg mudou depois da prévia\. Nada foi agendado; peça de novo\./);
      assert.equal(uc.envios.length, 0);
      assert.deepEqual(await noWorker(), []);
    });

    it("com endereço https não precisa de Uploadcare; arquivo do computador sem a chave recusa com a frase curta, antes do formulário", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      m.ctx.hospedagem = null;
      const https = { tipo: "post", quando: SEXTA_19H, imagem: "https://exemplo.com/foto.jpg", legenda: "Oi" };
      { const rr = await dizerSim(c, "ig_agendar", https, { texto: "Oi" }); assert.equal(rr.isError, undefined, textoDe(rr)); }
      const local = await chamar(c, "ig_agendar", { tipo: "post", quando: SEXTA_19H, imagem: jpegEm("foto.jpg") });
      assert.equal(local.isError, true);
      assert.match(textoDe(local), /Para agendar um arquivo do computador, é preciso a chave pública do Uploadcare nas configurações da extensão .*: é lá que o arquivo fica guardado até a hora de publicar\. Com endereço https, não precisa\. Nada foi agendado\./);
      const video = await chamar(c, "ig_agendar", { tipo: "reels", quando: SEXTA_19H, video: mp4Em("v.mp4") });
      assert.match(textoDe(video), /Uploadcare/);
      assert.equal((await noWorker()).length, 1);
    });

    it("vídeo do computador acima de 100 MB: recusa com a saída (endereço https)", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const grande = join(pasta, "grande.mp4");
      writeFileSync(grande, MP4);
      truncateSync(grande, 120 * 1024 * 1024);
      const r = await chamar(c, "ig_agendar", { tipo: "reels", quando: SEXTA_19H, video: grande });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /grande\.mp4: para agendar, o vídeo do computador vai até 100 MB\. Ponha o vídeo num endereço https e agende com o endereço, ou publique agora com ig_publicar_reels\./);
      assert.equal(uc.pedidos.length, 0);
    });

    it("o horário: formato ruim, passado, a menos de 5 minutos e a mais de um ano são recusados antes de qualquer formulário", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const base = { tipo: "post", imagem: "https://exemplo.com/foto.jpg", legenda: "Oi" };
      const casos: Array<[string, RegExp]> = [
        ["amanhã às 19h", /Não entendi o horário "amanhã às 19h"\. Mande a data e a hora assim: 2026-12-11T19:00 \(vale o relógio do computador\)\. Nada foi agendado\./],
        ["2026-12-11", /Não entendi o horário/],
        ["2026-12-09T14:00", /qua 09\/12 às 14:00 \(São Paulo\) já passou\. Escolha um horário no futuro\./],
        ["2026-12-09T15:03", /qua 09\/12 às 15:03 \(São Paulo\) é daqui a menos de 5 minutos\./],
        ["2028-12-11T19:00", /está a mais de um ano daqui; o máximo é um ano\./],
      ];
      for (const [quando, frase] of casos) {
        const r = await chamar(c, "ig_agendar", { ...base, quando });
        assert.equal(r.isError, true, quando);
        assert.match(textoDe(r), frase, quando);
      }
      // às 15:05 (exatos 5 minutos) já vale
      assert.equal((await abrir(c, "ig_agendar", { ...base, quando: "2026-12-09T15:05" })).resultType, "input_required");
      // com fuso dito, vale o fuso dito: 22:00 em UTC é 19:00 em São Paulo
      const f = formularioDe(await abrir(c, "ig_agendar", { ...base, quando: "2026-12-11T22:00:00Z" }));
      assert.ok(f.message.includes(FRASE_DE_SEXTA));
      assert.deepEqual(await noWorker(), []);
    });

    it("em outro fuso o formulário e o Worker seguem o relógio do computador (Manaus: 19h local são 23h UTC)", async () => {
      process.env.TZ = "America/Manaus";
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const args = { tipo: "post", quando: SEXTA_19H, imagem: "https://exemplo.com/foto.jpg", legenda: "Oi" };
      const f = formularioDe(await abrir(c, "ig_agendar", args));
      assert.ok(f.message.includes("sex 11/12 às 19:00 (Manaus)"), f.message);
      const r = await dizerSim(c, "ig_agendar", args, { texto: "Oi" });
      assert.equal(dados(r).resultado.quando, "2026-12-11T23:00:00.000Z");
      assert.equal((await noWorker())[0]!.fuso, "America/Manaus");
    });

    it("campos que não são do tipo, falta do campo principal, PNG e legenda ruim: tudo junto, antes do formulário", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const quando = SEXTA_19H;
      let r = await chamar(c, "ig_agendar", { tipo: "post", quando, imagem: "https://exemplo.com/a.jpg", video: "https://exemplo.com/v.mp4", itens: [{ arquivo: "https://exemplo.com/b.jpg" }] });
      assert.match(textoDe(r), /O post não usa `itens`, `video`\./);
      r = await chamar(c, "ig_agendar", { tipo: "carrossel", quando });
      assert.match(textoDe(r), /Falta `itens`: a lista de itens do carrossel\./);
      r = await chamar(c, "ig_agendar", { tipo: "story", quando, midia: "https://exemplo.com/s.jpg", legenda: "story não tem" });
      assert.match(textoDe(r), /O story não usa `legenda`\./);
      const pngPath = join(pasta, "foto.png");
      writeFileSync(pngPath, png(60, 30));
      r = await chamar(c, "ig_agendar", { tipo: "post", quando, imagem: pngPath, legenda: "#".repeat(1) + "x".repeat(2300) });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Não publiquei nada e não pedi confirmação/);
      r = await chamar(c, "ig_agendar", { tipo: "post", quando, imagem: "https://exemplo.com/a.jpg", marcacoes: [{ usuario: "fulano" }] });
      assert.match(textoDe(r), /Marcação de @fulano: em foto, informe x e y/);
      r = await chamar(c, "ig_agendar", { tipo: "post", quando, imagem: "https://exemplo.com/a.jpg", enquete: { opcoes: ["só uma"] }, legenda: "Qual?" });
      assert.match(textoDe(r), /A enquete precisa de 2 a 4 opções/);
      assert.deepEqual(await noWorker(), []);
    });

    it("um app sem formulário: agendar, reagendar e cancelar não aparecem e respondem Bloqueado; a lista aparece", async () => {
      await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const c = await cliente({ comFormulario: false });
      const nomes = (await c.listTools()).tools.map((t) => t.name);
      for (const n of ["ig_agendar", "ig_reagendar", "ig_cancelar_agendado"]) assert.ok(!nomes.includes(n), `${n} some`);
      assert.ok(nomes.includes("ig_listar_agendados"));
      const r = await chamar(c, "ig_agendar", { tipo: "post", quando: SEXTA_19H, imagem: "https://exemplo.com/a.jpg" });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Bloqueado: ig_agendar precisa do formulário do app.*agendar um post/s);
    });
  });

  describe("o Worker publica na hora: ponta a ponta", () => {
    it("o post agendado sai quando o relógio chega na hora, com o token da conta; a lista mostra publicado com o link", async () => {
      const c = await prontoParaAgendar();
      await dizerSim(c, "ig_agendar", { tipo: "post", conta: "@estudio_mia", quando: SEXTA_19H, imagem: jpegEm("foto.jpg"), legenda: "Hoje tem novidade" }, { texto: "Hoje tem novidade" });
      irPara(SEXTA_19H_MS - MIN);
      await rodarOCron();
      assert.equal(graphDoWorker.ctl.containers, 0, "um minuto antes, nada");
      irPara(SEXTA_19H_MS + 20_000);
      await rodarOCron();
      const criar = w.graph.chamadas.find((x) => x.url.endsWith(`/${ESTUDIO.id}/media`))!;
      assert.equal(criar.autorizacao, `Bearer ${T2}`);
      assert.equal(criar.corpo.caption, "Hoje tem novidade");
      assert.equal(graphDoWorker.ctl.publicacoes, 1);
      const lista = dados(await chamar(c, "ig_listar_agendados"));
      assert.deepEqual([lista.total, lista.agendados[0].estado, lista.agendados[0].permalink], [1, "publicado", "https://www.instagram.com/p/ABC123/"]);
      assert.match(lista.agendados[0].frase, /publicado · https:\/\/www\.instagram\.com\/p\/ABC123\/$/);
      semSegredos(lista);
    });

    it("o Reels com vídeo do computador espera a Meta processar, nas rodadas seguintes", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      await dizerSim(c, "ig_agendar", { tipo: "reels", quando: SEXTA_19H, video: mp4Em("reels.mp4"), legenda: "Reels" }, { texto: "Reels" });
      graphDoWorker.ctl.status.set("cont-1", { status_code: "IN_PROGRESS" });
      irPara(SEXTA_19H_MS);
      await rodarOCron();
      assert.equal(dados(await chamar(c, "ig_listar_agendados")).agendados[0].estado, "publicando");
      irPara(SEXTA_19H_MS + 2 * MIN);
      await rodarOCron();
      assert.equal(graphDoWorker.ctl.publicacoes, 0);
      graphDoWorker.ctl.status.set("cont-1", { status_code: "FINISHED" });
      irPara(SEXTA_19H_MS + 4 * MIN);
      await rodarOCron();
      assert.equal(dados(await chamar(c, "ig_listar_agendados")).agendados[0].estado, "publicado");
      assert.equal(graphDoWorker.ctl.containers, 1);
    });
  });

  describe("ig_listar_agendados: um agendado, um publicado e um que falhou", () => {
    async function tresEstados(c: Cliente): Promise<void> {
      // 1. já publicado (loja), 2. falhou por "passou da hora" (estúdio), 3. ainda agendado (loja)
      await dizerSim(c, "ig_agendar", { tipo: "post", conta: "@lojadaana", quando: "2026-12-09T16:00", imagem: jpegEm("a.jpg"), legenda: "Promoção de quarta" }, { texto: "Promoção de quarta" });
      await dizerSim(c, "ig_agendar", { tipo: "carrossel", conta: "@estudio_mia", quando: "2026-12-09T17:00", itens: [{ arquivo: jpegEm("b.jpg") }, { arquivo: jpegEm("c.jpg") }, { arquivo: jpegEm("d.jpg") }], legenda: "Bastidores do ensaio" }, { texto: "Bastidores do ensaio" });
      await dizerSim(c, "ig_agendar", { tipo: "reels", conta: "@lojadaana", quando: SEXTA_19H, video: mp4Em("r.mp4"), legenda: "Lançamento da coleção de verão" }, { texto: "Lançamento da coleção de verão" });
      irPara(Date.parse("2026-12-09T16:00:30-03:00"));
      await rodarOCron(); // publica o post da loja
      irPara(Date.parse("2026-12-09T19:30:00-03:00")); // o Worker "voltou" 2 h 30 min depois do carrossel do estúdio
      await rodarOCron();
    }

    it("a saída: cada um com horário local, conta, tipo, legenda e estado; o publicado com o link, o que falhou com o motivo", async () => {
      const c = await prontoParaAgendar();
      await tresEstados(c);
      const r = await chamar(c, "ig_listar_agendados");
      const d = dados(r);
      assert.equal(d.configurado, true);
      assert.equal(d.fuso, "America/Sao_Paulo");
      assert.equal(d.resumo, "1 agendado · 1 publicado · 1 falhou");
      assert.deepEqual(d.agendados.map((a: Record<string, any>) => [a.conta, a.tipo, a.estado]), [["@lojadaana", "reels", "agendado"], ["@estudio_mia", "carrossel", "falhou"], ["@lojadaana", "post", "publicado"]]);
      assert.equal(d.agendados[0].frase, 'sex 11/12 às 19:00 (São Paulo) · @lojadaana · Reels · "Lançamento da coleção de verão" · agendado');
      assert.equal(d.agendados[1].frase, 'qua 09/12 às 17:00 (São Paulo) · @estudio_mia · carrossel de 3 itens · "Bastidores do ensaio" · falhou: Passou da hora: era para sair qua 09/12 às 17:00, mas o Worker só pôde olhar mais de 1 hora depois. Nada foi publicado.');
      assert.equal(d.agendados[2].frase, 'qua 09/12 às 16:00 (São Paulo) · @lojadaana · foto no feed · "Promoção de quarta" · publicado · https://www.instagram.com/p/ABC123/');
      assert.deepEqual([d.agendados[0].quando, d.agendados[0].quando_local], ["2026-12-11T22:00:00.000Z", "11/12 19:00"]);
      assert.equal(d.agendados[2].publicado_em_local, "09/12 16:00");
      assert.match(d.agendados[1].motivo, /^Passou da hora/);
      assert.equal(d.agendados[0].cliente, "Loja da Ana");
      semSegredos(r);
    });

    it("filtra por conta, por cliente (todas as contas dele) e por estado", async () => {
      const c = await prontoParaAgendar();
      await tresEstados(c);
      const doEstudio = dados(await chamar(c, "ig_listar_agendados", { conta: "@estudio_mia" }));
      assert.deepEqual(doEstudio.agendados.map((a: Record<string, any>) => a.estado), ["falhou"]);
      const daLoja = dados(await chamar(c, "ig_listar_agendados", { conta: "Loja da Ana" }));
      assert.deepEqual(daLoja.agendados.map((a: Record<string, any>) => a.tipo), ["reels", "post"]);
      for (const [estado, esperado] of [["agendado", ["reels"]], ["publicado", ["post"]], ["falhou", ["carrossel"]]] as const) {
        const r = dados(await chamar(c, "ig_listar_agendados", { estado }));
        assert.deepEqual(r.agendados.map((a: Record<string, any>) => a.tipo), esperado, estado);
      }
      const desconhecida = await chamar(c, "ig_listar_agendados", { conta: "@naoexiste" });
      assert.equal(desconhecida.isError, true);
    });

    it("sem nada agendado, a resposta diz isso", async () => {
      const c = await prontoParaAgendar();
      const d = dados(await chamar(c, "ig_listar_agendados"));
      assert.deepEqual([d.configurado, d.total, d.aviso], [true, 0, "Nenhum post agendado."]);
    });
  });

  describe("ig_reagendar", () => {
    async function agendado(c: Cliente, extra: Record<string, unknown> = {}): Promise<string> {
      await dizerSim(c, "ig_agendar", { tipo: "post", quando: SEXTA_19H, imagem: jpegEm("foto.jpg"), legenda: "Legenda original", ...extra }, { texto: "Legenda original" });
      return (await noWorker())[0]!.id as string;
    }

    it("o formulário mostra de/para; com o sim o Worker muda o horário e passa a publicar na hora nova", async () => {
      const c = await prontoParaAgendar();
      const id = await agendado(c, { conta: "@lojadaana" });
      const args = { id, quando: "2026-12-12T10:00" };
      const f = formularioDe(await abrir(c, "ig_reagendar", args));
      assert.equal(f.message, "No @lojadaana (Loja da Ana): Mudar a foto no feed de @lojadaana (Loja da Ana).\n\nHorário: de sex 11/12 às 19:00 para sáb 12/12 às 10:00 (São Paulo)");
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["confirmo"]);
      assert.equal((await noWorker())[0]!.quando, "2026-12-11T22:00:00.000Z", "nada mudou antes do sim");
      const r = await dizerSim(c, "ig_reagendar", args);
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(dados(r).resultado.quando, "2026-12-12T13:00:00.000Z");
      assert.match(dados(r).resultado.frase, /Reagendado: foto no feed de @lojadaana \(Loja da Ana\), agora para sáb 12\/12 às 10:00 \(São Paulo\)/);
      assert.deepEqual([dados(r).resultado.conta, dados(r).resultado.cliente], ["@lojadaana", "Loja da Ana"], "o resultado diz de qual conta e cliente é");
      irPara(SEXTA_19H_MS + MIN);
      await rodarOCron();
      assert.equal(graphDoWorker.ctl.containers, 0, "na hora antiga não sai");
      irPara(Date.parse("2026-12-12T10:00:10-03:00"));
      await rodarOCron();
      assert.equal(graphDoWorker.ctl.publicacoes, 1);
    });

    it("a legenda nova vem preenchida para editar, é conferida com as regras de sempre e vai ao Worker", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const id = await agendado(c);
      const args = { id, legenda: "Legenda nova" };
      const aberto = await abrir(c, "ig_reagendar", args);
      const f = formularioDe(aberto);
      assert.equal(f.requestedSchema.properties.texto!.title, "Legenda");
      assert.equal(valoresPreenchidos(f).texto, "Legenda nova");
      const ruim = await voltar(c, "ig_reagendar", args, aberto, aceitar({ texto: "   " }));
      assert.equal(ruim.isError, true);
      assert.equal((await noWorker())[0]!.legenda, "Legenda original");
      const r = await dizerSim(c, "ig_reagendar", args, { texto: "Legenda editada no formulário" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal((await noWorker())[0]!.legenda, "Legenda editada no formulário");
    });

    it("o que falhou volta à fila com um horário novo; sem horário, pede o horário", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      await dizerSim(c, "ig_agendar", { tipo: "post", quando: "2026-12-09T16:00", imagem: jpegEm("foto.jpg"), legenda: "x" }, { texto: "x" });
      const id = (await noWorker())[0]!.id as string;
      irPara(Date.parse("2026-12-09T18:00:00-03:00"));
      await rodarOCron();
      assert.equal((await noWorker())[0]!.estado, "falhou");
      assert.match(textoDe(await chamar(c, "ig_reagendar", { id, legenda: "nova" })), /Esse post falhou: para tentar de novo, diga o novo horário \(`quando`\)\. Nada foi alterado\./);
      const f = formularioDe(await abrir(c, "ig_reagendar", { id, quando: "2026-12-09T19:00" }));
      assert.match(f.message, /O horário anterior falhou \(Passou da hora/);
      assert.equal((await dizerSim(c, "ig_reagendar", { id, quando: "2026-12-09T19:00" })).isError, undefined);
      irPara(Date.parse("2026-12-09T19:00:05-03:00"));
      await rodarOCron();
      assert.equal((await noWorker())[0]!.estado, "publicado");
    });

    it("recusas: sem nada para mudar, id que não existe, já publicado, horário ruim, story com legenda", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const id = await agendado(c);
      assert.match(textoDe(await chamar(c, "ig_reagendar", { id })), /Diga o novo horário \(`quando`\) e\/ou a nova legenda/);
      assert.match(textoDe(await chamar(c, "ig_reagendar", { id: "naoexiste", legenda: "x" })), /Não existe agendamento com esse id/);
      assert.match(textoDe(await chamar(c, "ig_reagendar", { id, quando: "amanhã às 19h" })), /Não entendi o horário/);
      await dizerSim(c, "ig_agendar", { tipo: "story", quando: "2026-12-12T09:30", midia: "https://exemplo.com/s.jpg" });
      const story = (await noWorker()).find((a) => a.tipo === "story")!.id as string;
      assert.match(textoDe(await chamar(c, "ig_reagendar", { id: story, legenda: "oi" })), /Story não tem legenda\./);
      irPara(SEXTA_19H_MS);
      await rodarOCron();
      assert.match(textoDe(await chamar(c, "ig_reagendar", { id, quando: "2026-12-20T10:00" })), /Esse post já foi publicado: não dá para reagendar\./);
    });
  });

  describe("ig_cancelar_agendado", () => {
    async function agendado(c: Cliente, extra: Record<string, unknown> = {}): Promise<string> {
      await dizerSim(c, "ig_agendar", { tipo: "post", quando: SEXTA_19H, imagem: jpegEm("foto.jpg"), legenda: "Legenda original", ...extra }, { texto: "Legenda original" });
      return (await noWorker())[0]!.id as string;
    }

    it("a caixa começa desmarcada; aceitar sem marcar não cancela; marcada, cancela e o Worker não publica", async () => {
      const c = await prontoParaAgendar();
      await dizerSim(c, "ig_agendar", { tipo: "post", conta: "@lojadaana", quando: SEXTA_19H, imagem: jpegEm("foto.jpg"), legenda: "Vai ser cancelado" }, { texto: "Vai ser cancelado" });
      const id = (await noWorker())[0]!.id as string;
      const aberto = await abrir(c, "ig_cancelar_agendado", { id });
      const f = formularioDe(aberto);
      assert.equal(f.message, `No @lojadaana (Loja da Ana): Cancelar a foto no feed de @lojadaana (Loja da Ana).\nHorário: ${FRASE_DE_SEXTA}\nLegenda: "Vai ser cancelado"\nNão será publicado. Para o mesmo post, é preciso agendar de novo.`);
      assert.equal(f.requestedSchema.properties.confirmo!.default, false);
      assert.equal(f.requestedSchema.properties.confirmo!.title, "Cancelar o agendamento");
      const semMarcar = await voltar(c, "ig_cancelar_agendado", { id }, aberto, aceitar({ confirmo: false }));
      assert.match(textoDe(semMarcar), /Nada foi enviado/);
      assert.equal((await noWorker()).length, 1);
      const r = await dizerSim(c, "ig_cancelar_agendado", { id }, { confirmo: true });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(dados(r).resultado.cancelado, true);
      assert.deepEqual([dados(r).resultado.conta, dados(r).resultado.cliente], ["@lojadaana", "Loja da Ana"], "o resultado diz de qual conta e cliente é");
      assert.match(dados(r).resultado.frase, /Cancelado: foto no feed de @lojadaana \(Loja da Ana\) que estava agendada para /);
      assert.deepEqual(await noWorker(), []);
      irPara(SEXTA_19H_MS + MIN);
      await rodarOCron();
      assert.equal(graphDoWorker.ctl.containers, 0);
    });

    it("0.10.1 (N8): a frase concorda com o tipo: a foto estava agendada, o story estava agendado", async () => {
      const c = await prontoParaAgendar();
      const foto = await agendado(c, { conta: "@lojadaana" });
      await dizerSim(c, "ig_agendar", { tipo: "story", conta: "@lojadaana", quando: "2026-12-12T09:30", midia: "https://exemplo.com/s.jpg" });
      const story = (await noWorker()).find((a) => a.tipo === "story")!.id as string;
      assert.match(formularioDe(await abrir(c, "ig_cancelar_agendado", { id: foto })).message, /^No @lojadaana \(Loja da Ana\): Cancelar a foto no feed de /);
      const dela = await dizerSim(c, "ig_cancelar_agendado", { id: foto }, { confirmo: true });
      assert.match(dados(dela).resultado.frase, /de @lojadaana \(Loja da Ana\) que estava agendada para /);
      const dele = await dizerSim(c, "ig_cancelar_agendado", { id: story }, { confirmo: true });
      assert.match(dados(dele).resultado.frase, /Cancelado: story de @lojadaana \(Loja da Ana\) que estava agendado para /);
      assert.doesNotMatch(dados(dele).resultado.frase, /estava agendada/);
    });

    it("com a descoberta das contas ainda correndo, espera: mostra o @ (nunca o ID numérico) e abre com o prefixo da conta do agendamento", async () => {
      const c = await prontoParaAgendar();
      const id = await agendado(c, { conta: "@lojadaana" });
      const reais = m.ctx.contas.contas;
      const esperarReal = m.ctx.contas.esperar.bind(m.ctx.contas);
      const esperarEmDobro = (): void => {
        m.ctx.contas.contas = [];
        m.ctx.contas.esperar = async () => {
          m.ctx.contas.contas = reais;
          await esperarReal();
        };
      };
      for (const [ferramenta, args] of [["ig_cancelar_agendado", { id }], ["ig_reagendar", { id, quando: "2026-12-12T10:00" }]] as const) {
        esperarEmDobro();
        const f = formularioDe(await abrir(c, ferramenta, args));
        assert.match(f.message, /^No @lojadaana \(Loja da Ana\): /, ferramenta);
        assert.doesNotMatch(f.message, new RegExp(String(reais[0]!.id)), `${ferramenta} não mostra o ID numérico`);
      }
    });

    it("com uma conta só, o formulário não leva o prefixo \"No @conta:\"", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      const id = await agendado(c);
      for (const [ferramenta, args] of [["ig_cancelar_agendado", { id }], ["ig_reagendar", { id, quando: "2026-12-12T10:00" }]] as const) {
        const f = formularioDe(await abrir(c, ferramenta, args));
        assert.doesNotMatch(f.message, /^No @/, ferramenta);
        assert.match(f.message, /@lojadaana/, ferramenta);
      }
    });

    it("recusas: id que não existe e post que já saiu", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      await dizerSim(c, "ig_agendar", { tipo: "post", quando: SEXTA_19H, imagem: "https://exemplo.com/foto.jpg", legenda: "x" }, { texto: "x" });
      const id = (await noWorker())[0]!.id as string;
      assert.match(textoDe(await chamar(c, "ig_cancelar_agendado", { id: "naoexiste" })), /Não existe agendamento com esse id/);
      irPara(SEXTA_19H_MS);
      await rodarOCron();
      assert.match(textoDe(await chamar(c, "ig_cancelar_agendado", { id })), /Esse post já foi publicado: o Instagram não deixa apagar por aqui\. Apague pelo app do Instagram\. Nada foi alterado\./);
    });
  });

  describe("o painel mostra os agendados e os que falharam", () => {
    function rotasVazias(contas: ContaDoToken[]): void {
      for (const conta of contas) {
        m.graphFalsa.rota("GET", `/${conta.id}/conversations`, { corpo: { data: [] } });
        m.graphFalsa.rota("GET", `/${conta.id}/media`, { corpo: { data: [] } });
      }
    }

    it("3 contas em 2 clientes: o que sai nas próximas 24 h e o que falhou entram na linha do cliente; o cache de 5 minutos é esquecido ao agendar", async () => {
      const c = await prontoParaAgendar();
      rotasVazias([LOJA, FILIAL, ESTUDIO]);
      const antes = dados(await chamar(c, "ig_painel"));
      assert.equal(antes.frase, "Loja da Ana: em dia · Studio Mia: em dia");
      await dizerSim(c, "ig_agendar", { tipo: "post", conta: "@lojadaana", quando: "2026-12-10T10:00", imagem: jpegEm("a.jpg"), legenda: "Amanhã cedo" }, { texto: "Amanhã cedo" });
      await dizerSim(c, "ig_agendar", { tipo: "post", conta: "@lojadaana", quando: "2026-12-12T10:00", imagem: jpegEm("b.jpg"), legenda: "Depois" }, { texto: "Depois" });
      await dizerSim(c, "ig_agendar", { tipo: "story", conta: "@estudio_mia", quando: "2026-12-09T16:00", midia: jpegEm("s.jpg", 1080, 1920) });
      const depois = dados(await chamar(c, "ig_painel"));
      assert.equal(depois.do_cache, false, "agendar esquece o painel guardado");
      const loja = depois.clientes[0].contas.find((x: Record<string, any>) => x.arroba === "lojadaana");
      assert.equal(loja.agendados_24h, 1, "só o de amanhã cedo: o de dia 12 passa de 24 h");
      assert.equal(depois.clientes[1].contas[0].agendados_24h, 1);
      assert.equal(depois.frase, "Loja da Ana: em dia, 1 agendado nas 24 h · Studio Mia: em dia, 1 agendado nas 24 h");
      // o story do estúdio sai e o Worker fica fora do ar na hora do post da loja: o do estúdio publica, o da loja marca "passou da hora"
      irPara(Date.parse("2026-12-09T16:00:30-03:00"));
      await rodarOCron();
      irPara(Date.parse("2026-12-10T12:00:00-03:00"));
      await rodarOCron();
      const falhou = dados(await chamar(c, "ig_painel", { atualizar: true }));
      const loja2 = falhou.clientes[0].contas.find((x: Record<string, any>) => x.arroba === "lojadaana");
      assert.deepEqual([loja2.agendamentos_que_falharam, loja2.em_dia], [1, false]);
      assert.match(falhou.frase, /^Loja da Ana: @lojadaana 1 agendamento falhou/);
      assert.match(falhou.frase, /Studio Mia: em dia$/);
      assert.equal(falhou.total.com_pendencia, 1);
    });

    it("sem Worker ligado ou com um Worker de antes do agendamento, o painel é o de sempre (sem aviso); com o Worker fora do ar, vem o aviso", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      rotasVazias([LOJA]);
      m.ctx.webhook = undefined;
      const sem = dados(await chamar(c, "ig_painel", { atualizar: true }));
      assert.equal(sem.aviso_dos_agendados, undefined);
      assert.equal(sem.clientes[0].contas[0].agendados_24h, undefined);
      m.ctx.webhook = { resolver: async () => ({ estado: "ok", url: URL_DO_WORKER, token: RELAY, admin: ADMIN }) as Webhook, fetch: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch };
      const fora = dados(await chamar(c, "ig_painel", { atualizar: true }));
      assert.match(fora.aviso_dos_agendados, /Não consegui ler os agendados do Worker/);
      assert.equal(fora.clientes[0].contas[0].em_dia, true, "o painel sai mesmo assim");
    });
  });

  describe("limites e cuidados", () => {
    it("100 posts em 24 h por conta: a Meta já contou 100, o Worker não publica e a lista mostra o motivo", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      await dizerSim(c, "ig_agendar", { tipo: "post", quando: SEXTA_19H, imagem: "https://exemplo.com/foto.jpg", legenda: "Mais um" }, { texto: "Mais um" });
      graphDoWorker.ctl.cota = 100;
      irPara(SEXTA_19H_MS);
      await rodarOCron();
      const d = dados(await chamar(c, "ig_listar_agendados"));
      assert.equal(d.agendados[0].estado, "falhou");
      assert.match(d.agendados[0].motivo, /100 publicações nas últimas 24 h \(o limite é 100\)/);
      assert.equal(graphDoWorker.ctl.containers, 0);
    });

    it("falhou na Meta: o Worker tenta 3 vezes de 5 em 5 minutos, e a lista mostra a tentativa e o motivo", async () => {
      const c = await prontoParaAgendar({ [T1]: { contas: [LOJA] } });
      await dizerSim(c, "ig_agendar", { tipo: "post", quando: SEXTA_19H, imagem: "https://exemplo.com/foto.jpg", legenda: "Vai falhar" }, { texto: "Vai falhar" });
      graphDoWorker.ctl.forcar = (_c, rota) => (rota === "media" ? Response.json({ error: { message: "x", code: 190 } }, { status: 401 }) : undefined);
      irPara(SEXTA_19H_MS);
      await rodarOCron();
      let d = dados(await chamar(c, "ig_listar_agendados")).agendados[0];
      assert.deepEqual([d.estado, d.tentativa], ["agendado", 1]);
      // 0.10.1 (O1): a frase diz quantas vezes falhou, o último motivo e que vai tentar de novo.
      assert.match(d.frase, /agendado \(falhou na tentativa 1 de 3: .*token da conta venceu.*; vai tentar de novo\)$/);
      assert.match(d.motivo, /token da conta venceu/);
      irPara(SEXTA_19H_MS + 5 * MIN);
      await rodarOCron();
      irPara(SEXTA_19H_MS + 10 * MIN);
      await rodarOCron();
      d = dados(await chamar(c, "ig_listar_agendados")).agendados[0];
      assert.equal(d.estado, "falhou");
      assert.match(d.motivo, /3 tentativas/);
    });

    it("nenhum token, senha, endereço do Uploadcare ou do Worker aparece em resposta nenhuma nem no registro de ações", async () => {
      const c = await prontoParaAgendar();
      const saidas: string[] = [];
      const args = { tipo: "post", conta: "@lojadaana", quando: SEXTA_19H, imagem: jpegEm("foto.jpg"), legenda: "Segredo?" };
      saidas.push(JSON.stringify(await dizerSim(c, "ig_agendar", args, { texto: "Segredo?" })));
      const id = (await noWorker())[0]!.id as string;
      saidas.push(JSON.stringify(await chamar(c, "ig_listar_agendados")));
      saidas.push(JSON.stringify(await abrir(c, "ig_reagendar", { id, quando: "2026-12-12T10:00" })));
      saidas.push(JSON.stringify(await abrir(c, "ig_cancelar_agendado", { id })));
      saidas.push(JSON.stringify(await chamar(c, "ig_painel", { atualizar: true })));
      saidas.push(readFileSync(m.caminhoRegistro, "utf8"));
      for (const s of saidas) semSegredos(s);
      assert.match(saidas.at(-1)!, /agendou foto no feed de @lojadaana para sex 11\/12 às 19:00 \(São Paulo\)/);
    });
  });
});
