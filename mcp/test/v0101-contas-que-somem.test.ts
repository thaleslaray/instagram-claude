// 0.10.1 (N1 e N5): conta que some do token nunca passa como se estivesse tudo certo (estado do token, ig_contas, ig_painel, conta pedida, a lista guardada
// antes de regravar) e o painel em cache que pega o nome novo do cliente. N6 tem teste em v0100-correcoes-do-teste-real.
// Tudo contra a Graph falsa em 127.0.0.1, cofre em memória e pasta temporária: nada toca a Meta, o Keychain nem a pasta de dados.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { agendadoComo, estadoEmTexto, type AgendadoDoWorker } from "../src/agendamento.ts";
import { descobrirContas, frasePorTerSaido, RegistroDeContas } from "../src/contas.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { INSTRUCOES } from "../src/servidor.ts";
import { gravarContasSalvas, lerContasQueSairam, lerContasSalvas } from "../src/sincronia.ts";
import { refDoToken } from "../src/tokens-extras.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { chamar, conectarComFormulario, textoDe, type Cliente, type FormularioPedido } from "./formulario-ajuda.ts";
import { rotasDeDescoberta, type ContaDoToken, type PedidoRegistrado } from "./graph-falsa.ts";

const T1 = "EAAtokenUmDeTesteMARCADO0123456789abcdef";
const T2 = "EAAtokenDoisDeTesteMARCADO0123456789abcde";
const LOJA: ContaDoToken = { id: "17841400000000111", username: "lojadaana" };
const FILIAL: ContaDoToken = { id: "17841400000000222", username: "filial_sul" };
const ESTUDIO: ContaDoToken = { id: "17841400000000333", username: "estudio_mia" };

type Rotas = Record<string, { usuario?: string; contas: ContaDoToken[] }>;

