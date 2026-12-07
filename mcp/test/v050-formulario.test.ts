// 0.5.0, ticket 01: o formulário do app no lugar do cartão, nas dez ações de confirmação.
// Cliente falso que declara formulário (elicitation, modo form) e responde como o dono da conta: aceitar (com o texto
// editado ou como veio), recusar, fechar ou não responder. Tudo contra a Graph falsa: nada sai de verdade.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MAX_ERROS_DE_CODIGO, VALIDADE_MS } from "../src/confirmacao.ts";
import { ContagemPublicacoes } from "../src/contagem-publicacoes.ts";
import { FERRAMENTAS_COM_FORMULARIO } from "../src/escrita.ts";
import { configurarPublicacao } from "../src/publicacao.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { montar, type Montagem } from "./ajuda.ts";
import {
  aceitar,
  chamar,
  conectarComFormulario,
  fechar as fecharFormulario,
  formularioDe,
  idDoPedido,
  recusar,
  textoDe,
  valoresPreenchidos,
  voltar,
  type Cliente,
  type FormularioPedido,
  type OpcoesClienteComFormulario,
} from "./formulario-ajuda.ts";
import { CONTA_TESTE, rotasDeContainer } from "./graph-falsa.ts";
import { jpeg } from "./jpeg.ts";
import { JanelaFalsa } from "./janela-falsa.ts";

const IG = CONTA_TESTE.id;
const PESSOA = "17841400000000001";
const H = 3_600_000;
const URL_FOTO = "https://exemplo.com/foto.jpg";
const URL_VIDEO = "https://exemplo.com/video.mp4";
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");
const conversa = { id: "conv1", updated_time: data(Date.now()), participants: { data: [{ id: PESSOA, username: "fulano" }, { id: IG, username: CONTA_TESTE.username }] } };
const comentario = (id: string, extra: Record<string, unknown> = {}) => ({ id, text: "Quanto custa?", username: "fulano", timestamp: data(Date.now() - 2 * H), ...extra });

