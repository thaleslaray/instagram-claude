// Comentário vira DM: o campo `comments` do webhook, o gatilho `palavra_comentario`, a resposta no privado e em público, as travas da
// Meta e os pulos registrados. Sem rede: a Graph é falsa, o relógio e o sorteio são do teste.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { extrairEventos } from "../src/eventos.ts";
import { gatilhoCasa } from "../src/regra.ts";
import { admin, AGORA, graphFalsa, itemDeAgora, MEU_ID, montarEnvDeRegras, PESSOA, postar, puxar, TOKEN_DO_SEGREDO, webhook, webhookDeComentario } from "./ajuda.ts";

type Corpo = Record<string, any>;
type Montagem = ReturnType<typeof montarEnvDeRegras>;
const ler = async (r: Response): Promise<Corpo> => (await r.json()) as Corpo;
const DIA = 24 * 60 * 60 * 1000;
const HORA = 60 * 60 * 1000;
const REEL = "17900000000000001";
const OUTRO_REEL = "17900000000000002";

const regraDeComentario = (extra: Corpo = {}): Corpo => ({
  nome: "Eu quero",
  gatilho: { tipo: "palavra_comentario", palavras: ["eu quero"] },
  acao: { privado: { texto: "Aqui está o link!", botoes: [{ titulo: "Abrir", url: "https://exemplo.com/link" }] }, publico: ["Te mandei no privado, {usuario}!"] },
  ...extra,
});

async function criar(m: Montagem, dados: Corpo): Promise<Corpo> {
  const r = await admin(m.env, "POST", "/regras", dados);
  assert.equal(r.status, 201, JSON.stringify(await r.clone().json()));
  return ((await ler(r)) as { regra: Corpo }).regra;
}
const disparos = async (m: Montagem): Promise<Corpo[]> => (await ler(await admin(m.env, "GET", "/disparos"))).disparos;
const eventos = async (m: Montagem): Promise<Corpo[]> => ((await (await puxar(m.env)).json()) as { eventos: Corpo[] }).eventos;

describe("o campo comments do webhook", () => {
  it("vira um evento `comentario` com quem, o texto, o comentário, a mídia e o @", () => {
    const [e, ...resto] = extrairEventos(webhookDeComentario({ id: "c9", texto: "EU QUERO!", usuario: "joana", midia: REEL }));
    assert.equal(resto.length, 0);
    assert.equal(e!.tipo, "comentario");
    assert.equal(e!.chave, "c:c9");
    assert.equal(e!.sender_id, PESSOA);
    assert.equal(e!.recipient_id, MEU_ID);
    assert.equal(e!.texto, "EU QUERO!");
    assert.deepEqual(e!.comentario, { id: "c9", midia_id: REEL, midia_tipo: "REELS", parent_id: null, usuario: "joana" });
  });

  it("aceita `comment_id` no lugar de `id` (formato da doc); sem id nenhum, ignora", () => {
    const base = webhookDeComentario();
    const v = base.entry[0]!.changes[0]!.value as Corpo;
    const { id, ...semId } = v;
    base.entry[0]!.changes[0]!.value = { ...semId, comment_id: "doc1" } as never;
    assert.equal(extrairEventos(base)[0]!.comentario!.id, "doc1");
    base.entry[0]!.changes[0]!.value = semId as never;
    assert.equal(extrairEventos(base).length, 0);
  });

  it("comentário da própria conta (a resposta pública que ela mesma deu) não vira evento", () => {
    assert.equal(extrairEventos(webhookDeComentario({ de: MEU_ID })).length, 0);
  });

  it("comentário de resposta vira evento e leva o parent_id", () => {
    assert.equal(extrairEventos(webhookDeComentario({ parent: "c0" }))[0]!.comentario!.parent_id, "c0");
  });

  it("aparece na fila (ig_eventos_recebidos) com os dados do comentário; os outros eventos não ganham o campo", async () => {
    const m = montarEnvDeRegras();
    await postar(m.env, webhookDeComentario({ id: "c1" }));
    await postar(m.env, webhook(itemDeAgora("texto", "oi", "m1")));
    const [c, d] = await eventos(m);
    assert.equal(c!.tipo, "comentario");
    assert.equal(c!.texto, "EU QUERO");
    assert.deepEqual(c!.comentario, { id: "c1", midia_id: REEL, midia_tipo: "REELS", parent_id: null, usuario: "maria" });
    assert.ok(!("comentario" in d!));
  });

  it("o mesmo comentário reenviado pela Meta não duplica", async () => {
    const m = montarEnvDeRegras();
    await postar(m.env, webhookDeComentario());
    await postar(m.env, webhookDeComentario());
    assert.equal((await eventos(m)).length, 1);
  });
});

