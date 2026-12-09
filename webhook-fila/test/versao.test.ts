// A versão do Worker: sai em GET /estado (o conector compara com a dele) e é a mesma do package.json. /health segue só "ok".

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import worker from "../src/index.ts";
import { VERSAO_DO_WORKER } from "../src/versao.ts";
import { admin, montarEnv, montarEnvDeRegras } from "./ajuda.ts";

describe("versão do Worker", () => {
  it("é um X.Y.Z", () => {
    assert.match(VERSAO_DO_WORKER, /^\d+\.\d+\.\d+$/);
  });

  it("GET /estado devolve o campo `versao`", async () => {
    const m = montarEnvDeRegras();
    const e = (await (await admin(m.env, "GET", "/estado")).json()) as Record<string, unknown>;
    assert.equal(e.versao, VERSAO_DO_WORKER);
  });

  it("GET /health continua respondendo só ok, sem versão", async () => {
    const r = await worker.fetch(new Request("https://x.dev/health"), montarEnv());
    assert.equal(r.status, 200);
    assert.equal(await r.text(), "ok");
  });

  it("package.json e package-lock.json têm a mesma versão do código", () => {
    const pacote = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8")) as { version: string; packages: Record<string, { version?: string }> };
    assert.equal(pacote.version, VERSAO_DO_WORKER);
    assert.equal(lock.version, VERSAO_DO_WORKER);
    assert.equal(lock.packages[""]?.version, VERSAO_DO_WORKER);
  });
});
