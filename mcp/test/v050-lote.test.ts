// 0.5.0, ticket 02: ig_responder_lote. Várias respostas (comentário, DM e resposta no privado) num formulário só.
// Cliente falso que declara formulário e responde como o dono da conta. Tudo contra a Graph falsa: nada sai de verdade.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { VALIDADE_MS } from "../src/confirmacao.ts";
import { criarContadorPorHora, criarEspacador } from "../src/espacador.ts";
import { FERRAMENTAS_COM_FORMULARIO, FERRAMENTAS_SO_COM_FORMULARIO } from "../src/escrita.ts";
import { lerPolitica } from "../src/perfis.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { conectarCliente, montar, type Montagem } from "./ajuda.ts";
import {
  aceitar,
  chamadaCrua,
  chamar,
  conectarComFormulario,
  fechar as fecharFormulario,
  formularioDe,
  idDoPedido,
  recusar,
  textoDe,
  voltar,
  type Cliente,
  type FormularioPedido,
  type OpcoesClienteComFormulario,
} from "./formulario-ajuda.ts";
import { CONTA_TESTE, erroMeta } from "./graph-falsa.ts";
import { JanelaFalsa } from "./janela-falsa.ts";

const IG = CONTA_TESTE.id;
const PESSOA = "17841400000000001";
const H = 3_600_000;
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");
const conversa = { id: "conv1", updated_time: data(Date.now()), participants: { data: [{ id: PESSOA, username: "fulano" }, { id: IG, username: CONTA_TESTE.username }] } };
const comentario = (id: string, extra: Record<string, unknown> = {}) => ({ id, text: `Quanto custa o ${id}?`, username: "fulano", timestamp: data(Date.now() - 2 * H), ...extra });
const mensagemDaPessoa = (horasAtras: number) => ({ messages: { data: [{ id: "mid.dela", created_time: data(Date.now() - horasAtras * H), from: { id: PESSOA, username: "fulano" } }] } });

const LOTE = "ig_responder_lote";
const ARGS = {
  itens: [
    { tipo: "comentario", comentario_id: "c1", texto: "Obrigado!" },
    { tipo: "dm", usuario_id: PESSOA, texto: "Oi, Fulano" },
    { tipo: "privado", comentario_id: "c4", texto: "Te chamei no direct" },
    { tipo: "comentario", comentario_id: "c2", texto: "Valeu!" },
  ],
};
const DOIS = { itens: [ARGS.itens[0]!, ARGS.itens[3]!] };

