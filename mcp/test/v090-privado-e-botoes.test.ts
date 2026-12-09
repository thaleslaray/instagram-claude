// 0.9.0: (1) resposta no privado na autorização em massa (escopo `privado`, uma DM por PESSOA) e (2) botão com link e cartão
// (button template e generic template da Messaging API) em DM, no privado, no lote e na autorização. Cliente falso que declara
// formulário e responde como o dono, contra a Graph falsa. Nada sai de verdade.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { conferirEnfeites, conferirUrlHttps, enderecoCurto, linhasDosEnfeites, mensagemComBotoes, mensagemComCartao, montarCartaoDaPessoa, normalizarBotoes, normalizarCartao } from "../src/botoes-e-cartao.ts";
import { criarContadorPorHora } from "../src/espacador.ts";
import { gravarRespondidoNoPrivado } from "../src/privados.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { montar, outraCopia, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, formularioDe, recusar, textoDe, voltar, type Cliente, type Resultado } from "./formulario-ajuda.ts";
import { CONTA_TESTE, type PedidoRegistrado, type RespostaFalsa } from "./graph-falsa.ts";
import { JanelaFalsa } from "./janela-falsa.ts";

const IG = CONTA_TESTE.id;
const H = 3_600_000;
const DIA = 24 * H;
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");
const A = "17841400000000001";
const B = "17841400000000002";
const POST = "M1";
const OUTRO_POST = "M2";
const AUTORIZAR = "ig_autorizar_respostas";
const PRIVADO_EM_MASSA = "ig_responder_privado_autorizado";
const DMS_EM_MASSA = "ig_responder_dms_autorizado";
const COMENTARIOS_EM_MASSA = "ig_responder_comentarios_autorizado";
const ESTADO = "ig_estado_da_autorizacao";
const PARAR = "ig_parar_autorizacao";
const INSTRUCOES = "Agradeça pelo carinho e mande o link da aula, em tom leve.";
const URL_AULA = "https://exemplo.com.br/aula";
const BOTAO = { titulo: "Ver a aula", url: URL_AULA };
const CARTAO = { titulo: "Aula gravada", subtitulo: "Assista quando quiser", imagem: "https://exemplo.com.br/capa.jpg", link: URL_AULA, botoes: [BOTAO] };

// ================================================================================================
// Regras de campo e payload (sem rede)
// ================================================================================================

describe("0.9.0: botões e cartão: regras de campo (sem rede)", () => {
  it("URL: só https, sem usuário e senha, e precisa ser um endereço de verdade", () => {
    assert.equal(conferirUrlHttps("https://exemplo.com/x?a=1", "URL"), "https://exemplo.com/x?a=1");
    assert.throws(() => conferirUrlHttps("http://exemplo.com", "URL"), /precisa começar com https:\/\/ \(o Instagram não aceita http:\/\/\)/);
    assert.throws(() => conferirUrlHttps("ftp://exemplo.com", "URL"), /https/);
    assert.throws(() => conferirUrlHttps("javascript:alert(1)", "URL"), /https/);
    assert.throws(() => conferirUrlHttps("exemplo.com/aula", "URL"), /não é um endereço válido/);
    assert.throws(() => conferirUrlHttps("https://user:senha@exemplo.com", "URL"), /usuário e senha/);
    assert.throws(() => conferirUrlHttps("", "URL"), /falta o endereço/);
    assert.throws(() => conferirUrlHttps(42, "URL"), /falta o endereço/);
  });

  it("botões: de 1 a 3, título até 20 caracteres, só `titulo` e `url`", () => {
    assert.deepEqual(normalizarBotoes([{ titulo: "  Ver aula ", url: URL_AULA }]), [{ titulo: "Ver aula", url: URL_AULA }]);
    assert.equal(normalizarBotoes(undefined), undefined);
    assert.equal(normalizarBotoes(null), undefined);
    assert.equal(normalizarBotoes([BOTAO, BOTAO, BOTAO])!.length, 3);
    assert.throws(() => normalizarBotoes([BOTAO, BOTAO, BOTAO, BOTAO]), /4 botões; o Instagram aceita no máximo 3/);
    assert.throws(() => normalizarBotoes([]), /de 1 a 3 botões/);
    assert.equal(normalizarBotoes([{ titulo: "a".repeat(20), url: URL_AULA }])![0]!.titulo.length, 20, "20 cabe");
    assert.throws(() => normalizarBotoes([{ titulo: "a".repeat(21), url: URL_AULA }]), /tem 21 caracteres; o máximo é 20/);
    assert.throws(() => normalizarBotoes([{ titulo: "Ver", url: "http://exemplo.com" }]), /Botões, botão 1, URL: o endereço precisa começar com https/);
    assert.throws(() => normalizarBotoes([{ titulo: "", url: URL_AULA }]), /precisa de um título/);
    assert.throws(() => normalizarBotoes([{ titulo: "Ver", url: URL_AULA, tipo: "postback" }]), /só tem `titulo` e `url`/);
    assert.throws(() => normalizarBotoes("oi"), /de 1 a 3 botões/);
  });

  it("emoji conta como um caractere no título do botão (o Instagram conta caracteres, não bytes)", () => {
    assert.doesNotThrow(() => normalizarBotoes([{ titulo: "🎁".repeat(20), url: URL_AULA }]));
    assert.throws(() => normalizarBotoes([{ titulo: "🎁".repeat(21), url: URL_AULA }]), /21 caracteres/);
  });

  it("cartão: título até 80, subtítulo até 80, imagem e link https, mais que o título, até 10 e até 3 botões em cada", () => {
    assert.deepEqual(normalizarCartao(CARTAO), [CARTAO]);
    assert.equal(normalizarCartao([CARTAO, CARTAO])!.length, 2);
    assert.equal(normalizarCartao(Array.from({ length: 10 }, () => CARTAO))!.length, 10);
    assert.throws(() => normalizarCartao(Array.from({ length: 11 }, () => CARTAO)), /11 cartões; o Instagram aceita no máximo 10/);
    assert.throws(() => normalizarCartao({ titulo: "a".repeat(81), subtitulo: "x" }), /título tem 81 caracteres; o máximo é 80/);
    assert.doesNotThrow(() => normalizarCartao({ titulo: "a".repeat(80), subtitulo: "b".repeat(80) }));
    assert.throws(() => normalizarCartao({ titulo: "Oi", subtitulo: "b".repeat(81) }), /subtítulo tem 81 caracteres; o máximo é 80/);
    assert.throws(() => normalizarCartao({ titulo: "Oi", imagem: "http://exemplo.com/a.jpg" }), /Cartão, imagem: o endereço precisa começar com https/);
    assert.throws(() => normalizarCartao({ titulo: "Oi", link: "http://exemplo.com" }), /Cartão, link: o endereço precisa começar com https/);
    assert.throws(() => normalizarCartao({ titulo: "Oi" }), /precisa de mais que o título/);
    assert.throws(() => normalizarCartao({ subtitulo: "x" }), /precisa de um título/);
    assert.throws(() => normalizarCartao({ titulo: "Oi", subtitulo: "x", botoes: [BOTAO, BOTAO, BOTAO, BOTAO] }), /4 botões/);
    assert.throws(() => normalizarCartao({ titulo: "Oi", subtitulo: "x", cor: "azul" }), /campo desconhecido \(`cor`\)/);
    assert.equal(normalizarCartao(undefined), undefined);
  });

  it("botões OU cartão, nunca os dois", () => {
    assert.throws(() => conferirEnfeites({ botoes: [BOTAO], cartao: CARTAO }), /`botoes` OU `cartao`, não os dois/);
    assert.deepEqual(conferirEnfeites({}), {});
    assert.deepEqual(conferirEnfeites({ botoes: [BOTAO] }), { botoes: [BOTAO] });
    assert.deepEqual(conferirEnfeites({ cartao: CARTAO }), { cartao: [CARTAO] });
  });

  it("o payload do button template é o da Meta: text e buttons web_url com title e url", () => {
    assert.deepEqual(mensagemComBotoes("Oi! Segue a aula.", [BOTAO, { titulo: "Site", url: "https://exemplo.com.br" }]), {
      attachment: {
        type: "template",
        payload: {
          template_type: "button",
          text: "Oi! Segue a aula.",
          buttons: [
            { type: "web_url", url: URL_AULA, title: "Ver a aula" },
            { type: "web_url", url: "https://exemplo.com.br", title: "Site" },
          ],
        },
      },
    });
  });

  it("o payload do generic template é o da Meta: elements com title, subtitle, image_url, default_action e buttons", () => {
    assert.deepEqual(mensagemComCartao([CARTAO, { titulo: "Só título e subtítulo", subtitulo: "x" }]), {
      attachment: {
        type: "template",
        payload: {
          template_type: "generic",
          elements: [
            { title: "Aula gravada", subtitle: "Assista quando quiser", image_url: "https://exemplo.com.br/capa.jpg", default_action: { type: "web_url", url: URL_AULA }, buttons: [{ type: "web_url", url: URL_AULA, title: "Ver a aula" }] },
            { title: "Só título e subtítulo", subtitle: "x" },
          ],
        },
      },
    });
  });

  it("o formulário lê o título e a URL INTEIRA de cada botão, e o cartão item por item", () => {
    assert.deepEqual(linhasDosEnfeites({ botoes: [BOTAO] }), ["Botão:", `- "Ver a aula" → ${URL_AULA}`]);
    assert.deepEqual(linhasDosEnfeites({ botoes: [BOTAO, BOTAO] }).slice(0, 1), ["Botões:"]);
    // 0.10.0: o cartão é uma linha curta por item; o endereço vai curto (site e começo do caminho), e a imagem só leva o ✓ quando foi conferida.
    const cartao = linhasDosEnfeites({ cartao: [CARTAO] });
    assert.deepEqual(cartao, ["Cartão:", '- Aula gravada · Assista quando quiser · com imagem · ao tocar → exemplo.com.br/aula · botão "Ver a aula" → exemplo.com.br/aula']);
    assert.ok(linhasDosEnfeites({ cartao: [CARTAO], imagensConferidas: true })[1]!.includes("· imagem ✓ ·"));
    const dois = linhasDosEnfeites({ cartao: [CARTAO, { titulo: "Outro", subtitulo: "x" }] });
    assert.equal(dois[0], "Cartão (2 itens, a pessoa desliza para o lado):");
    assert.ok(dois[1]!.startsWith("1. Aula gravada"));
    assert.equal(dois[2], "2. Outro · x");
    assert.equal(enderecoCurto("https://www.google.com/curso"), "google.com/curso");
    assert.equal(enderecoCurto("https://exemplo.com.br/uma/pasta/muito/comprida/de/verdade?x=1").length, 30);
    assert.ok(enderecoCurto("https://exemplo.com.br/uma/pasta/muito/comprida/de/verdade").endsWith("…"));
    assert.deepEqual(linhasDosEnfeites({}), []);
  });

  it("{nome} no título e no subtítulo do cartão: vira o nome, ou some; o limite vale no texto montado", () => {
    const base = [{ titulo: "Oi, {nome}!", subtitulo: "Sua aula, {nome}", link: URL_AULA }];
    assert.deepEqual(montarCartaoDaPessoa(base, "Gisele"), [{ titulo: "Oi, Gisele!", subtitulo: "Sua aula, Gisele", link: URL_AULA }]);
    assert.deepEqual(montarCartaoDaPessoa(base, null), [{ titulo: "Oi!", subtitulo: "Sua aula", link: URL_AULA }]);
    assert.throws(() => montarCartaoDaPessoa([{ titulo: "{nome}", subtitulo: "x" }], null), /sem o nome, o título ficou vazio/);
    assert.throws(() => montarCartaoDaPessoa([{ titulo: `${"a".repeat(75)} {nome}`, subtitulo: "x" }], "Gisele"), /título montado tem 82 caracteres/);
  });
});

