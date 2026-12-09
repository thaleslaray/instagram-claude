// 0.5.0, ticket 01: a ordem de quem confirma (formulário, depois cartão, depois janela do Mac) e as duas eras do protocolo.
// - o formulário nas duas eras e no servidor só de 2025;
// - o caminho do cartão e o da janela do Mac continuam no código e passam, SÓ com a trava de teste `cartaoSemFormulario`
//   (0.5.0: por padrão, num app sem formulário as onze ações somem e respondem "Bloqueado"; ver v050-esconder.test.ts);
// - o servidor de verdade (src/stdio.ts num processo filho, Graph falsa em 127.0.0.1): chamada, formulário, resposta, um envio.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { servirAsDuasEras } from "../src/config.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { CAPACIDADE_DE_FORMULARIO, chamar, conectarComFormulario, formularioDe, textoDe, voltar, aceitar, type FormularioPedido, type OpcoesClienteComFormulario } from "./formulario-ajuda.ts";
import { CONTA_TESTE, rotasDeDescoberta } from "./graph-falsa.ts";
import { JanelaFalsa } from "./janela-falsa.ts";

const IG = CONTA_TESTE.id;
const PESSOA = "17841400000000001";
const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");
const conversa = { id: "conv1", updated_time: data(Date.now()), participants: { data: [{ id: PESSOA, username: "fulano" }, { id: IG, username: CONTA_TESTE.username }] } };
const ARGS = { usuario_id: PESSOA, texto: "Oi, Fulano" };

function rotasDeDm(m: Montagem): void {
  const g = m.graphFalsa;
  g.rota("GET", `/${IG}`, { corpo: CONTA_TESTE });
  g.rota("GET", `/${IG}/conversations`, { corpo: { data: [conversa] } });
  g.rota("GET", "/conv1", { corpo: { messages: { data: [{ id: "mid.dela", created_time: data(Date.now() - 3_600_000), from: { id: PESSOA, username: "fulano" } }] } } });
  g.rota("POST", `/${IG}/messages`, { corpo: { recipient_id: PESSOA, message_id: "mid.enviada" } });
}

describe("IG_PROTOCOLO: as duas eras por padrão (0.5.0)", () => {
  it("vazio (ou o campo não preenchido) serve as duas; `2025` força só a de 2025; `moderno` continua valendo as duas", () => {
    assert.equal(servirAsDuasEras({}), true);
    assert.equal(servirAsDuasEras({ IG_PROTOCOLO: "" }), true);
    assert.equal(servirAsDuasEras({ IG_PROTOCOLO: "${user_config.IG_PROTOCOLO}" }), true);
    assert.equal(servirAsDuasEras({ IG_PROTOCOLO: "moderno" }), true);
    assert.equal(servirAsDuasEras({ IG_PROTOCOLO: "2025" }), false);
    assert.equal(servirAsDuasEras({ IG_PROTOCOLO: " 2025 " }), false);
  });
});

