// 0.10.0, ajustes finais: conta em cada resultado, conta escolhida no formulário, conta nova achada sozinha e nome de cliente.
// Tudo contra a Graph falsa em 127.0.0.1, cofre em memória e executor falso: nada toca a Meta, o Keychain ou a pasta de dados de verdade.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { descobertaDoContexto, descobrirContas, RegistroDeContas, resolverConta } from "../src/contas.ts";
import { abrirPaginaDeContas } from "../src/pagina-de-contas.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { instrucoes } from "../src/servidor.ts";
import { gravarCliente, lerClientes } from "../src/sincronia.ts";
import { refDoToken } from "../src/tokens-extras.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { chamar, conectarComFormulario, textoDe, type Cliente, type FormularioPedido, type RespostaDoDono } from "./formulario-ajuda.ts";
import { erroMeta, rotasDeDescoberta, type ContaDoToken } from "./graph-falsa.ts";

const T1 = "EAAtokenUmDeTesteMARCADO0123456789abcdef";
const T2 = "EAAtokenDoisDeTesteMARCADO0123456789abcde";
const TODOS = [T1, T2];

const LOJA: ContaDoToken = { id: "17841400000000111", username: "lojadaana" };
const FILIAL: ContaDoToken = { id: "17841400000000222", username: "filial_sul" };
const ESTUDIO: ContaDoToken = { id: "17841400000000333", username: "estudio_mia" };
const NOVA: ContaDoToken = { id: "17841400000000444", username: "conta_nova" };
const PESSOA_FILIAL = "17841400000002222";
const H = 3_600_000;
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");

type Rotas = Record<string, { usuario?: string; contas: ContaDoToken[] } | { erro: ReturnType<typeof erroMeta> }>;
const DUAS: Rotas = { [T1]: { usuario: "Portfólio da Ana", contas: [LOJA, FILIAL] } };
const TRES: Rotas = { ...DUAS, [T2]: { usuario: "Estúdio Mia", contas: [ESTUDIO] } };

const semToken = (valor: unknown): void => {
  const texto = typeof valor === "string" ? valor : JSON.stringify(valor);
  for (const t of TODOS) assert.ok(!texto.includes(t), "um token apareceu");
};

