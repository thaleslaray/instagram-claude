// 0.5.0 (porte da 0.28.1 do WhatsApp): num app que não declara formulário, as onze ações de confirmação (as dez de
// FERRAMENTAS_COM_FORMULARIO e o ig_responder_lote) NÃO aparecem em `tools/list`, nas duas eras do protocolo, e chamar uma
// delas direto responde "Bloqueado" com a orientação (confirmar pela aba Code; o comando para ligar), sem criar pedido, sem
// ler nem escrever na Graph, sem cartão e sem a janela do Mac. Sem rede: servidor em memória contra a Graph falsa.
// Todos os clientes daqui rodam como o servidor de verdade (SEM a trava de teste `cartaoSemFormulario`).
// NUNCA suba o servidor de verdade sem declarar formulário ou tela: a janela do Mac abriria de verdade.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { COMANDOS_DO_PLUGIN, comoLigarNoClaudeCode, FERRAMENTAS_COM_FORMULARIO, FERRAMENTAS_DA_AUTORIZACAO_SO_COM_FORMULARIO, FERRAMENTAS_DE_AGENDAMENTO_SO_COM_FORMULARIO, FERRAMENTAS_DE_CONFIGURACAO_SO_COM_FORMULARIO, FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO, FERRAMENTAS_ESCONDIDAS_SEM_FORMULARIO, FERRAMENTAS_SO_COM_FORMULARIO, mensagemSemFormulario } from "../src/escrita.ts";
import { fabricaDeServidor } from "../src/servidor.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { CAPACIDADE_DE_FORMULARIO, CAPACIDADE_DE_TELA, chamar, conectarComFormulario, textoDe, type OpcoesClienteComFormulario } from "./formulario-ajuda.ts";
import { CONTA_TESTE } from "./graph-falsa.ts";
import { JanelaFalsa } from "./janela-falsa.ts";

const IG = CONTA_TESTE.id;
const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const ONZE = [...FERRAMENTAS_ESCONDIDAS_SEM_FORMULARIO];
const URL_FOTO = "https://exemplo.com/foto.jpg";

/** Argumentos válidos de cada uma das onze (passam no esquema; nenhuma chega a ler a Graph quando bloqueada). */
const ARGUMENTOS: Record<string, Record<string, unknown>> = {
  ig_responder_dm: { usuario_id: "17841400000000001", texto: "Oi" },
  ig_enviar_midia_dm: { usuario_id: "17841400000000001", tipo: "image", url: URL_FOTO },
  ig_comentar_midia: { midia_id: "M1", texto: "Oi" },
  ig_responder_comentario: { comentario_id: "c1", texto: "Oi" },
  ig_responder_no_privado: { comentario_id: "c1", texto: "Oi" },
  ig_apagar_comentario: { comentario_id: "c1" },
  ig_publicar_post: { imagem: URL_FOTO, legenda: "Oi" },
  ig_publicar_carrossel: { itens: [{ arquivo: URL_FOTO }, { arquivo: "https://exemplo.com/foto2.jpg" }], legenda: "Dois" },
  ig_publicar_reels: { video: "https://exemplo.com/v.mp4", legenda: "Reels" },
  ig_publicar_story: { midia: URL_FOTO },
  ig_responder_lote: { itens: [{ tipo: "comentario", comentario_id: "c1", texto: "Oi" }] },
};

/** O que sempre aparece, com ou sem formulário. */
const SEMPRE = [
  "ig_conta", "ig_listar_conversas", "ig_ler_conversa", "ig_listar_comentarios", "ig_listar_midias", "ig_insights_conta",
  "ig_esconder_comentario", "ig_reagir_dm", "ig_ligar_comentarios", "ig_estado_do_token", "ig_status_publicacao", "ig_limite_publicacao",
  "ig_confirmar", "ig_cancelar", "ig_confirmar_tela", "ig_cancelar_pedido", "ig_estado_pedido_tela",
];

const ERAS: Array<[string, OpcoesClienteComFormulario]> = [
  ["2026", { moderno: true }],
  ["2025 (servidor das duas eras)", { moderno: false, manual: false }],
  ["2025 (servidor só de 2025)", { so2025: true }],
];