describe("a ordem de quem confirma", () => {
  let m: Montagem;
  let janela: JanelaFalsa;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    janela = new JanelaFalsa();
    m = await montar({ executar: janela.executar });
    m.ctx.conta.arroba = CONTA_TESTE.username;
    rotasDeDm(m);
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
  });
  const envios = () => m.graphFalsa.pedidos.filter((p) => p.metodo === "POST");
  async function ligar(opcoes: OpcoesClienteComFormulario) {
    const r = await conectarComFormulario(m.ctx, opcoes);
    fechamentos.push(r.fechar);
    return r;
  }

  for (const [nome, opcoes] of [
    ["era de 2025 (o SDK pede o formulário no meio da chamada)", {}],
    ["era de 2026 (o SDK responde pelo handler e repete a chamada)", { moderno: true }],
    ["servidor só da era de 2025 (IG_PROTOCOLO=2025)", { so2025: true }],
  ] as Array<[string, OpcoesClienteComFormulario]>) {
    it(`formulário na ${nome}: chamada, formulário, resposta, um envio com o texto do dono`, async () => {
      const { cliente, formularios } = await ligar({ ...opcoes, comTela: true, aoFormulario: () => ({ acao: "aceitar", conteudo: { texto: "Oi, Fulano! Editado." } }) });
      const r = await chamar(cliente, "ig_responder_dm", ARGS);
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(formularios.length, 1);
      assert.equal(formularios[0]!.requestedSchema.properties.texto!.default, "Oi, Fulano");
      assert.equal(envios().length, 1);
      assert.deepEqual(JSON.parse(envios()[0]!.corpo), { recipient: { id: PESSOA }, message: { text: "Oi, Fulano! Editado." } });
      assert.equal(r.structuredContent?.confirmacao, "formulario");
      assert.equal(r._meta?.codigo, undefined, "com formulário não há cartão, mesmo com o app declarando tela");
    });
  }

  it("com a trava de teste, app que declara tela e não declara formulário ainda chega ao cartão, exatamente como antes (0.5.0: o servidor de verdade não chega)", async () => {
    const { cliente, formularios } = await ligar({ comTela: true, comFormulario: false, moderno: false, manual: false, cartaoSemFormulario: true });
    const previa = await chamar(cliente, "ig_responder_dm", ARGS);
    assert.equal(previa.isError, undefined, textoDe(previa));
    assert.equal(previa.resultType, undefined, "não é um formulário");
    assert.equal(formularios.length, 0);
    assert.equal(envios().length, 0, "a prévia não envia nada");
    const id = String(previa.structuredContent?.pedido);
    const codigo = String(previa._meta?.codigo);
    assert.match(String(previa._meta?.codigo), /^[0-9a-f]{32}$/);
    assert.ok(previa._meta?.previa);
    const r = await chamar(cliente, "ig_confirmar", { id, codigo });
    assert.equal(r.isError, undefined, textoDe(r));
    assert.equal(envios().length, 1);
    assert.equal(janela.chamadas.length, 0, "sem janela do Mac");
    assert.equal(JSON.parse(readFileSync(m.caminhoRegistro, "utf8").trim().split("\n").at(-1)!).confirmacao, "ig_confirmar");
  });

  it("com a trava de teste, app sem tela e sem formulário ainda chega à janela do Mac: aceitar envia, cancelar não envia (0.5.0: o servidor de verdade não chega)", async () => {
    const { cliente } = await ligar({ comTela: false, comFormulario: false, moderno: false, manual: false, cartaoSemFormulario: true });
    const r = await chamar(cliente, "ig_responder_dm", ARGS);
    assert.equal(r.isError, undefined, textoDe(r));
    assert.equal(janela.chamadas.length, 1);
    assert.equal(envios().length, 1);
    assert.equal(r.structuredContent?.confirmacao, "janela-mac");
    janela.comportamento = "cancela";
    const cancelada = await chamar(cliente, "ig_responder_dm", ARGS);
    assert.match(textoDe(cancelada), /cancelou na janela/);
    assert.equal(envios().length, 1);
  });

  it("com a trava de teste nenhuma ferramenta é escondida: a lista é a mesma com formulário, com tela e sem nenhum dos dois", async () => {
    const listas: string[][] = [];
    for (const opcoes of [
      { comFormulario: true, comTela: true },
      { comFormulario: true, comTela: false },
      { comFormulario: false, comTela: true, moderno: false, manual: false },
      { comFormulario: false, comTela: false, moderno: false, manual: false },
    ] as OpcoesClienteComFormulario[]) {
      const { cliente } = await ligar({ ...opcoes, cartaoSemFormulario: true });
      listas.push((await cliente.listTools()).tools.map((t) => t.name).sort());
    }
    for (const lista of listas) assert.deepEqual(lista, listas[0]);
    for (const nome of ["ig_confirmar", "ig_cancelar", "ig_confirmar_tela", "ig_cancelar_pedido", "ig_estado_pedido_tela", "ig_responder_dm", "ig_publicar_post", "ig_apagar_comentario"]) {
      assert.ok(listas[0]!.includes(nome), `${nome} está na lista`);
    }
  });

  it("era de 2026, o teste no papel do app: a primeira chamada devolve o formulário, a volta com o requestState envia uma vez", async () => {
    const { cliente } = await ligar({});
    const primeira = await chamar(cliente, "ig_responder_dm", ARGS);
    const f: FormularioPedido = formularioDe(primeira);
    assert.match(f.message, /^Responder @fulano por DM\.$/);
    assert.equal(envios().length, 0);
    const r = await voltar(cliente, "ig_responder_dm", ARGS, primeira, aceitar({ texto: "Oi, Fulano" }));
    assert.equal(r.isError, undefined, textoDe(r));
    assert.equal(envios().length, 1);
  });
});

