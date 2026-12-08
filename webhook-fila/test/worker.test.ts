import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import worker from "../src/index.ts";
import { Repositorio, SETE_DIAS_MS } from "../src/repositorio.ts";
import { extrairEventos } from "../src/eventos.ts";
import { MEU_ID, mensagem, montarEnv, PESSOA, postar, postback, puxar, SEGREDOS, sqlEmMemoria, verificar, webhook } from "./ajuda.ts";

const json = async (r: Response) => (await r.json()) as { eventos: Array<Record<string, any>>; cursor: number; tem_mais: boolean };

describe("verificação da Meta (GET)", () => {
  for (const caminho of ["/webhook", "/"]) {
    it(`${caminho}: token certo devolve o desafio`, async () => {
      const r = await verificar(montarEnv(), caminho, SEGREDOS.VERIFY_TOKEN, "abc123");
      assert.equal(r.status, 200);
      assert.equal(await r.text(), "abc123");
    });
    it(`${caminho}: token errado, 403`, async () => {
      assert.equal((await verificar(montarEnv(), caminho, "outro")).status, 403);
    });
  }
  it("sem VERIFY_TOKEN configurado, 403 mesmo com token vazio", async () => {
    assert.equal((await verificar(montarEnv({ VERIFY_TOKEN: undefined }), "/", "")).status, 403);
  });
  it("/health responde ok e o resto é 404", async () => {
    const env = montarEnv();
    assert.equal(await (await worker.fetch(new Request("https://x.dev/health"), env)).text(), "ok");
    assert.equal((await worker.fetch(new Request("https://x.dev/outra"), env)).status, 404);
  });
});

describe("assinatura do POST", () => {
  it("sem cabeçalho, 401", async () => {
    assert.equal((await postar(montarEnv(), webhook(postback("m1")), { assinatura: null })).status, 401);
  });
  it("assinatura de outro segredo, 401", async () => {
    const env = montarEnv();
    const { assinar } = await import("./ajuda.ts");
    const corpo = JSON.stringify(webhook(postback("m1")));
    assert.equal((await postar(env, null, { bruto: corpo, assinatura: await assinar(corpo, "errado") })).status, 401);
    assert.equal((await json(await puxar(env))).eventos.length, 0);
  });
  it("sem sha256= no cabeçalho, 401", async () => {
    assert.equal((await postar(montarEnv(), webhook(postback("m1")), { assinatura: "abc" })).status, 401);
  });
  it("sem APP_SECRET no Worker, 401", async () => {
    assert.equal((await postar(montarEnv({ APP_SECRET: undefined }), webhook(postback("m1")))).status, 401);
  });
  it("corpo adulterado depois de assinar, 401", async () => {
    const { assinar } = await import("./ajuda.ts");
    const assinatura = await assinar(JSON.stringify(webhook(postback("m1"))));
    assert.equal((await postar(montarEnv(), null, { bruto: JSON.stringify(webhook(postback("m2"))), assinatura })).status, 401);
  });
  it("aceita nos dois endereços, / e /webhook", async () => {
    const env = montarEnv();
    assert.equal((await postar(env, webhook(postback("m1")), { caminho: "/" })).status, 200);
    assert.equal((await postar(env, webhook(postback("m2")), { caminho: "/webhook" })).status, 200);
    assert.equal((await json(await puxar(env))).eventos.length, 2);
  });
  it("corpo malformado com assinatura válida, 200 e nada na fila", async () => {
    const env = montarEnv();
    assert.equal((await postar(env, null, { bruto: "{isto não é json" })).status, 200);
    assert.equal((await json(await puxar(env))).eventos.length, 0);
  });
  it("JSON que não é webhook, 200 e nada na fila", async () => {
    const env = montarEnv();
    for (const corpo of [[], 5, "oi", { entry: "x" }, { entry: [null, 3, { messaging: "x" }] }]) assert.equal((await postar(env, corpo)).status, 200);
    assert.equal((await json(await puxar(env))).eventos.length, 0);
  });
});

