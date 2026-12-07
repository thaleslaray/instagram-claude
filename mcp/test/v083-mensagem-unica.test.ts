// 0.8.3: uma mensagem só para várias pessoas (`texto_comum` no lote e na autorização de DMs), o primeiro nome no lugar do @, a
// detecção automática de texto repetido e a regra de que DM nunca começa com o @ da pessoa. Tudo contra a Graph falsa: nada sai de verdade.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { comecaComSaudacaoEArroba, corrigirSaudacaoComArroba, detectarModeloUnico, montarComModelo, podeSerSoOsNomes, primeiroNome } from "../src/mensagem-unica.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, formularioDe, textoDe, voltar, type Cliente, type FormularioPedido, type Resultado } from "./formulario-ajuda.ts";
import { CONTA_TESTE, erroMeta } from "./graph-falsa.ts";
import { JanelaFalsa } from "./janela-falsa.ts";

const IG = CONTA_TESTE.id;
const A = "17841400000000001";
const B = "17841400000000002";
const H = 3_600_000;
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");
const LOTE = "ig_responder_lote";
const DM = "ig_responder_dm";

describe("0.8.3: regras de texto (sem rede)", () => {
  it("primeiro nome: primeiro trecho, só letras, primeira maiúscula; menos de 2 letras ou sem letra não vale", () => {
    assert.equal(primeiroNome("gisele sarinho"), "Gisele");
    assert.equal(primeiroNome("  ANA Paula"), "ANA");
    assert.equal(primeiroNome("Ana😊 Lima"), "Ana");
    assert.equal(primeiroNome("João"), "João");
    assert.equal(primeiroNome("á"), null, "menos de 2 letras");
    assert.equal(primeiroNome("J"), null);
    assert.equal(primeiroNome("✨ Ana ✨"), null, "o primeiro trecho não tem letra");
    assert.equal(primeiroNome("123"), null);
    assert.equal(primeiroNome(""), null);
    assert.equal(primeiroNome(null), null);
    assert.equal(primeiroNome(42), null);
    assert.equal(primeiroNome("{usuario}"), "Usuario", "chaves e @ nunca passam: o nome vai para dentro do texto");
  });

  it("modelo: {nome} vira o nome; sem nome some com a vírgula e o espaço ao lado; nunca cai para o @", () => {
    assert.equal(montarComModelo("Oi, {nome}!", { usuario: "gi", nome: "Gisele" }), "Oi, Gisele!");
    assert.equal(montarComModelo("Oi, {nome}!", { usuario: "gi", nome: null }), "Oi!");
    assert.equal(montarComModelo("Oi {nome}!", { usuario: "gi", nome: null }), "Oi!");
    assert.equal(montarComModelo("Valeu, {nome}. Chama no direct.", { usuario: "gi", nome: null }), "Valeu. Chama no direct.");
    assert.equal(montarComModelo("{nome}, obrigado!", { usuario: "gi", nome: null }), "Obrigado!");
    assert.equal(montarComModelo("Oi, {nome}!", { usuario: "gi" }), "Oi!", "nome desconhecido também some");
    assert.equal(montarComModelo("Valeu, {usuario}!", { usuario: "gi", nome: "Gisele" }), "Valeu, @gi!");
    assert.equal(montarComModelo("Valeu, @{usuario}!", { usuario: "gi" }), "Valeu, @gi!", "sem @ duplicado");
    assert.equal(montarComModelo("Valeu, {usuario}!", { usuario: null }), "Valeu!");
  });

  it("saudação com @ no começo: vira o nome ou some; só o começo, nunca o resto", () => {
    assert.equal(corrigirSaudacaoComArroba("Oi @fulano! Quer o link?", "fulano", "Fulana"), "Oi, Fulana! Quer o link?");
    assert.equal(corrigirSaudacaoComArroba("Olá, @fulano, tudo bem?", "fulano", "Fulana"), "Olá, Fulana, tudo bem?");
    assert.equal(corrigirSaudacaoComArroba("Oi @fulano!", "fulano", null), "Oi!");
    assert.equal(corrigirSaudacaoComArroba("OI @Fulano.", "fulano", "Fulana"), "OI, Fulana.", "maiúscula do @ não importa; o ponto final não é do @");
    assert.equal(corrigirSaudacaoComArroba("Bom dia @fulano!", "fulano", "Fulana"), "Bom dia, Fulana!");
    assert.equal(corrigirSaudacaoComArroba("Obrigado, @fulano, pelo carinho", "fulano", "Fulana"), "Obrigado, @fulano, pelo carinho", "não é saudação: fica");
    assert.equal(corrigirSaudacaoComArroba("Oi! Fala com o @fulano", "fulano", "Fulana"), "Oi! Fala com o @fulano", "só no começo");
    assert.equal(corrigirSaudacaoComArroba("Oi @fulano2!", "fulano", "Fulana"), "Oi @fulano2!", "não engole um @ maior");
    assert.ok(comecaComSaudacaoEArroba("Oi @fulano!", "fulano"));
    assert.ok(!comecaComSaudacaoEArroba("Oi, tudo bem?", "fulano"));
  });

  it("detecção: o mesmo texto trocando o @ ou o nome vira um modelo; textos diferentes não", () => {
    const dm = (texto: string, usuario: string, nome: string | null) => ({ tipo: "dm" as const, texto, pessoa: { usuario, nome } });
    assert.equal(detectarModeloUnico([dm("Oi, Ana!", "a", "Ana"), dm("Oi, Bia!", "b", "Bia")]), "Oi, {nome}!");
    assert.equal(detectarModeloUnico([dm("Oi!", "a", null), dm("Oi!", "b", null)]), "Oi!", "igual de verdade");
    assert.equal(detectarModeloUnico([dm("Oi, Ana!", "a", "Ana"), dm("Olá, Bia!", "b", "Bia")]), null);
    assert.equal(detectarModeloUnico([dm("Oi, Ana!", "a", "Ana")]), null, "um item só não é lote");
    // Contraprova: se o modelo não refaz o texto de alguém, não vale.
    assert.equal(detectarModeloUnico([dm("Oi, Ana!", "a", "Ana"), dm("Oi!", "b", null)]), null);
    const pub = (texto: string, usuario: string) => ({ tipo: "comentario" as const, texto, pessoa: { usuario, nome: null } });
    assert.equal(detectarModeloUnico([pub("Valeu @a!", "a"), pub("Valeu @b!", "b")]), "Valeu {usuario}!");
    assert.equal(detectarModeloUnico([pub("Valeu @a!", "a"), { ...pub("Valeu @b!", "b"), tipo: "dm" as const }]), null, "tipos misturados");
    assert.ok(podeSerSoOsNomes(["Oi, Ana!", "Oi, Bia!"]));
    assert.ok(!podeSerSoOsNomes(["Oi, Ana! Segue o link.", "Obrigado pelo carinho, que lindo!"]));
  });
});