describe("gatilho palavra_comentario: casamento", () => {
  const ev = (texto: string | null, midia: string | null = REEL) => ({ tipo: "comentario" as const, payload: null, texto, comentario: { id: "c", midia_id: midia, midia_tipo: null, parent_id: null, usuario: null } });
  const g = (extra: Corpo = {}) => ({ tipo: "palavra_comentario" as const, palavras: ["eu quero"], modo: "contem" as const, qualquer: false, posts: "todos" as const, ...extra });

  it("palavra inteira, sem acento e sem maiúsculas", () => {
    assert.ok(gatilhoCasa(g(), ev("EU QUERO!!")));
    assert.ok(gatilhoCasa(g({ palavras: ["Preço"] }), ev("qual o preco?")));
    assert.ok(!gatilhoCasa(g(), ev("eu queroo")));
    assert.ok(!gatilhoCasa(g(), ev(null)));
  });

  it("modo igual: o comentário é só a palavra", () => {
    assert.ok(gatilhoCasa(g({ modo: "igual", palavras: ["quero"] }), ev("Quero!")));
    assert.ok(!gatilhoCasa(g({ modo: "igual", palavras: ["quero"] }), ev("eu quero")));
  });

  it("qualquer: qualquer comentário, até sem texto", () => {
    assert.ok(gatilhoCasa(g({ qualquer: true, palavras: [] }), ev("bom dia")));
    assert.ok(gatilhoCasa(g({ qualquer: true, palavras: [] }), ev(null)));
  });

  it("posts: só os da lista", () => {
    assert.ok(gatilhoCasa(g({ posts: [REEL] }), ev("eu quero", REEL)));
    assert.ok(!gatilhoCasa(g({ posts: [REEL] }), ev("eu quero", OUTRO_REEL)));
    assert.ok(!gatilhoCasa(g({ posts: [REEL] }), ev("eu quero", null)));
  });

  it("só comentário: DM com a mesma palavra não casa, e comentário não casa gatilho de DM", () => {
    assert.ok(!gatilhoCasa(g(), { tipo: "mensagem", payload: null, texto: "eu quero" }));
    assert.ok(!gatilhoCasa({ tipo: "palavra_chave_dm", palavras: ["eu quero"], modo: "contem" }, ev("eu quero")));
  });
});