describe("o que fica na fila", () => {
  it("postback (ice breaker ou item do menu): título, payload e quem", async () => {
    const env = montarEnv();
    await postar(env, webhook(postback("mid.p1", "Quero saber o preço", "PRECO")));
    const { eventos, cursor } = await json(await puxar(env));
    assert.deepEqual(eventos, [
      { id: 1, tipo: "postback", sender_id: PESSOA, recipient_id: MEU_ID, timestamp: 1_700_000_000_123, titulo: "Quero saber o preço", payload: "PRECO", texto: null, referral: null },
    ]);
    assert.equal(cursor, 1);
  });

  it("quick reply: o payload e o texto que a pessoa mandou", async () => {
    const env = montarEnv();
    await postar(env, webhook(mensagem("mid.q1", "Sim, quero", { quick_reply: { payload: "SIM" } })));
    const [e] = (await json(await puxar(env))).eventos;
    assert.equal(e?.tipo, "quick_reply");
    assert.equal(e?.payload, "SIM");
    assert.equal(e?.texto, "Sim, quero");
    assert.equal(e?.titulo, null);
  });

  it("mensagem comum: tipo mensagem, com o texto", async () => {
    const env = montarEnv();
    await postar(env, webhook(mensagem("mid.t1", "Oi, tudo bem?")));
    const [e] = (await json(await puxar(env))).eventos;
    assert.equal(e?.tipo, "mensagem");
    assert.equal(e?.texto, "Oi, tudo bem?");
    assert.equal(e?.payload, null);
  });

  it("referral de ig.me (evento solto): ref, source e type", async () => {
    const env = montarEnv();
    await postar(env, webhook({ sender: { id: PESSOA }, recipient: { id: MEU_ID }, timestamp: 5, referral: { ref: "campanha-1", source: "https://ig.me/m/conta?ref=campanha-1", type: "OPEN_THREAD" } }));
    const [e] = (await json(await puxar(env))).eventos;
    assert.equal(e?.tipo, "referral");
    assert.deepEqual(e?.referral, { ref: "campanha-1", source: "https://ig.me/m/conta?ref=campanha-1", type: "OPEN_THREAD", ad_id: null });
  });

  it("mensagem que veio de um anúncio de clique para o Direct: referral junto, com ad_id", async () => {
    const env = montarEnv();
    await postar(env, webhook(mensagem("mid.ad1", "Vi o anúncio", { referral: { ref: "ad-x", ad_id: 120210000000001, source: "ADS", type: "OPEN_THREAD", ads_context_data: { ad_title: "não guardo" } } })));
    const [e] = (await json(await puxar(env))).eventos;
    assert.equal(e?.tipo, "mensagem");
    assert.deepEqual(e?.referral, { ref: "ad-x", source: "ADS", type: "OPEN_THREAD", ad_id: "120210000000001" });
    assert.ok(!JSON.stringify(e).includes("não guardo"));
  });

  it("ignora eco, mensagem apagada, read, delivery e reação", async () => {
    const env = montarEnv();
    await postar(
      env,
      webhook(
        mensagem("mid.eco", "resposta da conta", { is_echo: true }),
        mensagem("mid.apagada", "", { is_deleted: true }),
        { sender: { id: PESSOA }, recipient: { id: MEU_ID }, timestamp: 1, read: { mid: "mid.x" } },
        { sender: { id: PESSOA }, recipient: { id: MEU_ID }, timestamp: 2, delivery: { mids: ["mid.y"] } },
        { sender: { id: PESSOA }, recipient: { id: MEU_ID }, timestamp: 3, reaction: { mid: "mid.z", action: "react", reaction: "love" } },
      ),
    );
    assert.equal((await json(await puxar(env))).eventos.length, 0);
  });

  it("evento de outro tipo vira `outro`, com o nome do campo e sem o conteúdo", async () => {
    const env = montarEnv();
    await postar(env, webhook({ sender: { id: PESSOA }, recipient: { id: MEU_ID }, timestamp: 9, optin: { payload: "segredo-do-optin" } }));
    const [e] = (await json(await puxar(env))).eventos;
    assert.equal(e?.tipo, "outro");
    assert.equal(e?.titulo, "optin");
    assert.ok(!JSON.stringify(e).includes("segredo-do-optin"));
  });

  it("formato changes[] (botão Testar do painel): messages, messaging_postbacks e messaging_referral", async () => {
    const env = montarEnv();
    const item = (campo: string, valor: Record<string, unknown>) => ({ field: campo, value: valor });
    await postar(env, {
      object: "instagram",
      entry: [
        {
          id: MEU_ID,
          time: 1_700_000_000_000,
          changes: [
            item("messages", { sender: { id: PESSOA }, recipient: { id: MEU_ID }, timestamp: "1700000000999", message: { mid: "mid.c1", text: "teste do painel" } }),
            item("messaging_postbacks", { sender: { id: PESSOA }, recipient: { id: MEU_ID }, timestamp: 1_700_000_001_000, postback: { mid: "mid.c2", title: "T", payload: "P" } }),
            item("messaging_referral", { sender: { id: PESSOA }, timestamp: 1_700_000_001_001, referral: { ref: "r", source: "s", type: "OPEN_THREAD" } }),
            item("comments", { text: "comentário não é mensagem" }),
          ],
        },
      ],
    });
    const { eventos } = await json(await puxar(env));
    assert.deepEqual(eventos.map((e) => e.tipo), ["mensagem", "postback", "referral"]);
    assert.equal(eventos[0]?.timestamp, 1_700_000_000_999);
    assert.equal(eventos[2]?.recipient_id, MEU_ID); // vem do entry.id quando o item não traz recipient
  });

  it("lote: vários eventos num POST só e em mais de um entry", async () => {
    const env = montarEnv();
    await postar(env, { object: "instagram", entry: [{ id: MEU_ID, messaging: [postback("a"), postback("b")] }, { id: MEU_ID, messaging: [mensagem("c", "oi")] }] });
    assert.equal((await json(await puxar(env))).eventos.length, 3);
  });

  it("corta texto enorme", async () => {
    const env = montarEnv();
    await postar(env, webhook(mensagem("mid.longo", "x".repeat(5000))));
    const [e] = (await json(await puxar(env))).eventos;
    assert.equal(e?.texto?.length, 2000);
  });
});

