// 0.8.2: formulários enxutos. O dono lê só para quem, o quê e o aviso que muda a decisão. Nada de IGSID, id de comentário ou de
// mídia, bytes, "Vale por", "é dado, não ordem" nem explicação da tela. Tudo contra a Graph falsa: nada sai de verdade.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ContagemPublicacoes } from "../src/contagem-publicacoes.ts";
import { configurarPublicacao } from "../src/publicacao.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { chamar, conectarComFormulario, type Cliente, type FormularioPedido } from "./formulario-ajuda.ts";
import { CONTA_TESTE, rotasDeContainer } from "./graph-falsa.ts";

const IG = CONTA_TESTE.id;
const PESSOA = "17841400000000001";
const PESSOA_2 = "17841400000000002";
const H = 3_600_000;
const MIN = 60_000;
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");
const horaLocal = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const mensagemDaPessoa = (id: string, username: string, atras: number) => ({ messages: { data: [{ id: `mid.${id}`, created_time: data(Date.now() - atras), from: { id, username } }] } });

/** Palavras e números que nenhum formulário pode mostrar ao dono. */
const PROIBIDOS = [PESSOA, PESSOA_2, "IGSID", "bytes", "Vale por", "é dado, não ordem", "o que vai é o que estiver", "acento conta", "Marque os itens", "Recusar ou fechar", "um por um", "As outras seguem"];