describe("0.10.1: contas que somem e painel em cache", () => {
  let m: Montagem;
  let pasta: string;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    m = await montar({ token: T1, executar: async () => ({ codigo: 0, stdout: "", stderr: "" }) });
    pasta = mkdtempSync(join(tmpdir(), "ig-v0101-"));
    m.graphFalsa.rota("GET", "/me/permissions", { corpo: { data: [{ permission: "instagram_basic", status: "granted" }] } });
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  /** Liga a descoberta com as rotas (o objeto é mutável: mudar `rotas` e chamar `recarregar` simula a Meta mudando). */
  async function ligar(rotas: Rotas, opcoes: { preferida?: string | null; clientes?: Record<string, string> } = {}): Promise<void> {
    rotasDeDescoberta(m.graphFalsa, rotas);
    void m.ctx.contas.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(rotas), preferida: opcoes.preferida ?? null, pasta }).then((r) => ({ ...r, clientes: opcoes.clientes ?? m.ctx.contas.clientes })));
    await m.ctx.contas.esperar();
  }
  async function cliente(aoFormulario: (f: FormularioPedido) => { acao: "recusar" } | { acao: "aceitar" } = () => ({ acao: "recusar" })): Promise<{ c: Cliente; formularios: FormularioPedido[] }> {
    const { cliente: c, formularios, fechar } = await conectarComFormulario(m.ctx, { aoFormulario: aoFormulario });
    fechamentos.push(fechar);
    return { c: c as Cliente, formularios };
  }
  const dados = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent as Record<string, any>;

  // =============================================================================================
  describe("N1: conta que some do token nunca passa como se estivesse tudo certo", () => {
    const rotasDoPiloto = (): Rotas => ({ [T1]: { usuario: "Piloto Teste DMs System User", contas: [LOJA] }, [T2]: { usuario: "Outro Cliente", contas: [FILIAL] } });

    async function comAContaFora(): Promise<Rotas> {
      const rotas = rotasDoPiloto();
      await ligar(rotas, { preferida: LOJA.id });
      m.graphFalsa.padrao((p) => ({ corpo: { id: p.caminho.slice(1), username: p.caminho.slice(1) === LOJA.id ? LOJA.username : FILIAL.username, followers_count: 1, media_count: 1, data: [] } }));
      rotas[T1]!.contas = []; // a Meta parou de devolver a @lojadaana neste token
      await m.ctx.contas.recarregar();
      return rotas;
    }

    it("ig_estado_do_token: saudavel false, com o token sem conta e a conta que saiu (e que era a do campo da extensão)", async () => {
      await comAContaFora();
      const { c } = await cliente();
      const r = dados(await chamar(c, "ig_estado_do_token"));
      assert.equal(r.saudavel, false);
      assert.ok(r.problemas.includes("O token 1 (Piloto Teste DMs) não alcança mais nenhuma conta."), JSON.stringify(r.problemas));
      assert.ok(
        r.problemas.includes("A @lojadaana saiu do token 1 (Piloto Teste DMs): confira no Gerenciador de Negócios da Meta. Ela é a conta do campo da extensão."),
        JSON.stringify(r.problemas),
      );
      assert.equal(r.tokens[0].ok, true);
      assert.deepEqual(r.tokens[0].contas, []);
    });

    it("sem a conta do campo, a frase não diz que era a dela; quando a conta volta, tudo fica saudável de novo", async () => {
      const rotas = rotasDoPiloto();
      await ligar(rotas, { preferida: FILIAL.id });
      rotas[T1]!.contas = [];
      await m.ctx.contas.recarregar();
      const { c } = await cliente();
      const r = dados(await chamar(c, "ig_estado_do_token"));
      assert.ok(r.problemas.includes("A @lojadaana saiu do token 1 (Piloto Teste DMs): confira no Gerenciador de Negócios da Meta."), JSON.stringify(r.problemas));
      assert.ok(!r.problemas.some((p: string) => /campo da extensão/.test(p)));
      rotas[T1]!.contas = [LOJA];
      await m.ctx.contas.recarregar();
      const volta = dados(await chamar(c, "ig_estado_do_token"));
      assert.equal(volta.saudavel, true, JSON.stringify(volta.problemas));
      assert.deepEqual(volta.problemas, []);
      assert.deepEqual(m.ctx.contas.contasQueSairam(), []);
    });

    it("ig_contas: cita o token vazio e a conta que saiu, nos dados e na frase", async () => {
      await comAContaFora();
      const { c } = await cliente();
      const r = dados(await chamar(c, "ig_contas"));
      assert.match(r.frase, /O token 1 \(Piloto Teste DMs\) não alcança mais nenhuma conta\./);
      assert.match(r.frase, /A @lojadaana saiu do token 1 \(Piloto Teste DMs\): confira no Gerenciador de Negócios da Meta\. Ela é a conta do campo da extensão\./);
      assert.deepEqual(r.tokens_sem_conta, [{ token: "token 1", cliente: "Piloto Teste DMs" }]);
      assert.deepEqual(r.contas_que_sairam, [{ conta: "@lojadaana", id: LOJA.id, token: "token 1", do_campo_da_extensao: true }]);
      assert.deepEqual(r.contas.map((x: { arroba: string }) => x.arroba), ["filial_sul"], "a conta que ficou continua listada");
    });

    it("ig_painel: o cliente sem conta é problema, nunca \"em dia\"", async () => {
      await comAContaFora();
      const { c } = await cliente();
      const r = dados(await chamar(c, "ig_painel", { atualizar: true }));
      const piloto = r.clientes.find((x: { cliente: string }) => x.cliente === "Piloto Teste DMs");
      assert.equal(piloto.sem_conta, true);
      assert.deepEqual(piloto.contas_que_sairam, ["@lojadaana"]);
      assert.match(r.frase, /Piloto Teste DMs: sem conta \(o token 1 não alcança mais nenhuma conta\); a @lojadaana saiu do token 1/);
      assert.doesNotMatch(r.frase, /Piloto Teste DMs: em dia/);
      assert.ok(r.total.com_problema >= 1);
    });

    it("conta pedida que já esteve conectada: \"a @x saiu do token N (cliente)\" em vez de \"Não achei a conta\"", async () => {
      await comAContaFora();
      const { c } = await cliente();
      for (const pedido of ["lojadaana", "@lojadaana", LOJA.id]) {
        const r = await chamar(c, "ig_conta", { conta: pedido });
        assert.equal(r.isError, true);
        assert.match(textoDe(r), /A @lojadaana saiu do token 1 \(Piloto Teste DMs\): confira no Gerenciador de Negócios da Meta\. Ela é a conta do campo da extensão\. Nada foi feito\./, pedido);
        assert.doesNotMatch(textoDe(r), /Não achei a conta/, pedido);
      }
      const desconhecida = await chamar(c, "ig_conta", { conta: "ninguem_aqui" });
      assert.match(textoDe(desconhecida), /Não achei a conta "ninguem_aqui"/, "conta que nunca existiu continua como antes");
    });

    it("se todas as contas somem, a recusa diz o motivo (não só \"nenhuma conta disponível\")", async () => {
      const rotas: Rotas = { [T1]: { usuario: "Piloto System User", contas: [LOJA] } };
      await ligar(rotas, { preferida: LOJA.id });
      rotas[T1]!.contas = [];
      await m.ctx.contas.recarregar();
      const { c } = await cliente();
      const r = await chamar(c, "ig_conta");
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Nenhuma conta do Instagram está disponível agora\. O token 1 \(Piloto\) não alcança mais nenhuma conta\. A @lojadaana saiu do token 1 \(Piloto\)/);
    });

    it("token que o dono tirou da lista, ou que falhou, não vira \"conta que saiu\"", async () => {
      const rotas = rotasDoPiloto();
      await ligar(rotas, { preferida: LOJA.id });
      delete rotas[T1]; // o dono removeu o token 1 de propósito
      await m.ctx.contas.recarregar();
      assert.deepEqual(m.ctx.contas.contasQueSairam(), []);
      assert.deepEqual(m.ctx.contas.problemasDeConta(), []);

      const outras: Rotas = { [T1]: { usuario: "Piloto", contas: [LOJA] } };
      m.graphFalsa.rota("GET", "/me/assigned_instagram_accounts", { status: 400, corpo: { error: { message: "token vencido", type: "OAuthException", code: 190 } } });
      await m.ctx.contas.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(outras), preferida: null, pasta }));
      assert.deepEqual(m.ctx.contas.contasQueSairam(), [], "token que falhou: o motivo já está no token");
    });

    it("a lista de antes não se perde: guardada com o token de cada conta, ainda vale depois de regravar e de reiniciar", async () => {
      const caminho = join(pasta, "configuracao.json");
      const rotas = rotasDoPiloto();
      rotasDeDescoberta(m.graphFalsa, rotas);
      // Partida 1: as duas contas.
      const r1 = new RegistroDeContas();
      await r1.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(rotas), preferida: LOJA.id, pasta: null }));
      const g1 = r1.paraGuardar();
      assert.deepEqual(g1.contas.map((x) => [x.arroba, x.ref]), [["lojadaana", refDoToken(T1)], ["filial_sul", refDoToken(T2)]]);
      gravarContasSalvas(g1.contas, caminho, g1.saidas);
      assert.deepEqual(lerContasSalvas(caminho), g1.contas);
      assert.deepEqual(lerContasQueSairam(caminho), []);

      // Partida 2: a Meta não devolve mais a @lojadaana. A lista guardada é lida ANTES de regravar e a conta aparece como "saiu".
      rotas[T1]!.contas = [];
      const r2 = new RegistroDeContas();
      r2.conhecidasDeAntes = [...lerContasSalvas(caminho), ...lerContasQueSairam(caminho)];
      await r2.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(rotas), preferida: LOJA.id, pasta: null }));
      assert.deepEqual(r2.contasQueSairam().map((x) => [x.arroba, x.token, x.do_campo]), [["lojadaana", 1, true]]);
      const g2 = r2.paraGuardar();
      gravarContasSalvas(g2.contas, caminho, g2.saidas);
      assert.deepEqual(lerContasSalvas(caminho).map((x) => x.arroba), ["filial_sul"], "`contas` ficou sem a conta que saiu");
      assert.deepEqual(lerContasQueSairam(caminho).map((x) => x.arroba), ["lojadaana"], "mas a lista das que saíram guarda a conta");
      assert.ok(JSON.stringify(JSON.parse(readFileSync(caminho, "utf8"))).includes("contas_que_sairam"));

      // Partida 3 (reiniciou de novo, a conta continua fora): ainda sabe que ela saiu.
      const r3 = new RegistroDeContas();
      r3.conhecidasDeAntes = [...lerContasSalvas(caminho), ...lerContasQueSairam(caminho)];
      await r3.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(rotas), preferida: LOJA.id, pasta: null }));
      assert.deepEqual(r3.contasQueSairam().map((x) => x.arroba), ["lojadaana"]);

      // A conta volta: a lista das que saíram esvazia e o arquivo perde a chave.
      rotas[T1]!.contas = [LOJA];
      await r3.recarregar();
      assert.deepEqual(r3.contasQueSairam(), []);
      const g3 = r3.paraGuardar();
      gravarContasSalvas(g3.contas, caminho, g3.saidas);
      assert.deepEqual(lerContasQueSairam(caminho), []);
      assert.ok(!("contas_que_sairam" in JSON.parse(readFileSync(caminho, "utf8"))));
    });

    it("lista guardada por uma versão anterior (sem o token de cada conta) não dá alarme falso", async () => {
      const rotas = rotasDoPiloto();
      rotasDeDescoberta(m.graphFalsa, rotas);
      const r = new RegistroDeContas();
      r.conhecidasDeAntes = [{ id: ESTUDIO.id, arroba: "estudio_mia" }];
      await r.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(rotas), preferida: null, pasta: null }));
      assert.equal(r.contas.length, 2, "a descoberta rodou");
      assert.deepEqual(r.contasQueSairam(), []);
    });

    it("gravar sem contas que saíram não muda o formato de antes (o arquivo só ganha `ref` quando há)", async () => {
      const caminho = join(pasta, "configuracao.json");
      gravarContasSalvas([{ id: LOJA.id, arroba: "lojadaana" }, { id: FILIAL.id, arroba: null }], caminho);
      assert.deepEqual(JSON.parse(readFileSync(caminho, "utf8")).contas, [{ id: LOJA.id, arroba: "lojadaana" }, { id: FILIAL.id, arroba: null }]);
    });

    it("frasePorTerSaido: com ID quando a conta não tem @", () => {
      assert.equal(frasePorTerSaido({ arroba: null, id: LOJA.id, rotulo_do_token: "token 2", do_campo: false }), `A ${LOJA.id} saiu do token 2: confira no Gerenciador de Negócios da Meta.`);
    });
  });

  // =============================================================================================
  describe("N5: o painel em cache pega o nome novo do cliente", () => {
    it("renomear o cliente dentro dos 5 minutos refaz o painel, sem `atualizar`", async () => {
      const rotas: Rotas = { [T1]: { usuario: "Piloto Terminal Church System User", contas: [LOJA] } };
      await ligar(rotas);
      m.graphFalsa.padrao((p: PedidoRegistrado) => ({ corpo: { id: p.caminho.slice(1), username: "lojadaana", data: [] } }));
      const { c } = await cliente();
      const primeiro = dados(await chamar(c, "ig_painel"));
      assert.equal(primeiro.do_cache, false);
      assert.equal(primeiro.clientes[0].cliente, "Piloto Terminal Church");
      assert.equal(dados(await chamar(c, "ig_painel")).do_cache, true, "sem mudança, vem do cache");
      m.ctx.contas.clientes = { [refDoToken(T1)]: "Igreja Teste QA" }; // o que a página de contas faz ao renomear
      const depois = dados(await chamar(c, "ig_painel"));
      assert.equal(depois.do_cache, false, "o nome mudou: refez");
      assert.equal(depois.clientes[0].cliente, "Igreja Teste QA");
      assert.match(depois.frase, /^Igreja Teste QA: /);
      m.ctx.contas.clientes = {};
      assert.equal(dados(await chamar(c, "ig_painel")).clientes[0].cliente, "Piloto Terminal Church", "tirar o nome também refaz");
    });
  });
});