describe("dedupe", () => {
  it("o mesmo mid reenviado pela Meta não duplica", async () => {
    const env = montarEnv();
    await postar(env, webhook(postback("mid.dup")));
    await postar(env, webhook(postback("mid.dup")));
    assert.equal((await json(await puxar(env))).eventos.length, 1);
  });
  it("postback sem mid: dedupe por quem, quando e payload", async () => {
    const env = montarEnv();
    const sem = { sender: { id: PESSOA }, recipient: { id: MEU_ID }, timestamp: 77, postback: { title: "T", payload: "P" } };
    await postar(env, webhook(sem));
    await postar(env, webhook(sem));
    await postar(env, webhook({ ...sem, postback: { title: "T", payload: "OUTRO" } }));
    await postar(env, webhook({ ...sem, timestamp: 78 }));
    assert.equal((await json(await puxar(env))).eventos.length, 3);
  });
  it("mid de mensagem e mid de postback diferentes ficam os dois", async () => {
    const env = montarEnv();
    await postar(env, webhook(postback("mid.a"), mensagem("mid.b", "oi")));
    assert.equal((await json(await puxar(env))).eventos.length, 2);
  });
});

describe("GET /pull", () => {
  it("sem RELAY_TOKEN configurado, 503", async () => {
    assert.equal((await puxar(montarEnv({ RELAY_TOKEN: undefined }), "", "qualquer")).status, 503);
    assert.equal((await puxar(montarEnv({ RELAY_TOKEN: "" }), "", "")).status, 503);
  });
  it("sem Bearer ou com Bearer errado, 401", async () => {
    const env = montarEnv();
    assert.equal((await puxar(env, "", null)).status, 401);
    assert.equal((await puxar(env, "", "errado")).status, 401);
    const r = await worker.fetch(new Request("https://x.dev/pull", { headers: { authorization: SEGREDOS.RELAY_TOKEN } }), env);
    assert.equal(r.status, 401);
  });
  it("after devolve só o que veio depois, e o cursor avança", async () => {
    const env = montarEnv();
    await postar(env, webhook(postback("a"), postback("b"), postback("c")));
    const primeira = await json(await puxar(env, "?after=0&limite=2"));
    assert.deepEqual(primeira.eventos.map((e) => e.id), [1, 2]);
    assert.equal(primeira.cursor, 2);
    assert.equal(primeira.tem_mais, true);
    const segunda = await json(await puxar(env, `?after=${primeira.cursor}`));
    assert.deepEqual(segunda.eventos.map((e) => e.id), [3]);
    assert.equal(segunda.tem_mais, false);
    const vazia = await json(await puxar(env, "?after=3"));
    assert.deepEqual(vazia, { eventos: [], cursor: 3, tem_mais: false });
  });
  it("limite: padrão 50, máximo 100, valor ruim cai no padrão", async () => {
    const env = montarEnv();
    const itens = Array.from({ length: 120 }, (_, i) => postback(`mid.${i}`));
    await postar(env, webhook(...itens));
    assert.equal((await json(await puxar(env))).eventos.length, 50);
    const cem = await json(await puxar(env, "?limite=500"));
    assert.equal(cem.eventos.length, 100);
    assert.equal(cem.tem_mais, true);
    assert.equal((await json(await puxar(env, "?limite=abc"))).eventos.length, 50);
    assert.equal((await json(await puxar(env, "?limite=-4"))).eventos.length, 50);
    assert.equal((await json(await puxar(env, "?limite=1"))).eventos.length, 1);
    assert.equal((await json(await puxar(env, "?after=-10&limite=1"))).eventos[0]?.id, 1);
  });
  it("a resposta não vai para cache", async () => {
    assert.equal((await puxar(montarEnv())).headers.get("cache-control"), "no-store");
  });
});

