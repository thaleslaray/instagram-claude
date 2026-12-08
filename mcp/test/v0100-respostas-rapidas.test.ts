// 0.10.0: respostas rápidas (quick replies) na DM, na resposta no privado, no lote e na autorização em massa.
// (1) regras de campo e corpo exato (sem rede); (2) formulário e Graph falsa: o corpo é `message: {text, quick_replies}`, só de texto,
// até 13; recusas (telefone e e-mail, combinação com botões ou cartão, resposta pública a comentário); escrita sem formulário bloqueada.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  conferirEnfeites,
  enfeitesDaMensagem,
  linhasDosEnfeites,
  mensagemComRespostasRapidas,
  montarMensagem,
  normalizarRespostasRapidas,
  recusarEnfeitesEmComentario,
  resumoDosEnfeites,
} from "../src/botoes-e-cartao.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, formularioDe, textoDe, voltar, type Cliente, type Resultado } from "./formulario-ajuda.ts";
import { CONTA_TESTE, type PedidoRegistrado, type RespostaFalsa } from "./graph-falsa.ts";

const IG = CONTA_TESTE.id;
const H = 3_600_000;
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");
const A = "17841400000000001";
const B = "17841400000000002";
const RAPIDAS = [
  { titulo: "Quero a aula", payload: "AULA" },
  { titulo: "Ver preços", payload: "PRECOS" },
];
const RAPIDAS_NA_META = [
  { content_type: "text", title: "Quero a aula", payload: "AULA" },
  { content_type: "text", title: "Ver preços", payload: "PRECOS" },
];
const BOTAO = { titulo: "Ver a aula", url: "https://exemplo.com.br/aula" };
const CARTAO = { titulo: "Aula gravada", subtitulo: "Assista quando quiser", link: "https://exemplo.com.br/aula" };
const INSTRUCOES = "Agradeça pelo carinho e pergunte o que a pessoa quer.";

// ================================================================================================
// Regras de campo e corpo (sem rede)
// ================================================================================================

