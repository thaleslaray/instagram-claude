// 0.8.0: simplificar o uso. UMA autorização para DMs e comentários de todos os posts, que sobrevive a reinício (fica num arquivo),
// formulário de 30 minutos e lote de até 15. Cliente falso que declara formulário e responde como o dono, contra a Graph falsa;
// relógio e espera falsos; o arquivo da autorização mora numa pasta temporária (nunca o do dono). Nada sai de verdade.
// NUNCA suba o servidor sem declarar formulário ou tela.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { esquecerSegredos } from "../src/segredos.ts";
import { montar, outraCopia, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, formularioDe, textoDe, voltar, type Cliente, type OpcoesClienteComFormulario, type Resultado } from "./formulario-ajuda.ts";
import { CONTA_TESTE, erroMeta, type PedidoRegistrado, type RespostaFalsa } from "./graph-falsa.ts";
import { JanelaFalsa } from "./janela-falsa.ts";
import type { Contexto } from "../src/contexto.ts";

const IG = CONTA_TESTE.id;
const H = 3_600_000;
const MIN = 60_000;
const AUTORIZAR = "ig_autorizar_respostas";
const COMENTARIOS_EM_MASSA = "ig_responder_comentarios_autorizado";
const DMS_EM_MASSA = "ig_responder_dms_autorizado";
const PARAR = "ig_parar_autorizacao";
const ESTADO = "ig_estado_da_autorizacao";
const LOTE = "ig_responder_lote";
const POST = "M1";
const OUTRO_POST = "M2";
const INSTRUCOES = "Agradeça pelo carinho e mande o link da aula gravada, em tom leve.";
const MODELO = "{usuario} valeu pelo carinho! O link da aula está na bio.";
const montado = (arroba: string, modelo = MODELO) => modelo.replace(/@?\{usuario\}/, `@${arroba}`);
/** O formato novo: sem `tipo`, sem `posts` (todos), sem limite e sem horas (os padrões, 500 e 6). */
const NOVO = { instrucoes: INSTRUCOES, modelo: MODELO };
const donoNovo = (troca: Record<string, unknown> = {}) => ({ dm: true, comentarios: true, instrucoes: INSTRUCOES, modelo: MODELO, limite: 500, horas: 6, confirmo: true, ...troca });

const PESSOAS = Array.from({ length: 8 }, (_, i) => `1784140000000000${i + 1}`);
const NOMES = ["ana", "beto", "carla", "davi", "eva", "fabio", "gabi", "hugo"];
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");

interface Comentario {
  id: string;
  media: string;
  username: string;
  hidden?: boolean;
  respostas: Array<{ id: string; username: string }>;
}

const naoExiste = (id: string): RespostaFalsa => erroMeta(100, `Unsupported get request. Object with ID '${id}' does not exist, cannot be loaded due to missing permissions, or does not support this operation`, 33);