describe("as onze ações e a lista de ferramentas por app", () => {
  let m: Montagem;
  let janela: JanelaFalsa;
  const fechamentos: Array<() => Promise<void>> = [];
  beforeEach(async () => {
    esquecerSegredos();
    janela = new JanelaFalsa();
    m = await montar({ executar: janela.executar });
    m.ctx.conta.arroba = CONTA_TESTE.username;
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
  });
  async function ligar(opcoes: OpcoesClienteComFormulario) {
    const r = await conectarComFormulario(m.ctx, opcoes);
    fechamentos.push(r.fechar);
    return r;
  }
  const nomes = async (opcoes: OpcoesClienteComFormulario) => (await (await ligar(opcoes)).cliente.listTools()).tools.map((t) => t.name);

  it("são onze: as dez com formulário e o lote", () => {
    assert.equal(FERRAMENTAS_COM_FORMULARIO.size, 10);
    assert.equal(FERRAMENTAS_SO_COM_FORMULARIO.size, 1);
    assert.equal(ONZE.length, 11);
    assert.deepEqual([...ONZE].sort(), Object.keys(ARGUMENTOS).sort());
  });

  for (const [era, opcoes] of ERAS) {
    for (const comTela of [true, false]) {
      it(`era ${era}, ${comTela ? "com tela" : "sem tela"}, sem formulário: as onze somem e o resto fica`, async () => {
        const lista = await nomes({ ...opcoes, comFormulario: false, comTela });
        for (const n of ONZE) assert.ok(!lista.includes(n), `${n} não aparece num app sem formulário`);
        for (const n of SEMPRE) assert.ok(lista.includes(n), `${n} aparece`);
        // 0.6.0: as duas ferramentas da autorização em massa (conjunto à parte, o das onze não mudou) também somem sem formulário.
        for (const n of FERRAMENTAS_DA_AUTORIZACAO_SO_COM_FORMULARIO) assert.ok(!lista.includes(n), `${n} não aparece num app sem formulário`);
        // 0.10.0: as ferramentas de configuração (ice breakers, menu, boas-vindas) também só existem com formulário.
        for (const n of FERRAMENTAS_DE_CONFIGURACAO_SO_COM_FORMULARIO) assert.ok(!lista.includes(n), `${n} não aparece num app sem formulário`);
        // 0.12.0: as de regras de resposta automática (criar, editar, apagar, mandar o token) também; ig_pausar_regras fica (parar não pede formulário).
        for (const n of FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO) assert.ok(!lista.includes(n), `${n} não aparece num app sem formulário`);
        assert.ok(lista.includes("ig_pausar_regras"), "ig_pausar_regras aparece em qualquer app (parar não pede formulário)");
        // 0.10.0: agendar, reagendar e cancelar agendado também só existem com formulário; a lista dos agendados é livre e fica.
        for (const n of FERRAMENTAS_DE_AGENDAMENTO_SO_COM_FORMULARIO) assert.ok(!lista.includes(n), `${n} não aparece num app sem formulário`);
        assert.ok(lista.includes("ig_listar_agendados"), "ig_listar_agendados aparece em qualquer app (leitura livre)");
        assert.equal(lista.length, (await nomes({ ...opcoes, comFormulario: true, comTela })).length - 11 - FERRAMENTAS_DA_AUTORIZACAO_SO_COM_FORMULARIO.size - FERRAMENTAS_DE_CONFIGURACAO_SO_COM_FORMULARIO.size - FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO.size - FERRAMENTAS_DE_AGENDAMENTO_SO_COM_FORMULARIO.size, "a lista curta é a inteira menos as onze, as da autorização, as de configuração, as de regras e as de agendamento");
      });
    }

    it(`era ${era}, com formulário: as onze aparecem (e tudo o mais)`, async () => {
      const lista = await nomes({ ...opcoes, comFormulario: true, comTela: true });
      for (const n of [...ONZE, ...SEMPRE]) assert.ok(lista.includes(n), `${n} aparece`);
    });
  }

  it("era 2026, cliente cru: a lista segue as capacidades de CADA pedido, na mesma conexão, e o servidor não avisa que a lista mudou", async () => {
    const fabrica = fabricaDeServidor(m.ctx);
    const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
    const alca = serveStdio(fabrica, { transport: doServidor });
    const recebidas: Array<Record<string, unknown>> = [];
    const pendentes = new Map<number, (r: Record<string, unknown>) => void>();
    doCliente.onmessage = (msg) => {
      const x = msg as Record<string, unknown>;
      recebidas.push(x);
      if (typeof x.id === "number") pendentes.get(x.id)?.(x.result as Record<string, unknown>);
    };
    await doCliente.start();
    fechamentos.push(async () => {
      await doCliente.close();
      await alca.close();
    });
    let n = 0;
    const lista = (capacidades: Record<string, unknown>): Promise<string[]> =>
      new Promise((ok) => {
        const id = ++n;
        pendentes.set(id, (r) => ok((r.tools as Array<{ name: string }>).map((t) => t.name)));
        void doCliente.send({
          jsonrpc: "2.0",
          id,
          method: "tools/list",
          params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "cru", version: "0" }, "io.modelcontextprotocol/clientCapabilities": capacidades } },
        } as never);
      });
    const com = await lista({ ...CAPACIDADE_DE_FORMULARIO, ...CAPACIDADE_DE_TELA });
    for (const x of ONZE) assert.ok(com.includes(x), `${x} com formulário no pedido`);
    const sem = await lista(CAPACIDADE_DE_TELA);
    for (const x of ONZE) assert.ok(!sem.includes(x), `${x} sem formulário no pedido`);
    assert.ok(sem.includes("ig_conta") && sem.includes("ig_confirmar"));
    assert.ok((await lista(CAPACIDADE_DE_FORMULARIO)).includes("ig_publicar_post"), "o pedido seguinte com formulário volta a ver");
    assert.ok(!recebidas.some((x) => x.method === "notifications/tools/list_changed"), "nenhum aviso de lista mudada");
  });
});