describe("validação da regra de comentário", () => {
  let m: Montagem;
  beforeEach(() => {
    m = montarEnvDeRegras();
  });
  const recusa = async (dados: unknown, procurado: RegExp) => {
    const r = await admin(m.env, "POST", "/regras", dados);
    assert.equal(r.status, 400, JSON.stringify(dados));
    assert.match((await ler(r)).erro, procurado);
  };
  const com = (gatilho?: Corpo, acao?: unknown) => regraDeComentario({ ...(gatilho ? { gatilho: { tipo: "palavra_comentario", ...gatilho } } : {}), ...(acao !== undefined ? { acao } : {}) });

  it("uma regra válida volta com os padrões: modo contem, todos os posts, travas de sempre (uma vez por pessoa desligada)", async () => {
    const r = await criar(m, regraDeComentario());
    assert.deepEqual(r.gatilho, { tipo: "palavra_comentario", palavras: ["eu quero"], modo: "contem", qualquer: false, posts: "todos" });
    assert.deepEqual(r.acao.publico, ["Te mandei no privado, {usuario}!"]);
    assert.equal(r.travas.uma_vez_por_pessoa, false);
  });

  it("qualquer: sem palavras; com posts da lista", async () => {
    const r = await criar(m, regraDeComentario({ gatilho: { tipo: "palavra_comentario", qualquer: true, posts: [REEL, REEL] } }));
    assert.deepEqual(r.gatilho, { tipo: "palavra_comentario", palavras: [], modo: "contem", qualquer: true, posts: [REEL] });
  });

  it("gatilho: palavras ou qualquer, posts, campos", async () => {
    await recusa(com({ palavras: undefined }), /mande as `palavras`/);
    await recusa(com({ palavras: [] }), /lista de 1 a 20 palavras/);
    await recusa(com({ qualquer: true, palavras: ["a"] }), /não há palavras/);
    await recusa(regraDeComentario({ gatilho: { tipo: "palavra_comentario", qualquer: true, modo: "igual" } }), /`modo` só vale com `palavras`/);
    await recusa(com({ qualquer: "sim", palavras: undefined }), /`qualquer` é verdadeiro ou falso/);
    await recusa(com({ posts: [] }), /`posts` é/);
    await recusa(com({ posts: ["abc"] }), /id numérico da mídia/);
    await recusa(com({ posts: "alguns" }), /`posts` é/);
    await recusa(com({ extra: 1 }), /só tem `tipo`/);
    await recusa(com({ palavras: ["a"], modo: "parecido" }), /`modo` é `contem`/);
  });

  it("ação: precisa de privado e/ou publico, com os limites", async () => {
    await recusa(com(undefined, {}), /mande `publico`/);
    await recusa(com(undefined, { texto: "oi" }), /não `texto`/);
    await recusa(com(undefined, { publico: [] }), /lista de 1 a 5/);
    await recusa(com(undefined, { publico: ["a", "b", "c", "d", "e", "f"] }), /6 textos; o máximo é 5/);
    await recusa(com(undefined, { publico: [" "] }), /o texto está vazio/);
    await recusa(com(undefined, { publico: ["x".repeat(2201)] }), /2201 caracteres/);
    await recusa(com(undefined, { publico: ["Oi {nome}"] }), /\{nome\} não funciona/);
    await recusa(com(undefined, { publico: ["{usuario} e {usuario}"] }), /só pode aparecer uma vez/);
    await recusa(com(undefined, { privado: { texto: "oi {usuario}" } }), /não funcionam nas regras/);
    await recusa(com(undefined, { privado: { so_marcar: true } }), /`so_marcar` não existe/);
    await recusa(com(undefined, { privado: { texto: "oi", botoes: [{ titulo: "Abrir", url: "http://exemplo.com" }] } }), /https/);
    await recusa(com(undefined, { privado: { texto: "oi" }, extra: 1 }), /campo desconhecido/);
  });

  it("só privado, só público e cartão no privado valem", async () => {
    await criar(m, com(undefined, { publico: ["Oi!"] }));
    await criar(m, com(undefined, { privado: { texto: "oi" } }));
    await criar(m, com(undefined, { privado: { cartao: [{ titulo: "Curso", botoes: [{ titulo: "Ver", url: "https://exemplo.com" }] }] } }));
  });

  it("gatilho de DM com ação de comentário (e o contrário) é recusado", async () => {
    await recusa({ nome: "x", gatilho: { tipo: "postback", payload: "A" }, acao: { publico: ["oi"] } }, /são da regra de comentário/);
    await recusa(com(undefined, undefined) && { nome: "x", gatilho: { tipo: "palavra_comentario", qualquer: true }, acao: { texto: "oi" } }, /não `texto`/);
  });

  it("edição: trocar só o gatilho entre DM e comentário pede a ação nova; trocar os dois vale", async () => {
    const r = await criar(m, regraDeComentario());
    const sozinho = await admin(m.env, "PUT", `/regras/${r.id}`, { gatilho: { tipo: "postback", payload: "A" } });
    assert.equal(sozinho.status, 400);
    assert.match((await ler(sozinho)).erro, /agora é de DM/);
    const par = await admin(m.env, "PUT", `/regras/${r.id}`, { gatilho: { tipo: "postback", payload: "A" }, acao: { texto: "oi" } });
    assert.equal(par.status, 200);
    const volta = await admin(m.env, "PUT", `/regras/${r.id}`, { gatilho: { tipo: "palavra_comentario", palavras: ["x"] } });
    assert.equal(volta.status, 400);
    assert.match((await ler(volta)).erro, /agora é de comentário/);
    const so = await admin(m.env, "PUT", `/regras/${r.id}`, { gatilho: { tipo: "palavra_comentario", palavras: ["x"] }, acao: { publico: ["oi"] } });
    assert.equal(so.status, 200);
  });
});