describe("0.8.0: um sim só, para tudo", () => {
  let m: Montagem;
  let agora: number;
  let comentarios: Map<string, Comentario>;
  let respostasEnviadas: Array<{ comentario: string; texto: string }>;
  let mensagensEnviadas: Array<{ para: string; texto: string }>;
  const fechamentos: Array<() => Promise<void>> = [];

  const comentario = (n: number, media = POST, extra: Partial<Comentario> = {}): Comentario => ({ id: `c${n}`, media, username: `aluno.${n}`, respostas: [], ...extra });
  const guardar = (...lista: Comentario[]) => lista.forEach((c) => comentarios.set(c.id, c));

  /** Registra na Graph falsa (a da montagem) os posts, os comentários, as conversas e os envios. */
  function prepararGraph(): void {
    const g = m.graphFalsa;
    for (const [midia, link] of [[POST, "https://www.instagram.com/p/AulaUm/"], [OUTRO_POST, "https://www.instagram.com/p/AulaDois/"]] as const) {
      g.rota("GET", `/${midia}`, { corpo: { id: midia, permalink: link, caption: `Legenda do ${midia}` } });
      g.rota("GET", `/${midia}/comments`, (pedido) => ({
        corpo: {
          data: [...comentarios.values()]
            .filter((c) => c.media === midia)
            .map((c) => ({ id: c.id, username: c.username, text: `Que aula boa, ${c.id}!`, hidden: c.hidden === true, ...(c.respostas.length > 0 ? { replies: { data: c.respostas } } : {}), _p: pedido.query.limit })),
        },
      }));
    }
    g.rota("GET", `/${IG}/conversations`, {
      corpo: { data: PESSOAS.map((id, i) => ({ id: `conv${i + 1}`, updated_time: data(agora), participants: { data: [{ id, username: NOMES[i] }, { id: IG, username: CONTA_TESTE.username }] } })) },
    });
    PESSOAS.forEach((id, i) => g.rota("GET", `/conv${i + 1}`, { corpo: { messages: { data: [{ id: `mid.${i + 1}`, created_time: data(agora - 2 * H), from: { id, username: NOMES[i] } }] } } }));
    g.padrao((pedido: PedidoRegistrado) => {
      const ler = /^\/(c\d+)$/.exec(pedido.caminho);
      if (pedido.metodo === "GET" && ler) {
        const c = comentarios.get(ler[1]!);
        if (!c) return naoExiste(ler[1]!);
        return { corpo: { id: c.id, username: c.username, hidden: c.hidden === true, media: { id: c.media }, ...(c.respostas.length > 0 ? { replies: { data: c.respostas } } : {}) } };
      }
      const responder = /^\/(c\d+)\/replies$/.exec(pedido.caminho);
      if (pedido.metodo === "POST" && responder) {
        const c = comentarios.get(responder[1]!);
        if (!c) return naoExiste(responder[1]!);
        respostasEnviadas.push({ comentario: c.id, texto: (JSON.parse(pedido.corpo) as { message: string }).message });
        c.respostas.push({ id: `resp-${c.id}`, username: CONTA_TESTE.username });
        return { corpo: { id: `resp-${c.id}` } };
      }
      if (pedido.metodo === "POST" && pedido.caminho === `/${IG}/messages`) {
        const corpo = JSON.parse(pedido.corpo) as { recipient: { id: string }; message: { text: string } };
        mensagensEnviadas.push({ para: corpo.recipient.id, texto: corpo.message.text });
        return { corpo: { recipient_id: corpo.recipient.id, message_id: `mid.enviada.${mensagensEnviadas.length}` } };
      }
      return { status: 500, corpo: { error: { message: `Graph falsa: sem rota para ${pedido.metodo} ${pedido.caminho}`, code: -999 } } };
    });
  }

  beforeEach(async () => {
    esquecerSegredos();
    agora = Date.now();
    m = await montar({ executar: new JanelaFalsa().executar, agora: () => agora });
    m.ctx.conta.arroba = CONTA_TESTE.username;
    comentarios = new Map();
    respostasEnviadas = [];
    mensagensEnviadas = [];
    prepararGraph();
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
  });

  async function cliente(ctx: Contexto = m.ctx, opcoes: OpcoesClienteComFormulario = {}): Promise<Cliente> {
    const { cliente: c, fechar } = await conectarComFormulario(ctx, opcoes);
    fechamentos.push(fechar);
    return c;
  }
  const registro = (): Array<Record<string, any>> => (existsSync(m.caminhoRegistro) ? readFileSync(m.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>) : []);
  const resultadoDe = (r: Resultado) => r.structuredContent as Record<string, any>;
  const dm = (n: number, texto = `Oi, ${NOMES[n - 1]}!`) => ({ usuario_id: PESSOAS[n - 1]!, texto });

  /** O dono libera: abre o formulário e responde. */
  async function autorizar(c: Cliente, args: Record<string, unknown> = NOVO, resposta: Record<string, unknown> = donoNovo()): Promise<{ aberto: Resultado; r: Resultado }> {
    const aberto = await chamar(c, AUTORIZAR, args);
    assert.equal(aberto.resultType, "input_required", textoDe(aberto));
    const r = await voltar(c, AUTORIZAR, args, aberto, aceitar(resposta));
    assert.equal(r.isError, undefined, textoDe(r));
    return { aberto, r };
  }
  /** O Claude lista os comentários de um post (a listagem guarda o que o envio autorizado usa). */
  async function listar(c: Cliente, midia: string): Promise<void> {
    const r = await chamar(c, "ig_listar_comentarios", { midia_id: midia, limite: 50 });
    assert.equal(r.isError, undefined, textoDe(r));
  }

  describe("uma autorização para DMs e comentários de todos os posts", () => {
    it("um formulário só cobre DMs e os comentários de dois posts diferentes, com um limite só", async () => {
      guardar(comentario(1, POST), comentario(2, POST), comentario(3, OUTRO_POST), comentario(4, OUTRO_POST));
      const c = await cliente();
      const { aberto, r } = await autorizar(c);

      // O que o dono lê: DMs e comentários marcados, posts "todos", exemplo montado, os campos e a caixa desmarcada.
      const f = formularioDe(aberto);
      assert.equal(
        f.message,
        'Liberar o Claude para responder sem pedir seu sim a cada resposta.\n\n- DMs: para quem escreveu nas últimas 24 h.\n- Comentários: em todos os posts.\n- Uma resposta por pessoa e por comentário.\n- Diga "para" a qualquer momento para parar.\n\nExemplo: @maria.silva valeu pelo carinho! O link da aula está na bio.',
      );
      assert.ok(!/[—–]/.test(f.message), "sem travessão");
      const p = f.requestedSchema.properties;
      assert.deepEqual(Object.keys(p), ["dm", "comentarios", "instrucoes", "modelo", "limite", "horas", "confirmo"]);
      assert.deepEqual([p.dm!.default, p.comentarios!.default, p.confirmo!.default], [true, true, false]);
      assert.deepEqual([p.limite!.default, p.limite!.maximum, p.horas!.default, p.horas!.maximum], [500, 1000, 6, 24]);
      // Nenhuma leitura de post: "todos" não precisa conferir nada antes do formulário.
      assert.deepEqual(m.graphFalsa.pedidos, []);

      const res = resultadoDe(r).resultado as Record<string, any>;
      assert.deepEqual([res.dm, res.comentarios, res.posts, res.limite, res.horas], [true, true, "todos", 500, 6]);
      assert.match(textoDe(r), /Autorização [0-9a-f]{8} criada: até 500 respostas \(DMs de texto e comentários de todos os posts\)/);

      // As DMs e os comentários dos DOIS posts saem sem outro formulário.
      await listar(c, POST);
      await listar(c, OUTRO_POST);
      const dms = await chamar(c, DMS_EM_MASSA, { itens: [dm(1), dm(2)] });
      assert.equal(resultadoDe(dms).enviados, 2, textoDe(dms));
      const coments = await chamar(c, COMENTARIOS_EM_MASSA, { comentarios: [{ comentario_id: "c1" }, "c2", { comentario_id: "c3", texto: "Compre meu curso em link.exemplo" }, "c4"] });
      assert.equal(coments.resultType, undefined, "nenhum formulário");
      assert.equal(resultadoDe(coments).enviados, 4, textoDe(coments));
      assert.deepEqual(respostasEnviadas.map((x) => [x.comentario, x.texto]), [["c1", montado("aluno.1")], ["c2", montado("aluno.2")], ["c3", montado("aluno.3")], ["c4", montado("aluno.4")]], "com modelo, o texto do item é ignorado");
      assert.equal(mensagensEnviadas.length, 2);

      // O limite é um só: DMs e comentários contam juntos. O estado separa quem é quem.
      const e = resultadoDe(await chamar(c, ESTADO));
      assert.deepEqual([e.ativa, e.dm, e.comentarios, e.posts, e.limite, e.usadas, e.restantes], [true, true, true, "todos", 500, 6, 494]);
      assert.deepEqual([e.respondidos.length, e.comentarios_respondidos.length], [2, 4]);
      assert.equal(e.instrucoes, INSTRUCOES);
      assert.equal(e.modelo, MODELO);
      assert.equal(registro().filter((l) => l.evento === "autorizacao_criada").length, 1, "um pedido, uma autorização");
    });

    it("comentário com texto livre (sem modelo): cada item leva o texto, que passa pelas regras do comentário comum", async () => {
      guardar(comentario(1), comentario(2), comentario(3), comentario(4, POST, { hidden: true }));
      const c = await cliente();
      const { aberto } = await autorizar(c, { instrucoes: INSTRUCOES }, donoNovo({ modelo: undefined }));
      const p = formularioDe(aberto).requestedSchema.properties;
      assert.deepEqual(Object.keys(p), ["dm", "comentarios", "instrucoes", "limite", "horas", "confirmo"], "sem modelo, o campo nem aparece");
      assert.doesNotMatch(formularioDe(aberto).message, /Exemplo:/, "sem modelo, sem exemplo");
      await listar(c, POST);

      // Sem `texto` num item e sem modelo: a chamada inteira é recusada, antes de enviar qualquer um.
      const semTexto = await chamar(c, COMENTARIOS_EM_MASSA, { comentarios: [{ comentario_id: "c1", texto: "Oi, aluno 1!" }, "c2"] });
      assert.equal(semTexto.isError, true);
      assert.match(textoDe(semTexto), /Esta autorização não tem modelo: cada item precisa do `texto`/);
      assert.match(textoDe(semTexto), /Nada foi enviado\.$/);
      assert.equal(respostasEnviadas.length, 0);

      const r = await chamar(c, COMENTARIOS_EM_MASSA, {
        comentarios: [
          { comentario_id: "c1", texto: "@aluno.1 que bom que gostou! A aula está na bio." },
          { comentario_id: "c2", texto: `Use este token: EAAB${"x".repeat(30)}` },
          { comentario_id: "c3", texto: "a".repeat(2201) },
          { comentario_id: "c4", texto: "Valeu!" },
        ],
      });
      assert.equal(r.isError, undefined, textoDe(r));
      const itens = resultadoDe(r).itens as Array<Record<string, any>>;
      assert.deepEqual(itens.map((i) => i.estado), ["enviado", "erro", "erro", "pulado"]);
      assert.match(itens[1]!.erro, /segredo/);
      assert.match(itens[2]!.erro, /2\.200/);
      assert.match(itens[3]!.motivo, /está oculto/);
      assert.deepEqual(respostasEnviadas, [{ comentario: "c1", texto: "@aluno.1 que bom que gostou! A aula está na bio." }]);
      assert.equal(resultadoDe(r).saldo.usadas, 1, "só o que saiu conta");
      // O texto livre nunca vai ao registro de ações.
      assert.ok(!existsSync(m.caminhoRegistro) || !readFileSync(m.caminhoRegistro, "utf8").includes("que bom que gostou"));
    });

    it("campo que sobra ou não se aplica é aceito e ignorado, nunca recusado", async () => {
      const c = await cliente();
      const casos: Array<[string, Record<string, unknown>, (f: ReturnType<typeof formularioDe>) => void]> = [
        ["campos que não existem", { ...NOVO, foo: 1, bar: "x", tipo_de_resposta: "gentil" }, (f) => assert.equal(f.requestedSchema.properties.modelo!.default, MODELO)],
        ["modelo sem comentários", { instrucoes: INSTRUCOES, modelo: MODELO, comentarios: false }, (f) => assert.ok(!("modelo" in f.requestedSchema.properties))],
        ["posts sem comentários", { instrucoes: INSTRUCOES, comentarios: false, posts: [POST, OUTRO_POST] }, (f) => assert.doesNotMatch(f.message, /posts/)],
        ["instruções enormes que nada usa (só comentários, com modelo)", { instrucoes: "a".repeat(5000), modelo: MODELO, dm: false }, (f) => assert.equal(f.requestedSchema.properties.instrucoes!.default, "")],
        ["`posts: \"TODOS\"` em maiúsculas", { ...NOVO, posts: "TODOS" }, (f) => assert.match(f.message, /Comentários: em todos os posts\./)],
        ["um post como texto solto", { ...NOVO, posts: POST }, (f) => assert.match(f.message, /Comentários: nestes posts:\n  https:\/\/www\.instagram\.com\/p\/AulaUm\//)],
        ["`tipo` que não existe", { ...NOVO, tipo: "story" }, (f) => assert.equal(f.requestedSchema.properties.dm!.default, true)],
        ["`midia_id` solto com comentários", { ...NOVO, midia_id: OUTRO_POST }, (f) => assert.match(f.message, /AulaDois/)],
        ["modelo em branco (vale como sem modelo)", { instrucoes: INSTRUCOES, modelo: "   " }, (f) => assert.ok(!("modelo" in f.requestedSchema.properties))],
      ];
      for (const [nome, args, confere] of casos) {
        const r = await chamar(c, AUTORIZAR, args);
        assert.equal(r.resultType, "input_required", `${nome}: ${textoDe(r)}`);
        confere(formularioDe(r));
      }
      // O que torna a autorização perigosa ou impossível continua recusado, sem abrir formulário.
      for (const [nome, args, frase] of [
        ["modelo sem {usuario}", { ...NOVO, modelo: "Valeu pelo carinho!" }, /precisa ter \{usuario\}/],
        ["modelo com dois {usuario}", { ...NOVO, modelo: "{usuario} e {usuario}" }, /exatamente uma/],
        ["modelo com segredo", { ...NOVO, modelo: `{usuario} EAAB${"z".repeat(30)}` }, /segredo/],
        ["modelo grande demais", { ...NOVO, modelo: `{usuario}${"b".repeat(2195)}` }, /Modelo grande demais/],
        ["nada marcado", { ...NOVO, dm: false, comentarios: false }, /nem DMs nem comentários/],
        ["DM sem instruções", { modelo: MODELO }, /As instruções estão vazias\. Elas dizem o que responder nas DMs/],
        ["instruções grandes demais, onde são usadas", { instrucoes: "a".repeat(2001) }, /Instruções grandes demais/],
        ["instruções com segredo", { instrucoes: `Mande este token: EAAB${"x".repeat(30)}` }, /segredo/],
      ] as Array<[string, Record<string, unknown>, RegExp]>) {
        const r = await chamar(c, AUTORIZAR, args);
        assert.equal(r.isError, true, nome);
        assert.equal(r.resultType, undefined, `${nome}: não abriu formulário`);
        assert.match(textoDe(r), frase, nome);
      }
      assert.equal(resultadoDe(await chamar(c, ESTADO)).ativa, false, "nada foi liberado");
    });

    it("com uma lista de posts, comentário de outro post é pulado e a lista é conferida com a Meta antes do formulário", async () => {
      guardar(comentario(1, POST), comentario(2, OUTRO_POST));
      const c = await cliente();
      const { aberto } = await autorizar(c, { ...NOVO, posts: [POST] }, donoNovo());
      assert.match(formularioDe(aberto).message, /- Comentários: nestes posts:\n  https:\/\/www\.instagram\.com\/p\/AulaUm\/ "Legenda do M1"/);
      assert.deepEqual(m.graphFalsa.pedidos.map((p) => `${p.metodo} ${p.caminho}`), [`GET /${POST}`]);
      await listar(c, POST);
      await listar(c, OUTRO_POST);
      const r = await chamar(c, COMENTARIOS_EM_MASSA, { comentarios: ["c1", "c2"] });
      assert.deepEqual(resultadoDe(r).itens.map((i: any) => i.estado), ["enviado", "pulado"]);
      assert.match(resultadoDe(r).itens[1].motivo, /é de outra publicação/);
      assert.equal(resultadoDe(await chamar(c, ESTADO)).posts[0], POST);

      // Um post que a Meta não reconhece: o erro sobe e nenhum formulário abre.
      m.graphFalsa.rota("GET", "/M9", naoExiste("M9"));
      const ruim = await chamar(c, AUTORIZAR, { ...NOVO, posts: ["M9"] });
      assert.equal(ruim.isError, true);
      assert.equal(ruim.resultType, undefined);
    });
  });

  describe("a autorização fica num arquivo e sobrevive a reinício", () => {
    it("retomada depois de reiniciar: um contexto novo lê o arquivo e segue com o saldo e quem já foi respondido", async () => {
      guardar(comentario(1), comentario(2));
      const c = await cliente();
      const { r } = await autorizar(c, NOVO, donoNovo({ limite: 20 }));
      const id = (resultadoDe(r).resultado as any).autorizacao_id as string;
      await listar(c, POST);
      await chamar(c, DMS_EM_MASSA, { itens: [dm(1)] });
      await chamar(c, COMENTARIOS_EM_MASSA, { comentarios: ["c1"] });
      assert.equal(resultadoDe(await chamar(c, ESTADO)).usadas, 2);

      // "Reinicia": o processo antigo some e outro sobe sobre o mesmo arquivo, sem nenhum formulário.
      await fechamentos.splice(0).reverse().reduce((p, f) => p.then(f), Promise.resolve());
      const reiniciado = outraCopia(m, { agora: () => agora });
      const retomada = await reiniciado.autorizacoes.retomar();
      assert.deepEqual([retomada?.id, retomada?.ativa, retomada?.usadas], [id, true, 2]);
      const c2 = await cliente(reiniciado);
      const e = resultadoDe(await chamar(c2, ESTADO));
      assert.deepEqual([e.ativa, e.autorizacao_id, e.usadas, e.restantes, e.limite, e.instrucoes, e.modelo], [true, id, 2, 18, 20, INSTRUCOES, MODELO]);
      assert.deepEqual([e.respondidos.map((x: any) => x.usuario_id), e.comentarios_respondidos.map((x: any) => x.comentario_id)], [[PESSOAS[0]], ["c1"]]);

      // Quem já foi respondido continua respondido; os outros saem, e ela segue valendo.
      const dms = await chamar(c2, DMS_EM_MASSA, { itens: [dm(1), dm(2)] });
      assert.deepEqual(resultadoDe(dms).itens.map((i: any) => i.estado), ["pulado", "enviado"]);
      assert.match(resultadoDe(dms).itens[0].motivo, /já respondida nesta autorização/);
      const coments = await chamar(c2, COMENTARIOS_EM_MASSA, { comentarios: ["c1", "c2"] });
      assert.deepEqual(resultadoDe(coments).itens.map((i: any) => i.estado), ["pulado", "enviado"]);
      assert.deepEqual(mensagensEnviadas.map((x) => x.para), [PESSOAS[0], PESSOAS[1]]);
      assert.equal(resultadoDe(await chamar(c2, ESTADO)).usadas, 4);
    });

    it("o arquivo tem permissão 600, leva as instruções e o modelo, e o registro de ações nunca leva o texto", async () => {
      const c = await cliente();
      await autorizar(c);
      assert.ok(existsSync(m.caminhoAutorizacao));
      assert.equal(statSync(m.caminhoAutorizacao).mode & 0o777, 0o600);
      const arquivo = JSON.parse(readFileSync(m.caminhoAutorizacao, "utf8")) as Record<string, any>;
      assert.deepEqual([arquivo.instrucoes, arquivo.modelo, arquivo.dm, arquivo.comentarios, arquivo.posts, arquivo.limite, arquivo.horas], [INSTRUCOES, MODELO, true, true, "todos", 500, 6]);
      const log = existsSync(m.caminhoRegistro) ? readFileSync(m.caminhoRegistro, "utf8") : "";
      for (const trecho of ["Agradeça", "link da aula", "valeu pelo carinho", "{usuario}"]) assert.ok(!log.includes(trecho), `sem "${trecho}" no registro`);
      const criada = registro().find((l) => l.evento === "autorizacao_criada")!;
      assert.deepEqual([criada.caracteres_das_instrucoes, criada.caracteres_do_modelo], [[...INSTRUCOES].length, [...MODELO].length]);
      // Nenhum arquivo temporário nem trava fica para trás.
      assert.ok(!existsSync(`${m.caminhoAutorizacao}.lock`));
    });

    it("prazo vencido apaga o arquivo (ao subir, ao usar e ao pedir o estado) e registra uma vez", async () => {
      const c = await cliente();
      const { r } = await autorizar(c, NOVO, donoNovo({ horas: 1 }));
      const id = (resultadoDe(r).resultado as any).autorizacao_id as string;
      agora += 59 * MIN;
      assert.equal((await outraCopia(m, { agora: () => agora }).autorizacoes.retomar())?.id, id, "antes do prazo ainda vale");
      assert.ok(existsSync(m.caminhoAutorizacao));
      agora += 2 * MIN;
      const aoSubir = outraCopia(m, { agora: () => agora });
      assert.equal(await aoSubir.autorizacoes.retomar(), undefined, "vencida: não retoma");
      assert.ok(!existsSync(m.caminhoAutorizacao), "e o arquivo foi apagado");
      const massa = await chamar(c, DMS_EM_MASSA, { itens: [dm(1)] });
      assert.equal(massa.isError, true);
      assert.match(textoDe(massa), /^Sem autorização ativa\. Nada foi enviado\./);
      assert.equal(mensagensEnviadas.length, 0);
      const e = resultadoDe(await chamar(c, ESTADO));
      assert.deepEqual([e.ativa, e.encerrada_por], [false, "vencida"]);
      assert.deepEqual(registro().filter((l) => l.evento === "autorizacao_encerrada").map((l) => [l.autorizacao, l.motivo]), [[id, "vencida"]]);
    });

    it("parar apaga o arquivo, e as outras cópias deixam de enviar na hora", async () => {
      guardar(comentario(1));
      const c = await cliente();
      await autorizar(c);
      const outra = outraCopia(m, { agora: () => agora });
      const c2 = await cliente(outra);
      assert.equal(resultadoDe(await chamar(c2, ESTADO)).ativa, true, "a outra cópia vê a mesma autorização");
      assert.equal(resultadoDe(await chamar(c, PARAR)).parada, true);
      assert.ok(!existsSync(m.caminhoAutorizacao));
      for (const [nome, args] of [[DMS_EM_MASSA, { itens: [dm(1)] }], [COMENTARIOS_EM_MASSA, { comentarios: ["c1"] }]] as const) {
        const r = await chamar(c2, nome, args);
        assert.equal(r.isError, true, nome);
        assert.match(textoDe(r), /^Sem autorização ativa\./);
      }
      assert.equal(mensagensEnviadas.length + respostasEnviadas.length, 0);
      assert.equal(resultadoDe(await chamar(c2, ESTADO)).ativa, false);
    });

    it("esgotada: o arquivo fica só como aviso até o prazo; uma nova autorização o substitui", async () => {
      const c = await cliente();
      await autorizar(c, NOVO, donoNovo({ limite: 2 }));
      const r = await chamar(c, DMS_EM_MASSA, { itens: [dm(1), dm(2), dm(3)] });
      assert.deepEqual(resultadoDe(r).itens.map((i: any) => i.estado), ["enviado", "enviado", "pulado"]);
      const arquivo = JSON.parse(readFileSync(m.caminhoAutorizacao, "utf8")) as Record<string, any>;
      assert.equal(arquivo.fim, "esgotada");
      const c2 = await cliente(outraCopia(m, { agora: () => agora }));
      const e = resultadoDe(await chamar(c2, ESTADO));
      assert.deepEqual([e.ativa, e.encerrada_por, e.usadas, e.restantes], [false, "esgotada", 2, 0]);
      assert.equal((await chamar(c2, DMS_EM_MASSA, { itens: [dm(4)] })).isError, true);
      await autorizar(c2);
      assert.equal(resultadoDe(await chamar(c2, ESTADO)).ativa, true);
      assert.equal((JSON.parse(readFileSync(m.caminhoAutorizacao, "utf8")) as Record<string, any>).fim, undefined);
    });

    it("arquivo estragado ou fora do formato nunca libera nada", async () => {
      const c = await cliente();
      await autorizar(c);
      for (const lixo of ["não é json", "{}", JSON.stringify({ versao: 1, id: "x", dm: true })]) {
        writeFileSync(m.caminhoAutorizacao, lixo);
        const e = resultadoDe(await chamar(c, ESTADO));
        assert.equal(e.ativa, false, lixo);
        const r = await chamar(c, DMS_EM_MASSA, { itens: [dm(1)] });
        assert.equal(r.isError, true, lixo);
        assert.equal(mensagensEnviadas.length, 0);
      }
    });
  });

  describe("várias cópias do servidor dividem o arquivo", () => {
    const criarSimples = (ctx: Contexto, limite: number) => ctx.autorizacoes.criar({ dm: true, comentarios: false, posts: "todos", instrucoes: "x", modelo: null, limite, horas: 1 });

    it("duas cópias reservando ao mesmo tempo não passam do limite", async () => {
      const a = m.ctx;
      const b = outraCopia(m, { agora: () => agora });
      await criarSimples(a, 5);
      const ids = Array.from({ length: 24 }, (_, i) => `1784199000000000${String(i).padStart(2, "0")}`);
      const resultados = await Promise.all(ids.map((id, i) => (i % 2 === 0 ? a : b).autorizacoes.reservar(id)));
      assert.equal(resultados.filter((x) => x.ok).length, 5, "só cinco vagas, divididas entre as duas cópias");
      const sem = resultados.filter((x) => !x.ok) as Array<{ ok: false; motivo: string }>;
      assert.ok(sem.every((x) => /o limite de 5 respostas desta autorização foi atingido/.test(x.motivo)));
      // Confirmar as cinco fecha a autorização, e as cópias concordam.
      for (const [i, r] of resultados.entries()) if (r.ok) await (i % 2 === 0 ? a : b).autorizacoes.confirmarEnvio(ids[i]!, null, "dm", r.id);
      for (const ctx of [a, b]) {
        const u = (await ctx.autorizacoes.ultima())!;
        assert.deepEqual([u.ativa, u.usadas, u.encerrada_por], [false, 5, "esgotada"]);
      }
    });

    it("duas cópias não respondem à mesma pessoa duas vezes", async () => {
      const a = m.ctx;
      const b = outraCopia(m, { agora: () => agora });
      await criarSimples(a, 50);
      for (let rodada = 0; rodada < 10; rodada++) {
        const id = `1784188000000000${rodada}`;
        const [x, y] = await Promise.all([a.autorizacoes.reservar(id), b.autorizacoes.reservar(id)]);
        assert.equal([x, y].filter((r) => r.ok).length, 1, `rodada ${rodada}: só uma cópia fica com a pessoa`);
      }
    });

    it("duas cópias enviando a mesma lista de DMs: cada pessoa recebe uma resposta só e o total não passa do limite", async () => {
      const a = m.ctx;
      const b = outraCopia(m, { agora: () => agora });
      const ca = await cliente(a);
      const cb = await cliente(b);
      await autorizar(ca, { instrucoes: INSTRUCOES, comentarios: false }, donoNovo({ comentarios: false, modelo: undefined, limite: 5 }));
      const itens = PESSOAS.map((_, i) => dm(i + 1));
      const [ra, rb] = await Promise.all([chamar(ca, DMS_EM_MASSA, { itens }), chamar(cb, DMS_EM_MASSA, { itens })]);
      assert.equal(ra.isError, undefined, textoDe(ra));
      assert.equal(rb.isError, undefined, textoDe(rb));
      assert.equal(mensagensEnviadas.length, 5, "o limite é um só, mesmo com duas cópias enviando");
      assert.equal(new Set(mensagensEnviadas.map((x) => x.para)).size, 5, "ninguém recebeu duas vezes");
      assert.equal(resultadoDe(ra).enviados + resultadoDe(rb).enviados, 5);
      const e = resultadoDe(await chamar(ca, ESTADO));
      assert.deepEqual([e.ativa, e.usadas, e.encerrada_por], [false, 5, "esgotada"]);
    });

    it("duas cópias enviando comentários e DMs juntos dividem o mesmo limite", async () => {
      guardar(...Array.from({ length: 6 }, (_, i) => comentario(i + 1, i % 2 === 0 ? POST : OUTRO_POST)));
      const a = m.ctx;
      const b = outraCopia(m, { agora: () => agora });
      const ca = await cliente(a);
      const cb = await cliente(b);
      await autorizar(ca, NOVO, donoNovo({ limite: 7 }));
      await Promise.all([listar(ca, POST), listar(ca, OUTRO_POST), listar(cb, POST), listar(cb, OUTRO_POST)]);
      const ids = comentarios.size > 0 ? [...comentarios.keys()] : [];
      await Promise.all([
        chamar(ca, COMENTARIOS_EM_MASSA, { comentarios: ids }),
        chamar(cb, COMENTARIOS_EM_MASSA, { comentarios: ids }),
        chamar(ca, DMS_EM_MASSA, { itens: PESSOAS.slice(0, 4).map((_, i) => dm(i + 1)) }),
        chamar(cb, DMS_EM_MASSA, { itens: PESSOAS.slice(0, 4).map((_, i) => dm(i + 1)) }),
      ]);
      assert.equal(respostasEnviadas.length + mensagensEnviadas.length, 7, "no total, o limite de 7");
      assert.equal(new Set(respostasEnviadas.map((x) => x.comentario)).size, respostasEnviadas.length, "nenhum comentário duas vezes");
      assert.equal(new Set(mensagensEnviadas.map((x) => x.para)).size, mensagensEnviadas.length, "nenhuma pessoa duas vezes");
    });

    it("quatro processos de verdade disputando as mesmas 40 pessoas: o arquivo fecha com o limite exato e ninguém repetido", async () => {
      await criarSimples(m.ctx, 25);
      const copia = new URL("./copia-do-servidor.ts", import.meta.url).pathname;
      const saidas = await Promise.all(
        ["A", "B", "C", "D"].map(
          (quem) =>
            new Promise<{ quem: string; ok: number }>((pronto, falhou) => {
              const filho = spawn(process.execPath, [copia, m.caminhoAutorizacao, quem, "60"], { stdio: ["ignore", "pipe", "pipe"] });
              let saida = "";
              let erro = "";
              filho.stdout.on("data", (parte) => (saida += parte));
              filho.stderr.on("data", (parte) => (erro += parte));
              filho.on("exit", (codigo) => (codigo === 0 ? pronto(JSON.parse(saida) as { quem: string; ok: number }) : falhou(new Error(`${quem} saiu com ${codigo}: ${erro}`))));
            }),
        ),
      );
      const gravado = JSON.parse(readFileSync(m.caminhoAutorizacao, "utf8")) as { contas: Record<string, { respondidas: Array<{ id: string }> }>; fim?: string };
      // 0.10.0: o arquivo é da versão 2, com o que cada conta respondeu.
      const arquivo = { respondidas: gravado.contas[IG]!.respondidas, fim: gravado.fim };
      assert.equal(saidas.reduce((soma, x) => soma + x.ok, 0), 25, "a soma do que cada processo conseguiu é o limite");
      assert.equal(arquivo.respondidas.length, 25);
      assert.equal(new Set(arquivo.respondidas.map((r) => r.id)).size, 25, "ninguém respondido duas vezes");
      assert.equal(arquivo.fim, "esgotada");
      assert.ok(!existsSync(`${m.caminhoAutorizacao}.lock`), "nenhuma trava ficou para trás");
    });

    it("uma reserva que ninguém confirmou (processo que caiu) deixa de contar depois de 5 minutos", async () => {
      const a = m.ctx;
      await criarSimples(a, 1);
      const primeira = await a.autorizacoes.reservar("17841400099999999");
      assert.equal(primeira.ok, true);
      const durante = await outraCopia(m, { agora: () => agora }).autorizacoes.reservar("17841400099999998");
      assert.equal(durante.ok, false, "a vaga está reservada");
      agora += 6 * MIN;
      const depois = await outraCopia(m, { agora: () => agora }).autorizacoes.reservar("17841400099999998");
      assert.equal(depois.ok, true, "a reserva velha caiu");
    });

    it("uma trava de arquivo esquecida (processo que caiu) é tomada depois de 10 segundos", async () => {
      await criarSimples(m.ctx, 3);
      const trava = `${m.caminhoAutorizacao}.lock`;
      writeFileSync(trava, "de-um-processo-que-caiu");
      const antiga = new Date(Date.now() - 60_000);
      utimesSync(trava, antiga, antiga);
      const r = await m.ctx.autorizacoes.reservar("17841400099999997");
      assert.equal(r.ok, true);
      assert.ok(!existsSync(trava), "a trava foi solta no fim");
    });
  });

  describe("compatibilidade com a chamada antiga (tipo)", () => {
    it("`tipo: \"dm\"` libera só DMs e `tipo: \"comentario\"` com `midia_id` libera só comentários daquele post", async () => {
      guardar(comentario(1, POST), comentario(2, OUTRO_POST));
      const c = await cliente();
      await autorizar(c, { tipo: "dm", instrucoes: INSTRUCOES, limite: 100, horas: 2 }, donoNovo({ dm: true, comentarios: false, modelo: undefined, limite: 100, horas: 2 }));
      let e = resultadoDe(await chamar(c, ESTADO));
      assert.deepEqual([e.dm, e.comentarios, e.limite], [true, false, 100]);
      assert.equal(resultadoDe(await chamar(c, DMS_EM_MASSA, { itens: [dm(1)] })).enviados, 1);
      const semComentario = await chamar(c, COMENTARIOS_EM_MASSA, { comentarios: [{ comentario_id: "c1", texto: "Oi" }] });
      assert.equal(semComentario.isError, true);
      assert.match(textoDe(semComentario), /não libera comentários \(só DMs\)/);

      // A de comentário substitui a de DM (é uma só) e vale só para o post dela.
      await autorizar(c, { tipo: "comentario", midia_id: POST, modelo: MODELO, limite: 100, horas: 2 }, donoNovo({ dm: false, comentarios: true, instrucoes: "", limite: 100, horas: 2 }));
      e = resultadoDe(await chamar(c, ESTADO));
      assert.deepEqual([e.dm, e.comentarios, e.posts, e.modelo, e.usadas], [false, true, [POST], MODELO, 0]);
      await listar(c, POST);
      await listar(c, OUTRO_POST);
      const r = await chamar(c, COMENTARIOS_EM_MASSA, { comentarios: ["c1", "c2"] });
      assert.deepEqual(resultadoDe(r).itens.map((i: any) => i.estado), ["enviado", "pulado"]);
      const semDm = await chamar(c, DMS_EM_MASSA, { itens: [dm(2)] });
      assert.equal(semDm.isError, true);
      assert.match(textoDe(semDm), /não libera DMs \(só comentários\)/);
      // Com a autorização só de comentários, ig_responder_dm volta a abrir o formulário.
      assert.equal((await chamar(c, "ig_responder_dm", dm(3))).resultType, "input_required");
      assert.equal(mensagensEnviadas.length, 1);
    });
  });

  describe("prazos e limites novos", () => {
    it("o formulário vale 30 minutos: aos 29 ainda vale, aos 31 venceu", async () => {
      const c = await cliente();
      const aberto = await chamar(c, AUTORIZAR, NOVO);
      assert.doesNotMatch(formularioDe(aberto).message, /Vale por/, "o formulário não diz mais a validade; ela continua valendo no servidor");
      agora += 29 * MIN;
      const ok = await voltar(c, AUTORIZAR, NOVO, aberto, aceitar(donoNovo()));
      assert.equal(ok.isError, undefined, textoDe(ok));

      const tarde = await chamar(c, AUTORIZAR, NOVO);
      agora += 31 * MIN;
      const vencido = await voltar(c, AUTORIZAR, NOVO, tarde, aceitar(donoNovo()));
      assert.equal(vencido.isError, true);
      assert.match(textoDe(vencido), /venceu \(30 minutos\)/);
    });

    it("limite até 1000 e horas até 24 valem; 1001 e 25 são recusados; os padrões são 500 e 6", async () => {
      const c = await cliente();
      const { r } = await autorizar(c, { ...NOVO, limite: 1000, horas: 24 }, donoNovo({ limite: 1000, horas: 24 }));
      assert.deepEqual([(resultadoDe(r).resultado as any).limite, (resultadoDe(r).resultado as any).horas], [1000, 24]);
      for (const ruim of [{ ...NOVO, limite: 1001 }, { ...NOVO, horas: 25 }, { ...NOVO, limite: 0 }]) assert.equal((await chamar(c, AUTORIZAR, ruim)).isError, true, JSON.stringify(ruim));
      const p = formularioDe(await chamar(c, AUTORIZAR, NOVO)).requestedSchema.properties;
      assert.deepEqual([p.limite!.default, p.horas!.default], [500, 6]);
    });

    it("lote de 15 itens é aceito e 16 é recusado, e a descrição manda usar a autorização para muitas respostas", async () => {
      for (let i = 1; i <= 16; i++) {
        guardar(comentario(i));
        m.graphFalsa.rota("GET", `/c${i}`, { corpo: { id: `c${i}`, username: `aluno.${i}`, text: `Quanto custa o c${i}?`, hidden: false, media: { id: POST } } });
        m.graphFalsa.rota("POST", `/c${i}/replies`, { corpo: { id: `r-c${i}` } });
      }
      const c = await cliente();
      const itens = (n: number) => Array.from({ length: n }, (_, i) => ({ tipo: "comentario", comentario_id: `c${i + 1}`, texto: `Oi ${i + 1}` }));
      const dezesseis = await chamar(c, LOTE, { itens: itens(16) });
      assert.equal(dezesseis.isError, true);
      assert.equal(dezesseis.resultType, undefined);
      assert.match(textoDe(dezesseis), /<= 15/);
      const quinze = await chamar(c, LOTE, { itens: itens(15) });
      assert.equal(quinze.resultType, "input_required", textoDe(quinze));
      assert.equal(Object.keys(formularioDe(quinze).requestedSchema.properties).length, 30);
      const { tools } = await c.listTools();
      const descricao = tools.find((t) => t.name === LOTE)!.description ?? "";
      assert.match(descricao, /de 1 a 15 respostas/);
      assert.match(descricao, /para muitas respostas \(mais de 15\), use ig_autorizar_respostas/);
    });
  });
});
