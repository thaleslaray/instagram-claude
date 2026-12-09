// 0.11.1: o conector avisa, sem bloquear nada, quando o Worker publicado é de antes do número de versão ou de uma versão menor que a dele.
// O Worker é o de verdade da pasta webhook-fila/ (SQLite em memória); o `fetch` do teste só reescreve o campo `versao` de GET /estado para
// simular um Worker velho. Nunca rede, nunca token real.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { esquecerSegredos } from "../src/segredos.ts";
import { avisoDeWorkerAtrasado, compararVersoes, PRIMEIRA_VERSAO_COM_NUMERO } from "../src/versao-do-worker.ts";
import { VERSAO_SERVIDOR } from "../src/versao.ts";
import type { Webhook } from "../src/webhook-fila.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { chamar, conectarComFormulario, textoDe, type Cliente } from "./formulario-ajuda.ts";
import worker from "../../webhook-fila/src/index.ts";
import { VERSAO_DO_WORKER } from "../../webhook-fila/src/versao.ts";
import { montarEnvDeRegras } from "../../webhook-fila/test/ajuda.ts";

const URL_DO_WORKER = "https://instagram-webhook-minimo.exemplo.workers.dev";
const RELAY = "relay-token-de-teste-0123456789abcdef";
const ADMIN = "admin-segredo-de-teste-0123456789abcdef";

describe("0.11.1: comparar versões e montar o aviso", () => {
  it("comparação de semver simples, por número e não por texto", () => {
    assert.equal(compararVersoes("0.11.0", "0.11.1"), -1);
    assert.equal(compararVersoes("0.11.1", "0.11.1"), 0);
    assert.equal(compararVersoes("0.12.0", "0.11.9"), 1);
    assert.equal(compararVersoes("0.9.0", "0.11.0"), -1);
    assert.equal(compararVersoes("1.0.0", "0.99.99"), 1);
    assert.equal(compararVersoes("0.11", "0.11.0"), null);
    assert.equal(compararVersoes("abc", "0.11.0"), null);
  });

  it("sem versão, ou ilegível: avisa que é de antes da 0.11.1, com a versão do conector", () => {
    const esperado = `O teu Worker é de antes da ${PRIMEIRA_VERSAO_COM_NUMERO}, e o conector é da 0.11.3. Publique o Worker de novo para ter as novidades (peça: "atualizar o Worker").`;
    assert.equal(avisoDeWorkerAtrasado(undefined, "0.11.3"), esperado);
    assert.equal(avisoDeWorkerAtrasado(null, "0.11.3"), esperado);
    assert.equal(avisoDeWorkerAtrasado("", "0.11.3"), esperado);
    assert.equal(avisoDeWorkerAtrasado("lixo", "0.11.3"), esperado);
    assert.equal(avisoDeWorkerAtrasado(42, "0.11.3"), esperado);
  });

  it("versão menor: diz as duas", () => {
    assert.equal(
      avisoDeWorkerAtrasado("0.10.1", "0.11.3"),
      'O teu Worker é da versão 0.10.1, e o conector é da 0.11.3. Publique o Worker de novo para ter as novidades (peça: "atualizar o Worker").',
    );
    assert.match(avisoDeWorkerAtrasado("0.9.0", "0.11.0")!, /da versão 0\.9\.0/);
  });

  it("versão igual ou maior: sem aviso", () => {
    assert.equal(avisoDeWorkerAtrasado("0.11.3", "0.11.3"), null);
    assert.equal(avisoDeWorkerAtrasado("0.12.0", "0.11.3"), null);
    assert.equal(avisoDeWorkerAtrasado(VERSAO_SERVIDOR), null);
  });

  it("o Worker e o conector deste repositório estão na mesma versão", () => {
    assert.equal(VERSAO_DO_WORKER, VERSAO_SERVIDOR);
  });
});

type Modo = { tipo: "sem_versao" } | { tipo: "versao"; valor: string } | { tipo: "real" };