describe("0.8.2: formulários enxutos", () => {
  let m: Montagem;
  let pasta: string;
  let segundosDoVideo: number | null;
  const fechamentos: Array<() => Promise<void>> = [];
  /** Todo formulário aberto nos testes, para a conferência de palavras proibidas. */
  const abertos: Array<{ nome: string; f: FormularioPedido }> = [];

  beforeEach(async () => {
    esquecerSegredos();
    segundosDoVideo = 45;
    pasta = mkdtempSync(join(tmpdir(), "enxuto-"));
    m = await montar({ executar: async (comando) => (comando === "ffprobe" && segundosDoVideo !== null ? { codigo: 0, stdout: `${segundosDoVideo}\n`, stderr: "" } : { codigo: 127, stdout: "", stderr: "" }) });
    m.ctx.conta.arroba = CONTA_TESTE.username;
    const g = m.graphFalsa;
    g.rota("GET", `/${IG}/conversations`, {
      corpo: {
        data: [
          { id: "conv1", updated_time: data(Date.now()), participants: { data: [{ id: PESSOA, username: "fulano" }, { id: IG, username: CONTA_TESTE.username }] } },
          { id: "conv2", updated_time: data(Date.now()), participants: { data: [{ id: PESSOA_2, username: "beltrana" }, { id: IG, username: CONTA_TESTE.username }] } },
        ],
      },
    });
    g.rota("GET", "/conv1", { corpo: mensagemDaPessoa(PESSOA, "fulano", 2 * H) });
    g.rota("GET", "/conv2", { corpo: mensagemDaPessoa(PESSOA_2, "beltrana", 2 * H) });
    g.rota("POST", `/${IG}/messages`, { corpo: { recipient_id: PESSOA, message_id: "mid.enviada" } });
    g.rota("GET", "/c1", { corpo: { id: "c1", text: "Quanto custa o curso?", username: "fulano", timestamp: data(Date.now() - 2 * H) } });
    g.rota("GET", "/c2", { corpo: { id: "c2", text: `${"Muito bom! ".repeat(30)}fim`, username: "beltrana", timestamp: data(Date.now() - 2 * H) } });
    g.rota("GET", "/M1", { corpo: { id: "M1", caption: "A aula gravada está no ar, corre assistir antes que saia do ar, porque é só até domingo à noite" } });
    g.rota("GET", `/${IG}/content_publishing_limit`, { corpo: { data: [{ quota_usage: 3, config: { quota_total: 100, quota_duration: 86400 } }] } });
    rotasDeContainer(g, IG);
    configurarPublicacao(m.ctx, { contagem: new ContagemPublicacoes(join(pasta, "publicacoes.json")), esperar: async () => undefined });
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  /** Abre o formulário e o recusa (nada sai). Devolve o formulário como o dono o vê. */
  async function formulario(nome: string, ferramenta: string, args: Record<string, unknown>): Promise<FormularioPedido> {
    const { cliente, formularios, fechar } = await conectarComFormulario(m.ctx, { aoFormulario: () => ({ acao: "recusar" }) });
    fechamentos.push(fechar);
    const r = await chamar(cliente as Cliente, ferramenta, args);
    assert.equal(formularios.length, 1, `${nome}: ${JSON.stringify(r).slice(0, 300)}`);
    abertos.push({ nome, f: formularios[0]! });
    return formularios[0]!;
  }
  const titulos = (f: FormularioPedido) => Object.fromEntries(Object.entries(f.requestedSchema.properties).map(([k, p]) => [k, p.title]));
  const semDescricao = (f: FormularioPedido) => Object.values(f.requestedSchema.properties).every((p) => p.description === undefined);
  const mp4 = (nome: string): string => {
    const caminho = join(pasta, nome);
    writeFileSync(caminho, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(32)]));
    return caminho;
  };

  describe("o texto exato de cada formulário", () => {
    it("ig_responder_dm: para quem e o campo Mensagem", async () => {
      const f = await formulario("dm", "ig_responder_dm", { usuario_id: PESSOA, texto: "Oi, Fulano!" });
      assert.equal(f.message, "Responder @fulano por DM.");
      assert.deepEqual(titulos(f), { texto: "Mensagem" });
      assert.ok(semDescricao(f));
    });

    it("ig_enviar_midia_dm: o nome do arquivo e a caixa Enviar", async () => {
      const caminho = join(pasta, "foto.jpg");
      writeFileSync(caminho, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1_200_000)]));
      const f = await formulario("dm-midia", "ig_enviar_midia_dm", { usuario_id: PESSOA, tipo: "image", arquivo: caminho });
      assert.equal(f.message, "Enviar por DM para @fulano: foto.jpg (1,1 MB).");
      assert.deepEqual(titulos(f), { confirmo: "Enviar" });
    });

    it("ig_responder_comentario: o comentário (cortado em 200 caracteres) e o campo Resposta pública", async () => {
      const curto = await formulario("comentario", "ig_responder_comentario", { comentario_id: "c1", texto: "R$ 50." });
      assert.equal(curto.message, '@fulano comentou: "Quanto custa o curso?"');
      assert.deepEqual(titulos(curto), { texto: "Resposta pública" });
      assert.ok(semDescricao(curto));
      const longo = await formulario("comentario-longo", "ig_responder_comentario", { comentario_id: "c2", texto: "Valeu!" });
      const citado = longo.message.replace(/^@beltrana comentou: "/, "").replace(/"$/, "");
      assert.equal([...citado].length, 201, "200 caracteres e a reticência");
      assert.ok(citado.endsWith("…"));
    });

    it("ig_comentar_midia: o começo da legenda (80 caracteres) e o campo Comentário", async () => {
      const f = await formulario("comentar", "ig_comentar_midia", { midia_id: "M1", texto: "Valeu!" });
      assert.equal(f.message, 'Comentar no seu post: "A aula gravada está no ar, corre assistir antes que saia do ar, porque é só até…"');
      assert.deepEqual(titulos(f), { texto: "Comentário" });
    });

    it("ig_responder_no_privado: o comentário, a nota da DM e o campo Mensagem", async () => {
      const f = await formulario("privado", "ig_responder_no_privado", { comentario_id: "c1", texto: "Te chamei no direct" });
      assert.equal(f.message, '@fulano comentou: "Quanto custa o curso?"\nA resposta vai por DM, uma vez só.');
      assert.deepEqual(titulos(f), { texto: "Mensagem" });
    });

    it("ig_apagar_comentario: o comentário, 'Apagar não tem volta.' e a caixa desmarcada", async () => {
      const f = await formulario("apagar", "ig_apagar_comentario", { comentario_id: "c1" });
      assert.equal(f.message, '@fulano comentou: "Quanto custa o curso?"\nApagar não tem volta.');
      assert.deepEqual(titulos(f), { confirmo: "Apagar comentário" });
      assert.equal(f.requestedSchema.properties.confirmo!.default, false);
    });

    it("as quatro publicações: o que vai, a nota de que não tem volta, as marcações e os avisos", async () => {
      const post = await formulario("post", "ig_publicar_post", {
        imagem: "https://exemplo.com/fotos/foto.jpg",
        legenda: "Legenda",
        marcacoes: [{ usuario: "ana", x: 0.5, y: 0.5 }, { usuario: "beto", x: 0.2, y: 0.2 }],
        colaboradores: ["carla"],
        local_id: "213385402",
      });
      assert.equal(
        post.message,
        "Publicar foto no feed: exemplo.com.\n\nDepois de publicado, só dá para apagar pelo app do Instagram.\nMarca: @ana, @beto\nColaboradores: @carla\nLocal: 213385402\n\nA imagem vem de um link e não foi conferida.",
      );
      assert.deepEqual(titulos(post), { texto: "Legenda" });

      const carrossel = await formulario("carrossel", "ig_publicar_carrossel", { itens: [1, 2, 3, 4, 5].map((n) => ({ arquivo: mp4(`aula${n}.mp4`) })), legenda: "Cinco" });
      assert.equal(carrossel.message, "Publicar carrossel com 5 itens: aula1.mp4, aula2.mp4, aula3.mp4 e mais 2.\n\nDepois de publicado, só dá para apagar pelo app do Instagram.");
      assert.deepEqual(titulos(carrossel), { texto: "Legenda" });

      const reels = await formulario("reels", "ig_publicar_reels", { video: mp4("video.mp4"), legenda: "Reels" });
      assert.equal(reels.message, "Publicar Reels: video.mp4 (45 s).\n\nDepois de publicado, só dá para apagar pelo app do Instagram.");
      assert.deepEqual(titulos(reels), { texto: "Legenda" });

      const story = await formulario("story", "ig_publicar_story", { midia: mp4("story.mp4") });
      assert.equal(story.message, "Publicar story: story.mp4.\n\nDepois de publicado, só dá para apagar pelo app do Instagram.");
      assert.deepEqual(titulos(story), { confirmo: "Publicar" });
    });

    it("Reels sem a duração (sem ffprobe): a parte some", async () => {
      segundosDoVideo = null;
      const f = await formulario("reels-sem-duracao", "ig_publicar_reels", { video: mp4("video.mp4") });
      assert.match(f.message, /^Publicar Reels: video\.mp4\.\n\n/);
    });

    it("ig_responder_lote: 2 DMs, uma linha de cabeçalho, uma de instrução, caixas com o @", async () => {
      const f = await formulario("lote-dms", "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: PESSOA, texto: "Oi, Fulano" }, { tipo: "dm", usuario_id: PESSOA_2, texto: "Oi, Beltrana" }] });
      assert.equal(f.message, "2 respostas por DM.\n\nDesmarque quem não deve receber. O texto pode ser editado.");
      assert.deepEqual(titulos(f), { enviar_1: "@fulano", texto_1: "Mensagem", enviar_2: "@beltrana", texto_2: "Mensagem" });
      assert.ok(semDescricao(f));
    });

    it("ig_responder_lote: misto, o comentário com o contexto e a DM sem nada", async () => {
      const f = await formulario("lote-misto", "ig_responder_lote", { itens: [{ tipo: "comentario", comentario_id: "c1", texto: "R$ 50." }, { tipo: "dm", usuario_id: PESSOA_2, texto: "Oi, Beltrana" }] });
      assert.equal(f.message, '2 respostas: 1 comentário e 1 DM.\n\nDesmarque quem não deve receber. O texto pode ser editado.\n\n@fulano comentou: "Quanto custa o curso?"');
      assert.deepEqual(titulos(f), { enviar_1: "@fulano · comentário", texto_1: "Resposta pública", enviar_2: "@beltrana", texto_2: "Mensagem" });
      const privado = await formulario("lote-privado", "ig_responder_lote", { itens: [{ tipo: "privado", comentario_id: "c1", texto: "Te chamei" }] });
      assert.equal(privado.message, '1 resposta no privado.\n\nDesmarque quem não deve receber. O texto pode ser editado.\n\n@fulano comentou: "Quanto custa o curso?"');
      assert.deepEqual(titulos(privado), { enviar_1: "@fulano · no privado", texto_1: "Mensagem" });
    });

    it("ig_autorizar_respostas: DMs e comentários de todos os posts, com modelo; sem modelo; só DMs; lista de posts", async () => {
      const completa = await formulario("autorizar", "ig_autorizar_respostas", { instrucoes: "Agradeça e mande o link.", modelo: "{usuario} valeu pelo carinho!" });
      assert.equal(
        completa.message,
        'Liberar o Claude para responder sem pedir seu sim a cada resposta.\n\n- DMs: para quem escreveu nas últimas 24 h.\n- Comentários: em todos os posts.\n- Uma resposta por pessoa e por comentário.\n- Diga "para" a qualquer momento para parar.\n\nExemplo: @maria.silva valeu pelo carinho!',
      );
      assert.deepEqual(titulos(completa), { dm: "Responder DMs", comentarios: "Responder comentários", instrucoes: "Instruções", modelo: "Texto fixo dos comentários", limite: "Limite de respostas", horas: "Prazo em horas", confirmo: "Liberar" });
      const p = completa.requestedSchema.properties;
      assert.equal(p.modelo!.description, "Use {usuario} onde entra o @. Apague para o Claude escrever cada uma.");
      for (const k of ["dm", "comentarios", "instrucoes", "limite", "horas", "confirmo"]) assert.equal(p[k]!.description, undefined, `${k} sem descrição`);
      assert.equal(p.confirmo!.default, false);
      assert.deepEqual([p.limite!.minimum, p.limite!.maximum, p.horas!.minimum, p.horas!.maximum], [1, 1000, 1, 24]);

      const semModelo = await formulario("autorizar-sem-modelo", "ig_autorizar_respostas", { instrucoes: "Agradeça e mande o link." });
      assert.ok(!semModelo.message.includes("Exemplo"));
      assert.ok(!("modelo" in semModelo.requestedSchema.properties));

      const soDms = await formulario("autorizar-dms", "ig_autorizar_respostas", { comentarios: false, instrucoes: "Agradeça." });
      assert.equal(soDms.message, 'Liberar o Claude para responder sem pedir seu sim a cada resposta.\n\n- DMs: para quem escreveu nas últimas 24 h.\n- Uma resposta por pessoa.\n- Diga "para" a qualquer momento para parar.');

      const lista = await formulario("autorizar-posts", "ig_autorizar_respostas", { dm: false, posts: ["M1"], modelo: "{usuario} valeu!" });
      assert.match(lista.message, /- Comentários: nestes posts:\n  "A aula gravada está no ar/);
    });
  });

  describe("nenhum número interno, nenhuma explicação da tela", () => {
    it("nenhum dos formulários abertos nestes testes tem IGSID, bytes, validade nem explicação", async () => {
      await formulario("dm", "ig_responder_dm", { usuario_id: PESSOA, texto: "Oi" });
      await formulario("comentario", "ig_responder_comentario", { comentario_id: "c1", texto: "Oi" });
      await formulario("apagar", "ig_apagar_comentario", { comentario_id: "c1" });
      await formulario("lote", "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: PESSOA, texto: "Oi" }, { tipo: "comentario", comentario_id: "c1", texto: "Oi" }, { tipo: "privado", comentario_id: "c2", texto: "Oi" }] });
      await formulario("post", "ig_publicar_post", { imagem: "https://exemplo.com/foto.jpg", legenda: "Oi" });
      await formulario("autorizar", "ig_autorizar_respostas", { instrucoes: "Agradeça.", modelo: "{usuario} valeu!" });
      for (const { nome, f } of abertos) {
        const tudo = JSON.stringify([f.message, f.requestedSchema]);
        for (const proibido of PROIBIDOS) assert.ok(!tudo.includes(proibido), `${nome}: não pode ter "${proibido}"`);
        for (const id of ["c1", "c2", "M1"]) assert.ok(!new RegExp(`\\b${id}\\b`).test(f.message), `${nome}: sem o id ${id} no corpo`);
        assert.ok(!/[—–]/.test(f.message), `${nome}: sem travessão`);
      }
    });
  });

  describe("os avisos aparecem só nas condições", () => {
    it("janela da DM: fecha em 30 minutos, sim; fecha em 3 horas, não", async () => {
      const g = m.graphFalsa;
      const ultima = Date.now() - 24 * H + 30 * MIN;
      g.rota("GET", "/conv1", { corpo: { messages: { data: [{ id: "mid.1", created_time: data(ultima), from: { id: PESSOA, username: "fulano" } }] } } });
      const fecha = await formulario("janela-perto", "ig_responder_dm", { usuario_id: PESSOA, texto: "Oi" });
      assert.equal(fecha.message, `Responder @fulano por DM.\n\nA janela de @fulano fecha às ${horaLocal.format(new Date(ultima + 24 * H))}.`);
      const lote = await formulario("janela-perto-lote", "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: PESSOA, texto: "Oi" }, { tipo: "dm", usuario_id: PESSOA_2, texto: "Olá" }] });
      assert.equal(lote.message, `2 respostas por DM.\n\nDesmarque quem não deve receber. O texto pode ser editado.\n\nA janela de @fulano fecha às ${horaLocal.format(new Date(ultima + 24 * H))}.`);

      g.rota("GET", "/conv1", { corpo: { messages: { data: [{ id: "mid.1", created_time: data(Date.now() - 21 * H), from: { id: PESSOA, username: "fulano" } }] } } });
      const folga = await formulario("janela-folga", "ig_responder_dm", { usuario_id: PESSOA, texto: "Oi" });
      assert.equal(folga.message, "Responder @fulano por DM.");
    });

    it("texto perto do limite: 91% sim, 50% não (DM em bytes; comentário em caracteres)", async () => {
      const perto = await formulario("dm-91", "ig_responder_dm", { usuario_id: PESSOA, texto: "a".repeat(910) });
      assert.equal(perto.message, "Responder @fulano por DM.\n\nPerto do limite de tamanho.");
      const meio = await formulario("dm-50", "ig_responder_dm", { usuario_id: PESSOA, texto: "a".repeat(500) });
      assert.equal(meio.message, "Responder @fulano por DM.");
      const exato = await formulario("dm-90", "ig_responder_dm", { usuario_id: PESSOA, texto: "a".repeat(900) });
      assert.equal(exato.message, "Responder @fulano por DM.", "acima de 90%, não em 90%");
      const comentario = await formulario("comentario-91", "ig_responder_comentario", { comentario_id: "c1", texto: "a".repeat(2000) });
      assert.match(comentario.message, /\n\nPerto do limite de tamanho\.$/);
      const lote = await formulario("lote-91", "ig_responder_lote", { itens: [{ tipo: "dm", usuario_id: PESSOA, texto: "a".repeat(950) }] });
      assert.match(lote.message, /\n\nPerto do limite de tamanho\.$/);
    });

    it("cota da publicação: 93 de 100, sim; 40, não", async () => {
      m.graphFalsa.rota("GET", `/${IG}/content_publishing_limit`, { corpo: { data: [{ quota_usage: 93, config: { quota_total: 100, quota_duration: 86400 } }] } });
      const cheia = await formulario("cota-93", "ig_publicar_story", { midia: mp4("s.mp4") });
      assert.match(cheia.message, /\n\nCota: 93 de 100 posts nas últimas 24 h\.$/);
      m.graphFalsa.rota("GET", `/${IG}/content_publishing_limit`, { corpo: { data: [{ quota_usage: 40, config: { quota_total: 100, quota_duration: 86400 } }] } });
      const folga = await formulario("cota-40", "ig_publicar_story", { midia: mp4("s.mp4") });
      assert.ok(!folga.message.includes("Cota"));
    });

    it("mídia por link: imagem e vídeo; o link local não avisa", async () => {
      const video = await formulario("link-video", "ig_publicar_reels", { video: "https://exemplo.com/v.mp4" });
      assert.match(video.message, /\n\nO vídeo vem de um link e não foi conferido\.$/);
      const local = await formulario("local", "ig_publicar_reels", { video: mp4("v.mp4") });
      assert.ok(!local.message.includes("link"));
    });

    it("hashtags acima do que o app aceita: uma linha; o link e o pedido de ação na legenda não avisam mais", async () => {
      const f = await formulario("hashtags", "ig_publicar_post", { imagem: "https://exemplo.com/f.jpg", legenda: "Veja em https://exemplo.com, comente e curta #a #b #c #d #e #f #g" });
      assert.match(f.message, /A legenda tem 7 hashtags; o Instagram limita o app a 5\./);
      assert.ok(!f.message.includes("clicável") && !f.message.includes("pedido de ação"));
    });

    it("autorização ativa: o formulário diz que a nova substitui a atual", async () => {
      const c = await conectarComFormulario(m.ctx, { aoFormulario: (f) => ({ acao: "aceitar", conteudo: { ...Object.fromEntries(Object.entries(f.requestedSchema.properties).filter(([, p]) => "default" in p).map(([k, p]) => [k, p.default])), confirmo: true } }) });
      fechamentos.push(c.fechar);
      const criada = await chamar(c.cliente as Cliente, "ig_autorizar_respostas", { dm: true, comentarios: false, instrucoes: "Agradeça.", limite: 500 });
      assert.equal(criada.isError, undefined, JSON.stringify(criada).slice(0, 300));
      const f = await formulario("autorizar-ativa", "ig_autorizar_respostas", { dm: true, comentarios: false, instrucoes: "Agradeça.", limite: 500 });
      assert.match(f.message, /\n\nSubstitui a autorização atual \(0 de 500 usadas\)\.$/);
    });
  });

  describe("chaves e limites não mudaram", () => {
    it("as chaves dos campos e os limites são os de sempre", async () => {
      const dm = await formulario("dm", "ig_responder_dm", { usuario_id: PESSOA, texto: "Oi" });
      assert.deepEqual(Object.keys(dm.requestedSchema.properties), ["texto"]);
      assert.deepEqual([dm.requestedSchema.properties.texto!.maxLength, dm.requestedSchema.properties.texto!.minLength, dm.requestedSchema.properties.texto!.default], [1000, 1, "Oi"]);
      const comentario = await formulario("comentario", "ig_responder_comentario", { comentario_id: "c1", texto: "Oi" });
      assert.equal(comentario.requestedSchema.properties.texto!.maxLength, 2200);
      const lote = await formulario("lote", "ig_responder_lote", { itens: [{ tipo: "comentario", comentario_id: "c1", texto: "Oi" }, { tipo: "dm", usuario_id: PESSOA, texto: "Oi" }] });
      assert.deepEqual(Object.keys(lote.requestedSchema.properties), ["enviar_1", "texto_1", "enviar_2", "texto_2"]);
      assert.deepEqual([lote.requestedSchema.properties.texto_1!.maxLength, lote.requestedSchema.properties.texto_2!.maxLength], [2200, 1000]);
      assert.deepEqual(lote.requestedSchema.required, ["enviar_1", "texto_1", "enviar_2", "texto_2"]);
      const aut = await formulario("aut", "ig_autorizar_respostas", { instrucoes: "Oi", modelo: "{usuario} oi" });
      assert.deepEqual(Object.keys(aut.requestedSchema.properties), ["dm", "comentarios", "instrucoes", "modelo", "limite", "horas", "confirmo"]);
      assert.deepEqual(aut.requestedSchema.required, ["dm", "comentarios", "limite", "horas", "confirmo"]);
    });
  });
});