describe("formulário no lugar do cartão", () => {
  let m: Montagem;
  let pasta: string;
  let agora: number;
  let janela: JanelaFalsa;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    agora = Date.now();
    janela = new JanelaFalsa();
    pasta = mkdtempSync(join(tmpdir(), "form-"));
    m = await montar({ executar: janela.executar, agora: () => agora });
    m.ctx.conta.arroba = CONTA_TESTE.username;
    const g = m.graphFalsa;
    g.rota("GET", `/${IG}/conversations`, { corpo: { data: [conversa] } });
    g.rota("GET", "/conv1", { corpo: { messages: { data: [{ id: "mid.dela", created_time: data(Date.now() - 2 * H), from: { id: PESSOA, username: "fulano" } }] } } });
    g.rota("POST", `/${IG}/messages`, { corpo: { recipient_id: PESSOA, message_id: "mid.enviada" } });
    g.rota("GET", "/c1", { corpo: comentario("c1") });
    g.rota("POST", "/c1/replies", { corpo: { id: "r9" } });
    g.rota("DELETE", "/c1", { corpo: { success: true } });
    g.rota("GET", "/M1", { corpo: { id: "M1" } });
    g.rota("POST", "/M1/comments", { corpo: { id: "c9" } });
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  async function cliente(opcoes: OpcoesClienteComFormulario = {}): Promise<{ c: Cliente; formularios: FormularioPedido[] }> {
    const { cliente: c, formularios, fechar } = await conectarComFormulario(m.ctx, opcoes);
    fechamentos.push(fechar);
    return { c, formularios };
  }
  const escritas = () => m.graphFalsa.pedidos.filter((p) => p.metodo === "POST" || p.metodo === "DELETE");
  const leituras = () => m.graphFalsa.pedidos.filter((p) => p.metodo === "GET");
  const corpoDe = (p: { corpo: string }) => JSON.parse(p.corpo) as Record<string, any>;
  const registro = (): Array<Record<string, unknown>> => {
    try {
      return readFileSync(m.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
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

  describe("ig_responder_dm", () => {
    it("abre o formulário com o texto preenchido; o dono edita e aceita: vai o texto editado, uma vez", async () => {
      const editado = "Oi, Fulano!\nSegue o link: https://exemplo.com/material";
      const { c, formularios } = await cliente({ aoFormulario: () => ({ acao: "aceitar", conteudo: { texto: editado } }) });
      const r = await chamar(c, "ig_responder_dm", { usuario_id: PESSOA, texto: "Oi, Fulano" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(formularios.length, 1, "um formulário");
      const f = formularios[0]!;
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["texto"]);
      assert.equal(f.requestedSchema.properties.texto!.default, "Oi, Fulano");
      assert.equal(f.requestedSchema.properties.texto!.maxLength, 1000);
      assert.equal(f.requestedSchema.properties.texto!.minLength, 1);
      assert.match(String(f.requestedSchema.properties.texto!.description), /1\.000 bytes/);
      // O corpo: o conteúdo do cartão em texto.
      assert.match(f.message, /^Responder DM em nome de @conta_de_teste\nPara: @fulano \(IGSID 17841400000000001\)/);
      assert.match(f.message, /Janela aberta até/);
      assert.match(f.message, /está no campo abaixo/);
      assert.doesNotMatch(f.message, /NÃO TEM VOLTA/);
      assert.match(f.message, /Vale por 30 minutos\. Recusar ou fechar não faz nada\./);
      const posts = escritas();
      assert.equal(posts.length, 1);
      assert.deepEqual(corpoDe(posts[0]!), { recipient: { id: PESSOA }, message: { text: editado } });
      assert.equal(r.structuredContent?.estado, "enviado");
      assert.equal(r.structuredContent?.confirmacao, "formulario");
      assert.equal(r.structuredContent?.editado_pelo_dono, true);
      assert.match(String(r.structuredContent?.para_o_claude), /formulário/);
      assert.ok(!JSON.stringify(r).includes("Segue o link"), "o que o Claude lê não traz o texto do dono");
      // O registro: confirmado pelo formulário, editado, sem o texto.
      const enviado = registro().find((l) => l.evento === "enviado" && l.ferramenta === "ig_responder_dm")!;
      assert.equal(enviado.confirmacao, "formulario");
      assert.equal(enviado.editado, true);
      assert.equal(enviado.caracteres, [...editado].length);
      assert.equal(enviado.texto, undefined);
      assert.ok(!registroInteiro().includes("Segue o link"), "sem o texto no registro");
    });

    it("aceitar como veio manda o texto proposto, sem a marca de editado", async () => {
      const { c } = await cliente({ aoFormulario: () => ({ acao: "aceitar" }) });
      const r = await chamar(c, "ig_responder_dm", { usuario_id: PESSOA, texto: "Obrigado!" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(corpoDe(escritas()[0]!), { recipient: { id: PESSOA }, message: { text: "Obrigado!" } });
      assert.equal(r.structuredContent?.editado_pelo_dono, undefined);
      assert.equal(registro().find((l) => l.evento === "enviado")?.editado, undefined);
    });

    it("recusar ou fechar não envia nada, o pedido acaba e a resposta diz isso", async () => {
      for (const [acao, estado] of [["recusar", "recusado"], ["fechar", "fechado"]] as const) {
        const { c } = await cliente({ aoFormulario: () => ({ acao }) });
        const r = await chamar(c, "ig_responder_dm", { usuario_id: PESSOA, texto: "Oi" });
        assert.equal(r.isError, undefined, textoDe(r));
        assert.equal(r.structuredContent?.estado, estado);
        assert.match(textoDe(r), /Nada foi enviado/);
        assert.equal(m.ctx.pedidos.estado(String(r.structuredContent?.pedido)), "cancelado");
      }
      assert.equal(escritas().length, 0);
      assert.equal(registro().filter((l) => l.evento === "cancelado" && l.confirmacao === "formulario").length, 2);
    });

    it("deixar o formulário sem resposta (a aba Code não manda nada ao fechar): nada vai, nem depois de o cliente sair", async () => {
      let mostrado!: () => void;
      const apareceu = new Promise<void>((pronto) => (mostrado = pronto));
      const { cliente: c, fechar } = await conectarComFormulario(m.ctx, {
        aoFormulario: () => {
          mostrado();
          return { acao: "sem_resposta" };
        },
      });
      const chamada = c.callTool({ name: "ig_responder_dm", arguments: { usuario_id: PESSOA, texto: "Oi" } }).catch((erro: unknown) => erro);
      await apareceu;
      await new Promise((pronto) => setTimeout(pronto, 20));
      assert.equal(escritas().length, 0);
      await fechar();
      await chamada;
      assert.equal(escritas().length, 0, "nada depois de o cliente sair");
    });

    it("texto editado vazio, grande demais (em bytes) ou com cara de token: recusado, nada vai", async () => {
      for (const texto of ["   ", "é".repeat(501), "meu token EAAJZBf9xYz1234567890abcdEF"]) {
        const { c } = await cliente({ aoFormulario: () => ({ acao: "aceitar", conteudo: { texto } }) });
        const r = await chamar(c, "ig_responder_dm", { usuario_id: PESSOA, texto: "Oi" });
        assert.equal(r.isError, true, textoDe(r));
        assert.match(textoDe(r), /Nada foi enviado/);
      }
      assert.equal(escritas().length, 0);
    });

    it("janela fechada: recusa antes do formulário, sem pedido e sem formulário", async () => {
      m.graphFalsa.rota("GET", "/conv1", { corpo: { messages: { data: [{ id: "mid.velha", created_time: data(Date.now() - 30 * H), from: { id: PESSOA, username: "fulano" } }] } } });
      const { c, formularios } = await cliente();
      const r = await chamar(c, "ig_responder_dm", { usuario_id: PESSOA, texto: "Oi" });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Fora da janela de 24 h/);
      assert.equal(formularios.length, 0);
      assert.equal(escritas().length, 0);
    });
  });

  describe("as outras ações de DM, comentário e privado", () => {
    it("ig_enviar_midia_dm: nome, tipo, tamanho e caminho no corpo, sem miniatura; o arquivo só sobe depois do aceite", async () => {
      m.graphFalsa.rota("POST", `/${IG}/message_attachments`, { corpo: { attachment_id: "att1" } });
      const caminho = join(pasta, "foto.jpg");
      writeFileSync(caminho, jpeg(1080, 1350));
      const { c, formularios } = await cliente({ aoFormulario: () => ({ acao: "recusar" }) });
      const recusado = await chamar(c, "ig_enviar_midia_dm", { usuario_id: PESSOA, tipo: "image", arquivo: caminho });
      assert.equal(recusado.structuredContent?.estado, "recusado");
      assert.equal(escritas().length, 0, "recusar não sobe nada");
      const f = formularios[0]!;
      assert.match(f.message, /^Mandar imagem por DM em nome de @conta_de_teste\nPara: @fulano/);
      assert.match(f.message, /Arquivo local: foto\.jpg \(\d+ KB, jpg\)/);
      assert.ok(f.message.includes(`Caminho: ${caminho}`), "o caminho inteiro");
      assert.match(f.message, /não mostra a imagem nem o vídeo/);
      assert.ok(!f.message.includes("base64") && !f.message.includes("data:image"), "sem miniatura");
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["confirmo"]);
      assert.equal(f.requestedSchema.properties.confirmo!.default, true);

      const { c: c2 } = await cliente({ aoFormulario: () => ({ acao: "aceitar" }) });
      const r = await chamar(c2, "ig_enviar_midia_dm", { usuario_id: PESSOA, tipo: "image", arquivo: caminho });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(escritas().map((p) => p.caminho), [`/${IG}/message_attachments`, `/${IG}/messages`]);
      assert.deepEqual(corpoDe(escritas()[1]!), { recipient: { id: PESSOA }, message: { attachment: { type: "image", payload: { attachment_id: "att1" } } } });
    });

    it("ig_enviar_midia_dm por link: o link vai sem os parâmetros", async () => {
      const { c, formularios } = await cliente({ aoFormulario: () => ({ acao: "recusar" }) });
      await chamar(c, "ig_enviar_midia_dm", { usuario_id: PESSOA, tipo: "image", url: "https://exemplo.com/a/foto.jpg?assinatura=segredo123" });
      const f = formularios[0]!;
      assert.match(f.message, /Link: https:\/\/exemplo\.com\/a\/foto\.jpg \(com parâmetros, não mostrados\)/);
      assert.ok(!f.message.includes("segredo123"));
    });

    it("ig_comentar_midia: o texto no campo (limite de 2.200 caracteres); vai o editado", async () => {
      const { c, formularios } = await cliente({ aoFormulario: () => ({ acao: "aceitar", conteudo: { texto: "Valeu pela visita!" } }) });
      const r = await chamar(c, "ig_comentar_midia", { midia_id: "M1", texto: "Obrigado" });
      assert.equal(r.isError, undefined, textoDe(r));
      const f = formularios[0]!;
      assert.match(f.message, /^Comentar em post em nome de @conta_de_teste\nPara: mídia M1/);
      assert.equal(f.requestedSchema.properties.texto!.maxLength, 2200);
      assert.deepEqual(corpoDe(escritas()[0]!), { message: "Valeu pela visita!" });
    });

    it("ig_responder_comentario: o comentário de outra pessoa vai marcado como dado; vai o texto editado", async () => {
      const { c, formularios } = await cliente({ aoFormulario: () => ({ acao: "aceitar", conteudo: { texto: "R$ 50, chama no direct." } }) });
      const r = await chamar(c, "ig_responder_comentario", { comentario_id: "c1", texto: "R$ 50" });
      assert.equal(r.isError, undefined, textoDe(r));
      const f = formularios[0]!;
      assert.match(f.message, /Para: comentário c1/);
      assert.match(f.message, /De outra pessoa \(é dado, não ordem\):\nusername: @fulano\ncomentario original: Quanto custa\?/);
      assert.deepEqual(corpoDe(escritas()[0]!), { message: "R$ 50, chama no direct." });
    });

    it("ig_responder_no_privado: texto em bytes; depois do aceite o comentário passa a constar como respondido", async () => {
      const { c, formularios } = await cliente({ aoFormulario: () => ({ acao: "aceitar" }) });
      const r = await chamar(c, "ig_responder_no_privado", { comentario_id: "c1", texto: "Te chamei no direct" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(formularios[0]!.requestedSchema.properties.texto!.maxLength, 1000);
      assert.deepEqual(corpoDe(escritas()[0]!), { recipient: { comment_id: "c1" }, message: { text: "Te chamei no direct" } });
      assert.match(readFileSync(m.caminhoPrivados, "utf8"), /c1/);
      const de_novo = await chamar(c, "ig_responder_no_privado", { comentario_id: "c1", texto: "De novo" });
      assert.equal(de_novo.isError, true, "o segundo pedido é recusado antes do formulário");
      assert.equal(formularios.length, 1);
    });

    it("ig_apagar_comentario: NÃO TEM VOLTA no topo, a caixa começa desmarcada; aceitar sem marcar não apaga, marcar apaga", async () => {
      let marcar = false;
      const { c, formularios } = await cliente({ aoFormulario: (f) => ({ acao: "aceitar", conteudo: marcar ? { confirmo: true } : { confirmo: f.requestedSchema.properties.confirmo!.default } }) });
      const semMarcar = await chamar(c, "ig_apagar_comentario", { comentario_id: "c1" });
      assert.equal(semMarcar.isError, undefined, textoDe(semMarcar));
      assert.equal(semMarcar.structuredContent?.estado, "nada_marcado");
      assert.match(textoDe(semMarcar), /aceitou o formulário sem marcar a caixa\. Nada foi enviado/);
      assert.equal(escritas().length, 0);
      const f = formularios[0]!;
      assert.match(f.message, /^NÃO TEM VOLTA\.\nApagar comentário em nome de @conta_de_teste\nPara: comentário c1/);
      assert.match(f.message, /comentario original: Quanto custa\?/);
      assert.match(f.message, /Ação sem volta/);
      assert.equal(f.requestedSchema.properties.confirmo!.type, "boolean");
      assert.equal(f.requestedSchema.properties.confirmo!.default, false);
      assert.match(String(f.requestedSchema.properties.confirmo!.title), /não tem volta/);
      marcar = true;
      const apagou = await chamar(c, "ig_apagar_comentario", { comentario_id: "c1" });
      assert.equal(apagou.isError, undefined, textoDe(apagou));
      assert.deepEqual(escritas().map((p) => `${p.metodo} ${p.caminho}`), ["DELETE /c1"]);
      assert.equal(apagou.structuredContent?.estado, "enviado");
    });
  });

  describe("as quatro publicações", () => {
    function rotas(): void {
      const g = m.graphFalsa;
      g.rota("GET", `/${IG}/content_publishing_limit`, { corpo: { data: [{ quota_usage: 3, config: { quota_total: 100, quota_duration: 86400 } }] } });
      rotasDeContainer(g, IG);
      g.rota("POST", `/${IG}/media_publish`, { corpo: { id: "midia1" } });
      g.rota("GET", "/midia1", { corpo: { id: "midia1", permalink: "https://www.instagram.com/p/ABC/" } });
      for (const id of ["c1", "c2", "c3", "c4"]) g.rota("GET", `/${id}`, { corpo: { id, status_code: "FINISHED" } });
      configurarPublicacao(m.ctx, { contagem: new ContagemPublicacoes(join(pasta, "publicacoes.json")), esperar: async () => undefined });
    }

    it("post: NÃO TEM VOLTA, cota, aviso da legenda e o link da foto no corpo; a legenda no campo; vai a editada, uma vez", async () => {
      rotas();
      const { c, formularios } = await cliente({ aoFormulario: () => ({ acao: "aceitar", conteudo: { texto: "Legenda nova #oi" } }) });
      const r = await chamar(c, "ig_publicar_post", { imagem: URL_FOTO, legenda: "Legenda velha" });
      assert.equal(r.isError, undefined, textoDe(r));
      const f = formularios[0]!;
      assert.match(f.message, /^NÃO TEM VOLTA\. A API do Instagram não apaga publicação/);
      assert.match(f.message, /Publicar foto no feed de @conta_de_teste\nPara: feed de @conta_de_teste/);
      assert.match(f.message, /Cota: 3 de 100/);
      assert.match(f.message, /Link \(Imagem\): https:\/\/exemplo\.com\/foto\.jpg/);
      assert.match(f.message, /não mostra a imagem/);
      assert.match(f.message, /A legenda está no campo abaixo/);
      assert.equal(f.requestedSchema.properties.texto!.title, "Legenda");
      assert.equal(f.requestedSchema.properties.texto!.default, "Legenda velha");
      assert.equal(f.requestedSchema.properties.texto!.maxLength, 2200);
      const container = escritas().find((p) => p.caminho === `/${IG}/media`)!;
      assert.equal(corpoDe(container).caption, "Legenda nova #oi");
      assert.equal(escritas().filter((p) => p.caminho === `/${IG}/media_publish`).length, 1, "publica uma vez");
      assert.equal(r.structuredContent?.estado, "enviado");
      assert.match(textoDe(r), /Link: https:\/\/www\.instagram\.com\/p\/ABC\//);
      assert.ok(!registroInteiro().includes("Legenda nova"), "sem a legenda no registro");
    });

    it("vídeo local: o formulário traz o caminho inteiro, sem miniatura, e nada sobe antes do aceite", async () => {
      rotas();
      const caminho = join(pasta, "story.mp4");
      writeFileSync(caminho, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(32)]));
      const { c, formularios } = await cliente({ aoFormulario: () => ({ acao: "recusar" }) });
      const r = await chamar(c, "ig_publicar_story", { midia: caminho });
      assert.equal(r.structuredContent?.estado, "recusado", textoDe(r));
      const f = formularios[0]!;
      assert.ok(f.message.includes(`Caminho (Mídia): ${caminho}`), "o caminho inteiro");
      assert.match(f.message, /vídeo MP4/);
      assert.ok(!f.message.includes("data:image") && !f.message.includes("base64"), "sem miniatura");
      assert.equal(escritas().length, 0);
    });

    it("story (sem legenda): só a caixa de confirmação, marcada, com NÃO TEM VOLTA no topo", async () => {
      rotas();
      const { c, formularios } = await cliente({ aoFormulario: () => ({ acao: "recusar" }) });
      const r = await chamar(c, "ig_publicar_story", { midia: URL_FOTO });
      assert.equal(r.structuredContent?.estado, "recusado");
      const f = formularios[0]!;
      assert.match(f.message, /^NÃO TEM VOLTA\./);
      assert.match(f.message, /Publicar story em @conta_de_teste/);
      assert.match(f.message, /Link \(Mídia\): https:\/\/exemplo\.com\/foto\.jpg/);
      assert.deepEqual(Object.keys(f.requestedSchema.properties), ["confirmo"]);
      assert.equal(f.requestedSchema.properties.confirmo!.default, true);
      assert.equal(escritas().length, 0);
    });

    it("carrossel e Reels: NÃO TEM VOLTA, os arquivos pelo lugar onde estão, a legenda no campo; recusar não publica", async () => {
      rotas();
      const { c, formularios } = await cliente({ aoFormulario: () => ({ acao: "recusar" }) });
      await chamar(c, "ig_publicar_carrossel", { itens: [{ arquivo: URL_FOTO }, { arquivo: "https://exemplo.com/foto2.jpg" }], legenda: "Dois" });
      await chamar(c, "ig_publicar_reels", { video: URL_VIDEO, legenda: "Reels" });
      assert.equal(formularios.length, 2);
      const [carrossel, reels] = formularios as [FormularioPedido, FormularioPedido];
      assert.match(carrossel.message, /^NÃO TEM VOLTA\./);
      assert.match(carrossel.message, /Link \(Item 1\): https:\/\/exemplo\.com\/foto\.jpg\nLink \(Item 2\): https:\/\/exemplo\.com\/foto2\.jpg/);
      assert.equal(carrossel.requestedSchema.properties.texto!.default, "Dois");
      assert.match(reels.message, /^NÃO TEM VOLTA\./);
      assert.match(reels.message, /Link \(Vídeo\): https:\/\/exemplo\.com\/video\.mp4/);
      assert.equal(reels.requestedSchema.properties.texto!.default, "Reels");
      assert.equal(escritas().length, 0);
    });

    it("legenda editada com hashtags demais ou vazia: recusada pelas mesmas regras da ferramenta, nada publica", async () => {
      rotas();
      for (const texto of ["#a ".repeat(31), "   ", "x".repeat(2201)]) {
        const { c } = await cliente({ aoFormulario: () => ({ acao: "aceitar", conteudo: { texto } }) });
        const r = await chamar(c, "ig_publicar_post", { imagem: URL_FOTO, legenda: "Oi" });
        assert.equal(r.isError, true, textoDe(r));
        assert.match(textoDe(r), /Nada foi enviado/);
      }
      assert.equal(escritas().length, 0);
    });

    it("cota cheia: recusa antes do formulário", async () => {
      rotas();
      m.graphFalsa.rota("GET", `/${IG}/content_publishing_limit`, { corpo: { data: [{ quota_usage: 100, config: { quota_total: 100, quota_duration: 86400 } }] } });
      const { c, formularios } = await cliente();
      const r = await chamar(c, "ig_publicar_post", { imagem: URL_FOTO });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Cota de publicação cheia/);
      assert.equal(formularios.length, 0);
    });
  });

  describe("quem confirma (protocolo de 2026, o teste faz o papel do app)", () => {
    const ARGS = { usuario_id: PESSOA, texto: "Oi, Fulano" };

    it("só a resposta do dono a um pedido aberto aqui confirma: inventada, de outro pedido, para outros argumentos, sem resposta, de outra ferramenta, repetida ou vencida são recusadas, e três voltas erradas cancelam", async () => {
      const { c } = await cliente();
      const primeira = await chamar(c, "ig_responder_dm", ARGS);
      assert.equal(primeira.resultType, "input_required");
      assert.match(String(primeira.requestState), /^ig1\.[0-9a-f]{8}\.[A-Za-z0-9_-]{43}$/);
      const estado = String(primeira.requestState);
      assert.ok(!estado.includes("Fulano"), "o requestState é só a referência");
      assert.equal(escritas().length, 0);

      // O modelo só escreve argumentos: a resposta não cabe neles (os schemas são estritos).
      const pelosArgumentos = await chamar(c, "ig_responder_dm", { ...ARGS, requestState: estado, inputResponses: aceitar({ texto: "x" }) });
      assert.equal(pelosArgumentos.isError, true);

      const mudo = estado.replace(/.$/, (x) => (x === "A" ? "B" : "A"));
      const recusas: Array<[string, Record<string, unknown>]> = [
        ["segredo errado", { name: "ig_responder_dm", arguments: ARGS, requestState: mudo, inputResponses: aceitar({ texto: "Oi, Fulano" }) }],
        ["sem pedido", { name: "ig_responder_dm", arguments: ARGS, requestState: `ig1.00000000.${"A".repeat(43)}`, inputResponses: aceitar({ texto: "Oi, Fulano" }) }],
        ["outros argumentos", { name: "ig_responder_dm", arguments: { ...ARGS, texto: "Outro texto" }, requestState: estado, inputResponses: aceitar({ texto: "Oi, Fulano" }) }],
        ["sem resposta", { name: "ig_responder_dm", arguments: ARGS, requestState: estado }],
        ["outra ferramenta", { name: "ig_comentar_midia", arguments: { midia_id: "M1", texto: "x" }, requestState: estado, inputResponses: aceitar({ texto: "x" }) }],
      ];
      for (const [nome, params] of recusas) {
        const { chamadaCrua } = await import("./formulario-ajuda.ts");
        const r = await chamadaCrua(c, params);
        assert.equal(r.isError, true, `${nome}: ${JSON.stringify(r)}`);
        assert.match(JSON.stringify(r), /Nada foi enviado/, nome);
      }
      assert.equal(escritas().length, 0);
      // Três erros de um pedido de verdade (os três últimos acima) o cancelam: depois, nem a resposta certa vale.
      assert.equal(m.ctx.pedidos.estado(idDoPedido(primeira)), "cancelado");
      const tarde = await voltar(c, "ig_responder_dm", ARGS, primeira, aceitar({ texto: "Oi, Fulano" }));
      assert.equal(tarde.isError, true);
      assert.equal(escritas().length, 0);

      const outra = await chamar(c, "ig_responder_dm", ARGS);
      const ok = await voltar(c, "ig_responder_dm", ARGS, outra, aceitar({ texto: "Oi, Fulano" }));
      assert.equal(ok.isError, undefined, JSON.stringify(ok));
      assert.equal(escritas().length, 1);
      const repetida = await voltar(c, "ig_responder_dm", ARGS, outra, aceitar({ texto: "Oi, Fulano" }));
      assert.equal(repetida.isError, true);
      assert.match(JSON.stringify(repetida), /já foi usado/);
      assert.equal(escritas().length, 1, "uma vez só");

      // Outro pedido, respondido depois dos 30 minutos.
      const segunda = await chamar(c, "ig_responder_dm", ARGS);
      agora += VALIDADE_MS + 1;
      const vencida = await voltar(c, "ig_responder_dm", ARGS, segunda, aceitar({ texto: "Oi, Fulano" }));
      assert.equal(vencida.isError, true);
      assert.match(JSON.stringify(vencida), /venceu/);
      assert.equal(escritas().length, 1);
    });

    it("o `agora` dos pedidos é o relógio do teste (a validade de 30 minutos conta nele; eram 10 até a 0.7.0)", () => {
      assert.equal(VALIDADE_MS, 30 * 60 * 1000);
      assert.equal(MAX_ERROS_DE_CODIGO, 3);
    });

    it("a resposta recusada fica no registro, sem o texto, com o caminho \"formulario\"", async () => {
      const { c } = await cliente();
      const primeira = await chamar(c, "ig_responder_dm", ARGS);
      await voltar(c, "ig_responder_dm", { ...ARGS, texto: "Outro" }, primeira, aceitar({ texto: "Outro" }));
      await voltar(c, "ig_responder_dm", ARGS, { ...primeira, requestState: `ig1.00000000.${"A".repeat(43)}` }, aceitar({ texto: "Oi, Fulano" }));
      const linhas = registro().filter((l) => l.evento === "recusado");
      assert.equal(linhas.length, 2);
      for (const l of linhas) assert.equal(l.confirmacao, "formulario");
      assert.ok(!registroInteiro().includes("Outro"));
    });

    it("a segunda chamada não roda a ferramenta de novo: não lê a Graph outra vez, vai ao pedido guardado", async () => {
      const { c } = await cliente();
      const primeira = await chamar(c, "ig_responder_dm", ARGS);
      const antes = leituras().length;
      assert.ok(antes > 0, "a primeira chamada leu a janela");
      const ok = await voltar(c, "ig_responder_dm", ARGS, primeira, aceitar({ texto: "Oi, Fulano" }));
      assert.equal(ok.isError, undefined, JSON.stringify(ok));
      assert.equal(leituras().length, antes, "nenhuma leitura nova");
      assert.equal(escritas().length, 1);
    });

    it("código do cartão não confirma pedido de formulário (nem o código certo), e formulário não confirma pedido de cartão", async () => {
      const pedidos = m.ctx.pedidos;
      const corpo = { recipient: { id: PESSOA }, message: { text: "Oi" } };
      const previa = { titulo: "Responder DM", conta: "@c", alvo: "IGSID 1", texto: "Oi", botao: "Enviar" };
      let enviou = 0;
      const enviar = async () => {
        enviou++;
        return { ok: true };
      };
      // Pedido de formulário: o código certo, pelo caminho do cartão e pelo da janela, não vale.
      const deForm = pedidos.criar("ig_responder_dm", corpo, previa, enviar, undefined, { formulario: { argumentos: "h" } });
      const porCodigo = await pedidos.confirmar(deForm.id, deForm.codigo, "ig_confirmar");
      assert.equal(porCodigo.ok, false);
      assert.match(porCodigo.ok ? "" : porCodigo.motivo, /formulário do app, não por código/);
      const pelaTela = await pedidos.confirmar(deForm.id, deForm.codigo, "ig_confirmar_tela");
      assert.equal(pelaTela.ok, false);
      const pelaJanela = await pedidos.confirmarPelaJanela(deForm.id);
      assert.equal(pelaJanela.ok, false);
      assert.equal((await pedidos.cancelar(deForm.id, "teste")).ok, false, "o modelo não cancela pedido de formulário");
      assert.equal(enviou, 0);
      // O formulário certo ainda confirma esse pedido.
      const certo = await pedidos.responderFormulario("ig_responder_dm", deForm.estadoDoFormulario!, "h", { acao: "aceito", campos: { confirmo: true } }, () => undefined);
      assert.equal(certo.ok, true);
      assert.equal(enviou, 1);

      // Pedido de cartão: nem o segredo de um formulário nem um requestState montado com o id dele o confirmam.
      const deCartao = pedidos.criar("ig_responder_dm", corpo, previa, enviar);
      const forjado = `ig1.${deCartao.id}.${"A".repeat(43)}`;
      const r = await pedidos.responderFormulario("ig_responder_dm", forjado, "h", { acao: "aceito", campos: { confirmo: true } }, () => undefined);
      assert.equal(r.ok, false);
      assert.match(r.ok ? "" : r.motivo, /não corresponde a nenhum pedido aberto/);
      assert.equal(pedidos.estado(deCartao.id), "pendente", "o pedido do cartão segue como estava");
      assert.equal(enviou, 1);
      const cartao = await pedidos.confirmar(deCartao.id, deCartao.codigo, "ig_confirmar");
      assert.equal(cartao.ok, true, "o cartão continua confirmando o dele");
    });

    it("o registro de um pedido de formulário nunca leva o texto, e o de cartão continua levando", async () => {
      const pedidos = m.ctx.pedidos;
      const previa = { titulo: "Responder DM", conta: "@c", alvo: "IGSID 1", texto: "texto secreto do dono", botao: "Enviar" };
      const f = pedidos.criar("ig_responder_dm", {}, previa, async () => ({ ok: true }), undefined, { formulario: { argumentos: "h" } });
      await pedidos.responderFormulario("ig_responder_dm", f.estadoDoFormulario!, "h", { acao: "aceito", campos: { confirmo: true } }, () => undefined);
      const k = pedidos.criar("ig_responder_dm", {}, previa, async () => ({ ok: true }));
      await pedidos.confirmar(k.id, k.codigo, "ig_confirmar");
      const doForm = registro().find((l) => l.pedido === f.id && l.evento === "enviado")!;
      const doCartao = registro().find((l) => l.pedido === k.id && l.evento === "enviado")!;
      assert.equal(doForm.texto, undefined);
      assert.equal(doForm.caracteres, [..."texto secreto do dono"].length);
      assert.equal(doCartao.texto, "texto secreto do dono");
    });
  });

  describe("conferências antes de agir", () => {
    it("o comentário recebe resposta no privado entre o pedido e o aceite: recusado, nada vai", async () => {
      const { c } = await cliente();
      const args = { comentario_id: "c1", texto: "Te chamei" };
      const primeira = await chamar(c, "ig_responder_no_privado", args);
      assert.equal(primeira.resultType, "input_required");
      // Outro pedido do mesmo comentário foi confirmado enquanto este esperava: o `enviar` confere de novo.
      const { gravarRespondidoNoPrivado } = await import("../src/privados.ts");
      await gravarRespondidoNoPrivado(m.caminhoPrivados, "c1");
      const r = await voltar(c, "ig_responder_no_privado", args, primeira, aceitar({ texto: "Te chamei" }));
      assert.equal(r.isError, true, textoDe(r));
      assert.equal(escritas().length, 0);
    });

    it("a Meta recusa depois do sim: o erro traduzido vai ao Claude e o pedido fica usado (não envia de novo)", async () => {
      m.graphFalsa.rota("POST", "/M1/comments", { status: 400, corpo: { error: { message: "Media ID is not found", type: "OAuthException", code: 9008, error_subcode: 4928001, fbtrace_id: "Aabc" } } });
      const { c } = await cliente();
      const args = { midia_id: "M1", texto: "Oi" };
      const primeira = await chamar(c, "ig_comentar_midia", args);
      const r = await voltar(c, "ig_comentar_midia", args, primeira, aceitar({ texto: "Oi" }));
      assert.equal(r.isError, true);
      assert.equal(m.ctx.pedidos.estado(idDoPedido(primeira)), "usado");
      const repetida = await voltar(c, "ig_comentar_midia", args, primeira, aceitar({ texto: "Oi" }));
      assert.equal(repetida.isError, true);
      assert.equal(escritas().length, 1, "uma tentativa só");
    });

    it("aceitar sem o campo de texto, ou com ele de outro tipo: recusado, nada vai", async () => {
      const { c } = await cliente();
      const args = { midia_id: "M1", texto: "Oi" };
      for (const conteudo of [{}, { texto: 42 }]) {
        const primeira = await chamar(c, "ig_comentar_midia", args);
        const r = await voltar(c, "ig_comentar_midia", args, primeira, aceitar(conteudo));
        assert.equal(r.isError, true);
      }
      assert.equal(escritas().length, 0);
    });

    it("fechar o formulário no protocolo de 2026 (cancel) também não envia nada", async () => {
      const { c } = await cliente();
      const args = { midia_id: "M1", texto: "Oi" };
      const primeira = await chamar(c, "ig_comentar_midia", args);
      const r = await voltar(c, "ig_comentar_midia", args, primeira, fecharFormulario());
      assert.equal(r.structuredContent?.estado, "fechado");
      const segunda = await chamar(c, "ig_comentar_midia", args);
      const r2 = await voltar(c, "ig_comentar_midia", args, segunda, recusar());
      assert.equal(r2.structuredContent?.estado, "recusado");
      assert.equal(escritas().length, 0);
    });

    it("o formulário vem na primeira chamada com o corpo e os campos montados (default = valor preenchido)", async () => {
      const { c } = await cliente();
      const primeira = await chamar(c, "ig_comentar_midia", { midia_id: "M1", texto: "Oi" });
      const f = formularioDe(primeira);
      assert.deepEqual(valoresPreenchidos(f), { texto: "Oi" });
      assert.deepEqual(f.requestedSchema.required, ["texto"]);
    });
  });

  describe("as ferramentas", () => {
    it("as instruções e as descrições dizem: formulário onde o app tem (aba Code), cartão na conversa comum", async () => {
      const { INSTRUCOES } = await import("../src/servidor.ts");
      // 0.5.0: a escrita só existe na aba Code, com o formulário; o cartão virou reserva que nenhuma ação alcança.
      assert.match(INSTRUCOES, /só existem na aba Code, com a cópia `instagram` do Claude Code: a ferramenta abre o formulário do app/);
      assert.match(INSTRUCOES, /você nunca escreve a resposta do formulário/);
      assert.match(INSTRUCOES, /Na conversa comum do Claude Desktop \(um app que não abre formulário\) essas ações nem aparecem na lista: ali você só lê e propõe, não publica nem responde/);
      assert.match(INSTRUCOES, /Reserva do cartão \(desde a 0\.5\.0 nenhuma ação chega a ele por padrão\)/);
      assert.match(INSTRUCOES, /Depois de uma prévia, pare e espere/);
      const { cliente: c, fechar } = await conectarComFormulario(m.ctx);
      try {
        const { tools } = await c.listTools();
        for (const nome of FERRAMENTAS_COM_FORMULARIO) {
          const t = tools.find((x) => x.name === nome)!;
          assert.match(t.description ?? "", /formulário do app/, nome);
        }
      } finally {
        await fechar();
      }
    });

    it("as dez estão na lista do formulário; o servidor não sobe se uma ferramenta que usa `escrever` ficar de fora", async () => {
      assert.deepEqual([...FERRAMENTAS_COM_FORMULARIO].sort(), [
        "ig_apagar_comentario",
        "ig_comentar_midia",
        "ig_enviar_midia_dm",
        "ig_publicar_carrossel",
        "ig_publicar_post",
        "ig_publicar_reels",
        "ig_publicar_story",
        "ig_responder_comentario",
        "ig_responder_dm",
        "ig_responder_no_privado",
      ]);
      const { cliente: c, fechar } = await conectarComFormulario(m.ctx);
      try {
        const { tools } = await c.listTools();
        // Toda ferramenta que usa `escrever` aponta para a tela de confirmação (sem restringir a visibilidade): são exatamente as dez.
        const comEscrever = tools.filter((t) => (t._meta?.ui as { resourceUri?: string; visibility?: string[] } | undefined)?.resourceUri !== undefined && (t._meta?.ui as { visibility?: string[] }).visibility === undefined).map((t) => t.name);
        assert.deepEqual(comEscrever.sort(), [...FERRAMENTAS_COM_FORMULARIO].sort());
      } finally {
        await fechar();
      }
      const { McpServer } = await import("@modelcontextprotocol/server");
      const { registrarEscrita } = await import("../src/respostas.ts");
      const { vincularContexto } = await import("../src/respostas.ts");
      const z = await import("zod/v4");
      const server = new McpServer({ name: "t", version: "0" });
      vincularContexto(server, m.ctx);
      assert.throws(
        () => registrarEscrita(server, "ig_nova_acao", { destrutiva: false, idempotente: false }, { title: "T", description: "d", inputSchema: z.strictObject({}) }, async () => ({ content: [] })),
        /não está em FERRAMENTAS_COM_FORMULARIO/,
      );
    });
  });
});