describe("0.10.0: respostas rápidas: regras de campo", () => {
  it("o corpo é o da doc: text e quick_replies com content_type text, title e payload", () => {
    assert.deepEqual(mensagemComRespostasRapidas("Escolha uma opção", RAPIDAS), { text: "Escolha uma opção", quick_replies: RAPIDAS_NA_META });
    assert.deepEqual(montarMensagem("Escolha uma opção", { respostas_rapidas: RAPIDAS }), { text: "Escolha uma opção", quick_replies: RAPIDAS_NA_META });
    assert.deepEqual(montarMensagem("Oi", {}), { text: "Oi" }, "sem respostas rápidas é texto simples, como era");
  });

  it("sem `payload`, vale o título (a doc deixa o payload livre)", () => {
    assert.deepEqual(normalizarRespostasRapidas([{ titulo: " Sim " }]), [{ titulo: "Sim", payload: "Sim" }]);
    assert.deepEqual(normalizarRespostasRapidas([{ titulo: "Sim", payload: "SIM_1" }]), [{ titulo: "Sim", payload: "SIM_1" }]);
  });

  it("de 1 a 13, título até 20 caracteres (emoji conta um), payload até 1.000, sem título repetido", () => {
    const n = (k: number) => Array.from({ length: k }, (_, i) => ({ titulo: `Opção ${i + 1}` }));
    assert.equal(normalizarRespostasRapidas(n(13))!.length, 13);
    assert.throws(() => normalizarRespostasRapidas(n(14)), /14 respostas rápidas; o Instagram aceita no máximo 13/);
    assert.throws(() => normalizarRespostasRapidas([]), /mande uma lista de 1 a 13 respostas rápidas/);
    assert.throws(() => normalizarRespostasRapidas("oi"), /mande uma lista de 1 a 13/);
    assert.equal(normalizarRespostasRapidas([{ titulo: "a".repeat(20) }])![0]!.titulo.length, 20);
    assert.throws(() => normalizarRespostasRapidas([{ titulo: "a".repeat(21) }]), /"a+" tem 21 caracteres; o máximo é 20/);
    assert.doesNotThrow(() => normalizarRespostasRapidas([{ titulo: "🎁".repeat(20) }]));
    assert.throws(() => normalizarRespostasRapidas([{ titulo: "🎁".repeat(21) }]), /21 caracteres/);
    assert.throws(() => normalizarRespostasRapidas([{ titulo: "" }]), /precisa de um título/);
    assert.throws(() => normalizarRespostasRapidas([{ titulo: "Sim", payload: "x".repeat(1001) }]), /`payload` tem 1001 caracteres; o máximo é 1\.000/);
    assert.throws(() => normalizarRespostasRapidas([{ titulo: "Sim", payload: "  " }]), /`payload` precisa ser um texto/);
    assert.throws(() => normalizarRespostasRapidas([{ titulo: "Sim" }, { titulo: "sim" }]), /"sim" aparece duas vezes/);
    assert.throws(() => normalizarRespostasRapidas([{ titulo: "Sim", cor: "azul" }]), /só tem `titulo` e `payload` \(veio `cor`\)/);
    assert.equal(normalizarRespostasRapidas(undefined), undefined);
    assert.equal(normalizarRespostasRapidas(null), undefined);
  });

  it("só de texto: telefone e e-mail (user_phone_number, user_email) são recusados com a frase de que estão desligados desde 05/10/2026", () => {
    for (const tipo of ["user_phone_number", "user_email", "telefone", "email"]) {
      assert.throws(() => normalizarRespostasRapidas([{ titulo: "Contato", content_type: tipo }]), /Respostas rápidas, resposta 1: Resposta rápida de telefone ou e-mail \(`user_phone_number`, `user_email`\) está desligada no Instagram desde 05\/10\/2026/, tipo);
      assert.throws(() => normalizarRespostasRapidas([{ titulo: "Contato", tipo }]), /desligada no Instagram desde 05\/10\/2026/, tipo);
    }
    assert.throws(() => normalizarRespostasRapidas([{ titulo: "Oi", content_type: "imagem" }]), /só resposta rápida de texto é aceita/);
    assert.deepEqual(normalizarRespostasRapidas([{ titulo: "Oi", content_type: "text" }, { titulo: "Tchau", tipo: "texto" }]), [{ titulo: "Oi", payload: "Oi" }, { titulo: "Tchau", payload: "Tchau" }]);
  });

  it("não combinam com botões nem com cartão (a doc só descreve text + quick_replies)", () => {
    assert.throws(() => conferirEnfeites({ respostas_rapidas: RAPIDAS, botoes: [BOTAO] }), /`respostas_rapidas` OU `botoes`, não os dois.*mensagem de texto simples/);
    assert.throws(() => conferirEnfeites({ respostas_rapidas: RAPIDAS, cartao: CARTAO }), /`respostas_rapidas` OU `cartao`, não os dois/);
    assert.deepEqual(conferirEnfeites({ respostas_rapidas: RAPIDAS }), { respostas_rapidas: RAPIDAS });
    assert.deepEqual(conferirEnfeites({}), {});
  });

  it("resposta pública a comentário recusa, com a frase própria, e o item do lote diz qual é", () => {
    assert.throws(() => recusarEnfeitesEmComentario({ respostas_rapidas: RAPIDAS }), /^Error: Resposta pública a comentário não aceita resposta rápida: o Instagram só mostra isso em DM\. .*ig_responder_dm.*ig_responder_no_privado.* Nada foi enviado\.$/);
    assert.throws(() => recusarEnfeitesEmComentario({ respostas_rapidas: RAPIDAS }, "Item 2"), /^Error: Item 2: Resposta pública a comentário não aceita resposta rápida/);
    assert.doesNotThrow(() => recusarEnfeitesEmComentario({}));
  });

  it("o formulário lê o título de cada uma (e o payload quando difere), e o resumo e a volta do corpo funcionam", () => {
    assert.deepEqual(linhasDosEnfeites({ respostas_rapidas: RAPIDAS }), ["Respostas rápidas:", '- "Quero a aula" (payload: AULA)', '- "Ver preços" (payload: PRECOS)']);
    assert.deepEqual(linhasDosEnfeites({ respostas_rapidas: [{ titulo: "Sim", payload: "Sim" }] }), ["Resposta rápida:", '- "Sim"']);
    assert.equal(resumoDosEnfeites({ respostas_rapidas: RAPIDAS }), "com 2 respostas rápidas");
    assert.deepEqual(enfeitesDaMensagem(montarMensagem("Oi", { respostas_rapidas: RAPIDAS })), { respostas_rapidas: RAPIDAS });
    assert.deepEqual(enfeitesDaMensagem({ text: "Oi" }), {});
  });
});