describe("0.10.0 (ajustes): conta, formulário, descoberta e cliente", () => {
  let m: Montagem;
  let pasta: string;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    m = await montar({ token: T1, executar: async () => ({ codigo: 0, stdout: "", stderr: "" }) });
    pasta = mkdtempSync(join(tmpdir(), "ig-ajustes-"));
  });
  afterEach(async () => {
    m.ctx.paginaDeContas?.fechar("teste");
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  async function ligar(rotas: Rotas, registro?: RegistroDeContas): Promise<void> {
    rotasDeDescoberta(m.graphFalsa, rotas);
    if (registro) m.ctx.contas = registro;
    void m.ctx.contas.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(rotas), preferida: null, pasta, clientes: lerClientes(m.caminhoConfiguracao) } as never).then((r) => ({ ...r, clientes: lerClientes(m.caminhoConfiguracao) })));
    await m.ctx.contas.esperar();
  }

  async function cliente(aoFormulario: (f: FormularioPedido) => RespostaDoDono | Promise<RespostaDoDono> = () => ({ acao: "recusar" })): Promise<{ c: Cliente; formularios: FormularioPedido[] }> {
    const { cliente: c, formularios, fechar } = await conectarComFormulario(m.ctx, { aoFormulario });
    fechamentos.push(fechar);
    return { c: c as Cliente, formularios };
  }

  function rotasDeDm(conta: ContaDoToken, pessoa: string, usuario: string, conv: string) {
    const g = m.graphFalsa;
    g.rota("GET", `/${conta.id}/conversations`, { corpo: { data: [{ id: conv, updated_time: data(Date.now()), participants: { data: [{ id: pessoa, username: usuario }, { id: conta.id, username: conta.username }] } }] } });
    g.rota("GET", `/${conv}`, { corpo: { messages: { data: [{ id: `mid.${conv}`, created_time: data(Date.now() - 2 * H), from: { id: pessoa, username: usuario } }] } } });
    g.rota("POST", `/${conta.id}/messages`, { corpo: { recipient_id: pessoa, message_id: `mid.enviada.${conv}` } });
  }

  describe("1. cada resultado diz de qual conta é", () => {
    it("uma leitura com 2 contas traz `conta` e `cliente` no topo do structuredContent e do JSON em texto", async () => {
      gravarCliente(refDoToken(T1), "Portfólio da Ana", m.caminhoConfiguracao);
      await ligar(DUAS);
      m.graphFalsa.rota("GET", `/${FILIAL.id}/media`, { corpo: { data: [] } });
      const { c } = await cliente();
      const r = await chamar(c, "ig_listar_midias", { conta: "@filial_sul" });
      assert.ok(!r.isError, textoDe(r));
      assert.deepEqual(Object.keys(r.structuredContent!).slice(0, 2), ["conta", "cliente"]);
      assert.equal(r.structuredContent!.conta, "@filial_sul");
      assert.equal(r.structuredContent!.cliente, "Portfólio da Ana");
      const texto = JSON.parse(textoDe(r)) as Record<string, unknown>;
      assert.deepEqual(Object.keys(texto).slice(0, 2), ["conta", "cliente"]);
      assert.equal(texto.conta, "@filial_sul");
    });

    it("com uma conta só, o campo não aparece; nas ferramentas da lista de exceções também não", async () => {
      await ligar({ [T1]: { contas: [LOJA] } });
      m.graphFalsa.rota("GET", `/${LOJA.id}/media`, { corpo: { data: [] } });
      const { c } = await cliente();
      const r = await chamar(c, "ig_listar_midias");
      assert.ok(!("conta" in r.structuredContent!) && !("cliente" in r.structuredContent!));
      await ligar(DUAS);
      m.graphFalsa.padrao((p) => ({ corpo: { id: p.caminho.slice(1), username: "x", followers_count: 1, media_count: 1 } }));
      const contas = await chamar(c, "ig_contas");
      assert.ok(!("conta" in contas.structuredContent!), "ig_contas não ganha `conta` (só `cliente` em cada item)");
      const estado = await chamar(c, "ig_estado_da_autorizacao");
      assert.ok(!("conta" in (estado.structuredContent ?? {})) && !("cliente" in (estado.structuredContent ?? {})));
    });

    it("uma escrita com 2 contas traz `conta` no resultado final", async () => {
      gravarCliente(refDoToken(T1), "Portfólio da Ana", m.caminhoConfiguracao);
      await ligar(DUAS);
      rotasDeDm(FILIAL, PESSOA_FILIAL, "beltrana", "convFilial");
      const { c } = await cliente((f) => ({ acao: "aceitar", conteudo: { texto: String(f.requestedSchema.properties.texto?.default ?? "") } }));
      const r = await chamar(c, "ig_responder_dm", { usuario_id: PESSOA_FILIAL, texto: "Oi, Beltrana!", conta: "@filial_sul" });
      assert.ok(!r.isError, textoDe(r));
      assert.equal(r.structuredContent!.conta, "@filial_sul");
      assert.equal(r.structuredContent!.cliente, "Portfólio da Ana");
    });

    it("sem nome dado pelo dono, o resultado não traz `cliente` (o usuário do sistema da Meta não vale)", async () => {
      await ligar(DUAS);
      m.graphFalsa.rota("GET", `/${FILIAL.id}/media`, { corpo: { data: [] } });
      const { c } = await cliente();
      const r = await chamar(c, "ig_listar_midias", { conta: "@filial_sul" });
      assert.ok(!r.isError, textoDe(r));
      assert.equal(r.structuredContent!.conta, "@filial_sul");
      assert.ok(!("cliente" in r.structuredContent!));
      assert.ok(!("cliente" in (JSON.parse(textoDe(r)) as Record<string, unknown>)));
    });

    it("sem nome dado pelo dono, o formulário começa com \"No @conta: \" (sem parênteses)", async () => {
      await ligar(DUAS);
      rotasDeDm(FILIAL, PESSOA_FILIAL, "beltrana", "convFilial");
      const { c, formularios } = await cliente((f) => ({ acao: "aceitar", conteudo: { texto: String(f.requestedSchema.properties.texto?.default ?? "") } }));
      const r = await chamar(c, "ig_responder_dm", { usuario_id: PESSOA_FILIAL, texto: "Oi, Beltrana!", conta: "@filial_sul" });
      assert.ok(!r.isError, textoDe(r));
      assert.equal(formularios[0]!.message, "No @filial_sul: Responder @beltrana por DM.");
      assert.ok(!("cliente" in r.structuredContent!));
    });

    it("as instruções dizem de `conta` no resultado, do formulário que pergunta e do limite de 10 contas", () => {
      const t = instrucoes(false);
      assert.match(t, /cada resultado traz `conta` \(e `cliente`\): use-a ao responder aquele item/);
      assert.match(t, /pode chamar sem `conta`: o formulário pergunta ao dono\. Se o item veio de uma leitura, passe a `conta` que veio nele/);
      assert.match(t, /com mais de 10, pergunte "de qual cliente\?"/);
      assert.doesNotMatch(t, /pergunte de qual conta antes de chamar/);
    });
  });

  describe("2. escrita sem conta: o dono escolhe no formulário", () => {
    it("abre \"Em qual conta?\" com um campo `conta` de escolha única (os @, sem padrão); escolhida a segunda, envia por ela com o formulário \"No @conta (Cliente):\"", async () => {
      gravarCliente(refDoToken(T1), "Portfólio da Ana", m.caminhoConfiguracao);
      await ligar(DUAS);
      rotasDeDm(LOJA, "17841400000001111", "fulano", "convLoja");
      rotasDeDm(FILIAL, PESSOA_FILIAL, "beltrana", "convFilial");
      const { c, formularios } = await cliente((f) => (f.message === "Em qual conta?" ? { acao: "aceitar", conteudo: { conta: "@filial_sul" } } : { acao: "aceitar", conteudo: { texto: String(f.requestedSchema.properties.texto?.default ?? "") } }));
      const r = await chamar(c, "ig_responder_dm", { usuario_id: PESSOA_FILIAL, texto: "Oi, Beltrana!" });
      assert.ok(!r.isError, textoDe(r));
      assert.equal(formularios.length, 2);
      const pergunta = formularios[0]!;
      assert.equal(pergunta.message, "Em qual conta?");
      assert.deepEqual(Object.keys(pergunta.requestedSchema.properties), ["conta"]);
      assert.deepEqual(pergunta.requestedSchema.properties.conta, { type: "string", title: "Conta", enum: ["@lojadaana (Portfólio da Ana)", "@filial_sul (Portfólio da Ana)"] });
      assert.deepEqual(pergunta.requestedSchema.required, ["conta"]);
      assert.equal(formularios[1]!.message, "No @filial_sul (Portfólio da Ana): Responder @beltrana por DM.");
      const envio = m.graphFalsa.pedidos.find((p) => p.metodo === "POST" && p.caminho === `/${FILIAL.id}/messages`);
      assert.ok(envio, "saiu pela conta escolhida");
      assert.equal(envio!.cabecalhos.authorization, `Bearer ${T1}`);
      assert.equal(m.graphFalsa.pedidos.filter((p) => p.caminho === `/${LOJA.id}/messages`).length, 0);
      assert.equal(r.structuredContent!.conta, "@filial_sul");
    });

    it("recusar ou fechar a pergunta: nada é enviado", async () => {
      await ligar(DUAS);
      rotasDeDm(FILIAL, PESSOA_FILIAL, "beltrana", "convFilial");
      for (const acao of ["recusar", "fechar"] as const) {
        const { c, formularios } = await cliente(() => ({ acao }));
        const r = await chamar(c, "ig_responder_dm", { usuario_id: PESSOA_FILIAL, texto: "Oi!" });
        assert.match(textoDe(r), /Nada foi feito\. Não chame de novo, a não ser que ele peça\./);
        assert.equal(formularios.length, 1);
      }
      assert.equal(m.graphFalsa.pedidos.filter((p) => p.metodo === "POST").length, 0);
    });

    it("`conta` com o nome de um cliente de duas contas: o formulário mostra só as dele", async () => {
      await ligar(TRES);
      rotasDeDm(FILIAL, PESSOA_FILIAL, "beltrana", "convFilial");
      const { c, formularios } = await cliente(() => ({ acao: "recusar" }));
      await chamar(c, "ig_responder_dm", { usuario_id: PESSOA_FILIAL, texto: "Oi!", conta: "portfolio da ana" });
      assert.equal(formularios[0]!.message, "Em qual conta?");
      assert.deepEqual(formularios[0]!.requestedSchema.properties.conta!.enum, ["@lojadaana", "@filial_sul"]);
    });

    it("autorização em massa sem `conta` continua recusando, sem formulário", async () => {
      await ligar(DUAS);
      const { c, formularios } = await cliente();
      const r = await chamar(c, "ig_responder_dms_autorizado", { itens: [{ usuario_id: PESSOA_FILIAL, texto: "Oi!" }] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Há 2 contas conectadas/);
      assert.equal(formularios.length, 0);
    });
  });

  describe("3. conta nova aparece sozinha", () => {
    let agora: number;
    beforeEach(() => {
      agora = 1_000_000;
    });
    const descobertas = () => m.graphFalsa.pedidos.filter((p) => p.caminho === "/me/assigned_instagram_accounts").length;

    it("ig_contas refaz a descoberta (no máximo a cada 30 s) e mostra a conta nova e some a descompartilhada", async () => {
      await ligar({ [T1]: { usuario: "Portfólio da Ana", contas: [LOJA, FILIAL] } }, new RegistroDeContas({ agora: () => agora }));
      m.graphFalsa.padrao((p) => ({ corpo: { id: p.caminho.slice(1), username: "x", followers_count: 1, media_count: 1 } }));
      const { c } = await cliente();
      assert.equal(descobertas(), 1);
      rotasDeDescoberta(m.graphFalsa, { [T1]: { usuario: "Portfólio da Ana", contas: [LOJA, NOVA] } });
      agora += 10_000;
      await chamar(c, "ig_contas");
      await chamar(c, "ig_contas");
      assert.equal(descobertas(), 1, "antes de 30 s não descobre de novo");
      agora += 25_000;
      const r = await chamar(c, "ig_contas");
      assert.equal(descobertas(), 2);
      await chamar(c, "ig_contas");
      assert.equal(descobertas(), 2, "duas chamadas seguidas: uma descoberta só");
      assert.deepEqual((r.structuredContent as { contas: Array<{ id: string }> }).contas.map((x) => x.id), [LOJA.id, NOVA.id]);
    });

    it("resolverConta com um @ novo refaz a descoberta uma vez antes de recusar", async () => {
      const registro = new RegistroDeContas({ agora: () => agora });
      await ligar({ [T1]: { contas: [LOJA] } }, registro);
      rotasDeDescoberta(m.graphFalsa, { [T1]: { contas: [LOJA, NOVA] } });
      agora += 31_000;
      assert.equal((await resolverConta(registro, "@conta_nova")).id, NOVA.id);
      const antes = descobertas();
      await assert.rejects(() => resolverConta(registro, "@ninguem"), /Não achei a conta "@ninguem"/);
      await assert.rejects(() => resolverConta(registro, "@outra_ninguem"), /Não achei a conta/);
      assert.equal(descobertas(), antes, "dentro de 30 s não repete");
    });
  });

  describe("4. clientes (agência)", () => {
    const post = (url: string, caminho: string, campos: Record<string, string>): Promise<string> =>
      new Promise((resolver, rejeitar) => {
        const alvo = new URL(url);
        const corpo = new URLSearchParams(campos).toString();
        const req = request({ host: alvo.hostname, port: alvo.port, path: `${alvo.pathname}${caminho}`, method: "POST", agent: false, headers: { host: alvo.host, origin: alvo.origin, "content-type": "application/x-www-form-urlencoded" } }, (res) => {
          const partes: Buffer[] = [];
          res.on("data", (p: Buffer) => partes.push(p));
          res.on("end", () => resolver(Buffer.concat(partes).toString("utf8")));
        });
        req.on("error", rejeitar);
        req.end(corpo);
      });
    const oculto = (html: string, nome: string): string => new RegExp(`name="${nome}" value="([^"]*)"`).exec(html)![1]!;

    async function ligarPelaPagina(): Promise<void> {
      rotasDeDescoberta(m.graphFalsa, { [T1]: { usuario: "Portfólio da Ana", contas: [LOJA, FILIAL] }, [T2]: { usuario: "Estúdio Mia", contas: [ESTUDIO] } });
      void m.ctx.contas.descobrir(descobertaDoContexto(m.ctx, null));
      await m.ctx.contas.esperar();
    }

    it("nomear ao adicionar e renomear pela página grava só o nome em configuracao.json, nunca o token", async () => {
      await ligarPelaPagina();
      const { url } = await abrirPaginaDeContas(m.ctx);
      const v = await post(url, "verificar", { token: T2, nome: "  Estúdio   da Mia  " });
      await post(url, "adicionar", { id: oculto(v, "id") });
      assert.deepEqual(lerClientes(m.caminhoConfiguracao), { [refDoToken(T2)]: "Estúdio da Mia" });
      assert.equal(m.ctx.contas.nomeDoCliente(m.ctx.contas.tokens[1]!), "Estúdio da Mia");
      const renomeado = await post(url, "renomear", { ref: refDoToken(T1), nome: "Loja da Ana" });
      assert.match(renomeado, /Loja da Ana/);
      assert.match(renomeado, /Estúdio da Mia/);
      assert.deepEqual(lerClientes(m.caminhoConfiguracao), { [refDoToken(T1)]: "Loja da Ana", [refDoToken(T2)]: "Estúdio da Mia" });
      semToken(readFileSync(m.caminhoConfiguracao, "utf8"));
      semToken(renomeado);
      await post(url, "renomear", { ref: refDoToken(T1), nome: "" });
      assert.deepEqual(lerClientes(m.caminhoConfiguracao), { [refDoToken(T2)]: "Estúdio da Mia" }, "nome vazio volta ao nome do portfólio");
    });

    it("0.10.1 (N9): a confirmação (\"✓ Pronto…\") aparece no TOPO da página, antes da lista de contas, visível sem rolar", async () => {
      await ligarPelaPagina();
      const { url } = await abrirPaginaDeContas(m.ctx);
      const renomeado = await post(url, "renomear", { ref: refDoToken(T1), nome: "Loja da Ana" });
      const confirmacao = renomeado.indexOf("&#10003; Pronto: o token 1 agora é");
      assert.ok(confirmacao > 0, "a confirmação existe");
      assert.ok(confirmacao < renomeado.indexOf("class=\"clientes\""), "vem antes da lista de contas");
      assert.ok(confirmacao > renomeado.indexOf("<h1>"), "logo depois do título");
      assert.ok(confirmacao < renomeado.indexOf("Adicionar conta"), "e muito antes do fim da página");
      assert.equal(renomeado.split("class=\"aviso ").length - 1, 1, "uma só vez");
      const tirado = await post(url, "renomear", { ref: refDoToken(T1), nome: "" });
      assert.ok(tirado.indexOf("Tirei o nome do token 1") < tirado.indexOf("class=\"clientes\""));
      // um erro (nome ou token com problema) também sobe para o topo
      const ruim = await post(url, "verificar", { token: "" });
      assert.ok(ruim.indexOf("class=\"aviso ") < ruim.indexOf("class=\"clientes\""));
    });

    it("ig_contas agrupa por cliente e `busca` filtra pelo @ ou pelo nome (sem acento)", async () => {
      await ligar(TRES);
      m.ctx.contas.clientes = { [refDoToken(T1)]: "Loja da Ana" };
      m.graphFalsa.padrao((p) => ({ corpo: { id: p.caminho.slice(1), username: { [LOJA.id]: "lojadaana", [FILIAL.id]: "filial_sul", [ESTUDIO.id]: "estudio_mia" }[p.caminho.slice(1)], followers_count: 10, media_count: 2 } }));
      const { c } = await cliente();
      const r = await chamar(c, "ig_contas");
      const d = r.structuredContent as { contas: Array<{ cliente: string; id: string }>; frase: string };
      assert.deepEqual(d.contas.map((x) => x.cliente), ["Loja da Ana", "Loja da Ana", "Estúdio Mia"]);
      assert.match(d.frase, /Loja da Ana \(token 1\):\n- @lojadaana .*\n- @filial_sul .*\nEstúdio Mia \(token 2\):\n- @estudio_mia /);
      const b = await chamar(c, "ig_contas", { busca: "ESTUDIO" });
      assert.deepEqual((b.structuredContent as { contas: Array<{ id: string }> }).contas.map((x) => x.id), [ESTUDIO.id]);
      const so = await chamar(c, "ig_contas", { busca: "filial" });
      assert.deepEqual((so.structuredContent as { contas: Array<{ id: string }> }).contas.map((x) => x.id), [FILIAL.id]);
    });

    it("`conta` pelo nome do cliente: com uma conta resolve; com duas recusa listando as dela; nome repetido recusa listando os candidatos", async () => {
      await ligar(TRES);
      m.ctx.contas.clientes = { [refDoToken(T1)]: "Loja da Ana" };
      const r = m.ctx.contas;
      assert.equal((await resolverConta(r, "estúdio MIA")).id, ESTUDIO.id);
      await assert.rejects(() => resolverConta(r, "loja da ANA"), /O cliente "Loja da Ana" tem 2 contas: @lojadaana e @filial_sul\./);
      assert.equal((await resolverConta(r, "@lojadaana")).id, LOJA.id, "o @ continua valendo");
      r.clientes = { [refDoToken(T1)]: "Mesmo Nome", [refDoToken(T2)]: "mesmo nome" };
      await assert.rejects(() => resolverConta(r, "Mesmo Nome"), /bate com mais de um cliente: Mesmo Nome \(token 1: @lojadaana e @filial_sul\); mesmo nome \(token 2: @estudio_mia\)/);
    });

    it("o formulário começa com \"No @conta (Cliente): \" quando a conta tem nome de cliente", async () => {
      await ligar(TRES);
      m.ctx.contas.clientes = { [refDoToken(T2)]: "Estúdio da Mia" };
      rotasDeDm(ESTUDIO, PESSOA_FILIAL, "beltrana", "convEstudio");
      const { c, formularios } = await cliente(() => ({ acao: "recusar" }));
      await chamar(c, "ig_responder_dm", { usuario_id: PESSOA_FILIAL, texto: "Oi!", conta: "estudio da mia" });
      assert.equal(formularios[0]!.message, "No @estudio_mia (Estúdio da Mia): Responder @beltrana por DM.");
    });
  });
});
