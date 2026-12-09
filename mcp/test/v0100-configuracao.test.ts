// 0.10.0: a configuração da conversa pela Messaging API do login do Instagram: ice breakers, menu fixo e mensagens de boas-vindas.
// (1) regras de campo e corpo exato (sem rede); (2) com a Graph falsa: leitura livre, escrita só pelo formulário, recusas. Nada sai de verdade.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  conferirBoasVindas,
  conferirEdicaoDeBoasVindas,
  conferirIceBreakers,
  conferirMenu,
  corpoDeApagar,
  corpoDeCriarBoasVindas,
  corpoDeEditarBoasVindas,
  corpoDeIceBreakers,
  corpoDoMenu,
  lerFluxos,
  lerIceBreakers,
  lerMenu,
  linhasDasPerguntas,
  linhasDoMenu,
} from "../src/configuracao-dm.ts";
import { FERRAMENTAS_DE_CONFIGURACAO_SO_COM_FORMULARIO } from "../src/escrita.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, formularioDe, recusar, textoDe, voltar, type Cliente, type Resultado } from "./formulario-ajuda.ts";
import { CONTA_TESTE } from "./graph-falsa.ts";

const URL_LOJA = "https://exemplo.com.br/loja";
const RAPIDAS = [
  { titulo: "Quero saber mais", payload: "MAIS" },
  { titulo: "Ver preços", payload: "PRECOS" },
];

// ================================================================================================
// Regras de campo e corpo exato (sem rede)
// ================================================================================================

describe("0.10.0: ice breakers: regras e corpo", () => {
  it("o corpo é o da doc: platform instagram e ice_breakers com call_to_actions {question, payload}", () => {
    const conjuntos = conferirIceBreakers([{ pergunta: "Qual o horário?", payload: "HORARIO" }, { pergunta: "Como compro?" }], undefined);
    assert.deepEqual(corpoDeIceBreakers(conjuntos), {
      platform: "instagram",
      ice_breakers: [{ call_to_actions: [{ question: "Qual o horário?", payload: "HORARIO" }, { question: "Como compro?", payload: "Como compro?" }] }],
    });
  });

  it("por idioma: cada conjunto leva o seu `locale` (pt_BR), e o padrão não leva", () => {
    const conjuntos = conferirIceBreakers([{ pergunta: "Oi?" }], [{ locale: "en_US", perguntas: [{ pergunta: "Hi?", payload: "HI" }] }]);
    assert.deepEqual(corpoDeIceBreakers(conjuntos), {
      platform: "instagram",
      ice_breakers: [{ call_to_actions: [{ question: "Oi?", payload: "Oi?" }] }, { call_to_actions: [{ question: "Hi?", payload: "HI" }], locale: "en_US" }],
    });
  });

  it("limites: de 1 a 4 perguntas, até 80 caracteres, sem repetir, só `pergunta` e `payload`", () => {
    const q = (n: number) => Array.from({ length: n }, (_, i) => ({ pergunta: `Pergunta ${i + 1}` }));
    assert.equal(conferirIceBreakers(q(4), undefined)[0]!.perguntas.length, 4);
    assert.throws(() => conferirIceBreakers(q(5), undefined), /5 perguntas; o Instagram aceita no máximo 4/);
    assert.throws(() => conferirIceBreakers([], undefined), /mande de 1 a 4 perguntas/);
    assert.throws(() => conferirIceBreakers("oi", undefined), /mande de 1 a 4 perguntas/);
    assert.doesNotThrow(() => conferirIceBreakers([{ pergunta: "a".repeat(80) }], undefined));
    assert.throws(() => conferirIceBreakers([{ pergunta: "a".repeat(81) }], undefined), /81 caracteres; o máximo é 80/);
    assert.throws(() => conferirIceBreakers([{ pergunta: "Oi" }, { pergunta: "oi" }], undefined), /aparece duas vezes/);
    assert.throws(() => conferirIceBreakers([{ pergunta: "" }], undefined), /falta o texto da pergunta/);
    assert.throws(() => conferirIceBreakers([{ pergunta: "Oi", cor: "azul" }], undefined), /só tem `pergunta` e `payload` \(veio `cor`\)/);
    assert.throws(() => conferirIceBreakers([{ pergunta: "Oi", payload: "x".repeat(1001) }], undefined), /`payload` tem 1001 caracteres; o máximo é 1\.000/);
    assert.throws(() => conferirIceBreakers([{ pergunta: "Oi", payload: "" }], undefined), /`payload` precisa ser um texto/);
  });

  it("idioma precisa ser pt_BR, sem repetir", () => {
    assert.throws(() => conferirIceBreakers([{ pergunta: "Oi" }], [{ locale: "pt-br", perguntas: [{ pergunta: "Oi" }] }]), /como pt_BR ou en_US/);
    assert.throws(() => conferirIceBreakers([{ pergunta: "Oi" }], [{ locale: "default", perguntas: [{ pergunta: "Oi" }] }]), /como pt_BR ou en_US/);
    assert.throws(() => conferirIceBreakers([{ pergunta: "Oi" }], [{ locale: "pt_BR", perguntas: [{ pergunta: "Oi" }] }, { locale: "pt_BR", perguntas: [{ pergunta: "Oi" }] }]), /idioma pt_BR aparece duas vezes/);
    assert.throws(() => conferirIceBreakers([{ pergunta: "Oi" }], [{ locale: "pt_BR", perguntas: [] }]), /Idioma 1 \(pt_BR\), perguntas: mande de 1 a 4/);
  });

  it("apagar leva `fields` no corpo", () => {
    assert.deepEqual(corpoDeApagar("ice_breakers"), { fields: ["ice_breakers"] });
    assert.deepEqual(corpoDeApagar("persistent_menu"), { fields: ["persistent_menu"] });
  });

  it("lê a resposta da Meta, nos dois formatos, com `locale` quando há", () => {
    const direto = { data: [{ call_to_actions: [{ question: "Q1", payload: "P1" }], locale: "pt_BR" }, { call_to_actions: [{ question: "Q2", payload: "P2" }] }] };
    assert.deepEqual(lerIceBreakers(direto), [{ locale: "pt_BR", perguntas: [{ pergunta: "Q1", payload: "P1" }] }, { perguntas: [{ pergunta: "Q2", payload: "P2" }] }]);
    assert.deepEqual(lerIceBreakers({ data: [{ ice_breakers: [{ call_to_actions: [{ question: "Q", payload: "P" }] }] }] }), [{ perguntas: [{ pergunta: "Q", payload: "P" }] }]);
    assert.deepEqual(lerIceBreakers({}), []);
    assert.deepEqual(linhasDasPerguntas([{ pergunta: "Horário?", payload: "H" }, { pergunta: "Preço?", payload: "Preço?" }]), ["1. Horário? (payload: H)", "2. Preço?"]);
  });
});