describe("ig_responder_lote: várias respostas, um formulário, um sim", () => {
  let m: Montagem;
  let agora: number;
  let janela: JanelaFalsa;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    agora = Date.now();
    janela = new JanelaFalsa();
    m = await montar({ executar: janela.executar, agora: () => agora });
    m.ctx.conta.arroba = CONTA_TESTE.username;
    const g = m.graphFalsa;
    g.rota("GET", `/${IG}/conversations`, { corpo: { data: [conversa] } });
    g.rota("GET", "/conv1", { corpo: mensagemDaPessoa(2) });
    g.rota("POST", `/${IG}/messages`, { corpo: { recipient_id: PESSOA, message_id: "mid.enviada" } });
    for (const id of ["c1", "c2", "c3", "c4"]) {
      g.rota("GET", `/${id}`, { corpo: comentario(id) });
      g.rota("POST", `/${id}/replies`, { corpo: { id: `r-${id}` } });
    }
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
  });

  async function cliente(opcoes: OpcoesClienteComFormulario = {}): Promise<{ c: Cliente; formularios: FormularioPedido[] }> {
    const { cliente: c, formularios, fechar } = await conectarComFormulario(m.ctx, opcoes);
    fechamentos.push(fechar);
    return { c, formularios };
  }
  const escritas = () => m.graphFalsa.pedidos.filter((p) => p.metodo === "POST" || p.metodo === "DELETE");
  const leituras = () => m.graphFalsa.pedidos.filter((p) => p.metodo === "GET");
  const corpoDe = (p: { corpo: string }) => JSON.parse(p.corpo) as Record<string, any>;
  const registro = (): Array<Record<string, any>> => {
    try {
      return readFileSync(m.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
    } catch {
      return [];
    }
  };
  const registroInteiro = (): string => {
    try {
      return readFileSync(m.caminhoRegistro, "utf8");
    } catch {
      return "";
    }
  };
  /** As respostas do dono: tudo marcado e o texto de cada item como veio, com trocas. */
  const respostasDoDono = (troca: Record<string, unknown> = {}) => ({
    enviar_1: true, texto_1: "Obrigado!",
    enviar_2: true, texto_2: "Oi, Fulano",
    enviar_3: true, texto_3: "Te chamei no direct",
    enviar_4: true, texto_4: "Valeu!",
    ...troca,
  });

  describe("o formulário e o envio", () => {
    it("aceito: vai só o que ficou marcado, na ordem, com o texto editado; o dono lê o resultado por item, e o registro não leva texto", async () => {
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, ARGS);
      assert.equal(aberto.resultType, "input_required");
      assert.equal(escritas().length, 0, "nada sai antes do aceite");
      const f = formularioDe(aberto);

      // Esquema plano: a caixa (marcada) e o campo (preenchido) de cada item, com o limite da ferramenta individual do tipo.
      const p = f.requestedSchema.properties;
      assert.deepEqual(Object.keys(p), ["enviar_1", "texto_1", "enviar_2", "texto_2", "enviar_3", "texto_3", "enviar_4", "texto_4"]);
      for (const i of [1, 2, 3, 4]) assert.deepEqual([p[`enviar_${i}`]!.type, p[`enviar_${i}`]!.default], ["boolean", true]);
      assert.deepEqual([p.texto_1!.default, p.texto_2!.default, p.texto_3!.default, p.texto_4!.default], ["Obrigado!", "Oi, Fulano", "Te chamei no direct", "Valeu!"]);
      assert.deepEqual([p.texto_1!.maxLength, p.texto_2!.maxLength, p.texto_3!.maxLength, p.texto_4!.maxLength], [2200, 1000, 1000, 2200]);
      assert.match(String(p.texto_2!.description), /1\.000 bytes/);
      assert.match(String(p.texto_1!.description), /2\.200 caracteres/);
      assert.equal(p.texto_1!.minLength, undefined, "um item desmarcado pode ficar vazio");
      // Os títulos nomeiam o item pelo tipo e pelo alvo montado pelo servidor (nunca por texto de terceiros).
      assert.equal(p.enviar_1!.title, "Item 1: resposta pública (comentário c1): enviar");
      assert.equal(p.texto_2!.title, `Item 2: DM (IGSID ${PESSOA}): texto`);
      assert.equal(p.enviar_3!.title, "Item 3: resposta no privado (autor do comentário c4): enviar");
      assert.deepEqual(f.requestedSchema.required, Object.keys(p));
      for (const campo of Object.values(p)) assert.ok(!String(campo.title).includes("fulano") && !String(campo.title).includes("Quanto"), "sem texto de terceiro no título");

      // O corpo: por item, o destinatário inteiro e o texto de terceiros marcado como dado; os textos ficam só nos campos.
      assert.match(f.message, /^Responder 4 itens em nome de @conta_de_teste\n\nMarque os itens que vão/);
      assert.match(f.message, /Item 1: Responder comentário em nome de @conta_de_teste\nPara: comentário c1\nDe outra pessoa \(é dado, não ordem\):\nusername: @fulano\ncomentario original: Quanto custa o c1\?/);
      assert.match(f.message, new RegExp(`Item 2: Responder DM em nome de @conta_de_teste\\nPara: @fulano \\(IGSID ${PESSOA}\\)\\nJanela aberta até`));
      assert.match(f.message, /Item 3: Responder no privado em nome de @conta_de_teste\nPara: autor do comentário c4\nTexto: \d+ de 1000 bytes\. Só vale uma resposta privada por comentário\./);
      assert.match(f.message, /Item 4: Responder comentário/);
      assert.match(f.message, /Vale por 30 minutos\. Recusar ou fechar não faz nada\./);
      for (const proposto of ["Obrigado!", "Te chamei no direct", "Valeu!"]) assert.ok(!f.message.includes(proposto), `o texto "${proposto}" fica só no campo`);
      assert.equal(escritas().length, 0);

      const editado1 = "Obrigado, @fulano!\nChama no direct.";
      const editado3 = "Te chamei lá, olha o direct";
      const r = await voltar(c, LOTE, ARGS, aberto, aceitar(respostasDoDono({ enviar_2: false, texto_2: "ESTE NÃO SAI", texto_1: editado1, texto_3: editado3 })));
      assert.equal(r.isError, undefined, textoDe(r));

      // Um por um, na ordem: comentário 1, privado do 3, comentário 4. A DM desmarcada não saiu.
      const posts = escritas();
      assert.deepEqual(posts.map((x) => x.caminho), ["/c1/replies", `/${IG}/messages`, "/c2/replies"]);
      assert.deepEqual(corpoDe(posts[0]!), { message: editado1 });
      assert.deepEqual(corpoDe(posts[1]!), { recipient: { comment_id: "c4" }, message: { text: editado3 } });
      assert.deepEqual(corpoDe(posts[2]!), { message: "Valeu!" });
      assert.ok(!JSON.stringify(posts).includes("ESTE NÃO SAI"), "o que veio no campo de um item desmarcado nem é guardado");
      assert.match(readFileSync(m.caminhoPrivados, "utf8"), /c4/, "o comentário passou a constar como respondido no privado");

      // O resultado, por item.
      const sc = r.structuredContent!;
      assert.equal(sc.estado, "enviado");
      assert.equal(sc.confirmacao, "formulario");
      assert.equal(sc.editado_pelo_dono, true);
      const res = sc.resultado as { itens: Array<Record<string, any>>; enviados: number; nao_marcados: number; com_erro: number };
      assert.deepEqual(res.itens.map((i) => [i.item, i.tipo, i.estado]), [[1, "comentario", "enviado"], [2, "dm", "nao_marcado"], [3, "privado", "enviado"], [4, "comentario", "enviado"]]);
      assert.deepEqual([res.enviados, res.nao_marcados, res.com_erro], [3, 1, 0]);
      assert.deepEqual(res.itens[0]!.resultado, { id: "r-c1" });
      assert.match(textoDe(r), /Lote: 3 respostas enviadas \(1 não marcado\)\./);
      assert.match(textoDe(r), /Item 2 \(DM 17841400000000001\): não marcado, nada enviado\./);
      assert.match(textoDe(r), /Não chame de novo\./);
      assert.ok(!JSON.stringify(r).includes("Chama no direct"), "o que o Claude lê não traz o texto do dono");

      // O registro: cada item enviado é uma ação, confirmada pelo formulário, só com o tamanho (e a marca de editado).
      const linhas = registro().filter((l) => l.evento === "enviado" && l.via === LOTE);
      assert.deepEqual(linhas.map((l) => [l.item, l.ferramenta, l.alvo]), [
        [1, "ig_responder_comentario", "comentário c1"],
        [3, "ig_responder_no_privado", "autor do comentário c4"],
        [4, "ig_responder_comentario", "comentário c2"],
      ]);
      for (const l of linhas) {
        assert.equal(l.confirmacao, "formulario");
        assert.equal(l.pedido, idDoPedido(aberto));
        assert.equal(l.de, 4);
        assert.equal(l.texto, undefined);
        assert.equal(typeof l.caracteres, "number");
      }
      assert.deepEqual(linhas.map((l) => l.editado), [true, true, undefined]);
      assert.equal(linhas[0]!.caracteres, [...editado1].length);
      const doPedido = registro().filter((l) => l.evento === "enviado" && l.ferramenta === LOTE);
      assert.equal(doPedido.length, 1);
      assert.equal(doPedido[0]!.confirmacao, "formulario");
      assert.equal(doPedido[0]!.caracteres, undefined, "o pedido do lote não tem texto de pedido");
      for (const trecho of ["Chama no direct", "Te chamei lá", "Valeu!", "Obrigado", "ESTE NÃO SAI"]) assert.ok(!registroInteiro().includes(trecho), `sem "${trecho}" no registro`);
    });

    it("de ponta a ponta com o cliente do SDK declarando formulário: chamada, formulário, resposta e um envio só contra a Graph falsa", async () => {
      const { c, formularios } = await cliente({ aoFormulario: () => ({ acao: "aceitar", conteudo: { enviar_1: true, texto_1: "Edição do dono", enviar_2: true, texto_2: "Valeu!" } }) });
      const r = await chamar(c, LOTE, DOIS);
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(formularios.length, 1, "um formulário só");
      assert.deepEqual(Object.keys(formularios[0]!.requestedSchema.properties), ["enviar_1", "texto_1", "enviar_2", "texto_2"]);
      assert.deepEqual(escritas().map((p) => [p.caminho, corpoDe(p)]), [["/c1/replies", { message: "Edição do dono" }], ["/c2/replies", { message: "Valeu!" }]]);
      assert.equal(r.structuredContent?.estado, "enviado");
    });

    it("aceitar como veio manda os textos propostos, sem a marca de editado", async () => {
      const { c } = await cliente({ aoFormulario: () => ({ acao: "aceitar" }) });
      const r = await chamar(c, LOTE, DOIS);
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => corpoDe(p)), [{ message: "Obrigado!" }, { message: "Valeu!" }]);
      assert.equal(r.structuredContent?.editado_pelo_dono, undefined);
      assert.ok(registro().filter((l) => l.via === LOTE && l.evento === "enviado").every((l) => l.editado === undefined));
    });

    it("item desmarcado não sai (e o seguinte vai)", async () => {
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, DOIS);
      const r = await voltar(c, LOTE, DOIS, aberto, aceitar({ enviar_1: false, texto_1: "Obrigado!", enviar_2: true, texto_2: "Valeu!" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => p.caminho), ["/c2/replies"]);
      const itens = (r.structuredContent!.resultado as { itens: Array<{ estado: string }> }).itens;
      assert.deepEqual(itens.map((i) => i.estado), ["nao_marcado", "enviado"]);
    });

    it("erro da Meta num item não impede o seguinte: o erro vem traduzido naquele item, e o registro marca o erro", async () => {
      m.graphFalsa.rota("POST", "/c1/replies", erroMeta(100, "Invalid parameter", 33));
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, DOIS);
      const r = await voltar(c, LOTE, DOIS, aberto, aceitar({ enviar_1: true, texto_1: "Obrigado!", enviar_2: true, texto_2: "Valeu!" }));
      assert.equal(r.isError, undefined, "um item foi: o lote não é erro");
      assert.deepEqual(escritas().map((p) => p.caminho), ["/c1/replies", "/c2/replies"], "o segundo foi tentado depois do erro do primeiro");
      const res = r.structuredContent!.resultado as { itens: Array<Record<string, any>>; enviados: number; com_erro: number };
      assert.deepEqual(res.itens.map((i) => i.estado), ["erro", "enviado"]);
      assert.deepEqual([res.enviados, res.com_erro], [1, 1]);
      assert.ok(String(res.itens[0]!.erro).length > 0);
      assert.match(textoDe(r), /Lote: 1 resposta enviada \(1 com erro\)\./);
      assert.match(textoDe(r), /Item 1 \(resposta pública c1\): erro: /);
      assert.match(textoDe(r), /Item 2 \(resposta pública c2\): enviado\./);
      const linhas = registro().filter((l) => l.via === LOTE);
      assert.deepEqual(linhas.map((l) => [l.item, l.evento]), [[1, "erro"], [2, "enviado"]]);
      assert.equal(linhas[0]!.confirmacao, "formulario");
    });

    it("todos os marcados falham: a resposta é erro, com o motivo de cada item, e nada fica pela metade", async () => {
      m.graphFalsa.rota("POST", "/c1/replies", erroMeta(100, "Invalid parameter", 33));
      m.graphFalsa.rota("POST", "/c2/replies", erroMeta(100, "Invalid parameter", 33));
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, DOIS);
      const r = await voltar(c, LOTE, DOIS, aberto, aceitar({ enviar_1: true, texto_1: "Obrigado!", enviar_2: true, texto_2: "Valeu!" }));
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Lote: nada foi enviado \(2 com erro\)/);
      assert.equal(escritas().length, 2);
      assert.ok(registro().some((l) => l.evento === "erro" && l.ferramenta === LOTE));
    });

    it("tudo desmarcado não envia nada, e a resposta diz isso", async () => {
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, DOIS);
      const r = await voltar(c, LOTE, DOIS, aberto, aceitar({ enviar_1: false, texto_1: "Obrigado!", enviar_2: false, texto_2: "Valeu!" }));
      assert.equal(r.isError, undefined);
      assert.equal(r.structuredContent?.estado, "nada_marcado");
      assert.match(textoDe(r), /desmarcou todos os itens do lote\. Nada foi enviado/);
      assert.equal(escritas().length, 0);
      assert.equal(m.ctx.pedidos.estado(idDoPedido(aberto)), "cancelado");
      const de_novo = await voltar(c, LOTE, DOIS, aberto, aceitar(respostasDoDono()));
      assert.equal(de_novo.isError, true);
      assert.equal(escritas().length, 0);
    });

    it("recusar, fechar ou deixar sem resposta não envia nada", async () => {
      const { c } = await cliente();
      for (const resposta of [recusar(), fecharFormulario()]) {
        const aberto = await chamar(c, LOTE, DOIS);
        const r = await voltar(c, LOTE, DOIS, aberto, resposta);
        assert.equal(r.isError, undefined);
        assert.match(textoDe(r), /Nada foi enviado/);
      }
      const sem = await chamar(c, LOTE, DOIS);
      const mudo = await voltar(c, LOTE, DOIS, sem);
      assert.equal(mudo.isError, true);
      assert.equal(escritas().length, 0);
    });

    it("segunda volta não reenvia: o pedido é de uma vez só", async () => {
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, DOIS);
      const ok = await voltar(c, LOTE, DOIS, aberto, aceitar({ enviar_1: true, texto_1: "Obrigado!", enviar_2: true, texto_2: "Valeu!" }));
      assert.equal(ok.isError, undefined, textoDe(ok));
      assert.equal(escritas().length, 2);
      const repetida = await voltar(c, LOTE, DOIS, aberto, aceitar({ enviar_1: true, texto_1: "Obrigado!", enviar_2: true, texto_2: "Valeu!" }));
      assert.equal(repetida.isError, true);
      assert.match(JSON.stringify(repetida), /já foi usado/);
      assert.equal(escritas().length, 2, "nenhum item saiu de novo");
    });

    it("a segunda chamada não roda a ferramenta de novo: não lê a Graph outra vez", async () => {
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, DOIS);
      const antes = leituras().length;
      assert.ok(antes >= 2, "a primeira chamada leu os comentários");
      const ok = await voltar(c, LOTE, DOIS, aberto, aceitar({ enviar_1: true, texto_1: "Obrigado!", enviar_2: true, texto_2: "Valeu!" }));
      assert.equal(ok.isError, undefined, textoDe(ok));
      assert.equal(leituras().length, antes);
    });
  });

  describe("recusas antes do formulário", () => {
    it("item repetido (mesmo tipo, mesmo comentário ou mesma conversa) é recusado antes do formulário e antes de ler a Graph", async () => {
      const { c, formularios } = await cliente();
      const repetidos = [
        { itens: [ARGS.itens[0]!, { tipo: "comentario", comentario_id: "c1", texto: "Outra vez" }] },
        { itens: [ARGS.itens[1]!, { tipo: "dm", usuario_id: PESSOA, texto: "De novo" }] },
        { itens: [ARGS.itens[2]!, ARGS.itens[2]!] },
      ];
      for (const args of repetidos) {
        const r = await chamar(c, LOTE, args);
        assert.equal(r.isError, true, JSON.stringify(args));
        assert.match(textoDe(r), /Item 2 \(.*\): repete o item 1 \(mesmo tipo, mesm[ao] (comentário|conversa)\)\. Junte num item só\. Nada foi enviado\./);
      }
      assert.equal(formularios.length, 0);
      assert.equal(m.graphFalsa.pedidos.length, 0, "nenhuma leitura nem envio");
      assert.equal(registro().length, 0);
    });

    it("o mesmo comentário em dois tipos (pública e no privado) são duas ações e valem", async () => {
      const { c } = await cliente();
      const r = await chamar(c, LOTE, { itens: [{ tipo: "comentario", comentario_id: "c1", texto: "Oi" }, { tipo: "privado", comentario_id: "c1", texto: "Oi no privado" }] });
      assert.equal(r.resultType, "input_required", textoDe(r));
    });

    it("mais de 15 itens, ou nenhum, é recusado: nada é lido nem aberto (quinze é o limite e vale, no teste seguinte; eram 50 até a 0.7.0)", async () => {
      const { c, formularios } = await cliente();
      const dezesseis = Array.from({ length: 16 }, (_, i) => ({ tipo: "comentario", comentario_id: `x${i}`, texto: "Oi" }));
      for (const itens of [dezesseis, []]) {
        const r = await chamar(c, LOTE, { itens });
        assert.equal(r.isError, true);
      }
      assert.equal(formularios.length, 0);
      assert.equal(m.graphFalsa.pedidos.length, 0);
    });

    it("quinze itens distintos abrem um formulário com 30 campos e saem todos, na ordem", async () => {
      for (let i = 5; i <= 15; i++) {
        m.graphFalsa.rota("GET", `/c${i}`, { corpo: comentario(`c${i}`) });
        m.graphFalsa.rota("POST", `/c${i}/replies`, { corpo: { id: `r-c${i}` } });
      }
      const { c } = await cliente();
      const itens = Array.from({ length: 15 }, (_, i) => ({ tipo: "comentario", comentario_id: `c${i + 1}`, texto: `Oi ${i + 1}` }));
      const aberto = await chamar(c, LOTE, { itens });
      assert.equal(Object.keys(formularioDe(aberto).requestedSchema.properties).length, 30);
      const r = await voltar(c, LOTE, { itens }, aberto, aceitar(Object.fromEntries(itens.flatMap((x, i) => [[`enviar_${i + 1}`, true], [`texto_${i + 1}`, x.texto]]))));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => p.caminho), itens.map((x) => `/${x.comentario_id}/replies`), "na ordem");
    });

    it("cada item passa pelas validações da ferramenta individual: comentário oculto, texto grande, janela fechada, privado repetido ou velho recusam o lote inteiro", async () => {
      const { c, formularios } = await cliente();
      m.graphFalsa.rota("GET", "/c2", { corpo: comentario("c2", { hidden: true }) });
      let r = await chamar(c, LOTE, DOIS);
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /^Item 2 \(resposta pública c2\): Esse comentário está oculto/);
      assert.match(textoDe(r), /O lote foi recusado antes do formulário\. Nada foi enviado\.$/);
      m.graphFalsa.rota("GET", "/c2", { corpo: comentario("c2") });

      r = await chamar(c, LOTE, { itens: [{ tipo: "dm", usuario_id: PESSOA, texto: "é".repeat(501) }] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Item 1 \(DM 17841400000000001\): Texto grande demais: 1002 bytes/);

      m.graphFalsa.rota("GET", "/conv1", { corpo: mensagemDaPessoa(30) });
      r = await chamar(c, LOTE, { itens: [ARGS.itens[0]!, ARGS.itens[1]!] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /^Item 2 \(DM 17841400000000001\): Fora da janela de 24 h/);
      m.graphFalsa.rota("GET", "/conv1", { corpo: mensagemDaPessoa(2) });

      m.graphFalsa.rota("GET", "/c4", { corpo: comentario("c4", { timestamp: data(Date.now() - 8 * 24 * H) }) });
      r = await chamar(c, LOTE, { itens: [ARGS.itens[2]!] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Item 1 \(resposta no privado c4\): Esse comentário tem mais de 7 dias/);
      m.graphFalsa.rota("GET", "/c4", { corpo: comentario("c4") });

      const { gravarRespondidoNoPrivado } = await import("../src/privados.ts");
      await gravarRespondidoNoPrivado(m.caminhoPrivados, "c4");
      r = await chamar(c, LOTE, { itens: [ARGS.itens[2]!] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Item 1 \(resposta no privado c4\): Esse comentário já recebeu uma resposta no privado/);

      assert.equal(formularios.length, 0);
      assert.equal(escritas().length, 0);
    });

    it("sem formulário o lote responde Bloqueado, sem criar pedido, sem ler a Graph e sem abrir a janela do Mac (nem com tela, nem sem nenhuma)", async () => {
      for (const comTela of [true, false]) {
        const { c } = await cliente({ comFormulario: false, comTela, moderno: false, manual: false });
        const r = await chamar(c, LOTE, ARGS);
        assert.equal(r.isError, true, `comTela ${comTela}`);
        assert.match(textoDe(r), /^Bloqueado: ig_responder_lote precisa do formulário do app .* não abre formulário\. Nada foi enviado, e nenhum cartão nem janela foi aberto\./);
        assert.match(textoDe(r), /só pela aba Code, com a cópia `instagram` do Claude Code/);
        assert.match(textoDe(r), /claude mcp add-json --scope user instagram '/);
        assert.equal(r.structuredContent, undefined, "sem cartão: não há pedido, id nem código");
        assert.equal(r._meta, undefined);
      }
      assert.equal(m.graphFalsa.pedidos.length, 0);
      assert.equal(janela.chamadas.length, 0, "a janela do Mac não abre");
      assert.equal(registro().length, 0);
    });

    it("não aponta para a tela: não é uma das dez ações com cartão", async () => {
      assert.ok(FERRAMENTAS_SO_COM_FORMULARIO.has(LOTE));
      assert.ok(!FERRAMENTAS_COM_FORMULARIO.has(LOTE));
      const { c } = await cliente({ comTela: true });
      const { tools } = await c.listTools();
      const t = tools.find((x) => x.name === LOTE)!;
      assert.ok(t, "o lote está na lista de ferramentas, em qualquer app");
      assert.equal((t._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri, undefined);
      assert.match(t.description ?? "", /formulário/);
      assert.match(t.description ?? "", /Bloqueado/);
    });
  });

  describe("conferências na hora do sim", () => {
    it("a janela de 24 h de uma DM fecha entre o formulário e o aceite: aparece como erro daquele item, e os outros seguem", async () => {
      const args = { itens: [ARGS.itens[0]!, ARGS.itens[1]!, ARGS.itens[3]!] };
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, args);
      assert.equal(aberto.resultType, "input_required", textoDe(aberto));
      // O dono demorou: a última mensagem da pessoa agora tem mais de 24 h.
      m.graphFalsa.rota("GET", "/conv1", { corpo: mensagemDaPessoa(25) });
      const r = await voltar(c, LOTE, args, aberto, aceitar({ enviar_1: true, texto_1: "Obrigado!", enviar_2: true, texto_2: "Oi, Fulano", enviar_3: true, texto_3: "Valeu!" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => p.caminho), ["/c1/replies", "/c2/replies"], "a DM não saiu; os comentários, sim");
      const itens = (r.structuredContent!.resultado as { itens: Array<Record<string, any>> }).itens;
      assert.deepEqual(itens.map((i) => i.estado), ["enviado", "erro", "enviado"]);
      assert.match(String(itens[1]!.erro), /Fora da janela de 24 h/);
      assert.match(textoDe(r), /Item 2 \(DM 17841400000000001\): erro: Fora da janela de 24 h/);
      const linha = registro().find((l) => l.via === LOTE && l.item === 2)!;
      assert.equal(linha.evento, "erro");
      assert.equal(linha.ferramenta, "ig_responder_dm");
      assert.equal(linha.confirmacao, "formulario");
    });

    it("o comentário recebe resposta no privado entre o formulário e o aceite: erro daquele item, nada sai para ele", async () => {
      const args = { itens: [ARGS.itens[2]!, ARGS.itens[0]!] };
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, args);
      const { gravarRespondidoNoPrivado } = await import("../src/privados.ts");
      await gravarRespondidoNoPrivado(m.caminhoPrivados, "c4");
      const r = await voltar(c, LOTE, args, aberto, aceitar({ enviar_1: true, texto_1: "Te chamei no direct", enviar_2: true, texto_2: "Obrigado!" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => p.caminho), ["/c1/replies"]);
      assert.match(textoDe(r), /Item 1 \(resposta no privado c4\): erro: Esse comentário já recebeu uma resposta no privado/);
    });

    it("um por um, na ordem, com o espaçador entre um item e o seguinte (relógio falso)", async () => {
      let t = 0;
      const esperas: number[] = [];
      m.ctx.espacador = criarEspacador({ agora: () => t, dormir: async (ms) => { esperas.push(ms); t += ms; } });
      const itens = ["c1", "c2", "c3"].map((id) => ({ tipo: "comentario", comentario_id: id, texto: `Oi ${id}` }));
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, { itens });
      assert.deepEqual(esperas, [], "a preparação de comentários não usa o espaçador");
      const r = await voltar(c, LOTE, { itens }, aberto, aceitar({ enviar_1: true, texto_1: "Oi c1", enviar_2: true, texto_2: "Oi c2", enviar_3: true, texto_3: "Oi c3" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(esperas, [500, 500], "espera antes do 2º e do 3º");
      assert.deepEqual(escritas().map((p) => p.caminho), ["/c1/replies", "/c2/replies", "/c3/replies"]);
    });
  });

  describe("0.6.1: envio rápido no lote", () => {
    it("DM e resposta no privado esperam o espaçador de envio (100 ms), comentário público o de 500 ms (relógio falso)", async () => {
      let t = 0;
      const esperasDeEnvio: number[] = [];
      m.ctx.espacadorEnvio = criarEspacador({ intervaloMs: 100, agora: () => t, dormir: async (ms) => { esperasDeEnvio.push(ms); t += ms; } });
      let tl = 0;
      const esperasDeLeitura: number[] = [];
      m.ctx.espacador = criarEspacador({ intervaloMs: 500, agora: () => tl, dormir: async (ms) => { esperasDeLeitura.push(ms); tl += ms; } });
      const itens = [{ tipo: "privado", comentario_id: "c3", texto: "Oi 3" }, { tipo: "privado", comentario_id: "c4", texto: "Oi 4" }, { tipo: "comentario", comentario_id: "c1", texto: "Oi 1" }, { tipo: "comentario", comentario_id: "c2", texto: "Oi 2" }];
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, { itens });
      const r = await voltar(c, LOTE, { itens }, aberto, aceitar({ enviar_1: true, texto_1: "Oi 3", enviar_2: true, texto_2: "Oi 4", enviar_3: true, texto_3: "Oi 1", enviar_4: true, texto_4: "Oi 2" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(esperasDeEnvio, [100], "os dois do privado: o 2º espera 100 ms");
      assert.deepEqual(esperasDeLeitura, [500], "os dois comentários públicos: o 2º espera 500 ms");
    });

    it("o contador de respostas no privado: a 701ª da hora vira item \"pulado\" com o motivo, e os outros itens seguem", async () => {
      const contador = criarContadorPorHora({ agora: () => agora });
      for (let i = 0; i < 699; i++) contador.tentar();
      m.ctx.privadosPorHora = contador;
      const itens = [{ tipo: "privado", comentario_id: "c3", texto: "Oi 3" }, { tipo: "privado", comentario_id: "c4", texto: "Oi 4" }, { tipo: "comentario", comentario_id: "c1", texto: "Oi 1" }];
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, { itens });
      const r = await voltar(c, LOTE, { itens }, aberto, aceitar({ enviar_1: true, texto_1: "Oi 3", enviar_2: true, texto_2: "Oi 4", enviar_3: true, texto_3: "Oi 1" }));
      assert.equal(r.isError, undefined, textoDe(r));
      const res = r.structuredContent!.resultado as Record<string, any>;
      assert.deepEqual(res.itens.map((i: any) => i.estado), ["enviado", "pulado", "enviado"]);
      assert.match(res.itens[1].motivo, /^Limite de 700 respostas no privado por hora atingido \(a Meta aceita 750 por hora/);
      assert.equal(res.enviados, 2);
      assert.equal(res.pulados, 1);
      assert.match(res.frase, /Lote: 2 respostas enviadas \(1 pulado\)/);
      assert.deepEqual(escritas().map((p) => p.caminho), [`/${IG}/messages`, "/c1/replies"], "o 701º não foi à Meta");
      assert.equal(registro().filter((l) => l.evento === "pulado").length, 1);
      assert.equal(contador.usadas(), 700);
    });
  });

  describe("quem confirma (as regras do ticket 01 valem para o lote)", () => {
    it("só a resposta do dono a um pedido aberto aqui confirma: outros argumentos, outra ferramenta, inventada e sem resposta são recusadas; três erradas cancelam; vencida e repetida também", async () => {
      const { c } = await cliente();
      const primeira = await chamar(c, LOTE, DOIS);
      const estado = String(primeira.requestState);
      assert.match(estado, /^ig1\.[0-9a-f]{8}\.[A-Za-z0-9_-]{43}$/);
      const resp = aceitar({ enviar_1: true, texto_1: "Obrigado!", enviar_2: true, texto_2: "Valeu!" });

      // A resposta não cabe nos argumentos do modelo.
      const pelosArgumentos = await chamar(c, LOTE, { ...DOIS, requestState: estado, inputResponses: resp });
      assert.equal(pelosArgumentos.isError, true);

      const recusas: Array<[string, Record<string, unknown>]> = [
        ["outros argumentos", { name: LOTE, arguments: { itens: [ARGS.itens[0]!] }, requestState: estado, inputResponses: resp }],
        ["outra ferramenta", { name: "ig_comentar_midia", arguments: { midia_id: "M1", texto: "x" }, requestState: estado, inputResponses: resp }],
        ["sem pedido", { name: LOTE, arguments: DOIS, requestState: `ig1.00000000.${"A".repeat(43)}`, inputResponses: resp }],
        ["sem resposta", { name: LOTE, arguments: DOIS, requestState: estado }],
      ];
      for (const [nome, params] of recusas) {
        const r = await chamadaCrua(c, params);
        assert.equal(r.isError, true, `${nome}: ${JSON.stringify(r)}`);
        assert.match(JSON.stringify(r), /Nada foi enviado/, nome);
      }
      assert.equal(escritas().length, 0);
      // Três recusas do pedido de verdade (argumentos, sem resposta e... a terceira cancela).
      assert.equal(m.ctx.pedidos.estado(idDoPedido(primeira)), "cancelado");
      const tarde = await voltar(c, LOTE, DOIS, primeira, resp);
      assert.equal(tarde.isError, true);
      assert.equal(escritas().length, 0);

      // Outro pedido: vale uma vez só, e não vale depois dos 10 minutos.
      const outra = await chamar(c, LOTE, DOIS);
      const ok = await voltar(c, LOTE, DOIS, outra, resp);
      assert.equal(ok.isError, undefined, textoDe(ok));
      assert.equal(escritas().length, 2);
      assert.equal((await voltar(c, LOTE, DOIS, outra, resp)).isError, true);
      assert.equal(escritas().length, 2);
      const vencendo = await chamar(c, LOTE, DOIS);
      agora += VALIDADE_MS + 1;
      const vencida = await voltar(c, LOTE, DOIS, vencendo, resp);
      assert.equal(vencida.isError, true);
      assert.match(JSON.stringify(vencida), /venceu/);
      assert.equal(escritas().length, 2);
    });

    it("código de cartão não confirma pedido do lote, e o pedido do lote não se cancela por ig_cancelar", async () => {
      const { c } = await cliente();
      const aberto = await chamar(c, LOTE, DOIS);
      const id = idDoPedido(aberto);
      const porCodigo = await chamar(c, "ig_confirmar", { id, codigo: "0".repeat(32) });
      assert.equal(porCodigo.isError, true);
      assert.match(textoDe(porCodigo), /se confirma no formulário do app, não por código/);
      const cancelar = await chamar(c, "ig_cancelar", { id });
      assert.match(textoDe(cancelar), /é do formulário do app/);
      assert.equal(escritas().length, 0);
    });

    it("texto marcado vazio, grande demais (em bytes) ou com cara de token: o pedido acaba e nada vai", async () => {
      const { c } = await cliente();
      const casos: Array<[string, Record<string, unknown>, RegExp]> = [
        ["vazio", { enviar_1: true, texto_1: "   ", enviar_2: true, texto_2: "Valeu!" }, /Item 1 \(resposta pública c1\): O texto está vazio/],
        ["segredo", { enviar_1: true, texto_1: "Obrigado!", enviar_2: true, texto_2: "Valeu EAAGm0PX4ZCpsBAKZCtokenmuitolongo123456789" }, /segredo/],
      ];
      for (const [nome, conteudo, esperado] of casos) {
        const aberto = await chamar(c, LOTE, DOIS);
        const r = await voltar(c, LOTE, DOIS, aberto, aceitar(conteudo));
        assert.equal(r.isError, true, nome);
        assert.match(textoDe(r), esperado, nome);
        assert.match(textoDe(r), /Nada foi enviado; peça de novo/, nome);
        assert.equal(escritas().length, 0, nome);
        assert.equal(m.ctx.pedidos.estado(idDoPedido(aberto)), "cancelado", nome);
      }
      // Em bytes: 501 letras com acento passam de 1000 bytes na DM.
      const dm = { itens: [{ tipo: "dm", usuario_id: PESSOA, texto: "Oi" }] };
      const aberto = await chamar(c, LOTE, dm);
      const r = await voltar(c, LOTE, dm, aberto, aceitar({ enviar_1: true, texto_1: "é".repeat(501) }));
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Item 1 \(DM 17841400000000001\): Texto grande demais: 1002 bytes/);
      assert.equal(escritas().length, 0);
    });

    it("um formulário que volta sem a caixa ou sem o texto de um item é recusado, e nada vai", async () => {
      const { c } = await cliente();
      for (const conteudo of [{ texto_1: "Obrigado!", enviar_2: true, texto_2: "Valeu!" }, { enviar_1: true, enviar_2: true, texto_2: "Valeu!" }, { enviar_1: "sim", texto_1: "Obrigado!", enviar_2: true, texto_2: "Valeu!" }]) {
        const aberto = await chamar(c, LOTE, DOIS);
        const r = await voltar(c, LOTE, DOIS, aberto, aceitar(conteudo));
        assert.equal(r.isError, true, JSON.stringify(conteudo));
        assert.match(textoDe(r), /O formulário voltou sem/);
      }
      assert.equal(escritas().length, 0);
    });
  });

  describe("perfis e roteiros", () => {
    async function listar(env: Record<string, string | undefined>) {
      const { cliente: cl, fechar } = await conectarCliente(m.ctx, { servidor: { politica: lerPolitica(env), pastaDoPerfil: join(tmpdir(), "ig-lote-sem-perfil") } });
      try {
        const { tools } = await cl.listTools();
        const { prompts } = await cl.listPrompts();
        const textos: Record<string, string> = {};
        for (const p of prompts) textos[p.name] = ((await cl.getPrompt({ name: p.name, arguments: { briefing: "x", arquivo: "x", usuarios: "x" } })).messages[0]!.content as { text: string }).text;
        return { nomes: tools.map((t) => t.name), prompts: prompts.map((p) => p.name), textos };
      } finally {
        await fechar();
      }
    }

    it("o lote responde a comentários e a DMs: some se qualquer um dos dois grupos faltar ou for só leitura", async () => {
      assert.ok((await listar({})).nomes.includes(LOTE));
      assert.ok((await listar({ IG_PERFIL: "atendimento" })).nomes.includes(LOTE));
      assert.ok(!(await listar({ IG_PERFIL: "publicar" })).nomes.includes(LOTE), "o perfil publicar não tem DMs");
      assert.ok(!(await listar({ IG_PERFIL: "leitura" })).nomes.includes(LOTE));
      assert.ok(!(await listar({ IG_GRUPOS_SO_LEITURA: "dms" })).nomes.includes(LOTE));
      assert.ok(!(await listar({ IG_GRUPOS_SO_LEITURA: "comentarios" })).nomes.includes(LOTE));
      assert.ok((await listar({ IG_GRUPOS_SO_LEITURA: "insights" })).nomes.includes(LOTE));
    });

    it("os roteiros de triagem de comentários e da caixa de DMs passam a propor o lote (onde ele existe) e continuam como eram onde não existe", async () => {
      const completo = await listar({});
      const triagem = completo.textos.ig_triagem_de_comentarios!;
      assert.match(triagem, /proponha ig_responder_lote: um formulário só/);
      assert.match(triagem, /`comentario`.*`privado`/);
      assert.match(triagem, /Bloqueado/);
      const caixa = completo.textos.ig_caixa_de_dms!;
      assert.match(caixa, /proponha ig_responder_lote: um formulário só/);
      assert.match(caixa, /`dm`/);
      assert.match(caixa, /ig_responder_dm/);

      // Sem as DMs (perfil publicar) ou só leitura em DMs, o lote não existe e o texto não o cita.
      for (const env of [{ IG_GRUPOS_SO_LEITURA: "dms" }, { IG_PERFIL: "leitura" }, { IG_PERFIL: "publicar" }]) {
        const sem = await listar(env);
        for (const [nome, texto] of Object.entries(sem.textos)) assert.doesNotMatch(texto, /ig_responder_lote/, `${nome} ${JSON.stringify(env)}`);
      }
      // O texto de antes continua onde o lote não existe: a triagem ainda manda responder pelas ferramentas individuais.
      const semDms = await listar({ IG_GRUPOS_SO_LEITURA: "dms" });
      assert.ok(semDms.prompts.includes("ig_triagem_de_comentarios"));
    });
  });
});