describe("o servidor de verdade (stdio, Graph falsa em 127.0.0.1)", () => {
  let m: Montagem;
  const limpar: Array<() => Promise<void> | void> = [];
  beforeEach(async () => {
    esquecerSegredos();
    m = await montar();
    rotasDeDm(m);
    // 0.10.0: o servidor de verdade descobre as contas do token na partida.
    rotasDeDescoberta(m.graphFalsa, { "token-de-teste-MARCADO-9f3a1c": { contas: [{ id: IG, username: CONTA_TESTE.username }] } });
  });
  afterEach(async () => {
    for (const f of limpar.splice(0).reverse()) await f();
    await m.fechar();
  });

  /** Um cliente MCP ligado ao src/stdio.ts de verdade, como o Claude Desktop sobe (sem rede, com o HOME numa pasta temporária). */
  async function ligar(era: "2025" | "2026", extra: Record<string, string> = {}): Promise<{ cliente: Client; formularios: FormularioPedido[]; home: string }> {
    const home = mkdtempSync(join(tmpdir(), "ig-eras-"));
    limpar.push(() => rmSync(home, { recursive: true, force: true }));
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("IG_")) env[k] = v;
    Object.assign(env, { HOME: home, IG_ACCOUNT_ID: IG, IG_GRAPH_BASE: m.graphFalsa.base, IG_TESTE_TOKEN: "token-de-teste-MARCADO-9f3a1c", IG_KEYCHAIN_SERVICO: `instagram-mcp-eras-inexistente-${process.pid}` }, extra);
    const transporte = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", pathToFileURL(join(RAIZ, "test", "setup.ts")).href, join(RAIZ, "src", "stdio.ts")],
      env,
      stderr: "ignore",
    });
    const cliente = new Client(
      { name: "teste-eras", version: "0.0.0" },
      { capabilities: CAPACIDADE_DE_FORMULARIO, ...(era === "2026" ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {}) },
    );
    const formularios: FormularioPedido[] = [];
    // Sempre com formulário: sem ele (e sem tela) o processo de verdade abriria a janela real do Mac.
    cliente.setRequestHandler("elicitation/create", async (pedido) => {
      const f = pedido.params as unknown as FormularioPedido;
      formularios.push(f);
      return { action: "accept", content: { texto: "Oi, Fulano! Pelo processo de verdade." } };
    });
    limpar.push(() => cliente.close().catch(() => undefined));
    limpar.push(() => transporte.close().catch(() => undefined));
    await cliente.connect(transporte, { timeout: 20_000 });
    return { cliente, formularios, home };
  }

  for (const era of ["2026", "2025"] as const) {
    it(`sem configuração, na era de ${era}: chamada, formulário, resposta e um envio só na Graph falsa`, async () => {
      const { cliente, formularios, home } = await ligar(era);
      assert.equal(cliente.getNegotiatedProtocolVersion(), era === "2026" ? "2026-07-28" : cliente.getNegotiatedProtocolVersion());
      const antes = m.graphFalsa.pedidos.filter((p) => p.metodo === "POST").length;
      const r = (await cliente.callTool({ name: "ig_responder_dm", arguments: ARGS })) as unknown as { isError?: boolean; structuredContent?: Record<string, unknown>; content: Array<{ text?: string }> };
      assert.equal(r.isError, undefined, JSON.stringify(r));
      assert.equal(formularios.length, 1, "um formulário");
      assert.match(formularios[0]!.message, /^Responder @fulano por DM\.$/);
      assert.equal(formularios[0]!.requestedSchema.properties.texto!.default, "Oi, Fulano");
      const envios = m.graphFalsa.pedidos.filter((p) => p.metodo === "POST").slice(antes);
      assert.equal(envios.length, 1, "envio único");
      assert.deepEqual(JSON.parse(envios[0]!.corpo), { recipient: { id: PESSOA }, message: { text: "Oi, Fulano! Pelo processo de verdade." } });
      assert.equal(r.structuredContent?.confirmacao, "formulario");
      const registro = readFileSync(join(home, "Library", "Logs", "instagram-mcp", "acoes.jsonl"), "utf8");
      assert.match(registro, /"confirmacao":"formulario"/);
      assert.ok(!registro.includes("Pelo processo de verdade"), "o registro não leva o texto");
    });
  }

  it("IG_PROTOCOLO=2025: o de 2025 é atendido e o de 2026 (fixo na de 2026) não conecta", async () => {
    const antigo = await ligar("2025", { IG_PROTOCOLO: "2025" });
    assert.equal((await antigo.cliente.callTool({ name: "ig_estado_do_token", arguments: {} })).isError, undefined);
    await assert.rejects(ligar("2026", { IG_PROTOCOLO: "2025" }));
  });
});
