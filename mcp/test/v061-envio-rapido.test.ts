// 0.6.1: envio rápido. Cada API da Meta tem o seu espaçador: leitura (Conversations API, 500 ms), envio (Send API, 100 ms) e
// mídia por DM (200 ms); resposta no privado tem ainda o contador de 700 por hora. A autorização em massa aceita até 500 itens
// por chamada. Tudo com relógio e espera falsos, contra a Graph falsa: nada sai de verdade e nada espera de verdade.
// NUNCA suba o servidor sem declarar formulário ou tela.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { criarContadorPorHora, criarEspacador, criarEspacadorDeEnvio, criarEspacadorDeEnvioDeMidia, INTERVALO_CONVERSAS_MS, INTERVALO_ENVIO_MIDIA_MS, INTERVALO_ENVIO_MS, LIMITE_PRIVADOS_POR_HORA, type Espacador } from "../src/espacador.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, textoDe, voltar, type Cliente, type Resultado } from "./formulario-ajuda.ts";
import { CONTA_TESTE } from "./graph-falsa.ts";
import { JanelaFalsa } from "./janela-falsa.ts";

const IG = CONTA_TESTE.id;
const H = 3_600_000;
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");
const N = 500;
const quem = (n: number) => `1784141${String(n).padStart(8, "0")}`;
const AUTORIZAR = "ig_autorizar_respostas";
const EM_MASSA = "ig_responder_dms_autorizado";
const INSTRUCOES = "Agradeça pelo carinho e mande o link da aula gravada.";

/** Um espaçador de relógio falso: guarda cada espera pedida. O relógio só anda quando ele dorme. */
function espacadorFalso(intervaloMs: number): { espacador: Espacador; esperas: number[] } {
  let t = 0;
  const esperas: number[] = [];
  return { espacador: criarEspacador({ intervaloMs, agora: () => t, dormir: async (ms) => { esperas.push(ms); t += ms; } }), esperas };
}

describe("os espaçadores de cada API da Meta", () => {
  it("as constantes: leitura 500 ms, envio 100 ms, mídia 200 ms, privado 700 por hora", () => {
    assert.deepEqual([INTERVALO_CONVERSAS_MS, INTERVALO_ENVIO_MS, INTERVALO_ENVIO_MIDIA_MS, LIMITE_PRIVADOS_POR_HORA], [500, 100, 200, 700]);
  });

  it("o espaçador de envio espera 100 ms e o de mídia 200 ms entre o início de duas chamadas (relógio falso)", async () => {
    for (const [fabrica, intervalo] of [[criarEspacadorDeEnvio, 100], [criarEspacadorDeEnvioDeMidia, 200]] as const) {
      let t = 0;
      const esperas: number[] = [];
      const e = fabrica({ agora: () => t, dormir: async (ms) => { esperas.push(ms); t += ms; } });
      await e.esperar();
      await e.esperar();
      await e.esperar();
      assert.deepEqual(esperas, [intervalo, intervalo]);
      t += 30; // 30 ms de trabalho no meio: só falta o resto
      await e.esperar();
      assert.deepEqual(esperas, [intervalo, intervalo, intervalo - 30]);
    }
  });

  it("o contador de respostas no privado recusa a 701ª na última hora e abre vaga quando a mais antiga completa 1 hora", () => {
    let t = 1_000_000;
    const c = criarContadorPorHora({ agora: () => t });
    for (let i = 0; i < 700; i++) {
      assert.deepEqual(c.tentar(), { ok: true }, `a ${i + 1}ª passa`);
      t += 1000; // 1 por segundo: as 700 cabem em 11 min
    }
    assert.equal(c.usadas(), 700);
    const recusada = c.tentar();
    assert.equal(recusada.ok, false);
    if (!recusada.ok) {
      assert.equal(recusada.limite, 700);
      assert.equal(recusada.libera_em_ms, 1_000_000 + H - t, "abre quando a primeira completa 1 hora");
    }
    assert.equal(c.usadas(), 700, "a recusada não conta");
    t = 1_000_000 + H; // a primeira (e só ela) saiu da janela
    assert.deepEqual(c.tentar(), { ok: true });
    assert.equal(c.tentar().ok, false);
  });
});