describe("0.10.0: menu fixo: regras e corpo", () => {
  it("o corpo é o da doc: persistent_menu com locale default e call_to_actions web_url e postback (sem composer_input_disabled nem webview_height_ratio)", () => {
    const conjuntos = conferirMenu(
      [
        { tipo: "postback", titulo: "Falar com atendente", payload: "CARE_HELP" },
        { tipo: "web_url", titulo: "Loja", url: URL_LOJA },
        { tipo: "postback", titulo: "Horário" },
      ],
      undefined,
    );
    assert.deepEqual(corpoDoMenu(conjuntos), {
      platform: "instagram",
      persistent_menu: [
        {
          locale: "default",
          call_to_actions: [
            { type: "postback", title: "Falar com atendente", payload: "CARE_HELP" },
            { type: "web_url", title: "Loja", url: URL_LOJA },
            { type: "postback", title: "Horário", payload: "Horário" },
          ],
        },
      ],
    });
  });

  it("por idioma: o menu padrão vai como `default` e os outros com o idioma", () => {
    const corpo = corpoDoMenu(conferirMenu([{ tipo: "web_url", titulo: "Loja", url: URL_LOJA }], [{ locale: "en_US", itens: [{ tipo: "web_url", titulo: "Shop", url: URL_LOJA }] }])) as { persistent_menu: Array<{ locale: string }> };
    assert.deepEqual(corpo.persistent_menu.map((c) => c.locale), ["default", "en_US"]);
  });

  it("limites: de 1 a 20 itens, título até 30, tipo web_url ou postback, URL https, sem misturar url e payload", () => {
    const item = (n: number) => ({ tipo: "postback", titulo: `Item ${n}` });
    assert.equal(conferirMenu(Array.from({ length: 20 }, (_, i) => item(i)), undefined)[0]!.itens.length, 20);
    assert.throws(() => conferirMenu(Array.from({ length: 21 }, (_, i) => item(i)), undefined), /21 itens; o máximo é 20 \(e a Meta recomenda até 5\)/);
    assert.throws(() => conferirMenu([], undefined), /mande de 1 a 20 itens/);
    assert.doesNotThrow(() => conferirMenu([{ tipo: "postback", titulo: "a".repeat(30) }], undefined));
    assert.throws(() => conferirMenu([{ tipo: "postback", titulo: "a".repeat(31) }], undefined), /31 caracteres; o máximo é 30/);
    assert.throws(() => conferirMenu([{ tipo: "link", titulo: "Loja" }], undefined), /`tipo` é `web_url`.*ou `postback`/);
    assert.throws(() => conferirMenu([{ tipo: "web_url", titulo: "Loja", url: "http://exemplo.com" }], undefined), /URL: o endereço precisa começar com https/);
    assert.throws(() => conferirMenu([{ tipo: "web_url", titulo: "Loja" }], undefined), /URL: falta o endereço/);
    assert.throws(() => conferirMenu([{ tipo: "web_url", titulo: "Loja", url: URL_LOJA, payload: "X" }], undefined), /web_url. não leva `payload`/);
    assert.throws(() => conferirMenu([{ tipo: "postback", titulo: "Oi", url: URL_LOJA }], undefined), /postback. não leva `url`/);
    assert.throws(() => conferirMenu([{ tipo: "postback", titulo: "" }], undefined), /precisa de um título/);
    assert.throws(() => conferirMenu([{ tipo: "postback", titulo: "Oi", cor: "x" }], undefined), /campo desconhecido \(`cor`\)/);
    assert.throws(() => conferirMenu([{ tipo: "postback", titulo: "Oi" }], [{ locale: "x", itens: [] }]), /como pt_BR ou en_US/);
  });

  it("lê a resposta da Meta e mostra título e destino de cada item", () => {
    const bruto = { data: [{ persistent_menu: [{ locale: "default", composer_input_disabled: false, call_to_actions: [{ type: "web_url", title: "Loja", url: URL_LOJA }, { type: "postback", title: "Ajuda", payload: "AJ" }] }] }] };
    const menus = lerMenu(bruto);
    assert.deepEqual(menus, [{ locale: "default", itens: [{ tipo: "web_url", titulo: "Loja", url: URL_LOJA }, { tipo: "postback", titulo: "Ajuda", payload: "AJ" }] }]);
    assert.deepEqual(linhasDoMenu(menus[0]!.itens), [`1. Loja → ${URL_LOJA}`, "2. Ajuda → resposta ao webhook (payload: AJ)"]);
    assert.deepEqual(lerMenu({}), []);
  });
});

