// Comentário vira DM: o gatilho `palavra_comentario` nas regras do webhook, vistas pelo conector. (1) conferência da regra antes do
// formulário e o acordo com a do Worker; (2) o que o dono lê no formulário; (3) ponta a ponta com o Worker de verdade (SQLite em
// memória) e a Graph falsa: criar pelo formulário, o comentário chegar, a resposta no privado e em público, a listagem, o histórico
// com os pulos e ig_eventos_recebidos. Nada sai da máquina.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { blocosDaRegra, conferirEdicao, conferirRegra, fraseDoDisparo, fraseDoGatilho, resumoDaRegra, type DadosDaRegra } from "../src/regras.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { INSTRUCOES } from "../src/servidor.ts";
import type { Webhook } from "../src/webhook-fila.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, formularioDe, textoDe, voltar, type Cliente, type Resultado } from "./formulario-ajuda.ts";
import { CONTA_TESTE, TOKEN_TESTE } from "./graph-falsa.ts";
import { validarNovaRegra } from "../../webhook-fila/src/regra.ts";
import worker from "../../webhook-fila/src/index.ts";
import { montarEnvDeRegras, postar, webhookDeComentario } from "../../webhook-fila/test/ajuda.ts";

const URL_DO_WORKER = "https://instagram-webhook-minimo.exemplo.workers.dev";
const TOKEN = "relay-token-de-teste-0123456789abcdef";
const ADMIN = "admin-segredo-de-teste-0123456789abcdef";
const PESSOA = "17841400000000111";
const REEL = "17900000000000001";
const LINK = "https://exemplo.com.br/link-do-ebook";
const agora = Date.UTC(2026, 11, 9);

const regraEuQuero = (extra: Record<string, unknown> = {}) => ({
  nome: "Eu quero",
  gatilho: { tipo: "palavra_comentario", palavras: ["eu quero"], posts: [REEL] },
  acao: { privado: { texto: "Aqui está o seu link!", botoes: [{ titulo: "Baixar", url: LINK }] }, publico: ["Te mandei no privado, {usuario}!", "Olha lá no privado, {usuario}!"] },
  ...extra,
});