describe("0.11.1: as ferramentas avisam o Worker atrasado", () => {
  let m: Montagem;
  let modo: Modo;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    m = await montar();
    modo = { tipo: "real" };
    const w = montarEnvDeRegras({ RELAY_TOKEN: RELAY, ADMIN_SECRET: ADMIN, IG_TOKEN: undefined, RELOGIO: () => Date.now() });
    const fetchDoWorker = (async (entrada: string | URL | Request, init?: RequestInit) => {
      const r = await worker.fetch(new Request(String(entrada), init), w.env);
      if (new URL(String(entrada)).pathname !== "/estado" || modo.tipo === "real") return r;
      const corpo = (await r.json()) as Record<string, unknown>;
      if (modo.tipo === "sem_versao") delete corpo.versao;
      else corpo.versao = modo.valor;
      return Response.json(corpo, { status: r.status });
    }) as typeof fetch;
    m.ctx.webhook = { resolver: async () => ({ estado: "ok", url: URL_DO_WORKER, token: RELAY, admin: ADMIN }) as Webhook, fetch: fetchDoWorker };
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
  });

  async function cliente(): Promise<Cliente> {
    const { cliente: c, fechar } = await conectarComFormulario(m.ctx, { aoFormulario: () => ({ acao: "recusar" }) });
    fechamentos.push(fechar);
    return c;
  }
  const dados = (r: Awaited<ReturnType<typeof chamar>>) => r.structuredContent as Record<string, any>;
  const AVISO = /O teu Worker é (de antes da 0\.11\.1|da versão [\d.]+), e o conector é da \d+\.\d+\.\d+\. Publique o Worker de novo para ter as novidades \(peça: "atualizar o Worker"\)\./;

  const leituras: Array<[string, string, (d: Record<string, any>) => string | undefined]> = [
    ["ig_listar_regras", "aviso", (d) => d.aviso],
    ["ig_disparos_das_regras", "aviso", (d) => d.aviso],
    ["ig_eventos_recebidos", "aviso", (d) => d.aviso],
    ["ig_listar_agendados", "aviso", (d) => d.aviso],
    ["ig_painel", "aviso_do_worker", (d) => d.aviso_do_worker],
  ];

  for (const [ferramenta, campo, ler] of leituras) {
    describe(ferramenta, () => {
      it("Worker sem versão: avisa que é de antes da 0.11.1 e a ferramenta segue funcionando", async () => {
        modo = { tipo: "sem_versao" };
        const r = await chamar(await cliente(), ferramenta);
        assert.ok(!r.isError, textoDe(r));
        const aviso = ler(dados(r));
        assert.ok(aviso, `esperava ${campo}`);
        assert.match(aviso!, /O teu Worker é de antes da 0\.11\.1, e o conector é da /);
        assert.match(aviso!, AVISO);
      });

      it("Worker de versão menor: avisa com a versão dele", async () => {
        modo = { tipo: "versao", valor: "0.10.1" };
        const r = await chamar(await cliente(), ferramenta);
        assert.ok(!r.isError, textoDe(r));
        assert.match(ler(dados(r)) ?? "", new RegExp(`O teu Worker é da versão 0\\.10\\.1, e o conector é da ${VERSAO_SERVIDOR.replaceAll(".", "\\.")}\\.`));
      });

      it("Worker na mesma versão do conector (o de verdade): sem aviso de versão", async () => {
        const r = await chamar(await cliente(), ferramenta);
        assert.ok(!r.isError, textoDe(r));
        assert.doesNotMatch(ler(dados(r)) ?? "", /O teu Worker/);
        assert.doesNotMatch(textoDe(r), /atualizar o Worker/);
      });

      it("Worker mais novo que o conector: sem aviso", async () => {
        modo = { tipo: "versao", valor: "9.0.0" };
        const r = await chamar(await cliente(), ferramenta);
        assert.ok(!r.isError, textoDe(r));
        assert.doesNotMatch(textoDe(r), /atualizar o Worker/);
      });
    });
  }

  describe("ig_estado_do_token", () => {
    it("mostra a versão do Worker e, se está atrasado, o aviso", async () => {
      const c = await cliente();
      const em_dia = dados(await chamar(c, "ig_estado_do_token"));
      assert.deepEqual(em_dia.worker, { versao: VERSAO_SERVIDOR });

      modo = { tipo: "versao", valor: "0.10.1" };
      const velho = dados(await chamar(c, "ig_estado_do_token"));
      assert.equal(velho.worker.versao, "0.10.1");
      assert.match(velho.worker.aviso, /da versão 0\.10\.1/);

      modo = { tipo: "sem_versao" };
      const semVersao = dados(await chamar(c, "ig_estado_do_token"));
      assert.equal(semVersao.worker.versao, null);
      assert.match(semVersao.worker.aviso, /de antes da 0\.11\.1/);
    });

    it("sem webhook configurado, não traz `worker`", async () => {
      delete m.ctx.webhook;
      const d = dados(await chamar(await cliente(), "ig_estado_do_token"));
      assert.equal("worker" in d, false);
    });

    it("webhook que não responde não derruba a checagem do token", async () => {
      m.ctx.webhook = { resolver: async () => ({ estado: "ok", url: URL_DO_WORKER, token: RELAY }) as Webhook, fetch: (async () => { throw new Error("sem rede"); }) as typeof fetch };
      const r = await chamar(await cliente(), "ig_estado_do_token");
      assert.ok(!r.isError, textoDe(r));
      assert.equal("worker" in dados(r), false);
    });
  });

  it("o aviso soma ao `aviso` que a ferramenta já tinha (Nenhum disparo novo.)", async () => {
    modo = { tipo: "sem_versao" };
    const d = dados(await chamar(await cliente(), "ig_disparos_das_regras"));
    assert.match(d.aviso, /^Nenhum disparo novo\. O teu Worker é de antes da 0\.11\.1/);
  });
});