describe("0.10.0: boas-vindas: regras e corpo", () => {
  it("criar: eligible_platforms, name e welcome_message_flow [{message: {text, quick_replies}}]", () => {
    const b = conferirBoasVindas({ nome: " Anúncio de março ", texto: "Oi! Como posso ajudar?", respostas_rapidas: RAPIDAS });
    assert.deepEqual(corpoDeCriarBoasVindas(b), {
      eligible_platforms: ["instagram"],
      name: "Anúncio de março",
      welcome_message_flow: [
        {
          message: {
            text: "Oi! Como posso ajudar?",
            quick_replies: [
              { content_type: "text", title: "Quero saber mais", payload: "MAIS" },
              { content_type: "text", title: "Ver preços", payload: "PRECOS" },
            ],
          },
        },
      ],
    });
  });

  it("as respostas rápidas são obrigatórias (a doc), o nome e o texto também, e o texto cabe em 1.000 bytes", () => {
    assert.throws(() => conferirBoasVindas({ nome: "x", texto: "Oi" }), /precisa de `respostas_rapidas`/);
    assert.throws(() => conferirBoasVindas({ nome: "x", texto: "Oi", respostas_rapidas: [] }), /mande uma lista de 1 a 13/);
    assert.throws(() => conferirBoasVindas({ texto: "Oi", respostas_rapidas: RAPIDAS }), /Falta o nome/);
    assert.throws(() => conferirBoasVindas({ nome: "x", respostas_rapidas: RAPIDAS }), /Falta o texto/);
    assert.throws(() => conferirBoasVindas({ nome: "x".repeat(101), texto: "Oi", respostas_rapidas: RAPIDAS }), /101 caracteres; o máximo é 100/);
    assert.throws(() => conferirBoasVindas({ nome: "x", texto: "é".repeat(501), respostas_rapidas: RAPIDAS }), /1002 bytes \(o limite é 1000\)/);
    assert.doesNotThrow(() => conferirBoasVindas({ nome: "x", texto: "é".repeat(500), respostas_rapidas: RAPIDAS }));
  });

  it("editar: só o que muda; a mensagem exige texto e respostas juntos; ao menos uma coisa", () => {
    assert.deepEqual(corpoDeEditarBoasVindas(conferirEdicaoDeBoasVindas({ nome: "Novo nome" })), { name: "Novo nome" });
    assert.deepEqual(corpoDeEditarBoasVindas(conferirEdicaoDeBoasVindas({ texto: "Oi", respostas_rapidas: [{ titulo: "Sim" }] })), {
      welcome_message: { message: { text: "Oi", quick_replies: [{ content_type: "text", title: "Sim", payload: "Sim" }] } },
    });
    assert.throws(() => conferirEdicaoDeBoasVindas({}), /Diga o que mudar/);
    assert.throws(() => conferirEdicaoDeBoasVindas({ texto: "Oi" }), /`texto` e `respostas_rapidas` juntos/);
    assert.throws(() => conferirEdicaoDeBoasVindas({ respostas_rapidas: RAPIDAS }), /`texto` e `respostas_rapidas` juntos/);
  });

  it("lê a lista da Meta (array solto, {data} ou um objeto só)", () => {
    const f = { id: "F1", name: "Março", welcome_message: { text: "Oi" }, eligible_platforms: ["instagram"], last_update_time: "2026-09-01T05:20:38+0000", is_used_in_ad: true };
    const esperado = [{ id: "F1", nome: "Março", mensagem: { text: "Oi" }, plataformas: ["instagram"], atualizado_em: "2026-09-01T05:20:38+0000", usado_em_anuncio: true }];
    assert.deepEqual(lerFluxos([f]), esperado);
    assert.deepEqual(lerFluxos({ data: [f] }), esperado);
    assert.deepEqual(lerFluxos(f), esperado);
    assert.deepEqual(lerFluxos({}), []);
  });
});

// ================================================================================================
// Com a Graph falsa
// ================================================================================================

const CONFIG = [...FERRAMENTAS_DE_CONFIGURACAO_SO_COM_FORMULARIO];
const ARGS_DAS_ESCRITAS: Record<string, Record<string, unknown>> = {
  ig_definir_ice_breakers: { perguntas: [{ pergunta: "Qual o horário?" }] },
  ig_apagar_ice_breakers: {},
  ig_definir_menu: { itens: [{ tipo: "web_url", titulo: "Loja", url: URL_LOJA }] },
  ig_apagar_menu: {},
  ig_criar_boas_vindas: { nome: "Março", texto: "Oi!", respostas_rapidas: RAPIDAS },
  ig_editar_boas_vindas: { flow_id: "F1", nome: "Novo" },
  ig_apagar_boas_vindas: { flow_id: "F1" },
};