describe("comentário vira DM: conferir a regra antes do formulário", () => {
  it("regra válida: padrões do gatilho (modo contem, todos os posts) e das travas", () => {
    const r = conferirRegra({ nome: "x", gatilho: { tipo: "palavra_comentario", palavras: [" Eu quero "] }, acao: { publico: ["Oi!"] } }, agora);
    assert.deepEqual(r.gatilho, { tipo: "palavra_comentario", palavras: ["Eu quero"], modo: "contem", qualquer: false, posts: "todos" });
    assert.deepEqual(r.acao, { publico: ["Oi!"] });
    assert.equal(r.travas.uma_vez_por_pessoa, false);
    const q = conferirRegra({ nome: "x", gatilho: { tipo: "palavra_comentario", qualquer: true, posts: [REEL, REEL] }, acao: { privado: { texto: "oi" } } }, agora);
    assert.deepEqual(q.gatilho, { tipo: "palavra_comentario", palavras: [], modo: "contem", qualquer: true, posts: [REEL] });
  });

  it("recusa em português, antes de qualquer formulário", () => {
    const base = { nome: "x", gatilho: { tipo: "palavra_comentario", palavras: ["a"] }, acao: { publico: ["oi"] } };
    const ruins: Array<[Record<string, unknown>, RegExp]> = [
      [{ ...base, gatilho: { tipo: "palavra_comentario" } }, /mande as `palavras`/],
      [{ ...base, gatilho: { tipo: "palavra_comentario", qualquer: true, palavras: ["a"] } }, /não há palavras/],
      [{ ...base, gatilho: { tipo: "palavra_comentario", palavras: ["a"], posts: [] } }, /`posts` é "todos"/],
      [{ ...base, gatilho: { tipo: "palavra_comentario", palavras: ["a"], posts: ["abc"] } }, /id numérico/],
      [{ ...base, gatilho: { tipo: "palavra_comentario", palavras: ["a"], extra: 1 } }, /só tem `tipo`/],
      [{ ...base, acao: {} }, /mande `publico`/],
      [{ ...base, acao: { texto: "oi" } }, /não `texto`/],
      [{ ...base, acao: { publico: [] } }, /de 1 a 5 textos/],
      [{ ...base, acao: { publico: ["a", "b", "c", "d", "e", "f"] } }, /6 textos; o máximo é 5/],
      [{ ...base, acao: { publico: ["{usuario} e {usuario}"] } }, /só pode aparecer uma vez/],
      [{ ...base, acao: { publico: ["Oi {nome}"] } }, /{nome} não funciona/],
      [{ ...base, acao: { publico: ["x".repeat(2201)] } }, /2201 caracteres/],
      [{ ...base, acao: { privado: { texto: "oi {usuario}" } } }, /Ação, `privado`: {nome} e {usuario} não funcionam/],
      [{ ...base, acao: { privado: { texto: "oi", botoes: [{ titulo: "a", url: "http://a.com" }] } } }, /https/],
      [{ ...base, acao: { privado: { so_marcar: true } } }, /`so_marcar` não existe/],
      [{ nome: "x", gatilho: { tipo: "postback", payload: "A" }, acao: { publico: ["oi"] } }, /são da regra de comentário/],
    ];
    for (const [entrada, procurado] of ruins) assert.throws(() => conferirRegra(entrada as never, agora), procurado, JSON.stringify(entrada));
  });

  it("o conector e o Worker aceitam e recusam as mesmas regras de comentário", () => {
    const g = (extra: Record<string, unknown> = {}) => ({ tipo: "palavra_comentario", palavras: ["a"], ...extra });
    const base = { nome: "x", gatilho: g(), acao: { publico: ["oi"] } };
    const casos: Array<Record<string, unknown>> = [
      base,
      { ...base, gatilho: g({ modo: "igual" }) },
      { ...base, gatilho: g({ modo: "parecido" }) },
      { ...base, gatilho: g({ posts: "todos" }) },
      { ...base, gatilho: g({ posts: [REEL] }) },
      { ...base, gatilho: g({ posts: [] }) },
      { ...base, gatilho: g({ posts: ["12"] }) },
      { ...base, gatilho: g({ posts: Array.from({ length: 50 }, (_, i) => String(10000 + i)) }) },
      { ...base, gatilho: g({ posts: Array.from({ length: 51 }, (_, i) => String(10000 + i)) }) },
      { ...base, gatilho: { tipo: "palavra_comentario", qualquer: true } },
      { ...base, gatilho: { tipo: "palavra_comentario", qualquer: true, palavras: ["a"] } },
      { ...base, gatilho: { tipo: "palavra_comentario", qualquer: true, modo: "igual" } },
      { ...base, gatilho: { tipo: "palavra_comentario", qualquer: false } },
      { ...base, gatilho: g({ palavras: Array.from({ length: 20 }, (_, i) => `p${i}`) }) },
      { ...base, gatilho: g({ palavras: Array.from({ length: 21 }, (_, i) => `p${i}`) }) },
      { ...base, acao: { publico: ["a", "b", "c", "d", "e"] } },
      { ...base, acao: { publico: ["a", "b", "c", "d", "e", "f"] } },
      { ...base, acao: { publico: ["é".repeat(2200)] } },
      { ...base, acao: { publico: ["é".repeat(2201)] } },
      { ...base, acao: { publico: ["{usuario}"] } },
      { ...base, acao: { publico: ["{usuario} {USUARIO}"] } },
      { ...base, acao: { publico: ["{nome}"] } },
      { ...base, acao: { publico: [""] } },
      { ...base, acao: { privado: { texto: "oi" } } },
      { ...base, acao: { privado: { texto: "oi" }, publico: ["oi"] } },
      { ...base, acao: { privado: { cartao: [{ titulo: "t", subtitulo: "s" }] } } },
      { ...base, acao: { privado: { texto: "x", respostas_rapidas: [{ titulo: "Sim" }] } } },
      { ...base, acao: { privado: { texto: "x".repeat(641), botoes: [{ titulo: "a", url: LINK }] } } },
      { ...base, acao: { privado: { so_marcar: true } } },
      { ...base, acao: { texto: "oi" } },
      { ...base, acao: {} },
      { nome: "x", gatilho: { tipo: "postback", payload: "A" }, acao: { publico: ["oi"] } },
    ];
    for (const c of casos) {
      let conector = true;
      let w = true;
      try {
        conferirRegra(c as never, Date.now());
      } catch {
        conector = false;
      }
      try {
        validarNovaRegra(c, Date.now());
      } catch {
        w = false;
      }
      assert.equal(conector, w, `desacordo para ${JSON.stringify(c).slice(0, 140)}: conector=${conector} worker=${w}`);
    }
  });

  it("edição: gatilho e ação precisam combinar depois da mudança", () => {
    const atual: DadosDaRegra = conferirRegra(regraEuQuero() as never, agora);
    assert.throws(() => conferirEdicao(atual, { gatilho: { tipo: "postback", payload: "A" } }, agora), /agora é de DM/);
    const dm = conferirEdicao(atual, { gatilho: { tipo: "postback", payload: "A" }, acao: { texto: "oi" } }, agora);
    assert.equal(dm.depois.gatilho.tipo, "postback");
    const so = conferirEdicao(atual, { acao: { publico: ["novo"] } }, agora);
    assert.deepEqual(so.depois.acao, { publico: ["novo"] });
    const doDM: DadosDaRegra = conferirRegra({ nome: "x", gatilho: { tipo: "postback", payload: "A" }, acao: { texto: "oi" } }, agora);
    assert.throws(() => conferirEdicao(doDM, { gatilho: { tipo: "palavra_comentario", palavras: ["a"] } }, agora), /agora é de comentário/);
  });
});

