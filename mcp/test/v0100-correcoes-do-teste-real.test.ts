// 0.10.0, correções do teste real: uma frase certa para Worker sem agendamento (D1), a pergunta de conta depois da checagem do Worker (D2),
// o título da caixa do cartão (D3), os avisos do Worker numa frase só (D4), a concordância da busca (D5), conta repetida como aviso (D6),
// o nome de cliente sem sufixo técnico (O1), a pergunta "@conta (Cliente)" (O2) e a conversa sem o outro participante (O3).
// Tudo contra a Graph falsa em 127.0.0.1, cofre em memória e executor falso: nada toca a Meta, o Keychain ou a pasta de dados de verdade.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fraseSemWorker } from "../src/agendamento.ts";
import { descobrirContas, nomeSemSufixoTecnico, RegistroDeContas, resolverConta } from "../src/contas.ts";
import { camposDoFormulario } from "../src/escrita.ts";
import { chamarAdmin, FRASE_SEM_ADMIN } from "../src/regras.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { gravarCliente, lerClientes } from "../src/sincronia.ts";
import { refDoToken } from "../src/tokens-extras.ts";
import { fraseDeConfiguracaoDoWebhook, type Webhook } from "../src/webhook-fila.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { chamar, conectarComFormulario, textoDe, type Cliente, type FormularioPedido, type RespostaDoDono } from "./formulario-ajuda.ts";
import { rotasDeDescoberta, type ContaDoToken } from "./graph-falsa.ts";

const T1 = "EAAtokenUmDeTesteMARCADO0123456789abcdef";
const T2 = "EAAtokenDoisDeTesteMARCADO0123456789abcde";
const LOJA: ContaDoToken = { id: "17841400000000111", username: "lojadaana" };
const FILIAL: ContaDoToken = { id: "17841400000000222", username: "filial_sul" };
const PESSOA = "17841400000002222";
const H = 3_600_000;
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");

type Rotas = Record<string, { usuario?: string; contas: ContaDoToken[] }>;
const DUAS: Rotas = { [T1]: { usuario: "Portfólio da Ana System User", contas: [LOJA, FILIAL] } };