describe("0.10.0: configuração da conversa com a Graph falsa", () => {
  let m: Montagem;
  let fluxos: Array<Record<string, unknown>>;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    m = await montar();
    m.ctx.conta.arroba = CONTA_TESTE.username;
    fluxos = [
      { id: "F1", name: "Março", welcome_message: { text: "Oi" }, eligible_platforms: ["instagram"], last_update_time: "2026-09-01T05:20:38+0000", is_used_in_ad: false },
      { id: "F2", name: "Em anúncio", welcome_message: { text: "Olá" }, eligible_platforms: ["instagram"], last_update_time: "2026-08-01T05:20:38+0000", is_used_in_ad: true },
    ];
    const g = m.graphFalsa;
    g.rota("GET", `/${CONTA_TESTE.id}/messenger_profile`, (pedido) =>
      pedido.query.fields === "ice_breakers"
        ? { corpo: { data: [{ call_to_actions: [{ question: "Qual o horário?", payload: "HORARIO" }], locale: "pt_BR" }] } }
        : { corpo: { data: [{ persistent_menu: [{ locale: "default", call_to_actions: [{ type: "web_url", title: "Loja", url: URL_LOJA }] }] }] } },
    );
    g.rota("POST", `/${CONTA_TESTE.id}/messenger_profile`, { corpo: { result: "success", success: true } });
    g.rota("DELETE", `/${CONTA_TESTE.id}/messenger_profile`, { corpo: { success: true } });
    g.rota("GET", `/${CONTA_TESTE.id}/welcome_message_flows`, (pedido) => {
      const id = pedido.query.flow_id;
      return { corpo: id ? { data: fluxos.filter((f) => f.id === id) } : { data: fluxos } };
    });
    g.rota("POST", `/${CONTA_TESTE.id}/welcome_message_flows`, (pedido) => (pedido.query.flow_id ? { corpo: { success: true } } : { corpo: { flow_id: "F9" } }));
    g.rota("DELETE", `/${CONTA_TESTE.id}/welcome_message_flows`, { corpo: { success: true } });
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
  });

  async function cliente(opcoes: Parameters<typeof conectarComFormulario>[1] = {}): Promise<Cliente> {
    const { cliente: c, fechar } = await conectarComFormulario(m.ctx, opcoes);
    fechamentos.push(fechar);
    return c;
  }
  const escritas = () => m.graphFalsa.pedidos.filter((p) => p.metodo !== "GET");
  const resultadoDe = (r: Resultado) => r.structuredContent as Record<string, any>;
  const registro = (): Array<Record<string, any>> => {
    try {
      return readFileSync(m.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
    } catch {
      return [];
    }
  };

  async function abrir(c: Cliente, nome: string, args: Record<string, unknown>): Promise<Resultado> {
    const aberto = await chamar(c, nome, args);
    assert.equal(aberto.resultType, "input_required", textoDe(aberto));
    return aberto;
  }
  async function dizerSim(c: Cliente, nome: string, args: Record<string, unknown>): Promise<Resultado> {
    const aberto = await abrir(c, nome, args);
    return voltar(c, nome, args, aberto, aceitar({ confirmo: true }));
  }

  // ----------------------------------------------------------------------------------------------
  describe("leitura livre: sem formulário, e em qualquer app", () => {
    it("ig_ler_ice_breakers, ig_ler_menu e ig_listar_boas_vindas leem sem formulário e sem escrever nada", async () => {
      const c = await cliente({ comFormulario: false });
      const ice = await chamar(c, "ig_ler_ice_breakers");
      assert.equal(ice.isError, undefined, textoDe(ice));
      assert.deepEqual(resultadoDe(ice).ice_breakers, [{ locale: "pt_BR", perguntas: [{ pergunta: "Qual o horário?", payload: "HORARIO" }] }]);
      const menu = await chamar(c, "ig_ler_menu");
      assert.deepEqual(resultadoDe(menu).menus, [{ locale: "default", itens: [{ tipo: "web_url", titulo: "Loja", url: URL_LOJA }] }]);
      const lista = await chamar(c, "ig_listar_boas_vindas");
      assert.deepEqual(resultadoDe(lista).fluxos.map((f: any) => [f.id, f.nome, f.usado_em_anuncio]), [["F1", "Março", false], ["F2", "Em anúncio", true]]);
      const um = await chamar(c, "ig_listar_boas_vindas", { flow_id: "F2", limite: 5 });
      assert.deepEqual(resultadoDe(um).fluxos.map((f: any) => f.id), ["F2"]);
      assert.equal(escritas().length, 0);
      assert.deepEqual(
        m.graphFalsa.pedidos.map((p) => [p.metodo, p.caminho, p.query]),
        [
          ["GET", `/${CONTA_TESTE.id}/messenger_profile`, { fields: "ice_breakers" }],
          ["GET", `/${CONTA_TESTE.id}/messenger_profile`, { fields: "persistent_menu" }],
          ["GET", `/${CONTA_TESTE.id}/welcome_message_flows`, {}],
          ["GET", `/${CONTA_TESTE.id}/welcome_message_flows`, { flow_id: "F2", limit: "5" }],
        ],
      );
      assert.ok(m.graphFalsa.pedidos.every((p) => p.versao === "v27.0"), "na versão do servidor");
    });

    it("lista vazia traz o aviso", async () => {
      fluxos = [];
      m.graphFalsa.rota("GET", `/${CONTA_TESTE.id}/messenger_profile`, { corpo: { data: [] } });
      const c = await cliente();
      assert.match(resultadoDe(await chamar(c, "ig_ler_ice_breakers")).aviso, /Nenhuma pergunta/);
      assert.match(resultadoDe(await chamar(c, "ig_ler_menu")).aviso, /Nenhum menu/);
      assert.match(resultadoDe(await chamar(c, "ig_listar_boas_vindas")).aviso, /Nenhuma mensagem/);
    });
  });

  describe("0.10.1 (N3): o caminho leva o ID da conta, não `me`", () => {
    const CAMPO_INEXISTENTE = { status: 400, corpo: { error: { message: "(#100) Tried accessing nonexisting field (messenger_profile) on node type (Page)", type: "OAuthException", code: 100, fbtrace_id: "Aabc" } } };

    it("ler ice breakers, menu e boas-vindas pede ao ID da conta, nunca a `me`", async () => {
      const c = await cliente();
      await chamar(c, "ig_ler_ice_breakers");
      await chamar(c, "ig_ler_menu");
      await chamar(c, "ig_listar_boas_vindas");
      assert.ok(m.graphFalsa.pedidos.length === 3 && m.graphFalsa.pedidos.every((p) => p.caminho.startsWith(`/${CONTA_TESTE.id}/`)), JSON.stringify(m.graphFalsa.pedidos.map((p) => p.caminho)));
    });

    it("quando a Meta diz que o campo não existe, a frase diz o que o dono pode fazer (não \"A Meta recusou o pedido\")", async () => {
      m.graphFalsa.rota("GET", `/${CONTA_TESTE.id}/messenger_profile`, CAMPO_INEXISTENTE);
      m.graphFalsa.rota("GET", `/${CONTA_TESTE.id}/welcome_message_flows`, { status: 400, corpo: { error: { message: "(#100) Tried accessing nonexisting field (welcome_message_flows)", type: "OAuthException", code: 100 } } });
      const c = await cliente();
      for (const n of ["ig_ler_ice_breakers", "ig_ler_menu", "ig_listar_boas_vindas"]) {
        const r = await chamar(c, n);
        assert.equal(r.isError, true, n);
        assert.match(textoDe(r), /A Meta não deixou mexer na configuração da conversa .* desta conta\. Confira no app do Instagram se a conta permite acesso às mensagens/, n);
        assert.doesNotMatch(textoDe(r), /A Meta recusou o pedido|nonexisting/, n);
      }
    });

    it("na escrita, depois do sim, o mesmo erro da Meta vira a mesma frase clara (e o corpo foi para o caminho da conta)", async () => {
      m.graphFalsa.rota("POST", `/${CONTA_TESTE.id}/messenger_profile`, CAMPO_INEXISTENTE);
      const c = await cliente();
      const r = await dizerSim(c, "ig_definir_ice_breakers", { perguntas: [{ pergunta: "Qual o horário?" }] });
      assert.equal(r.isError, true, textoDe(r));
      assert.match(textoDe(r), /A Meta não deixou mexer na configuração da conversa/);
      assert.deepEqual(escritas().map((p) => [p.metodo, p.caminho]), [["POST", `/${CONTA_TESTE.id}/messenger_profile`]]);
    });

    it("outro erro 100 (valor inválido) continua com a frase de sempre da Meta", async () => {
      m.graphFalsa.rota("GET", `/${CONTA_TESTE.id}/messenger_profile`, { status: 400, corpo: { error: { message: "Invalid parameter", type: "OAuthException", code: 100 } } });
      const c = await cliente();
      const r = await chamar(c, "ig_ler_ice_breakers");
      assert.equal(r.isError, true);
      assert.doesNotMatch(textoDe(r), /A Meta não deixou mexer na configuração da conversa/);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("escrita SEMPRE pelo formulário", () => {
    it("são sete e todas existem só onde o app abre formulário: sem formulário somem da lista e respondem Bloqueado, sem tocar na Graph", async () => {
      assert.equal(CONFIG.length, 7);
      assert.deepEqual([...CONFIG].sort(), Object.keys(ARGS_DAS_ESCRITAS).sort());
      const sem = await cliente({ comFormulario: false });
      const nomes = (await sem.listTools()).tools.map((t) => t.name);
      for (const n of CONFIG) assert.ok(!nomes.includes(n), `${n} não aparece sem formulário`);
      for (const n of ["ig_ler_ice_breakers", "ig_ler_menu", "ig_listar_boas_vindas"]) assert.ok(nomes.includes(n), `${n} (leitura) aparece`);
      for (const n of CONFIG) {
        const r = await chamar(sem, n, ARGS_DAS_ESCRITAS[n]!);
        assert.equal(r.isError, true, n);
        assert.match(textoDe(r), new RegExp(`^Bloqueado: ${n} precisa do formulário do app`), n);
        assert.equal(r._meta, undefined, `${n}: sem cartão`);
      }
      assert.equal(m.graphFalsa.pedidos.length, 0, "nem leitura nem escrita na Graph");
      const com = await cliente({ comFormulario: true });
      const nomesCom = (await com.listTools()).tools.map((t) => t.name);
      for (const n of CONFIG) assert.ok(nomesCom.includes(n), `${n} aparece com formulário`);
    });

    it("com formulário, nenhuma das sete escreve antes do sim: abrem o formulário e a Graph só vê leitura", async () => {
      const c = await cliente();
      for (const n of CONFIG) {
        const aberto = await abrir(c, n, ARGS_DAS_ESCRITAS[n]!);
        assert.ok(formularioDe(aberto).message.length > 0, n);
      }
      assert.deepEqual(escritas(), [], "nada escrito sem o sim do dono");
    });

    it("o dono recusa ou fecha o formulário: nada é enviado e o Claude é avisado de que não chame de novo", async () => {
      const c = await cliente();
      for (const [n, args] of [["ig_definir_ice_breakers", ARGS_DAS_ESCRITAS.ig_definir_ice_breakers!], ["ig_apagar_menu", {}]] as const) {
        const aberto = await abrir(c, n, args);
        const r = await voltar(c, n, args, aberto, recusar());
        assert.equal(r.isError, undefined);
        assert.match(textoDe(r), /recusou o formulário\. Nada foi enviado\. Não chame de novo/);
      }
      assert.deepEqual(escritas(), []);
    });

    it("aceitar a caixa de apagar sem marcar não apaga nada (a caixa começa desmarcada)", async () => {
      const c = await cliente();
      for (const [n, args] of [["ig_apagar_ice_breakers", {}], ["ig_apagar_menu", {}], ["ig_apagar_boas_vindas", { flow_id: "F1" }]] as const) {
        const aberto = await abrir(c, n, args);
        assert.equal(formularioDe(aberto).requestedSchema.properties.confirmo!.default, false, `${n}: começa desmarcada`);
        const r = await voltar(c, n, args, aberto, aceitar({ confirmo: false }));
        assert.match(textoDe(r), /sem marcar a caixa/, n);
      }
      assert.deepEqual(escritas(), []);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("ice breakers", () => {
    it("definir: o formulário lista as perguntas, e o corpo que a Graph recebe é o exato da doc", async () => {
      const c = await cliente();
      const args = { perguntas: [{ pergunta: "Qual o horário?", payload: "HORARIO" }, { pergunta: "Como compro?" }], por_idioma: [{ locale: "en_US", perguntas: [{ pergunta: "What time?", payload: "TIME" }] }] };
      const aberto = await abrir(c, "ig_definir_ice_breakers", args);
      const f = formularioDe(aberto);
      assert.match(f.message, /Trocar as perguntas de abertura da conversa de @conta_de_teste por:/);
      assert.match(f.message, /Padrão:\n1\. Qual o horário\? \(payload: HORARIO\)\n2\. Como compro\?/);
      assert.match(f.message, /en_US:\n1\. What time\? \(payload: TIME\)/);
      assert.match(f.message, /Substitui as perguntas que estão no ar hoje\./);
      assert.deepEqual(escritas(), []);
      const r = await voltar(c, "ig_definir_ice_breakers", args, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(escritas().length, 1);
      const p = escritas()[0]!;
      assert.deepEqual([p.metodo, p.caminho, p.versao], ["POST", `/${CONTA_TESTE.id}/messenger_profile`, "v27.0"]);
      assert.deepEqual(JSON.parse(p.corpo), {
        platform: "instagram",
        ice_breakers: [
          { call_to_actions: [{ question: "Qual o horário?", payload: "HORARIO" }, { question: "Como compro?", payload: "Como compro?" }] },
          { call_to_actions: [{ question: "What time?", payload: "TIME" }], locale: "en_US" },
        ],
      });
      assert.equal(p.cabecalhos.authorization?.toString().startsWith("Bearer "), true, "token só no cabeçalho");
      assert.ok(!p.urlBruta.includes("token"), "nunca na URL");
      assert.equal(resultadoDe(r).estado, "enviado");
      const linha = registro().find((l) => l.evento === "enviado" && l.ferramenta === "ig_definir_ice_breakers");
      assert.ok(linha, "fica no registro de ações");
    });

    it("limites e validações recusam ANTES de abrir o formulário", async () => {
      const c = await cliente();
      const cinco = Array.from({ length: 5 }, (_, i) => ({ pergunta: `P${i}` }));
      for (const [args, frase] of [
        [{ perguntas: cinco }, /5 perguntas; o Instagram aceita no máximo 4/],
        [{ perguntas: [{ pergunta: "a".repeat(81) }] }, /81 caracteres; o máximo é 80/],
        [{ perguntas: [] }, /mande de 1 a 4 perguntas/],
        [{ perguntas: [{ pergunta: "Oi" }], por_idioma: [{ locale: "português", perguntas: [{ pergunta: "Oi" }] }] }, /como pt_BR ou en_US/],
      ] as const) {
        const r = await chamar(c, "ig_definir_ice_breakers", args as unknown as Record<string, unknown>);
        assert.equal(r.isError, true);
        assert.match(textoDe(r), frase);
        assert.equal(r.resultType, undefined, "nenhum formulário");
      }
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });

    it("apagar: DELETE em /<conta>/messenger_profile com {fields: [\"ice_breakers\"]} no corpo, depois do sim", async () => {
      const c = await cliente();
      const aberto = await abrir(c, "ig_apagar_ice_breakers", {});
      assert.match(formularioDe(aberto).message, /Apagar todas as perguntas de abertura da conversa de @conta_de_teste\.\nApagar não tem volta\./);
      assert.deepEqual(escritas(), []);
      const r = await voltar(c, "ig_apagar_ice_breakers", {}, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(escritas().length, 1);
      const p = escritas()[0]!;
      assert.deepEqual([p.metodo, p.caminho], ["DELETE", `/${CONTA_TESTE.id}/messenger_profile`]);
      assert.deepEqual(JSON.parse(p.corpo), { fields: ["ice_breakers"] });
    });

    it("a Meta recusa: o erro traduzido volta ao Claude", async () => {
      m.graphFalsa.rota("POST", `/${CONTA_TESTE.id}/messenger_profile`, { status: 400, corpo: { error: { message: "Invalid parameter", type: "OAuthException", code: 100, fbtrace_id: "Aabc" } } });
      const c = await cliente();
      const r = await dizerSim(c, "ig_definir_ice_breakers", ARGS_DAS_ESCRITAS.ig_definir_ice_breakers!);
      assert.equal(r.isError, true);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("menu fixo", () => {
    it("definir: o formulário mostra título e destino de cada item, e o corpo é o exato da doc", async () => {
      const c = await cliente();
      const args = { itens: [{ tipo: "postback", titulo: "Falar com atendente", payload: "CARE_HELP" }, { tipo: "web_url", titulo: "Loja", url: URL_LOJA }] };
      const aberto = await abrir(c, "ig_definir_menu", args);
      const f = formularioDe(aberto);
      assert.match(f.message, /Trocar o menu fixo da conversa de @conta_de_teste por:/);
      assert.match(f.message, /1\. Falar com atendente → resposta ao webhook \(payload: CARE_HELP\)\n2\. Loja → https:\/\/exemplo\.com\.br\/loja/);
      assert.doesNotMatch(f.message, /Mais de 5 itens/);
      assert.deepEqual(escritas(), []);
      const r = await voltar(c, "ig_definir_menu", args, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      const p = escritas()[0]!;
      assert.deepEqual([p.metodo, p.caminho], ["POST", `/${CONTA_TESTE.id}/messenger_profile`]);
      assert.deepEqual(JSON.parse(p.corpo), {
        platform: "instagram",
        persistent_menu: [{ locale: "default", call_to_actions: [{ type: "postback", title: "Falar com atendente", payload: "CARE_HELP" }, { type: "web_url", title: "Loja", url: URL_LOJA }] }],
      });
    });

    it("mais de 5 itens: vale (até 20), com o aviso da recomendação da Meta no formulário", async () => {
      const c = await cliente();
      const itens = Array.from({ length: 6 }, (_, i) => ({ tipo: "postback", titulo: `Item ${i + 1}` }));
      const aberto = await abrir(c, "ig_definir_menu", { itens });
      assert.match(formularioDe(aberto).message, /Mais de 5 itens: a Meta recomenda até 5\./);
    });

    it("limites e validações recusam ANTES de abrir o formulário", async () => {
      const c = await cliente();
      for (const [args, frase] of [
        [{ itens: Array.from({ length: 21 }, (_, i) => ({ tipo: "postback", titulo: `I${i}` })) }, /21 itens; o máximo é 20/],
        [{ itens: [{ tipo: "web_url", titulo: "Loja", url: "http://exemplo.com" }] }, /precisa começar com https/],
        [{ itens: [{ tipo: "postback", titulo: "a".repeat(31) }] }, /31 caracteres; o máximo é 30/],
        [{ itens: [{ tipo: "botao", titulo: "Oi" }] }, /`tipo` é `web_url`/],
      ] as const) {
        const r = await chamar(c, "ig_definir_menu", args as unknown as Record<string, unknown>);
        assert.equal(r.isError, true);
        assert.match(textoDe(r), frase);
        assert.equal(r.resultType, undefined);
      }
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });

    it("apagar: DELETE em /<conta>/messenger_profile com {fields: [\"persistent_menu\"]}", async () => {
      const c = await cliente();
      const r = await dizerSim(c, "ig_apagar_menu", {});
      assert.equal(r.isError, undefined, textoDe(r));
      const p = escritas()[0]!;
      assert.deepEqual([p.metodo, p.caminho], ["DELETE", `/${CONTA_TESTE.id}/messenger_profile`]);
      assert.deepEqual(JSON.parse(p.corpo), { fields: ["persistent_menu"] });
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("boas-vindas", () => {
    it("criar: o formulário diz que só dispara por anúncio de clique para o Direct, e o corpo é o exato da doc; devolve o flow_id", async () => {
      const c = await cliente();
      const aberto = await abrir(c, "ig_criar_boas_vindas", ARGS_DAS_ESCRITAS.ig_criar_boas_vindas!);
      const f = formularioDe(aberto);
      assert.match(f.message, /Criar a mensagem de boas-vindas "Março" de @conta_de_teste:/);
      assert.match(f.message, /Texto: Oi!\nRespostas rápidas:\n- "Quero saber mais" \(payload: MAIS\)/);
      assert.match(f.message, /Só dispara para quem chega por um anúncio de clique para o Direct/);
      assert.deepEqual(escritas(), []);
      const r = await voltar(c, "ig_criar_boas_vindas", ARGS_DAS_ESCRITAS.ig_criar_boas_vindas!, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(resultadoDe(r).resultado.flow_id, "F9");
      const p = escritas()[0]!;
      assert.deepEqual([p.metodo, p.caminho, p.query], ["POST", `/${CONTA_TESTE.id}/welcome_message_flows`, {}]);
      assert.deepEqual(JSON.parse(p.corpo), {
        eligible_platforms: ["instagram"],
        name: "Março",
        welcome_message_flow: [{ message: { text: "Oi!", quick_replies: [{ content_type: "text", title: "Quero saber mais", payload: "MAIS" }, { content_type: "text", title: "Ver preços", payload: "PRECOS" }] } }],
      });
    });

    it("criar recusa, antes do formulário, resposta rápida de telefone ou e-mail, falta de respostas e excesso (14)", async () => {
      const c = await cliente();
      const base = { nome: "x", texto: "Oi" };
      for (const [extra, frase] of [
        [{ respostas_rapidas: [{ titulo: "Telefone", content_type: "user_phone_number" }] }, /user_phone_number.*desligada no Instagram desde 05\/10\/2026/],
        [{ respostas_rapidas: [{ titulo: "E-mail", tipo: "user_email" }] }, /user_email.*desligada no Instagram desde 05\/10\/2026/],
        [{ respostas_rapidas: Array.from({ length: 14 }, (_, i) => ({ titulo: `R${i}` })) }, /14 respostas rápidas; o Instagram aceita no máximo 13/],
        [{ respostas_rapidas: [{ titulo: "a".repeat(21) }] }, /21 caracteres; o máximo é 20/],
        [{ respostas_rapidas: [] }, /mande uma lista de 1 a 13/],
      ] as const) {
        const r = await chamar(c, "ig_criar_boas_vindas", { ...base, ...extra } as unknown as Record<string, unknown>);
        assert.equal(r.isError, true);
        assert.match(textoDe(r), frase);
        assert.equal(r.resultType, undefined);
      }
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });

    it("editar: confere antes que a mensagem não está num anúncio; o flow_id vai na query e só o que muda no corpo", async () => {
      const c = await cliente();
      const args = { flow_id: "F1", nome: "Março 2", texto: "Novo texto", respostas_rapidas: [{ titulo: "Sim", payload: "S" }] };
      const aberto = await abrir(c, "ig_editar_boas_vindas", args);
      const f = formularioDe(aberto);
      assert.match(f.message, /Editar a mensagem de boas-vindas "Março" de @conta_de_teste:\n\nNovo nome: Março 2\nTexto: Novo texto/);
      assert.deepEqual(escritas(), []);
      const r = await voltar(c, "ig_editar_boas_vindas", args, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      const p = escritas()[0]!;
      assert.deepEqual([p.metodo, p.caminho, p.query], ["POST", `/${CONTA_TESTE.id}/welcome_message_flows`, { flow_id: "F1" }]);
      assert.deepEqual(JSON.parse(p.corpo), { name: "Março 2", welcome_message: { message: { text: "Novo texto", quick_replies: [{ content_type: "text", title: "Sim", payload: "S" }] } } });
    });

    it("editar e apagar uma mensagem ligada a um anúncio: recusa antes do formulário, sem escrever", async () => {
      const c = await cliente();
      const e = await chamar(c, "ig_editar_boas_vindas", { flow_id: "F2", nome: "x" });
      assert.equal(e.isError, true);
      assert.match(textoDe(e), /"Em anúncio" está ligada a um anúncio e a Meta não deixa editar/);
      const a = await chamar(c, "ig_apagar_boas_vindas", { flow_id: "F2" });
      assert.equal(a.isError, true);
      assert.match(textoDe(a), /"Em anúncio" está ligada a um anúncio e a Meta não deixa apagar/);
      assert.equal(a.resultType, undefined);
      assert.deepEqual(escritas(), []);
    });

    it("id que não existe: recusa; edição incompleta (texto sem respostas) recusa antes de ler a Graph", async () => {
      const c = await cliente();
      const sem = await chamar(c, "ig_apagar_boas_vindas", { flow_id: "NAO_EXISTE" });
      assert.equal(sem.isError, true);
      assert.match(textoDe(sem), /Não achei a mensagem de boas-vindas NAO_EXISTE/);
      m.graphFalsa.limparPedidos();
      const meia = await chamar(c, "ig_editar_boas_vindas", { flow_id: "F1", texto: "Só o texto" });
      assert.equal(meia.isError, true);
      assert.match(textoDe(meia), /`texto` e `respostas_rapidas` juntos/);
      const nada = await chamar(c, "ig_editar_boas_vindas", { flow_id: "F1" });
      assert.match(textoDe(nada), /Diga o que mudar/);
      assert.deepEqual(m.graphFalsa.pedidos, [], "recusou antes de falar com a Meta");
    });

    it("apagar: DELETE em /<conta>/welcome_message_flows?flow_id=… depois do sim, sem corpo", async () => {
      const c = await cliente();
      const aberto = await abrir(c, "ig_apagar_boas_vindas", { flow_id: "F1" });
      assert.match(formularioDe(aberto).message, /Apagar a mensagem de boas-vindas "Março" de @conta_de_teste\.\nApagar não tem volta\./);
      const r = await voltar(c, "ig_apagar_boas_vindas", { flow_id: "F1" }, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      const p = escritas()[0]!;
      assert.deepEqual([p.metodo, p.caminho, p.query, p.corpo], ["DELETE", `/${CONTA_TESTE.id}/welcome_message_flows`, { flow_id: "F1" }, ""]);
    });
  });
});