describe("retenção de 7 dias", () => {
  it("apaga o que passou de 7 dias na próxima gravação e mantém o cursor crescendo", () => {
    const repo = new Repositorio(sqlEmMemoria());
    const novo = (chave: string) => ({ ...extrairEventos(webhook(postback(chave)))[0]! });
    const t0 = 1_800_000_000_000;
    assert.equal(repo.inserir([novo("antigo")], t0), 1);
    assert.equal(repo.inserir([novo("meio")], t0 + SETE_DIAS_MS - 1000), 1);
    assert.equal(repo.ler(0, 10).eventos.length, 2);
    assert.equal(repo.inserir([novo("novo")], t0 + SETE_DIAS_MS + 1000), 1);
    const { eventos } = repo.ler(0, 10);
    assert.deepEqual(eventos.map((e) => e.id), [2, 3]);
    // O id não volta a ser usado: quem tem cursor 3 não perde nem repete evento.
    assert.equal(repo.inserir([novo("depois")], t0 + SETE_DIAS_MS + 2000), 1);
    assert.deepEqual(repo.ler(3, 10).eventos.map((e) => e.id), [4]);
  });
});

describe("privacidade do log", () => {
  let logs: string[] = [];
  beforeEach(() => {
    logs = [];
    mock.method(console, "log", (...a: unknown[]) => void logs.push(a.join(" ")));
  });
  afterEach(() => mock.restoreAll());

  it("não loga texto, título, payload nem ids de quem escreveu", async () => {
    const env = montarEnv();
    await postar(env, webhook(mensagem("mid.secreto", "meu cpf é 123.456.789-00"), postback("mid.p", "Título privado", "PAYLOAD-PRIVADO")));
    await postar(env, null, { bruto: "isto não é json com texto-de-dm" });
    const tudo = logs.join("\n");
    assert.ok(logs.length > 0);
    for (const proibido of ["cpf", "Título privado", "PAYLOAD-PRIVADO", PESSOA, "mid.secreto", "texto-de-dm"]) assert.ok(!tudo.includes(proibido), `vazou: ${proibido}`);
    assert.match(tudo, /2 evento\(s\), 2 novo\(s\)/);
  });
});