describe("0.10.0: correções do teste real", () => {
  let m: Montagem;
  let pasta: string;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    m = await montar({ token: T1, executar: async () => ({ codigo: 0, stdout: "", stderr: "" }) });
    pasta = mkdtempSync(join(tmpdir(), "ig-correcoes-"));
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  async function ligar(rotas: Rotas): Promise<void> {
    rotasDeDescoberta(m.graphFalsa, rotas);
    void m.ctx.contas.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(rotas), preferida: null, pasta, clientes: lerClientes(m.caminhoConfiguracao) } as never).then((r) => ({ ...r, clientes: lerClientes(m.caminhoConfiguracao) })));
    await m.ctx.contas.esperar();
  }
  async function cliente(aoFormulario: (f: FormularioPedido) => RespostaDoDono | Promise<RespostaDoDono> = () => ({ acao: "recusar" })): Promise<{ c: Cliente; formularios: FormularioPedido[] }> {
    const { cliente: c, formularios, fechar } = await conectarComFormulario(m.ctx, { aoFormulario });
    fechamentos.push(fechar);
    return { c: c as Cliente, formularios };
  }

  describe("D1: Worker sem as rotas de agendamento", () => {
    const web = { estado: "ok", url: "https://worker.exemplo.workers.dev", token: "relay-token-de-teste-0123456789abcdef" } as Extract<Webhook, { estado: "ok" }>;
    const f404 = (async () => new Response("not found", { status: 404 })) as typeof fetch;

    it("404 em /agendamentos fala do agendamento; em /regras, das regras; em /tokens, das várias contas", async () => {
      await assert.rejects(chamarAdmin(web, { metodo: "GET", caminho: "/agendamentos?estado=todos" }, { fetch: f404 }), /O Worker publicado é de antes da versão com agendamento\. Publique de novo o da pasta webhook-fila\//);
      await assert.rejects(chamarAdmin(web, { metodo: "GET", caminho: "/regras" }, { fetch: f404 }), /rotas das regras/);
      await assert.rejects(chamarAdmin(web, { metodo: "GET", caminho: "/tokens" }, { fetch: f404 }), /antes das várias contas/);
    });

    it("ig_listar_agendados e ig_painel repetem a frase certa", async () => {
      await ligar({ [T1]: { contas: [LOJA] } });
      m.ctx.webhook = { resolver: async () => ({ ...web, admin: "admin-segredo-de-teste-0123456789abcdef" }), fetch: f404 };
      m.graphFalsa.padrao((p) => ({ corpo: { data: [], id: p.caminho.slice(1), username: "lojadaana" } }));
      const { c } = await cliente();
      const lista = await chamar(c, "ig_listar_agendados");
      assert.match(textoDe(lista), /antes da versão com agendamento/);
      assert.doesNotMatch(textoDe(lista), /rotas das regras/);
      const painel = await chamar(c, "ig_painel", { atualizar: true });
      assert.match((painel.structuredContent as { aviso_dos_agendados?: string }).aviso_dos_agendados ?? "", /antes da versão com agendamento/);
    });
  });

  describe("D2: ig_agendar sem Worker recusa antes de perguntar a conta", () => {
    const POST = { tipo: "post", quando: "2099-01-01T19:00:00-03:00", imagem: "https://exemplo.com/foto.jpg", legenda: "Oi" };

    it("sem `conta`, com duas contas e sem Worker: a frase curta na hora, sem pergunta nenhuma", async () => {
      await ligar(DUAS);
      m.ctx.webhook = undefined;
      const { c, formularios } = await cliente();
      const r = await chamar(c, "ig_agendar", POST);
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /^Para agendar, o Worker precisa estar ligado/);
      assert.equal(formularios.length, 0, "ninguém respondeu \"Em qual conta?\" à toa");
    });

    it("com o Worker configurado, a pergunta de conta continua abrindo; outras escritas não mudam", async () => {
      await ligar(DUAS);
      m.ctx.webhook = { resolver: async () => ({ estado: "ok", url: "https://worker.exemplo.workers.dev", token: "relay-token-de-teste-0123456789abcdef", admin: "admin-segredo-de-teste-0123456789abcdef" }), fetch: (async () => new Response("{}", { status: 404 })) as typeof fetch };
      const { c, formularios } = await cliente();
      await chamar(c, "ig_agendar", POST);
      assert.equal(formularios[0]?.message, "Em qual conta?");
      m.ctx.webhook = undefined;
      formularios.length = 0;
      await chamar(c, "ig_responder_dm", { usuario_id: PESSOA, texto: "Oi" });
      assert.equal(formularios[0]?.message, "Em qual conta?", "responder DM não depende do Worker");
    });
  });

  describe("D3: a caixa de confirmação do cartão", () => {
    const base = { titulo: "t", conta: "c", alvo: "a", botao: "Enviar" };
    it("o título é o texto do botão, não o do campo de texto", () => {
      const s = camposDoFormulario({ ...base, formulario: { blocos: [], campo: "Mensagem", quem: "@fulano" } } as never, undefined, "ig_responder_dm");
      assert.equal((s.properties as Record<string, { title: string }>).confirmo!.title, "Enviar");
    });
    it("os títulos próprios de confirmação (apagar, regras) continuam", () => {
      const s = camposDoFormulario({ ...base, botao: "Apagar", formulario: { blocos: [], campo: "Apagar comentário" } } as never, undefined, "ig_apagar_comentario");
      assert.equal((s.properties as Record<string, { title: string }>).confirmo!.title, "Apagar comentário");
    });
  });

  describe("D4: os avisos do Worker numa frase só", () => {
    const ESQUELETO = /A skill instagram-app-meta ensina a ligar o Worker em poucos passos/;
    const proibidos = /IG_WEBHOOK|RELAY_TOKEN|ADMIN_SECRET|variáve|ambiente|webhook com fila|Suba o Worker/i;

    it("regras, eventos e agendamento dizem a mesma coisa, com os mesmos nomes", () => {
      for (const estado of [{ estado: "nao_configurado" }, { estado: "incompleto", falta: "endereco" }, { estado: "incompleto", falta: "token" }] as const) {
        const f = fraseDeConfiguracaoDoWebhook(estado, true);
        assert.match(f, ESQUELETO);
        assert.doesNotMatch(f, proibidos);
        assert.ok(f.length < 220, f);
        if (estado.estado === "incompleto") assert.equal(fraseSemWorker(estado), f, "agendamento e regras: a mesma frase");
      }
      assert.match(fraseDeConfiguracaoDoWebhook({ estado: "incompleto", falta: "token" }, false), /^Falta o token do Worker nas configurações da extensão \(ou nas opções do plugin instagram\)\./);
      assert.match(fraseDeConfiguracaoDoWebhook({ estado: "incompleto", falta: "endereco" }, false), /^Falta o endereço do Worker nas configurações da extensão \(ou nas opções do plugin instagram\)\./);
      assert.equal(fraseDeConfiguracaoDoWebhook({ estado: "nao_configurado" }, true), fraseDeConfiguracaoDoWebhook({ estado: "nao_configurado" }, false), "não depende do jeito de instalar");
    });

    it("a senha de administração tem o mesmo nome em regras e agendamento, sem variável de ambiente", async () => {
      assert.match(FRASE_SEM_ADMIN, /^Falta a senha de administração do Worker nas configurações da extensão \(ou nas opções do plugin instagram\)\. A skill instagram-app-meta.* Nada foi alterado\.$/);
      assert.doesNotMatch(FRASE_SEM_ADMIN, proibidos);
      const semAdmin = { estado: "ok", url: "https://worker.exemplo.workers.dev", token: "relay-token-de-teste-0123456789abcdef" } as const;
      await assert.rejects(chamarAdmin(semAdmin, { metodo: "POST", caminho: "/pausa", corpo: {} }, { fetch: (async () => new Response("{}")) as typeof fetch }), (e: Error) => /Falta a senha de administração do Worker/.test(e.message) && !proibidos.test(e.message));
    });
  });

  describe("D5, D6 e O1: contas e clientes", () => {
    it("D5/N6: 1 de 2 contas combina (plural no substantivo, singular só no verbo); 2 contas combinam", async () => {
      await ligar(DUAS);
      m.graphFalsa.padrao((p) => ({ corpo: { id: p.caminho.slice(1), username: p.caminho.slice(1) === LOJA.id ? "lojadaana" : "filial_sul", followers_count: 1, media_count: 1 } }));
      const { c } = await cliente();
      assert.match((await chamar(c, "ig_contas", { busca: "filial" })).structuredContent!.frase as string, /^1 de 2 contas combina /);
      assert.match((await chamar(c, "ig_contas", { busca: "a" })).structuredContent!.frase as string, /^2 de 2 contas combinam /);
    });

    it("D6: a mesma conta em dois tokens é aviso; `saudavel` não depende dela", async () => {
      await ligar({ [T1]: { usuario: "Um", contas: [LOJA, FILIAL] }, [T2]: { usuario: "Dois", contas: [LOJA] } });
      m.graphFalsa.rota("GET", "/me/permissions", { corpo: { data: [{ permission: "instagram_basic", status: "granted" }] } });
      const { c } = await cliente();
      const r = await chamar(c, "ig_estado_do_token");
      const e = r.structuredContent as { saudavel: boolean; problemas: string[]; avisos: string[] };
      assert.equal(e.saudavel, true, JSON.stringify(e.problemas));
      assert.deepEqual(e.problemas, []);
      assert.equal(e.avisos.length, 1);
      assert.match(e.avisos[0]!, /A conta @lojadaana aparece nos tokens 1 e 2: vale o token 1\./);
    });

    it("O1: sem nome dado, o cliente não leva o sufixo técnico; o nome antigo completo ainda resolve", async () => {
      assert.equal(nomeSemSufixoTecnico("Piloto Teste DMs System User"), "Piloto Teste DMs");
      assert.equal(nomeSemSufixoTecnico("Loja da Ana system user"), "Loja da Ana");
      assert.equal(nomeSemSufixoTecnico("Loja SYSTEM USER"), "Loja");
      assert.equal(nomeSemSufixoTecnico("System User"), "");
      assert.equal(nomeSemSufixoTecnico(null), "");
      await ligar(DUAS);
      const registro = m.ctx.contas;
      assert.equal(registro.nomeDoCliente(registro.tokens[0]!), "Portfólio da Ana");
    });

    it("O1: ig_contas e o painel mostram o nome limpo; um nome só de sufixo vira \"token N\"; o nome completo antigo resolve a conta", async () => {
      await ligar({ [T1]: { usuario: "Estúdio Mia System User", contas: [FILIAL] }, [T2]: { usuario: "System User", contas: [LOJA] } });
      m.graphFalsa.padrao((p) => ({ corpo: { id: p.caminho.slice(1), username: p.caminho.slice(1) === LOJA.id ? "lojadaana" : "filial_sul", followers_count: 1, media_count: 1 } }));
      const { c } = await cliente();
      const r = await chamar(c, "ig_contas");
      assert.deepEqual((r.structuredContent as { contas: Array<{ cliente: string }> }).contas.map((x) => x.cliente), ["Estúdio Mia", "token 2"]);
      assert.doesNotMatch(JSON.stringify(r.structuredContent), /System User/i);
      assert.equal((await resolverConta(m.ctx.contas, "Estúdio Mia System User")).id, FILIAL.id);
      assert.equal((await resolverConta(m.ctx.contas, "estúdio mia")).id, FILIAL.id);
      assert.equal((await resolverConta(m.ctx.contas, "token 2")).id, LOJA.id);
    });
  });

  describe("O2: a pergunta \"Em qual conta?\"", () => {
    it("mostra \"@conta (Cliente)\" quando o cliente tem nome; o valor devolvido, com ou sem o cliente, acha a conta", async () => {
      gravarCliente(refDoToken(T1), "Loja da Ana", m.caminhoConfiguracao);
      await ligar(DUAS);
      for (const escolha of ["@filial_sul (Loja da Ana)", "@filial_sul"]) {
        m.graphFalsa.rota("GET", `/${LOJA.id}/conversations`, { corpo: { data: [] } });
        m.graphFalsa.rota("GET", `/${FILIAL.id}/conversations`, { corpo: { data: [{ id: "cF", updated_time: data(Date.now()), participants: { data: [{ id: PESSOA, username: "bel" }, { id: FILIAL.id, username: FILIAL.username }] } }] } });
        m.graphFalsa.rota("GET", "/cF", { corpo: { messages: { data: [{ id: "mid.1", created_time: data(Date.now() - 2 * H), from: { id: PESSOA, username: "bel" } }] } } });
        const { c, formularios } = await cliente((f) => (f.message === "Em qual conta?" ? { acao: "aceitar", conteudo: { conta: escolha } } : { acao: "recusar" }));
        await chamar(c, "ig_responder_dm", { usuario_id: PESSOA, texto: "Oi!" });
        assert.deepEqual(formularios[0]!.requestedSchema.properties.conta!.enum, ["@lojadaana (Loja da Ana)", "@filial_sul (Loja da Ana)"]);
        assert.match(formularios[1]!.message, /^No @filial_sul \(Loja da Ana\): /, escolha);
      }
    });
  });

  describe("O3: conversa sem o outro participante", () => {
    it("vem marcada (`participante: null` e a frase), sem quebrar a lista; as normais não ganham a marca", async () => {
      await ligar({ [T1]: { contas: [LOJA] } });
      m.graphFalsa.rota("GET", `/${LOJA.id}/conversations`, {
        corpo: {
          data: [
            { id: "c1", updated_time: data(Date.now()), participants: { data: [{ id: LOJA.id, username: "lojadaana" }] } },
            { id: "c2", updated_time: data(Date.now()), participants: { data: [{ id: PESSOA, username: "bel" }, { id: LOJA.id, username: "lojadaana" }] } },
          ],
        },
      });
      const { c } = await cliente();
      const r = await chamar(c, "ig_listar_conversas", {});
      assert.ok(!r.isError, textoDe(r));
      const conversas = (r.structuredContent as { conversas: Array<Record<string, unknown>> }).conversas;
      assert.equal(conversas[0]!.participante, null);
      assert.match(conversas[0]!.frase as string, /^Perfil indisponível: a pessoa apagou a conta/);
      assert.ok(!("participante" in conversas[1]!) && !("frase" in conversas[1]!));
    });
  });
});