describe("0.6.1: envio autorizado rápido (até 500 por chamada)", () => {
  let m: Montagem;
  let janela: JanelaFalsa;
  const fechamentos: Array<() => Promise<void>> = [];

  const conversa = (n: number) => ({
    id: `big${n}`,
    updated_time: data(Date.now()),
    participants: { data: [{ id: quem(n), username: `p${n}` }, { id: IG, username: CONTA_TESTE.username }] },
    messages: { data: [{ id: `mb${n}`, created_time: data(Date.now() - 2 * H), from: { id: quem(n) } }] },
  });

  beforeEach(async () => {
    esquecerSegredos();
    janela = new JanelaFalsa();
    m = await montar({ executar: janela.executar });
    m.ctx.conta.arroba = CONTA_TESTE.username;
    const g = m.graphFalsa;
    g.rota("GET", `/${IG}/conversations`, (pedido) => {
      const de = Number(pedido.query.after ?? 0);
      const limite = Number(pedido.query.limit ?? 25);
      const fatia = Array.from({ length: Math.min(limite, N - de) }, (_, i) => {
        const c = conversa(de + i + 1);
        return pedido.query.fields?.includes("messages") ? c : { id: c.id, updated_time: c.updated_time, participants: c.participants };
      });
      const proximo = de + limite < N ? { paging: { cursors: { after: String(de + limite) }, next: "https://x/next" } } : {};
      return { corpo: { data: fatia, ...proximo } };
    });
    for (let n = 1; n <= N; n++) g.rota("GET", `/big${n}`, () => ({ corpo: { messages: { data: [{ id: `mb${n}`, created_time: data(Date.now() - 2 * H), from: { id: quem(n) } }] } } }));
    g.rota("POST", `/${IG}/messages`, { corpo: { recipient_id: quem(1), message_id: "mid.enviada" } });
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
  const autorizar = async (c: Cliente, limite: number): Promise<void> => {
    const args = { instrucoes: INSTRUCOES, limite, horas: 3 };
    const aberto = await chamar(c, AUTORIZAR, args);
    const r = await voltar(c, AUTORIZAR, args, aberto, aceitar({ ...args, confirmo: true }));
    assert.equal(r.isError, undefined, textoDe(r));
  };
  const listarTudo = async (c: Cliente): Promise<number> => {
    let depois: string | null = null;
    let total = 0;
    do {
      const r: Resultado = await chamar(c, "ig_listar_conversas", { sem_resposta: true, limite: 50, ...(depois ? { depois } : {}) });
      assert.equal(r.isError, undefined, textoDe(r));
      total += (r.structuredContent as any).conversas.length;
      depois = (r.structuredContent as any).proximo;
    } while (depois !== null);
    return total;
  };
  const resultadoDe = (r: Resultado) => r.structuredContent as Record<string, any>;
  const itensDe = (n: number, inicio = 1) => Array.from({ length: n }, (_, i) => ({ usuario_id: quem(inicio + i), texto: "Oi, tudo bem?" }));

  it("300 itens que vieram da listagem: 300 POST em /messages, nenhuma leitura, 100 ms entre os envios", async () => {
    const c = await cliente();
    await autorizar(c, 300);
    assert.equal(await listarTudo(c), N);
    const envio = espacadorFalso(100);
    const leitura = espacadorFalso(500);
    m.ctx.espacadorEnvio = envio.espacador;
    m.ctx.espacador = leitura.espacador;
    m.graphFalsa.limparPedidos();

    const r = await chamar(c, EM_MASSA, { itens: itensDe(300) });
    assert.equal(r.isError, undefined, textoDe(r));
    const res = resultadoDe(r);
    assert.equal(res.enviados, 300);
    assert.equal(res.pulados, 0);
    assert.equal(res.com_erro, 0);

    const pedidos = m.graphFalsa.pedidos;
    assert.equal(pedidos.length, 300, "só os envios");
    assert.ok(pedidos.every((p) => p.metodo === "POST" && p.caminho === `/${IG}/messages`), "300 POST, nenhum GET");
    assert.deepEqual(leitura.esperas, [], "o espaçador de leitura não foi usado");
    assert.equal(envio.esperas.length, 299, "o primeiro envio não espera; os outros 299 esperam o intervalo");
    assert.ok(envio.esperas.every((ms) => ms === 100), "100 ms entre um envio e o seguinte");
  });

  it("com mais de 50 itens o resultado vem resumido: sem o retorno da Meta e sem uma frase por envio", async () => {
    const c = await cliente();
    await autorizar(c, 300);
    await listarTudo(c);
    const r = await chamar(c, EM_MASSA, { itens: itensDe(60) });
    const res = resultadoDe(r);
    assert.equal(res.resumido, true);
    assert.equal(res.enviados, 60);
    assert.deepEqual(res.itens[0], { item: 1, usuario_id: quem(1), estado: "enviado" });
    assert.ok(!textoDe(r).includes("mid.enviada"), "o retorno da Meta de cada envio não entra");
    assert.match(res.frase, /^Em massa: 60 respostas enviadas\. Saldo: 60 de 300 usadas, 240 restantes/);
    assert.ok(!res.frase.includes("IGSID"), "sem uma linha por pessoa enviada");
  });

  it("até 50 itens o resultado é o de sempre, com o retorno e a frase de cada um", async () => {
    const c = await cliente();
    await autorizar(c, 300);
    await listarTudo(c);
    const res = resultadoDe(await chamar(c, EM_MASSA, { itens: itensDe(50) }));
    assert.equal(res.resumido, undefined);
    assert.equal(res.itens[0].frase, `IGSID ${quem(1)}: enviado.`);
    assert.equal(res.itens[0].resultado.message_id, "mid.enviada");
  });

  it("500 itens numa chamada: os 500 saem (o limite máximo da autorização); 501 é recusado antes de qualquer envio", async () => {
    const c = await cliente();
    await autorizar(c, 500);
    await listarTudo(c);
    m.graphFalsa.limparPedidos();
    const recusado = await chamar(c, EM_MASSA, { itens: itensDe(501) });
    assert.equal(recusado.isError, true);
    assert.equal(m.graphFalsa.pedidos.length, 0);

    const r = await chamar(c, EM_MASSA, { itens: itensDe(500) });
    assert.equal(r.isError, undefined, textoDe(r));
    assert.equal(resultadoDe(r).enviados, 500);
    assert.equal(m.graphFalsa.pedidos.length, 500);
    assert.equal(resultadoDe(r).saldo.restantes, 0);
    assert.equal(resultadoDe(r).saldo.ativa, false, "o limite acabou: a autorização terminou");
  });

  it("a leitura continua a 500 ms: quem não veio da listagem custa uma espera de leitura (lista e conversa) e nenhuma de envio no 1º envio", async () => {
    const c = await cliente();
    await autorizar(c, 300);
    const envio = espacadorFalso(100);
    const leitura = espacadorFalso(500);
    m.ctx.espacadorEnvio = envio.espacador;
    m.ctx.espacador = leitura.espacador;
    m.graphFalsa.limparPedidos();
    const r = await chamar(c, EM_MASSA, { itens: itensDe(1, 2) });
    assert.equal(resultadoDe(r).enviados, 1);
    assert.deepEqual(m.graphFalsa.pedidos.map((p) => `${p.metodo} ${p.caminho}`), [`GET /${IG}/conversations`, "GET /big2", `POST /${IG}/messages`]);
    assert.deepEqual(leitura.esperas, [500], "a 2ª leitura espera 500 ms");
    assert.deepEqual(envio.esperas, [], "um envio só não espera");
  });

  it("progresso: com progressToken avisa a cada 10 itens e no fim", async () => {
    const c = await cliente({ moderno: false, manual: false, aoFormulario: (f) => ({ acao: "aceitar", conteudo: { ...Object.fromEntries(Object.entries(f.requestedSchema.properties).filter(([, p]) => "default" in p).map(([k, p]) => [k, p.default])), confirmo: true } }) });
    const args = { instrucoes: INSTRUCOES, limite: 300, horas: 3 };
    assert.equal((await c.callTool({ name: AUTORIZAR, arguments: args })).isError, undefined);
    await listarTudo(c);

    const avisos: Array<{ progress: number; total?: number; message?: string }> = [];
    const r = await c.callTool({ name: EM_MASSA, arguments: { itens: itensDe(25) } }, { onprogress: (p) => avisos.push(p) });
    assert.equal(r.isError, undefined);
    assert.deepEqual(avisos.map((a) => [a.progress, a.total]), [[10, 25], [20, 25], [25, 25]]);
    assert.equal(avisos[0]!.message, "10 de 25 respostas processadas");

  });
});

describe("0.6.1: mídia por DM, reação e resposta no privado individual usam o espaçador certo", () => {
  let m: Montagem;
  let janela: JanelaFalsa;
  const fechamentos: Array<() => Promise<void>> = [];
  const PESSOA = quem(1);

  beforeEach(async () => {
    esquecerSegredos();
    janela = new JanelaFalsa();
    m = await montar({ executar: janela.executar });
    m.ctx.conta.arroba = CONTA_TESTE.username;
    const g = m.graphFalsa;
    g.rota("GET", `/${IG}/conversations`, { corpo: { data: [{ id: "conv1", updated_time: data(Date.now()), participants: { data: [{ id: PESSOA, username: "fulano" }, { id: IG, username: CONTA_TESTE.username }] } }] } });
    g.rota("GET", "/conv1", { corpo: { messages: { data: [{ id: "mid.dela", created_time: data(Date.now() - 2 * H), from: { id: PESSOA, username: "fulano" } }] } } });
    g.rota("POST", `/${IG}/messages`, { corpo: { recipient_id: PESSOA, message_id: "mid.enviada" } });
    g.rota("GET", "/c3", { corpo: { id: "c3", text: "Quanto custa?", username: "fulano", timestamp: data(Date.now() - 2 * H) } });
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
  const contar = (e: Espacador): { espacador: Espacador; chamadas: () => number } => {
    let n = 0;
    return { espacador: { esperar: (s) => { n++; return e.esperar(s); } }, chamadas: () => n };
  };

  it("ig_enviar_midia_dm (por url) espera o espaçador de mídia de 200 ms, não o de envio de texto", async () => {
    const midia = contar(criarEspacador({ intervaloMs: 0 }));
    const texto = contar(criarEspacador({ intervaloMs: 0 }));
    m.ctx.espacadorEnvioMidia = midia.espacador;
    m.ctx.espacadorEnvio = texto.espacador;
    const c = await cliente();
    const args = { usuario_id: PESSOA, tipo: "image", url: "https://exemplo.com/foto.jpg" };
    const aberto = await chamar(c, "ig_enviar_midia_dm", args);
    const r = await voltar(c, "ig_enviar_midia_dm", args, aberto, aceitar({ confirmo: true }));
    assert.equal(r.isError, undefined, textoDe(r));
    assert.equal(midia.chamadas(), 1);
    assert.equal(texto.chamadas(), 0);
  });

  it("ig_reagir_dm (POST em /messages) espera o espaçador de envio", async () => {
    const texto = contar(criarEspacador({ intervaloMs: 0 }));
    m.ctx.espacadorEnvio = texto.espacador;
    const c = await cliente();
    const r = await chamar(c, "ig_reagir_dm", { usuario_id: PESSOA, mensagem_id: "mid.dela", reacao: "love" });
    assert.equal(r.isError, undefined, textoDe(r));
    assert.equal(texto.chamadas(), 1);
  });

  it("ig_responder_no_privado individual: o contador cheio recusa antes da Meta, com o motivo", async () => {
    const contador = criarContadorPorHora();
    for (let i = 0; i < 700; i++) contador.tentar();
    m.ctx.privadosPorHora = contador;
    const c = await cliente();
    const args = { comentario_id: "c3", texto: "Te chamei no direct" };
    const aberto = await chamar(c, "ig_responder_no_privado", args);
    m.graphFalsa.limparPedidos();
    const r = await voltar(c, "ig_responder_no_privado", args, aberto, aceitar({ texto: "Te chamei no direct", confirmo: true }));
    assert.match(textoDe(r), /Limite de 700 respostas no privado por hora atingido/);
    assert.equal(m.graphFalsa.pedidos.filter((p) => p.metodo === "POST").length, 0);
  });
});