describe("comentário dispara a resposta no privado e em público", () => {
  let m: Montagem;
  beforeEach(() => {
    m = montarEnvDeRegras({ ALEATORIO: () => 0 });
  });
  const mandar = (o: Parameters<typeof webhookDeComentario>[0] = {}) => postar(m.env, webhookDeComentario(o));

  it("comentou EU QUERO: DM no privado com o comentário como destino e resposta pública com o @, ambas com o token da conta", async () => {
    const regra = await criar(m, regraDeComentario());
    await mandar({ id: "c1" });
    assert.equal(m.graph.chamadas.length, 2);
    const [dm, resposta] = m.graph.chamadas;
    assert.equal(dm!.url, "https://graph.instagram.com/v27.0/me/messages");
    assert.equal(dm!.metodo, "POST");
    assert.equal(dm!.autorizacao, `Bearer ${TOKEN_DO_SEGREDO}`);
    assert.deepEqual(dm!.corpo.recipient, { comment_id: "c1" });
    assert.equal(dm!.corpo.message.attachment.payload.template_type, "button");
    assert.equal(dm!.corpo.message.attachment.payload.text, "Aqui está o link!");
    assert.equal(resposta!.url, "https://graph.instagram.com/v27.0/c1/replies");
    assert.equal(resposta!.autorizacao, `Bearer ${TOKEN_DO_SEGREDO}`);
    assert.deepEqual(resposta!.corpo, { message: "Te mandei no privado, @maria!" });
    const [d] = await disparos(m);
    assert.equal(d!.regra_id, regra.id);
    assert.equal(d!.resultado, "ok");
    assert.equal(d!.privado, "ok");
    assert.equal(d!.publico, "ok");
    assert.equal(d!.usuario, "maria");
    assert.equal(d!.comentario_id, "c1");
    assert.equal(d!.pessoa, PESSOA);
    assert.equal((await eventos(m))[0]!.respondido_por_regra, regra.id);
    assert.equal((await ler(await admin(m.env, "GET", "/regras"))).regras[0].disparos, 1);
  });

  it("token de conta com login da Meta (EAA): graph.facebook.com, com o id da conta no envio", async () => {
    const outra = montarEnvDeRegras({ ALEATORIO: () => 0, IG_TOKEN: undefined });
    await admin(outra.env, "PUT", "/tokens", { tokens: [{ token: "EAAtokenDeTesteMARCADO0123456789abcdef", contas: [{ id: MEU_ID, arroba: "loja" }] }] });
    await criar(outra, regraDeComentario());
    await postar(outra.env, webhookDeComentario());
    assert.equal(outra.graph.chamadas[0]!.url, `https://graph.facebook.com/v27.0/${MEU_ID}/messages`);
    assert.equal(outra.graph.chamadas[1]!.url, "https://graph.facebook.com/v27.0/c1/replies");
    assert.equal(outra.graph.chamadas[0]!.autorizacao, "Bearer EAAtokenDeTesteMARCADO0123456789abcdef");
  });

  it("a regra de uma conta usa o token da conta dona do comentário, não o de outra", async () => {
    const A = "17841400000000555";
    const B = "17841400000000666";
    const dois = montarEnvDeRegras({ ALEATORIO: () => 0, IG_TOKEN: undefined });
    await admin(dois.env, "PUT", "/tokens", { tokens: [{ token: "EAAtokenDaContaAMARCADO0123456789abcdef", contas: [{ id: A, arroba: "a" }] }, { token: "EAAtokenDaContaBMARCADO0123456789abcdef", contas: [{ id: B, arroba: "b" }] }] });
    await criar(dois, regraDeComentario({ contas: [A, B] }));
    await postar(dois.env, webhookDeComentario({ conta: B, id: "cb" }));
    assert.equal(dois.graph.chamadas.length, 2);
    for (const c of dois.graph.chamadas) assert.equal(c.autorizacao, "Bearer EAAtokenDaContaBMARCADO0123456789abcdef");
    assert.equal(dois.graph.chamadas[0]!.url, `https://graph.facebook.com/v27.0/${B}/messages`);
  });

  it("variações da resposta pública: uma é sorteada a cada vez", async () => {
    const tres = ["Um, {usuario}", "Dois", "Três"];
    await criar(m, regraDeComentario({ acao: { publico: tres } }));
    for (const [sorteio, esperado] of [[0, "Um, @maria"], [0.5, "Dois"], [0.999, "Três"]] as const) {
      const sorteado = montarEnvDeRegras({ ALEATORIO: () => sorteio });
      await criar(sorteado, regraDeComentario({ acao: { publico: tres } }));
      await postar(sorteado.env, webhookDeComentario());
      assert.deepEqual(sorteado.graph.chamadas.map((c) => c.corpo.message), [esperado]);
    }
  });

  it("sem sorteio injetado, o sorteio é de verdade e sempre cai numa das variações", async () => {
    const real = montarEnvDeRegras();
    const textos = ["A", "B", "C"];
    await criar(real, regraDeComentario({ acao: { publico: textos } }));
    for (let i = 0; i < 12; i++) await postar(real.env, webhookDeComentario({ id: `x${i}`, de: `1784140000000${1000 + i}` }));
    const usados = real.graph.chamadas.map((c) => c.corpo.message);
    assert.equal(usados.length, 12);
    for (const u of usados) assert.ok(textos.includes(u), u);
  });

  it("só público: não manda DM; só privado: não responde em público", async () => {
    await criar(m, regraDeComentario({ acao: { publico: ["Valeu!"] } }));
    await mandar();
    assert.deepEqual(m.graph.chamadas.map((c) => new URL(c.url).pathname), ["/v27.0/c1/replies"]);
    const so = montarEnvDeRegras();
    await criar(so, regraDeComentario({ acao: { privado: { texto: "oi" } } }));
    await postar(so.env, webhookDeComentario());
    assert.deepEqual(so.graph.chamadas.map((c) => new URL(c.url).pathname), ["/v27.0/me/messages"]);
    const [d] = await disparos(so);
    assert.equal(d!.privado, "ok");
    assert.ok(!("publico" in d!));
  });

  it("cartão no privado vai como cartão", async () => {
    await criar(m, regraDeComentario({ acao: { privado: { cartao: [{ titulo: "Curso", botoes: [{ titulo: "Ver", url: "https://exemplo.com" }] }] } } }));
    await mandar();
    assert.equal(m.graph.chamadas[0]!.corpo.message.attachment.payload.template_type, "generic");
  });

  it("comentário de resposta não dispara; fica registrado como pulado", async () => {
    await criar(m, regraDeComentario());
    await mandar({ parent: "c0" });
    assert.equal(m.graph.chamadas.length, 0);
    const [d] = await disparos(m);
    assert.equal(d!.resultado, "pulado");
    assert.equal(d!.codigo, "comentario_de_resposta");
    assert.equal(d!.comentario_id, "c1");
  });

  it("comentário da própria conta não dispara (nem entra na fila)", async () => {
    await criar(m, regraDeComentario());
    await mandar({ de: MEU_ID });
    assert.equal(m.graph.chamadas.length, 0);
    assert.equal((await eventos(m)).length, 0);
    assert.equal((await disparos(m)).length, 0);
  });

  it("segunda tentativa no mesmo comentário não manda de novo (reenvio da Meta e evento novo com o mesmo comentário)", async () => {
    await criar(m, regraDeComentario());
    await mandar({ id: "c1" });
    await mandar({ id: "c1" });
    assert.equal(m.graph.chamadas.length, 2, "o reenvio da Meta não responde de novo");
    // O evento já saiu da fila (retenção), o comentário volta com outro id de evento: a trava do comentário segura.
    m.sql.exec("DELETE FROM eventos");
    await mandar({ id: "c1" });
    assert.equal(m.graph.chamadas.length, 2);
    const todos = await disparos(m);
    assert.deepEqual(todos.map((d) => [d.resultado, d.codigo ?? null]), [["ok", null], ["pulado", "comentario_ja_respondido"]]);
  });

  it("um comentário dispara no máximo uma regra: a primeira, pela ordem", async () => {
    const primeira = await criar(m, regraDeComentario({ nome: "Primeira", acao: { publico: ["um"] } }));
    await criar(m, regraDeComentario({ nome: "Segunda", acao: { publico: ["dois"] } }));
    await mandar();
    assert.deepEqual(m.graph.chamadas.map((c) => c.corpo.message), ["um"]);
    assert.equal((await disparos(m))[0]!.regra_id, primeira.id);
  });

  it("mais de 7 dias: não manda, registra pulado; com 6 dias manda", async () => {
    await criar(m, regraDeComentario());
    await mandar({ id: "velho", quando: AGORA - 7 * DIA - 60_000 });
    assert.equal(m.graph.chamadas.length, 0);
    assert.deepEqual((await disparos(m)).map((d) => [d.resultado, d.codigo]), [["pulado", "comentario_velho"]]);
    await mandar({ id: "novo", quando: AGORA - 6 * DIA, de: "17841400000002222" });
    assert.equal(m.graph.chamadas.length, 2);
  });

  it("mais de 24 h não impede o comentário (a janela dele é de 7 dias), ao contrário da DM", async () => {
    await criar(m, regraDeComentario({ acao: { publico: ["oi"] } }));
    await mandar({ quando: AGORA - 3 * DIA });
    assert.equal(m.graph.chamadas.length, 1);
  });

  it("750 respostas no privado por hora na conta: a 751ª é pulada, só a pública não conta nem é segurada pelo privado", async () => {
    // O teto global por hora é outro: este teste olha o da Meta.
    const m = montarEnvDeRegras({ ALEATORIO: () => 0, LIMITE_GLOBAL_POR_HORA: "1000" });
    const mandar = (o: Parameters<typeof webhookDeComentario>[0] = {}) => postar(m.env, webhookDeComentario(o));
    await criar(m, regraDeComentario());
    for (let i = 0; i < 750; i++) {
      m.sql.exec("INSERT INTO disparos(regra_id, regra_nome, pessoa, evento_id, quando, resultado, codigo, conta_id, comentario_id, privado) VALUES(?,?,?,?,?,?,?,?,?,?)", "outra-regra", "x", "p", 0, AGORA - 30 * 60_000, "ok", null, MEU_ID, `velho${i}`, "ok");
    }
    await mandar({ id: "novo" });
    assert.equal(m.graph.chamadas.length, 0);
    const ultimo = (): Corpo => m.sql.exec("SELECT resultado, codigo, regra_id FROM disparos ORDER BY id DESC LIMIT 1").toArray()[0]!;
    assert.equal(ultimo().resultado, "pulado");
    assert.equal(ultimo().codigo, "limite_privadas");
    // Uma regra só com resposta pública não passa por esse teto.
    const publica = await criar(m, regraDeComentario({ nome: "Só público", gatilho: { tipo: "palavra_comentario", palavras: ["valeu"] }, acao: { publico: ["de nada"] } }));
    await mandar({ id: "outro", texto: "valeu", de: "17841400000003333" });
    assert.equal(m.graph.chamadas.length, 1);
    assert.equal(ultimo().regra_id, publica.id);
  });

  it("uma hora depois o teto de 750 já não pesa", async () => {
    await criar(m, regraDeComentario());
    for (let i = 0; i < 750; i++) {
      m.sql.exec("INSERT INTO disparos(regra_id, regra_nome, pessoa, evento_id, quando, resultado, conta_id, comentario_id, privado) VALUES(?,?,?,?,?,?,?,?,?)", "outra-regra", "x", "p", 0, AGORA - HORA - 60_000, "ok", MEU_ID, `velho${i}`, "ok");
    }
    await mandar({ id: "novo" });
    assert.equal(m.graph.chamadas.length, 2);
  });

  it("posts: só dispara nos posts da lista; os outros nem aparecem como pulo", async () => {
    await criar(m, regraDeComentario({ gatilho: { tipo: "palavra_comentario", palavras: ["eu quero"], posts: [REEL] } }));
    await mandar({ id: "a", midia: OUTRO_REEL });
    assert.equal(m.graph.chamadas.length, 0);
    assert.equal((await disparos(m)).length, 0);
    await mandar({ id: "b", midia: REEL });
    assert.equal(m.graph.chamadas.length, 2);
  });

  it("qualquer: qualquer comentário dispara; palavra que não casa não dispara", async () => {
    await criar(m, regraDeComentario({ gatilho: { tipo: "palavra_comentario", qualquer: true }, acao: { publico: ["oi"] } }));
    await mandar({ texto: "que lindo" });
    assert.equal(m.graph.chamadas.length, 1);
    const so = montarEnvDeRegras();
    await criar(so, regraDeComentario());
    await postar(so.env, webhookDeComentario({ texto: "que lindo" }));
    assert.equal(so.graph.chamadas.length, 0);
  });

  it("uma vez por pessoa (padrão desligada): ligada, a segunda pessoa igual é pulada com o motivo", async () => {
    await criar(m, regraDeComentario({ acao: { publico: ["oi"] }, travas: { uma_vez_por_pessoa: true } }));
    await mandar({ id: "a" });
    await mandar({ id: "b" });
    assert.equal(m.graph.chamadas.length, 1);
    assert.deepEqual((await disparos(m)).map((d) => [d.resultado, d.codigo]), [["ok", null], ["pulado", "ja_respondido"]]);
    const livre = montarEnvDeRegras();
    await criar(livre, regraDeComentario({ acao: { publico: ["oi"] } }));
    await postar(livre.env, webhookDeComentario({ id: "a" }));
    await postar(livre.env, webhookDeComentario({ id: "b" }));
    assert.equal(livre.graph.chamadas.length, 2, "desligada, responde toda vez");
  });

  it("por_hora da regra: o excedente é pulado", async () => {
    await criar(m, regraDeComentario({ acao: { publico: ["oi"] }, travas: { por_hora: 1 } }));
    await mandar({ id: "a" });
    await mandar({ id: "b", de: "17841400000002222" });
    assert.equal(m.graph.chamadas.length, 1);
    assert.equal((await disparos(m))[1]!.codigo, "limite_da_regra");
  });

  it("erro da Meta no privado: o público sai mesmo assim, e o disparo diz qual deu certo e qual não", async () => {
    const graph = graphFalsa({ responder: (c) => (c.url.endsWith("/messages") ? Response.json({ error: { code: 10, error_subcode: 2534022 } }, { status: 400 }) : Response.json({ id: "r1" })) });
    const g = montarEnvDeRegras({ ALEATORIO: () => 0 }, { graph });
    await criar(g, regraDeComentario());
    await postar(g.env, webhookDeComentario());
    assert.equal(graph.chamadas.length, 2, "uma tentativa de cada");
    const [d] = await disparos(g);
    assert.equal(d!.resultado, "erro");
    assert.equal(d!.privado, "erro");
    assert.equal(d!.publico, "ok");
    assert.equal(d!.codigo, "privado:10/2534022");
    assert.ok((await eventos(g))[0]!.respondido_por_regra, "uma resposta saiu: o evento conta como respondido");
    assert.match(JSON.stringify((await ler(await admin(g.env, "GET", "/estado"))).ultimo_problema), /erro_da_meta:privado:10\/2534022/);
  });

  it("erro nos dois: código de cada um, evento sem respondido_por_regra; rede também vira código", async () => {
    const g = montarEnvDeRegras({}, { graph: graphFalsa({ responder: () => Promise.reject(new TypeError("fetch failed")) }) });
    await criar(g, regraDeComentario());
    assert.equal((await postar(g.env, webhookDeComentario())).status, 200);
    const [d] = await disparos(g);
    assert.equal(d!.codigo, "privado:rede,publico:rede");
    assert.ok(!("respondido_por_regra" in (await eventos(g))[0]!));
  });

  it("sem token: registra erro sem_token e não chama a Graph", async () => {
    const sem = montarEnvDeRegras({ IG_TOKEN: undefined });
    await criar(sem, regraDeComentario());
    await postar(sem.env, webhookDeComentario());
    assert.equal(sem.graph.chamadas.length, 0);
    const [d] = await disparos(sem);
    assert.equal(d!.resultado, "erro");
    assert.equal(d!.codigo, "sem_token");
  });

  it("regra desligada ou conta pausada: nada sai e nada é registrado", async () => {
    await criar(m, regraDeComentario({ ligada: false }));
    await mandar();
    assert.equal(m.graph.chamadas.length, 0);
    assert.equal((await disparos(m)).length, 0);
  });

  it("não loga o texto do comentário, o @ nem os ids", async () => {
    const registro: string[] = [];
    const original = console.log;
    console.log = (...a: unknown[]) => void registro.push(a.join(" "));
    try {
      await criar(m, regraDeComentario());
      await mandar({ texto: "EU QUERO segredo-do-comentario", usuario: "fulana_secreta", id: "comentario-secreto-99" });
    } finally {
      console.log = original;
    }
    const tudo = registro.join("\n");
    for (const proibido of ["segredo-do-comentario", "fulana_secreta", "comentario-secreto-99", PESSOA, TOKEN_DO_SEGREDO]) assert.ok(!tudo.includes(proibido), proibido);
  });
});