// ================================================================================================
// Com a Graph falsa
// ================================================================================================

describe("0.10.0: respostas rápidas com a Graph falsa", () => {
  let m: Montagem;
  let agora: number;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    agora = Date.now();
    m = await montar({ agora: () => agora });
    m.ctx.conta.arroba = CONTA_TESTE.username;
    const g = m.graphFalsa;
    g.rota("POST", `/${IG}/messages`, (pedido) => {
      const r = (JSON.parse(pedido.corpo) as { recipient: { id?: string; comment_id?: string } }).recipient;
      return { corpo: { recipient_id: r.id ?? "17841400000009999", message_id: `mid.${r.id ?? r.comment_id}` } };
    });
    g.rota("GET", `/${IG}/conversations`, {
      corpo: { data: [A, B].map((id, i) => ({ id: `conv${i + 1}`, updated_time: data(agora), participants: { data: [{ id, username: i === 0 ? "ana" : "beto" }, { id: IG, username: CONTA_TESTE.username }] } })) },
    });
    g.rota("GET", "/conv1", { corpo: { messages: { data: [{ id: "mid.1", created_time: data(agora - 2 * H), from: { id: A, username: "ana" } }] } } });
    g.rota("GET", "/conv2", { corpo: { messages: { data: [{ id: "mid.2", created_time: data(agora - 2 * H), from: { id: B, username: "beto" } }] } } });
    g.padrao((pedido: PedidoRegistrado): RespostaFalsa => {
      const ler = /^\/(c\d+)$/.exec(pedido.caminho);
      if (pedido.metodo === "GET" && ler) {
        return { corpo: { id: ler[1], username: `aluno.${ler[1]}`, text: "Quero saber mais!", hidden: false, media: { id: "M1" }, timestamp: data(agora - 2 * H), from: { id: `9${ler[1]!.slice(1)}` } } };
      }
      return { status: 500, corpo: { error: { message: `Graph falsa: sem rota para ${pedido.metodo} ${pedido.caminho}`, code: -999 } } };
    });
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
  const escritas = () => m.graphFalsa.pedidos.filter((p) => p.metodo === "POST");
  const mensagens = () => escritas().filter((p) => p.caminho === `/${IG}/messages`).map((p) => JSON.parse(p.corpo) as Record<string, any>);
  const resultadoDe = (r: Resultado) => r.structuredContent as Record<string, any>;
  const registroInteiro = (): string => {
    try {
      return readFileSync(m.caminhoRegistro, "utf8");
    } catch {
      return "";
    }
  };
  async function abrir(c: Cliente, nome: string, args: Record<string, unknown>): Promise<Resultado> {
    const aberto = await chamar(c, nome, args);
    assert.equal(aberto.resultType, "input_required", textoDe(aberto));
    return aberto;
  }
  async function dizerSim(c: Cliente, nome: string, args: Record<string, unknown>, conteudo?: Record<string, unknown>): Promise<Resultado> {
    const aberto = await abrir(c, nome, args);
    const f = formularioDe(aberto);
    const padrao = Object.fromEntries(Object.entries(f.requestedSchema.properties).filter(([, p]) => "default" in p).map(([k, p]) => [k, p.default]));
    return voltar(c, nome, args, aberto, aceitar({ ...padrao, ...(conteudo ?? {}), ...("confirmo" in f.requestedSchema.properties ? { confirmo: true } : {}) }));
  }

  // ----------------------------------------------------------------------------------------------
  describe("DM (ig_responder_dm)", () => {
    it("o formulário mostra os títulos, nada sai antes do sim, e o corpo é `message: {text, quick_replies}` (texto simples, com 1.000 bytes de limite)", async () => {
      const c = await cliente();
      const args = { usuario_id: A, texto: "Oi, Ana! O que você prefere?", respostas_rapidas: RAPIDAS };
      const aberto = await abrir(c, "ig_responder_dm", args);
      const f = formularioDe(aberto);
      assert.match(f.message, /Respostas rápidas:\n- "Quero a aula" \(payload: AULA\)\n- "Ver preços" \(payload: PRECOS\)/);
      assert.equal(f.requestedSchema.properties.texto!.default, "Oi, Ana! O que você prefere?");
      assert.equal(f.requestedSchema.properties.texto!.maxLength, 1000, "o limite do texto é o da DM, não o de botões");
      assert.deepEqual(escritas(), [], "nada saiu antes do sim");
      const r = await voltar(c, "ig_responder_dm", args, aberto, aceitar({ texto: "Oi, Ana! O que você prefere?" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens(), [{ recipient: { id: A }, message: { text: "Oi, Ana! O que você prefere?", quick_replies: RAPIDAS_NA_META } }]);
      assert.equal(mensagens().length, 1, "uma mensagem só");
    });

    it("o texto que o dono edita fica e as respostas rápidas ficam (as mesmas)", async () => {
      const c = await cliente();
      const args = { usuario_id: A, texto: "Oi!", respostas_rapidas: RAPIDAS };
      const aberto = await abrir(c, "ig_responder_dm", args);
      const r = await voltar(c, "ig_responder_dm", args, aberto, aceitar({ texto: "Texto novo do dono" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(resultadoDe(r).editado_pelo_dono, true);
      assert.deepEqual(mensagens()[0]!.message, { text: "Texto novo do dono", quick_replies: RAPIDAS_NA_META });
    });

    it("sem `payload`, o título vai de payload; a doc não pede mais que isso", async () => {
      const c = await cliente();
      const r = await dizerSim(c, "ig_responder_dm", { usuario_id: A, texto: "Oi!", respostas_rapidas: [{ titulo: "Sim" }, { titulo: "Não" }] });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens()[0]!.message.quick_replies, [{ content_type: "text", title: "Sim", payload: "Sim" }, { content_type: "text", title: "Não", payload: "Não" }]);
    });

    it("limites e telefone/e-mail recusam ANTES do formulário, com a frase em português, e nada é enviado", async () => {
      const c = await cliente();
      const base = { usuario_id: A, texto: "Oi!" };
      for (const [respostas, frase] of [
        [Array.from({ length: 14 }, (_, i) => ({ titulo: `R${i}` })), /14 respostas rápidas; o Instagram aceita no máximo 13/],
        [[{ titulo: "a".repeat(21) }], /21 caracteres; o máximo é 20/],
        [[{ titulo: "Telefone", content_type: "user_phone_number" }], /telefone ou e-mail.*desligada no Instagram desde 05\/10\/2026/],
        [[{ titulo: "E-mail", content_type: "user_email" }], /telefone ou e-mail.*desligada no Instagram desde 05\/10\/2026/],
        [[], /mande uma lista de 1 a 13/],
      ] as const) {
        const r = await chamar(c, "ig_responder_dm", { ...base, respostas_rapidas: respostas } as unknown as Record<string, unknown>);
        assert.equal(r.isError, true);
        assert.match(textoDe(r), frase);
        assert.equal(r.resultType, undefined, "nenhum formulário");
      }
      assert.deepEqual(m.graphFalsa.pedidos, [], "nem leitura nem escrita");
    });

    it("com 13 respostas vale; o texto passa do limite de 1.000 bytes: recusa (não é o limite de 640 dos botões)", async () => {
      const c = await cliente();
      const treze = Array.from({ length: 13 }, (_, i) => ({ titulo: `Opção ${i + 1}` }));
      const r = await dizerSim(c, "ig_responder_dm", { usuario_id: A, texto: "a".repeat(700), respostas_rapidas: treze });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(mensagens()[0]!.message.quick_replies.length, 13);
      const grande = await chamar(c, "ig_responder_dm", { usuario_id: B, texto: "a".repeat(1001), respostas_rapidas: RAPIDAS });
      assert.equal(grande.isError, true);
      assert.match(textoDe(grande), /1001 bytes \(o limite da Meta é 1000\)/);
    });

    it("não combinam com botões nem cartão: recusa com frase clara, antes do formulário", async () => {
      const c = await cliente();
      const comBotoes = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "Oi", respostas_rapidas: RAPIDAS, botoes: [BOTAO] });
      assert.equal(comBotoes.isError, true);
      assert.match(textoDe(comBotoes), /`respostas_rapidas` OU `botoes`, não os dois/);
      const comCartao = await chamar(c, "ig_responder_dm", { usuario_id: A, respostas_rapidas: RAPIDAS, cartao: CARTAO });
      assert.equal(comCartao.isError, true);
      assert.match(textoDe(comCartao), /`respostas_rapidas` OU `cartao`, não os dois/);
      assert.deepEqual(escritas(), []);
    });

    it("sem formulário (conversa comum) a escrita continua bloqueada: nada sai", async () => {
      const c = await cliente({ comFormulario: false });
      const r = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "Oi", respostas_rapidas: RAPIDAS });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /^Bloqueado: ig_responder_dm precisa do formulário do app/);
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });

    it("o registro de ações leva só quantas respostas rápidas, nunca o texto nem os títulos", async () => {
      const c = await cliente();
      await dizerSim(c, "ig_responder_dm", { usuario_id: A, texto: "Texto secreto da DM", respostas_rapidas: RAPIDAS });
      const r = registroInteiro();
      assert.ok(r.includes("ig_responder_dm"));
      assert.ok(!r.includes("Texto secreto da DM"), "sem o texto");
      assert.ok(!r.includes("Quero a aula"), "sem os títulos");
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("resposta no privado (ig_responder_no_privado)", () => {
    it("sai como DM ao comentário (`recipient.comment_id`) com `text` e `quick_replies`", async () => {
      const c = await cliente();
      const args = { comentario_id: "c1", texto: "Oi! Posso te ajudar?", respostas_rapidas: RAPIDAS };
      const aberto = await abrir(c, "ig_responder_no_privado", args);
      assert.match(formularioDe(aberto).message, /Respostas rápidas:\n- "Quero a aula" \(payload: AULA\)/);
      assert.equal(formularioDe(aberto).requestedSchema.properties.texto!.maxLength, 1000);
      assert.deepEqual(escritas(), []);
      const r = await voltar(c, "ig_responder_no_privado", args, aberto, aceitar({ texto: "Oi! Posso te ajudar?" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens(), [{ recipient: { comment_id: "c1" }, message: { text: "Oi! Posso te ajudar?", quick_replies: RAPIDAS_NA_META } }]);
    });

    it("combinação com botões e telefone/e-mail são recusados", async () => {
      const c = await cliente();
      const a = await chamar(c, "ig_responder_no_privado", { comentario_id: "c1", texto: "Oi", respostas_rapidas: RAPIDAS, botoes: [BOTAO] });
      assert.match(textoDe(a), /`respostas_rapidas` OU `botoes`/);
      const b = await chamar(c, "ig_responder_no_privado", { comentario_id: "c1", texto: "Oi", respostas_rapidas: [{ titulo: "Zap", content_type: "user_phone_number" }] });
      assert.match(textoDe(b), /desligada no Instagram desde 05\/10\/2026/);
      assert.deepEqual(escritas(), []);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("resposta PÚBLICA a comentário recusa", () => {
    it("ig_responder_comentario com `respostas_rapidas`: recusa, nada enviado", async () => {
      const c = await cliente();
      const r = await chamar(c, "ig_responder_comentario", { comentario_id: "c1", texto: "Valeu!", respostas_rapidas: RAPIDAS });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /^Resposta pública a comentário não aceita resposta rápida: o Instagram só mostra isso em DM\./);
      assert.equal(r.resultType, undefined);
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });

    it("no lote, um item de comentário com respostas rápidas (ou as do lote) recusa o lote inteiro", async () => {
      const c = await cliente();
      const proprio = await chamar(c, "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi" }, { tipo: "comentario", comentario_id: "c1", texto: "Valeu", respostas_rapidas: RAPIDAS }] });
      assert.equal(proprio.isError, true);
      assert.match(textoDe(proprio), /Item 2 \(resposta pública c1\): Resposta pública a comentário não aceita resposta rápida/);
      const doLote = await chamar(c, "ig_responder_lote", { itens: [{ tipo: "comentario", comentario_id: "c1", texto: "Valeu" }], respostas_rapidas: RAPIDAS });
      assert.equal(doLote.isError, true);
      assert.match(textoDe(doLote), /Item 1 \(resposta pública c1\): Resposta pública a comentário não aceita resposta rápida.*do lote vale para todos os itens/);
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("lote (ig_responder_lote)", () => {
    it("`respostas_rapidas` do lote valem para os itens de DM e de privado: aparecem UMA vez no formulário e saem em todos", async () => {
      const c = await cliente();
      const args = { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi, Ana!" }, { tipo: "privado", comentario_id: "c1", texto: "Oi, aluno!" }], respostas_rapidas: RAPIDAS };
      const aberto = await abrir(c, "ig_responder_lote", args);
      const msg = formularioDe(aberto).message;
      assert.equal([...msg.matchAll(/"Quero a aula"/g)].length, 1, "os títulos aparecem uma vez só");
      assert.match(msg, /Em toda DM e em toda resposta no privado sem respostas rápidas próprias:\nRespostas rápidas:\n- "Quero a aula"/);
      const r = await voltar(c, "ig_responder_lote", args, aberto, aceitar({ enviar_1: true, texto_1: "Oi, Ana!", enviar_2: true, texto_2: "Oi, aluno!" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens(), [
        { recipient: { id: A }, message: { text: "Oi, Ana!", quick_replies: RAPIDAS_NA_META } },
        { recipient: { comment_id: "c1" }, message: { text: "Oi, aluno!", quick_replies: RAPIDAS_NA_META } },
      ]);
    });

    it("cada item pode ter as suas (valem mais que as do lote); o texto editado mantém as do item", async () => {
      const c = await cliente();
      const proprias = [{ titulo: "Só deste", payload: "X" }];
      const args = { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi, Ana!" }, { tipo: "dm", usuario_id: B, texto: "Oi, Beto!", respostas_rapidas: proprias }], respostas_rapidas: RAPIDAS };
      const aberto = await abrir(c, "ig_responder_lote", args);
      assert.match(formularioDe(aberto).message, /Para @beto:\nResposta rápida:\n- "Só deste" \(payload: X\)/);
      const r = await voltar(c, "ig_responder_lote", args, aberto, aceitar({ enviar_1: true, texto_1: "Oi, Ana!", enviar_2: true, texto_2: "Oi, Beto, editado!" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens().map((x) => x.message), [
        { text: "Oi, Ana!", quick_replies: RAPIDAS_NA_META },
        { text: "Oi, Beto, editado!", quick_replies: [{ content_type: "text", title: "Só deste", payload: "X" }] },
      ]);
    });

    it("`respostas_rapidas` e `botoes` no mesmo item (ou o do lote com os do item) são recusados", async () => {
      const c = await cliente();
      const mesmoItem = await chamar(c, "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi", respostas_rapidas: RAPIDAS, botoes: [BOTAO] }] });
      assert.equal(mesmoItem.isError, true);
      assert.match(textoDe(mesmoItem), /Item 1 \(DM 17841400000000001\): .*`respostas_rapidas` OU `botoes`/);
      const telefone = await chamar(c, "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi" }], respostas_rapidas: [{ titulo: "Zap", content_type: "user_phone_number" }] });
      assert.equal(telefone.isError, true);
      assert.match(textoDe(telefone), /desligada no Instagram desde 05\/10\/2026/);
      assert.deepEqual(escritas(), []);
    });

    it("sem formulário o lote nem aparece e, chamado, responde Bloqueado", async () => {
      const c = await cliente({ comFormulario: false });
      const r = await chamar(c, "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi" }], respostas_rapidas: RAPIDAS });
      assert.match(textoDe(r), /^Bloqueado: ig_responder_lote/);
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("autorização em massa", () => {
    const AUTORIZAR = "ig_autorizar_respostas";
    const DMS = "ig_responder_dms_autorizado";
    const PRIVADO = "ig_responder_privado_autorizado";
    const ARGS = { dm: true, comentarios: false, privado: true, instrucoes: INSTRUCOES, respostas_rapidas: RAPIDAS, limite: 50, horas: 3 };

    it("o formulário mostra as respostas rápidas que o dono aprova; com o sim, DM e privado saem com `text` e `quick_replies`", async () => {
      const c = await cliente();
      const aberto = await abrir(c, AUTORIZAR, ARGS);
      const f = formularioDe(aberto);
      assert.match(f.message, /Em toda DM e em toda resposta no privado vai:\nRespostas rápidas:\n- "Quero a aula" \(payload: AULA\)\n- "Ver preços" \(payload: PRECOS\)/);
      assert.deepEqual(escritas(), []);
      const padrao = Object.fromEntries(Object.entries(f.requestedSchema.properties).filter(([, p]) => "default" in p).map(([k, p]) => [k, p.default]));
      const liberada = await voltar(c, AUTORIZAR, ARGS, aberto, aceitar({ ...padrao, confirmo: true }));
      assert.equal(liberada.isError, undefined, textoDe(liberada));
      assert.equal(resultadoDe(liberada).resultado.respostas_rapidas, 2);
      assert.match(resultadoDe(liberada).resultado.frase, /DMs de texto com respostas rápidas e respostas no privado com respostas rápidas/);

      const dms = await chamar(c, DMS, { itens: [{ usuario_id: A, texto: "Oi, Ana!" }] });
      assert.equal(dms.isError, undefined, textoDe(dms));
      assert.equal(resultadoDe(dms).enviados, 1);
      const privado = await chamar(c, PRIVADO, { comentarios: [{ comentario_id: "c1", texto: "Oi, aluno!" }] });
      assert.equal(privado.isError, undefined, textoDe(privado));
      assert.equal(resultadoDe(privado).enviados, 1);
      assert.deepEqual(mensagens(), [
        { recipient: { id: A }, message: { text: "Oi, Ana!", quick_replies: RAPIDAS_NA_META } },
        { recipient: { comment_id: "c1" }, message: { text: "Oi, aluno!", quick_replies: RAPIDAS_NA_META } },
      ]);
      // O registro leva só o número.
      const registro = registroInteiro();
      assert.ok(!registro.includes("Quero a aula") && !registro.includes("Oi, Ana!"));
      assert.match(registro, /"respostas_rapidas":2/);
    });

    it("com texto_comum e {nome}, a DM em massa leva as respostas rápidas da autorização; o estado as mostra e o arquivo as guarda", async () => {
      m.graphFalsa.rota("GET", `/${A}`, { corpo: { id: A, name: "Ana Souza" } });
      const c = await cliente();
      const liberada = await dizerSim(c, AUTORIZAR, { ...ARGS, privado: false });
      assert.equal(liberada.isError, undefined, textoDe(liberada));
      const r = await chamar(c, DMS, { itens: [{ usuario_id: A }], texto_comum: "Oi, {nome}! O que você prefere?" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens(), [{ recipient: { id: A }, message: { text: "Oi, Ana! O que você prefere?", quick_replies: RAPIDAS_NA_META } }]);
      const estado = resultadoDe(await chamar(c, "ig_estado_da_autorizacao"));
      assert.deepEqual(estado.respostas_rapidas, RAPIDAS);
      const arquivo = JSON.parse(readFileSync(m.caminhoAutorizacao, "utf8")) as Record<string, any>;
      assert.deepEqual(arquivo.respostas_rapidas, RAPIDAS);
      assert.equal(arquivo.botoes, null);
      assert.equal(arquivo.cartao, null);
    });

    it("ig_responder_dm com autorização ativa usa as respostas rápidas APROVADAS; as pedidas pelo Claude não pegam o atalho e abrem o formulário", async () => {
      const c = await cliente();
      await dizerSim(c, AUTORIZAR, { ...ARGS, privado: false });
      const atalho = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "Oi!" });
      assert.equal(atalho.isError, undefined, textoDe(atalho));
      assert.equal(atalho.resultType, undefined, "sem formulário: a autorização vale");
      assert.deepEqual(mensagens()[0]!.message, { text: "Oi!", quick_replies: RAPIDAS_NA_META });
      const proprias = await chamar(c, "ig_responder_dm", { usuario_id: B, texto: "Oi!", respostas_rapidas: [{ titulo: "Outra" }] });
      assert.equal(proprias.resultType, "input_required", "respostas pedidas aqui não foram aprovadas: formulário");
      assert.equal(mensagens().length, 1);
    });

    it("recusa botões ou cartão junto, telefone/e-mail e respostas rápidas sem DM nem privado", async () => {
      const c = await cliente();
      const comBotoes = await chamar(c, AUTORIZAR, { ...ARGS, botoes: [BOTAO] });
      assert.equal(comBotoes.isError, true);
      assert.match(textoDe(comBotoes), /`respostas_rapidas` OU `botoes`, não os dois/);
      const telefone = await chamar(c, AUTORIZAR, { ...ARGS, respostas_rapidas: [{ titulo: "Zap", content_type: "user_phone_number" }] });
      assert.match(textoDe(telefone), /desligada no Instagram desde 05\/10\/2026/);
      const soComentarios = await chamar(c, AUTORIZAR, { dm: false, comentarios: true, privado: false, instrucoes: INSTRUCOES, respostas_rapidas: RAPIDAS });
      assert.equal(soComentarios.isError, true);
      assert.match(textoDe(soComentarios), /Resposta pública a comentário não aceita resposta rápida.* Ligue `dm` ou `privado` para usar respostas rápidas\. Nada foi liberado\./);
      assert.equal(soComentarios.resultType, undefined);
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });

    it("o item de comentário público da autorização recusa respostas rápidas; e item de DM com respostas próprias é recusado (valem as aprovadas)", async () => {
      const c = await cliente();
      await dizerSim(c, AUTORIZAR, { dm: true, comentarios: true, privado: false, instrucoes: INSTRUCOES, respostas_rapidas: RAPIDAS });
      const publica = await chamar(c, "ig_responder_comentarios_autorizado", { comentarios: [{ comentario_id: "c1", texto: "Valeu!", respostas_rapidas: RAPIDAS }] });
      assert.equal(publica.isError, true);
      assert.match(textoDe(publica), /Item 1 \(comentário c1\): Resposta pública a comentário não aceita resposta rápida/);
      const dm = await chamar(c, DMS, { itens: [{ usuario_id: A, texto: "Oi", respostas_rapidas: [{ titulo: "Outra" }] }] });
      assert.equal(dm.isError, true, "o item da autorização não traz as dele");
      assert.deepEqual(mensagens(), []);
    });

    it("o dono recusa o formulário: nada fica liberado, e sem formulário a autorização é Bloqueada", async () => {
      const c = await cliente();
      const aberto = await abrir(c, AUTORIZAR, ARGS);
      const r = await voltar(c, AUTORIZAR, ARGS, aberto, { confirmar: { action: "decline" } });
      assert.match(textoDe(r), /recusou o formulário\. Nada foi enviado/);
      const semFormulario = await cliente({ comFormulario: false });
      const bloqueada = await chamar(semFormulario, AUTORIZAR, ARGS);
      assert.match(textoDe(bloqueada), /^Bloqueado: ig_autorizar_respostas/);
      assert.equal(resultadoDe(await chamar(c, "ig_estado_da_autorizacao")).ativa, false);
      assert.deepEqual(escritas(), []);
    });

    it("uma autorização da 0.9 (arquivo sem o campo novo) continua valendo, como sem respostas rápidas", async () => {
      const c = await cliente();
      await dizerSim(c, AUTORIZAR, { dm: true, comentarios: false, instrucoes: INSTRUCOES, limite: 50, horas: 3 });
      const caminho = m.caminhoAutorizacao;
      const arquivo = JSON.parse(readFileSync(caminho, "utf8")) as Record<string, unknown>;
      delete arquivo.respostas_rapidas;
      const { writeFileSync } = await import("node:fs");
      writeFileSync(caminho, JSON.stringify(arquivo));
      const r = await chamar(c, DMS, { itens: [{ usuario_id: A, texto: "Oi!" }] });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens(), [{ recipient: { id: A }, message: { text: "Oi!" } }]);
    });
  });
});