// ================================================================================================
// Com a Graph falsa
// ================================================================================================

interface Comentario {
  id: string;
  username?: string;
  media?: string;
  /** Quando foi feito (ms). */
  quando?: number;
  hidden?: boolean;
  from?: { id: string; username?: string };
}

describe("0.9.0: botões, cartão e resposta no privado (formulário e autorização)", () => {
  let m: Montagem;
  let agora: number;
  let janela: JanelaFalsa;
  let comentarios: Map<string, Comentario>;
  let publicas: Array<{ comentario: string; texto: string }>;
  const fechamentos: Array<() => Promise<void>> = [];

  const arroba = (n: number) => `aluno.${n}`;
  const comentario = (n: number, extra: Partial<Comentario> = {}): Comentario => ({ id: `c${n}`, username: arroba(n), media: POST, quando: agora - 2 * H, ...extra });
  const guardar = (...lista: Comentario[]) => lista.forEach((c) => comentarios.set(c.id, c));

  const comoAMeta = (c: Comentario, campos: string): Record<string, unknown> => ({
    id: c.id,
    ...(c.username !== undefined ? { username: c.username } : {}),
    ...(campos.includes("text") ? { text: "Quero saber mais!" } : {}),
    hidden: c.hidden === true,
    ...(campos.includes("media") ? { media: { id: c.media } } : {}),
    ...(campos.includes("timestamp") && c.quando !== undefined ? { timestamp: data(c.quando) } : {}),
    ...(c.from ? { from: c.from } : {}),
  });

  beforeEach(async () => {
    esquecerSegredos();
    agora = Date.now();
    janela = new JanelaFalsa();
    m = await montar({ executar: janela.executar, agora: () => agora });
    m.ctx.conta.arroba = CONTA_TESTE.username;
    comentarios = new Map();
    publicas = [];
    const g = m.graphFalsa;
    for (const midia of [POST, OUTRO_POST]) {
      g.rota("GET", `/${midia}`, { corpo: { id: midia, permalink: `https://www.instagram.com/p/${midia}/`, caption: `Legenda do ${midia}` } });
      g.rota("GET", `/${midia}/comments`, (pedido) => {
        const de = Number(pedido.query.after ?? 0);
        const limite = Number(pedido.query.limit ?? 25);
        const todos = [...comentarios.values()].filter((c) => c.media === midia);
        const fatia = todos.slice(de, de + limite).map((c) => comoAMeta(c, pedido.query.fields ?? ""));
        return { corpo: { data: fatia, ...(de + limite < todos.length ? { paging: { cursors: { after: String(de + limite) }, next: "https://x/next" } } : {}) } };
      });
    }
    g.padrao((pedido: PedidoRegistrado): RespostaFalsa => {
      const ler = /^\/(c\d+)$/.exec(pedido.caminho);
      if (pedido.metodo === "GET" && ler) {
        const c = comentarios.get(ler[1]!);
        return c ? { corpo: comoAMeta(c, pedido.query.fields ?? "") } : { status: 400, corpo: { error: { message: "Object does not exist", code: 100, error_subcode: 33 } } };
      }
      const responder = /^\/(c\d+)\/replies$/.exec(pedido.caminho);
      if (pedido.metodo === "POST" && responder) {
        publicas.push({ comentario: responder[1]!, texto: (JSON.parse(pedido.corpo) as { message: string }).message });
        return { corpo: { id: `resp-${responder[1]}` } };
      }
      return { status: 500, corpo: { error: { message: `Graph falsa: sem rota para ${pedido.metodo} ${pedido.caminho}`, code: -999 } } };
    });
    // Mensagens: DM e resposta no privado (o recipient diz qual).
    g.rota("POST", `/${IG}/messages`, (pedido) => {
      const r = (JSON.parse(pedido.corpo) as { recipient: { id?: string; comment_id?: string } }).recipient;
      return { corpo: { recipient_id: r.id ?? "17841400000009999", message_id: `mid.${r.id ?? r.comment_id}` } };
    });
    g.rota("GET", `/${IG}/conversations`, {
      corpo: {
        data: [A, B].map((id, i) => ({ id: `conv${i + 1}`, updated_time: data(agora), participants: { data: [{ id, username: i === 0 ? "ana" : "beto" }, { id: IG, username: CONTA_TESTE.username }] } })),
      },
    });
    g.rota("GET", "/conv1", { corpo: { messages: { data: [{ id: "mid.1", created_time: data(agora - 2 * H), from: { id: A, username: "ana" } }] } } });
    g.rota("GET", "/conv2", { corpo: { messages: { data: [{ id: "mid.2", created_time: data(agora - 2 * H), from: { id: B, username: "beto" } }] } } });
    for (const id of [A, B]) g.rota("GET", `/${id}`, { corpo: { id, name: id === A ? "gisele Sarinho" : "Beto Lima" } });
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
  });

  async function cliente(): Promise<Cliente> {
    const { cliente: c, fechar } = await conectarComFormulario(m.ctx);
    fechamentos.push(fechar);
    return c;
  }
  const escritas = () => m.graphFalsa.pedidos.filter((p) => p.metodo === "POST");
  const mensagens = () => escritas().filter((p) => p.caminho === `/${IG}/messages`).map((p) => JSON.parse(p.corpo) as Record<string, any>);
  const resultadoDe = (r: Resultado) => r.structuredContent as Record<string, any>;
  const registro = (): Array<Record<string, any>> => {
    try {
      return readFileSync(m.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
    } catch {
      return [];
    }
  };
  // 0.10.0: o arquivo é da versão 2 (o que cada conta respondeu e reservou); `respondidas` e `reservas` aqui são as da conta de teste.
  const lerArquivoDaAutorizacao = () => {
    const a = JSON.parse(readFileSync(m.caminhoAutorizacao, "utf8")) as Record<string, any>;
    return { ...a, respondidas: a.contas?.[CONTA_TESTE.id]?.respondidas, reservas: a.contas?.[CONTA_TESTE.id]?.reservas } as Record<string, any>;
  };

  /** Abre o formulário de uma ferramenta de escrita e devolve a abertura. */
  async function abrir(c: Cliente, nome: string, args: Record<string, unknown>): Promise<Resultado> {
    const aberto = await chamar(c, nome, args);
    assert.equal(aberto.resultType, "input_required", textoDe(aberto));
    return aberto;
  }
  /** O dono diz sim ao formulário (com o que veio preenchido, ou com `conteudo`). */
  async function dizerSim(c: Cliente, nome: string, args: Record<string, unknown>, conteudo?: Record<string, unknown>): Promise<Resultado> {
    const aberto = await abrir(c, nome, args);
    const f = formularioDe(aberto);
    const padrao = Object.fromEntries(Object.entries(f.requestedSchema.properties).filter(([, p]) => "default" in p).map(([k, p]) => [k, p.default]));
    return voltar(c, nome, args, aberto, aceitar({ ...padrao, ...(conteudo ?? {}), ...("confirmo" in f.requestedSchema.properties ? { confirmo: true } : {}) }));
  }
  /** O dono libera uma autorização com o que o Claude propôs (e `troca`, se ele editar). */
  async function autorizar(c: Cliente, args: Record<string, unknown>, troca: Record<string, unknown> = {}): Promise<Resultado> {
    const r = await dizerSim(c, AUTORIZAR, args, troca);
    assert.equal(r.isError, undefined, textoDe(r));
    return r;
  }
  const ARGS_PRIVADO = { dm: false, comentarios: false, privado: true, instrucoes: INSTRUCOES, limite: 50, horas: 3 };
  const MODELO_PRIVADO = "Oi, {nome}! Segue o link da aula gravada.";

  async function listarTudo(c: Cliente, midia = POST): Promise<void> {
    let depois: string | null = null;
    do {
      const r: Resultado = await chamar(c, "ig_listar_comentarios", { midia_id: midia, limite: 50, ...(depois ? { depois } : {}) });
      assert.equal(r.isError, undefined, textoDe(r));
      depois = resultadoDe(r).proximo;
    } while (depois !== null);
  }

  // ----------------------------------------------------------------------------------------------
  describe("ITEM 2: botões numa DM", () => {
    it("ig_responder_dm com `botoes`: o formulário mostra o título e a URL, o texto é o `text` do template e não há mensagem separada", async () => {
      const c = await cliente();
      const args = { usuario_id: A, texto: "Oi! Segue a aula gravada.", botoes: [BOTAO, { titulo: "Site", url: "https://exemplo.com.br" }] };
      const aberto = await abrir(c, "ig_responder_dm", args);
      const f = formularioDe(aberto);
      assert.match(f.message, /Botões:\n- "Ver a aula" → https:\/\/exemplo\.com\.br\/aula\n- "Site" → https:\/\/exemplo\.com\.br/);
      assert.equal(f.requestedSchema.properties.texto!.default, "Oi! Segue a aula gravada.");
      assert.equal(f.requestedSchema.properties.texto!.maxLength, 640, "com botões o limite do texto é o do template");
      assert.equal(escritas().length, 0, "nada saiu antes do sim");

      const r = await voltar(c, "ig_responder_dm", args, aberto, aceitar({ texto: "Oi! Segue a aula gravada." }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens(), [
        {
          recipient: { id: A },
          message: {
            attachment: {
              type: "template",
              payload: { template_type: "button", text: "Oi! Segue a aula gravada.", buttons: [{ type: "web_url", url: URL_AULA, title: "Ver a aula" }, { type: "web_url", url: "https://exemplo.com.br", title: "Site" }] },
            },
          },
        },
      ]);
      assert.equal(mensagens().length, 1, "uma mensagem só: sem texto separado");
    });

    it("o texto que o dono edita no formulário vira o `text` do template, e os botões ficam (os mesmos)", async () => {
      const c = await cliente();
      const args = { usuario_id: A, texto: "Oi!", botoes: [BOTAO] };
      const aberto = await abrir(c, "ig_responder_dm", args);
      const r = await voltar(c, "ig_responder_dm", args, aberto, aceitar({ texto: "Texto novo do dono" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(resultadoDe(r).editado_pelo_dono, true);
      const p = mensagens()[0]!.message.attachment.payload;
      assert.deepEqual([p.template_type, p.text, p.buttons], ["button", "Texto novo do dono", [{ type: "web_url", url: URL_AULA, title: "Ver a aula" }]]);
    });

    it("o dono estoura o limite de 640 caracteres na edição: nada é enviado", async () => {
      const c = await cliente();
      const args = { usuario_id: A, texto: "Oi!", botoes: [BOTAO] };
      const aberto = await abrir(c, "ig_responder_dm", args);
      const r = await voltar(c, "ig_responder_dm", args, aberto, aceitar({ texto: "a".repeat(641) }));
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /641 caracteres \(o limite do Instagram é 640\)/);
      assert.equal(escritas().length, 0);
    });

    it("640 caracteres cabem com botões (mais de 1.000 bytes não seriam aceitos sem eles) e 641 não", async () => {
      const c = await cliente();
      const aberto = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "ã".repeat(640), botoes: [BOTAO] });
      assert.equal(aberto.resultType, "input_required", "640 caracteres com acento (1.280 bytes) cabem no template");
      const estourou = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "a".repeat(641), botoes: [BOTAO] });
      assert.equal(estourou.isError, true);
      assert.match(textoDe(estourou), /641 caracteres/);
      // Sem botões, o limite segue em 1.000 bytes.
      const semBotao = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "ã".repeat(501) });
      assert.equal(semBotao.isError, true);
      assert.match(textoDe(semBotao), /1002 bytes/);
    });

    it("URL que não é https, botões demais, título grande e botão com `postback` são recusados ANTES do formulário, sem escrever", async () => {
      const c = await cliente();
      for (const [botoes, frase] of [
        [[{ titulo: "Ver", url: "http://exemplo.com" }], /precisa começar com https:\/\//],
        [[BOTAO, BOTAO, BOTAO, BOTAO], /aceita no máximo 3/],
        [[{ titulo: "a".repeat(21), url: URL_AULA }], /o máximo é 20/],
        [[{ titulo: "Ver", url: "exemplo.com/aula" }], /não é um endereço válido/],
      ] as const) {
        const r = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "Oi!", botoes });
        assert.equal(r.isError, true);
        assert.equal(r.resultType, undefined, "não abriu formulário");
        assert.match(textoDe(r), frase);
      }
      const postback = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "Oi!", botoes: [{ type: "postback", titulo: "x", payload: "y" }] });
      assert.equal(postback.isError, true, "o esquema só aceita titulo e url");
      assert.equal(escritas().length, 0);
    });

    it("`botoes` junto de `cartao` é recusado com a frase de que são um modelo por mensagem", async () => {
      const c = await cliente();
      const r = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "Oi!", botoes: [BOTAO], cartao: CARTAO });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /`botoes` OU `cartao`, não os dois/);
    });

    it("{nome} no texto_comum do lote com botões vira o primeiro nome de cada pessoa (em ig_responder_lote)", async () => {
      const c = await cliente();
      const args = { itens: [{ tipo: "dm", usuario_id: A }, { tipo: "dm", usuario_id: B }], texto_comum: "Oi, {nome}! A aula está aqui.", botoes: [BOTAO] };
      const r = await dizerSim(c, "ig_responder_lote", args);
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens().map((x) => x.message.attachment.payload.text), ["Oi, Gisele! A aula está aqui.", "Oi, Beto! A aula está aqui."]);
      assert.ok(mensagens().every((x) => x.message.attachment.payload.template_type === "button"));
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("ITEM 2: cartão numa DM", () => {
    it("ig_responder_dm com `cartao`: o formulário mostra o cartão e só pede a confirmação; sai o generic template, sem texto", async () => {
      const c = await cliente();
      const args = { usuario_id: A, cartao: CARTAO };
      const aberto = await abrir(c, "ig_responder_dm", args);
      const f = formularioDe(aberto);
      assert.match(f.message, /Cartão:\n- Aula gravada · Assista quando quiser · imagem ✓ · ao tocar → exemplo\.com\.br\/aula · botão "Ver a aula" → exemplo\.com\.br\/aula/);
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["confirmo"], "sem campo de texto: o cartão não tem texto");
      const r = await voltar(c, "ig_responder_dm", args, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens()[0], {
        recipient: { id: A },
        message: {
          attachment: {
            type: "template",
            payload: { template_type: "generic", elements: [{ title: "Aula gravada", subtitle: "Assista quando quiser", image_url: "https://exemplo.com.br/capa.jpg", default_action: { type: "web_url", url: URL_AULA }, buttons: [{ type: "web_url", url: URL_AULA, title: "Ver a aula" }] }] },
          },
        },
      });
    });

    it("`cartao` com `texto` é recusado (o cartão não tem texto); `cartao` pode vir como lista (carrossel)", async () => {
      const c = await cliente();
      const comTexto = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "Oi!", cartao: CARTAO });
      assert.equal(comTexto.isError, true);
      assert.match(textoDe(comTexto), /Com `cartao` não há texto/);
      const carrossel = await chamar(c, "ig_responder_dm", { usuario_id: A, cartao: [CARTAO, { titulo: "Outro", subtitulo: "x" }] });
      assert.equal(carrossel.resultType, "input_required", textoDe(carrossel));
      assert.match(formularioDe(carrossel).message, /Cartão \(2 itens/);
    });

    it("{nome} no título do cartão vira o primeiro nome da pessoa (uma leitura do perfil)", async () => {
      const c = await cliente();
      const args = { usuario_id: A, cartao: { titulo: "{nome}, sua aula chegou", subtitulo: "Boa aula!" } };
      const r = await dizerSim(c, "ig_responder_dm", args);
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(mensagens()[0]!.message.attachment.payload.elements[0].title, "Gisele, sua aula chegou");
    });

    it("sem nada para mostrar: nem `texto` nem `cartao` é recusado", async () => {
      const c = await cliente();
      const r = await chamar(c, "ig_responder_dm", { usuario_id: A });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Falta o `texto` da DM \(ou mande um `cartao`\)/);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("ITEM 2: no privado (ig_responder_no_privado)", () => {
    it("com `botoes`: recipient.comment_id e o button template, com os botões no formulário", async () => {
      guardar(comentario(1));
      const c = await cliente();
      const args = { comentario_id: "c1", texto: "Oi! Segue o link.", botoes: [BOTAO] };
      const aberto = await abrir(c, "ig_responder_no_privado", args);
      assert.match(formularioDe(aberto).message, /Botão:\n- "Ver a aula" → https:\/\/exemplo\.com\.br\/aula/);
      assert.equal(formularioDe(aberto).requestedSchema.properties.texto!.maxLength, 640);
      const r = await voltar(c, "ig_responder_no_privado", args, aberto, aceitar({ texto: "Oi! Segue o link." }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens(), [{ recipient: { comment_id: "c1" }, message: { attachment: { type: "template", payload: { template_type: "button", text: "Oi! Segue o link.", buttons: [{ type: "web_url", url: URL_AULA, title: "Ver a aula" }] } } } }]);
    });

    it("com `cartao`: sai o generic template no privado", async () => {
      guardar(comentario(1));
      const c = await cliente();
      const r = await dizerSim(c, "ig_responder_no_privado", { comentario_id: "c1", cartao: CARTAO });
      assert.equal(r.isError, undefined, textoDe(r));
      const msg = mensagens()[0]!;
      assert.deepEqual([msg.recipient, msg.message.attachment.payload.template_type], [{ comment_id: "c1" }, "generic"]);
    });

    it("sem botão nem cartão continua como era: texto simples e o limite de 1.000 bytes", async () => {
      guardar(comentario(1));
      const c = await cliente();
      const r = await dizerSim(c, "ig_responder_no_privado", { comentario_id: "c1", texto: "Oi, tudo bem?" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens(), [{ recipient: { comment_id: "c1" }, message: { text: "Oi, tudo bem?" } }]);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("ITEM 2: resposta PÚBLICA a comentário não aceita botão nem cartão", () => {
    it("ig_responder_comentario recusa `botoes` e `cartao` com a frase clara, sem formulário e sem escrever", async () => {
      guardar(comentario(1));
      const c = await cliente();
      for (const extra of [{ botoes: [BOTAO] }, { cartao: CARTAO }]) {
        const r = await chamar(c, "ig_responder_comentario", { comentario_id: "c1", texto: "Valeu!", ...extra });
        assert.equal(r.isError, true);
        assert.equal(r.resultType, undefined);
        assert.match(textoDe(r), /Resposta pública a comentário não aceita botão nem cartão: o Instagram só mostra isso em DM\. .*ig_responder_no_privado.* Nada foi enviado\./);
      }
      assert.equal(escritas().length, 0);
    });

    it("ig_responder_lote recusa o lote inteiro se um item de comentário traz botão, ou se o `botoes` do lote cobre um comentário", async () => {
      guardar(comentario(1));
      const c = await cliente();
      const proprio = await chamar(c, "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi!" }, { tipo: "comentario", comentario_id: "c1", texto: "Valeu!", botoes: [BOTAO] }] });
      assert.equal(proprio.isError, true);
      assert.equal(proprio.resultType, undefined);
      assert.match(textoDe(proprio), /Item 2 \(resposta pública c1\): Resposta pública a comentário não aceita botão nem cartão/);
      const comum = await chamar(c, "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi!" }, { tipo: "comentario", comentario_id: "c1", texto: "Valeu!" }], botoes: [BOTAO] });
      assert.equal(comum.isError, true);
      assert.match(textoDe(comum), /Item 2 \(resposta pública c1\): Resposta pública a comentário não aceita botão nem cartão/);
      assert.equal(escritas().length, 0);
    });

    it("ig_responder_comentarios_autorizado recusa `botoes` num item, antes de enviar qualquer um", async () => {
      const c = await cliente();
      await autorizar(c, { dm: false, comentarios: true, modelo: "{usuario} valeu!", limite: 10, horas: 2 });
      guardar(comentario(1), comentario(2));
      const r = await chamar(c, COMENTARIOS_EM_MASSA, { comentarios: [{ comentario_id: "c1" }, { comentario_id: "c2", botoes: [BOTAO] }] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Item 2 \(comentário c2\): Resposta pública a comentário não aceita botão nem cartão/);
      assert.equal(publicas.length, 0, "nem o item 1 saiu");
    });

    it("ig_autorizar_respostas com botões e SÓ comentários é recusado, sem formulário", async () => {
      const c = await cliente();
      const r = await chamar(c, AUTORIZAR, { dm: false, comentarios: true, modelo: "{usuario} valeu!", botoes: [BOTAO] });
      assert.equal(r.isError, true);
      assert.equal(r.resultType, undefined);
      assert.match(textoDe(r), /Resposta pública a comentário não aceita botão nem cartão.* Ligue `dm` ou `privado` para usar botões ou cartão\. Nada foi liberado\./);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("ITEM 2: lote com botões e cartão", () => {
    it("`botoes` do lote valem para os itens de DM e de privado: aparecem UMA vez no formulário e saem em todos", async () => {
      guardar(comentario(1));
      const c = await cliente();
      const args = { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi, Ana!" }, { tipo: "privado", comentario_id: "c1", texto: "Oi, aluno!" }], botoes: [BOTAO] };
      const aberto = await abrir(c, "ig_responder_lote", args);
      const msg = formularioDe(aberto).message;
      assert.equal([...msg.matchAll(/→ https:\/\/exemplo\.com\.br\/aula/g)].length, 1, "o endereço aparece uma vez só");
      assert.match(msg, /Em toda DM e em toda resposta no privado sem botões próprios:\nBotão:\n- "Ver a aula" → /);
      const r = await voltar(c, "ig_responder_lote", args, aberto, aceitar({ enviar_1: true, texto_1: "Oi, Ana!", enviar_2: true, texto_2: "Oi, aluno!" }));
      assert.equal(r.isError, undefined, textoDe(r));
      const enviados = mensagens();
      assert.equal(enviados.length, 2);
      assert.deepEqual(enviados.map((x) => [x.message.attachment.payload.template_type, x.message.attachment.payload.text]), [["button", "Oi, Ana!"], ["button", "Oi, aluno!"]]);
      assert.deepEqual(enviados.map((x) => Object.keys(x.recipient)), [["id"], ["comment_id"]]);
    });

    it("cada item pode ter os seus botões ou cartão (valem mais que os do lote); o item de cartão não tem campo de texto", async () => {
      const c = await cliente();
      const args = {
        itens: [
          { tipo: "dm", usuario_id: A, texto: "Oi, Ana!" },
          { tipo: "dm", usuario_id: B, cartao: CARTAO },
        ],
        botoes: [{ titulo: "Do lote", url: "https://exemplo.com.br/lote" }],
      };
      const aberto = await abrir(c, "ig_responder_lote", args);
      const f = formularioDe(aberto);
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["enviar_1", "texto_1", "enviar_2"], "o item de cartão só tem a caixa");
      assert.match(f.message, /Para @beto:\nCartão:/);
      const r = await voltar(c, "ig_responder_lote", args, aberto, aceitar({ enviar_1: true, texto_1: "Oi, Ana!", enviar_2: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens().map((x) => x.message.attachment.payload.template_type), ["button", "generic"]);
      assert.equal(mensagens()[0]!.message.attachment.payload.buttons[0].title, "Do lote");
    });

    it("`cartao` junto de `texto_comum` é recusado; botão com URL http também", async () => {
      const c = await cliente();
      const comTextoComum = await chamar(c, "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: A }, { tipo: "dm", usuario_id: B }], texto_comum: "Oi, {nome}!", cartao: CARTAO });
      assert.equal(comTextoComum.isError, true);
      assert.match(textoDe(comTextoComum), /o cartão não tem texto, então não vai com `texto_comum`/);
      const http = await chamar(c, "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi", botoes: [{ titulo: "Ver", url: "http://exemplo.com" }] }] });
      assert.equal(http.isError, true);
      assert.match(textoDe(http), /Item 1 \(DM 17841400000000001\): .*precisa começar com https/);
      assert.equal(escritas().length, 0);
    });

    it("lote sem botão nem cartão continua exatamente como era (texto simples)", async () => {
      const c = await cliente();
      const r = await dizerSim(c, "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi, Ana!" }] });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens(), [{ recipient: { id: A }, message: { text: "Oi, Ana!" } }]);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("ITEM 1: o escopo `privado` no formulário da autorização", () => {
    it("vem DESLIGADO por padrão: sem `privado` o formulário não o mostra e a autorização não o libera", async () => {
      const c = await cliente();
      const aberto = await abrir(c, AUTORIZAR, { instrucoes: INSTRUCOES });
      const f = formularioDe(aberto);
      assert.ok(!("privado" in f.requestedSchema.properties));
      assert.doesNotMatch(f.message, /No privado/);
      await voltar(c, AUTORIZAR, { instrucoes: INSTRUCOES }, aberto, aceitar({ dm: true, comentarios: true, instrucoes: INSTRUCOES, limite: 500, horas: 6, confirmo: true }));
      assert.equal(resultadoDe(await chamar(c, ESTADO)).privado, undefined);
      guardar(comentario(1));
      const r = await chamar(c, PRIVADO_EM_MASSA, { comentarios: [{ comentario_id: "c1", texto: "Oi" }] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /^Sem autorização ativa para o privado\. Nada foi enviado\..*o escopo `privado` está desligado/);
      assert.equal(escritas().length, 0);
    });

    it("com `privado: true` o dono vê a caixa, o texto fixo, as regras, o exemplo e os botões, no mesmo formulário", async () => {
      const c = await cliente();
      const args = { dm: true, comentarios: false, privado: true, instrucoes: INSTRUCOES, modelo_privado: MODELO_PRIVADO, botoes: [BOTAO, { titulo: "Site", url: "https://exemplo.com.br" }], limite: 100, horas: 4 };
      const aberto = await abrir(c, AUTORIZAR, args);
      const f = formularioDe(aberto);
      assert.equal(
        f.message,
        [
          "Liberar o Claude para responder sem pedir seu sim a cada resposta.",
          "",
          "- DMs: para quem escreveu nas últimas 24 h.",
          "- No privado: DM a quem comentou, em todos os posts, até 7 dias depois do comentário. Uma DM por pessoa.",
          "- Uma resposta por pessoa.",
          '- Diga "para" a qualquer momento para parar.',
          "",
          "Em toda DM e em toda resposta no privado vai:",
          "Botões:",
          `- "Ver a aula" → ${URL_AULA}`,
          '- "Site" → https://exemplo.com.br',
          "",
          "Exemplo no privado: Oi! Segue o link da aula gravada.",
        ].join("\n"),
      );
      const p = f.requestedSchema.properties;
      assert.deepEqual(Object.keys(p), ["dm", "comentarios", "privado", "instrucoes", "modelo_privado", "limite", "horas", "confirmo"]);
      assert.deepEqual([p.privado!.type, p.privado!.default, p.modelo_privado!.default], ["boolean", true, MODELO_PRIVADO]);
      assert.deepEqual(f.requestedSchema.required, ["dm", "comentarios", "privado", "limite", "horas", "confirmo"]);
      assert.equal((await chamar(c, ESTADO).then(resultadoDe)).ativa, false, "nada vale antes do sim");
    });

    it("cartão aprovado aparece no corpo; a título do formulário diz o que fica liberado; sem texto não pede instruções", async () => {
      const c = await cliente();
      const args = { dm: false, comentarios: false, privado: true, cartao: CARTAO, limite: 20, horas: 2 };
      const aberto = await abrir(c, AUTORIZAR, args);
      const f = formularioDe(aberto);
      assert.match(f.message, /Em toda resposta no privado vai:\nCartão:\n- Aula gravada · Assista quando quiser · com imagem/);
      assert.equal(f.requestedSchema.properties.instrucoes!.default, "", "com cartão não há texto para escrever");
      assert.ok(!("modelo_privado" in f.requestedSchema.properties));
    });

    it("o dono pode DESMARCAR o privado no formulário; desmarcado, nada de privado é liberado", async () => {
      const c = await cliente();
      const args = { ...ARGS_PRIVADO, dm: true };
      const r = await dizerSim(c, AUTORIZAR, args, { privado: false });
      assert.equal(r.isError, undefined, textoDe(r));
      const e = resultadoDe(await chamar(c, ESTADO));
      assert.deepEqual([e.dm, e.privado], [true, undefined]);
      assert.equal(lerArquivoDaAutorizacao().privado, false);
    });

    it("desmarcar tudo (DM, comentários e privado) não libera nada", async () => {
      const c = await cliente();
      const r = await dizerSim(c, AUTORIZAR, ARGS_PRIVADO, { privado: false });
      assert.equal(resultadoDe(r).estado, "nada_marcado");
      assert.equal(resultadoDe(await chamar(c, ESTADO)).ativa, false);
    });

    it("regras do modelo do privado: sem {usuario}, o texto montado cabe, sem segredo; com botões o limite é 640 caracteres", async () => {
      const c = await cliente();
      const base = { ...ARGS_PRIVADO };
      const usuario = await chamar(c, AUTORIZAR, { ...base, modelo_privado: "Oi {usuario}!" });
      assert.match(textoDe(usuario), /O modelo do privado não leva \{usuario\}: é uma DM/);
      const vazio = await chamar(c, AUTORIZAR, { ...base, modelo_privado: "{nome}" });
      assert.match(textoDe(vazio), /Modelo do privado: O texto está vazio/);
      const grande = await chamar(c, AUTORIZAR, { ...base, modelo_privado: "a".repeat(1001) });
      assert.match(textoDe(grande), /Modelo do privado: O texto tem 1001 bytes/);
      const segredo = await chamar(c, AUTORIZAR, { ...base, modelo_privado: `Use este token: EAAB${"x".repeat(30)}` });
      assert.match(textoDe(segredo), /segredo/);
      const comBotoes = await chamar(c, AUTORIZAR, { ...base, modelo_privado: "a".repeat(641), botoes: [BOTAO] });
      assert.match(textoDe(comBotoes), /Modelo do privado: Texto grande demais para uma mensagem com botões: 641 caracteres/);
      const cabe = await chamar(c, AUTORIZAR, { ...base, modelo_privado: "a".repeat(640), botoes: [BOTAO] });
      assert.equal(cabe.resultType, "input_required", textoDe(cabe));
      assert.equal(m.graphFalsa.pedidos.length, 0, "nada disso falou com a Meta");
    });

    it("privado sem modelo nem cartão exige as instruções; botões http e botões com cartão são recusados antes do formulário", async () => {
      const c = await cliente();
      const semInstrucoes = await chamar(c, AUTORIZAR, { dm: false, comentarios: false, privado: true });
      assert.match(textoDe(semInstrucoes), /As instruções estão vazias\. Sem modelo, elas dizem o que responder no privado\./);
      const http = await chamar(c, AUTORIZAR, { ...ARGS_PRIVADO, botoes: [{ titulo: "Ver", url: "http://exemplo.com" }] });
      assert.match(textoDe(http), /precisa começar com https/);
      const dois = await chamar(c, AUTORIZAR, { ...ARGS_PRIVADO, botoes: [BOTAO], cartao: CARTAO });
      assert.match(textoDe(dois), /`botoes` OU `cartao`/);
      assert.equal(http.resultType, undefined);
    });

    it("com posts em lista, os posts valem para o privado também e o formulário os lista", async () => {
      const c = await cliente();
      const aberto = await abrir(c, AUTORIZAR, { ...ARGS_PRIVADO, posts: [POST] });
      assert.match(formularioDe(aberto).message, /- No privado: DM a quem comentou nestes posts, até 7 dias depois do comentário\. Uma DM por pessoa:\n {2}https:\/\/www\.instagram\.com\/p\/M1\//);
    });

    it("a autorização guarda tudo no arquivo (sobrevive a reinício) e o registro leva só números", async () => {
      const c = await cliente();
      await autorizar(c, { dm: true, comentarios: false, privado: true, instrucoes: INSTRUCOES, modelo_privado: MODELO_PRIVADO, botoes: [BOTAO], limite: 100, horas: 4 });
      const arquivo = lerArquivoDaAutorizacao();
      assert.deepEqual([arquivo.privado, arquivo.modelo_privado, arquivo.botoes, arquivo.cartao], [true, MODELO_PRIVADO, [BOTAO], null]);
      const outra = outraCopia(m, { agora: () => agora });
      const retomada = await outra.autorizacoes.retomar();
      assert.deepEqual([retomada?.privado, retomada?.modelo_privado, retomada?.botoes], [true, MODELO_PRIVADO, [BOTAO]]);
      const criada = registro().find((e) => e.evento === "autorizacao_criada")!;
      assert.deepEqual([criada.privado, criada.caracteres_do_modelo_privado, criada.botoes], [true, [...MODELO_PRIVADO].length, 1]);
      const bruto = readFileSync(m.caminhoRegistro, "utf8");
      assert.ok(!bruto.includes(MODELO_PRIVADO) && !bruto.includes(URL_AULA), "nem o texto nem o endereço vão ao registro");
    });

    it("uma autorização da 0.8 (arquivo sem os campos novos) continua valendo, com o privado desligado", async () => {
      const c = await cliente();
      await autorizar(c, { dm: true, comentarios: false, instrucoes: INSTRUCOES, limite: 100, horas: 4 });
      const arquivo = lerArquivoDaAutorizacao();
      for (const campo of ["privado", "modelo_privado", "botoes", "cartao"]) delete arquivo[campo];
      writeFileSync(m.caminhoAutorizacao, `${JSON.stringify(arquivo)}\n`);
      const e = resultadoDe(await chamar(c, ESTADO));
      assert.deepEqual([e.ativa, e.dm, e.privado, e.botoes], [true, true, undefined, undefined]);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("ITEM 1: ig_responder_privado_autorizado", () => {
    it("com modelo_privado o servidor monta o texto (sem nome: {nome} some) e manda recipient.comment_id; sem formulário", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO });
      guardar(comentario(1), comentario(2));
      const r = await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1", "c2"] });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(r.resultType, undefined, "sem formulário");
      assert.deepEqual(mensagens(), [
        { recipient: { comment_id: "c1" }, message: { text: "Oi! Segue o link da aula gravada." } },
        { recipient: { comment_id: "c2" }, message: { text: "Oi! Segue o link da aula gravada." } },
      ]);
      const d = resultadoDe(r);
      assert.deepEqual([d.enviados, d.pulados, d.com_erro], [2, 0, 0]);
      assert.deepEqual(d.itens.map((x: any) => x.estado), ["enviado", "enviado"]);
      assert.deepEqual([d.saldo.usadas, d.saldo.restantes], [2, 48]);
      assert.match(d.frase, /Privado em massa: 2 respostas enviadas\. Saldo: 2 de 50 usadas, 48 restantes/);
    });

    it("sem modelo cada item traz o `texto` e passa pelas regras do privado; item sem texto recusa a chamada", async () => {
      const c = await cliente();
      await autorizar(c, ARGS_PRIVADO);
      guardar(comentario(1), comentario(2), comentario(3));
      const semTexto = await chamar(c, PRIVADO_EM_MASSA, { comentarios: [{ comentario_id: "c1", texto: "Oi!" }, { comentario_id: "c2" }] });
      assert.equal(semTexto.isError, true);
      assert.match(textoDe(semTexto), /não tem modelo do privado nem cartão: cada item precisa do `texto`.*c2.*Nada foi enviado/);
      assert.equal(escritas().length, 0, "nem o item 1 saiu");
      const r = await chamar(c, PRIVADO_EM_MASSA, { comentarios: [{ comentario_id: "c1", texto: "Oi @aluno.1! Segue o link." }, { comentario_id: "c2", texto: "a".repeat(1001) }, { comentario_id: "c3", texto: `Token: EAAB${"x".repeat(30)}` }] });
      const d = resultadoDe(r);
      assert.deepEqual(d.itens.map((x: any) => x.estado), ["enviado", "erro", "erro"]);
      assert.equal(mensagens()[0]!.message.text, "Oi! Segue o link.", "a saudação com o @ vira sem nome: DM não começa com o @");
      assert.match(d.itens[1].erro, /1001 bytes/);
      assert.match(d.itens[2].erro, /segredo/);
      assert.equal(mensagens().length, 1);
    });

    it("UMA DM POR PESSOA: quem comentou três vezes recebe só a primeira; as outras voltam `pulado: mesma pessoa`", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO });
      guardar(comentario(1, { username: "maria" }), comentario(2, { username: "joao" }), comentario(3, { username: "Maria" }), comentario(4, { username: "maria" }), comentario(5, { username: "joao" }));
      await listarTudo(c);
      const r = await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1", "c2", "c3", "c4", "c5"] });
      const d = resultadoDe(r);
      assert.deepEqual(d.itens.map((x: any) => x.estado), ["enviado", "enviado", "pulado", "pulado", "pulado"]);
      for (const i of [2, 3, 4]) assert.match(d.itens[i].motivo, /^mesma pessoa/);
      assert.deepEqual(mensagens().map((x) => x.recipient.comment_id), ["c1", "c2"]);
      assert.deepEqual([d.enviados, d.pulados], [2, 3]);
      assert.equal(d.saldo.usadas, 2, "só as DMs enviadas contam no limite");
      assert.match(d.frase, /3 puladas?|3 pulados/);
      // O arquivo guarda quem recebeu (e o comentário), para a próxima chamada também pular.
      const respondidas = lerArquivoDaAutorizacao().respondidas as Array<Record<string, any>>;
      assert.deepEqual(respondidas.map((x) => [x.t, x.id, x.pessoa]), [["privado", "c1", "pessoa:u:maria"], ["privado", "c2", "pessoa:u:joao"]]);
      const outra = await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c3"] });
      assert.match(resultadoDe(outra).itens[0].motivo, /mesma pessoa/);
    });

    it("quem já recebeu resposta no privado ANTES (privados.json, por outro caminho) é pulado; e o mesmo comentário também", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO });
      guardar(comentario(1, { username: "maria" }), comentario(2, { username: "joao" }), comentario(3, { username: "ana" }));
      // Uma resposta anterior à Maria (por outro comentário dela) e ao comentário c3.
      await gravarRespondidoNoPrivado(m.caminhoPrivados, "c-antigo", new Date(), "pessoa:u:maria");
      await gravarRespondidoNoPrivado(m.caminhoPrivados, "c3");
      const r = await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1", "c2", "c3"] });
      const d = resultadoDe(r);
      assert.deepEqual(d.itens.map((x: any) => x.estado), ["pulado", "enviado", "pulado"]);
      assert.match(d.itens[0].motivo, /^mesma pessoa: já recebeu uma resposta no privado antes/);
      assert.match(d.itens[2].motivo, /este comentário já recebeu resposta no privado/);
      assert.deepEqual(mensagens().map((x) => x.recipient.comment_id), ["c2"]);
      // O envio que deu certo entra no mesmo privados.json (comentário e pessoa), também para o resto do servidor.
      const privados = JSON.parse(readFileSync(m.caminhoPrivados, "utf8")) as Record<string, string>;
      assert.ok("c2" in privados && "pessoa:u:joao" in privados);
    });

    it("recusa por item: comentário com mais de 7 dias, oculto, da própria conta e de outro post (quando há lista)", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO, posts: [POST] });
      guardar(
        comentario(1, { quando: agora - 8 * DIA }),
        comentario(2, { hidden: true }),
        comentario(3, { username: CONTA_TESTE.username }),
        comentario(4, { media: OUTRO_POST }),
        comentario(5, { quando: agora - 6 * DIA }),
        comentario(6, { from: { id: IG, username: "outro.nome" } }),
      );
      const r = await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1", "c2", "c3", "c4", "c5", "c6"] });
      const d = resultadoDe(r);
      assert.deepEqual(d.itens.map((x: any) => x.estado), ["pulado", "pulado", "pulado", "pulado", "enviado", "pulado"]);
      assert.match(d.itens[0].motivo, /^passou de 7 dias/);
      assert.match(d.itens[1].motivo, /^está oculto/);
      assert.match(d.itens[2].motivo, /^é da própria conta/);
      assert.match(d.itens[3].motivo, /^é de outra publicação/);
      assert.match(d.itens[5].motivo, /^é da própria conta/, "o autor pelo id da conta também vale");
      assert.deepEqual(mensagens().map((x) => x.recipient.comment_id), ["c5"]);
    });

    it("com o dado da listagem (60 minutos) o envio não lê o comentário de novo: uma chamada só por DM", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO });
      guardar(comentario(1), comentario(2), comentario(3, { quando: agora - 9 * DIA }));
      await listarTudo(c);
      m.graphFalsa.limparPedidos();
      const r = await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1", "c2", "c3"] });
      assert.deepEqual(resultadoDe(r).itens.map((x: any) => x.estado), ["enviado", "enviado", "pulado"]);
      assert.match(resultadoDe(r).itens[2].motivo, /passou de 7 dias/, "a hora também vem da listagem");
      assert.equal(m.graphFalsa.pedidos.filter((p) => p.metodo === "GET").length, 0, "nenhuma leitura");
      assert.equal(escritas().length, 2);
    });

    it("LIMITE da autorização: no limite, os itens seguintes são pulados e a autorização acaba", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO, limite: 2 });
      guardar(comentario(1), comentario(2), comentario(3), comentario(4));
      const r = await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1", "c2", "c3", "c4"] });
      const d = resultadoDe(r);
      assert.deepEqual(d.itens.map((x: any) => x.estado), ["enviado", "enviado", "pulado", "pulado"]);
      assert.match(d.itens[2].motivo, /o limite da autorização foi atingido/);
      assert.equal(d.saldo.ativa, false);
      assert.match(d.frase, /A autorização acabou: o limite da autorização foi atingido \(2 de 2 usadas\)\. Avise o dono\./);
      assert.equal(mensagens().length, 2);
    });

    it("o privado conta no MESMO limite que DM e comentário", async () => {
      const c = await cliente();
      await autorizar(c, { dm: true, comentarios: false, privado: true, instrucoes: INSTRUCOES, modelo_privado: MODELO_PRIVADO, limite: 3, horas: 2 });
      guardar(comentario(1), comentario(2), comentario(3));
      const dms = resultadoDe(await chamar(c, DMS_EM_MASSA, { itens: [{ usuario_id: A, texto: "Oi!" }, { usuario_id: B, texto: "Oi!" }] }));
      assert.equal(dms.enviados, 2);
      const privado = resultadoDe(await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1", "c2", "c3"] }));
      assert.deepEqual(privado.itens.map((x: any) => x.estado), ["enviado", "pulado", "pulado"]);
      assert.deepEqual([privado.saldo.usadas, privado.saldo.ativa], [3, false]);
    });

    it("PRAZO: vencida, a autorização some e o envio responde `Sem autorização ativa`", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO, horas: 1 });
      guardar(comentario(1));
      agora += 61 * 60_000;
      const r = await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1"] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /^Sem autorização ativa\. Nada foi enviado\. A última acabou: o prazo da autorização acabou/);
      assert.equal(escritas().length, 0);
    });

    it("PRAZO no meio da chamada: itens depois do prazo são pulados com o motivo", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO, horas: 1 });
      guardar(comentario(1), comentario(2));
      // O relógio da autorização anda enquanto o primeiro envio acontece.
      m.graphFalsa.rota("POST", `/${IG}/messages`, () => {
        agora += 2 * H;
        return { corpo: { recipient_id: "x", message_id: "mid.1" } };
      });
      const d = resultadoDe(await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1", "c2"] }));
      assert.deepEqual(d.itens.map((x: any) => x.estado), ["enviado", "pulado"]);
      assert.match(d.itens[1].motivo, /o prazo da autorização acabou/);
    });

    it("sem autorização e com a autorização sem o escopo privado: recusa e não envia nada", async () => {
      const c = await cliente();
      guardar(comentario(1));
      const sem = await chamar(c, PRIVADO_EM_MASSA, { comentarios: [{ comentario_id: "c1", texto: "Oi" }] });
      assert.match(textoDe(sem), /^Sem autorização ativa\. Nada foi enviado\./);
      await autorizar(c, { dm: true, comentarios: true, instrucoes: INSTRUCOES });
      const semEscopo = await chamar(c, PRIVADO_EM_MASSA, { comentarios: [{ comentario_id: "c1", texto: "Oi" }] });
      assert.equal(semEscopo.isError, true);
      assert.match(textoDe(semEscopo), /Sem autorização ativa para o privado.*escopo `privado` está desligado/);
      assert.equal(escritas().length, 0);
    });

    it("ig_responder_no_privado (manual) continua pedindo o formulário mesmo com autorização de privado ativa", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO });
      guardar(comentario(1));
      const r = await chamar(c, "ig_responder_no_privado", { comentario_id: "c1", texto: "Oi!" });
      assert.equal(r.resultType, "input_required");
      assert.equal(escritas().length, 0);
    });

    it("LIMITE POR HORA (700): passou disso o item vira `pulado`, a vaga da autorização volta e a pessoa pode ser tentada depois", async () => {
      const c = await cliente();
      (m.ctx as { privadosPorHora: ReturnType<typeof criarContadorPorHora> }).privadosPorHora = criarContadorPorHora({ limite: 1 });
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO });
      guardar(comentario(1), comentario(2));
      const d = resultadoDe(await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1", "c2"] }));
      assert.deepEqual(d.itens.map((x: any) => x.estado), ["enviado", "pulado"]);
      assert.match(d.itens[1].motivo, /Limite de 1 respostas no privado por hora atingido/);
      assert.equal(d.saldo.usadas, 1, "o pulado não gastou a vaga");
      assert.equal(lerArquivoDaAutorizacao().reservas.length, 0);
      assert.ok(registro().some((e) => e.evento === "pulado" && e.via === "ig_responder_privado_autorizado"));
    });

    it("um erro da Meta num item não derruba os outros e libera a vaga", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO });
      guardar(comentario(1), comentario(2));
      let n = 0;
      m.graphFalsa.rota("POST", `/${IG}/messages`, () => (++n === 1 ? { status: 400, corpo: { error: { message: "Comment not found", code: 100, error_subcode: 33 } } } : { corpo: { recipient_id: "x", message_id: "mid.2" } }));
      const d = resultadoDe(await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1", "c2"] }));
      assert.deepEqual(d.itens.map((x: any) => x.estado), ["erro", "enviado"]);
      assert.equal(d.saldo.usadas, 1);
      assert.equal(lerArquivoDaAutorizacao().reservas.length, 0);
      // A pessoa que deu erro pode ser tentada de novo (não gastou a vaga nem entrou no privados.json).
      const privados = JSON.parse(readFileSync(m.caminhoPrivados, "utf8")) as Record<string, string>;
      assert.ok(!("c1" in privados));
    });

    it("o registro leva só números (confirmacao: autorizacao), nunca o texto nem o @", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO, botoes: [BOTAO] });
      guardar(comentario(1, { username: "maria.silva" }));
      await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1"] });
      const enviado = registro().find((e) => e.evento === "enviado" && e.via === "ig_responder_privado_autorizado")!;
      assert.deepEqual([enviado.ferramenta, enviado.tipo, enviado.confirmacao, enviado.botoes], ["ig_responder_no_privado", "privado", "autorizacao", 1]);
      assert.equal(typeof enviado.caracteres, "number");
      const bruto = readFileSync(m.caminhoRegistro, "utf8");
      assert.ok(!bruto.includes("Segue o link") && !bruto.includes("maria.silva") && !bruto.includes(URL_AULA));
    });

    it("quem está na lista de comentários de DOIS posts recebe uma DM só", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO });
      guardar(comentario(1, { username: "maria" }), comentario(2, { username: "maria", media: OUTRO_POST }));
      await listarTudo(c, POST);
      await listarTudo(c, OUTRO_POST);
      const d = resultadoDe(await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1", "c2"] }));
      assert.deepEqual(d.itens.map((x: any) => x.estado), ["enviado", "pulado"]);
    });

    it("o escopo aparece no estado e ig_parar_autorizacao cobre o privado junto", async () => {
      const c = await cliente();
      await autorizar(c, { dm: true, comentarios: false, privado: true, instrucoes: INSTRUCOES, modelo_privado: MODELO_PRIVADO, botoes: [BOTAO], limite: 30, horas: 2 });
      guardar(comentario(1));
      await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1"] });
      const e = resultadoDe(await chamar(c, ESTADO));
      assert.deepEqual([e.ativa, e.dm, e.privado, e.modelo_privado, e.botoes, e.usadas, e.restantes], [true, true, true, MODELO_PRIVADO, [BOTAO], 1, 29]);
      assert.deepEqual(e.privados_respondidos.map((x: any) => [x.comentario_id, x.conteudo_de_terceiros?.username]), [["c1", "@aluno.1"]]);
      assert.deepEqual(e.respondidos, []);
      const p = resultadoDe(await chamar(c, PARAR));
      assert.deepEqual([p.parada, p.usadas, p.limite], [true, 1, 30]);
      const depois = await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1"] });
      assert.equal(depois.isError, true);
      assert.match(textoDe(depois), /Sem autorização ativa/);
      assert.equal(existsArquivo(), false);
    });
    const existsArquivo = () => {
      try {
        readFileSync(m.caminhoAutorizacao);
        return true;
      } catch {
        return false;
      }
    };

    it("a chamada pede `comentarios` e aceita `itens` como o mesmo; sem nenhum dos dois, recusa", async () => {
      const c = await cliente();
      await autorizar(c, { ...ARGS_PRIVADO, modelo_privado: MODELO_PRIVADO });
      guardar(comentario(1));
      assert.match(textoDe(await chamar(c, PRIVADO_EM_MASSA, {})), /Passe `comentarios`/);
      const r = await chamar(c, PRIVADO_EM_MASSA, { itens: ["c1"] });
      assert.equal(resultadoDe(r).enviados, 1);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("ITEM 2: botões e cartão aprovados valem para toda DM e todo privado da autorização", () => {
    it("com botões na autorização: DM em massa e privado em massa saem como button template, o texto vai acima, sem texto separado", async () => {
      const c = await cliente();
      await autorizar(c, { dm: true, comentarios: false, privado: true, instrucoes: INSTRUCOES, botoes: [BOTAO], limite: 30, horas: 2 });
      guardar(comentario(1));
      const dms = resultadoDe(await chamar(c, DMS_EM_MASSA, { itens: [{ usuario_id: A, texto: "Oi, Ana! Segue a aula." }] }));
      assert.equal(dms.enviados, 1);
      const priv = resultadoDe(await chamar(c, PRIVADO_EM_MASSA, { comentarios: [{ comentario_id: "c1", texto: "Oi! Segue a aula." }] }));
      assert.equal(priv.enviados, 1);
      const enviadas = mensagens();
      assert.equal(enviadas.length, 2, "uma mensagem por pessoa: sem texto separado");
      assert.deepEqual(enviadas.map((x) => [x.message.attachment.payload.template_type, x.message.attachment.payload.text, x.message.attachment.payload.buttons]), [
        ["button", "Oi, Ana! Segue a aula.", [{ type: "web_url", url: URL_AULA, title: "Ver a aula" }]],
        ["button", "Oi! Segue a aula.", [{ type: "web_url", url: URL_AULA, title: "Ver a aula" }]],
      ]);
    });

    it("texto_comum com {nome} na DM em massa também vai como `text` do template", async () => {
      const c = await cliente();
      await autorizar(c, { dm: true, comentarios: false, instrucoes: INSTRUCOES, botoes: [BOTAO], limite: 30, horas: 2 });
      const r = resultadoDe(await chamar(c, DMS_EM_MASSA, { itens: [{ usuario_id: A }, { usuario_id: B }], texto_comum: "Oi, {nome}! A aula está aqui." }));
      assert.equal(r.enviados, 2);
      assert.deepEqual(mensagens().map((x) => x.message.attachment.payload.text), ["Oi, Gisele! A aula está aqui.", "Oi, Beto! A aula está aqui."]);
    });

    it("o texto que passa de 640 caracteres com botões vira erro daquele item (e o resto segue)", async () => {
      const c = await cliente();
      await autorizar(c, { dm: true, comentarios: false, instrucoes: INSTRUCOES, botoes: [BOTAO], limite: 30, horas: 2 });
      const r = resultadoDe(await chamar(c, DMS_EM_MASSA, { itens: [{ usuario_id: A, texto: "a".repeat(641) }, { usuario_id: B, texto: "Oi!" }] }));
      assert.deepEqual(r.itens.map((x: any) => x.estado), ["erro", "enviado"]);
      assert.match(r.itens[0].erro, /641 caracteres \(o limite do Instagram é 640\)/);
    });

    it("com cartão na autorização: sai o generic template no lugar do texto, `texto` do item é ignorado e nem é preciso", async () => {
      const c = await cliente();
      await autorizar(c, { dm: true, comentarios: false, privado: true, cartao: CARTAO, limite: 30, horas: 2 });
      guardar(comentario(1));
      const dms = resultadoDe(await chamar(c, DMS_EM_MASSA, { itens: [{ usuario_id: A }, { usuario_id: B, texto: "isto é ignorado" }] }));
      assert.equal(dms.enviados, 2);
      const priv = resultadoDe(await chamar(c, PRIVADO_EM_MASSA, { comentarios: ["c1"] }));
      assert.equal(priv.enviados, 1);
      assert.deepEqual(mensagens().map((x) => x.message.attachment.payload.template_type), ["generic", "generic", "generic"]);
      assert.ok(mensagens().every((x) => !("text" in x.message)));
    });

    it("ig_responder_dm com autorização ativa usa os botões APROVADOS; botão pedido pelo Claude não pega o atalho e abre o formulário", async () => {
      const c = await cliente();
      await autorizar(c, { dm: true, comentarios: false, instrucoes: INSTRUCOES, botoes: [BOTAO], limite: 30, horas: 2 });
      const direto = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "Oi, Ana!" });
      assert.equal(direto.resultType, undefined, "sem formulário: autorização");
      assert.equal(mensagens()[0]!.message.attachment.payload.buttons[0].url, URL_AULA);
      // O Claude pede um botão que o dono nunca viu: vai pelo formulário (que o mostra).
      const proprio = await chamar(c, "ig_responder_dm", { usuario_id: B, texto: "Oi!", botoes: [{ titulo: "Meu link", url: "https://outro.com.br" }] });
      assert.equal(proprio.resultType, "input_required", "o botão não aprovado não sai por autorização");
      assert.match(formularioDe(proprio).message, /"Meu link" → https:\/\/outro\.com\.br/);
      assert.equal(mensagens().length, 1);
    });

    it("ig_estado_da_autorizacao mostra o cartão aprovado (título e endereços) e o modelo do privado", async () => {
      const c = await cliente();
      await autorizar(c, { dm: true, comentarios: false, privado: true, cartao: [CARTAO], limite: 30, horas: 2 });
      const e = resultadoDe(await chamar(c, ESTADO));
      assert.deepEqual([e.ativa, e.privado, e.cartao], [true, true, [CARTAO]]);
      assert.equal(e.botoes, undefined);
    });

    it("o dono recusa o formulário da autorização com botões: nada fica liberado", async () => {
      const c = await cliente();
      const args = { dm: true, comentarios: false, instrucoes: INSTRUCOES, botoes: [BOTAO], limite: 30, horas: 2 };
      const aberto = await abrir(c, AUTORIZAR, args);
      assert.equal(resultadoDe(await voltar(c, AUTORIZAR, args, aberto, recusar())).estado, "recusado");
      assert.equal(resultadoDe(await chamar(c, ESTADO)).ativa, false);
      assert.equal(escritas().length, 0);
    });

    it("a URL de um botão com cara de segredo (token) é recusada antes de mostrar ou enviar", async () => {
      const c = await cliente();
      const r = await chamar(c, "ig_responder_dm", { usuario_id: A, texto: "Oi!", botoes: [{ titulo: "Ver", url: `https://exemplo.com/?t=EAAB${"x".repeat(40)}` }] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /segredo/);
      assert.equal(escritas().length, 0);
    });
  });
});