describe("pulos das regras de DM também aparecem", () => {
  let m: Montagem;
  beforeEach(() => {
    m = montarEnvDeRegras();
  });

  it("uma vez por pessoa: a segunda é pulada com o motivo; os pulos não contam como disparo da regra nem no teto", async () => {
    const regra = await criar(m, { nome: "Preço", gatilho: { tipo: "postback", payload: "PRECO" }, acao: { texto: "R$ 10" }, travas: { uma_vez_por_pessoa: true } });
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "a")));
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "b")));
    assert.equal(m.graph.chamadas.length, 1);
    assert.deepEqual((await disparos(m)).map((d) => [d.resultado, d.codigo]), [["ok", null], ["pulado", "ja_respondido"]]);
    assert.equal((await ler(await admin(m.env, "GET", "/regras"))).regras[0].disparos, 1);
    assert.equal((await ler(await admin(m.env, "GET", "/estado"))).usados_na_ultima_hora, 1);
    assert.equal(regra.travas.uma_vez_por_pessoa, true);
  });

  it("limite por hora da regra e da conta", async () => {
    await criar(m, { nome: "Preço", gatilho: { tipo: "postback", payload: "PRECO" }, acao: { texto: "R$ 10" }, travas: { por_hora: 1 } });
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "a")));
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "b")));
    assert.equal((await disparos(m))[1]!.codigo, "limite_da_regra");
    const global = montarEnvDeRegras({ LIMITE_GLOBAL_POR_HORA: "1" });
    await criar(global, { nome: "Preço", gatilho: { tipo: "postback", payload: "PRECO" }, acao: { texto: "R$ 10" } });
    await postar(global.env, webhook(itemDeAgora("postback", "PRECO", "a")));
    await postar(global.env, webhook(itemDeAgora("postback", "PRECO", "b")));
    assert.equal((await disparos(global))[1]!.codigo, "limite_da_conta");
  });
});