describe("0.8.3: mensagem única no lote, no DM e na autorização", () => {
  let m: Montagem;
  let janela: JanelaFalsa;
  const fechamentos: Array<() => Promise<void>> = [];
  /** Os perfis que a Meta dá (o `name`); `undefined` = a Meta recusa (sem consentimento). */
  const perfis: Record<string, string | null | undefined> = {};

  beforeEach(async () => {
    esquecerSegredos();
    janela = new JanelaFalsa();
    m = await montar({ executar: janela.executar });
    m.ctx.conta.arroba = CONTA_TESTE.username;
    perfis[A] = "gisele Sarinho";
    perfis[B] = "Bia Lima";
    const g = m.graphFalsa;
    const conversas = [
      { id: "conv1", updated_time: data(Date.now()), participants: { data: [{ id: A, username: "giselesarinhoia" }, { id: IG, username: CONTA_TESTE.username }] } },
      { id: "conv2", updated_time: data(Date.now()), participants: { data: [{ id: B, username: "bialima" }, { id: IG, username: CONTA_TESTE.username }] } },
    ];
    g.rota("GET", `/${IG}/conversations`, { corpo: { data: conversas } });
    g.rota("GET", "/conv1", { corpo: { messages: { data: [{ id: "mid.a", created_time: data(Date.now() - 2 * H), from: { id: A, username: "giselesarinhoia" } }] } } });
    g.rota("GET", "/conv2", { corpo: { messages: { data: [{ id: "mid.b", created_time: data(Date.now() - 2 * H), from: { id: B, username: "bialima" } }] } } });
    for (const id of [A, B]) {
      g.rota("GET", `/${id}`, () => (perfis[id] === undefined ? erroMeta(100, "User consent is required to access user profile") : { corpo: { id, ...(perfis[id] !== null ? { name: perfis[id] } : {}) } }));
    }
    g.rota("POST", `/${IG}/messages`, { corpo: { recipient_id: A, message_id: "mid.enviada" } });
    g.rota("GET", "/c1", { corpo: { id: "c1", text: "Quanto custa?", username: "giselesarinhoia", timestamp: data(Date.now() - 2 * H) } });
    g.rota("GET", "/c2", { corpo: { id: "c2", text: "Eu quero!", username: "bialima", timestamp: data(Date.now() - 2 * H) } });
    g.rota("POST", "/c1/replies", { corpo: { id: "r-c1" } });
    g.rota("POST", "/c2/replies", { corpo: { id: "r-c2" } });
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
  const escritas = () => m.graphFalsa.pedidos.filter((p) => p.metodo === "POST" || p.metodo === "DELETE");
  const leituras = (alvo: string) => m.graphFalsa.pedidos.filter((p) => p.metodo === "GET" && p.caminho === `/${alvo}`);
  const corpoDe = (p: { corpo: string }) => JSON.parse(p.corpo) as Record<string, any>;
  const registroInteiro = (): string => {
    try {
      return readFileSync(m.caminhoRegistro, "utf8");
    } catch {
      return "";
    }
  };
  const titulos = (f: FormularioPedido) => Object.fromEntries(Object.entries(f.requestedSchema.properties).map(([k, p]) => [k, p.title]));
  const doisDms = (extra: Record<string, unknown> = {}) => ({
    itens: [
      { tipo: "dm", usuario_id: A },
      { tipo: "dm", usuario_id: B },
    ],
    texto_comum: "Oi, {nome}! Segue o link da aula.",
    ...extra,
  });

  describe("ig_responder_lote com texto_comum", () => {
    it("2 DMs: duas caixas e UM campo de texto; o texto de cada um sai com o primeiro nome; uma leitura de perfil por pessoa", async () => {
      const c = await cliente();
      const args = doisDms();
      const aberto = await chamar(c, LOTE, args);
      assert.equal(aberto.resultType, "input_required", textoDe(aberto));
      const f = formularioDe(aberto);
      assert.equal(f.message, "2 respostas por DM.\n\nDesmarque quem não deve receber.");
      assert.deepEqual(titulos(f), { enviar_1: "@giselesarinhoia", enviar_2: "@bialima", texto_comum: "Mensagem (igual para todos)" });
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["enviar_1", "enviar_2", "texto_comum"]);
      assert.equal(f.requestedSchema.properties.texto_comum!.default, "Oi, {nome}! Segue o link da aula.");
      assert.equal(f.requestedSchema.properties.texto_comum!.description, "{nome} vira o primeiro nome de cada pessoa.");
      assert.deepEqual(f.requestedSchema.required, ["enviar_1", "enviar_2", "texto_comum"]);
      assert.equal(escritas().length, 0, "nada sai antes do aceite");
      assert.deepEqual([leituras(A).length, leituras(B).length], [1, 1], "uma leitura do perfil por pessoa");

      const r = await voltar(c, LOTE, args, aberto, aceitar({ enviar_1: true, enviar_2: true, texto_comum: "Oi, {nome}! Segue o link da aula." }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => corpoDe(p)), [
        { recipient: { id: A }, message: { text: "Oi, Gisele! Segue o link da aula." } },
        { recipient: { id: B }, message: { text: "Oi, Bia! Segue o link da aula." } },
      ]);
      assert.deepEqual([leituras(A).length, leituras(B).length], [1, 1], "a volta do formulário não lê de novo");
      assert.equal(r.structuredContent?.editado_pelo_dono, undefined, "aceitar como veio não é edição");
      assert.ok(!registroInteiro().includes("Segue o link"), "o registro nunca leva o texto");
    });

    it("pessoa sem nome no perfil (ou que a Meta recusa): o marcador some, sem cair para o @", async () => {
      perfis[A] = null;
      perfis[B] = undefined;
      const c = await cliente();
      const args = doisDms({ texto_comum: "Oi, {nome}!" });
      const aberto = await chamar(c, LOTE, args);
      assert.equal(aberto.resultType, "input_required", textoDe(aberto));
      const r = await voltar(c, LOTE, args, aberto, aceitar({ enviar_1: true, enviar_2: true, texto_comum: "Oi, {nome}!" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => corpoDe(p).message.text), ["Oi!", "Oi!"]);
      assert.ok(!escritas().some((p) => p.corpo.includes("@")));
    });

    it("o dono edita o modelo no formulário: vale para todos os marcados, montado de novo para cada um", async () => {
      const c = await cliente();
      const args = doisDms();
      const aberto = await chamar(c, LOTE, args);
      const r = await voltar(c, LOTE, args, aberto, aceitar({ enviar_1: true, enviar_2: true, texto_comum: "Olá {nome}, a aula já está no ar." }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => corpoDe(p).message.text), ["Olá Gisele, a aula já está no ar.", "Olá Bia, a aula já está no ar."]);
      assert.equal(r.structuredContent?.editado_pelo_dono, true);
      // O dono pode pôr {nome} onde o Claude não pôs: o nome de cada pessoa já estava lido.
      assert.equal(leituras(A).length, 1);
    });

    it("desmarcar uma pessoa: só a outra recebe", async () => {
      const c = await cliente();
      const args = doisDms();
      const aberto = await chamar(c, LOTE, args);
      const r = await voltar(c, LOTE, args, aberto, aceitar({ enviar_1: false, enviar_2: true, texto_comum: "Oi, {nome}!" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => corpoDe(p).recipient.id), [B]);
    });

    it("estouro de tamanho com o nome montado: recusa com a pessoa que estourou, antes do formulário", async () => {
      perfis[B] = "Alexsandro";
      const c = await cliente();
      // 'a' * 990 + " {nome}": com "Gisele" (6) são 997 bytes, cabe; com "Alexsandro" (10) são 1001, estoura.
      const r = await chamar(c, LOTE, doisDms({ texto_comum: `${"a".repeat(990)} {nome}` }));
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Item 2 \(DM 17841400000000002\): Para @bialima: Texto grande demais: 1001 bytes/);
      assert.match(textoDe(r), /Nada foi enviado\./);
      assert.equal(escritas().length, 0);
    });

    it("estouro depois da edição do dono: o pedido acaba, nada sai, e a frase diz qual pessoa estourou", async () => {
      perfis[B] = "Alexsandro";
      const c = await cliente();
      const args = doisDms();
      const aberto = await chamar(c, LOTE, args);
      const r = await voltar(c, LOTE, args, aberto, aceitar({ enviar_1: true, enviar_2: true, texto_comum: `${"a".repeat(990)} {nome}` }));
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Item 2 \(DM @bialima\): Texto grande demais: 1001 bytes/);
      assert.match(textoDe(r), /Nada foi enviado/);
      assert.equal(escritas().length, 0, "nem a pessoa que cabia recebe");
    });

    it("comentário público com {usuario}: cada um recebe o próprio @; o aviso do campo cita o {usuario}", async () => {
      const c = await cliente();
      const args = { itens: [{ tipo: "comentario", comentario_id: "c1" }, { tipo: "comentario", comentario_id: "c2" }], texto_comum: "Valeu, {usuario}! Te mandei no direct." };
      const aberto = await chamar(c, LOTE, args);
      assert.equal(aberto.resultType, "input_required", textoDe(aberto));
      const f = formularioDe(aberto);
      assert.equal(f.requestedSchema.properties.texto_comum!.description, "{nome} vira o primeiro nome de cada pessoa. {usuario} vira o @.");
      assert.equal(f.message, '2 respostas a comentários.\n\nDesmarque quem não deve receber.\n\n@giselesarinhoia comentou: "Quanto custa?"\n@bialima comentou: "Eu quero!"');
      assert.equal(m.graphFalsa.pedidos.filter((p) => p.metodo === "GET" && (p.caminho === `/${A}` || p.caminho === `/${B}`)).length, 0, "comentário não lê perfil: a Meta não dá o nome de quem só comentou");
      const r = await voltar(c, LOTE, args, aberto, aceitar({ enviar_1: true, enviar_2: true, texto_comum: "Valeu, {usuario}! Te mandei no direct." }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => [p.caminho, corpoDe(p).message]), [["/c1/replies", "Valeu, @giselesarinhoia! Te mandei no direct."], ["/c2/replies", "Valeu, @bialima! Te mandei no direct."]]);
    });

    it("sem texto_comum e sem texto no item: recusa antes de ler qualquer coisa", async () => {
      const c = await cliente();
      const r = await chamar(c, LOTE, { itens: [{ tipo: "dm", usuario_id: A }, { tipo: "dm", usuario_id: B, texto: "Oi" }] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Item 1 \(DM 17841400000000001\): falta o texto\. Mande o texto em cada item ou `texto_comum` para todos\. Nada foi enviado\./);
      assert.equal(m.graphFalsa.pedidos.length, 0);
    });

    it("com texto_comum, o `texto` de um item é ignorado", async () => {
      const c = await cliente();
      const args = { itens: [{ tipo: "dm", usuario_id: A, texto: "IGNORADO" }, { tipo: "dm", usuario_id: B }], texto_comum: "Oi, {nome}!" };
      const aberto = await chamar(c, LOTE, args);
      assert.equal(aberto.resultType, "input_required", textoDe(aberto));
      const r = await voltar(c, LOTE, args, aberto, aceitar({ enviar_1: true, enviar_2: true, texto_comum: "Oi, {nome}!" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => corpoDe(p).message.text), ["Oi, Gisele!", "Oi, Bia!"]);
    });
  });

  describe("detecção automática (o Claude não usou texto_comum)", () => {
    it('"Oi @a!" e "Oi @b!": vira um campo só e sai "Oi, Gisele!" e "Oi, Bia!"', async () => {
      const c = await cliente();
      const args = { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi @giselesarinhoia! Segue o link." }, { tipo: "dm", usuario_id: B, texto: "Oi @bialima! Segue o link." }] };
      const aberto = await chamar(c, LOTE, args);
      assert.equal(aberto.resultType, "input_required", textoDe(aberto));
      const f = formularioDe(aberto);
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["enviar_1", "enviar_2", "texto_comum"]);
      assert.equal(f.requestedSchema.properties.texto_comum!.default, "Oi, {nome}! Segue o link.");
      assert.equal(f.message, "2 respostas por DM.\n\nDesmarque quem não deve receber.");
      const r = await voltar(c, LOTE, args, aberto, aceitar({ enviar_1: true, enviar_2: true, texto_comum: "Oi, {nome}! Segue o link." }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => corpoDe(p).message.text), ["Oi, Gisele! Segue o link.", "Oi, Bia! Segue o link."]);
    });

    it("textos com o nome já escrito, só trocado: lê os nomes e também vira um campo", async () => {
      const c = await cliente();
      const aberto = await chamar(c, LOTE, { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi, Gisele! Segue o link." }, { tipo: "dm", usuario_id: B, texto: "Oi, Bia! Segue o link." }] });
      const f = formularioDe(aberto);
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["enviar_1", "enviar_2", "texto_comum"]);
      assert.equal(f.requestedSchema.properties.texto_comum!.default, "Oi, {nome}! Segue o link.");
    });

    it("textos diferentes de verdade continuam um campo por pessoa (e não gastam leitura de perfil)", async () => {
      const c = await cliente();
      const aberto = await chamar(c, LOTE, { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi! O link da aula gravada está aqui, aproveita." }, { tipo: "dm", usuario_id: B, texto: "Obrigada pelo carinho, que bom que você gostou." }] });
      const f = formularioDe(aberto);
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["enviar_1", "texto_1", "enviar_2", "texto_2"]);
      assert.equal(f.message, "2 respostas por DM.\n\nDesmarque quem não deve receber. O texto pode ser editado.");
      assert.deepEqual([leituras(A).length, leituras(B).length], [0, 0], "nenhuma leitura de perfil");
    });

    it("comentários públicos com o mesmo texto trocando o @: vira {usuario}", async () => {
      const c = await cliente();
      const aberto = await chamar(c, LOTE, { itens: [{ tipo: "comentario", comentario_id: "c1", texto: "Valeu @giselesarinhoia!" }, { tipo: "comentario", comentario_id: "c2", texto: "Valeu @bialima!" }] });
      const f = formularioDe(aberto);
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["enviar_1", "enviar_2", "texto_comum"]);
      assert.equal(f.requestedSchema.properties.texto_comum!.default, "Valeu {usuario}!");
    });

    it("um item só ou tipos misturados: nada de mensagem única", async () => {
      const c = await cliente();
      const um = await chamar(c, LOTE, { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi @giselesarinhoia!" }] });
      assert.deepEqual(Object.keys(formularioDe(um).requestedSchema.properties), ["enviar_1", "texto_1"]);
      assert.equal(formularioDe(um).requestedSchema.properties.texto_1!.default, "Oi, Gisele!", "a saudação com @ é corrigida mesmo assim");
      const misto = await chamar(c, LOTE, { itens: [{ tipo: "dm", usuario_id: A, texto: "Oi" }, { tipo: "comentario", comentario_id: "c2", texto: "Oi" }] });
      assert.deepEqual(Object.keys(formularioDe(misto).requestedSchema.properties), ["enviar_1", "texto_1", "enviar_2", "texto_2"]);
    });
  });

  describe("DM nunca começa com o @ da pessoa", () => {
    it('ig_responder_dm: "Oi @fulano!" sai "Oi, Gisele!" e o formulário mostra o texto já corrigido', async () => {
      const c = await cliente();
      const args = { usuario_id: A, texto: "Oi @giselesarinhoia! Segue o link." };
      const aberto = await chamar(c, DM, args);
      assert.equal(aberto.resultType, "input_required", textoDe(aberto));
      const f = formularioDe(aberto);
      assert.equal(f.requestedSchema.properties.texto!.default, "Oi, Gisele! Segue o link.");
      const r = await voltar(c, DM, args, aberto, aceitar({ texto: "Oi, Gisele! Segue o link." }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => corpoDe(p).message.text), ["Oi, Gisele! Segue o link."]);
    });

    it("sem nome no perfil: tira o @ (\"Oi!\"); e só o começo muda", async () => {
      perfis[A] = null;
      const c = await cliente();
      const aberto = await chamar(c, DM, { usuario_id: A, texto: "Oi @giselesarinhoia! Fala com o @giselesarinhoia depois." });
      assert.equal(formularioDe(aberto).requestedSchema.properties.texto!.default, "Oi! Fala com o @giselesarinhoia depois.");
    });

    it("texto sem @ no começo: nenhuma leitura de perfil e o texto fica como veio", async () => {
      const c = await cliente();
      const aberto = await chamar(c, DM, { usuario_id: A, texto: "Oi, tudo bem?" });
      assert.equal(formularioDe(aberto).requestedSchema.properties.texto!.default, "Oi, tudo bem?");
      assert.equal(leituras(A).length, 0);
    });

    it("no lote, o item de resposta no privado também perde o @ do começo (sem nome: \"Oi!\")", async () => {
      const c = await cliente();
      const aberto = await chamar(c, LOTE, { itens: [{ tipo: "privado", comentario_id: "c1", texto: "Oi @giselesarinhoia! Te chamei aqui." }] });
      assert.equal(formularioDe(aberto).requestedSchema.properties.texto_1!.default, "Oi! Te chamei aqui.");
    });
  });

  describe("ig_responder_dms_autorizado com texto_comum", () => {
    const dono = { instrucoes: "Mande o link da aula gravada.", limite: 100, horas: 3, confirmo: true };
    async function autorizar(c: Cliente): Promise<void> {
      const args = { tipo: "dm", instrucoes: dono.instrucoes, limite: 100, horas: 3 };
      const aberto = await chamar(c, "ig_autorizar_respostas", args);
      const r = await voltar(c, "ig_autorizar_respostas", args, aberto, aceitar(dono));
      assert.equal(r.isError, undefined, textoDe(r));
    }

    it("monta o texto de cada pessoa com o primeiro nome, sem formulário; sem nome, \"Oi!\"", async () => {
      perfis[B] = null;
      const c = await cliente();
      await autorizar(c);
      const r: Resultado = await chamar(c, "ig_responder_dms_autorizado", { itens: [{ usuario_id: A }, { usuario_id: B }], texto_comum: "Oi, {nome}! O link da aula: exemplo.com/aula" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => corpoDe(p).message.text), ["Oi, Gisele! O link da aula: exemplo.com/aula", "Oi! O link da aula: exemplo.com/aula"]);
      assert.deepEqual([leituras(A).length, leituras(B).length], [1, 1], "uma leitura de perfil por pessoa");
      assert.equal((r.structuredContent as { enviados: number }).enviados, 2);
      assert.ok(!registroInteiro().includes("O link da aula"), "o registro leva só o tamanho");
    });

    it("sem texto_comum e sem texto no item: recusa antes de enviar", async () => {
      const c = await cliente();
      await autorizar(c);
      const r = await chamar(c, "ig_responder_dms_autorizado", { itens: [{ usuario_id: A }] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Item 1: falta o texto\./);
      assert.equal(escritas().length, 0);
    });

    it("com texto por item, \"Oi @fulano!\" também vira o nome", async () => {
      const c = await cliente();
      await autorizar(c);
      const r = await chamar(c, "ig_responder_dms_autorizado", { itens: [{ usuario_id: A, texto: "Oi @giselesarinhoia! Aqui o link." }] });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => corpoDe(p).message.text), ["Oi, Gisele! Aqui o link."]);
    });
  });
});