describe("chamar direto uma ação escondida: Bloqueado, e nada acontece", () => {
  let m: Montagem;
  let janela: JanelaFalsa;
  const fechamentos: Array<() => Promise<void>> = [];
  beforeEach(async () => {
    esquecerSegredos();
    janela = new JanelaFalsa();
    m = await montar({ executar: janela.executar });
    m.ctx.conta.arroba = CONTA_TESTE.username;
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
  });
  const registro = (): string => {
    try {
      return readFileSync(m.caminhoRegistro, "utf8");
    } catch {
      return "";
    }
  };

  for (const [era, opcoes] of ERAS) {
    for (const comTela of [true, false]) {
      it(`era ${era}, ${comTela ? "com tela" : "sem tela"}: as onze respondem Bloqueado, sem pedido, sem Graph, sem cartão e sem janela do Mac`, async () => {
        const { cliente, formularios } = await conectarComFormulario(m.ctx, { ...opcoes, comFormulario: false, comTela });
        fechamentos.push(async () => void 0);
        for (const nome of ONZE) {
          const r = await chamar(cliente, nome, ARGUMENTOS[nome]!);
          assert.equal(r.isError, true, nome);
          const t = textoDe(r);
          assert.match(t, new RegExp(`^Bloqueado: ${nome} precisa do formulário do app`), nome);
          assert.match(t, /Nada foi enviado, e nenhum cartão nem janela foi aberto\./, nome);
          assert.match(t, /só pela aba Code, com o plugin `instagram` do Claude Code/, nome);
          assert.ok(t.includes("/plugin marketplace add thaleslaray/instagram-claude-plugin") && t.includes("/plugin install instagram@instagram-claude"), nome);
          assert.ok(!t.includes("add-json"), nome);
          assert.equal(r.structuredContent, undefined, `${nome}: sem pedido, id nem código`);
          assert.equal(r._meta, undefined, `${nome}: sem cartão`);
          assert.equal(r.resultType, undefined, `${nome}: sem formulário`);
        }
        assert.equal(formularios.length, 0);
        assert.equal(m.graphFalsa.pedidos.length, 0, "nem leitura nem escrita na Graph");
        assert.equal(janela.chamadas.length, 0, "a janela do Mac não abre");
        assert.equal(registro(), "", "nenhuma ação no registro");
        // Nenhum pedido: um id qualquer não existe e o ig_confirmar recusa.
        const confirmar = await chamar(cliente, "ig_confirmar", { id: "naoexiste", codigo: "x" });
        assert.equal(confirmar.isError, true);
        await cliente.close();
      });
    }
  }

  it("a frase de ligar ensina a instalar o plugin (os dois comandos, a atualização automática e a saída da cópia manual), sem comando de MCP à mão", async () => {
    const { cliente } = await conectarComFormulario(m.ctx, { comFormulario: false, comTela: true, moderno: false, manual: false });
    fechamentos.push(async () => void 0);
    const r = await chamar(cliente, "ig_publicar_post", ARGUMENTOS.ig_publicar_post);
    const t = textoDe(r);
    assert.ok(!t.includes(JSON.stringify(IG)), "a frase não leva o IG ID: a extensão o guarda");
    for (const comando of COMANDOS_DO_PLUGIN) assert.ok(t.includes(`\`${comando}\``), comando);
    assert.match(t, /atualização automática/);
    assert.match(t, /claude mcp remove instagram -s user/);
    assert.ok(!/add-json|server\/index\.mjs|IG_TOKEN/.test(t));
    assert.equal(t, mensagemSemFormulario("ig_publicar_post", IG, process.argv[1]));
    await cliente.close();
  });

  it("comoLigarNoClaudeCode: no próprio plugin (IG_INSTALACAO=plugin) não manda instalar nada, só pedir na aba Code", () => {
    const antes = process.env.IG_INSTALACAO;
    try {
      process.env.IG_INSTALACAO = "plugin";
      const f = comoLigarNoClaudeCode();
      assert.match(f, /plugin `instagram` já está instalado/);
      assert.ok(!f.includes("/plugin marketplace add") && !f.includes("add-json"), f);
      process.env.IG_INSTALACAO = "extensao";
      assert.ok(comoLigarNoClaudeCode().includes("/plugin install instagram@instagram-claude"));
    } finally {
      if (antes === undefined) delete process.env.IG_INSTALACAO;
      else process.env.IG_INSTALACAO = antes;
    }
  });

  it("com formulário a chamada segue como antes: formulário, resposta, um envio (a trava não pega quem tem formulário)", async () => {
    const g = m.graphFalsa;
    g.rota("GET", "/c1", { corpo: { id: "c1", text: "Quanto custa?", username: "fulano", timestamp: new Date(Date.now() - 3_600_000).toISOString().replace(/\.\d{3}Z$/, "+0000") } });
    g.rota("POST", "/c1/replies", { corpo: { id: "r-c1" } });
    const { cliente, formularios } = await conectarComFormulario(m.ctx, { comFormulario: true, aoFormulario: () => ({ acao: "aceitar", conteudo: { texto: "R$ 50" } }) });
    fechamentos.push(async () => void 0);
    const r = await chamar(cliente, "ig_responder_comentario", { comentario_id: "c1", texto: "Oi" });
    assert.equal(r.isError, undefined, textoDe(r));
    assert.equal(formularios.length, 1);
    assert.equal(g.pedidos.filter((p) => p.metodo === "POST").length, 1);
    await cliente.close();
  });
});