describe("comentário vira DM: o que o dono lê", () => {
  const regra = conferirRegra(regraEuQuero() as never, agora);

  it("o gatilho em uma frase: palavras, qualquer, posts", () => {
    assert.match(fraseDoGatilho(regra.gatilho), /^alguém comenta a palavra "eu quero" em 1 post escolhido/);
    assert.equal(fraseDoGatilho(conferirRegra({ nome: "x", gatilho: { tipo: "palavra_comentario", qualquer: true }, acao: { publico: ["a"] } }, agora).gatilho), "alguém comenta qualquer coisa em todos os posts e reels");
    assert.match(fraseDoGatilho(conferirRegra({ nome: "x", gatilho: { tipo: "palavra_comentario", palavras: ["quero", "sim"], modo: "igual" } , acao: { publico: ["a"] } }, agora).gatilho), /^alguém comenta só "quero", "sim" em todos os posts e reels/);
  });

  it("o corpo do formulário: quando, a resposta pública com todas as variações, a DM com o botão e o endereço inteiro, as travas", () => {
    const texto = blocosDaRegra(regra).map((b) => b.join("\n")).join("\n\n");
    assert.match(texto, /Quando alguém comenta a palavra "eu quero" em 1 post escolhido/);
    assert.ok(texto.includes(`Posts: ${REEL}.`));
    assert.match(texto, /Responde em público \(a cada vez, uma destas, sorteada; \{usuario\} vira o @ de quem comentou\):/);
    assert.ok(texto.includes('- "Te mandei no privado, {usuario}!"'));
    assert.ok(texto.includes('- "Olha lá no privado, {usuario}!"'));
    assert.match(texto, /Manda no privado, exatamente:/);
    assert.ok(texto.includes("Aqui está o seu link!"));
    assert.ok(texto.includes(`"Baixar" → ${LINK}`));
    assert.match(texto, /Regras da Meta: no privado, uma resposta por comentário, até 7 dias depois dele e até 750 por hora na conta\./);
    assert.match(texto, /No máximo 30 por hora nesta regra/);
  });

  it("só pública: sem a linha da Meta para o privado; só privado: sem a parte pública", () => {
    const publica = blocosDaRegra(conferirRegra({ nome: "x", gatilho: { tipo: "palavra_comentario", qualquer: true }, acao: { publico: ["Valeu!"] } }, agora)).flat().join("\n");
    assert.doesNotMatch(publica, /Regras da Meta/);
    assert.doesNotMatch(publica, /Manda no privado/);
    const privada = blocosDaRegra(conferirRegra({ nome: "x", gatilho: { tipo: "palavra_comentario", qualquer: true }, acao: { privado: { texto: "oi" } } }, agora)).flat().join("\n");
    assert.doesNotMatch(privada, /Responde em público/);
    assert.match(privada, /Regras da Meta/);
  });

  it("o resumo de uma frase para as listas", () => {
    assert.match(resumoDaRegra(regra), /^Quando alguém comenta a palavra "eu quero".*: responde em público \(2 variações\) e manda no privado "Aqui está o seu link!" com 1 botão\.$/);
  });

  it("a frase do disparo: respondeu, pulado, erro de cada canal", () => {
    const base = { id: 1, regra_id: "a", regra_nome: "R", pessoa: PESSOA, quando: "2026-12-09T12:00:00.000Z", usuario: "maria", comentario_id: "c1" };
    assert.equal(fraseDoDisparo({ ...base, resultado: "ok", codigo: null, privado: "ok", publico: "ok" }), "respondeu @maria no privado e em público");
    assert.equal(fraseDoDisparo({ ...base, resultado: "pulado", codigo: "ja_respondido" }), "pulado: já respondido");
    assert.equal(fraseDoDisparo({ ...base, resultado: "pulado", codigo: "limite_privadas" }), "pulado: limite de 750/h");
    assert.equal(fraseDoDisparo({ ...base, resultado: "pulado", codigo: "comentario_de_resposta" }), "pulado: comentário de resposta");
    assert.equal(fraseDoDisparo({ ...base, resultado: "erro", codigo: "privado:10/2534022", privado: "erro", publico: "ok" }), "respondeu @maria em público; erro no privado: a Meta recusou (código 10/2534022)");
    assert.equal(fraseDoDisparo({ id: 2, regra_id: "a", regra_nome: "R", pessoa: PESSOA, quando: "x", resultado: "erro", codigo: "sem_token" }), "erro: o Worker está sem o token desta conta");
    assert.equal(fraseDoDisparo({ id: 3, regra_id: "a", regra_nome: "R", pessoa: PESSOA, quando: "x", resultado: "ok", codigo: null }), "respondeu");
  });

  it("as instruções do servidor explicam o gatilho e o campo `comments` do webhook", () => {
    assert.match(INSTRUCOES, /palavra_comentario/);
    assert.match(INSTRUCOES, /assinar o campo `comments` do webhook/);
  });
});