describe("ig_estado_do_token: o que este app declara", () => {
  let m: Montagem;
  const fechamentos: Array<() => Promise<void>> = [];
  beforeEach(async () => {
    esquecerSegredos();
    m = await montar();
    m.graphFalsa.rota("GET", `/${IG}`, { corpo: CONTA_TESTE });
    m.graphFalsa.rota("GET", "/me/permissions", { corpo: { data: [{ permission: "instagram_business_basic", status: "granted" }] } });
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
  });
  const estado = async (opcoes: OpcoesClienteComFormulario) => {
    const { cliente, fechar } = await conectarComFormulario(m.ctx, opcoes);
    fechamentos.push(fechar);
    const r = await chamar(cliente, "ig_estado_do_token", {});
    assert.equal(r.isError, undefined, textoDe(r));
    return r.structuredContent as { este_app: { formulario: boolean; cartao: boolean }; para_o_claude?: string };
  };

  for (const [era, opcoes] of ERAS) {
    it(`era ${era}, sem formulário e com tela: formulario falso, cartao verdadeiro e a frase para o Claude (com o comando)`, async () => {
      const e = await estado({ ...opcoes, comFormulario: false, comTela: true });
      assert.deepEqual(e.este_app, { formulario: false, cartao: true });
      assert.match(e.para_o_claude ?? "", /plugin `instagram` do Claude Code, na aba Code/);
      assert.match(e.para_o_claude ?? "", /\/plugin install instagram@instagram-claude/);
      assert.match(e.para_o_claude ?? "", /não abre formulário/);
    });

    it(`era ${era}, com formulário e sem tela: formulario verdadeiro, cartao falso e nenhuma frase`, async () => {
      const e = await estado({ ...opcoes, comFormulario: true, comTela: false });
      assert.deepEqual(e.este_app, { formulario: true, cartao: false });
      assert.equal(e.para_o_claude, undefined);
    });
  }

  it("sem formulário e sem tela: os dois falsos, com a frase", async () => {
    const e = await estado({ comFormulario: false, comTela: false, moderno: false, manual: false });
    assert.deepEqual(e.este_app, { formulario: false, cartao: false });
    assert.ok(e.para_o_claude);
  });

  it("o campo do estado e a frase não levam o token", async () => {
    const e = await estado({ comFormulario: false, moderno: false, manual: false });
    assert.ok(!JSON.stringify(e).includes("EAA"));
  });
});

describe("o servidor de verdade nunca libera o cartão", () => {
  it("só os testes passam `cartaoSemFormulario`: stdio.ts e o autoteste não o conhecem", () => {
    assert.ok(!readFileSync(join(RAIZ, "src", "stdio.ts"), "utf8").includes("cartaoSemFormulario"));
    assert.ok(!readFileSync(join(RAIZ, "scripts", "autoteste.mjs"), "utf8").includes("cartaoSemFormulario"));
  });
});