describe("comentário vira DM: ponta a ponta com o Worker de verdade", () => {
  let m: Montagem;
  let w: ReturnType<typeof montarEnvDeRegras>;
  const fechamentos: Array<() => Promise<void>> = [];
  const ambienteAntes = process.env.IG_INSTALACAO;

  beforeEach(async () => {
    delete process.env.IG_INSTALACAO;
    esquecerSegredos();
    m = await montar();
    m.ctx.conta.arroba = CONTA_TESTE.username;
    w = montarEnvDeRegras({ RELAY_TOKEN: TOKEN, ADMIN_SECRET: ADMIN, IG_TOKEN: undefined, RELOGIO: () => Date.now(), ALEATORIO: () => 0 });
    const fetchDoWorker = (async (entrada: string | URL | Request, init?: RequestInit) => worker.fetch(new Request(String(entrada), init), w.env)) as typeof fetch;
    m.ctx.webhook = { resolver: async () => ({ estado: "ok", url: URL_DO_WORKER, token: TOKEN, admin: ADMIN }) as Webhook, fetch: fetchDoWorker };
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    if (ambienteAntes === undefined) delete process.env.IG_INSTALACAO;
    else process.env.IG_INSTALACAO = ambienteAntes;
    await m.fechar();
  });

  async function cliente(): Promise<Cliente> {
    const { cliente: c, fechar } = await conectarComFormulario(m.ctx, {});
    fechamentos.push(fechar);
    return c;
  }
  const resultadoDe = (r: Resultado) => r.structuredContent as Record<string, any>;
  async function dizerSim(c: Cliente, nome: string, args: Record<string, unknown>): Promise<Resultado> {
    const aberto = await chamar(c, nome, args);
    assert.equal(aberto.resultType, "input_required", textoDe(aberto));
    return voltar(c, nome, args, aberto, aceitar({ confirmo: true }));
  }
  const comentar = (o: Parameters<typeof webhookDeComentario>[0] = {}) => postar(w.env, webhookDeComentario({ conta: CONTA_TESTE.id, de: PESSOA, midia: REEL, quando: Date.now() - 2_000, ...o }));

  it("o formulário de criar a regra mostra, para o dono, quando, a resposta pública, a DM e as travas", async () => {
    const c = await cliente();
    const aberto = await chamar(c, "ig_criar_regra", regraEuQuero());
    assert.equal(aberto.resultType, "input_required", textoDe(aberto));
    const f = formularioDe(aberto);
    assert.match(f.message, /Criar a regra "Eu quero" para @conta_de_teste\./);
    assert.match(f.message, /Quando alguém comenta a palavra "eu quero" em 1 post escolhido/);
    assert.match(f.message, /Te mandei no privado, \{usuario\}!/);
    assert.ok(f.message.includes(`"Baixar" → ${LINK}`));
    assert.match(f.message, /Regras da Meta/);
    assert.match(f.message, /responde sozinha, a qualquer hora/);
    assert.ok(!f.message.includes(PESSOA));
  });

  it("criar, o comentário chegar, o Worker responder no privado e em público; o conector lista a regra, os disparos e o evento", async () => {
    const c = await cliente();
    await dizerSim(c, "ig_enviar_token_ao_webhook", {});
    const criada = await dizerSim(c, "ig_criar_regra", regraEuQuero());
    assert.equal(criada.isError, undefined, textoDe(criada));
    const id = resultadoDe(criada).resultado.regra_id as string;

    await comentar({ id: "c1", texto: "EU QUERO!!", usuario: "maria" });
    assert.equal(w.graph.chamadas.length, 2);
    const [dm, publica] = w.graph.chamadas;
    assert.equal(dm!.url, `https://graph.facebook.com/v27.0/${CONTA_TESTE.id}/messages`);
    assert.equal(dm!.autorizacao, `Bearer ${TOKEN_TESTE}`);
    assert.deepEqual(dm!.corpo.recipient, { comment_id: "c1" });
    assert.equal(dm!.corpo.message.attachment.payload.buttons[0].url, LINK);
    assert.equal(publica!.url, "https://graph.facebook.com/v27.0/c1/replies");
    assert.deepEqual(publica!.corpo, { message: "Te mandei no privado, @maria!" });

    // Quem comentou de novo, no mesmo post, é outro comentário: responde de novo (a trava por pessoa vem desligada). Uma resposta a comentário, não.
    await comentar({ id: "c2", texto: "eu quero", usuario: "maria" });
    await comentar({ id: "c3", texto: "eu quero", usuario: "joao", de: "17841400000000222", parent: "c1" });
    await comentar({ id: "c4", texto: "bom dia", usuario: "ana", de: "17841400000000333" });
    assert.equal(w.graph.chamadas.length, 4);

    const lista = resultadoDe(await chamar(c, "ig_listar_regras"));
    assert.equal(lista.regras[0].id, id);
    assert.match(lista.regras[0].resumo, /Quando alguém comenta a palavra "eu quero".*responde em público \(2 variações\) e manda no privado/);
    assert.equal(lista.regras[0].disparos, 2);

    const h = resultadoDe(await chamar(c, "ig_disparos_das_regras"));
    assert.deepEqual(
      h.disparos.map((d: Record<string, any>) => [d.resultado, d.frase]),
      [["ok", "respondeu @maria no privado e em público"], ["ok", "respondeu @maria no privado e em público"], ["pulado", "pulado: comentário de resposta"]],
    );
    assert.equal(h.disparos[0].comentario_id, "c1");
    assert.equal(h.disparos[0].usuario, "maria");
    assert.equal(h.disparos[0].privado, "ok");
    assert.equal(h.disparos[0].publico, "ok");
    assert.equal(h.disparos[2].motivo, "comentário de resposta");
    assert.ok(!JSON.stringify(h).includes("bom dia"), "nunca o texto do comentário");

    const e = resultadoDe(await chamar(c, "ig_eventos_recebidos")).eventos as Array<Record<string, any>>;
    assert.equal(e.length, 4);
    assert.equal(e[0]!.tipo, "comentario");
    assert.deepEqual(e[0]!.comentario, { id: "c1", post_id: REEL });
    assert.equal(e[0]!.quem.username, "maria");
    assert.equal(e[0]!.conteudo_de_terceiros.texto, "EU QUERO!!");
    assert.equal(e[0]!.respondido_por_regra, id);
    assert.equal(e[2]!.comentario.resposta_ao_comentario, "c1");
    assert.equal(e[2]!.respondido_por_regra, undefined);
  });

  it("editar a regra: trocar o gatilho de comentário para DM sem trocar a ação é recusado antes do formulário", async () => {
    const c = await cliente();
    await dizerSim(c, "ig_enviar_token_ao_webhook", {});
    const id = resultadoDe(await dizerSim(c, "ig_criar_regra", regraEuQuero())).resultado.regra_id as string;
    const ruim = await chamar(c, "ig_editar_regra", { regra_id: id, gatilho: { tipo: "postback", payload: "A" } });
    assert.equal(ruim.isError, true);
    assert.match(textoDe(ruim), /agora é de DM/);
    const bom = await dizerSim(c, "ig_editar_regra", { regra_id: id, acao: { publico: ["Só em público agora, {usuario}"] } });
    assert.equal(bom.isError, undefined, textoDe(bom));
    const depois = resultadoDe(await chamar(c, "ig_listar_regras")).regras[0];
    assert.deepEqual(depois.acao, { publico: ["Só em público agora, {usuario}"] });
  });

  it("nenhum token nem segredo aparece nas respostas", async () => {
    const c = await cliente();
    const saidas: string[] = [JSON.stringify(await dizerSim(c, "ig_enviar_token_ao_webhook", {}))];
    saidas.push(JSON.stringify(await dizerSim(c, "ig_criar_regra", regraEuQuero())));
    await comentar();
    for (const [n, args] of [["ig_listar_regras", {}], ["ig_disparos_das_regras", {}], ["ig_eventos_recebidos", {}]] as const) saidas.push(JSON.stringify(await chamar(c, n, args)));
    for (const s of saidas) for (const segredo of [TOKEN_TESTE, TOKEN, ADMIN]) assert.ok(!s.includes(segredo), `vazou ${segredo.slice(0, 8)}…`);
  });
});
